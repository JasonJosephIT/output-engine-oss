// Product renders (#35): lighting presets, the render spec on a job, and one render run (Blender builds
// scene.blend, renders the frames, the engine checks them and makes the items). The same run serves a
// cloud room (#43, room/render-job.mjs), with each render's frames from a GPU pod (podFrames).
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";
import { fail } from "./errors.js";
import { text } from "./job-files.js";
import { round } from "./plugins/output-engine/lib/common.mjs";

const HERE = path.join(path.dirname(fileURLToPath(import.meta.url)), "render");
const BUILTIN = JSON.parse(fs.readFileSync(path.join(HERE, "presets.json"), "utf8"));
const NAME = /^[\w-]+$/;

const num = (v) => typeof v === "number" && Number.isFinite(v);
const vec = (v) => Array.isArray(v) && v.length === 3 && v.every(num);

// Built-ins first, then the org root's custom presets. A hand-placed file that is unreadable,
// invalid or named like a built-in is skipped: names become item file names.
export const presets = (config) => {
  const dir = path.join(config.orgRoot, ".lighting-presets");
  let custom = [];
  try { custom = fs.readdirSync(dir).filter((f) => f.endsWith(".json")).sort(); } catch {}
  return [...BUILTIN.map((p) => ({ ...p, builtin: true })), ...custom.flatMap((f) => {
    let p;
    try { p = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")); } catch { return []; }
    return p && text(p.name) && NAME.test(p.name) && !BUILTIN.some((b) => b.name === p.name) &&
      text(p.display) && validSpec(p.spec) && (p.hdri === undefined || text(p.hdri) && path.isAbsolute(p.hdri))
      ? [{ ...p, builtin: false }] : [];
  })];
};

const validSpec = (s) => s && typeof s === "object" && s.world && vec(s.world.color) &&
  num(s.world.strength) && s.world.strength >= 0 &&
  (s.world.hdri === undefined || text(s.world.hdri) && NAME.test(s.world.hdri)) &&
  Array.isArray(s.lights) && s.lights.every((l) => l && vec(l.position) && num(l.energy) &&
    l.energy >= 0 && num(l.size) && l.size > 0 && (l.color === undefined || vec(l.color)) &&
    (l.type === undefined || ["AREA", "POINT", "SPOT", "SUN"].includes(l.type)));

// A custom preset: { name, display, spec, hdri? } where hdri is an absolute path to an HDRI file.
export const savePreset = (config, { name, display, spec, hdri } = {}) => {
  if (!text(name) || !NAME.test(name)) throw fail(400, "name must be letters, digits, _ or -");
  if (!text(display) || !display.trim()) throw fail(400, "display must be a string without NUL bytes");
  if (hdri !== undefined && !(text(hdri) && path.isAbsolute(hdri)))
    throw fail(400, "hdri must be an absolute path without NUL bytes");
  if (!validSpec(spec)) throw fail(400, "spec must be { world: { color: [r, g, b], strength, hdri? }, " +
    "lights: [{ type?, position: [x, y, z], energy, size, color? }] }");
  if (BUILTIN.some((p) => p.name === name)) throw fail(409, `${name} is a built-in preset`);
  const preset = { name, display, spec, ...hdri !== undefined && { hdri } };
  const dir = path.join(config.orgRoot, ".lighting-presets");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${name}.json`), JSON.stringify(preset, null, 2));
  return { ...preset, builtin: false };
};

export const ANGLES = ["front", "three-quarter", "back", "top-down", "low-hero", "macro"];
// the model files a product entry's model/ may hold
export const MODEL = /\.(glb|gltf|obj|fbx|blend)$/i;
// a render run's retries after its first render: one when Blender fails, two when the checks do
export const INFRA = 1, QUALITY = 2;
export const SIZES = { "1:1": [2048, 2048], "4:5": [1638, 2048], "9:16": [1152, 2048], "16:9": [2048, 1152] };

// The render spec of a job with a render kind, checked whole at create; returns what job.json keeps.
// cloud: the job's campaign is a cloud one (its renders run on GPU pods), so every detail renders.
export const renderSpec = (config, { product, ingredients, kind, detail, angle, aspect, seconds, preset,
  presets: names }, cloud = false) => {
  const all = presets(config), known = new Set(all.map((p) => p.name));
  const solids = kind === "pour" || kind === "scatter";
  // a pour or scatter is a still unless it has seconds
  const motion = kind === "turntable" || solids && seconds !== undefined;
  const cam = angle?.camera;
  if (!["turntable", "lighting-set", "pour", "scatter"].includes(kind))
    throw fail(400, "render.kind must be turntable, lighting-set, pour or scatter");
  if (!["draft", "product-real", "hero-macro"].includes(detail))
    throw fail(400, "render.detail must be draft, product-real or hero-macro");
  if (!ANGLES.includes(angle) && !(cam && vec(cam.location) && vec(cam.rotation) && num(cam.lens) &&
    cam.lens > 0)) throw fail(400, `render.angle must be ${ANGLES.join(", ")} or ` +
    "{ camera: { location: [x, y, z], rotation: [x, y, z] (degrees), lens (mm) } }");
  if (!Object.hasOwn(SIZES, aspect)) throw fail(400, "render.aspect must be 1:1, 4:5, 9:16 or 16:9");
  if (motion ? !(num(seconds) && seconds >= 3 && seconds <= 15) : seconds !== undefined)
    throw fail(400, "render.seconds (3–15) is for motion only, and motion needs it");
  if (kind === "lighting-set" ? preset !== undefined || !Array.isArray(names) || !names.length ||
    new Set(names).size !== names.length || !names.every((n) => known.has(n))
    : names !== undefined || !known.has(preset))
    throw fail(400, "render.preset names a known lighting preset; a lighting-set takes " +
      "render.presets, a list of distinct known presets, instead");
  if (solids && ingredients !== true) throw fail(400, "render.ingredients must be true for pour and scatter");
  // a custom preset's HDRI is a file on this Mac: the room and its pods can't read it
  const hdri = cloud && (names ?? [preset]).find((name) => all.find((p) => p.name === name).hdri);
  if (hdri) throw fail(409, `lighting preset ${hdri} uses an HDRI on this Mac; a cloud render can't reach it`);
  if (!cloud && detail === "hero-macro") throw fail(409, "hero-macro needs a cloud campaign (Runpod renders, #38)");
  if (!cloud && motion && detail === "product-real")
    throw fail(409, "product-real motion needs a cloud campaign (Runpod renders, #38)");
  return { product, ingredients: ingredients === true, kind, detail,
    angle: cam ? { camera: { location: cam.location, rotation: cam.rotation, lens: cam.lens } } : angle, aspect,
    ...kind === "lighting-set" ? { presets: names } : { ...motion && { seconds }, preset } };
};

// Runs a program to its end in its own process group: { code, signal, out, err (stderr tail),
// error, ms }; never rejects. ctl.child is the running child, so a stop can kill it.
export const exec = (bin, args, opts, ctl) => new Promise((resolve) => {
  let out = "", err = "", child;
  const t0 = Date.now();
  try { child = spawn(bin, args, { detached: true, ...opts }); } catch (e) {
    return resolve({ code: null, error: e.message, out, err, ms: 0 });
  }
  ctl.child = child;
  const done = (r) => { ctl.child = null; resolve({ out, err, ms: Date.now() - t0, ...r }); };
  child.stdout?.setEncoding("utf8").on("data", (c) => { out += c; });
  child.stderr?.setEncoding("utf8").on("data", (c) => { err = (err + c).slice(-2048); });
  child.on("error", (e) => done({ code: null, error: e.message }));
  child.on("close", (code, signal) => done({ code, signal }));
});

// Decodes a non-interlaced PNG into { channels, depth, px } (unfiltered bytes, big-endian at 16 bits).
// ponytail: no palette or interlaced PNGs; Blender writes neither.
const readPng = (file) => {
  const buf = fs.readFileSync(file);
  if (buf.length < 8 || buf.readUInt32BE(0) !== 0x89504e47) throw new Error("not a PNG");
  let pos = 8, ihdr;
  const idat = [];
  while (pos + 8 <= buf.length) {
    const len = buf.readUInt32BE(pos), type = buf.toString("ascii", pos + 4, pos + 8);
    if (type === "IHDR") ihdr = buf.subarray(pos + 8, pos + 8 + len);
    if (type === "IDAT") idat.push(buf.subarray(pos + 8, pos + 8 + len));
    if (type === "IEND") break;
    pos += 12 + len;
  }
  const channels = { 0: 1, 2: 3, 4: 2, 6: 4 }[ihdr?.[9]];
  if (!channels || ihdr[12]) throw new Error("unsupported PNG");
  const w = ihdr.readUInt32BE(0), h = ihdr.readUInt32BE(4), depth = ihdr[8];
  const bpp = Math.max(1, channels * depth / 8), stride = Math.ceil(w * channels * depth / 8);
  const raw = zlib.inflateSync(Buffer.concat(idat)), px = Buffer.alloc(stride * h);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)], i = y * (stride + 1) + 1, o = y * stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? px[o + x - bpp] : 0, b = y ? px[o - stride + x] : 0;
      const c = x >= bpp && y ? px[o - stride + x - bpp] : 0;
      let p = 0;
      if (f === 1) p = a;
      else if (f === 2) p = b;
      else if (f === 3) p = (a + b) >> 1;
      else if (f === 4) {
        const q = a + b - c, pa = Math.abs(q - a), pb = Math.abs(q - b), pc = Math.abs(q - c);
        p = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      px[o + x] = (raw[i + x] + p) & 255;
    }
  }
  return { channels, depth, px };
};

