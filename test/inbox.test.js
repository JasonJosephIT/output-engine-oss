// The desktop review routes: item bytes (with Range for video), a run's report, and the inbox.
import { test } from "node:test";
import assert from "node:assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createServer } from "../server.js";

// a job folder written straight to disk, as a run would leave it
const writeJob = (home, job, files = {}) => {
  const dir = path.join(home, "jobs", job.id);
  for (const [rel, bytes] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), bytes);
  }
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "job.json"), JSON.stringify({ org: "acme", campaign: "spring",
    title: job.id, stages: ["render"], criteria: "", runs: [], items: [], sources: [], handoff: null,
    cost: 0, error: null, archived: false, ...job }));
  return dir;
};

const start = async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "output-inbox-"));
  const orgRoot = path.join(root, "orgs"), spring = path.join(orgRoot, "acme", "spring");
  const kit = path.join(orgRoot, "acme", "brand-kit");
  fs.mkdirSync(spring, { recursive: true });
  fs.mkdirSync(kit, { recursive: true });
  const ready = writeJob(spring, { id: "job-0000000a", state: "ready for review", criteria: "Bowl centred",
    runs: [{ n: 1, report: "runs/1/report.md", exit: 0 }, { n: 2, report: "runs/2/report.md", exit: 0 }],
    items: [...["a.png", "b.mp4", "evil.png", "dir.png"].map((file) => ({ file, version: 1, run: 1, review: null, feedback: null })),
      { file: "out.png", version: 1, run: 2, review: null, feedback: null },
      { file: "odd.png", version: 1, run: "x", review: null, feedback: null }] },
  { "runs/1/items/a.png": "PNGBYTES", "runs/1/items/b.mp4": "0123456789", "runs/1/report.md": "# Report\nok",
    "runs/1/items/stray.png": "not an item" });
  // an item that links out of its run folder is never served
  fs.symlinkSync(path.join(ready, "job.json"), path.join(ready, "runs/1/items/evil.png"));
  fs.mkdirSync(path.join(ready, "runs/1/items/dir.png"));
  // nor one whose run folder's items/ links out of the job folder, or whose run is not a number
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), "output-outside-"));
  fs.writeFileSync(path.join(outside, "out.png"), "OUTSIDE");
  fs.writeFileSync(path.join(outside, "report.md"), "OUTSIDE");
  fs.mkdirSync(path.join(ready, "runs/2"), { recursive: true });
  fs.symlinkSync(outside, path.join(ready, "runs/2/items"));
  fs.symlinkSync(path.join(outside, "report.md"), path.join(ready, "runs/2/report.md"));
  fs.mkdirSync(path.join(ready, "runs/x/items"), { recursive: true });
  fs.writeFileSync(path.join(ready, "runs/x/items/odd.png"), "ODD");
  writeJob(spring, { id: "job-0000000b", state: "queued", blockedBy: ["job-0000000e"] });
  writeJob(spring, { id: "job-0000000c", state: "stopped", needsApproval: { cost: 3 } });
  writeJob(spring, { id: "job-0000000d", state: "failed", archived: true });
  writeJob(kit, { id: "job-0000000e", campaign: "brand-kit", kind: "brand-kit", target: "design", state: "failed" });
  writeJob(spring, { id: "job-0000000f", state: "draft" });
  // a stopped job keeps its blockedBy, but nothing blocks it any more
  writeJob(spring, { id: "job-00000010", state: "stopped", blockedBy: ["job-0000000e"] });
  const server = createServer({ dataDir: path.join(root, "data"), orgRoot, tokenFile: path.join(root, "engine-token") });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => new Promise((r) => server.close(r)));
  const auth = `Bearer ${fs.readFileSync(path.join(root, "engine-token"), "utf8")}`;
  const get = (p, headers = {}) => fetch(`http://127.0.0.1:${server.address().port}${p}`,
    { headers: { authorization: auth, ...headers } });
  return { get };
};

test("an item's bytes come back with its type, and a Range comes back as 206", async (t) => {
  const { get } = await start(t);
  const png = await get("/api/jobs/job-0000000a/items/a.png");
  assert.strictEqual(png.status, 200);
  assert.strictEqual(png.headers.get("content-type"), "image/png");
  assert.strictEqual(png.headers.get("accept-ranges"), "bytes");
  assert.strictEqual(await png.text(), "PNGBYTES");

  const part = await get("/api/jobs/job-0000000a/items/b.mp4", { range: "bytes=2-5" });
  assert.strictEqual(part.status, 206);
  assert.strictEqual(part.headers.get("content-type"), "video/mp4");
  assert.strictEqual(part.headers.get("content-range"), "bytes 2-5/10");
  assert.strictEqual(await part.text(), "2345");
  const tail = await get("/api/jobs/job-0000000a/items/b.mp4", { range: "bytes=7-" });
  assert.strictEqual(await tail.text(), "789");
  const last = await get("/api/jobs/job-0000000a/items/b.mp4", { range: "bytes=-3" });
  assert.strictEqual(last.headers.get("content-range"), "bytes 7-9/10");
  assert.strictEqual(await last.text(), "789");
  const past = await get("/api/jobs/job-0000000a/items/b.mp4", { range: "bytes=8-99" });
  assert.strictEqual(past.headers.get("content-range"), "bytes 8-9/10");
  assert.strictEqual(await past.text(), "89");
  assert.strictEqual((await get("/api/jobs/job-0000000a/items/b.mp4", { range: "bytes=20-" })).status, 416);

  for (const p of ["stray.png", "evil.png", "dir.png", "out.png", "odd.png", "..%2Fjob.json", "nope.png"])
    assert.strictEqual((await get(`/api/jobs/job-0000000a/items/${p}`)).status, 404, p);
  assert.strictEqual((await get("/api/jobs/job-00000099/items/a.png")).status, 404);
  assert.strictEqual((await get("/api/jobs/job-0000000a/items/a.png", { origin: "http://localhost:4317" })).status, 403);
});

test("a run's report comes back as plain text", async (t) => {
  const { get } = await start(t);
  const r = await get("/api/jobs/job-0000000a/report/1");
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.headers.get("content-type"), "text/plain; charset=utf-8");
  assert.strictEqual(await r.text(), "# Report\nok");
  assert.strictEqual((await get("/api/jobs/job-0000000a/report/2")).status, 404, "report links out");
  assert.strictEqual((await get("/api/jobs/job-0000000a/report/3")).status, 404);
});

test("the inbox lists what waits on the user across campaigns and brand kits", async (t) => {
  const { get } = await start(t);
  const r = await get("/api/inbox");
  assert.strictEqual(r.status, 200);
  const inbox = await r.json();
  const ids = Object.fromEntries(["spend", "review", "failed", "blocked"].map((k) => [k, inbox[k].map((j) => j.id)]));
  assert.deepStrictEqual(Object.keys(inbox), ["spend", "stages", "review", "failed", "blocked", "queue"]);
  assert.deepStrictEqual(ids, { spend: ["job-0000000c"], review: ["job-0000000a"],
    failed: ["job-0000000c", "job-0000000e", "job-00000010"], blocked: ["job-0000000b"] });
  assert.deepStrictEqual(inbox.stages, []);
  assert.deepStrictEqual(inbox.queue, { paused: false, running: [], queued: [] });
  assert.strictEqual(inbox.review[0].title, "job-0000000a");
  assert.strictEqual((await get("/api/inbox", { origin: "http://localhost:4317" })).status, 403);
});
