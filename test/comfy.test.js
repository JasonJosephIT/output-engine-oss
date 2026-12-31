import { test } from "node:test";
import assert from "node:assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { comfyFloor, resumeComfy, runComfy } from "../comfy.js";
import { createServer } from "../server.js";
import { ledgerLines, listPending, readPending } from "../plugins/output-engine/lib/common.mjs";
import { COMFY_KEY, fakeComfy, PNG } from "./fake-comfy.js";

const HERE = path.dirname(fileURLToPath(import.meta.url)), WORKFLOWS = path.join(HERE, "fixtures", "comfy");

// a campaign folder with keys.env, a reference image and a run folder; cap: the campaign's spend cap
const setup = (t, { cap } = {}) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "output-comfy-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const campaign = path.join(root, "campaign"), cwd = path.join(campaign, "jobs", "j", "runs", "1");
  fs.mkdirSync(path.join(cwd, "items"), { recursive: true });
  fs.mkdirSync(path.join(campaign, "refs"));
  fs.writeFileSync(path.join(campaign, "refs", "pack.png"), "pack bytes");
  fs.writeFileSync(path.join(root, "keys.env"), `COMFY_CLOUD_API_KEY=${COMFY_KEY}\n`);
  if (cap !== undefined) fs.writeFileSync(path.join(campaign, "spend.json"), JSON.stringify({ cap }));
  const ledger = path.join(campaign, "spend.jsonl");
  return { root, campaign, cwd, ledger, ctl: { ledger, job: "j", run: 1, signal: new AbortController().signal } };
};
const configOf = (root, url, o = {}) => ({ comfyUrl: url, comfyWorkflows: WORKFLOWS, comfyPollMs: 5,
  comfyTimeoutMs: 5000, comfyUsdPerGpuSecond: 0.00126, keysFile: path.join(root, "keys.env"), ...o });
const SPEC = { workflow: "tiny", inputs: { prompt: "a cereal box on a beach", seed: 7, width: 768, height: 1024 },
  images: { image: "refs/pack.png" }, estimate: 0.4 };
const ASSET = { __type: "core/ASSET", info: { id: "a-in-1" } };

test("comfy: upload an asset, submit a job with inputs set by node id, poll, download, settle GPU time", async (t) => {
  const comfy = await fakeComfy(t);
  const { root, campaign, cwd, ledger, ctl } = setup(t);
  const out = await runComfy(configOf(root, comfy.url), SPEC, cwd, campaign, ctl);

  // 2000 ms of GPU at $0.00126/s; the latent output is not downloaded
  assert.deepStrictEqual(out, { items: ["tiny.png"], cost: 0.00252 });
  assert.deepStrictEqual(fs.readFileSync(path.join(cwd, "items", "tiny.png")), PNG);
  const upload = comfy.calls.find((c) => c.path === "/api/v2/assets");
  assert.match(upload.type, /^multipart\/form-data/);
  for (const part of [/name="file"; filename="pack.png"/, /pack bytes/, /name="content_type"\r\n\r\nimage\/png/,
    /name="file_path"\r\n\r\npack.png/]) assert.match(upload.body, part);
  const sent = comfy.calls.find((c) => c.path === "/api/v2/jobs");
  assert.ok(sent.idem, "an Idempotency-Key goes with the submit");
  const { workflow: submitted, extra_data } = JSON.parse(sent.body);
  assert.deepStrictEqual(extra_data, { api_key_comfy_org: COMFY_KEY });
  assert.strictEqual(submitted["6"].inputs.text, "a cereal box on a beach");
  assert.strictEqual(submitted["3"].inputs.seed, 7);
  assert.deepStrictEqual([submitted["5"].inputs.width, submitted["5"].inputs.height], [768, 1024]);
  assert.deepStrictEqual(submitted["10"].inputs.image, ASSET);
  assert.strictEqual(submitted["4"].inputs.ckpt_name, "tiny.safetensors");
  // a 429 poll is asked again; polled until succeeded
  assert.strictEqual(comfy.calls.filter((c) => c.path === "/api/v2/jobs/j-1").length, 3);
  assert.deepStrictEqual(comfy.calls.filter((c) => c.path.startsWith("/signed/")).map((c) => [c.path, c.key]),
    [["/signed/oe_00001_.png", null]]);
  // every API call carried the key; the submitted workflow is kept in sources/ without it
  assert.ok(comfy.calls.filter((c) => c.path.startsWith("/api/")).every((c) => c.key === `Bearer ${COMFY_KEY}`));
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(cwd, "sources", "tiny.api.json"), "utf8")), submitted);
  assert.ok(!fs.readdirSync(cwd, { recursive: true }).some((f) =>
    fs.statSync(path.join(cwd, f)).isFile() && fs.readFileSync(path.join(cwd, f), "utf8").includes(COMFY_KEY)));
  assert.match(fs.readFileSync(path.join(cwd, "report.md"), "utf8"), /j-1[\s\S]*2000 ms/);

  assert.deepStrictEqual(ledgerLines(ledger).map((l) => [l.kind, l.provider, l.usd, l.job, l.run]),
    [["reserve", "comfy-cloud", 0.4, "j", 1], ["actual", "comfy-cloud", 0.00252, "j", 1],
      ["release", "comfy-cloud", 0.4, "j", 1]]);
});

