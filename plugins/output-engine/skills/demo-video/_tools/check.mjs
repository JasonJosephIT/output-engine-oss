#!/usr/bin/env node
// check.mjs — deterministic checks for the demo-video workspace (Node 22+ built-ins; ffprobe for media).
// Prints one JSON object; exit 0 when ok, 1 on any error (one-line reason on stderr first).
//
//   node _tools/check.mjs concept <01_concept/output dir or concept.json>
//   node _tools/check.mjs scene   <02_scene_plate/output dir>  [--concept <concept.json>]
//   node _tools/check.mjs film    <03_screen_film/output dir>  [--concept <concept.json>]
//   node _tools/check.mjs hook    <04_hook/output dir>         [--concept <concept.json>]
//   node _tools/check.mjs master  <05_assembly/output dir>     [--concept <concept.json>]
//   node _tools/check.mjs run     <run dir>                    [--concept <concept.json>]
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

const HELP = `check.mjs — deterministic checks for a demo-video run

  concept <01_concept/output | concept.json>   format, hook, beats contiguous, text readability, fields
  scene   <02_scene_plate/output>              plate file + size, screen quad, camera drift, segment
  film    <03_screen_film/output>              renderAt/__ready, mp4 dims/fps/duration, beats = concept
  hook    <04_hook/output>                     line = concept, duration, consent, mp4 format
  master  <05_assembly/output>                 ffprobe master, poster, share copy, spend <= estimate
  run     <run dir>                            every stage check + every stage check.md gate

  --concept <concept.json>  override the concept path (default: <run>/01_concept/output/concept.json)
  Prints JSON. Exit 0 ok, 1 any error.`;

const FORMATS = { "9:16": [1080, 1920], "1:1": [1080, 1080], "16:9": [1920, 1080] };
const HOOK_TYPES = ["talking-head", "text-card", "pov"];
const PLATE_SOURCES = ["generated", "photo", "existing"];
const AUDIO_KINDS = ["licensed-music", "original", "none"];
const STAGES = [["01_concept", "concept"], ["02_scene_plate", "scene"], ["03_screen_film", "film"], ["04_hook", "hook"], ["05_assembly", "master"]];

function parseArgs(argv) {
  const pos = [], flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--help" || a === "-h") flags.help = true;
    else if (a.startsWith("--")) { flags[a.slice(2)] = argv[i + 1] !== undefined && !argv[i + 1].startsWith("--") ? argv[++i] : "true"; }
    else pos.push(a);
  }
  return { pos, flags };
}
const isObj = (x) => x && typeof x === "object" && !Array.isArray(x);
const str = (x) => typeof x === "string" && x.trim().length > 0;
const num = (x) => typeof x === "number" && Number.isFinite(x);
const near = (a, b, tol) => Math.abs(a - b) <= tol;
const words = (s) => s.trim().split(/\s+/).filter(Boolean).length;
const round = (x, d = 2) => Math.round(x * 10 ** d) / 10 ** d;

function readJson(file, R) {
  if (!fs.existsSync(file)) { R.errors.push(`missing file: ${file}`); return null; }
  try { return JSON.parse(fs.readFileSync(file, "utf8")); }
  catch (e) { R.errors.push(`cannot parse ${path.basename(file)}: ${e.message}`); return null; }
}
function defaultConcept(outDir) { return path.resolve(outDir, "..", "..", "01_concept", "output", "concept.json"); }
function loadConcept(conceptPath, R) {
  const c = readJson(conceptPath, R);
  if (!c) return null;
  if (!isObj(c)) { R.errors.push("concept.json is not an object"); return null; }
  return c;
}
function formatOf(c) {
  const f = c && c.format;
  if (!isObj(f)) return null;
  return { aspect: f.aspect, width: f.width, height: f.height, fps: f.fps };
}
function sameFormat(f, R, where = "") {
  if (!f || !FORMATS[f.aspect]) { R.errors.push(`${where}format.aspect must be one of ${Object.keys(FORMATS).join(", ")}`); return; }
  const [w, h] = FORMATS[f.aspect];
  if (f.width !== w || f.height !== h) R.errors.push(`${where}format ${f.aspect} must be ${w}x${h}, got ${f.width}x${f.height}`);
  if (!Number.isInteger(f.fps) || f.fps < 24 || f.fps > 60) R.errors.push(`${where}format.fps must be an integer 24-60`);
  else if (f.fps !== 30) R.warnings.push(`${where}format.fps is ${f.fps}; default is 30`);
}

function parseRate(s) {
  if (!s) return null;
  const m = /^(\d+)\/(\d+)$/.exec(s);
  if (m) return Number(m[2]) ? Number(m[1]) / Number(m[2]) : null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}
