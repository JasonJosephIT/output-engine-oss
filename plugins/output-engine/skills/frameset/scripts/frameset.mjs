#!/usr/bin/env node
// One frameset per shot: a real reference frame → its structure (depth map or line-art) → a look frame from a
// cinematic model → the final edit with the campaign's locked refs. This script keeps the folder and the record
// (frameset.json); generation goes through quick-generate (spend gate, sidecars). No network.
//   frameset.mjs init --shot <id> --ref <image> [--source <text>] [--url <link>] [--tags <json>] [--slug <name>] [--out <dir>]
//   frameset.mjs depth <dir> [--model small|large|<path.onnx>] [--short 518]   our depth map (Depth Anything V2)
//   frameset.mjs lineart <dir>                                                  ffmpeg edge pass, the fallback
//   frameset.mjs add <dir> --step look|final --file <generated image> [--variant <name>] [--inputs <a,b>]
//   frameset.mjs status <dir>
//   frameset.mjs depth-setup [--large]      prints the one-time setup of ~/.output-engine/depth (venv + model)
// Prints JSON.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { findEngine, main, print, slugify, stamp, writeJson } from '../../../lib/common.mjs';

const root = findEngine().root;
const HERE = import.meta.dirname;
const DEPTH_HOME = process.env.OE_DEPTH_HOME || path.join(os.homedir(), '.output-engine', 'depth');
const PY = process.env.OE_DEPTH_PYTHON || path.join(DEPTH_HOME, 'venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
const MODELS = {
  small: { file: 'da2-small.onnx', url: 'https://huggingface.co/onnx-community/depth-anything-v2-small/resolve/main/onnx/model.onnx', license: 'Apache-2.0' },
  large: { file: 'da2-large-fp16.onnx', url: 'https://huggingface.co/onnx-community/depth-anything-v2-large/resolve/main/onnx/model_fp16.onnx', license: 'CC-BY-NC-4.0 (non-commercial: comparison only)' },
};
const IMAGE = /\.(png|jpe?g|webp)$/i;
const sha256 = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const rel = (p) => path.relative(root, path.resolve(p)).split(path.sep).join('/');

function load(dir) {
  const file = path.join(dir ?? '', 'frameset.json');
  if (!dir || !fs.existsSync(file)) throw new Error(`no frameset.json in ${dir ?? '(no folder given)'}: run frameset.mjs init first`);
  return { file, rec: JSON.parse(fs.readFileSync(file, 'utf8')) };
}
const save = (file, rec) => { rec.updated = new Date().toISOString(); writeJson(file, rec); return rec; };

function init(o) {
  if (!o.shot) throw new Error('init needs --shot <id>');
  if (!o.ref || !fs.existsSync(o.ref) || !IMAGE.test(o.ref)) throw new Error(`init needs --ref <png|jpg|webp> that exists: ${o.ref ?? ''}`);
  let tags = null;
  if (o.tags) { try { tags = JSON.parse(o.tags); } catch { throw new Error('--tags is not valid JSON'); } }
  const dir = path.resolve(root, o.out ?? path.join('generated', 'frameset'), `${slugify(o.shot)}-${slugify(o.slug ?? path.parse(o.ref).name)}-${stamp()}`);
  fs.mkdirSync(dir, { recursive: true });
  const name = `1-ref${path.extname(o.ref).toLowerCase()}`;
  fs.copyFileSync(o.ref, path.join(dir, name));
  const rec = { shot: o.shot, created: new Date().toISOString(),
    ref: { file: name, sha256: sha256(path.join(dir, name)), source: o.source ?? null, url: o.url ?? null, tags,
      rights: 'Third-party frame: composition reference only. Never send this file to a generation model; send its structure.' },
    structure: null, looks: [], finals: [] };
  save(path.join(dir, 'frameset.json'), rec);
  return { dir: rel(dir), ...rec };
}

function depth(dir, o) {
  const { file, rec } = load(dir);
  const m = MODELS[o.model ?? 'small'];
  const model = m ? path.join(DEPTH_HOME, 'models', m.file) : path.resolve(o.model);
  if (!fs.existsSync(PY)) throw new Error(`depth is not set up (${PY} missing): run frameset.mjs depth-setup and follow it`);
  if (!fs.existsSync(model)) throw new Error(`depth model missing: ${model} (frameset.mjs depth-setup${o.model === 'large' ? ' --large' : ''})`);
  const out = path.join(dir, '2-depth16.png'), preview = path.join(dir, '2-depth.png');
  const r = spawnSync(PY, [path.join(HERE, 'depth.py'), path.join(dir, rec.ref.file), out, '--model', model,
    '--short', String(o.short ?? 518), '--preview', preview], { encoding: 'utf8' });
  if (r.error || r.status !== 0) throw new Error(`depth.py failed: ${(r.stderr || r.error?.message || '').trim().split('\n').pop()}`);
  rec.structure = { kind: 'depth', file: '2-depth.png', file16: '2-depth16.png', sha256: sha256(preview),
    model: m ? `Depth Anything V2 ${(o.model ?? 'small').replace(/^./, (c) => c.toUpperCase())} (${m.license})` : path.basename(model),
    method: `short side ${o.short ?? 518}, guided filter on the photo, near = bright`, log: r.stdout.trim() };
  save(file, rec);
  return { dir: rel(dir), structure: rec.structure };
}

function lineart(dir) {
  const { file, rec } = load(dir);
  const out = path.join(dir, '2-lineart.png');
  const r = spawnSync('ffmpeg', ['-nostdin', '-v', 'error', '-y', '-i', path.join(dir, rec.ref.file), '-vf',
    'format=gray,gblur=sigma=1.2,edgedetect=low=0.06:high=0.2:mode=wires,negate', out], { encoding: 'utf8' });
  if (r.error?.code === 'ENOENT') throw new Error('ffmpeg not found; install it');
  if (r.status !== 0) throw new Error(`ffmpeg failed: ${r.stderr.trim().split('\n').pop()}`);
  rec.structure = { kind: 'lineart', file: '2-lineart.png', sha256: sha256(out), method: 'ffmpeg gray > gblur 1.2 > edgedetect wires 0.06/0.2 > negate' };
  save(file, rec);
  return { dir: rel(dir), structure: rec.structure };
}

// Files a generated image into the frameset as a look or a final, with its sidecar's model, prompt and cost.
function add(dir, o) {
  const { file, rec } = load(dir);
  if (!['look', 'final'].includes(o.step)) throw new Error('add needs --step look|final');
  if (!o.file || !fs.existsSync(o.file)) throw new Error(`add needs --file <generated image> that exists: ${o.file ?? ''}`);
  const sidecarFile = o.file + '.json';
  const side = fs.existsSync(sidecarFile) ? JSON.parse(fs.readFileSync(sidecarFile, 'utf8')) : {};
  const list = o.step === 'look' ? rec.looks : rec.finals;
  const n = list.length + 1, variant = slugify(o.variant ?? side.model ?? 'v');
  const name = `${o.step === 'look' ? 3 : 4}-${o.step}-${n}-${variant}${path.extname(o.file).toLowerCase()}`;
  fs.copyFileSync(o.file, path.join(dir, name));
  const entry = { n, file: name, sha256: sha256(path.join(dir, name)), variant: o.variant ?? null, model: side.model ?? null,
    tool: side.tool ?? null, prompt: side.prompt ?? null, cost_if_known: side.cost_if_known ?? null,
    inputs: o.inputs ? o.inputs.split(',').map((s) => s.trim()) : (side.inputs ?? []).map((i) => i.path ?? i),
    source: rel(o.file), source_ids: side.source_ids ?? {} };
  if (entry.inputs.some((i) => path.basename(String(i)) === rec.ref.file))
    throw new Error('this image was made from the reference frame itself; frameset only files images made from its structure');
  list.push(entry);
  save(file, rec);
  return { dir: rel(dir), step: o.step, ...entry };
}

function status(dir) {
  const { rec } = load(dir);
  const cost = [...rec.looks, ...rec.finals].reduce((s, e) => s + (Number(e.cost_if_known) || 0), 0);
  return { dir: rel(dir), shot: rec.shot, ref: rec.ref.source, structure: rec.structure?.kind ?? null,
    looks: rec.looks.map((e) => `${e.file} (${e.model ?? '?'})`), finals: rec.finals.map((e) => `${e.file} (${e.model ?? '?'})`),
    cost_usd: Math.round(cost * 1e4) / 1e4,
    next: !rec.looks.length ? (rec.structure ? 'look' : 'depth') : !rec.finals.length ? 'final' : 'review' };
}

function depthSetup(o) {
  const want = o.large ? ['small', 'large'] : ['small'];
  const venv = path.join(DEPTH_HOME, 'venv');
  return { home: DEPTH_HOME, ready: fs.existsSync(PY) && want.every((k) => fs.existsSync(path.join(DEPTH_HOME, 'models', MODELS[k].file))),
    steps: [
      `python -m venv "${venv}"`,
      `"${PY}" -m pip install onnxruntime-directml numpy pillow   (Windows GPU; elsewhere: onnxruntime numpy pillow)`,
      ...want.map((k) => `curl -L -o "${path.join(DEPTH_HOME, 'models', MODELS[k].file)}" ${MODELS[k].url}   (${MODELS[k].license})`),
    ] };
}

main(async () => {
  const [cmd, ...rest] = process.argv.slice(2);
  const { values: o, positionals } = parseArgs({ args: rest, allowPositionals: true, options: {
    shot: { type: 'string' }, ref: { type: 'string' }, source: { type: 'string' }, url: { type: 'string' }, tags: { type: 'string' },
    slug: { type: 'string' }, out: { type: 'string' }, model: { type: 'string' }, short: { type: 'string' },
    step: { type: 'string' }, file: { type: 'string' }, variant: { type: 'string' }, inputs: { type: 'string' }, large: { type: 'boolean' } } });
  const dir = positionals[0] && path.resolve(positionals[0]);
  if (cmd === 'init') return print(init(o));
  if (cmd === 'depth') return print(depth(dir, o));
  if (cmd === 'lineart') return print(lineart(dir));
  if (cmd === 'add') return print(add(dir, o));
  if (cmd === 'status') return print(status(dir));
  if (cmd === 'depth-setup') return print(depthSetup(o));
  throw new Error('usage: frameset.mjs init | depth | lineart | add | status | depth-setup (see the header of frameset.mjs)');
}, 'frameset');
