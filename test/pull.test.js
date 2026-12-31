import { test } from "node:test";
import assert from "node:assert";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createServer } from "../server.js";
import { fakeS3, S3_ACCESS, S3_SECRET } from "./fake-s3.js";

const JOB = "job-c10d0001", VOL = "vol1";
const remote = (name) => `${VOL}/jobs/${JOB}/runs/1/${name}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// what a cloud room leaves on the volume for run 1; the frames, shadow pass and .blend are masters
const PACKAGE = {
  "items/a.png": crypto.randomBytes(200_000), "items/b.md": "# b\n", "items/c d ü(1).md": "# c\n", "report.md": "# report\n",
  "handoff.md": "# handoff\n", "sources/brief.md": "brief\n", "renders/1/blender.log": "log\n",
  "renders/1/preview.mp4": crypto.randomBytes(5000),
  "renders/1/frames/frame_0001.png": crypto.randomBytes(3000),
  "renders/1/shadow/frame_0001.png": crypto.randomBytes(3000), "sources/scene.blend": crypto.randomBytes(4000),
  "sources/scene.blend1": crypto.randomBytes(100),
};
PACKAGE["renders/1/result.json"] = JSON.stringify({ status: "ok", cost: 0.4, files: [
  { name: "frames/frame_0001.png", bytes: 3000 }, { name: "shadow/frame_0001.png", bytes: 3000 },
  { name: "preview.mp4", bytes: 5000 }, { name: "blender.log", bytes: 4 }] });
const manifest = () => ({ status: "done", files: Object.entries(PACKAGE)
  .map(([name, v]) => ({ name, bytes: Buffer.byteLength(v) })) });
const MASTERS = ["renders/1/frames/frame_0001.png", "renders/1/shadow/frame_0001.png", "sources/scene.blend",
  "sources/scene.blend1"];

const cloudRun = (state, extra = {}) => ({ id: JOB, org: "acme", campaign: "spring", title: "Shots",
  stages: ["render"], criteria: "two", state, items: [], sources: [], handoff: null, cost: 0, error: null,
  archived: false, runs: [{ n: 1, room: "cloud", agent: { harness: "claude-code", model: null },
    started: "2026-10-15T10:00:00Z", ended: null, cost: 0, report: null, exit: null, pid: null }], ...extra });

// a cloud campaign on VOL holding one job; the engine polls every 50 ms
const start = async (t, s3, job, prep = () => {}) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "output-pull-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const orgRoot = path.join(root, "orgs"), campaign = path.join(orgRoot, "acme", "spring");
  const jobDir = path.join(campaign, "jobs", JOB);
  fs.mkdirSync(path.join(jobDir, "runs", "1"), { recursive: true });
  fs.mkdirSync(path.join(orgRoot, "acme", "brand-kit"), { recursive: true });
  fs.writeFileSync(path.join(orgRoot, "acme", "brand-kit", "DESIGN.md"), "---\nstatus: locked\n---\n");
  fs.writeFileSync(path.join(campaign, "campaign.json"), JSON.stringify({ cloud: true,
    volume: { id: VOL, dataCenter: "EU-RO-1", sizeGb: 20 }, openrouterKey: { hash: "h1" } }));
  fs.writeFileSync(path.join(jobDir, "job.json"), JSON.stringify(job));
  prep(path.join(jobDir, "runs", "1"));
  fs.writeFileSync(path.join(root, "keys.env"),
    `RUNPOD_S3_ACCESS_KEY=${S3_ACCESS}\nRUNPOD_S3_SECRET=${S3_SECRET}\n`);
  const config = { dataDir: path.join(root, "data"), orgRoot, tokenFile: path.join(root, "engine-token"),
    keysFile: path.join(root, "keys.env"), s3Url: s3.url, pullEveryMs: 50 };
  const server = createServer(config);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => new Promise((r) => server.close(r)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const auth = { authorization: `Bearer ${fs.readFileSync(config.tokenFile, "utf8")}` };
  const call = async (method, p, body) => {
    const res = await fetch(base + p, { method, headers: { ...auth, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, body: await res.json() };
  };
  const until = async (f, what) => {
    for (let i = 0; i < 100; i++) { const job = (await call("GET", `/api/jobs/${JOB}`)).body;
      if (f(job)) return job; await sleep(50); }
    assert.fail(`timed out waiting for ${what}`);
  };
  return { call, until, run: path.join(jobDir, "runs", "1") };
};
const tree = (dir) => fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile())
  .map((e) => path.relative(dir, path.join(e.parentPath, e.name))).sort();

test("a cloud run comes back: the engine waits for run.json, downloads the package without the " +
  "masters, resumes a cut download, writes the marker last, and the job goes to ready for review",
async (t) => {
  let local, early = [];
  const s3 = await fakeS3(t, { onRequest: (c) => {
    if (local && c.key !== remote("run.json") && fs.existsSync(path.join(local, "run.json"))) early.push(c.key);
  } });
  for (const [name, v] of Object.entries(PACKAGE)) s3.put(remote(name), v);
  const { call, until, run } = await start(t, s3, cloudRun("running"));
  local = run;

  await sleep(300); // a restart does not stop a cloud run; no marker yet, so nothing comes back
  assert.strictEqual((await call("GET", `/api/jobs/${JOB}`)).body.state, "running");
  assert.deepStrictEqual(tree(run), []);
  assert.ok(s3.calls.length >= 2, "it polls");
  assert.ok(s3.calls.every((c) => c.key === remote("run.json")), JSON.stringify(s3.calls));

  s3.cut.add(remote("items/a.png"));
  s3.busy.add(remote("items/b.md")); // a 429 is retried, never the end of the run
  // a name listed twice, and run.json listing itself, still fetch each file once and the marker last
  const m = manifest();
  s3.put(remote("run.json"), JSON.stringify({ ...m, files: [...m.files, m.files[0], { name: "run.json", bytes: 9 }] }));
  const job = await until((j) => j.state === "ready for review", "ready for review");

  assert.deepStrictEqual(job.items.map((i) => [i.file, i.run, i.version]),
    [["a.png", 1, 1], ["b.md", 1, 1], ["c d ü(1).md", 1, 1]]);
  assert.deepStrictEqual(job.sources, ["runs/1/sources/brief.md"]);
  assert.strictEqual(job.handoff, "runs/1/handoff.md");
  assert.deepStrictEqual([job.runs[0].exit, job.runs[0].report], [0, "runs/1/report.md"]);
  const kept = Object.keys(PACKAGE).filter((f) => !MASTERS.includes(f));
  assert.deepStrictEqual(tree(run), [...kept, "run.json"].sort());
  for (const f of kept) assert.ok(fs.readFileSync(path.join(run, f)).equals(Buffer.from(PACKAGE[f])), f);
  assert.deepStrictEqual(early, [], "run.json landed before the files it lists");
  const gets = s3.calls.filter((c) => c.key === remote("items/a.png"));
  assert.deepStrictEqual(gets.map((c) => c.range), [null, "bytes=100000-"]);
  assert.ok(!s3.calls.some((c) => c.query !== null), "never a LIST");
  assert.ok(!s3.calls.some((c) => MASTERS.some((m) => c.key === remote(m))), "no masters before finalize");
});

// a cloud run already pulled: run 1's package (no masters) and its run.json are on the Mac
const pulled = (run) => {
  for (const [name, v] of [...Object.entries(PACKAGE), ["run.json", JSON.stringify(manifest())]]) {
    if (MASTERS.includes(name)) continue;
    fs.mkdirSync(path.dirname(path.join(run, name)), { recursive: true });
    fs.writeFileSync(path.join(run, name), v);
  }
};
const item = (file) => ({ file, version: 1, run: 1, review: null, feedback: null });

test("finalizing a cloud job fetches the kept run's masters, clears mastersPending, and then the " +
  "engine stops polling", async (t) => {
  const s3 = await fakeS3(t);
  for (const [name, v] of Object.entries(PACKAGE)) s3.put(remote(name), v);
  const { call, until, run } = await start(t, s3, cloudRun("ready for review",
    { items: [item("a.png"), item("b.md")] }), pulled);

  await sleep(300);
  assert.deepStrictEqual(s3.calls, [], "nothing is live, so nothing is polled");
  await call("POST", `/api/jobs/${JOB}/review`, { items: [{ item: "a.png", verdict: "pass" }] });
  const done = await call("POST", `/api/jobs/${JOB}/finalize`, {});
  assert.strictEqual(done.status, 200, JSON.stringify(done.body));
  assert.strictEqual(done.body.mastersPending, true);

  const job = await until((j) => !j.mastersPending, "masters");
  assert.strictEqual(job.state, "finalized");
  for (const f of MASTERS) assert.ok(fs.readFileSync(path.join(run, f)).equals(PACKAGE[f]), f);
  assert.deepStrictEqual(s3.calls.map((c) => c.key).sort(), MASTERS.map(remote).sort());
  assert.ok(!tree(run).some((f) => f.endsWith(".part")));
  const seen = s3.calls.length;
  await sleep(300);
  assert.strictEqual(s3.calls.length, seen, "polling stopped");
});

test("masters still pending at startup are fetched after a restart", async (t) => {
  const s3 = await fakeS3(t);
  for (const [name, v] of Object.entries(PACKAGE)) s3.put(remote(name), v);
  s3.cut.add(remote("sources/scene.blend"));
  const { until, run } = await start(t, s3, cloudRun("finalized",
    { items: [item("a.png"), { ...item("b.md"), dropped: true }], mastersPending: true }), pulled);
  await until((j) => !j.mastersPending, "masters");
  for (const f of MASTERS) assert.ok(fs.readFileSync(path.join(run, f)).equals(PACKAGE[f]), f);
  assert.deepStrictEqual(s3.calls.filter((c) => c.key === remote("sources/scene.blend")).map((c) => c.range),
    [null, "bytes=2000-"]);
});

test("a run.json that can never be pulled fails the run with its reason and writes nothing outside it",
  async (t) => {
    const cases = [
      ["not json", "run.json is not a JSON object"],
      [[], "run.json is not a JSON object"],
      [{ status: "done", files: "x" }, "run.json files must be an array"],
      [{ status: "done", files: [null] }, "bad entry in run.json: null"],
      [{ status: "done", files: [{ name: "report.md", bytes: "1" }] },
        'bad entry in run.json: {"name":"report.md","bytes":"1"}'],
      [{ status: "done", files: [{ name: "report.md", bytes: 1 }, { name: "../../job.json", bytes: 2 }] },
        "bad file name from the room: ../../job.json"],
      [{ status: "done", files: [{ name: "items/../report.md", bytes: 1 }] },
        "bad file name from the room: items/../report.md"],
    ];
    for (const [marker, error] of cases) {
      const s3 = await fakeS3(t);
      s3.put(`${VOL}/jobs/${JOB}/job.json`, "{}");
      s3.put(remote("report.md"), "r");
      s3.put(remote("run.json"), typeof marker === "string" ? marker : JSON.stringify(marker));
      const { until, run } = await start(t, s3, cloudRun("running"));
      const job = await until((j) => j.state === "failed", "failed");
      assert.strictEqual(job.error, error);
      assert.deepStrictEqual(tree(run), []);
      assert.deepStrictEqual(s3.calls.map((c) => c.key), [remote("run.json")]);
    }
  });

test("a listed file missing from the volume fails the run once every download has stopped; " +
  "a missing master ends mastersPending with the reason", async (t) => {
  const s3 = await fakeS3(t);
  s3.put(remote("report.md"), "r");
  s3.put(remote("items/slow.png"), "slow");
  s3.slow.add(remote("items/slow.png"));
  s3.put(remote("run.json"), JSON.stringify({ status: "done", files: [{ name: "report.md", bytes: 1 },
    { name: "items/slow.png", bytes: 4 }, { name: "items/gone.png", bytes: 3 }] }));
  const { until } = await start(t, s3, cloudRun("running"));
  const job = await until((j) => j.state === "failed", "failed");
  assert.match(job.error, /items\/gone\.png.*404/);
  assert.strictEqual(s3.state.open, 0, "a download was still running");

  const s3b = await fakeS3(t);
  const { until: untilB } = await start(t, s3b, cloudRun("finalized",
    { items: [item("a.png")], mastersPending: true }), pulled);
  const done = await untilB((j) => !j.mastersPending, "masters");
  assert.match(done.mastersError, /renders\/1\/frames\/frame_0001\.png.*404/);
});
