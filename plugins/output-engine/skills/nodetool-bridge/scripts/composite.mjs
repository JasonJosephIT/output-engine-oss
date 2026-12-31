#!/usr/bin/env node
// Composites a rendered product (RGBA frame + its shadow catcher pass) back over a generated scene,
// so the label stays exactly as rendered. --x/--y place the product frame's bottom centre (default:
// centre, 85% down, the floor line). The shadow is multiplied onto the scene at --shadow-opacity,
// then the product goes over it with its alpha. 8-bit sRGB PNG out, with a provenance sidecar.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { main, fail, print, writeSidecar } from '../../../lib/common.mjs';

const USAGE = 'usage: composite.mjs --scene <img> --product <rgba.png> --shadow <shadow.png> '
  + '[--x <px>] [--y <px>] [--scale 1] [--shadow-opacity 0.6] --out <png>';

const num = (name, v, ok) => {
  const n = Number(v);
  if (v === '' || !Number.isFinite(n) || !ok(n)) fail(`--${name} must be a number, got ${v}. ${USAGE}`);
  return n;
};

main(async () => {
  let a;
  try {
    a = parseArgs({ options: {
      scene: { type: 'string' }, product: { type: 'string' }, shadow: { type: 'string' }, out: { type: 'string' },
      x: { type: 'string' }, y: { type: 'string' }, scale: { type: 'string', default: '1' },
      'shadow-opacity': { type: 'string', default: '0.6' },
    } }).values;
  } catch (e) { fail(`${e.message}. ${USAGE}`); }
  for (const k of ['scene', 'product', 'shadow', 'out']) if (!a[k]) fail(`--${k} is required. ${USAGE}`);
  for (const k of ['scene', 'product', 'shadow']) if (!fs.existsSync(a[k])) fail(`${k} not found: ${a[k]}`);
  if (!/\.png$/i.test(a.out)) fail(`--out must be a .png file, got ${a.out}`);
  const s = num('scale', a.scale, (n) => n > 0);
  const op = num('shadow-opacity', a['shadow-opacity'], (n) => n >= 0 && n <= 1);
  const x = a.x === undefined ? 'main_w/2' : num('x', a.x, () => true);
  const y = a.y === undefined ? 'main_h*0.85' : num('y', a.y, () => true);
  const at = `x=${x}-overlay_w/2:y=${y}-overlay_h`;
  const graph = [
    `[0:v]format=rgb24,split[scene][bg]`,
    `[bg]drawbox=c=white:t=fill[white]`,
    // premultiplied while scaling, so transparent pixels' colour cannot fringe the edges
    `[1:v]format=rgba64le,premultiply=inplace=1,scale=iw*${s}:ih*${s},unpremultiply=inplace=1,format=rgba[prod]`,
    `[2:v]scale=iw*${s}:ih*${s},format=rgb24[sh]`,
    `[white][sh]overlay=${at}:format=rgb[shadow]`,
    `[scene][shadow]blend=all_mode=multiply:all_opacity=${op}[lit]`,
    `[lit][prod]overlay=${at}:format=rgb,format=rgb24`,
  ].join(';');
  fs.mkdirSync(path.dirname(path.resolve(a.out)), { recursive: true });
  // absolute paths never start with -; image2 with no pattern and -update 1 read and write names
  // literally (a % in them is not a frame-number pattern)
  const input = (f) => ['-f', 'image2', '-pattern_type', 'none', '-i', path.resolve(f)];
  const r = spawnSync('ffmpeg', ['-nostdin', '-y', ...input(a.scene), ...input(a.product), ...input(a.shadow),
    '-filter_complex', graph, '-frames:v', '1', '-update', '1', path.resolve(a.out)],
  { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.error?.code === 'ENOENT') fail('ffmpeg not found; install it (brew install ffmpeg)');
  if (r.status !== 0) fail(`ffmpeg failed: ${String(r.stderr).trim().split(/\r?\n|\r/).pop()}`);
  const sidecar = writeSidecar(a.out, { tool: 'composite', inputs: [a.scene, a.product, a.shadow],
    prompt: `x=${a.x ?? 'centre'} y=${a.y ?? '85%'} scale=${s} shadow-opacity=${op}` });
  print({ out: a.out, sidecar });
}, 'ffmpeg');
