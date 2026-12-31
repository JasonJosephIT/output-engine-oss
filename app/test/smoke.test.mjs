// Starts a test engine, launches the app against it in smoke mode with a script that drives the
// window (smoke-*.js), and checks what the script printed and what the engine holds afterwards.
import { test } from "node:test";
import assert from "node:assert";
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import electron from "electron";
import { createServer } from "../../server.js";
import { fakeRunpod, MGMT, RUNPOD } from "../../test/fake-room.js";
import { fakeS3, S3_ACCESS, S3_SECRET } from "../../test/fake-s3.js";

const HERE = path.dirname(fileURLToPath(import.meta.url)), APP = path.join(HERE, "..");
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

// a ready-for-review job folder written straight to disk, as a run would leave it
const readyJob = (spring, id, files) => {
  const dir = path.join(spring, "jobs", id);
  fs.mkdirSync(path.join(dir, "runs", "1", "items"), { recursive: true });
  for (const f of files) fs.writeFileSync(path.join(dir, "runs", "1", "items", f),
    f.endsWith(".mp4") ? fs.readFileSync(path.join(HERE, "clip-24fps.mp4")) : PNG);
  fs.writeFileSync(path.join(dir, "runs", "1", "report.md"), `# Report for ${id}`);
  fs.writeFileSync(path.join(dir, "job.json"), JSON.stringify({ id, org: "acme", campaign: "spring",
    title: `Stills ${id}`, stages: ["render"], criteria: "Bowl centred", state: "ready for review",
    runs: [{ n: 1, report: "runs/1/report.md", exit: 0, cost: 0 }], sources: [], handoff: null, cost: 0,
    error: null, archived: false, items: files.map((file) => ({ file, version: 1, run: 1, review: null, feedback: null })) }));
};

