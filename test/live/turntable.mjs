// Live goal (#41): a 10 s product turntable end to end on real Runpod, driven through the engine's HTTP API.
//   OE_LIVE=1 OE_RENDER_IMAGE=<render sha tag> OE_ROOM_IMAGE=<room sha tag> node test/live/turntable.mjs
// It spends real money: real keys.env, real Runpod, S3 and OpenRouter, but its own temp org root, dataDir and
// token. OE_LIVE_DRY=1 runs steps a-c (and the cleanup) against the test fakes instead, spending nothing.
// Not under `npm test` (its glob is test/*.test.js).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createServer, engineConfig } from "../../server.js";
import { runpodFetch } from "../../cloud.js";
import { parseKeys, scrub, spent } from "../../plugins/output-engine/lib/common.mjs";

if (process.env.OE_LIVE !== "1") {
  console.error("refusing to start: this spends real money; set OE_LIVE=1 (OE_LIVE_DRY=1 for the fakes)");
  process.exit(1);
}
const DRY = process.env.OE_LIVE_DRY === "1";
const { OE_RENDER_IMAGE, OE_ROOM_IMAGE } = process.env;
if (!DRY && !(OE_RENDER_IMAGE && OE_ROOM_IMAGE)) {
  console.error("refusing to start: set OE_RENDER_IMAGE and OE_ROOM_IMAGE to the images' sha tags");
  process.exit(1);
}

const HERE = path.dirname(fileURLToPath(import.meta.url)), REPO = path.join(HERE, "..", "..");
const ORG = "oe-live", CAMPAIGN = "launch", LIVE = ["queued", "starting", "running"];
const POLL_MS = DRY ? 100 : 30_000, HARD_LIMIT_MS = 75 * 60_000, MASTERS_MS = 30 * 60_000, SETTLE_MS = 3 * 60_000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oe-live-"));
const OUT = DRY ? tmp : path.join(REPO, "docs", "handoffs");
const summary = { mode: DRY ? "dry" : "live", started: new Date().toISOString(), steps: {}, states: [], errors: [] };

// test fakes (dry) or the real endpoints (live)
const cleanups = [];
let config;
if (DRY) {
  const t = { after: (fn) => cleanups.push(fn) };
  const { fakeRunpod, fakeCore, MGMT, RUNPOD } = await import("../fake-room.js");
  const { fakeS3, S3_ACCESS, S3_SECRET } = await import("../fake-s3.js");
  const runpod = await fakeRunpod(t), core = await fakeCore(t, runpod.pods), s3 = await fakeS3(t);
  fs.writeFileSync(path.join(tmp, "keys.env"), `RUNPOD_API_KEY=${RUNPOD}\nOPENROUTER_MANAGEMENT_KEY=${MGMT}\n` +
    `RUNPOD_S3_ACCESS_KEY=${S3_ACCESS}\nRUNPOD_S3_SECRET=${S3_SECRET}\n` +
    "CLAUDE_CODE_OAUTH_TOKEN=fk-ant-oat01-dry-0123456789\nOE_RUNPOD_API_KEY=rp-room-dry-0123456789\n");
  config = engineConfig({ keysFile: path.join(tmp, "keys.env"), s3Url: s3.url, roomUrl: core.roomUrl,
    pullEveryMs: 50, roomPollMs: 20, roomGoneGraceMs: 100, roomImage: "ghcr.io/example-org/oe-room:dry",
    renderImage: "ghcr.io/example-org/oe-render:dry", blenderBin: path.join(HERE, "..", "fake-blender.js"),
    claudeBin: path.join(HERE, "..", "fake-claude.js"), claudeArgs: ["--fake=ok"], ...runpod.urls });
} else config = engineConfig({ renderImage: OE_RENDER_IMAGE, roomImage: OE_ROOM_IMAGE });
Object.assign(config, { orgRoot: path.join(tmp, "orgs"), dataDir: path.join(tmp, "data"),
  tokenFile: path.join(tmp, "engine-token") });
const campaignDir = path.join(config.orgRoot, ORG, CAMPAIGN);