function ffprobe(file) {
  const r = spawnSync("ffprobe", ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", file], { encoding: "utf8" });
  if (r.error && r.error.code === "ENOENT") return { ok: false, error: "ffprobe not found on PATH (install ffmpeg)" };
  if (r.status !== 0) return { ok: false, error: ((r.stderr || "").trim().split(/\r?\n/).pop() || "ffprobe failed").slice(0, 200) };
  try {
    const j = JSON.parse(r.stdout);
    const streams = j.streams || [];
    const v = streams.find((s) => s.codec_type === "video") || null;
    const a = streams.find((s) => s.codec_type === "audio") || null;
    return {
      ok: true, width: v ? v.width : null, height: v ? v.height : null,
      fps: v ? parseRate(v.avg_frame_rate || v.r_frame_rate) : null,
      codec: v ? v.codec_name : null, pix_fmt: v ? v.pix_fmt : null,
      has_audio: !!a, audio_codec: a ? a.codec_name : null,
      duration: Number(j.format && j.format.duration !== undefined ? j.format.duration : v && v.duration),
    };
  } catch { return { ok: false, error: "could not parse ffprobe output" }; }
}
function pngSize(file) {
  try {
    const b = fs.readFileSync(file);
    if (b.length > 24 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
  } catch {}
  return null;
}
function jpegSize(file) {
  try {
    const b = fs.readFileSync(file);
    if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null;
    let i = 2;
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) { i++; continue; }
      const m = b[i + 1];
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { height: b.readUInt16BE(i + 5), width: b.readUInt16BE(i + 7) };
      i += 2 + b.readUInt16BE(i + 2);
    }
  } catch {}
  return null;
}
const imageSize = (file) => pngSize(file) || jpegSize(file);

