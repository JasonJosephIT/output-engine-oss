import { test } from "node:test";
import assert from "node:assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { renderRun } from "../render.js";
import { createServer } from "../server.js";
import { fakeS3, S3_ACCESS, S3_SECRET } from "./fake-s3.js";
import { fakeCore, fakeRunpod, MGMT, RUNPOD } from "./fake-room.js";

const OAUTH = "fk-ant-oat01-shared-0123456789", VOL = "vol1";
const HERE = path.dirname(fileURLToPath(import.meta.url)), REPO = path.join(HERE, "..");
const FAKE_BLENDER = path.join(HERE, "fake-blender.js"), FAKE_CLAUDE = path.join(HERE, "fake-claude.js");
const LOCKED = "---\nstatus: locked\n---\n";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Org acme with a locked brand kit and product entry "flakes" (its model file holds the fake Blender's
// mode); acme/spring is a cloud campaign on VOL, acme/local a Mac one. Fake Runpod, Core and S3.
const setup = async (t, knobs) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "output-cloud-render-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const orgRoot = path.join(root, "orgs"), campaign = path.join(orgRoot, "acme", "spring");
  const kit = path.join(orgRoot, "acme", "brand-kit"), product = path.join(kit, "products", "flakes");
  fs.mkdirSync(campaign, { recursive: true });
  fs.mkdirSync(path.join(orgRoot, "acme", "local"), { recursive: true });
  for (const d of ["model", "label"]) fs.mkdirSync(path.join(product, d), { recursive: true });
  fs.writeFileSync(path.join(kit, "DESIGN.md"), LOCKED);
  fs.writeFileSync(path.join(product, "product.md"), "---\nstatus: locked\ndimensions: 20x30x7 cm\n---\n");
  fs.writeFileSync(path.join(product, "model", "box.glb"), "ok");
  fs.writeFileSync(path.join(product, "label", "front.png"), "label art");
  // the shared campaign stages (#44) are not under test here
  fs.writeFileSync(path.join(campaign, "campaign.json"), JSON.stringify({ stages: "off", cloud: true,
    volume: { id: VOL, dataCenter: "EU-RO-1", sizeGb: 20 }, openrouterKey: { hash: "h1", since: "2026-10-15T00:00:00Z" } }));
  fs.writeFileSync(path.join(root, "keys.env"), `RUNPOD_API_KEY=${RUNPOD}\nOPENROUTER_MANAGEMENT_KEY=${MGMT}\n` +
    `RUNPOD_S3_ACCESS_KEY=${S3_ACCESS}\nRUNPOD_S3_SECRET=${S3_SECRET}\nCLAUDE_CODE_OAUTH_TOKEN=${OAUTH}\n`);
  fs.mkdirSync(path.join(root, "data", "campaign-keys"), { recursive: true });
  fs.writeFileSync(path.join(root, "data", "campaign-keys", "acme__spring.env"), "OPENROUTER_API_KEY=fk-or-v1-c-0123456789\n");
  const runpod = await fakeRunpod(t, knobs), core = await fakeCore(t, runpod.pods), s3 = await fakeS3(t);
  const config = { dataDir: path.join(root, "data"), orgRoot, tokenFile: path.join(root, "engine-token"),
    keysFile: path.join(root, "keys.env"), s3Url: s3.url, pullEveryMs: 50, roomUrl: core.roomUrl, roomPollMs: 20,
    roomGoneGraceMs: 100, roomImage: "ghcr.io/example-org/oe-room:abc123", claudeBin: "/usr/bin/false",
    ...runpod.urls };
  const server = createServer(config);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => new Promise((r) => { server.closeAllConnections(); server.close(r); }));
  const base = `http://127.0.0.1:${server.address().port}`;
  const auth = { authorization: `Bearer ${fs.readFileSync(config.tokenFile, "utf8")}` };
  const call = async (method, p, body) => {
    const res = await fetch(base + p, { method, headers: { ...auth, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, body: await res.json() };
  };
  return { runpod, core, s3, call, campaign, config, root, vol: path.join(s3.dir, VOL) };
};
const until = async (f, what) => {
  for (let i = 0; i < 800; i++) { const v = await f(); if (v) return v; await sleep(25); }
  assert.fail(`timed out waiting for ${what}`);
};

const JOB = { campaign: "acme/spring", title: "Flakes turntable", stages: ["render"], criteria: "Label readable" };
const TURNTABLE = { product: "flakes", kind: "turntable", detail: "product-real", angle: "three-quarter",
  aspect: "1:1", seconds: 3, preset: "soft-box" };

test("product-real motion and hero-macro can be made in a cloud campaign, and stay refused on the Mac", async (t) => {
  const { call } = await setup(t);
  const made = await call("POST", "/api/jobs", { ...JOB, render: TURNTABLE });
  assert.strictEqual(made.status, 201, JSON.stringify(made.body));
  assert.deepStrictEqual(made.body.render, { ...TURNTABLE, ingredients: false });
  const macro = { ...TURNTABLE, kind: "lighting-set", detail: "hero-macro", seconds: undefined, preset: undefined,
    presets: ["soft-box"] };
  assert.strictEqual((await call("POST", "/api/jobs", { ...JOB, render: macro })).status, 201);
  assert.deepStrictEqual(await call("POST", "/api/jobs", { ...JOB, campaign: "acme/local", render: TURNTABLE }),
    { status: 409, body: { error: "product-real motion needs a cloud campaign (Runpod renders, #38)" } });
});

test("renderRun takes its frame renderer: the scene is built here, the frames come from the renderer, " +
  "a renderer failure gets the infra retry, and its cost joins the run's", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "output-render-run-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const product = path.join(root, "products", "flakes"), cwd = path.join(root, "run");
  for (const d of ["model", "label"]) fs.mkdirSync(path.join(product, d), { recursive: true });
  fs.writeFileSync(path.join(product, "model", "box.glb"), "ok");
  fs.writeFileSync(path.join(product, "label", "front.png"), "label art");
  fs.mkdirSync(cwd);
  const config = { orgRoot: root, blenderBin: FAKE_BLENDER, claudeBin: FAKE_CLAUDE, claudeArgs: ["--fake=ok"],
    ffmpegBin: "ffmpeg", renderTimeoutMs: 60_000, visionTimeoutMs: 30_000 };
  const seen = [];
  // a pod stand-in: the first request finds no GPU, the second renders the frames as render.py would
  const frames = async (dir) => {
    seen.push([path.relative(cwd, dir), fs.existsSync(path.join(dir, "scene.blend"))]);
    if (seen.length === 1) return { crashed: "no GPU capacity in EU-RO-1" };
    const r = spawnSync(FAKE_BLENDER, ["-b", path.join(dir, "scene.blend"), "--python", "render.py", "--", dir]);
    assert.strictEqual(r.status, 0, String(r.stderr));
    return { cost: 0.05 };
  };
  const spec = { product: "flakes", ingredients: false, kind: "turntable", detail: "product-real",
    angle: "three-quarter", aspect: "1:1", seconds: 3, preset: "soft-box" };
  const out = await renderRun(config, spec, cwd, product, { env: process.env, blenderEnv: process.env }, [], frames);
  assert.deepStrictEqual(seen, [["renders/1", true], ["renders/2", true]]);
  assert.deepStrictEqual(out, { items: [{ file: "turntable.mp4" }], cost: 0.052 });
  assert.strictEqual(fs.readFileSync(path.join(cwd, "items", "turntable.mp4")).subarray(4, 8).toString(), "ftyp");
  const report = fs.readFileSync(path.join(cwd, "report.md"), "utf8");
  assert.match(report, /render 1: Blender failed \(no GPU capacity in EU-RO-1\); infra retry/);
  assert.match(report, /render 2: passed/);
  // full 2K, product-real samples, 3 s at 24 fps
  const req = JSON.parse(fs.readFileSync(path.join(cwd, "renders", "2", "request.json"), "utf8"));
  assert.deepStrictEqual([req.resolution, req.samples, req.frames], [[2048, 2048], 256, [1, 72]]);
  const result = JSON.parse(fs.readFileSync(path.join(cwd, "renders", "1", "result.json"), "utf8"));
  assert.deepStrictEqual([result.status, result.error], ["failed", "no GPU capacity in EU-RO-1"]);
});