// config: engine settings for this launch (fake bridges, say); before(call) runs once the engine
// is up with its queue paused, before the app starts
const launch = async (t, script, setup = () => {}, config = {}, before = async () => {}) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "output-app-"));
  const orgRoot = path.join(root, "orgs"), tokenFile = path.join(root, "engine-token");
  const spring = path.join(orgRoot, "acme", "spring");
  fs.mkdirSync(spring, { recursive: true });
  setup(spring);
  // a redo must not start a real claude: the test engine's queue is paused below
  const server = createServer({ dataDir: path.join(root, "data"), orgRoot, tokenFile, claudeBin: "/usr/bin/false", ...config });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => new Promise((r) => server.close(r)));
  // the app keeps an /api/events stream open until it quits
  t.after(() => server.closeAllConnections());
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, p, body) => (await fetch(base + p, { method,
    headers: { authorization: `Bearer ${fs.readFileSync(tokenFile, "utf8")}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body) })).json();
  await call("POST", "/api/queue/pause");
  await before(call);

  const out = await new Promise((resolve) => execFile(electron, [APP], {
    timeout: 40000,
    env: { ...process.env, OE_PORT: String(server.address().port), OE_TOKEN_FILE: tokenFile,
      OE_SMOKE: "1", OE_SMOKE_SCRIPT: path.join(HERE, script), ELECTRON_ENABLE_LOGGING: "" },
  }, (err, stdout, stderr) => resolve({ code: err?.code ?? 0, stdout, stderr })));
  return { out, call, spring };
};

test("the app window lists the engine's orgs", async (t) => {
  const { out } = await launch(t, "smoke-library.js");
  assert.match(out.stdout, /^SMOKE OK acme$/m, out.stdout + out.stderr);
  assert.strictEqual(out.code, 0);
});

test("the rail's org switcher opens a registered org and its six tabs", async (t) => {
  const project = fs.mkdtempSync(path.join(os.tmpdir(), "Example Brand "));
  const { out } = await launch(t, "smoke-org-tabs.js", () => {}, {}, async (call) => {
    await call("POST", "/api/workspaces", { path: project });
    const sheet = path.join(project, "output-engine", "cast", "characters", "captain-lou");
    fs.mkdirSync(sheet, { recursive: true });
    fs.writeFileSync(path.join(sheet, "character.md"), "---\nstatus: locked\n---\n");
    fs.writeFileSync(path.join(sheet, "front.png"), PNG);
    fs.writeFileSync(path.join(project, "output-engine", "workspace.json"), JSON.stringify({ name: "Example Brand", slug: "example-brand" }));
  });
  assert.match(out.stdout, /^SMOKE OK research brand cast generate design ship captain-lou$/m, out.stdout + out.stderr);
  assert.strictEqual(out.code, 0);
});

test("Generate: the readiness strip, the engine picker and New from template make a Flow still job with the locked cast",
  async (t) => {
  const project = fs.mkdtempSync(path.join(os.tmpdir(), "Example Brand "));
  const keysFile = path.join(project, "keys.env");
  fs.writeFileSync(keysFile, "COMFY_CLOUD_API_KEY=test-placeholder-not-a-key\n");
  // the fake gflow says signed out: Flow stays offered, in manual mode; no engine is called for real
  const was = process.env.FAKE_GFLOW_DOCTOR;
  process.env.FAKE_GFLOW_DOCTOR = "signed_out";
  t.after(() => { if (was === undefined) delete process.env.FAKE_GFLOW_DOCTOR; else process.env.FAKE_GFLOW_DOCTOR = was; });
  const oe = path.join(project, "output-engine");
  const { out, call } = await launch(t, "smoke-templates.js", () => {}, { keysFile,
    gflowBin: path.join(HERE, "..", "..", "test", "fake-gflow.mjs"), nodetoolUrl: "http://127.0.0.1:9",
    higgsfieldBin: path.join(project, "no-higgsfield") }, async (call) => {
    await call("POST", "/api/workspaces", { path: project });
    const put = (rel, text) => { fs.mkdirSync(path.dirname(path.join(oe, rel)), { recursive: true }); fs.writeFileSync(path.join(oe, rel), text); };
    put("workspace.json", JSON.stringify({ name: "Example Brand", slug: "example-brand" }));
    put("brand-kit/DESIGN.md", "---\nstatus: locked\n---\n");
    put("cast/characters/captain-lou/character.md", "---\nstatus: locked\n---\n");
    put("cast/characters/captain-lou/front.png", PNG);
    put("projects/spring-ads/project.json", JSON.stringify({ kind: "ad-campaign" }));
  });
  const m = /^SMOKE OK (.*) \| (.*) \| (.*) \| (job-\w+)$/m.exec(out.stdout);
  assert.ok(m, out.stdout + out.stderr);
  assert.strictEqual(m[1], "openrouter=no_key higgsfield=not_installed comfy_cloud=ready nodetool=stopped gflow=signed_out");
  assert.strictEqual(m[2], "Flow: manual mode");
  assert.strictEqual(m[3], "openrouter,comfy_cloud,higgsfield,gflow");
  assert.strictEqual(out.code, 0);
  const job = await call("GET", `/api/jobs/${m[4]}`);
  assert.deepStrictEqual([job.state, job.org, job.campaign, job.template.engine, job.template.cast, job.estimate],
    ["draft", "example-brand", "spring-ads", "gflow", ["cast/characters/captain-lou"], 0]);
  assert.match(job.criteria, /Captain Lou at the bow at dawn/);
});

test("review from the inbox: P and R set verdicts, finalize drops the unreviewed, send back reaches the engine, video steps by frame",
  async (t) => {
  const { out, call } = await launch(t, "smoke-review.js", (spring) => {
    readyJob(spring, "job-0000000a", ["a.png", "b.png", "extra.png"]);
    readyJob(spring, "job-0000000b", ["c.png"]);
    readyJob(spring, "job-0000000c", ["clip.mp4"]);
  });
  assert.match(out.stdout, /^SMOKE OK review$/m, out.stdout + out.stderr);
  assert.strictEqual(out.code, 0);

  const a = await call("GET", "/api/jobs/job-0000000a");
  assert.strictEqual(a.state, "finalized");
  assert.deepStrictEqual(a.items.map((i) => [i.file, i.review, !!i.dropped]), [["a.png", "pass", false], ["b.png", "pass", false], ["extra.png", null, true]]);
  const b = await call("GET", "/api/jobs/job-0000000b");
  assert.strictEqual(b.state, "queued");
  assert.deepStrictEqual(b.items.map((i) => [i.file, i.review, i.feedback]), [["c.png", "redo", "too dark"]]);
});

test("the Inbox lists a waiting campaign stage after spend; Approve finalizes it with its items", async (t) => {
  const { out, call } = await launch(t, "smoke-stages.js", (spring) => {
    readyJob(spring, "job-00000044", ["normalized-brief.md"]);
    const file = path.join(spring, "jobs", "job-00000044", "job.json");
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, "utf8")), kind: "stage", stage: "input" }));
  });
  assert.match(out.stdout, /^SMOKE OK stages$/m, out.stdout + out.stderr);
  assert.strictEqual(out.code, 0);
  const job = await call("GET", "/api/jobs/job-00000044");
  assert.deepStrictEqual([job.state, job.items.map((i) => [i.file, !!i.dropped])], ["finalized", [["normalized-brief.md", false]]]);
});

test("the campaign board's Stages strip: a refused Run makes the missing stage draft, Approve and Skip clear the gate",
  async (t) => {
  const { out, call } = await launch(t, "smoke-board-stages.js", (spring) => {
    fs.mkdirSync(path.join(spring, "..", "brand-kit"), { recursive: true });
    fs.writeFileSync(path.join(spring, "..", "brand-kit", "DESIGN.md"), "---\nstatus: locked\n---\n");
    readyJob(spring, "job-00000044", ["normalized-brief.md"]);
    const file = path.join(spring, "jobs", "job-00000044", "job.json");
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, "utf8")), kind: "stage", stage: "input" }));
    const draft = path.join(spring, "jobs", "job-0000000a");
    fs.mkdirSync(draft, { recursive: true });
    fs.writeFileSync(path.join(draft, "job.json"), JSON.stringify({ id: "job-0000000a", org: "acme", campaign: "spring",
      title: "Hero stills", stages: ["render"], criteria: "", state: "draft", runs: [], sources: [], handoff: null,
      cost: 0, error: null, archived: false, items: [] }));
  });
  assert.match(out.stdout, /^SMOKE OK board stages$/m, out.stdout + out.stderr);
  assert.strictEqual(out.code, 0);
  const jobs = await call("GET", "/api/jobs?campaign=acme/spring");
  assert.deepStrictEqual(jobs.map((j) => [j.stage ?? j.id, j.state, j.skipped ?? false]).sort(),
    [["input", "finalized", false], ["job-0000000a", "queued", false], ["strategy", "finalized", true]]);
});

test("the campaign's Assets tab re-exports an Open Design source for $0 as a new item version", async (t) => {
  const { out, call, spring } = await launch(t, "smoke-assets.js", (spring) => {
    readyJob(spring, "job-0000000d", ["card-1080x1080.png"]);
    const dir = path.join(spring, "jobs", "job-0000000d");
    fs.mkdirSync(path.join(dir, "runs", "1", "sources", "card"), { recursive: true });
    fs.writeFileSync(path.join(dir, "runs", "1", "sources", "card", "open-design.json"),
      JSON.stringify({ project: "p1", file: "index.html" }));
    const job = JSON.parse(fs.readFileSync(path.join(dir, "job.json"), "utf8"));
    fs.writeFileSync(path.join(dir, "job.json"), JSON.stringify({ ...job, sources: ["runs/1/sources/card"] }));
    fs.mkdirSync(path.join(spring, "brand-kit-snapshot"), { recursive: true });
    fs.writeFileSync(path.join(spring, "brand-kit-snapshot", "DESIGN.md"), "# Acme\n\n- Oat #f2e6d0\n- Ink #1a1a2e\n");
  }, { bridges: { opendesign: path.join(HERE, "..", "..", "test", "fake-bridge.js") } });
  assert.match(out.stdout, /^SMOKE OK assets$/m, out.stdout + out.stderr);
  assert.strictEqual(out.code, 0);

  let job;
  for (let i = 0; i < 100; i++) {
    job = await call("GET", "/api/jobs/job-0000000d");
    if (job.runs.length === 2 && job.state === "ready for review") break;
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.deepStrictEqual(job.items.map((i) => [i.file, i.version, i.run]), [["card-1080x1080.png", 2, 2]]);
  assert.strictEqual(job.runs[1].cost, 0);
  // what the window typed and picked reached the bridge
  const calls = fs.readFileSync(path.join(spring, "jobs", "job-0000000d", "runs", "2", "bridge-calls.jsonl"), "utf8")
    .trim().split("\n").map((l) => JSON.parse(l));
  assert.deepStrictEqual(calls.map((c) => c.cmd), ["run", "export"]);
  assert.match(calls[0].message, /headline text to: Oats, finally[\s\S]*#1a1a2e/);
  assert.deepStrictEqual([calls[1].width, calls[1].height], ["1080", "1080"]);
});

test("Live shows a running job's tail as text; Tell reaches the agent and Stop stops it", async (t) => {
  let id;
  const { out, call, spring } = await launch(t, "smoke-live.js", (spring) => {
    fs.mkdirSync(path.join(spring, "..", "brand-kit"), { recursive: true });
    fs.writeFileSync(path.join(spring, "..", "brand-kit", "DESIGN.md"), "---\nstatus: locked\n---\n");
    // the shared campaign stages (#44) are not under test here
    fs.writeFileSync(path.join(spring, "campaign.json"), JSON.stringify({ stages: "off" }));
  }, { claudeBin: path.join(HERE, "..", "..", "test", "fake-claude.js"), claudeArgs: ["--fake=tail"],
    keysFile: path.join(os.tmpdir(), "no-keys.env") }, async (call) => {
    ({ id } = await call("POST", "/api/jobs", { campaign: "acme/spring", title: "Live smoke", stages: ["copy"],
      criteria: "Short" }));
    await call("POST", `/api/jobs/${id}/run`);
    await call("POST", "/api/queue/resume");
    for (let i = 0; i < 100 && (await call("GET", `/api/jobs/${id}`)).state !== "running"; i++)
      await new Promise((r) => setTimeout(r, 50));
  });
  // a failed smoke leaves the fake running: stop it, or it outlives the test
  try {
    assert.match(out.stdout, /^SMOKE OK live$/m, out.stdout + out.stderr);
    assert.strictEqual(out.code, 0);
    assert.strictEqual((await call("GET", `/api/jobs/${id}`)).state, "stopped");
    assert.strictEqual(fs.readFileSync(path.join(spring, "jobs", id, "runs", "1", "told.txt"), "utf8"), "make it bluer\n");
  } finally { await call("POST", `/api/jobs/${id}/stop`); }
});

test("Spend shows each campaign's spend and its waiting jobs; Approve raises the cap by the amount typed", async (t) => {
  const { out, call } = await launch(t, "smoke-spend.js", (spring) => {
    const dir = path.join(spring, "jobs", "job-0000000e");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "job.json"), JSON.stringify({ id: "job-0000000e", org: "acme", campaign: "spring",
      title: "Kling cut", stages: ["video"], criteria: "", state: "queued", runs: [], sources: [], handoff: null,
      cost: 0, error: null, archived: false, items: [], needsApproval: { usd: 50, remaining: 10 } }));
    const draft = path.join(spring, "jobs", "job-0000000f");
    fs.mkdirSync(draft, { recursive: true });
    fs.writeFileSync(path.join(draft, "job.json"), JSON.stringify({ id: "job-0000000f", org: "acme", campaign: "spring",
      title: "Draft", stages: ["copy"], criteria: "", state: "draft", runs: [], sources: [], handoff: null,
      cost: 0, error: null, archived: false, items: [] }));
  });
  assert.match(out.stdout, /^SMOKE OK spend$/m, out.stdout + out.stderr);
  assert.strictEqual(out.code, 0);
  assert.strictEqual((await call("GET", "/api/jobs/job-0000000e")).needsApproval, undefined);
  const spring = (await call("GET", "/api/spend")).campaigns.find((c) => c.ref === "acme/spring");
  assert.deepStrictEqual([spring.cap, spring.waiting], [60, []]);
});

test("Library's Archive asks, then asks again before a cloud campaign's volume is deleted; a no keeps " +
  "Delete cloud volume… on the archived row", async (t) => {
  const runpod = await fakeRunpod(t);
  const keysDir = fs.mkdtempSync(path.join(os.tmpdir(), "output-app-keys-")), keysFile = path.join(keysDir, "keys.env");
  t.after(() => fs.rmSync(keysDir, { recursive: true, force: true }));
  fs.writeFileSync(keysFile, `RUNPOD_API_KEY=${RUNPOD}\nOPENROUTER_MANAGEMENT_KEY=${MGMT}\n`);
  let spring;
  const { out } = await launch(t, "smoke-archive.js", (dir) => {
    spring = dir;
    fs.writeFileSync(path.join(dir, "campaign.json"), JSON.stringify({ cloud: true,
      volume: { id: "vol1", dataCenter: "EU-RO-1", sizeGb: 20 }, openrouterKey: { hash: "h1", since: "x" } }));
  }, { keysFile, ...runpod.urls });
  assert.match(out.stdout, /^SMOKE OK archive \["Archive spring","delete volume vol1","Delete spring's cloud volume"\]$/m, out.stdout + out.stderr);
  assert.strictEqual(out.code, 0);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(spring, "campaign.json"), "utf8")), { cloud: true, archived: true });
  assert.ok(runpod.calls.some((c) => c.method === "DELETE" && c.url === "/v1/networkvolumes/vol1"));
});

test("the job panel's Run in the cloud sends one draft of a local campaign to the cloud", async (t) => {
  const runpod = await fakeRunpod(t), s3 = await fakeS3(t);
  const keysDir = fs.mkdtempSync(path.join(os.tmpdir(), "output-app-keys-")), keysFile = path.join(keysDir, "keys.env");
  t.after(() => fs.rmSync(keysDir, { recursive: true, force: true }));
  fs.writeFileSync(keysFile, `RUNPOD_API_KEY=${RUNPOD}\nOPENROUTER_MANAGEMENT_KEY=${MGMT}\n` +
    `RUNPOD_S3_ACCESS_KEY=${S3_ACCESS}\nRUNPOD_S3_SECRET=${S3_SECRET}\n`);
  const { out, call, spring } = await launch(t, "smoke-job-cloud.js", (spring) => {
    fs.mkdirSync(path.join(spring, "..", "brand-kit"), { recursive: true });
    fs.writeFileSync(path.join(spring, "..", "brand-kit", "DESIGN.md"), "---\nstatus: locked\n---\n");
    fs.writeFileSync(path.join(spring, "campaign.json"), JSON.stringify({ stages: "off" }));
    const draft = path.join(spring, "jobs", "job-0000000a");
    fs.mkdirSync(draft, { recursive: true });
    fs.writeFileSync(path.join(draft, "job.json"), JSON.stringify({ id: "job-0000000a", org: "acme", campaign: "spring",
      title: "Hero stills", stages: ["render"], criteria: "", state: "draft", runs: [], sources: [], handoff: null,
      cost: 0, error: null, archived: false, items: [] }));
  }, { keysFile, s3Url: s3.url, ...runpod.urls });
  assert.match(out.stdout, /^SMOKE OK job cloud$/m, out.stdout + out.stderr);
  assert.strictEqual(out.code, 0);
  assert.strictEqual((await call("GET", "/api/jobs/job-0000000a")).cloud, true);
  const st = JSON.parse(fs.readFileSync(path.join(spring, "campaign.json"), "utf8"));
  assert.deepStrictEqual([st.cloud, st.cloudJobs, !!st.volume], [undefined, ["job-0000000a"], true]);
});
