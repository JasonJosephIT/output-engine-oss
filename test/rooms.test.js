import { test } from "node:test";
import assert from "node:assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createServer } from "../server.js";
import { fakeS3, S3_ACCESS, S3_SECRET } from "./fake-s3.js";
import { fakeCore, fakeRunpod, MGMT, RUNPOD } from "./fake-room.js";

const OAUTH = "fk-ant-oat01-shared-0123456789", VOL = "vol1", CAMPAIGN_KEY = "fk-or-v1-campaign-0123456789";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const HEX = Buffer.from("acme/spring").toString("hex");

// A cloud campaign acme/spring on VOL with a locked brand kit, over fake Runpod, Core and S3.
const setup = async (t, knobs) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "output-rooms-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const orgRoot = path.join(root, "orgs"), campaign = path.join(orgRoot, "acme", "spring");
  fs.mkdirSync(campaign, { recursive: true });
  fs.mkdirSync(path.join(orgRoot, "acme", "local"), { recursive: true });
  fs.mkdirSync(path.join(orgRoot, "acme", "brand-kit"), { recursive: true });
  fs.writeFileSync(path.join(orgRoot, "acme", "brand-kit", "DESIGN.md"), "---\nstatus: locked\n---\n");
  // the shared campaign stages (#44) are not under test here
  fs.writeFileSync(path.join(campaign, "campaign.json"), JSON.stringify({ stages: "off", cloud: true,
    volume: { id: VOL, dataCenter: "EU-RO-1", sizeGb: 20 }, openrouterKey: { hash: "h1", since: "2026-10-15T00:00:00Z" } }));
  fs.writeFileSync(path.join(root, "keys.env"), `RUNPOD_API_KEY=${RUNPOD}\nOPENROUTER_MANAGEMENT_KEY=${MGMT}\n` +
    `RUNPOD_S3_ACCESS_KEY=${S3_ACCESS}\nRUNPOD_S3_SECRET=${S3_SECRET}\nCLAUDE_CODE_OAUTH_TOKEN=${OAUTH}\n`);
  // the campaign's own OpenRouter key, as cloud.js keeps it
  fs.mkdirSync(path.join(root, "data", "campaign-keys"), { recursive: true });
  fs.writeFileSync(path.join(root, "data", "campaign-keys", "acme__spring.env"), `OPENROUTER_API_KEY=${CAMPAIGN_KEY}\n`);
  const runpod = await fakeRunpod(t, knobs), core = await fakeCore(t, runpod.pods), s3 = await fakeS3(t);
  const config = { dataDir: path.join(root, "data"), orgRoot, tokenFile: path.join(root, "engine-token"),
    keysFile: path.join(root, "keys.env"), s3Url: s3.url, pullEveryMs: 50, roomUrl: core.roomUrl, roomPollMs: 20,
    roomGoneGraceMs: 100,
    roomImage: "ghcr.io/example-org/oe-room:abc123", claudeBin: "/usr/bin/false", ...runpod.urls };
  // an engine over this org root; several may run one after another (a restart)
  const boot = async () => {
    const server = createServer(config);
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${server.address().port}`;
    const auth = { authorization: `Bearer ${fs.readFileSync(config.tokenFile, "utf8")}` };
    const call = async (method, p, body) => {
      const res = await fetch(base + p, { method, headers: { ...auth, "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body) });
      return { status: res.status, body: await res.json() };
    };
    const close = () => new Promise((r) => { server.closeAllConnections(); server.close(r); });
    t.after(close);
    return { call, base, auth, close };
  };
  const ledger = () => fs.readFileSync(path.join(campaign, "spend.jsonl"), "utf8").trim().split("\n")
    .map((l) => JSON.parse(l));
  return { runpod, core, s3, boot, ledger, campaign, config };
};
const until = async (f, what) => {
  for (let i = 0; i < 600; i++) { const v = await f(); if (v) return v; await sleep(25); }
  assert.fail(`timed out waiting for ${what}`);
};
const jobOf = (call, id) => call("GET", `/api/jobs/${id}`).then((r) => r.body);
// the room's work: a return package on the volume, run.json last. report: report.md's text;
// spend: the room's own spend ledger lines, written beside the job's runs
const finish = (s3, id, n, { report = "# report\n", spend } = {}) => {
  const at = (f) => `${VOL}/jobs/${id}/runs/${n}/${f}`;
  if (spend) s3.put(`${VOL}/jobs/${id}/spend.jsonl`, spend.map((l) => JSON.stringify(l) + "\n").join(""));
  const files = { "items/hero.png": "png", "report.md": report, "handoff.md": "# handoff\n" };
  for (const [f, v] of Object.entries(files)) s3.put(at(f), v);
  s3.put(at("run.json"), JSON.stringify({ status: "done",
    files: Object.entries(files).map(([name, v]) => ({ name, bytes: v.length })) }));
};
const lines = (sid, n) => [{ type: "system", subtype: "init", model: "claude-opus-5-5" },
  { type: "assistant", message: { content: [{ type: "text", text: `hello from the room ${n}` }] } },
  { type: "result", result: "done", total_cost_usd: 0.25 }];
// a job made and run in acme/spring; resolves once the room got its prompt
const runJob = async (call) => {
  const { body: job } = await call("POST", "/api/jobs", { campaign: "acme/spring", title: "Hero", stages: ["copy"],
    criteria: "One hero still" });
  const run = await call("POST", `/api/jobs/${job.id}/run`);
  assert.strictEqual(run.status, 200, JSON.stringify(run.body));
  return job.id;
};

test("a cloud job runs in its own room: the pod is made from the room spec, Core is signed in and " +
  "prompted, the agent's events reach the job's stream, the puller lands the package, review works, and " +
  "the room hours are in the ledger", async (t) => {
  const { runpod, core, s3, boot, ledger, config } = await setup(t);
  const { call, base, auth } = await boot();
  const id = await runJob(call);

  await until(() => core.of("/prompts").length, "the prompt");
  const [made] = runpod.calls.filter((c) => c.method === "POST" && c.url === "/v1/pods").map((c) => c.body);
  const { env, ...spec } = made;
  assert.deepStrictEqual(spec, { name: `oe-room-${id}`, computeType: "CPU", cpuFlavorIds: ["cpu3g"], vcpuCount: 2,
    cloudType: "SECURE", dataCenterIds: ["EU-RO-1"], networkVolumeId: VOL, volumeMountPath: "/workspace",
    imageName: "ghcr.io/example-org/oe-room:abc123", containerDiskInGb: 20, ports: ["9840/http"] });
  const { CLOUDROOM_TOKEN, ...rest } = env;
  assert.match(CLOUDROOM_TOKEN, /^[0-9a-f]{64}$/);
  assert.deepStrictEqual(rest, { OE_JOB: id, OE_ROOM_TIMEOUT_S: "10800", OE_SPEND_LEDGER: `/workspace/jobs/${id}/spend.jsonl`,
    OE_VOLUME_ID: VOL, OE_DATA_CENTER: "EU-RO-1",
    OPENROUTER_API_KEY: `{{ RUNPOD_SECRET_oe_OPENROUTER_${HEX} }}`,
    ...Object.fromEntries(["OE_RUNPOD_API_KEY", "KLING_API_KEY", "TYPESAFE_API_KEY", "HIVE_API_KEY",
      "ELEVENLABS_API_KEY"].map((k) => [k, `{{ RUNPOD_SECRET_oe_${k} }}`])) });
  assert.ok(!JSON.stringify(made).includes(RUNPOD) && !JSON.stringify(made).includes(OAUTH), "no key in the spec");

  const posts = core.calls.filter((c) => c.method === "POST").map((c) => [c.pod, c.route]);
  const sid = `cr_${id}-r1`;
  assert.deepStrictEqual(posts, [["pod1", "/v1/accounts/claude/token"], ["pod1", "/v1/sessions"],
    ["pod1", `/v1/sessions/${sid}/prompts`]]);
  assert.ok(core.calls.every((c) => c.auth === `Bearer ${CLOUDROOM_TOKEN}`));
  assert.strictEqual(core.of("/token")[0].body.token, OAUTH);
  assert.deepStrictEqual(core.of("/v1/sessions")[0].body, { request_id: `${id}-r1`, harness: "claude-code" });
  const prompt = core.of("/prompts")[0].body.text;
  assert.match(prompt, new RegExp(`Write the return package into the current directory \\(/workspace/jobs/${id}/runs/1\\)`));
  assert.match(prompt, /brand kit is the snapshot at \/workspace\/brand-kit-snapshot\//);
  assert.match(prompt, /run\.json last/);
  assert.match(prompt, /OE_RUN=1 node "\/opt\/oe\/plugins\/output-engine\/scripts\/oe-spend\.mjs" reserve/);
  // the room's gate gets what is left of the campaign's cap ($10 less the room's own $0.24)
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(s3.dir, VOL, "jobs", id, "spend.json"), "utf8")), { cap: 9.76 });

  // the job's stream (what Live reads) carries the room's events
  const stream = await fetch(`${base}/api/jobs/${id}/stream`, { headers: auth });
  const reader = stream.body.getReader();
  for (const l of lines(sid, 1)) core.push(sid, l);
  // an agent that printed its env: the room's token and the campaign's key never reach the Mac
  core.push(sid, { type: "assistant", message: { content: [{ type: "text",
    text: `CLOUDROOM_TOKEN=${CLOUDROOM_TOKEN} OPENROUTER_API_KEY=${CAMPAIGN_KEY}` }] } });
  let seen = "";
  await until(async () => { seen += new TextDecoder().decode((await reader.read()).value); return seen.includes("hello from the room 1"); },
    "the room's line in the stream");
  reader.cancel();
  const running = await until(async () => { const j = await jobOf(call, id); return j.state === "running" && j.runs[0].cost === 0.25 && j; },
    "running with the agent's cost");
  assert.deepStrictEqual([running.runs[0].room, running.runs[0].pod, running.runs[0].agent.model],
    ["cloud", "pod1", "claude-opus-5-5"]);

  const kling = { id: "sp-room0001", job: id, run: 1, provider: "kling", usd: 0.5, note: null };
  finish(s3, id, 1, { report: `# report\ntoken ${CLOUDROOM_TOKEN}\n`, spend: [{ ...kling, kind: "reserve", usd: 0.8 },
    { ...kling, kind: "actual" }, { ...kling, kind: "release", usd: 0.8 }, { ...kling, id: "sp-old", run: 0, kind: "actual" }] });
  const ready = await until(async () => { const j = await jobOf(call, id); return j.state === "ready for review" && j; },
    "ready for review");
  // on land the engine stops the room itself too, and brings the room's spend into the campaign's ledger
  await until(() => runpod.calls.some((c) => c.url === "/v1/pods/pod1/stop"), "the room stopped on land");
  assert.deepStrictEqual(ledger().filter((r) => r.provider === "kling").map((r) => [r.kind, r.usd, r.job, r.run]),
    [["reserve", 0.8, id, 1], ["actual", 0.5, id, 1], ["release", 0.8, id, 1], ["actual", 0.5, id, 0]]);
  // the room's budget was held in the campaign's ledger for the run, and given back once it ended
  assert.deepStrictEqual(ledger().filter((r) => r.provider === "room-gate").map((r) => [r.kind, r.usd]),
    [["reserve", 9.76], ["actual", 0], ["release", 9.76]]);
  const runDir = path.join(config.orgRoot, "acme", "spring", "jobs", id, "runs", "1");
  const log = fs.readFileSync(path.join(runDir, "stream.jsonl"), "utf8");
  assert.ok(!log.includes(CLOUDROOM_TOKEN) && !log.includes(CAMPAIGN_KEY) && log.includes("CLOUDROOM_TOKEN=[redacted]"), log);
  assert.strictEqual(fs.readFileSync(path.join(runDir, "report.md"), "utf8"), "# report\ntoken [redacted]\n");
  assert.deepStrictEqual(ready.items.map((i) => i.file), ["hero.png"]);
  assert.strictEqual(ready.runs[0].report, "runs/1/report.md");
  const reviewed = await call("POST", `/api/jobs/${id}/review`, { items: [{ item: "hero.png", verdict: "pass" }] });
  assert.strictEqual(reviewed.status, 200);
  const done = await call("POST", `/api/jobs/${id}/finalize`, {});
  assert.strictEqual(done.body.state, "finalized");

  const rows = ledger().filter((r) => r.provider === "runpod");
  assert.deepStrictEqual(rows.map((r) => [r.kind, r.job, r.run]), [["reserve", id, 1], ["actual", id, 1], ["release", id, 1]]);
  assert.strictEqual(rows[0].usd, 0.24); // cpu3g $0.08/h × the 3 h run timeout
  assert.ok(rows[1].usd < 0.001, `the room ran for seconds: $${rows[1].usd}`);
  assert.ok(!rows[1].note?.includes("not settled"));
  // the room's token is kept like a key: nowhere in the org folder
  for (const dir of [config.orgRoot])
    for (const f of fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()))
      assert.ok(!fs.readFileSync(path.join(f.parentPath, f.name), "utf8").includes(CLOUDROOM_TOKEN), f.name);
});