// Plays the GPU render pods of a room on the fake volume: each GPU pod made runs render.py --supervise
// (with the fake Blender) in its render dir, /workspace being the fake volume's folder.
const renderPods = (vol, bin) => (pod, spec) => {
  if (spec.computeType !== "GPU") return;
  const dir = spec.dockerStartCmd.at(-1).replace(/^\/workspace\//, `${vol}/`);
  spawn("python3", [path.join(REPO, "render", "render.py"), "--supervise", dir], { stdio: "ignore",
    env: { PATH: `${bin}:${process.env.PATH}`, BLENDER: FAKE_BLENDER, RUNPOD_POD_ID: pod.id } });
};
// the room's side of a render run: what its session's command runs, against the fakes
const roomRender = (vol, runpod, id, n, more = {}) => new Promise((resolve) => {
  const child = spawn(process.execPath, [path.join(REPO, "room", "render-job.mjs"), path.join(vol, "jobs", id), String(n)], {
    env: { PATH: process.env.PATH, OE_RUNPOD_API_KEY: RUNPOD, OE_RUNPOD_URL: runpod.urls.runpodUrl,
      OE_RUNPOD_GRAPHQL_URL: runpod.urls.runpodGraphqlUrl, OE_VOLUME_ID: VOL, OE_DATA_CENTER: "EU-RO-1",
      OE_CLAUDE: FAKE_CLAUDE, BLENDER: FAKE_BLENDER, OE_POD_POLL_MS: "20", OE_KEYS_FILE: path.join(vol, "no-keys.env"),
      CLAUDECODE: "1", ...more } });
  let out = "";
  child.stdout.on("data", (c) => { out += c; });
  child.stderr.on("data", (c) => { out += c; });
  child.on("close", (code) => resolve({ code, out }));
});

test("a product-real turntable in a cloud campaign renders in its room: the room builds the scene, one GPU " +
  "pod per request renders it on the volume, the room checks the frames and encodes the preview, the Mac " +
  "lands the preview and, once finalized, the 16-bit masters", async (t) => {
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), "output-runpodctl-"));
  t.after(() => fs.rmSync(bin, { recursive: true, force: true }));
  fs.writeFileSync(path.join(bin, "runpodctl"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  // the room's claude: the fake, telling its env
  fs.writeFileSync(path.join(bin, "claude"), `#!/bin/sh\nexec "${process.execPath}" "${FAKE_CLAUDE}" --fake=visionenv "$@"\n`,
    { mode: 0o755 });
  const knobs = {};
  const { runpod, core, s3, call, campaign, vol, config } = await setup(t, knobs);
  knobs.onCreate = renderPods(vol, bin);
  const { body: { id } } = await call("POST", "/api/jobs", { ...JOB, render: TURNTABLE });
  assert.strictEqual((await call("POST", `/api/jobs/${id}/run`)).status, 200);

  // the room is told to run the render command; the request and the product entry are on the volume
  const prompt = (await until(() => core.of("/prompts")[0], "the prompt")).body.text;
  assert.ok(prompt.includes(`node /opt/oe/room/render-job.mjs /workspace/jobs/${id} 1`), prompt);
  assert.match(prompt, /timeout of 10800000 ms/);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(vol, "jobs", id, "runs", "1", "render.json"), "utf8")),
    { render: { ...TURNTABLE, ingredients: false }, redo: [], presets: [], renderTimeoutMs: 3_600_000, podBootMs: 600_000 });
  // the Mac's reaper keeps looking for render pods the room made
  assert.ok(fs.existsSync(path.join(config.dataDir, "render-pods")));
  assert.strictEqual(fs.readFileSync(path.join(vol, "brand-kit-snapshot", "products", "flakes", "model", "box.glb"),
    "utf8"), "ok");
  const job0 = await until(async () => { const j = (await call("GET", `/api/jobs/${id}`)).body; return j.state === "running" && j; },
    "running in the room");
  assert.strictEqual(job0.runs[0].room, "cloud");

  const { code, out } = await roomRender(vol, runpod, id, 1, { OE_CLAUDE: path.join(bin, "claude") });
  assert.strictEqual(code, 0, out);
  assert.match(out, /render-job: done/);
  const at = path.join(vol, "jobs", id, "runs", "1");
  const marker = JSON.parse(fs.readFileSync(path.join(at, "run.json"), "utf8"));
  assert.strictEqual(marker.status, "done");
  assert.deepStrictEqual(marker.items, [{ file: "turntable.mp4" }]);
  assert.ok(marker.files.some((f) => f.name === "renders/1/frames/frame_0072.png"));
  // the vision check ran in the room, outside the session's own Claude (no CLAUDECODE)
  assert.ok(!JSON.parse(fs.readFileSync(path.join(at, "renders", "1", "vision-env.json"), "utf8")).includes("CLAUDECODE"));
  // one GPU pod for the one request, rendering in the run's folder on the volume, removed after
  const gpuPods = runpod.calls.filter((c) => c.method === "POST" && c.url === "/v1/pods" && c.body.computeType === "GPU");
  assert.deepStrictEqual(gpuPods.map((c) => [c.body.dockerStartCmd.at(-1), c.body.networkVolumeId, c.body.env]),
    [[`/workspace/jobs/${id}/runs/1/renders/1`, VOL, {}]]);
  assert.ok(runpod.calls.some((c) => c.method === "DELETE" && c.url === "/v1/pods/pod2"));
  assert.ok(!runpod.pods.some((p) => p.id === "pod2"));

  // the Mac lands the preview (not the masters), and with render review off finalizes it
  const done = await until(async () => { const j = (await call("GET", `/api/jobs/${id}`)).body; return j.state === "finalized" && j; },
    "finalized");
  assert.deepStrictEqual(done.items.map((i) => [i.file, i.version, i.run, i.flagged]), [["turntable.mp4", 1, 1, undefined]]);
  const run = path.join(campaign, "jobs", id, "runs", "1");
  assert.strictEqual(fs.readFileSync(path.join(run, "items", "turntable.mp4")).subarray(4, 8).toString(), "ftyp");
  assert.match(fs.readFileSync(path.join(run, "report.md"), "utf8"), /render 1: passed/);
  assert.deepStrictEqual(done.sources, ["runs/1/sources/request.json", "runs/1/sources/scene.blend"]);
  // the run's cost: the GPU pod's and the vision check's
  assert.ok(done.runs[0].cost > 0.002 && done.runs[0].cost < 0.01, String(done.runs[0].cost));
  // the GPU spend came through the room's gate into the campaign's ledger
  const ledger = fs.readFileSync(path.join(campaign, "spend.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  // on the job's run, so a reservation the room leaves open closes with the run on the Mac
  assert.deepStrictEqual(ledger.filter((r) => r.note === "GPU render jobs-" + id + "-runs-1-renders-1")
    .map((r) => [r.kind, r.job, r.run]), [["reserve", id, 1], ["actual", id, 1], ["release", id, 1]]);
  // finalizing brought the kept item's 16-bit masters down
  await until(async () => !(await call("GET", `/api/jobs/${id}`)).body.mastersPending, "the masters");
  assert.ok(fs.existsSync(path.join(run, "renders", "1", "frames", "frame_0072.png")));
  assert.ok(fs.existsSync(path.join(run, "renders", "1", "shadow", "frame_0072.png")));
  // the room's scene build keeps its own log; the pod's render log is blender.log
  assert.match(fs.readFileSync(path.join(run, "renders", "1", "build.log"), "utf8"), /build_scene\.py/);
  assert.match(fs.readFileSync(path.join(run, "renders", "1", "blender.log"), "utf8"), /render\.py/);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(run, "renders", "1", "result.json"), "utf8")).files
    .filter((f) => f.name.endsWith(".log")).map((f) => f.name), ["build.log", "blender.log"]);
  assert.ok(s3.calls.some((c) => c.key.endsWith("renders/1/frames/frame_0072.png") && c.method === "GET"));
});

