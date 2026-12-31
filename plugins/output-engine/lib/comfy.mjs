// Comfy Cloud as a render backend: one ComfyUI workflow run per call (the engine's comfy jobs and the
// comfy-bridge skill both run it). The workflow is an API-format
// export in the plugin's comfy/workflows/<slug>.json; <slug>.map.json beside it names where each input goes:
// { "<input>": ["<node id>", "<input name>"] or a list of such pairs }. Images (and videos) are uploaded
// as assets first, the workflow is submitted as a job, polled until done, and its outputs land in cwd/items.
//
// The API is Comfy Cloud v2, confirmed live 2026-10-22. The base URL is
// config.comfyUrl (server.js); auth is a Bearer of keys.env's COMFY_CLOUD_API_KEY, here only.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { dropPending, maybeBought, parseKeys, reserve, retrying, round, savePending, scrub, settle, settleIfOpen } from "./common.mjs";

const SLUG = /^[a-z0-9][a-z0-9-]*$/;
const FAILED = ["failed", "canceled", "expired"];
// the upload's content_type by extension: what LoadImage and LoadVideo take
const TYPES = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif",
  mp4: "video/mp4", mov: "video/quicktime", webm: "video/webm" };
// Partner Node classes (billed per call, not by GPU time). ponytail: by vendor prefix; add one when a
// workflow uses a new vendor, or its runs settle at GPU time only.
export const PARTNER = /^(Gemini|Kling|Recraft|OpenAI|Ideogram|Luma|Runway|Veo|Minimax|Pika|ByteDance|Vidu|Pixverse|Moonvalley|Tripo|Rodin|Flux(Pro|Kontext(Pro|Max)|2(Pro|Max)))/;

// What each Partner Node bills, in USD, from its inputs: the prices in the workflows' .md files (2026-10). An input
// this can't read is priced at the dearest it can be. A Partner Node with no price here can't run: add its price.
const seconds = (v, most) => Number(v) > 0 ? Math.max(3, Number(v)) : most;
// Kling 3.0 per second (ComfyUI's nodes_kling.py price badges, 2026-12): audio is half as much again, but 4k is one price
const kling = (secs, resolution, audio) => seconds(secs, 15) * (/^(720|1080)p$/i.test(resolution)
  ? (/^720/.test(resolution) ? 0.084 : 0.112) * ([false, "false"].includes(audio) ? 1 : 1.5) : 0.42);
const PRICES = {
  GeminiImage2Node: (i) => /^[12]k$/i.test(i.resolution) ? 0.16 : 0.29,
  KlingVideoNode: (i) => kling(i.multi_shot === "disabled" ? i["multi_shot.duration"] : null, i["model.resolution"], i.generate_audio),
  KlingOmniProImageToVideoNode: (i) => kling(Math.max(Number(i.duration) || 0, Object.entries(i)
    .filter(([k]) => /_duration$/.test(k)).reduce((s, [, v]) => s + (Number(v) || 0), 0)), i.resolution, i.generate_audio),
  KlingOmniProEditVideoNode: (i, workflow) => seconds(lengthOf(workflow, i.video), 10) * (/^720p$/i.test(i.resolution) ? 0.126 : 0.168),
  RecraftV4TextToVectorNode: (i) => 0.11 * Math.max(1, Number(i.n) || 1),
  RecraftColorRGB: () => 0, RecraftControls: () => 0, // settings for the node above, not calls
};
// the `duration` of the nearest node a video comes through (a Video Slice), or null
const lengthOf = (workflow, link) => {
  for (let k = 0; Array.isArray(link) && k < 20; k++) {
    const inputs = workflow[link[0]]?.inputs ?? {};
    if (Number(inputs.duration) > 0) return inputs.duration;
    link = inputs.video ?? inputs.images ?? inputs.image;
  }
  return null;
};
// Open-model workflows bill GPU time, known only afterwards: the top of the range in each one's .md.
const GPU_USD = { "i2v-wan22": 0.25, "previs-depth-zimage": 0.03, "storyboard-qwen-edit": 0.04, "upscale-seedvr2": 0.05,
  "video-composite-person": 0.05, "video-replace-person-scail2": 0.19 };