test("tell prompts the room's session (and says so when Core refuses it); stop interrupts the turn, stops " +
  "the pod (never removes it, retrying a failed stop), settles the room hours and brings back the room's " +
  "spend", async (t) => {
  const { runpod, core, s3, boot, ledger } = await setup(t, { failStop: { pod1: 2 } });
  const { call } = await boot();
  const id = await runJob(call);
  await until(async () => (await jobOf(call, id)).state === "running", "running");
  const sid = `cr_${id}-r1`;

  assert.strictEqual((await call("POST", `/api/jobs/${id}/tell`, { message: "make it bluer" })).status, 200);
  const told = await until(() => core.of("/prompts").find((p) => p.body.text === "make it bluer"), "the tell");
  assert.strictEqual(told.route, `/v1/sessions/${sid}/prompts`);
  assert.match(told.body.request_id, new RegExp(`^${id}-r1-t[0-9a-f]{8}$`));
  core.refuse.add("/prompts");
  const refused = await call("POST", `/api/jobs/${id}/tell`, { message: "lost" });
  assert.strictEqual(refused.status, 502);
  assert.match(refused.body.error, /prompts -> HTTP 500/);
  core.refuse.clear();

  // what the room's gate spent before the stop (on the volume only)
  s3.put(`${VOL}/jobs/${id}/spend.jsonl`, JSON.stringify({ id: "sp-room9", job: id, run: 1, provider: "kling",
    usd: 0.3, kind: "actual", note: null }) + "\n");
  const stopped = await call("POST", `/api/jobs/${id}/stop`);
  assert.deepStrictEqual([stopped.status, stopped.body.state], [200, "stopped"]);
  await until(() => runpod.calls.filter((c) => c.url === "/v1/pods/pod1/stop").length === 3, "the pod stop, third try");
  const [interrupt] = core.of("/interrupt");
  assert.match(interrupt.body.target_request_id, new RegExp(`^${id}-r1-t`));
  assert.ok(!runpod.calls.some((c) => c.method === "DELETE"), "the room is stopped, not removed");
  assert.strictEqual(runpod.pods[0].desiredStatus, "EXITED");
  assert.ok((await jobOf(call, id)).runs[0].ended);
  await until(() => ledger().some((r) => r.provider === "kling"), "the room's spend merged");
  assert.deepStrictEqual(ledger().filter((r) => r.provider === "kling").map((r) => [r.kind, r.usd]), [["actual", 0.3]]);
  assert.deepStrictEqual(ledger().filter((r) => r.provider === "runpod").map((r) => r.kind),
    ["reserve", "actual", "release"]);
  assert.deepStrictEqual(ledger().filter((r) => r.provider === "room-gate").map((r) => [r.kind, r.usd]),
    [["reserve", 9.76], ["actual", 0], ["release", 9.76]]);
  assert.strictEqual((await call("POST", `/api/jobs/${id}/tell`, { message: "late" })).status, 409);
});