// The cheap check of one frame: null when fine, else what is wrong with it.
const checkFrame = (file) => {
  let png;
  try {
    if (!fs.statSync(file).size) return "empty file";
    png = readPng(file);
  } catch (e) { return e.code === "ENOENT" ? "missing" : `unreadable: ${e.message}`; }
  const { channels, depth, px } = png;
  if (channels !== 2 && channels !== 4) return "no alpha";
  const size = depth / 8, max = 2 ** depth - 1, count = px.length / size / channels;
  const at = (i, c) => (size === 2 ? px.readUInt16BE((i * channels + c) * 2) : px[i * channels + c]) / max;
  let opaque = 0, light = 0;
  // ponytail: a coarse sample of about 10k pixels; a single bad pixel is the vision check's job
  for (let i = 0; i < count; i += Math.max(1, Math.floor(count / 10_000))) {
    if (at(i, channels - 1) < 0.01) continue;
    opaque++;
    for (let c = 0; c < channels - 1; c++) light = Math.max(light, at(i, c));
  }
  return !opaque ? "empty (fully transparent)" : light < 0.02 ? "all black" : null;
};

const angleText = (a) => typeof a === "string" ? a : `custom camera at ${a.camera.location.join(", ")}`;
const specText = (r) => `${r.kind}, ${r.detail}, ${angleText(r.angle)} angle, ${r.aspect}` +
  (r.seconds ? `, ${r.seconds} s at 24 fps` : "") + `, lighting ${(r.presets ?? [r.preset]).join(", ")}`;