// a turntable rendered in the room as above, finalized with its masters down: { ...setup, id, bin }
const rendered = async (t) => {
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), "output-runpodctl-"));
  t.after(() => fs.rmSync(bin, { recursive: true, force: true }));
  fs.writeFileSync(path.join(bin, "runpodctl"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  const knobs = {}, ctx = await setup(t, knobs);
  knobs.onCreate = renderPods(ctx.vol, bin);
  const { body: { id } } = await ctx.call("POST", "/api/jobs", { ...JOB, render: TURNTABLE });
  await ctx.call("POST", `/api/jobs/${id}/run`);
  await until(() => ctx.core.of("/prompts")[0], "the prompt");
  await until(async () => (await ctx.call("GET", `/api/jobs/${id}`)).body.state === "running", "running");
  assert.strictEqual((await roomRender(ctx.vol, ctx.runpod, id, 1)).code, 0);
  await until(async () => { const j = (await ctx.call("GET", `/api/jobs/${id}`)).body;
    return j.state === "finalized" && !j.mastersPending; }, "finalized with its masters");
  return { ...ctx, id, bin };
};

test("Blender re-render in Assets on a cloud render job shows the GPU cost and goes to the room: the new " +
  "look renders on GPU pods there and comes back as new versions in review, flagged when its checks fail",
  async (t) => {
    const { call, core, vol, runpod, id, bin } = await rendered(t);
    const assets = `/api/jobs/${id}/assets`;
    const blend = (await call("GET", assets)).body.find((a) => a.source === "runs/1/sources/scene.blend");
    // a pod's worst case is the dearest GPU for the render timeout plus a boot: $0.99/h × (3600 + 600) s;
    // one click may need 4 renders (an infra and two quality retries) of up to 2 pods each
    assert.deepStrictEqual([blend.editable.estimate, blend.editable.perPod], [9.24, 1.155]);
    const r = await call("POST", `${assets}/iterate`, { source: blend.source, action: "blender-rerender",
      params: { preset: "low-key" } });
    assert.strictEqual(r.status, 202, JSON.stringify(r.body));
    const prompt = (await until(() => core.of("/prompts")[1], "run 2's prompt")).body.text;
    assert.ok(prompt.includes(`node /opt/oe/room/render-job.mjs /workspace/jobs/${id} 2`), prompt);
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(vol, "jobs", id, "runs", "2", "render.json"), "utf8")),
      { render: { ...TURNTABLE, ingredients: false, preset: "low-key" }, redo: [], presets: [],
        renderTimeoutMs: 3_600_000, podBootMs: 600_000 });
    await until(async () => (await call("GET", `/api/jobs/${id}`)).body.state === "running", "running");

    // the room's vision check fails every render: two quality retries, then flagged
    fs.writeFileSync(path.join(bin, "claude"), `#!/bin/sh\nexec "${process.execPath}" "${FAKE_CLAUDE}" --fake=visionfail "$@"\n`,
      { mode: 0o755 });
    const { code, out } = await roomRender(vol, runpod, id, 2, { OE_CLAUDE: path.join(bin, "claude") });
    assert.strictEqual(code, 0, out);
    const back = await until(async () => { const j = (await call("GET", `/api/jobs/${id}`)).body;
      return j.state === "ready for review" && j; }, "in review");
    assert.deepStrictEqual(back.items.map((i) => [i.file, i.version, i.run, i.flagged]),
      [["turntable.mp4", 2, 2, "failed"]]);
    assert.strictEqual(back.render.preset, "low-key");
    assert.strictEqual(runpod.calls.filter((c) => c.url === "/v1/pods" && c.method === "POST" &&
      c.body.computeType === "GPU").length, 4);
    assert.match(fs.readFileSync(path.join(vol, "jobs", id, "runs", "2", "report.md"), "utf8"),
      /render 3: checks failed: vision: label does not match the label art/);
  });