// ---------------------------------------------------------------- 01 concept
function checkConcept(fileOrDir) {
  const R = { check: "concept", ok: false, errors: [], warnings: [] };
  const file = fs.statSync(fileOrDir, { throwIfNoEntry: false })?.isDirectory() ? path.join(fileOrDir, "concept.json") : fileOrDir;
  const c = readJson(file, R);
  if (!c || R.errors.length) return finish(R);
  if (/TODO/.test(JSON.stringify(c))) R.errors.push("placeholder text left in concept.json (TODO)");
  const f = formatOf(c);
  sameFormat(f, R);
  if (!str(c.slug)) R.errors.push("slug is required");
  if (!num(c.duration_s)) R.errors.push("duration_s must be a number");
  else {
    if (c.duration_s < 12 || c.duration_s > 45) R.errors.push(`duration_s ${c.duration_s} is outside the allowed 12-45 s`);
    else if (c.duration_s < 18 || c.duration_s > 32) R.warnings.push(`duration_s ${c.duration_s} is outside the default 18-32 s`);
  }
  const h = c.hook;
  if (!isObj(h)) R.errors.push("hook is required");
  else {
    if (h.start !== 0) R.errors.push("hook.start must be 0");
    if (!num(h.end)) R.errors.push("hook.end must be a number");
    else if (h.end < 2 || h.end > 4.5) R.errors.push(`hook.end ${h.end} s is outside the allowed 2-4.5 s`);
    if (!HOOK_TYPES.includes(h.type)) R.errors.push(`hook.type must be one of ${HOOK_TYPES.join(", ")}`);
    if (!str(h.line)) R.errors.push("hook.line is required");
    else {
      const w = words(h.line);
      if (w > 12) R.errors.push(`hook.line has ${w} words; 12 at most`);
      if (num(h.end) && w * 0.3 > h.end + 0.6) R.errors.push(`hook.line needs ${round(w * 0.3)} s to read but the hook is ${h.end} s`);
    }
  }
  const beats = c.screen_beats;
  if (!Array.isArray(beats)) R.errors.push("screen_beats must be a list");
  else {
    if (beats.length < 4 || beats.length > 10) R.errors.push(`screen_beats has ${beats.length} beats; 4-10 required`);
    let prevEnd = isObj(h) && num(h.end) ? h.end : null;
    const seen = new Set();
    beats.forEach((b, i) => {
      const at = `screen_beats[${i}]${b && b.id ? ` (${b.id})` : ""}`;
      if (!isObj(b)) { R.errors.push(`${at} is not an object`); return; }
      if (!/^[a-z0-9][a-z0-9-]*$/.test(String(b.id || ""))) R.errors.push(`${at}.id must be a slug`);
      else if (seen.has(b.id)) R.errors.push(`${at}.id is duplicated`);
      else seen.add(b.id);
      const okTimes = num(b.start) && num(b.end) && b.end > b.start;
      if (!okTimes) { R.errors.push(`${at} needs numeric start < end`); return; }
      const dur = b.end - b.start;
      if (i === 0 && prevEnd !== null && !near(b.start, prevEnd, 0.02)) R.errors.push(`${at}.start ${b.start} must equal hook.end ${prevEnd}`);
      if (i > 0 && prevEnd !== null && !near(b.start, prevEnd, 0.02)) R.errors.push(`${at}.start ${b.start} does not meet the previous beat end ${prevEnd}`);
      if (num(c.duration_s) && b.end > c.duration_s + 0.02) R.errors.push(`${at}.end ${b.end} is past duration_s ${c.duration_s}`);
      if (dur < 1.0) R.errors.push(`${at} is ${round(dur)} s; a beat needs at least 1.0 s`);
      else if (dur < 1.5 || dur > 6) R.warnings.push(`${at} is ${round(dur)} s; 2-3 s is the default (1.5-6 tolerated)`);
      if (!str(b.title)) R.errors.push(`${at}.title is required`);
      const lines = b.on_screen_text;
      if (lines !== undefined && !Array.isArray(lines)) R.errors.push(`${at}.on_screen_text must be a list of lines`);
      else {
        const arr = lines || [];
        if (arr.length > 4) R.errors.push(`${at} shows ${arr.length} lines at once; 3 at most`);
        else if (arr.length > 3) R.warnings.push(`${at} shows ${arr.length} lines at once; 3 at most is comfortable`);
        let total = 0;
        arr.forEach((ln, j) => {
          if (!str(ln)) { R.errors.push(`${at}.on_screen_text[${j}] is empty`); return; }
          const w = words(ln);
          total += w;
          if (w > 8) R.errors.push(`${at}.on_screen_text[${j}] has ${w} words; 8 at most (6 preferred)`);
          else if (w > 6) R.warnings.push(`${at}.on_screen_text[${j}] has ${w} words; 6 at most preferred`);
        });
        if (total > 0 && total * 0.3 > dur + 0.15) R.errors.push(`${at} shows ${total} words: needs ${round(total * 0.3)} s to read but the beat is ${round(dur)} s`);
      }
      if (!str(b.motion)) R.warnings.push(`${at}.motion is empty`);
      if (!Array.isArray(b.assets)) R.warnings.push(`${at}.assets should be a list`);
      prevEnd = b.end;
    });
    if (prevEnd !== null && num(c.duration_s) && !near(prevEnd, c.duration_s, 0.03)) R.errors.push(`the last beat ends at ${prevEnd} but duration_s is ${c.duration_s}`);
  }
  const p = c.plate;
  if (!isObj(p)) R.errors.push("plate is required");
  else {
    if (!str(p.device)) R.errors.push("plate.device is required");
    if (!str(p.setting)) R.errors.push("plate.setting is required");
    if (!/^\d+(\.\d+)?:\d+(\.\d+)?$/.test(String(p.screen_aspect || ""))) R.errors.push('plate.screen_aspect must look like "16:10"');
    if (!PLATE_SOURCES.includes(p.source)) R.errors.push(`plate.source must be one of ${PLATE_SOURCES.join(", ")}`);
  }
  const a = c.audio;
  if (!isObj(a)) R.errors.push("audio is required");
  else {
    if (!AUDIO_KINDS.includes(a.kind)) R.errors.push(`audio.kind must be one of ${AUDIO_KINDS.join(", ")}`);
    if (a.kind !== "none") {
      for (const k of ["title", "source", "licence"]) if (!str(a[k])) R.errors.push(`audio.${k} is required when audio.kind is ${a.kind}`);
    }
    if (a.cost_usd !== undefined && !(num(a.cost_usd) && a.cost_usd >= 0)) R.errors.push("audio.cost_usd must be a number >= 0");
  }
  const e = c.end_card;
  if (!isObj(e)) R.errors.push("end_card is required");
  else for (const k of ["line", "cta", "url"]) if (!str(e[k])) R.errors.push(`end_card.${k} is required`);
  if (!(num(c.paid_calls_estimate_usd) && c.paid_calls_estimate_usd >= 0)) R.errors.push("paid_calls_estimate_usd must be a number >= 0");
  return finish(R);
}