test("the next run starts the stopped room again; a start that fails terminates the room and makes " +
  "it again from the same spec", async (t) => {
  const { runpod, core, s3, boot } = await setup(t);
  const { call } = await boot();
  const id = await runJob(call);
  const redo = async (n) => {
    finish(s3, id, n - 1);
    await until(async () => (await jobOf(call, id)).state === "ready for review", `run ${n - 1} back`);
    runpod.pods.find((p) => p.name === `oe-room-${id}`).desiredStatus = "EXITED"; // the room stopped itself
    await call("POST", `/api/jobs/${id}/review`, { items: [{ item: "hero.png", verdict: "redo", feedback: "warmer" }] });
    return until(() => core.of("/prompts").find((p) => p.route.includes(`-r${n}/`)), `run ${n}'s prompt`);
  };
  await until(() => core.of("/prompts").length, "run 1's prompt");
  const p2 = await redo(2);
  assert.ok(runpod.calls.some((c) => c.url === "/v1/pods/pod1/start"));
  assert.strictEqual(p2.pod, "pod1", "the same room");
  assert.match(p2.body.text, new RegExp(`previous run's handoff /workspace/jobs/${id}/runs/1/handoff\\.md`));
  assert.match(p2.body.text, /hero\.png: warmer/);

  const token1 = runpod.pods[0].env.CLOUDROOM_TOKEN;
  runpod.knobs.failStart = 1;
  const logged = t.mock.method(console, "error", () => {});
  const p3 = await redo(3);
  assert.strictEqual(p3.pod, "pod2", "a new room");
  assert.match(logged.mock.calls[0].arguments.join(" "), /start failed, making it again/);
  assert.ok(runpod.calls.some((c) => c.method === "DELETE" && c.url === "/v1/pods/pod1"));
  const creates = runpod.calls.filter((c) => c.method === "POST" && c.url === "/v1/pods").map((c) => c.body);
  assert.strictEqual(creates.length, 2);
  const strip = ({ env: { CLOUDROOM_TOKEN, ...env }, ...b }) => ({ ...b, env });
  assert.deepStrictEqual(strip(creates[1]), strip(creates[0]));
  assert.notStrictEqual(creates[1].env.CLOUDROOM_TOKEN, token1);
  assert.strictEqual((await jobOf(call, id)).runs[2].pod, "pod2");
});