const unitRun = (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "output-render-run-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const product = path.join(root, "products", "flakes"), cwd = path.join(root, "run");
  for (const d of ["model", "label"]) fs.mkdirSync(path.join(product, d), { recursive: true });
  fs.writeFileSync(path.join(product, "model", "box.glb"), "ok");
  fs.mkdirSync(cwd);
  return { product, cwd, config: { orgRoot: root, blenderBin: FAKE_BLENDER, claudeBin: FAKE_CLAUDE,
    claudeArgs: ["--fake=ok"], ffmpegBin: "ffmpeg", renderTimeoutMs: 60_000, visionTimeoutMs: 30_000 } };
};

test("a pod's timeout result stays a timeout in result.json", async (t) => {
  const { product, cwd, config } = unitRun(t);
  const frames = async (dir) => {
    fs.writeFileSync(path.join(dir, "result.json"), JSON.stringify({ status: "timeout", files: [] }));
    return { cost: 0.01 };
  };
  await assert.rejects(renderRun(config, { ...TURNTABLE, ingredients: false }, cwd, product,
    { env: process.env, blenderEnv: process.env }, [], frames), { message: "Blender failed twice: render.py: timeout", cost: 0.02 });
  const result = JSON.parse(fs.readFileSync(path.join(cwd, "renders", "2", "result.json"), "utf8"));
  assert.deepStrictEqual([result.status, result.error], ["timeout", "render.py: timeout"]);
});