test("comfy: a graph with a Partner Node settles at its estimate", async (t) => {
  const comfy = await fakeComfy(t);
  const { root, campaign, cwd, ctl } = setup(t);
  const out = await runComfy(configOf(root, comfy.url), { workflow: "partner", inputs: { prompt: "icons" },
    estimate: 0.3 }, cwd, campaign, ctl);
  assert.deepStrictEqual(out, { items: ["partner.png"], cost: 0.3 });
});

test("comfy: the spend cap blocks a run before anything is uploaded or submitted", async (t) => {
  const comfy = await fakeComfy(t);
  const { root, campaign, cwd, ledger, ctl } = setup(t, { cap: 0.25 });
  await assert.rejects(runComfy(configOf(root, comfy.url), SPEC, cwd, campaign, ctl), /does not fit/);
  assert.deepStrictEqual(comfy.calls, []);
  assert.deepStrictEqual(ledgerLines(ledger).map((l) => l.kind), ["refused"]);
});

test("comfy: a failed job settles its estimate and says why; bad specs fail before any spend", async (t) => {
  const comfy = await fakeComfy(t, { finish: "failed" });
  const { root, campaign, cwd, ledger, ctl } = setup(t);
  const config = configOf(root, comfy.url);
  await assert.rejects(runComfy(config, SPEC, cwd, campaign, ctl), (e) =>
    /j-1 failed: ModelDownloadError/.test(e.message) && e.cost === 0.4);
  assert.deepStrictEqual(ledgerLines(ledger).filter((l) => l.kind === "actual").map((l) => l.usd), [0.4]);

  const before = comfy.calls.length;
  fs.writeFileSync(path.join(campaign, "refs", "notes.txt"), "x");
  for (const [spec, why] of [[{ ...SPEC, workflow: "../tiny" }, /workflow/],
    [{ ...SPEC, workflow: "missing" }, /missing/],
    [{ ...SPEC, inputs: { colour: "red" } }, /colour/],
    [{ ...SPEC, images: { image: "../keys.env" } }, /outside/],
    [{ ...SPEC, images: { image: "refs/notes.txt" } }, /not a png/]])
    await assert.rejects(runComfy(config, spec, cwd, campaign, ctl), why);
  await assert.rejects(runComfy({ ...config, keysFile: path.join(root, "none.env") }, SPEC, cwd, campaign, ctl),
    /COMFY_CLOUD_API_KEY/);
  assert.strictEqual(comfy.calls.length, before);
  assert.strictEqual(ledgerLines(ledger).length, 3);
});

test("comfy: a free account's 403 says a paid plan is needed and costs nothing", async (t) => {
  const comfy = await fakeComfy(t, { plan: false });
  const { root, campaign, cwd, ledger, ctl } = setup(t);
  await assert.rejects(runComfy(configOf(root, comfy.url), SPEC, cwd, campaign, ctl), (e) =>
    /paid Comfy Cloud plan/.test(e.message) && e.cost === 0);
  assert.deepStrictEqual(ledgerLines(ledger).filter((l) => l.kind === "actual").map((l) => l.usd), [0]);
});

test("comfy: a stop cancels the submitted job", async (t) => {
  const comfy = await fakeComfy(t, { finish: "running" });
  const { root, campaign, cwd, ctl } = setup(t);
  const abort = new AbortController();
  const run = runComfy(configOf(root, comfy.url, { comfyPollMs: 50 }), SPEC, cwd, campaign, { ...ctl, signal: abort.signal });
  run.catch(() => {});
  for (const end = Date.now() + 5000; !comfy.calls.some((c) => c.path === "/api/v2/jobs/j-1") && Date.now() < end;)
    await new Promise((r) => setTimeout(r, 5));
  abort.abort();
  await assert.rejects(run, (e) => e.cost === 0.4);
  assert.ok(comfy.calls.some((c) => c.method === "POST" && c.path === "/api/v2/jobs/j-1/cancel"));
});