// The least a run may reserve, whatever estimate it is given: an agent types the estimate, so on its own the cap
// would be only as true as that number (OE-R01).
export function comfyFloor(config, spec) {
  const { workflow, map } = loadWorkflow(config, spec);
  for (const [key, value] of Object.entries(spec.inputs ?? {}))
    for (const [node, name] of targets(map[key])) workflow[node].inputs[name] = value;
  const partners = Object.values(workflow).filter((n) => PARTNER.test(n?.class_type ?? ""));
  if (!partners.length) return GPU_USD[spec.workflow] ?? 0.25;
  return round(partners.reduce((sum, n) => {
    if (!Object.hasOwn(PRICES, n.class_type)) throw new Error(`comfy workflow ${spec.workflow}: no price is known for ${n.class_type}; add it to PRICES in lib/comfy.mjs`);
    return sum + PRICES[n.class_type](n.inputs ?? {}, workflow);
  }, 0));
}

// The spec's checks that need no network: the workflow, its map and the inputs it names.
// Returns { workflow, map }; throws on anything wrong.
export function loadWorkflow(config, { workflow: slug, inputs = {}, images = {} }) {
  if (typeof slug !== "string" || !SLUG.test(slug)) throw new Error(`workflow must be a slug, got ${slug}`);
  const dir = config.comfyWorkflows;
  let workflow, map;
  try { workflow = JSON.parse(fs.readFileSync(path.join(dir, `${slug}.json`), "utf8")); }
  catch (e) { throw new Error(`comfy workflow ${slug}: ${e.code === "ENOENT" ? "missing" : e.message}`); }
  try { map = JSON.parse(fs.readFileSync(path.join(dir, `${slug}.map.json`), "utf8")); }
  catch (e) { throw new Error(`comfy workflow ${slug}: its map ${e.code === "ENOENT" ? "is missing" : e.message}`); }
  for (const key of [...Object.keys(inputs), ...Object.keys(images)]) {
    if (!Object.hasOwn(map, key)) throw new Error(`comfy workflow ${slug} has no input ${key}`);
    for (const [node, name] of targets(map[key]))
      if (!workflow[node]?.inputs || !(name in workflow[node].inputs))
        throw new Error(`comfy workflow ${slug}: ${key} maps to ${node}.${name}, which it does not have`);
  }
  return { workflow, map };
}
const targets = (v) => Array.isArray(v[0]) ? v : [v];