test("a custom preset with a Mac HDRI is refused for a cloud render (409), fine on the Mac", async (t) => {
  const { call } = await setup(t);
  const spec = { world: { color: [0.2, 0.3, 0.8], strength: 0.4 }, lights: [{ position: [2, -3, 3], energy: 100, size: 2 }] };
  assert.strictEqual((await call("POST", "/api/presets", { name: "blue-hdri", display: "Blue", hdri: "/Library/blue.exr",
    spec })).status, 201);
  assert.strictEqual((await call("POST", "/api/presets", { name: "plain", display: "Plain", spec })).status, 201);
  const draft = { ...TURNTABLE, detail: "draft", preset: "blue-hdri" };
  assert.deepStrictEqual(await call("POST", "/api/jobs", { ...JOB, render: draft }),
    { status: 409, body: { error: "lighting preset blue-hdri uses an HDRI on this Mac; a cloud render can't reach it" } });
  assert.strictEqual((await call("POST", "/api/jobs", { ...JOB, render: { ...draft, preset: "plain" } })).status, 201);
  assert.strictEqual((await call("POST", "/api/jobs", { ...JOB, campaign: "acme/local", render: draft })).status, 201);
});

test("a cloud re-render that fails puts the job back as it was, with the error", async (t) => {
  const { call, core, s3, id } = await rendered(t);
  const blend = "runs/1/sources/scene.blend";
  assert.strictEqual((await call("POST", `/api/jobs/${id}/assets/iterate`, { source: blend, action: "blender-rerender",
    params: { preset: "low-key" } })).status, 202);
  await until(() => core.of("/prompts")[1], "run 2's prompt");
  await until(async () => (await call("GET", `/api/jobs/${id}`)).body.state === "running", "running");
  s3.put(`${VOL}/jobs/${id}/runs/2/run.json`, JSON.stringify({ status: "failed", error: "Blender failed twice", files: [] }));
  const back = await until(async () => { const j = (await call("GET", `/api/jobs/${id}`)).body;
    return j.error && j; }, "the failure");
  assert.deepStrictEqual([back.state, back.error, back.render.preset], ["finalized", "Blender failed twice", "soft-box"]);
});