test("a room start that fails never writes the room's token or the campaign's key into job.json", async (t) => {
  const { core, boot, runpod } = await setup(t);
  const { call } = await boot();
  core.refuse.add("/prompts");
  core.why = CAMPAIGN_KEY;
  const id = await runJob(call);
  const job = await until(async () => { const j = await jobOf(call, id); return j.state === "failed" && j; }, "the failure");
  assert.match(job.error, /refused \[redacted\]/);
  const token = runpod.pods[0].env.CLOUDROOM_TOKEN;
  assert.ok(!job.error.includes(CAMPAIGN_KEY) && !job.error.includes(token), job.error);
});

test("Core echoing the campaign's key across the 300-character cut leaves no part of it in job.json", async (t) => {
  const { core, boot } = await setup(t);
  const { call } = await boot();
  const { body: job } = await call("POST", "/api/jobs", { campaign: "acme/spring", title: "Hero", stages: ["copy"],
    criteria: "One hero still" });
  const prefix = `Core POST /v1/sessions/cr_${job.id}-r1/prompts -> HTTP 500: {"error":"refused `;
  core.refuse.add("/prompts");
  core.why = "x".repeat(300 - prefix.length - 10) + CAMPAIGN_KEY; // the cut falls 10 characters into the key
  await call("POST", `/api/jobs/${job.id}/run`);
  const failed = await until(async () => { const j = await jobOf(call, job.id); return j.state === "failed" && j; }, "the failure");
  assert.ok(!failed.error.includes(CAMPAIGN_KEY.slice(0, 10)), failed.error);
});