const SHIPPED = path.join(HERE, "..", "plugins", "output-engine", "comfy", "workflows");
const floor = (workflow, inputs = {}) => comfyFloor({ comfyWorkflows: SHIPPED }, { workflow, inputs });
const PRICED = [["still-nano-banana-pro", {}, 0.16], ["still-nano-banana-pro", { resolution: "4K" }, 0.29],
  ["character-sheet-nbp", {}, 0.48], ["character-sheet-nbp", { resolution: "4K" }, 0.87], ["brand-icons-grid", {}, 0.29],
  ["ad-recompose", {}, 0.16], ["icon-vector-recraft", {}, 0.11], ["i2v-wan22", {}, 0.25],
  ["i2v-kling", {}, 0.42], ["i2v-kling", { duration: 10 }, 0.84], ["i2v-kling", { duration: "10" }, 0.84],
  ["i2v-kling", { resolution: "1080p" }, 0.56], ["i2v-kling", { audio: true }, 0.63], ["i2v-kling", { audio: "false" }, 0.42],
  ["i2v-kling", { resolution: "4k" }, 2.1], ["i2v-kling", { resolution: "4k", audio: true }, 2.1],
  ["video-multishot-kling", {}, 1.26], ["video-multishot-kling", { resolution: "4k" }, 6.3],
  // shots longer than the stated duration count
  ["video-multishot-kling", { duration: 3 }, 1.26], ["video-reframe-kling", {}, 1.26],
  ["video-reframe-kling", { seconds: 5, resolution: "1080p" }, 0.84],
  // what can't be read is priced at the dearest it can be
  ["i2v-kling", { duration: "soon" }, 1.26], ["i2v-kling", { duration: 0 }, 1.26], ["i2v-kling", { duration: -5 }, 1.26],
  ["i2v-kling", { duration: null, resolution: "huge" }, 6.3], ["still-nano-banana-pro", { resolution: ["2K"] }, 0.16],
  ["still-nano-banana-pro", { resolution: null }, 0.29]];

test("comfy: the floor prices a workflow from its inputs; a Partner Node with no known price can't run", (t) => {
  for (const [slug, inputs, usd] of PRICED) assert.strictEqual(floor(slug, inputs), usd, `${slug} ${JSON.stringify(inputs)}`);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "output-comfy-floor-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, "new.json"), JSON.stringify({ 1: { class_type: "VeoVideoNode", inputs: {} } }));
  fs.writeFileSync(path.join(dir, "new.map.json"), "{}");
  assert.throws(() => comfyFloor({ comfyWorkflows: dir }, { workflow: "new" }), /no price is known for VeoVideoNode/);
});

test("comfy: an estimate under the price is raised to it, and a $0 cap stops the run", async (t) => {
  const comfy = await fakeComfy(t);
  const { root, campaign, cwd, ledger, ctl } = setup(t, { cap: 0 });
  const config = configOf(root, comfy.url), spec = { workflow: "partner", inputs: { prompt: "x" }, estimate: 0 };
  await assert.rejects(runComfy(config, spec, cwd, campaign, ctl), /does not fit/);
  assert.deepStrictEqual(comfy.calls, []);
  fs.writeFileSync(path.join(campaign, "spend.json"), '{"cap":1}');
  assert.strictEqual((await runComfy(config, spec, cwd, campaign, ctl)).cost, 0.29);
  assert.deepStrictEqual(ledgerLines(ledger).map((l) => [l.kind, l.usd]),
    [["refused", 0.29], ["reserve", 0.29], ["actual", 0.29], ["release", 0.29]]);
});

const submits = (comfy) => comfy.calls.filter((c) => c.method === "POST" && c.path === "/api/v2/jobs").length;