// One run: spec { workflow, inputs, images: { <input>: path relative to base }, estimate }. ctl is the
// run's { ledger, job, run, signal, pending, keep }. The estimate (default config.comfyEstimate), or comfyFloor when that
// is more, is reserved before anything is sent, so a run over the cap stops there. It settles at the job's GPU time
// (metrics.execution_ms at config.comfyUsdPerGpuSecond), or at the estimate when the graph has a Partner
// Node, whose price the job does not report. Resolves to { items: [file names in cwd/items], cost }; a
// failure after the reservation carries its cost. A stop cancels the job. A submitted job is on record in
// <pending, default cwd>/pending/ until its outputs land: a failure that leaves it there carries `pending`, its id,
// and resumeComfy collects it. With `keep`, a caller that still has to move the files gets { job } too, and drops the
// record itself (dropPending) once they are in place.
export async function runComfy(config, spec, cwd, base, ctl) {
  const { workflow, map } = loadWorkflow(config, spec);
  const files = Object.entries(spec.images ?? {}).map(([key, rel]) => {
    // real paths, so a symlink (or macOS's /var -> /private/var) neither escapes nor trips the check
    let abs;
    try { abs = fs.realpathSync(path.resolve(base, String(rel))); }
    catch { throw new Error(`image ${key} is missing: ${rel}`); }
    if (!abs.startsWith(fs.realpathSync(base) + path.sep)) throw new Error(`image ${key} is outside the campaign: ${rel}`);
    const type = TYPES[path.extname(abs).slice(1).toLowerCase()];
    if (!type) throw new Error(`image ${key} is not a ${Object.keys(TYPES).join(", ")} file: ${rel}`);
    return [key, abs, type];
  });
  const { keys, apiKey, api, hide } = client(config, ctl);
  const usd = Math.max(spec.estimate ?? config.comfyEstimate, comfyFloor(config, spec)), pending = ctl.pending ?? cwd;
  const partner = Object.values(workflow).some((n) => PARTNER.test(n?.class_type ?? ""));
  const id = reserve({ ledger: ctl.ledger, usd, provider: "comfy-cloud", job: ctl.job, run: ctl.run,
    note: `workflow ${spec.workflow}`, secrets: Object.values(keys) });
  let job = null, submitting = false;
  try {
    const set = (key, value) => { for (const [node, name] of targets(map[key])) workflow[node].inputs[name] = value; };
    for (const [key, abs, type] of files) {
      const form = new FormData();
      // Cloud wants the fields before the file
      form.append("content_type", type);
      form.append("file_path", path.basename(abs));
      form.append("tags", "input");
      form.append("file", new Blob([fs.readFileSync(abs)], { type }), path.basename(abs));
      const asset = await api("/api/v2/assets", { method: "POST", body: form });
      set(key, { __type: "core/ASSET", info: { id: asset.id } });
    }
    // a fresh seed unless one is given, so a redo is a new picture
    const inputs = { ...map.seed && { seed: crypto.randomInt(2 ** 31) }, ...spec.inputs };
    for (const [key, value] of Object.entries(inputs)) set(key, value);
    fs.mkdirSync(path.join(cwd, "sources"), { recursive: true });
    fs.writeFileSync(path.join(cwd, "sources", `${spec.workflow}.api.json`), JSON.stringify(workflow, null, 2));

    // Partner Nodes need the key in extra_data too; Cloud redacts it on read
    submitting = true;
    job = await api("/api/v2/jobs", { method: "POST", body: JSON.stringify({ workflow,
      extra_data: { api_key_comfy_org: apiKey } }),
      headers: { "content-type": "application/json", "idempotency-key": crypto.randomUUID() } });
    savePending(pending, JSON.parse(hide(JSON.stringify({ id: job.id, tool: "comfy-cloud", reservation: id, ledger: ctl.ledger, usd, spec: specOf(spec) }))));
    const done = await collect(config, job, spec.workflow, cwd, ctl, api);
    const gpu = round((done.metrics?.execution_ms ?? 0) / 1000 * config.comfyUsdPerGpuSecond);
    const cost = partner ? usd : gpu;
    fs.writeFileSync(path.join(cwd, "report.md"), `# Comfy Cloud run\n\nWorkflow ${spec.workflow}, job ${job.id}.\n\n` +
      `Inputs: ${hide(JSON.stringify(inputs))}\n\nItems: ${done.items.join(", ")}\n\nCost: $${cost} (${partner
        ? "the estimate: a Partner Node's price is not reported" : `${done.metrics?.execution_ms ?? 0} ms of GPU time`})\n`);
    settle({ ledger: ctl.ledger, id, usd: cost });
    if (!ctl.keep) dropPending(pending, job.id);
    return { items: done.items, cost, ...ctl.keep && { job: job.id } };
  } catch (e) {
    // nothing submitted costs nothing; a job that was, or whose submit got no answer, may have run: its estimate
    const cost = job || (submitting && maybeBought(e)) ? usd : 0;
    try { settle({ ledger: ctl.ledger, id, usd: cost }); } catch {}
    if (job) throw await failed(e, job, pending, cost, ctl, api, hide);
    throw Object.assign(new Error(hide(e.message) + (cost ? `; Comfy may have taken the job, so $${cost} is booked: check cloud.comfy.org before running it again` : "")), { cost });
  }
}

// a spec as a pending record keeps it, and as two runs of one job compare
export const specOf = ({ workflow, inputs, images }) => ({ workflow, inputs: inputs ?? {}, images: images ?? {} });

// Collects a job runComfy submitted and lost (its pending record) into cwd/items. Nothing is reserved or bought: it
// is booked already, or here if its run died first. Resolves to { items, cost: 0, booked }.
export async function resumeComfy(config, record, cwd, ctl) {
  const { api, hide } = client(config, ctl), pending = ctl.pending ?? cwd, { id, usd, spec } = record;
  const book = () => settleIfOpen({ ledger: record.ledger, id: record.reservation, usd });
  try {
    const done = await collect(config, await api(`/api/v2/jobs/${encodeURIComponent(id)}`), spec.workflow, cwd, ctl, api);
    fs.writeFileSync(path.join(cwd, "report.md"), `# Comfy Cloud run\n\nWorkflow ${spec.workflow}, job ${id}, submitted ` +
      `${record.submitted} and collected now.\n\nItems: ${done.items.join(", ")}\n\nCost: $0 now; $${usd} was booked when it was submitted.\n`);
    book();
    if (!ctl.keep) dropPending(pending, id);
    return { items: done.items, cost: 0, booked: usd, ...ctl.keep && { job: id } };
  } catch (e) {
    if (e.status === 404) e.over = true; // Comfy no longer has it
    const err = await failed(e, { id }, pending, 0, ctl, api, hide);
    if (!err.pending) book();
    throw err;
  }
}