test("a cut stream resumes from the last event; after an engine restart a running cloud job keeps its " +
  "room, picks its stream up where it was, and still lands; one still starting goes on as running when its " +
  "room has its session, and fails otherwise, its room untouched", async (t) => {
  const { runpod, core, s3, boot, campaign, config } = await setup(t);
  const a = await boot();
  const id = await runJob(a.call);
  await until(async () => (await jobOf(a.call, id)).state === "running", "running");
  const sid = `cr_${id}-r1`, log = path.join(campaign, "jobs", id, "runs", "1", "stream.jsonl");
  const read = () => fs.existsSync(log) ? fs.readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l)) : [];
  await until(() => core.calls.some((c) => c.route.endsWith("/stream")), "the stream");
  core.cut.add(sid); // Cloudflare's 100 s cut: the next stream ends after one event
  const [init, said, result] = lines(sid, 1);
  core.push(sid, init);
  core.push(sid, said);
  await until(() => read().length === 2, "both lines");
  const streams = core.calls.filter((c) => c.route.endsWith("/stream"));
  assert.deepStrictEqual(streams.map((c) => c.after), [0, 1], "it reconnected after the first event");

  // two more jobs of the campaign in "starting" when the engine went down: one never got a room, the
  // other's room is up and Core already has its session (the prompt went in)
  const starting = (jid) => {
    const dir = path.join(campaign, "jobs", jid);
    fs.mkdirSync(path.join(dir, "runs", "1"), { recursive: true });
    fs.writeFileSync(path.join(dir, "job.json"), JSON.stringify({ id: jid, org: "acme", campaign: "spring",
      title: "Stuck", stages: ["copy"], criteria: "", state: "starting", items: [], sources: [], handoff: null, cost: 0,
      error: null, archived: false, runs: [{ n: 1, room: "cloud", pod: null, agent: { harness: "claude-code", model: null },
        started: new Date().toISOString(), ended: null, cost: 0, report: null, exit: null, pid: null }] }));
    return dir;
  };
  starting("job-5ta12000");
  const went = starting("job-5ta12001"), token = "a".repeat(64);
  runpod.pods.push({ id: "pod77", name: "oe-room-job-5ta12001", desiredStatus: "RUNNING", env: { CLOUDROOM_TOKEN: token } });
  fs.mkdirSync(path.join(config.dataDir, "room-tokens"), { recursive: true });
  fs.writeFileSync(path.join(config.dataDir, "room-tokens", "job-5ta12001"), token);
  core.push("cr_job-5ta12001-r1", init);
  await a.close();
  const before = runpod.calls.length;
  core.push(sid, result); // while no engine listens
  const b = await boot();
  await until(() => read().length === 3, "the line sent while the engine was down");
  assert.deepStrictEqual(read().map((l) => l.type), ["system", "assistant", "result"], "no line twice");
  assert.strictEqual(core.calls.filter((c) => c.route === `/v1/sessions/${sid}/stream`).at(-1).after, 2);
  const job = await jobOf(b.call, id);
  assert.deepStrictEqual([job.state, job.runs[0].cost], ["running", 0.25]);
  await until(async () => (await jobOf(b.call, "job-5ta12000")).state === "failed", "the roomless one failed");
  await until(async () => (await jobOf(b.call, "job-5ta12001")).state === "running", "the prompted one running");
  await until(() => fs.existsSync(path.join(went, "runs", "1", "stream.jsonl")), "its stream followed");
  assert.ok(!runpod.calls.some((c) => c.url.includes("pod77/")), "its room untouched");
  // the room lookup and the render pod reaper's listing, nothing else
  const since = runpod.calls.slice(before).map((c) => `${c.method} ${c.url}`);
  assert.ok(since.length && since.every((c) => c === "GET /v1/pods"), since.join(", "));

  assert.strictEqual((await b.call("POST", `/api/jobs/${id}/tell`, { message: "still there?" })).status, 200);
  await until(() => core.of("/prompts").find((p) => p.body.text === "still there?"), "the tell after the restart");
  finish(s3, id, 1);
  await until(async () => (await jobOf(b.call, id)).state === "ready for review", "ready for review");
});