// ---------------------------------------------------------------- 02 scene
function checkScene(outDir, concept) {
  const R = { check: "scene", ok: false, errors: [], warnings: [] };
  const s = readJson(path.join(outDir, "scene.json"), R);
  if (!s || R.errors.length) return finish(R);
  if (/TODO/.test(JSON.stringify(s))) R.errors.push("placeholder text left in scene.json (TODO)");
  const f = formatOf(concept);
  if (!f) R.errors.push("concept format missing");
  const plateFile = str(s.plate) ? path.resolve(outDir, s.plate) : null;
  if (!plateFile || !fs.existsSync(plateFile)) R.errors.push(`plate file not found: ${s.plate}`);
  else {
    const sz = imageSize(plateFile);
    if (sz) {
      if (s.width !== sz.width || s.height !== sz.height) R.errors.push(`scene.json says ${s.width}x${s.height} but ${s.plate} is ${sz.width}x${sz.height}`);
    }
    if (f && (s.width !== f.width || s.height !== f.height)) R.errors.push(`plate ${s.width}x${s.height} must match the concept format ${f.width}x${f.height}`);
  }
  const src = s.source;
  if (!isObj(src)) R.errors.push("source is required");
  else {
    if (!PLATE_SOURCES.includes(src.kind)) R.errors.push(`source.kind must be one of ${PLATE_SOURCES.join(", ")}`);
    if (src.kind === "generated") {
      if (!str(src.prompt) || src.prompt.length < 20) R.errors.push("source.prompt (the prompt actually sent) is required for a generated plate");
      else {
        if (/#[0-9a-fA-F]{3,8}\b/.test(src.prompt)) R.errors.push("source.prompt contains a raw #hex colour; use colour words");
        if (/\b(logo|wordmark|logotype)\b/i.test(src.prompt)) R.errors.push("source.prompt mentions a logo; logos never go to a generator");
        if (src.prompt.includes("TODO")) R.errors.push("source.prompt still has TODO");
      }
      if (!str(src.model)) R.errors.push("source.model is required for a generated plate");
      if (!(num(src.cost_usd) && src.cost_usd >= 0)) R.errors.push("source.cost_usd is required for a generated plate");
    }
  }
  const q = s.screen_quad;
  if (!Array.isArray(q) || q.length !== 4 || q.some((p) => !Array.isArray(p) || p.length !== 2 || !num(p[0]) || !num(p[1]))) {
    R.errors.push("screen_quad must be 4 points [[x,y],[x,y],[x,y],[x,y]] (TL, TR, BR, BL)");
  } else {
    const [tl, tr, br, bl] = q;
    const W = s.width, H = s.height;
    if (q.some(([x, y]) => x < 0 || y < 0 || x > W || y > H)) R.errors.push("screen_quad has a corner outside the plate");
    if (!(tl[0] < tr[0] && bl[0] < br[0] && tl[1] < bl[1] && tr[1] < br[1])) R.errors.push("screen_quad corners must be TL, TR, BR, BL (TL.x<TR.x, BL.x<BR.x, TL.y<BL.y, TR.y<BR.y)");
    let area = 0;
    for (let i = 0; i < 4; i++) { const [x1, y1] = q[i], [x2, y2] = q[(i + 1) % 4]; area += x1 * y2 - x2 * y1; }
    area = Math.abs(area) / 2;
    const pct = area / (W * H) * 100;
    R.info = { quad_area_pct: round(pct, 1) };
    if (pct < 4) R.errors.push(`screen_quad covers ${round(pct, 1)}% of the plate; at least 4% is required`);
    const signs = [];
    for (let i = 0; i < 4; i++) {
      const [x1, y1] = q[i], [x2, y2] = q[(i + 1) % 4], [x3, y3] = q[(i + 2) % 4];
      signs.push((x2 - x1) * (y3 - y2) - (y2 - y1) * (x3 - x2));
    }
    if (signs.some((v) => v > 0) && signs.some((v) => v < 0)) R.errors.push("screen_quad is not convex (corners out of order or crossed)");
    const qw = ((tr[0] - tl[0]) + (br[0] - bl[0])) / 2, qh = ((bl[1] - tl[1]) + (br[1] - tr[1])) / 2;
    if (qw > 0 && qh > 0) {
      const ratio = qw / qh;
      R.info.screen_aspect = round(ratio, 2);
      if (ratio < 1.1 || ratio > 2.6) R.errors.push(`screen_quad aspect ${round(ratio)} is not a landscape screen (1.1-2.6)`);
    }
  }
  const cam = s.camera;
  if (!isObj(cam)) R.errors.push("camera is required");
  else {
    if (!["none", "push", "pan"].includes(cam.move)) R.errors.push("camera.move must be none, push or pan");
    for (const k of ["start_scale", "end_scale"]) if (!num(cam[k])) R.errors.push(`camera.${k} must be a number`);
    if (num(cam.start_scale) && num(cam.end_scale)) {
      if (!(cam.start_scale > 0.9 && cam.start_scale <= 1.01)) R.errors.push("camera.start_scale must be in 0.9-1.01");
      if (cam.end_scale > 1.0301) R.errors.push(`camera.end_scale ${cam.end_scale} exceeds 1.03 (3% drift at most)`);
      if (cam.end_scale < cam.start_scale) R.errors.push("camera.end_scale must be >= start_scale (drift never reverses)");
      R.info = { ...(R.info || {}), drift_pct: round((cam.end_scale / cam.start_scale - 1) * 100, 2) };
    }
    for (const k of ["start_offset", "end_offset"]) if (cam[k] !== undefined && (!Array.isArray(cam[k]) || cam[k].length !== 2 || cam[k].some((v) => !num(v)))) R.errors.push(`camera.${k} must be [x,y]`);
    if (cam.move === "none" && (cam.end_scale !== cam.start_scale || (cam.end_offset || [0, 0]).some((v, i) => v !== (cam.start_offset || [0, 0])[i]))) R.warnings.push("camera.move is none but scales/offsets change");
  }
  const seg = s.screen_segment;
  if (!isObj(seg)) R.errors.push("screen_segment is required");
  else if (concept && isObj(concept.hook) && num(concept.hook.end) && num(concept.duration_s)) {
    if (!num(seg.start) || !near(seg.start, concept.hook.end, 0.02)) R.errors.push(`screen_segment.start must equal concept.hook.end (${concept.hook.end})`);
    if (!num(seg.end) || !near(seg.end, concept.duration_s, 0.02)) R.errors.push(`screen_segment.end must equal concept.duration_s (${concept.duration_s})`);
  }
  if (!fs.existsSync(path.join(outDir, "quad-overlay.png"))) R.errors.push("quad-overlay.png missing: capture quad-overlay.html with _tools/frames.mjs");
  return finish(R);
}

// ---------------------------------------------------------------- 03 film
function checkFilm(outDir, concept) {
  const R = { check: "film", ok: false, errors: [], warnings: [] };
  const fn = readJson(path.join(outDir, "film.json"), R);
  if (!fn || R.errors.length) return finish(R);
  if (/TODO/.test(JSON.stringify(fn))) R.errors.push("placeholder text left in film.json (TODO)");
  for (const k of ["html", "video"]) if (!str(fn[k])) R.errors.push(`film.json ${k} is required`);
  for (const k of ["width", "height", "fps", "duration_s", "offset_s"]) if (!num(fn[k])) R.errors.push(`film.json ${k} must be a number`);
  const htmlFile = str(fn.html) ? path.resolve(outDir, fn.html) : null;
  if (htmlFile && !fs.existsSync(htmlFile)) R.errors.push(`film html not found: ${fn.html}`);
  else if (htmlFile) {
    const txt = fs.readFileSync(htmlFile, "utf8");
    if (!/renderAt/.test(txt)) R.errors.push("screen-film.html must expose window.renderAt(t)");
    if (!/__ready/.test(txt)) R.errors.push("screen-film.html must expose window.__ready");
    if (/https?:\/\//i.test(txt) && /<(script|link|img)[^>]+(src|href)=["']https?:/i.test(txt)) R.warnings.push("screen-film.html loads a remote script/style/image; use local files only");
  }
  const vid = str(fn.video) ? path.resolve(outDir, fn.video) : null;
  if (vid && !fs.existsSync(vid)) R.errors.push(`film video not found: ${fn.video}`);
  else if (vid && num(fn.width)) {
    const pr = ffprobe(vid);
    if (!pr.ok) R.errors.push(`ffprobe: ${pr.error}`);
    else {
      R.info = { width: pr.width, height: pr.height, fps: round(pr.fps || 0, 3), duration_s: round(pr.duration, 2), codec: pr.codec, pix_fmt: pr.pix_fmt };
      if (pr.width !== fn.width || pr.height !== fn.height) R.errors.push(`screen-film.mp4 is ${pr.width}x${pr.height} but film.json says ${fn.width}x${fn.height}`);
      if (pr.fps && !near(pr.fps, fn.fps, 0.2)) R.errors.push(`screen-film.mp4 runs at ${round(pr.fps, 2)} fps but film.json says ${fn.fps}`);
      if (!near(pr.duration, fn.duration_s, 0.2)) R.errors.push(`screen-film.mp4 is ${round(pr.duration, 2)} s but film.json says ${fn.duration_s}`);
      if (pr.codec !== "h264") R.warnings.push(`screen-film.mp4 codec is ${pr.codec}; h264 is the default`);
      if (pr.pix_fmt !== "yuv420p") R.warnings.push(`screen-film.mp4 pix_fmt is ${pr.pix_fmt}; yuv420p is the default`);
    }
  }
  if (concept) {
    const h = concept.hook;
    if (num(fn.offset_s) && isObj(h) && num(h.end) && !near(fn.offset_s, h.end, 0.02)) R.errors.push(`film.json offset_s ${fn.offset_s} must equal concept.hook.end ${h.end}`);
    if (num(fn.duration_s) && num(fn.offset_s) && num(concept.duration_s) && !near(fn.duration_s + fn.offset_s, concept.duration_s, 0.05)) R.errors.push(`offset_s + duration_s = ${round(fn.duration_s + fn.offset_s)} but concept.duration_s is ${concept.duration_s}`);
    const cb = Array.isArray(concept.screen_beats) ? concept.screen_beats : [];
    const fb = Array.isArray(fn.beats) ? fn.beats : [];
    if (fb.length !== cb.length) R.errors.push(`film.json lists ${fb.length} beats but concept has ${cb.length}`);
    else cb.forEach((b, i) => {
      const x = fb[i] || {};
      if (x.id !== b.id) R.errors.push(`beat ${i}: film.json id "${x.id}" != concept id "${b.id}"`);
      if (!num(x.start) || !num(x.end) || !near(x.start, b.start, 0.02) || !near(x.end, b.end, 0.02)) R.errors.push(`beat ${b.id}: film.json times ${x.start}-${x.end} != concept ${b.start}-${b.end}`);
    });
    const stillsDir = path.join(outDir, "stills");
    const stills = fs.existsSync(stillsDir) ? fs.readdirSync(stillsDir).filter((f) => /\.(jpe?g|png|webp)$/i.test(f)) : [];
    R.info = { ...(R.info || {}), stills: stills.length, beats: cb.length };
    if (!stills.length) R.errors.push("stills/ has no proof stills: render one per beat");
    else if (stills.length < cb.length) R.warnings.push(`stills/ has ${stills.length} stills for ${cb.length} beats`);
  }
  return finish(R);
}

// ---------------------------------------------------------------- 04 hook
function checkHook(outDir, concept) {
  const R = { check: "hook", ok: false, errors: [], warnings: [] };
  const hj = readJson(path.join(outDir, "hook.json"), R);
  if (!hj || R.errors.length) return finish(R);
  if (/TODO/.test(JSON.stringify(hj))) R.errors.push("placeholder text left in hook.json (TODO)");
  const h = concept && isObj(concept.hook) ? concept.hook : null;
  const f = formatOf(concept);
  if (h) {
    if (hj.kind !== h.type) R.errors.push(`hook.json kind "${hj.kind}" != concept.hook.type "${h.type}"`);
    if (!str(hj.line) || hj.line.trim() !== String(h.line || "").trim()) R.errors.push("hook.json line must be exactly concept.hook.line");
    if (num(hj.duration_s) && num(h.end) && h.end > 0 && !near(hj.duration_s, h.end, 0.35)) R.errors.push(`hook duration ${hj.duration_s} s is not within 0.35 s of the concept hook window (${h.end} s)`);
  }
  if (!(num(hj.duration_s) && hj.duration_s >= 2 && hj.duration_s <= 4.5)) R.errors.push("hook.json duration_s must be 2-4.5 s");
  const lc = hj.likeness_consent;
  if (![true, false, "not-applicable", "generated-cast"].includes(lc)) R.errors.push('hook.json likeness_consent must be true, false, "not-applicable" or "generated-cast"');
  if (hj.kind === "talking-head" && !(lc === true || lc === "generated-cast")) R.errors.push('a talking-head hook needs likeness_consent true (with the consent record) or "generated-cast"');
  if (lc === true && !(isObj(hj.source) && str(hj.source.consent))) R.errors.push("likeness_consent true needs source.consent naming where the consent record is kept");
  if (lc === "generated-cast" && !(isObj(hj.source) && str(hj.source.who))) R.errors.push('likeness_consent "generated-cast" needs source.who = the locked cast character slug');
  const vid = path.resolve(outDir, "hook.mp4");
  if (!fs.existsSync(vid)) R.errors.push("hook.mp4 not found");
  else {
    const pr = ffprobe(vid);
    if (!pr.ok) R.errors.push(`ffprobe: ${pr.error}`);
    else {
      R.info = { width: pr.width, height: pr.height, fps: round(pr.fps || 0, 3), duration_s: round(pr.duration, 2), codec: pr.codec, has_audio: pr.has_audio };
      if (f && (pr.width !== f.width || pr.height !== f.height)) R.errors.push(`hook.mp4 is ${pr.width}x${pr.height} but the concept format is ${f.width}x${f.height}`);
      if (f && pr.fps && !near(pr.fps, f.fps, 0.2)) R.errors.push(`hook.mp4 runs at ${round(pr.fps, 2)} fps but the concept format is ${f.fps}`);
      if (num(hj.duration_s) && !near(pr.duration, hj.duration_s, 0.25)) R.errors.push(`hook.mp4 is ${round(pr.duration, 2)} s but hook.json says ${hj.duration_s}`);
      const dlg = isObj(hj.audio) && hj.audio.dialogue === true;
      if (dlg && !pr.has_audio) R.errors.push("hook.json says dialogue true but hook.mp4 has no audio stream");
      if (!dlg && pr.has_audio) R.warnings.push("hook.mp4 has an audio stream but dialogue is not true; check it is meant to be kept/mixed");
    }
  }
  return finish(R);
}

// ---------------------------------------------------------------- 05 master
function checkMaster(outDir, concept) {
  const R = { check: "master", ok: false, errors: [], warnings: [] };
  const m = readJson(path.join(outDir, "master.json"), R);
  if (!m || R.errors.length) return finish(R);
  if (/TODO/.test(JSON.stringify(m))) R.errors.push("placeholder text left in master.json (TODO)");
  const f = formatOf(concept);
  const vid = path.resolve(outDir, str(m.master) ? m.master : "master.mp4");
  if (!fs.existsSync(vid)) R.errors.push(`master not found: ${m.master || "master.mp4"}`);
  else {
    const pr = ffprobe(vid);
    if (!pr.ok) R.errors.push(`ffprobe: ${pr.error}`);
    else {
      R.info = { width: pr.width, height: pr.height, fps: round(pr.fps || 0, 3), duration_s: round(pr.duration, 2), codec: pr.codec, pix_fmt: pr.pix_fmt, has_audio: pr.has_audio, audio_codec: pr.audio_codec };
      if (f && (pr.width !== f.width || pr.height !== f.height)) R.errors.push(`master is ${pr.width}x${pr.height} but the concept format is ${f.width}x${f.height}`);
      if (f && pr.fps && !near(pr.fps, f.fps, 0.2)) R.errors.push(`master runs at ${round(pr.fps, 2)} fps but the concept format is ${f.fps}`);
      if (concept && num(concept.duration_s) && !near(pr.duration, concept.duration_s, 0.4)) R.errors.push(`master is ${round(pr.duration, 2)} s but concept.duration_s is ${concept.duration_s}`);
      if (pr.codec !== "h264") R.errors.push(`master codec is ${pr.codec}; h264 required`);
      if (pr.pix_fmt !== "yuv420p") R.warnings.push(`master pix_fmt is ${pr.pix_fmt}; yuv420p is the default`);
      const kind = concept && isObj(concept.audio) ? concept.audio.kind : null;
      if (kind && kind !== "none" && !pr.has_audio) R.errors.push(`concept audio.kind is ${kind} but master has no audio stream`);
      if (kind === "none" && pr.has_audio) R.warnings.push("concept audio.kind is none but master has an audio stream");
      // faststart: the moov atom should come before mdat in the first bytes of the file
      try {
        const fd = fs.openSync(vid, "r"), buf = Buffer.alloc(Math.min(fs.statSync(vid).size, 2 * 1024 * 1024));
        fs.readSync(fd, buf, 0, buf.length, 0); fs.closeSync(fd);
        const mo = buf.indexOf("moov"), md = buf.indexOf("mdat");
        if (mo < 0 || (md >= 0 && mo > md)) R.warnings.push("master moov atom is not before mdat: add -movflags +faststart");
      } catch {}
    }
  }
  if (m.duration_s !== undefined && concept && num(concept.duration_s) && !(num(m.duration_s) && near(m.duration_s, concept.duration_s, 0.4))) R.errors.push(`master.json duration_s ${m.duration_s} is not within 0.4 s of concept.duration_s ${concept.duration_s}`);
  const poster = path.resolve(outDir, str(m.poster) ? m.poster : "poster.jpg");
  if (!fs.existsSync(poster)) R.errors.push(`poster not found: ${m.poster || "poster.jpg"}`);
  else {
    const sz = imageSize(poster);
    if (sz && f && (sz.width !== f.width || sz.height !== f.height)) R.errors.push(`poster is ${sz.width}x${sz.height} but the concept format is ${f.width}x${f.height}`);
  }
  const copy = path.resolve(outDir, str(m.share_copy) ? m.share_copy : "share-copy.txt");
  if (!fs.existsSync(copy)) R.errors.push(`share copy not found: ${m.share_copy || "share-copy.txt"}`);
  else {
    const txt = fs.readFileSync(copy, "utf8").trim();
    if (!txt) R.errors.push("share-copy.txt is empty");
    else if (txt.length > 600) R.warnings.push(`share-copy.txt is ${txt.length} characters; keep it to 1-3 short sentences`);
  }
  if (!Array.isArray(m.spend)) R.errors.push("master.json spend must be a list (it can be empty)");
  else {
    const total = m.spend.reduce((s, x) => s + (x && num(x.usd) ? x.usd : 0), 0);
    R.info = { ...(R.info || {}), spend_usd: round(total, 2) };
    if (concept && num(concept.paid_calls_estimate_usd) && total > concept.paid_calls_estimate_usd + 0.05) R.errors.push(`spend $${round(total, 2)} exceeds the approved estimate $${concept.paid_calls_estimate_usd}`);
  }
  return finish(R);
}

// ---------------------------------------------------------------- run (final gate)
function checkRun(runDir, conceptArg) {
  const R = { check: "run", ok: false, errors: [], warnings: [], stages: {}, gates: {} };
  const conceptPath = conceptArg ? path.resolve(conceptArg) : path.join(runDir, "01_concept", "output", "concept.json");
  const CR = { errors: [], warnings: [] };
  const concept = fs.existsSync(conceptPath) ? loadConcept(conceptPath, CR) : (CR.errors.push(`concept.json not found: ${conceptPath}`), null);
  if (CR.errors.length) R.errors.push(...CR.errors);
  for (const [stage, kind] of STAGES) {
    const outDir = path.join(runDir, stage, "output");
    if (!fs.existsSync(outDir)) { R.errors.push(`stage output missing: ${stage}/output`); R.stages[stage] = { ok: false }; continue; }
    let r;
    if (kind === "concept") r = checkConcept(outDir);
    else if (kind === "scene") r = checkScene(outDir, concept);
    else if (kind === "film") r = checkFilm(outDir, concept);
    else if (kind === "hook") r = checkHook(outDir, concept);
    else r = checkMaster(outDir, concept);
    R.stages[stage] = { ok: r.ok, errors: r.errors, warnings: r.warnings, ...(r.info ? { info: r.info } : {}) };
    if (!r.ok) R.errors.push(...r.errors.map((e) => `${stage}: ${e}`));
  }
  for (const [stage] of STAGES.concat([["06_review"] ])) {
    const md = path.join(runDir, stage, "check.md");
    if (!fs.existsSync(md)) { R.gates[stage] = "missing"; R.errors.push(`check.md gate missing: ${stage}/check.md`); continue; }
    const first = (fs.readFileSync(md, "utf8").split(/\r?\n/).find((l) => l.trim().length) || "").trim();
    if (/^pass\b/i.test(first)) R.gates[stage] = "pass";
    else { R.gates[stage] = first.slice(0, 120) || "fail: empty"; R.errors.push(`check.md gate not pass: ${stage}/check.md (${R.gates[stage]})`); }
  }
  return finish(R);
}

function finish(R) {
  R.ok = R.errors.length === 0;
  return R;
}

function main() {
  const { pos, flags } = parseArgs(process.argv.slice(2));
  if (flags.help || pos.length === 0) { console.log(HELP); process.exit(flags.help ? 0 : 1); }
  const cmd = pos[0], target = pos[1];
  if (!target) { console.error("check.mjs: a target path is required (see --help)"); process.exit(1); }
  const abs = path.resolve(target);
  const conceptPath = flags.concept ? path.resolve(flags.concept) : null;
  let R;
  try {
    if (cmd === "concept") R = checkConcept(abs);
    else if (cmd === "run") R = checkRun(abs, conceptPath);
    else if (!["scene", "film", "hook", "master"].includes(cmd)) { console.error(`check.mjs: unknown command "${cmd}" (see --help)`); process.exit(1); }
    else {
      const conceptFile = conceptPath || defaultConcept(abs);
      const CR = { errors: [], warnings: [] };
      if (!fs.existsSync(conceptFile)) CR.errors.push(`concept.json not found: ${conceptFile}`);
      const c = CR.errors.length ? null : loadConcept(conceptFile, CR);
      if (CR.errors.length) R = finish({ check: cmd, ok: false, errors: CR.errors, warnings: CR.warnings });
      else if (cmd === "scene") R = checkScene(abs, c);
      else if (cmd === "film") R = checkFilm(abs, c);
      else if (cmd === "hook") R = checkHook(abs, c);
      else if (cmd === "master") R = checkMaster(abs, c);
    }
  } catch (e) {
    R = { check: cmd, ok: false, errors: [e && e.message ? e.message : String(e)], warnings: [] };
  }
  console.log(JSON.stringify(R, null, 2));
  if (!R.ok) { console.error(`check.mjs ${cmd}: ${R.errors[0]}`); process.exit(1); }
}
main();