// The vision check: claude reads up to 4 frames and the label art, and answers { ok, reasons }.
const vision = async (config, dir, frames, label, r, ctl) => {
  const pick = frames.length <= 4 ? frames
    : [0, 1, 2, 3].map((i) => frames[Math.round(i * (frames.length - 1) / 3)]);
  const prompt = ["Render check for an Output Engine product render. Read each image below with the Read tool.",
    `Frames:\n${pick.map((f) => `- ${f}`).join("\n")}`,
    ...label ? [`Label art (the product's real label): ${label}`] : [],
    `Shot spec: ${specText(r)}.`,
    (label ? "Check that the label on the product matches the label art" : "There is no label art: check " +
      "that the product's label is legible") + ", that the framing matches the shot spec " +
      "(the whole product in frame unless the angle is macro), and that nothing pokes through or is missing" +
      (r.kind === "pour" || r.kind === "scatter" ? ", with no pieces poking through the product or label." : "."),
    'Reply with JSON only: {"ok": true or false, "reasons": ["what is wrong"]}'].join("\n\n");
  const { code, signal, out, error } = await exec(config.claudeBin, ["-p", prompt, "--output-format", "json",
    "--allowedTools", "Read", ...config.claudeArgs], { cwd: dir, env: ctl.env, stdio: ["ignore", "pipe", "ignore"],
    timeout: config.visionTimeoutMs, killSignal: "SIGKILL" }, ctl);
  let cost = 0;
  try {
    const res = JSON.parse(out);
    cost = num(res.total_cost_usd) ? res.total_cost_usd : 0;
    const v = JSON.parse(res.result.slice(res.result.indexOf("{"), res.result.lastIndexOf("}") + 1));
    if (typeof v.ok === "boolean") return { cost, verdict: true, reasons: v.ok ? []
      : Array.isArray(v.reasons) && v.reasons.length ? v.reasons.map(String) : ["vision check failed"] };
  } catch {}
  return { cost, verdict: false, reasons: ["vision check gave no verdict" + (error ? `: ${error}`
    : signal ? " (timed out)" : code ? ` (exit ${code})` : "")] };
};