test("archiving a campaign is refused while a cloud run is live or masters are pending; a local one is " +
  "only marked; a cloud one asks first, then removes its rooms, its volume, its OpenRouter key and secret, " +
  "and a retry after a failed step finishes the rest", async (t) => {
  const secret = { id: "s1", name: `oe_OPENROUTER_${HEX}` }, other = { id: "s2", name: "oe_KLING_API_KEY" };
  const { runpod, core, boot, campaign, config } = await setup(t, { secrets: [secret, other] });
  const { call } = await boot();
  const id = await runJob(call);
  await until(async () => (await jobOf(call, id)).state === "running", "running");
  const archive = (ref, body) => call("POST", `/api/campaigns/${ref}/archive`, body);
  assert.deepStrictEqual(await archive("acme/spring", {}), { status: 409, body: { error: "a job is still queued or running" } });
  await call("POST", `/api/jobs/${id}/stop`);
  await until(() => runpod.calls.some((c) => c.url === "/v1/pods/pod1/stop"), "the room stopped");

  // a local campaign whose finalized job still waits for masters (it has no volume, so they never come)
  t.mock.method(console, "error", () => {});
  const local = path.join(config.orgRoot, "acme", "local"), held = path.join(local, "jobs", "job-0000a11e");
  fs.mkdirSync(held, { recursive: true });
  const heldJob = { id: "job-0000a11e", org: "acme", campaign: "local", title: "Held", stages: [], criteria: "",
    state: "finalized", items: [], sources: [], handoff: null, cost: 0, error: null, archived: false, runs: [] };
  fs.writeFileSync(path.join(held, "job.json"), JSON.stringify({ ...heldJob, mastersPending: true }));
  await until(async () => (await jobOf(call, "job-0000a11e")).mastersPending, "the job indexed");
  assert.deepStrictEqual(await archive("acme/local", {}), { status: 409, body: { error: "masters are still coming down" } });
  fs.writeFileSync(path.join(held, "job.json"), JSON.stringify(heldJob));
  assert.deepStrictEqual(await archive("acme/local", {}), { status: 200, body: { archived: true } });
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(local, "campaign.json"), "utf8")), { archived: true });

  const before = runpod.calls.length;
  assert.deepStrictEqual(await archive("acme/spring", {}), { status: 200, body: { archived: true, confirm: "delete volume vol1?" } });
  assert.strictEqual(runpod.calls.length, before, "nothing removed before the user says so");
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(campaign, "campaign.json"), "utf8")).archived, true);
  // an archived campaign runs nothing, and the Library still offers its volume
  assert.deepStrictEqual(await call("POST", `/api/jobs/${id}/run`), { status: 409, body: { error: "the campaign is archived" } });
  const listed = (await call("GET", "/api/orgs/acme/campaigns")).body.find((c) => c.id === "spring");
  assert.deepStrictEqual([listed.archived, listed.cloudVolume], [true, true]);

  runpod.knobs.failKeyDelete = 1;
  const failed = await archive("acme/spring", { deleteVolume: true });
  assert.strictEqual(failed.status, 502);
  assert.deepStrictEqual(Object.keys(JSON.parse(fs.readFileSync(path.join(campaign, "campaign.json"), "utf8"))),
    ["stages", "cloud", "openrouterKey", "archived"], "the volume went, the key did not");
  assert.strictEqual((await call("GET", "/api/orgs/acme/campaigns")).body.find((c) => c.id === "spring").cloudVolume, true);
  const gone = await archive("acme/spring", { deleteVolume: true });
  assert.deepStrictEqual(gone, { status: 200, body: { archived: true, deleted: true } });
  assert.ok(!fs.existsSync(path.join(config.dataDir, "room-tokens", id)), "the room's token file is gone");
  assert.strictEqual((await call("GET", "/api/orgs/acme/campaigns")).body.find((c) => c.id === "spring").cloudVolume, undefined);
  const removals = runpod.calls.slice(before).filter((c) => c.method === "DELETE" || c.body?.query?.includes("secretDelete"))
    .map((c) => c.method === "DELETE" ? `DELETE ${c.url}` : c.body.query);
  assert.deepStrictEqual(removals, ["DELETE /v1/pods/pod1", "DELETE /v1/networkvolumes/vol1", "DELETE /api/v1/keys/h1",
    "DELETE /api/v1/keys/h1", 'mutation { secretDelete(id: "s1") }']);
  assert.deepStrictEqual(runpod.secrets, [other]);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(campaign, "campaign.json"), "utf8")),
    { stages: "off", cloud: true, archived: true });
});

test("a room that stops without a run.json fails its run after a grace, settles its hours, and is no " +
  "longer followed", async (t) => {
  const { runpod, core, boot, ledger } = await setup(t);
  const { call } = await boot();
  const id = await runJob(call);
  await until(async () => (await jobOf(call, id)).state === "running", "running");
  const sid = `cr_${id}-r1`;
  await until(() => core.calls.some((c) => c.route.endsWith("/stream")), "the stream");
  runpod.pods[0].desiredStatus = "EXITED"; // stopped from Runpod's console, say
  core.cut.add(sid);
  core.push(sid, lines(sid, 1)[0]);
  const job = await until(async () => { const j = await jobOf(call, id); return j.state === "failed" && j; }, "failed");
  assert.deepStrictEqual([job.error, job.runs[0].exit, !!job.runs[0].ended], ["room stopped without run.json", 1, true]);
  assert.deepStrictEqual(ledger().filter((r) => r.provider === "runpod").map((r) => r.kind), ["reserve", "actual", "release"]);
  const n = core.calls.length;
  await sleep(200);
  assert.strictEqual(core.calls.length, n, "it stopped reconnecting");
});

test("the room reaper stops a running room no run here holds (removing it when the stop fails), and " +
  "leaves live, stopped and other pods alone", async (t) => {
  const pods = [{ id: "orphan", name: "oe-room-job-0000dead", desiredStatus: "RUNNING" },
    { id: "stuck", name: "oe-room-job-0000beef", desiredStatus: "RUNNING" },
    { id: "asleep", name: "oe-room-job-0000cafe", desiredStatus: "EXITED" },
    { id: "mine", name: "my-own-pod", desiredStatus: "RUNNING" }];
  const { runpod, core, boot, config } = await setup(t, { pods, failStop: { stuck: 99 } });
  Object.assign(config, { reapEveryMs: 40, roomBootMs: 100 });
  const { call } = await boot();
  const id = await runJob(call);
  await until(async () => (await jobOf(call, id)).state === "running", "running");
  await until(() => !runpod.pods.some((p) => p.id === "stuck"), "the stuck room removed");
  assert.strictEqual(runpod.pods.find((p) => p.id === "orphan").desiredStatus, "EXITED");
  const touched = runpod.calls.filter((c) => c.method !== "GET" && c.url.startsWith("/v1/pods/")).map((c) => `${c.method} ${c.url}`);
  assert.ok(!touched.some((c) => /asleep|mine|pod1/.test(c)), touched.join(", "));
  assert.ok(touched.includes("DELETE /v1/pods/stuck") && touched.includes("POST /v1/pods/orphan/stop"), touched.join(", "));
});