// The key, and Comfy's API as JSON. A GET is asked again after a 429 (its Retry-After), a network fault or a 5xx; a
// POST never repeats.
function client(config, ctl) {
  const keys = parseKeys(config.keysFile).keys, apiKey = keys.COMFY_CLOUD_API_KEY;
  if (!apiKey) throw new Error("COMFY_CLOUD_API_KEY is missing from keys.env");
  const hide = (s) => scrub(s, Object.values(keys));
  const once = async (route, init) => {
    for (;;) {
      const res = await fetch(new URL(route, config.comfyUrl), { ...init, signal: init.signal ?? ctl.signal,
        headers: { authorization: `Bearer ${apiKey}`, ...init.headers } });
      if (res.status === 429 && !init.method) {
        await sleep(1000 * (Number(res.headers.get("retry-after") ?? 5) || 0), null, { signal: ctl.signal });
        continue;
      }
      if (init.redirect) return res;
      const text = await res.text();
      const bad = (msg) => Object.assign(new Error(msg), { status: res.status });
      if (res.status === 403 && route === "/api/v2/jobs") throw bad("comfy cloud refused the job: API jobs need a paid Comfy Cloud plan");
      if (!res.ok) throw bad(`comfy cloud ${route}: HTTP ${res.status} ${hide(text).slice(0, 300)}`);
      return JSON.parse(text);
    }
  };
  const api = (route, init = {}) => init.method ? once(route, init) : again(config, ctl, () => once(route, init));
  api.once = once; // for a caller that repeats a larger step itself
  return { keys, apiKey, api, hide };
}
const again = (config, ctl, get) => retrying(get, { delayMs: config.comfyPollMs, signal: ctl.signal });

// Waits for a submitted job and downloads its outputs into cwd/items: { items, metrics }. An error with `over` means
// the job ended and there is nothing to collect.
async function collect(config, job, slug, cwd, ctl, api) {
  const over = (msg) => Object.assign(new Error(msg), { over: true });
  for (const end = Date.now() + config.comfyTimeoutMs; ;) {
    if (job.status === "succeeded") break;
    if (FAILED.includes(job.status)) throw over(`comfy cloud job ${job.id} ${job.status}` +
      (job.error?.message ? `: ${job.error.message}` : ""));
    if (Date.now() > end) throw new Error(`comfy cloud job ${job.id}: not done after ${config.comfyTimeoutMs / 1000} s`);
    await sleep(config.comfyPollMs, null, { signal: ctl.signal });
    job = await api(job.urls?.self ?? `/api/v2/jobs/${encodeURIComponent(job.id)}`);
  }
  const items = [];
  for (const [k, o] of (job.outputs ?? []).filter((o) => !["latent", "text"].includes(o.type)).entries()) {
    const bytes = await again(config, ctl, async () => {
      // the content URL redirects to a signed storage URL: follow it without the key
      let res = await api.once(o.url, { redirect: "manual" });
      if (res.status >= 300 && res.status < 400) res = await fetch(res.headers.get("location"), { signal: ctl.signal });
      if (!res.ok) throw Object.assign(new Error(`comfy cloud output ${o.name}: HTTP ${res.status}`), { status: res.status });
      return Buffer.from(await res.arrayBuffer());
    });
    const file = `${slug}${k ? `-${k + 1}` : ""}${path.extname(o.name ?? "")}`;
    fs.writeFileSync(path.join(cwd, "items", file), bytes);
    items.push(file);
  }
  if (!items.length) throw over(`comfy cloud job ${job.id} saved no output`);
  return { items, metrics: job.metrics };
}

// The error for a submitted job, naming it. A stop cancels the job. A job that is over loses its pending record; one
// that may still finish keeps it, and the error carries `pending`.
async function failed(e, job, pending, cost, ctl, api, hide) {
  if (ctl.signal.aborted) await api(job.urls?.cancel ?? `/api/v2/jobs/${encodeURIComponent(job.id)}/cancel`,
    { method: "POST", signal: AbortSignal.timeout(10_000) }).catch(() => {});
  const over = e.over || ctl.signal.aborted;
  if (over) dropPending(pending, job.id);
  const msg = e.message.includes(job.id) ? e.message : `comfy cloud job ${job.id}: ${e.message}`;
  return Object.assign(new Error(hide(msg)), { cost, ...!over && { pending: job.id } });
}