// The pieces of a pour or scatter: one entry per ingredients/<slug>/, its ingredient.json fields
// where valid, else defaults (a flake; colour the reference photo's mean when that is a PNG; count 0
// or none means 60). Returns { list, notes }: notes name each field that was invalid and fell back.
// An ingredient.json that is there but unreadable fails the run. Solid counts share the bake cap
// (draft 120 pieces, else 400), each keeping at least one; a supplied model replaces procedural pieces.
const SHAPES = ["flake", "chunk", "sphere", "liquid"];
const ingredientsOf = (product, draft) => {
  const dir = path.join(product, "ingredients"), notes = [];
  const isDir = (f) => { try { return fs.statSync(f).isDirectory(); } catch { return false; } };
  const list = listed(dir, /^[^.]/).filter((slug) => isDir(path.join(dir, slug))).map((slug) => {
    const at = path.join(dir, slug), file = path.join(at, "ingredient.json");
    let s = {};
    if (fs.existsSync(file)) {
      try { s = JSON.parse(fs.readFileSync(file, "utf8")); } catch (e) {
        throw new Error(`unreadable ingredients/${slug}/ingredient.json: ${e.message}`);
      }
      if (!s || typeof s !== "object" || Array.isArray(s))
        throw new Error(`unreadable ingredients/${slug}/ingredient.json: not a JSON object`);
    }
    const unit = (v) => num(v) && v >= 0 && v <= 1;
    // a field's value when valid; when absent the fallback, and when invalid the fallback plus a note
    const field = (name, ok, fallback) => {
      if (s[name] === undefined) return fallback();
      if (ok(s[name])) return s[name];
      const used = fallback();
      notes.push(`${slug}: ${name} ${JSON.stringify(s[name])} is invalid, used ${JSON.stringify(used)}`);
      return used;
    };
    const shape = field("shape", (v) => SHAPES.includes(v), () => "flake");
    const model = listed(at, /\.(blend|glb|obj)$/i)[0];
    return { slug, shape,
      size_mm: field("size_mm", (v) => Array.isArray(v) && v.length === 2 && v.every(num) && v[0] > 0 &&
        v[0] <= v[1], () => [8, 14]),
      color: field("color", (v) => vec(v) && v.every(unit), () => meanColor(at) ?? [0.8, 0.8, 0.8]),
      roughness: field("roughness", unit, () => 0.5),
      count: shape === "liquid" ? 0 : field("count", (v) => Number.isInteger(v) && v >= 0, () => 60) || 60,
      ...model && { model: path.join(at, model) } };
  });
  const solids = list.filter((i) => i.count), cap = draft ? 120 : 400;
  const total = () => solids.reduce((a, i) => a + i.count, 0), all = total();
  if (all > cap) {
    for (const i of solids) i.count = Math.max(1, Math.floor(i.count * cap / all));
    // ponytail: one piece at a time off the largest; the overshoot is at most one per ingredient
    while (total() > cap) solids.reduce((a, i) => (i.count > a.count ? i : a)).count--;
  }
  return { list, notes };
};

// the mean colour of the first PNG in dir, made linear (Blender's Base Color is scene-linear) and
// rounded to 3 places; null when there is none
// ponytail: PNG only; a JPEG reference falls back to neutral
const linear = (c) => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
const meanColor = (dir) => {
  const file = listed(dir, /\.png$/i)[0];
  if (!file) return null;
  try {
    const { channels, depth, px } = readPng(path.join(dir, file));
    if (channels < 3) return null;
    const size = depth / 8, count = px.length / size / channels, sum = [0, 0, 0];
    const step = Math.max(1, Math.floor(count / 10_000));
    let n = 0;
    for (let i = 0; i < count; i += step, n++) for (let c = 0; c < 3; c++)
      sum[c] += linear((size === 2 ? px.readUInt16BE((i * channels + c) * 2) : px[i * channels + c]) /
        (2 ** depth - 1));
    return sum.map((v) => Math.round(v / n * 1000) / 1000);
  } catch { return null; }
};