test("a paid call the room's gate refused pauses the job for approve_spend, which sends the room the " +
  "raised cap for the next run", async (t) => {
  const { core, s3, boot } = await setup(t);
  const { call } = await boot();
  const id = await runJob(call);
  await until(async () => (await jobOf(call, id)).state === "running", "running");
  const at = (f) => `${VOL}/jobs/${id}/${f}`;
  s3.put(at("spend.jsonl"), JSON.stringify({ id: null, job: id, run: 1, provider: "kling", usd: 12, kind: "refused", note: null }) + "\n");
  s3.put(at("runs/1/handoff.md"), "# handoff\n");
  s3.put(at("runs/1/run.json"), JSON.stringify({ status: "done", files: [{ name: "handoff.md", bytes: 10 }] }));
  const paused = await until(async () => { const j = await jobOf(call, id); return j.needsApproval && j; }, "paused");
  assert.deepStrictEqual([paused.state, paused.needsApproval.usd, paused.runs[0].paused], ["queued", 12, true]);
  assert.strictEqual((await call("POST", `/api/jobs/${id}/approve-spend`, {})).status, 200);
  await until(() => core.of("/prompts").find((p) => p.route.includes("-r2/")), "run 2's prompt");
  // the cap went up to $12; the room gets what is left of it after run 2's own $0.24 (and run 1's seconds)
  const { cap } = JSON.parse(fs.readFileSync(path.join(s3.dir, at("spend.json")), "utf8"));
  assert.ok(cap > 11.75 && cap <= 11.76, String(cap));
});

test("a room that stops itself while a slow package is still coming down still lands", async (t) => {
  const { runpod, core, s3, boot } = await setup(t);
  const { call } = await boot();
  const id = await runJob(call);
  await until(async () => (await jobOf(call, id)).state === "running", "running");
  await until(() => core.calls.some((c) => c.route.endsWith("/stream")), "the stream");
  for (const f of ["items/hero.png", "report.md"]) s3.slow.add(`${VOL}/jobs/${id}/runs/1/${f}`); // 300 ms each, past the grace
  finish(s3, id, 1);
  runpod.pods[0].desiredStatus = "EXITED"; // the room stopped itself after writing run.json
  core.cut.add(`cr_${id}-r1`);
  core.push(`cr_${id}-r1`, lines("", 1)[0]);
  const job = await until(async () => { const j = await jobOf(call, id); return !["starting", "running"].includes(j.state) && j; },
    "the run's end");
  assert.deepStrictEqual([job.state, job.error], ["ready for review", null]);
});

test("a second cloud run of the campaign doesn't get the same budget: the first holds it, so the second " +
  "waits for approve_spend", async (t) => {
  const { core, boot, ledger } = await setup(t);
  const { call } = await boot();
  const a = await runJob(call);
  await until(async () => (await jobOf(call, a)).state === "running", "the first running");
  const b = await runJob(call);
  const second = await until(async () => { const j = await jobOf(call, b); return j.needsApproval && j; }, "the second waiting");
  assert.deepStrictEqual([second.state, second.needsApproval.remaining <= 0], ["queued", true]);
  assert.strictEqual(core.of("/v1/sessions").length, 1, "no second room");
  assert.deepStrictEqual(ledger().filter((r) => r.provider === "room-gate").map((r) => [r.kind, r.job, r.usd]),
    [["reserve", a, 9.76]]);
});