test("comfy: dropped polls are asked again; a poll down for good leaves the job on record for resumeComfy", async (t) => {
  const comfy = await fakeComfy(t);
  const { root, campaign, cwd, ledger, ctl } = setup(t);
  const config = configOf(root, comfy.url);
  comfy.drop = 3;
  assert.deepStrictEqual(await runComfy(config, SPEC, cwd, campaign, ctl), { items: ["tiny.png"], cost: 0.00252 });
  assert.deepStrictEqual(listPending(cwd), []);

  comfy.drop = Infinity;
  await assert.rejects(runComfy(config, SPEC, cwd, campaign, ctl), (e) =>
    e.pending === "j-1" && e.cost === 0.4 && /j-1/.test(e.message));
  comfy.drop = 0;
  fs.rmSync(path.join(cwd, "items", "tiny.png"));
  const bought = submits(comfy), booked = ledgerLines(ledger).length;
  assert.deepStrictEqual(await resumeComfy(config, readPending(cwd, "j-1"), cwd, ctl), { items: ["tiny.png"], cost: 0, booked: 0.4 });
  assert.deepStrictEqual(fs.readFileSync(path.join(cwd, "items", "tiny.png")), PNG);
  assert.strictEqual(submits(comfy), bought);
  assert.strictEqual(ledgerLines(ledger).length, booked);
  assert.deepStrictEqual(listPending(cwd), []);
});

test("comfy: a submit whose answer is lost is booked and not sent again", async (t) => {
  const comfy = await fakeComfy(t);
  const { root, campaign, cwd, ctl } = setup(t);
  comfy.dropSubmit = true;
  await assert.rejects(runComfy(configOf(root, comfy.url), SPEC, cwd, campaign, ctl), (e) =>
    e.cost === 0.4 && /may have taken the job/.test(e.message));
  assert.strictEqual(submits(comfy), 1);
});

test("comfy: resuming a job that failed, or that Comfy no longer has, drops its record", async (t) => {
  for (const end of [{ finish: "failed" }, { gone: true }]) {
    const comfy = await fakeComfy(t);
    const { root, campaign, cwd, ledger, ctl } = setup(t);
    const config = configOf(root, comfy.url);
    comfy.drop = Infinity;
    await assert.rejects(runComfy(config, SPEC, cwd, campaign, ctl));
    Object.assign(comfy, { drop: 0 }, end);
    await assert.rejects(resumeComfy(config, readPending(cwd, "j-1"), cwd, ctl), (e) => !e.pending);
    assert.deepStrictEqual(listPending(cwd), []);
    assert.deepStrictEqual(ledgerLines(ledger).filter((l) => l.kind === "actual").map((l) => l.usd), [0.4]);
  }
});

// A temp engine with org acme (DESIGN.md locked) and campaign spring holding refs/pack.png, its keys.env
// holding the Comfy key, the fake Comfy behind it and claude the fake in `mode`; cap: spring's spend cap.
const engine = async (t, { mode = "ok", cap } = {}) => {
  const comfy = await fakeComfy(t);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "output-comfy-job-"));
  let server;
  t.after(async () => {
    await new Promise((r) => server ? server.close(r) : r());
    // Windows won't remove a folder while the engine's index is open in it, and that must not fail a test that passed
    try { fs.rmSync(root, { recursive: true, force: true }); } catch (e) { if (process.platform !== "win32") throw e; }
  });
  const orgRoot = path.join(root, "orgs"), campaign = path.join(orgRoot, "acme", "spring");
  fs.mkdirSync(path.join(campaign, "refs"), { recursive: true });
  fs.writeFileSync(path.join(campaign, "campaign.json"), JSON.stringify({ stages: "off" }));
  fs.writeFileSync(path.join(campaign, "refs", "pack.png"), "pack bytes");
  if (cap !== undefined) fs.writeFileSync(path.join(campaign, "spend.json"), JSON.stringify({ cap }));
  fs.mkdirSync(path.join(orgRoot, "acme", "brand-kit"), { recursive: true });
  fs.writeFileSync(path.join(orgRoot, "acme", "brand-kit", "DESIGN.md"), "---\nstatus: locked\n---\n");
  fs.writeFileSync(path.join(root, "keys.env"), `COMFY_CLOUD_API_KEY=${COMFY_KEY}\n`);
  server = createServer({ dataDir: path.join(root, "data"), orgRoot, tokenFile: path.join(root, "token"),
    claudeBin: path.join(HERE, "fake-claude.js"), claudeArgs: [`--fake=${mode}`], ...configOf(root, comfy.url) });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const headers = { authorization: `Bearer ${fs.readFileSync(path.join(root, "token"), "utf8")}`,
    "content-type": "application/json" };
  const call = async (method, p, body, h = headers) => {
    const res = await fetch(base + p, { method, headers: h, body: body && JSON.stringify(body) });
    return { status: res.status, body: await res.json() };
  };
  // the job once its run n has ended (10 s at most)
  const settled = async (id, n = 1) => {
    let j;
    for (const end = Date.now() + 45_000; Date.now() < end; await new Promise((r) => setTimeout(r, 25))) {
      j = (await call("GET", `/api/jobs/${id}`)).body;
      if (j.runs[n - 1]?.ended && !["starting", "running"].includes(j.state)) return j;
    }
    return j;
  };
  return { comfy, campaign, base, call, settled, ledger: path.join(campaign, "spend.jsonl") };
};
const JOB = { campaign: "acme/spring", title: "Beach still", stages: ["generate"], criteria: "On brand" };