// every key value (keys.env and the campaign's own key, once made) is scrubbed from what is printed or written
const secrets = Object.values(parseKeys(config.keysFile).keys);
const campaignKey = () => parseKeys(path.join(config.dataDir, "campaign-keys", `${ORG}__${CAMPAIGN}.env`)).keys.OPENROUTER_API_KEY;
const hide = (s) => scrub(s, secrets);
const log = (step, msg) => console.log(hide(`${new Date().toISOString()} [${step}] ${msg}`));
const step = async (name, fn) => {
  const t0 = Date.now();
  log(name, "start");
  try {
    const out = await fn();
    summary.steps[name] = { ms: Date.now() - t0, ok: true };
    log(name, `done in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
    return out;
  } catch (e) {
    summary.steps[name] = { ms: Date.now() - t0, ok: false, error: hide(e.message) };
    summary.errors.push(`${name}: ${hide(e.message)}`);
    log(name, `FAILED: ${e.message}`);
    throw e;
  }
};
// the same, for a cleanup step that must not stop the ones after it
const tryStep = (name, fn) => step(name, fn).catch(() => undefined);

// Runpod itself, for what the engine doesn't list: balance, pods, volumes
const rp = (url, body) => runpodFetch(url, { key: parseKeys(config.keysFile).keys.RUNPOD_API_KEY,
  method: body ? "POST" : "GET", body, hide });
const balance = async () => (await rp(config.runpodGraphqlUrl, { query: "{ myself { clientBalance } }" })).data.myself.clientBalance;
const ours = (list) => list.filter((x) => x.name?.startsWith("oe-")).map((x) => ({ id: x.id, name: x.name }));

let aborted = false;
process.on("SIGINT", () => { aborted = true; log("signal", "SIGINT: stopping and cleaning up"); });

// a. the org on disk: a locked brand kit, a locked product entry "box" with a real Blender-made model, a campaign
await step("a-org", () => {
  const kit = path.join(config.orgRoot, ORG, "brand-kit"), product = path.join(kit, "products", "box");
  for (const d of ["model", "label", "refs"]) fs.mkdirSync(path.join(product, d), { recursive: true });
  fs.mkdirSync(campaignDir, { recursive: true });
  fs.writeFileSync(path.join(kit, "DESIGN.md"), "---\nstatus: locked\n---\n# oe-live\n\nA test brand for the live " +
    "turntable run. Colours: red #d23c28 on white.\n");
  fs.writeFileSync(path.join(product, "product.md"), "---\nstatus: locked\ndimensions: 12x20x6 cm\n---\n" +
    "# Box\n\nA 12 x 20 x 6 cm carton with a red and white label.\n");
  const label = path.join(product, "label", "front.png");
  const ff = spawnSync(config.ffmpegBin, ["-v", "error", "-y", "-f", "lavfi", "-i", "color=c=white:s=600x1000", "-vf",
    "drawbox=x=0:y=300:w=600:h=400:color=0xd23c28:t=fill,drawbox=x=150:y=420:w=300:h=160:color=white:t=fill," +
    "drawbox=x=0:y=880:w=600:h=40:color=0x202020:t=fill", "-frames:v", "1", label], { encoding: "utf8" });
  if (ff.status !== 0) throw new Error(`ffmpeg label: ${ff.stderr}`);
  fs.copyFileSync(label, path.join(product, "refs", "front.png"));
  // 12 wide, 6 deep, 20 tall (m), the label on every face (reset UVs), exported as a .glb
  const py = `import bpy, os
bpy.ops.object.select_all(action="SELECT"); bpy.ops.object.delete()
bpy.ops.mesh.primitive_cube_add(size=1); box = bpy.context.active_object; box.name = "box"
box.scale = (0.12, 0.06, 0.20); bpy.ops.object.transform_apply(scale=True)
bpy.ops.object.mode_set(mode="EDIT"); bpy.ops.mesh.select_all(action="SELECT"); bpy.ops.uv.reset()
bpy.ops.object.mode_set(mode="OBJECT")
mat = bpy.data.materials.new("label"); mat.use_nodes = True; nodes = mat.node_tree.nodes
tex = nodes.new("ShaderNodeTexImage"); tex.image = bpy.data.images.load(os.environ["OE_LABEL"])
mat.node_tree.links.new(tex.outputs["Color"], nodes["Principled BSDF"].inputs["Base Color"])
box.data.materials.append(mat)
bpy.ops.export_scene.gltf(filepath=os.environ["OE_GLB"], export_format="GLB")`;
  const glb = path.join(product, "model", "box.glb");
  const blender = engineConfig().blenderBin; // the real one, in dry mode too: it is local and free
  const b = spawnSync(blender, ["-b", "--factory-startup", "--python-exit-code", "1", "--python-expr", py],
    { encoding: "utf8", env: { ...process.env, OE_LABEL: label, OE_GLB: glb } });
  if (b.status !== 0 || !fs.existsSync(glb) || fs.readFileSync(glb).subarray(0, 4).toString() !== "glTF") throw new Error(`blender export: ${(b.stderr || b.stdout).slice(-500)}`);
  // the fake Blender reads its mode from the model file
  if (DRY) fs.writeFileSync(glb, "ok");
  fs.writeFileSync(path.join(campaignDir, "campaign.json"), JSON.stringify({ stages: "off" }));
  fs.writeFileSync(path.join(campaignDir, "spend.json"), JSON.stringify({ cap: 10 }));
  fs.writeFileSync(path.join(campaignDir, "brief.md"), "# Launch\n\nA 10 second product turntable of the box.\n");
});

const server = createServer(config);
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`, auth = `Bearer ${fs.readFileSync(config.tokenFile, "utf8")}`;
const call = async (method, p, body) => {
  const res = await fetch(base + p, { method, headers: { authorization: auth, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body) });
  const out = { status: res.status, body: await res.json() };
  if (res.status >= 300) throw new Error(`${method} ${p} -> ${res.status}: ${JSON.stringify(out.body)}`);
  return out.body;
};
const cost = (j) => Math.round((j.runs ?? []).reduce((s, r) => s + (r.cost ?? 0), 0) * 1e4) / 1e4;

let id, job;
try {
  summary.balanceBefore = await step("balance-before", balance);
  // b. the room keys as Runpod secrets, then the campaign's cloud side
  await step("b-cloud", async () => {
    summary.secrets = await call("POST", "/api/cloud/sync-secrets");
    log("b-cloud", `secrets synced: ${summary.secrets.synced.join(", ")}; missing: ${summary.secrets.missing.join(", ") || "none"}`);
    const state = await call("POST", `/api/campaigns/${ORG}/${CAMPAIGN}/cloud`);
    const k = campaignKey();
    if (k) secrets.push(k);
    summary.volume = state.volume;
    log("b-cloud", `volume ${state.volume.id} in ${state.volume.dataCenter}, key limit = cap ${spent(path.join(campaignDir, "spend.jsonl")).cap}`);
  });
  // c. the job, render review on so it stops for review, and run
  await step("c-job", async () => {
    job = await call("POST", "/api/jobs", { campaign: `${ORG}/${CAMPAIGN}`, title: "10 s product turntable",
      stages: ["render"], criteria: "The box turns once in 10 s, label readable",
      render: { product: "box", kind: "turntable", detail: "product-real", angle: "three-quarter", aspect: "1:1",
        seconds: 10, preset: "soft-box" }, renderReview: true });
    id = summary.job = job.id;
    await call("POST", `/api/jobs/${id}/run`);
    log("c-job", `job ${id} running`);
  });
  // d. until ready for review, failed or stopped (75 min hard limit); the dry mode stops once it is running
  await step("d-poll", async () => {
    const t0 = Date.now();
    for (;;) {
      job = await call("GET", `/api/jobs/${id}`);
      const where = job.runs?.at(-1)?.room ?? "-";
      if (summary.states.at(-1)?.state !== job.state) summary.states.push({ at: new Date().toISOString(), state: job.state });
      log("d-poll", `state ${job.state}, room ${where}, cost $${cost(job)}`);
      if (["ready for review", "failed", "stopped", "finalized"].includes(job.state)) break;
      if (DRY && job.state === "running") return log("d-poll", "dry: running in the (fake) room, stopping here");
      if (aborted) throw new Error("aborted (SIGINT)");
      if (Date.now() - t0 > HARD_LIMIT_MS) throw new Error("hard limit of 75 min reached");
      await sleep(POLL_MS);
    }
    if (job.state !== "ready for review") throw new Error(`job ended ${job.state}${job.error ? `: ${job.error}` : ""}`);
  });
  // e. the preview, ffprobed; pass all, finalize, the 16-bit masters down
  if (job.state === "ready for review") await step("e-review", async () => {
    summary.items = job.items.map((i) => ({ file: i.file, version: i.version, run: i.run, flagged: i.flagged }));
    log("e-review", `items: ${JSON.stringify(summary.items)}`);
    const mp4 = job.items.find((i) => i.file.endsWith(".mp4"));
    if (!mp4) throw new Error("no preview MP4 among the items");
    const res = await fetch(`${base}/api/jobs/${id}/items/${encodeURIComponent(mp4.file)}`, { headers: { authorization: auth } });
    if (!res.ok) throw new Error(`GET item -> ${res.status}`);
    const file = path.join(OUT, "live-10s-turntable.mp4");
    fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
    const p = spawnSync("ffprobe", ["-v", "error", "-select_streams", "v:0", "-count_frames", "-show_entries",
      "stream=nb_read_frames,width,height,r_frame_rate:format=duration", "-of", "json", file], { encoding: "utf8" });
    const probe = JSON.parse(p.stdout || "{}"), s = probe.streams?.[0] ?? {};
    summary.ffprobe = { duration: Number(probe.format?.duration), frames: Number(s.nb_read_frames), width: s.width,
      height: s.height, rate: s.r_frame_rate };
    summary.ffprobe.ok = Math.abs(summary.ffprobe.duration - 10) < 0.2 && summary.ffprobe.frames === 240;
    log("e-review", `ffprobe ${JSON.stringify(summary.ffprobe)} -> ${file}`);
    await call("POST", `/api/jobs/${id}/review`, { items: job.items.map((i) => ({ item: i.file, verdict: "pass" })) });
    await call("POST", `/api/jobs/${id}/finalize`, {});
    const t0 = Date.now();
    while ((job = await call("GET", `/api/jobs/${id}`)).mastersPending) {
      if (aborted || Date.now() - t0 > MASTERS_MS) throw new Error("masters still pending");
      await sleep(POLL_MS);
    }
    if (job.mastersError) summary.errors.push(`masters: ${hide(job.mastersError)}`);
    // the 16-bit frames that came down: a PNG's IHDR bit depth is byte 24
    const runs = path.join(campaignDir, "jobs", id, "runs");
    const pngs = fs.readdirSync(runs, { recursive: true }).filter((f) => /renders\/[^/]+\/frames\/[^/]+\.png$/.test(f));
    summary.masters16 = pngs.filter((f) => fs.readFileSync(path.join(runs, f)).subarray(24, 25)[0] === 16).length;
    log("e-review", `finalized; ${summary.masters16} of ${pngs.length} frames are 16-bit`);
  });
} catch {
  // recorded by its step; the cleanup runs regardless
} finally {
  // f. the job stopped, the campaign archived with its cloud side gone, and nothing of ours left on Runpod
  if (id) await tryStep("f-stop", async () => {
    job = await call("GET", `/api/jobs/${id}`);
    if (LIVE.includes(job.state)) await call("POST", `/api/jobs/${id}/stop`);
    const t0 = Date.now();
    while (LIVE.includes((job = await call("GET", `/api/jobs/${id}`)).state) || job.mastersPending) {
      if (Date.now() - t0 > SETTLE_MS) throw new Error(`job still ${job.state}${job.mastersPending ? " (masters pending)" : ""}`);
      await sleep(1000);
    }
    summary.finalState = job.state;
    summary.jobCost = cost(job);
  });
  await tryStep("f-archive", async () => {
    summary.archive = await call("POST", `/api/campaigns/${ORG}/${CAMPAIGN}/archive`, { deleteVolume: true });
    log("f-archive", JSON.stringify(summary.archive));
  });
  await tryStep("f-leftovers", async () => {
    summary.podsLeft = ours(await rp(`${config.runpodUrl}/pods`));
    summary.volumesLeft = ours(await rp(`${config.runpodUrl}/networkvolumes`));
    log("f-leftovers", `pods: ${JSON.stringify(summary.podsLeft)}; volumes: ${JSON.stringify(summary.volumesLeft)}`);
    if (summary.podsLeft.length || summary.volumesLeft.length) throw new Error("oe- pods or volumes are left on Runpod");
  });
  summary.balanceAfter = await tryStep("balance-after", balance);
  if (summary.balanceBefore !== undefined && summary.balanceAfter !== undefined)
    summary.balanceDelta = Math.round((summary.balanceAfter - summary.balanceBefore) * 1e4) / 1e4;
  summary.ledger = spent(path.join(campaignDir, "spend.jsonl"));
  log("summary", `balance $${summary.balanceBefore} -> $${summary.balanceAfter} (${summary.balanceDelta}); ledger ` +
    `$${summary.ledger.spent} spent, $${summary.ledger.reserved} reserved`);
  // g. the summary, with no key values in it
  summary.finished = new Date().toISOString();
  const file = path.join(OUT, "live-10s-turntable.json");
  fs.writeFileSync(file, hide(JSON.stringify(summary, null, 2)) + "\n");
  log("summary", `${summary.errors.length} error(s); written to ${file}`);
  await new Promise((r) => server.close(r));
  for (const fn of cleanups.reverse()) await fn();
  const ok = !summary.errors.length && (DRY || summary.ffprobe?.ok);
  process.exit(ok ? 0 : 1);
}