const pad = (f) => `frame_${String(f).padStart(4, "0")}.png`;
const listed = (dir, re) => {
  try { return fs.readdirSync(dir).filter((f) => re.test(f)).sort(); } catch { return []; }
};

// The Mac's frame renderer: render.py in the local Blender, on the scene build_scene.py made in dir.
// A frame renderer resolves to { crashed?: why it failed, cost?: what it spent } and leaves
// result.json (and blender.log) in dir.
const macFrames = async (dir, blender) =>
  ({ crashed: await blender(dir, [path.join(dir, "scene.blend"), "--python", path.join(HERE, "render.py"), "--",
    dir, path.join(dir, "tmp")]) });

// A cloud room's frame renderer: one GPU pod per request (gpu.js) on the campaign volume, mounted at
// root here and at /workspace on the pod, so dir is the same folder on both. owner: { job, run } the
// GPU spend is booked to.
export const podFrames = (gpu, campaign, root, owner = {}) => async (dir) => {
  const at = path.relative(root, dir);
  try {
    const { usd } = await gpu.renderOnPod({ campaign, rid: at.split(path.sep).join("-"), dir: at.split(path.sep).join("/"),
      spec: JSON.parse(fs.readFileSync(path.join(dir, "request.json"), "utf8")), ...owner,
      readJson: async (p) => JSON.parse(fs.readFileSync(path.join(root, p), "utf8")) });
    return { cost: usd };
  } catch (e) { return { crashed: e.message, cost: e.usd ?? 0 }; }
};

// One render run in cwd (runs/<n>): build + render + checks, with one infra retry and up to two
// quality retries, then the items. product is the snapshot's product entry; redo lists the items a
// reviewer sent back ([{ file, feedback }]). ctl is the run's handle: ctl.child is the running
// child, ctl.stopped makes the run reject as stopped, ctl.onBlender(pid) hears each Blender start.
// frames renders a built scene's frames: the Mac's Blender by default, podFrames in a cloud room.
// Resolves to { items: [{ file, flagged? }], cost } with items/, sources/ and report.md written;
// rejects when Blender keeps failing, with the spend so far on the error's cost.
export async function renderRun(config, r, cwd, product, ctl, redo = [], frames = macFrames) {
  let cost = 0;
  try { return { ...await render(config, r, cwd, product, ctl, redo, frames, (c) => { cost = round(cost + c); }), cost }; }
  catch (e) { throw Object.assign(e, { cost }); }
}