test("a comfy job runs on the Mac through run_job and waits for review", async (t) => {
  const { call, settled } = await engine(t);
  assert.strictEqual((await call("POST", "/api/jobs", { ...JOB, comfy: { workflow: "../x" } })).status, 400);
  assert.strictEqual((await call("POST", "/api/jobs", { ...JOB, comfy: { workflow: "tiny", inputs: [] } })).status, 400);
  const { status, body: made } = await call("POST", "/api/jobs", { ...JOB,
    comfy: { workflow: "tiny", inputs: { prompt: "a box" }, images: { image: "refs/pack.png" } } });
  assert.strictEqual(status, 201);
  // the estimate defaults so run_job's spend check sees it
  assert.strictEqual(made.estimate, 1);
  assert.strictEqual((await call("POST", `/api/jobs/${made.id}/run`)).status, 200);
  const j = await settled(made.id);
  assert.strictEqual(j.state, "ready for review", j.error);
  assert.deepStrictEqual(j.items.map((i) => [i.file, i.run]), [["tiny.png", 1]]);
  assert.strictEqual(j.runs[0].agent.harness, "comfy-cloud");
  assert.strictEqual(j.cost, 0.00252);
});

test("an agent run generates through comfy-bridge: the engine runs it in the run's ledger, with its own key",
  async (t) => {
    const { comfy, campaign, call, settled, ledger, base } = await engine(t, { mode: "comfy" });
    const { body: { id } } = await call("POST", "/api/jobs", JOB);
    await call("POST", `/api/jobs/${id}/run`);
    const j = await settled(id);
    assert.strictEqual(j.state, "ready for review", j.error);
    const run = path.join(campaign, "jobs", id, "runs", "1");
    const exit = fs.readFileSync(path.join(run, "comfy-exit.txt"), "utf8");
    assert.strictEqual(exit.split("\n")[0], "0", exit);
    const out = JSON.parse(fs.readFileSync(path.join(run, "comfy.json"), "utf8"));
    assert.strictEqual(out.cost, 0.00252);
    assert.match(out.files[0], /^generated[\\/]comfy[\\/]\d{8}-\d{6}-tiny\.png$/);
    assert.deepStrictEqual(fs.readFileSync(path.join(run, out.files[0])), PNG);
    assert.strictEqual(JSON.parse(fs.readFileSync(path.join(run, out.files[0] + ".json"), "utf8")).tool, "comfy-cloud");
    assert.ok(comfy.calls.some((c) => c.path === "/api/v2/jobs" && c.key === `Bearer ${COMFY_KEY}`));
    assert.deepStrictEqual(ledgerLines(ledger).map((l) => [l.kind, l.provider, l.usd, l.job, l.run]),
      [["reserve", "comfy-cloud", 0.4, id, 1], ["actual", "comfy-cloud", 0.00252, id, 1],
        ["release", "comfy-cloud", 0.4, id, 1]]);
    // the agent never saw the Comfy key
    assert.ok(!fs.readFileSync(path.join(run, "env-comfy.json"), "utf8").includes(COMFY_KEY));
    // a finished run's token is gone, and the engine token alone does not open the route
    const token = JSON.parse(fs.readFileSync(path.join(run, "env-comfy.json"), "utf8")).OE_RUN_TOKEN;
    const spec = { workflow: "tiny", inputs: { prompt: "x" }, estimate: 0.1 };
    assert.strictEqual((await call("POST", "/api/run-comfy", spec, { authorization: `Bearer ${token}`,
      "content-type": "application/json" })).status, 401);
    assert.strictEqual((await call("POST", "/api/run-comfy", spec)).status, 401);
    const res = await fetch(`${base}/api/run-comfy`, { method: "POST", body: "{}", headers: {
      authorization: `Bearer ${token}`, "content-type": "application/json", origin: "http://localhost:4317" } });
    assert.strictEqual(res.status, 403);
  });