test("a stopped room render removes its live GPU pod, says stopped in run.json, and the Mac closes the GPU " +
  "reservation at its worst case", async (t) => {
  const { runpod, core, call, campaign, vol } = await setup(t);
  const { body: { id } } = await call("POST", "/api/jobs", { ...JOB, render: TURNTABLE });
  await call("POST", `/api/jobs/${id}/run`);
  await until(() => core.of("/prompts")[0], "the prompt");
  await until(async () => (await call("GET", `/api/jobs/${id}`)).body.state === "running", "running");
  // the GPU pod never renders: the room's command is still waiting on it when the stop comes
  const room = spawn(process.execPath, [path.join(REPO, "room", "render-job.mjs"), path.join(vol, "jobs", id), "1"], {
    env: { PATH: process.env.PATH, OE_RUNPOD_API_KEY: RUNPOD, OE_RUNPOD_URL: runpod.urls.runpodUrl,
      OE_RUNPOD_GRAPHQL_URL: runpod.urls.runpodGraphqlUrl, OE_VOLUME_ID: VOL, OE_CLAUDE: FAKE_CLAUDE,
      BLENDER: FAKE_BLENDER, OE_POD_POLL_MS: "20", OE_KEYS_FILE: path.join(vol, "no-keys.env") } });
  const exited = new Promise((r) => room.on("close", r));
  const gpuPod = await until(() => runpod.pods.find((p) => p.name?.startsWith("oe-render-")), "the GPU pod");
  assert.strictEqual((await call("POST", `/api/jobs/${id}/stop`)).status, 200);
  room.kill("SIGTERM"); // what the room's stop does to the session's command
  await exited;
  assert.ok(runpod.calls.some((c) => c.method === "DELETE" && c.url === `/v1/pods/${gpuPod.id}`));
  const marker = JSON.parse(fs.readFileSync(path.join(vol, "jobs", id, "runs", "1", "run.json"), "utf8"));
  assert.deepStrictEqual([marker.status, marker.error], ["failed", "stopped"]);
  // the stop's ledger close brought the room's open GPU reservation in and settled it at its worst case
  const all = () => fs.readFileSync(path.join(campaign, "spend.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  const lines = () => { const sp = all().find((r) => r.note?.startsWith("GPU render"))?.id;
    return all().filter((r) => sp && r.id === sp); };
  const gpu = await until(() => lines().length === 3 && lines(), "the GPU lines");
  assert.deepStrictEqual(gpu.map((r) => [r.kind, r.job, r.run]), [["reserve", id, 1], ["actual", id, 1], ["release", id, 1]]);
  assert.strictEqual(gpu[1].usd, gpu[0].usd);
});