async function render(config, r, cwd, product, ctl, redo, renderFrames, spend) {
  const model = listed(path.join(product, "model"), MODEL)[0];
  if (!model) throw new Error(`no .glb, .gltf, .obj, .fbx or .blend in ${path.join(product, "model")}`);
  // the front label when there are several (label/ also holds dielines)
  const labels = listed(path.join(product, "label"), /^[^.]/);
  const labelFile = labels.find((f) => /front|label/i.test(f)) ?? labels[0];
  const label = labelFile && path.join(product, "label", labelFile);
  const labelImages = labels.filter((f) => /\.(png|jpe?g|webp|tiff?)$/i.test(f));
  const labelImageFile = labelImages.find((f) => /front|label/i.test(f)) ?? labelImages[0];
  const labelImage = labelImageFile && path.join(product, "label", labelImageFile);
  const labelBackFile = labelImages.find((f) => /back/i.test(f));
  const labelBackImage = labelBackFile && path.join(product, "label", labelBackFile);
  const all = presets(config);
  const names = r.presets ?? [r.preset];
  const lights = names.map((name) => {
    const p = all.find((x) => x.name === name);
    if (!p) throw new Error(`unknown lighting preset: ${name}`);
    return p.hdri ? { ...p.spec, world: { ...p.spec.world, hdri: p.hdri } } : p.spec;
  });
  const n = r.seconds ? Math.round(r.seconds * 24) : names.length;
  const draft = r.detail === "draft";
  // a pour still is caught mid-pour, a scatter still once it has settled
  const solids = r.kind === "pour" || r.kind === "scatter";
  const { list: ingredients, notes } = solids ? ingredientsOf(product, draft) : { notes: [] };
  if (solids && !ingredients.some((i) => i.count || r.kind === "pour" && i.shape === "liquid"))
    throw new Error(`a ${r.kind} needs a solid ingredient${r.kind === "pour" ? " or a liquid" : ""}; ` +
      `${path.basename(product)} has ${ingredients.length ? "only liquids" : "no ingredients"}`);
  // a pour still lets its pieces go over its sim: a long enough one that at most 8 wait per frame
  const pieces = ingredients?.reduce((a, i) => a + i.count, 0);
  const bake = solids && { ingredients, sim_frames: r.seconds ? n
    : r.kind === "pour" ? Math.max(24, Math.ceil(pieces / 8) + 3) : 48 };
  const timeout = config.renderTimeoutMs;
  // every child runs through here: a stop kills the child, and the run ends at once
  const run = async (bin, args, opts) => {
    const res = await exec(bin, args, opts, ctl);
    if (ctl.stopped) throw new Error("stopped by user");
    return res;
  };
  const blender = async (dir, args, name = "blender.log") => {
    const log = fs.openSync(path.join(dir, name), "a");
    try {
      const pending = run(config.blenderBin, ["-b", "--factory-startup", "--python-exit-code", "1", ...args],
        { cwd: dir, env: ctl.blenderEnv, stdio: ["ignore", log, log], timeout, killSignal: "SIGKILL" });
      if (ctl.child) ctl.onBlender?.(ctl.child.pid);
      const { code, signal, error, ms } = await pending;
      return error || (signal === "SIGKILL" && ms >= timeout ? `timed out after ${timeout / 1000} s`
        : signal ? `killed by ${signal}` : code ? `exit ${code}` : null);
    } finally { fs.closeSync(log); }
  };
  // a redo starts where a quality retry would: the same shot at raised samples
  let samples = (draft ? 16 : 256) * (redo.length ? 2 : 1), infra = INFRA, quality = QUALITY, rid = 0,
    dir, reasons;
  const log = [];
  for (;;) {
    dir = path.join(cwd, "renders", String(++rid));
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "request.json"), JSON.stringify({ blend: "scene.blend", kind: r.kind,
      model: path.join(product, "model", model), angle: r.angle,
      ...labelImage && { label_image: labelImage },
      ...labelBackImage && { label_back_image: labelBackImage },
      resolution: SIZES[r.aspect].map((v) => draft ? v / 2 : v).map((v) => Math.round(v / 2) * 2),
      samples, frames: [1, n], fps: 24, lights, ...bake && { ...bake, seed: rid }, timeout_s: timeout / 1000 }, null, 2));
    // the scene build logs to build.log: a pod's supervisor writes blender.log afresh
    let crashed = await blender(dir, ["--python", path.join(HERE, "build_scene.py"), "--", dir], "build.log"), cost = 0;
    if (!crashed) {
      ({ crashed, cost = 0 } = await renderFrames(dir, blender));
      if (ctl.stopped) throw new Error("stopped by user");
      spend(cost);
    }
    // render.py writes result.json; the engine owns the logs, so it adds them and the last one's tail
    const resultFile = path.join(dir, "result.json");
    let result = {};
    try { result = JSON.parse(fs.readFileSync(resultFile, "utf8")); } catch {}
    const logs = ["build.log", "blender.log"].filter((f) => fs.existsSync(path.join(dir, f)));
    const tail = fs.readFileSync(path.join(dir, logs.at(-1)), "utf8").split("\n").slice(-30);
    const failure = crashed || (result.status !== "ok" ? `render.py: ${result.status ?? "no result.json"}` : null);
    const timedOut = crashed ? crashed.startsWith("timed") : result.status === "timeout";
    fs.writeFileSync(resultFile, JSON.stringify({ ...result,
      ...failure && { status: timedOut ? "timeout" : "failed", error: failure }, cost, log_tail: tail,
      files: [...(result.files ?? []).filter((f) => !logs.includes(f.name)),
        ...logs.map((name) => ({ name, bytes: fs.statSync(path.join(dir, name)).size }))] }, null, 2));
    if (failure) {
      if (infra-- > 0) { log.push(`- render ${rid}: Blender failed (${failure}); infra retry`); continue; }
      log.push(`- render ${rid}: Blender failed (${failure})`);
      fs.writeFileSync(path.join(cwd, "report.md"), report(r, log, [], redo, notes));
      throw new Error(`Blender failed twice: ${failure}`);
    }
    // cheap checks first, one frame per turn of the event loop; the vision check only looks at
    // frames that passed them
    const frames = Array.from({ length: n }, (_, i) => path.join(dir, "frames", pad(i + 1)));
    reasons = [];
    for (const [i, f] of frames.entries()) {
      await new Promise(setImmediate);
      const bad = checkFrame(f);
      if (bad) reasons.push({ frame: i + 1, text: `frame ${i + 1}: ${bad}` });
    }
    if (ctl.stopped) throw new Error("stopped by user");
    if (listed(path.join(dir, "frames"), /\.png$/).length !== n || listed(path.join(dir, "shadow"), /\.png$/)
      .length !== n) reasons.push({ frame: null, text: `expected ${n} frames and ${n} shadow frames` });
    if (!reasons.length) {
      // no verdict (the CLI failed or timed out) asks again; it never re-renders
      let v;
      for (let t = 0; t < 2 && !v?.verdict; t++) {
        if (v) log.push(`- render ${rid}: ${v.reasons[0]}; asked again`);
        v = await vision(config, dir, frames, label, r, ctl);
        if (ctl.stopped) throw new Error("stopped by user");
        spend(v.cost);
      }
      reasons = v.reasons.map((why) => ({ frame: null, text: `vision: ${why}` }));
      if (!v.verdict) { log.push(`- render ${rid}: ${v.reasons[0]}`); break; }
    }
    if (!reasons.length) { log.push(`- render ${rid}: passed`); break; }
    const why = reasons.map((x) => x.text).join("; ");
    if (quality-- <= 0) { log.push(`- render ${rid}: checks failed: ${why}`); break; }
    samples *= 2;
    log.push(`- render ${rid}: checks failed: ${why}; quality retry at ${samples} samples`);
  }

  // items: 8-bit PNG previews of stills, an H.264 MP4 of motion over white; the 16-bit masters stay
  const items = path.join(cwd, "items"), sources = path.join(cwd, "sources");
  fs.mkdirSync(items, { recursive: true });
  fs.mkdirSync(sources, { recursive: true });
  const ffmpeg = async (args) => {
    const { code, err, error } = await run(config.ffmpegBin, ["-loglevel", "error", "-y", ...args],
      { stdio: ["ignore", "ignore", "pipe"] });
    if (code !== 0) throw new Error(`ffmpeg failed: ${err.trim() || error || `exit ${code}`}`);
  };
  const made = r.seconds ? [{ file: `${r.kind}.mp4`, frames: [1, n] }]
    : solids ? [{ file: `${r.kind}.png`, frames: [1, 1] }]
    : names.map((name, i) => ({ file: `${name}.png`, frames: [i + 1, i + 1] }));
  for (const { file, frames: [a] } of made)
    await ffmpeg(r.seconds
      ? ["-framerate", "24", "-i", path.join(dir, "frames", "frame_%04d.png"), "-filter_complex",
        "[0:v]split[a][b];[a]drawbox=c=white:t=fill[bg];[bg][b]overlay,format=yuv420p", "-c:v", "libx264",
        path.join(items, file)]
      : ["-i", path.join(dir, "frames", pad(a)), "-pix_fmt", "rgba", path.join(items, file)]);
  for (const f of ["scene.blend", "request.json"]) fs.copyFileSync(path.join(dir, f), path.join(sources, f));
  const out = made.map(({ file, frames: [a, b] }) => {
    const why = reasons.filter((x) => x.frame === null || x.frame >= a && x.frame <= b).map((x) => x.text);
    return { file, ...why.length && { flagged: "failed", reasons: why } };
  });
  fs.writeFileSync(path.join(cwd, "report.md"), report(r, log, out, redo, notes));
  return { items: out.map(({ file, flagged }) => ({ file, ...flagged && { flagged } })) };
}

const report = (r, log, items, redo, notes) => [`# Render report\n\nShot: ${specText(r)}.`,
  ...notes.length ? [`## Ingredient settings\n\n${notes.map((x) => `- ${x}`).join("\n")}`] : [],
  ...redo.length ? [`## Redo asked for\n\n${redo.map((i) => `- ${i.file}: ${i.feedback ?? ""}`).join("\n")}`] : [],
  `## Renders\n\n${log.join("\n")}`,
  ...items.length ? [`## Items\n\n${items.map((i) => `- ${i.file}: ${i.flagged
    ? `FAILED its checks: ${i.reasons.join("; ")}` : "passed its checks"}`).join("\n")}`] : []].join("\n\n") + "\n";
