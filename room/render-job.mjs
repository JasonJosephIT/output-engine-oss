// A cloud render job's run in its room (#43): node render-job.mjs <jobDir> <n>, run by the room's session
// on the Mac's prompt. jobDir is /workspace/jobs/<job> on the campaign volume; runs/<n>/render.json is
// the Mac's request { render, redo, presets }. The same render run as the Mac's (render.js): the scene is
// built here, each render request's frames come from one GPU pod (gpu.js) on this volume, the room
// checks them, asks Claude to look, and encodes the preview. GPU spend goes through the room's gate
// ledger (jobDir/spend.jsonl, capped by spend.json beside it). run.json goes LAST, as an agent's does:
// { status, error?, cost, items: [{ file, flagged? }], files: [{ name, bytes }] }.
// Env: OE_RUNPOD_API_KEY (else from OE_KEYS_FILE), OE_VOLUME_ID, OE_DATA_CENTER; for tests the
// OE_RUNPOD_URL, OE_RUNPOD_GRAPHQL_URL, OE_CLAUDE, OE_POD_POLL_MS overrides; BLENDER as the room sets it.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ROOM_KEYS, runpodFetch } from "../cloud.js";
import { fail } from "../errors.js";
import { openGpu } from "../gpu.js";
import { parseKeys, scrub, writeJson } from "../plugins/output-engine/lib/common.mjs";
import { podFrames, renderRun } from "../render.js";

const env = process.env, [jobDir, n] = process.argv.slice(2);
const cwd = path.join(jobDir, "runs", n), root = path.resolve(jobDir, "..", "..");
const keysFile = env.OE_KEYS_FILE ?? "/run/oe/keys.env", keys = parseKeys(keysFile).keys;
const key = env.OE_RUNPOD_API_KEY ?? keys.OE_RUNPOD_API_KEY;
const secrets = [key, ...Object.values(keys)].filter(Boolean);
const hide = (s) => scrub(s, secrets);

// the room's Runpod client, as much of cloud.js's as gpu.js uses: the room's own key, its campaign volume
const runpodUrl = env.OE_RUNPOD_URL ?? "https://rest.runpod.io/v1";
const runpod = (route, method, body) => runpodFetch(runpodUrl + route, { key, method, body, hide });
const volume = { id: env.OE_VOLUME_ID, dataCenter: env.OE_DATA_CENTER ?? "EU-RO-1" };
const cloud = {
  cloudOf: () => ({ dir: jobDir, state: { volume } }),
  listPods: () => runpod("/pods"),
  getPod: (id) => runpod(`/pods/${id}`),
  removePod: (id) => runpod(`/pods/${id}`, "DELETE").catch((e) => { if (e.httpStatus !== 404) throw e; }),
  // as cloud.js's: never one of our keys in the spec, refused when the balance can't cover the worst case
  createPod: async (spec, { usdPerHour, hours }) => {
    if (secrets.some((k) => k.length >= 8 && JSON.stringify(spec).includes(k)))
      throw fail(500, "a pod spec may not carry a key");
    const out = await runpodFetch(env.OE_RUNPOD_GRAPHQL_URL ?? "https://api.runpod.io/graphql", { key, method: "POST",
      body: { query: "{ myself { clientBalance } }" }, hide, what: "Runpod balance" });
    const balance = out.data?.myself?.clientBalance, need = Math.round(usdPerHour * hours * 100) / 100;
    if (!(balance >= need)) throw fail(402, `Runpod balance $${balance} can't cover ~$${need}`);
    return runpod("/pods", "POST", spec);
  },
};

const files = () => fs.readdirSync(cwd, { recursive: true, withFileTypes: true }).filter((e) => e.isFile())
  .map((e) => path.relative(cwd, path.join(e.parentPath, e.name)).split(path.sep).join("/"))
  .filter((name) => name !== "run.json").sort()
  .map((name) => ({ name, bytes: fs.statSync(path.join(cwd, name)).size }));
const end = (marker) => {
  writeJson(path.join(cwd, "run.json"), { ...marker, files: files() });
  console.log(`render-job: ${marker.status}${marker.error ? `: ${marker.error}` : ""}`);
};

// what the render run and a stop share: the run's handle and the GPU pods up now
const ctl = {};
let gpu;
// Stopped (the room's stop ends the session's command): the child this process runs goes, so do the
// live GPU pods (their render is for nothing now), then run.json says so. The Mac closes the open
// GPU reservation at its worst case.
for (const sig of ["SIGTERM", "SIGINT", "SIGHUP"]) process.once(sig, async () => {
  ctl.stopped = true;
  try { process.kill(-ctl.child.pid, "SIGKILL"); } catch {}
  await Promise.all([...gpu?.live ?? []].map((id) => cloud.removePod(id).catch((e) =>
    console.error(`removing render pod ${id}:`, hide(e.message)))));
  end({ status: "failed", error: "stopped", cost: 0 });
  process.exit(1);
});

try {
  // renderTimeoutMs and podBootMs are the Mac's, so its estimate and these pods agree
  const { render, redo = [], presets = [], renderTimeoutMs = 3_600_000, podBootMs = 600_000 } =
    JSON.parse(fs.readFileSync(path.join(cwd, "render.json"), "utf8"));
  // the Mac's custom lighting presets the spec names, as an org root's own (the Mac refuses one with an HDRI)
  const orgRoot = fs.mkdtempSync(path.join(os.tmpdir(), "oe-render-"));
  fs.mkdirSync(path.join(orgRoot, ".lighting-presets"));
  for (const p of presets) fs.writeFileSync(path.join(orgRoot, ".lighting-presets", `${p.name}.json`), JSON.stringify(p));
  const config = { orgRoot, dataDir: orgRoot, keysFile, claudeBin: env.OE_CLAUDE ?? "claude", claudeArgs: [],
    blenderBin: env.BLENDER ?? "blender", ffmpegBin: "ffmpeg", renderTimeoutMs, visionTimeoutMs: 300_000,
    renderImage: env.OE_RENDER_IMAGE ?? "ghcr.io/example-org/oe-render:latest", podPollMs: Number(env.OE_POD_POLL_MS ?? 5000), podBootMs };
  // Blender gets no keys; the vision check's claude is not the session's (CLAUDECODE would refuse it)
  const blenderEnv = Object.fromEntries(Object.entries(env).filter(([k]) =>
    ![...ROOM_KEYS, "OPENROUTER_API_KEY", "ANTHROPIC_API_KEY", "OE_KEYS_FILE"].includes(k)));
  const visionEnv = Object.fromEntries(Object.entries(env).filter(([k]) => !["CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT"].includes(k)));
  const product = path.join(root, "brand-kit-snapshot", "products", render.product);
  Object.assign(ctl, { env: visionEnv, blenderEnv });
  gpu = openGpu(config, cloud);
  const { items, cost } = await renderRun(config, render, cwd, product, ctl, redo,
    podFrames(gpu, "room", root, { job: path.basename(jobDir), run: Number(n) }));
  end({ status: "done", cost, items });
} catch (e) {
  if (!ctl.stopped) end({ status: "failed", error: hide(e.message), cost: e.cost ?? 0 });
}