test("an agent's comfy call over the cap exits 4 and pauses the job for approve_spend", async (t) => {
  const { comfy, campaign, call, settled } = await engine(t, { mode: "comfy", cap: 0.1 });
  const { body: { id } } = await call("POST", "/api/jobs", JOB);
  await call("POST", `/api/jobs/${id}/run`);
  const j = await settled(id);
  const exit = fs.readFileSync(path.join(campaign, "jobs", id, "runs", "1", "comfy-exit.txt"), "utf8");
  assert.match(exit, /^4\n.*does not fit/s);
  assert.strictEqual(j.state, "queued");
  assert.deepStrictEqual(j.needsApproval, { usd: 0.4, remaining: 0.1 });
  assert.ok(!comfy.calls.some((c) => c.path.startsWith("/api/v2/")));
});

test("a comfy job's estimate can't go under its workflow's price, at its creation or in an edit", async (t) => {
  const { call } = await engine(t);
  const { status, body: job } = await call("POST", "/api/jobs", { ...JOB, estimate: 0, comfy: { workflow: "partner", inputs: { prompt: "x" } } });
  assert.strictEqual(status, 201);
  assert.strictEqual(job.estimate, 0.29);
  await call("PATCH", `/api/jobs/${job.id}`, { estimate: 0 });
  assert.strictEqual((await call("GET", `/api/jobs/${job.id}`)).body.estimate, 0.29);
  await call("PATCH", `/api/jobs/${job.id}`, { estimate: 0.5 });
  assert.strictEqual((await call("GET", `/api/jobs/${job.id}`)).body.estimate, 0.5);
});

test("running a comfy job again collects the clip its last run lost instead of buying another", async (t) => {
  const { comfy, call, settled, ledger } = await engine(t);
  const { body: { id } } = await call("POST", "/api/jobs", { ...JOB, estimate: 0.3, comfy: { workflow: "partner", inputs: { prompt: "x" } } });
  comfy.drop = Infinity;
  await call("POST", `/api/jobs/${id}/run`);
  const lost = await settled(id);
  assert.strictEqual(lost.state, "failed");
  assert.match(lost.error, /j-1.*run this job again to collect it/);
  comfy.drop = 0;
  await call("POST", `/api/jobs/${id}/run`);
  const j = await settled(id, 2);
  assert.strictEqual(j.state, "ready for review", j.error);
  assert.deepStrictEqual(j.items.map((i) => [i.file, i.run]), [["partner.png", 2]]);
  assert.strictEqual(submits(comfy), 1);
  assert.deepStrictEqual(ledgerLines(ledger).map((l) => [l.kind, l.usd]), [["reserve", 0.3], ["actual", 0.3], ["release", 0.3]]);
  assert.strictEqual(j.cost, 0.3);
});

test("an agent's lost comfy call is listed and collected over the engine's route", async (t) => {
  // six dropped polls end the first call; comfyresume then lists and resumes it in the same run
  const { comfy, campaign, call, settled, ledger } = await engine(t, { mode: "comfy,comfyresume" });
  comfy.drop = 6;
  const { body: { id } } = await call("POST", "/api/jobs", JOB);
  await call("POST", `/api/jobs/${id}/run`);
  const j = await settled(id);
  assert.strictEqual(j.state, "ready for review", j.error);
  const run = path.join(campaign, "jobs", id, "runs", "1");
  assert.match(fs.readFileSync(path.join(run, "comfy-exit.txt"), "utf8"), /^1\n.*comfy\.mjs resume j-1/s);
  const { list, made, left } = JSON.parse(fs.readFileSync(path.join(run, "comfy-resume.json"), "utf8"));
  assert.deepStrictEqual(list.map((r) => r.id), ["j-1"]);
  assert.deepStrictEqual([made.cost, made.booked], [0, 0.4]);
  assert.deepStrictEqual(fs.readFileSync(path.join(run, made.files[0])), PNG);
  assert.deepStrictEqual(left, []);
  assert.strictEqual(submits(comfy), 1);
  assert.deepStrictEqual(ledgerLines(ledger).map((l) => [l.kind, l.usd]), [["reserve", 0.4], ["actual", 0.4], ["release", 0.4]]);
});