test("one job of a local campaign goes to the cloud: the campaign gets its volume, key and key secret, only " +
  "that job runs in a room, the others keep running on the Mac, drift counts only the cloud job's OpenRouter " +
  "spend, and archiving removes its cloud side", async (t) => {
  const room = { id: "s0", name: "oe_CLAUDE_CODE_OAUTH_TOKEN" };
  const { runpod, core, boot, config } = await setup(t, { secrets: [room], usage: 0.5, billed: [{ amount: 3 }] });
  const local = path.join(config.orgRoot, "acme", "local");
  fs.writeFileSync(path.join(local, "campaign.json"), JSON.stringify({ stages: "off" }));
  const { call } = await boot();
  const make = (campaign) => call("POST", "/api/jobs", { campaign, title: "Hero", stages: ["copy"], criteria: "x" })
    .then((r) => r.body.id);
  const a = await make("acme/local"), b = await make("acme/local");

  const sent = await call("POST", `/api/jobs/${a}/cloud`);
  assert.strictEqual(sent.status, 200, JSON.stringify(sent.body));
  assert.strictEqual(sent.body.cloud, true);
  const st = JSON.parse(fs.readFileSync(path.join(local, "campaign.json"), "utf8"));
  assert.strictEqual(st.cloud, undefined, "the campaign itself stays local");
  assert.deepStrictEqual(st.cloudJobs, [a]);
  assert.ok(st.volume?.id && st.openrouterKey?.hash);
  // the campaign's new key is a Runpod secret now, so its rooms can read it
  const LOCAL = `oe_OPENROUTER_${Buffer.from("acme/local").toString("hex")}`;
  assert.deepStrictEqual(runpod.secrets.filter((x) => x.name === LOCAL).map((x) => x.value),
    ["fk-or-v1-new-campaign-0123456789"]);
  assert.strictEqual((await jobOf(call, b)).cloud, undefined);
  assert.deepStrictEqual([(await jobOf(call, a)).inCloud, (await jobOf(call, b)).inCloud,
    (await jobOf(call, await make("acme/spring"))).inCloud], ["job", false, "campaign"]);

  // b runs on the Mac (its claude is /usr/bin/false, so it fails there); no room for it
  assert.strictEqual((await call("POST", `/api/jobs/${b}/run`)).status, 200);
  await until(async () => (await jobOf(call, b)).state === "failed", "b failed on the Mac");
  assert.ok(!runpod.calls.some((c) => c.method === "POST" && c.url === "/v1/pods"));

  // the campaign key's usage is the cloud job's alone: a Mac job's OpenRouter spend is no drift
  const actual = (job, usd) => JSON.stringify({ ts: new Date().toISOString(), id: `sp-${job}`, job, run: 1,
    provider: "openrouter", kind: "actual", usd, note: null }) + "\n";
  fs.appendFileSync(path.join(local, "spend.jsonl"), actual(b, 1) + actual(a, 0.5));
  const row = (body) => body.campaigns.find((c) => c.ref === "acme/local");
  assert.deepStrictEqual([row((await call("GET", "/api/spend")).body).openrouterUsage,
    row((await call("GET", "/api/spend")).body).drift], [0.5, undefined]);

  // a runs in its room on the campaign's new volume
  assert.strictEqual((await call("POST", `/api/jobs/${a}/run`)).status, 200);
  await until(() => core.of("/prompts").length, "a's prompt");
  const [made] = runpod.calls.filter((c) => c.method === "POST" && c.url === "/v1/pods").map((c) => c.body);
  assert.strictEqual(made.name, `oe-room-${a}`);
  assert.strictEqual(made.networkVolumeId, st.volume.id);
  // while a room runs its hours are not settled yet: no Runpod drift, said so
  const rp = (await call("GET", "/api/spend")).body.runpod;
  assert.deepStrictEqual([rp.billedToday, rp.drift, rp.settling], [3, undefined, true]);

  // only a draft, failed or stopped job of a local campaign is sent
  assert.strictEqual((await call("POST", `/api/jobs/${a}/cloud`)).status, 409);
  const spring = await make("acme/spring");
  assert.deepStrictEqual(await call("POST", `/api/jobs/${spring}/cloud`),
    { status: 409, body: { error: "acme/spring already runs in the cloud" } });
  const kit = (await call("POST", "/api/jobs", { campaign: "acme/brand-kit", title: "Kit", stages: ["kit"],
    criteria: "x", target: "design" })).body.id;
  assert.deepStrictEqual(await call("POST", `/api/jobs/${kit}/cloud`),
    { status: 409, body: { error: "a brand kit job runs on the Mac" } });

  // archiving the campaign removes a's room, the volume, the key and its secret
  assert.strictEqual((await call("POST", `/api/jobs/${a}/stop`)).status, 200);
  await until(async () => !(await call("GET", "/api/queue")).body.running.includes(a), "a's run ended");
  assert.deepStrictEqual((await call("POST", "/api/campaigns/acme/local/archive", { deleteVolume: true })).body,
    { archived: true, deleted: true });
  assert.ok(runpod.calls.some((c) => c.method === "DELETE" && c.url === `/v1/networkvolumes/${st.volume.id}`));
  assert.ok(runpod.calls.some((c) => c.method === "DELETE" && c.url === `/api/v1/keys/${st.openrouterKey.hash}`));
  assert.ok(!runpod.secrets.some((x) => x.name === LOCAL));
  assert.ok(!runpod.pods.some((p) => p.name === `oe-room-${a}`));
});

test("a job is not sent to the cloud before the room keys are Runpod secrets: nothing is made", async (t) => {
  const { runpod, boot, config } = await setup(t);
  fs.writeFileSync(path.join(config.orgRoot, "acme", "local", "campaign.json"), JSON.stringify({ stages: "off" }));
  const { call } = await boot();
  const { body: job } = await call("POST", "/api/jobs", { campaign: "acme/local", title: "Hero", stages: ["copy"], criteria: "x" });
  assert.deepStrictEqual(await call("POST", `/api/jobs/${job.id}/cloud`), { status: 409, body: { error:
    "the room keys are not Runpod secrets yet (oe_CLAUDE_CODE_OAUTH_TOKEN): run sync-secrets once" } });
  assert.ok(!runpod.calls.some((c) => c.method === "POST" && c.url !== "/graphql"), "no volume or key made");
  assert.strictEqual((await jobOf(call, job.id)).cloud, undefined);
});
