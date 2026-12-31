import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { run } from './_helpers.mjs';

const SCRIPT = 'nodetool-bridge/scripts/composite.mjs';
const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0;
const SCENE = [51, 102, 204];

// Raw pixels in, PNG out (pix: the PNG's pixel format, rgba64le = 16-bit like a render frame).
function png(file, w, h, inFmt, bytes, pix) {
  const r = spawnSync('ffmpeg', ['-nostdin', '-y', '-f', 'rawvideo', '-pix_fmt', inFmt, '-s', `${w}x${h}`,
    '-i', '-', '-frames:v', '1', '-pix_fmt', pix, file], { input: Buffer.from(bytes) });
  assert.equal(r.status, 0, String(r.stderr));
  return file;
}

function fixtures(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oe-composite-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const scene = png(path.join(dir, 'scene.png'), 200, 100, 'rgb24',
    Array.from({ length: 200 * 100 }, () => SCENE).flat(), 'rgb24');
  // 40x40 product frame: transparent, an opaque red square at 10..30, a 50%-alpha red column at x=30
  const prod = [];
  for (let y = 0; y < 40; y++) for (let x = 0; x < 40; x++) {
    const body = y >= 10 && y < 30;
    prod.push(...(body && x >= 10 && x < 30 ? [255, 0, 0, 255] : body && x === 30 ? [255, 0, 0, 128] : [0, 0, 0, 0]));
  }
  const product = png(path.join(dir, 'product.png'), 40, 40, 'rgba', prod, 'rgba64le');
  // shadow catcher pass: white, black from row 25 down in columns 15..25 (partly under the product)
  const sh = [];
  for (let y = 0; y < 40; y++) for (let x = 0; x < 40; x++) sh.push(...(y >= 25 && x >= 15 && x < 25 ? [0, 0, 0] : [255, 255, 255]));
  const shadow = png(path.join(dir, 'shadow.png'), 40, 40, 'rgb24', sh, 'rgb48le');
  return { dir, scene, product, shadow };
}

function pixels(file) {
  const r = spawnSync('ffmpeg', ['-nostdin', '-i', file, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { maxBuffer: 1 << 24 });
  assert.equal(r.status, 0, String(r.stderr));
  return (x, y) => [...r.stdout.subarray((y * 200 + x) * 3, (y * 200 + x) * 3 + 3)];
}

const near = (got, want, tol = 2) => assert.ok(got.every((v, i) => Math.abs(v - want[i]) <= tol), `${got} vs ${want}`);

test('composite: product exact where opaque, shadow darkens the scene, scene unchanged elsewhere', { skip: !hasFfmpeg }, async (t) => {
  const f = fixtures(t);
  const out = path.join(f.dir, 'out', 'still.png');
  const r = await run(SCRIPT, ['--scene', f.scene, '--product', f.product, '--shadow', f.shadow,
    '--x', '100', '--y', '90', '--scale', '1', '--shadow-opacity', '0.5', '--out', out], { cwd: f.dir });
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.json.out, out);
  const px = pixels(out);
  // the product's bottom centre sits at (100, 90): frame at 80..120 x 50..90
  // the product's bottom centre sits at (100, 90): frame at 80..120 x 50..90, red at 90..110 x 60..80
  for (const [x, y] of [[100, 70], [90, 60], [109, 79], [90, 79], [109, 60]]) assert.deepEqual(px(x, y), [255, 0, 0]);
  for (const [x, y] of [[89, 70], [111, 70], [100, 59], [89, 80]]) assert.deepEqual(px(x, y), SCENE);
  assert.deepEqual(px(100, 77), [255, 0, 0]); // the product covers its own shadow
  near(px(110, 70), [153, 51, 102]); // 50% alpha: half product, half scene
  near(px(100, 80), SCENE.map((v) => v / 2)); // shadow just below the product body
  near(px(100, 85), SCENE.map((v) => v / 2)); // black shadow at half opacity
  near(px(95, 85), SCENE.map((v) => v / 2)); // shadow columns 95..104
  near(px(104, 85), SCENE.map((v) => v / 2));
  for (const [x, y] of [[94, 85], [105, 85], [85, 55], [5, 5], [150, 85]]) assert.deepEqual(px(x, y), SCENE);
  const side = JSON.parse(fs.readFileSync(out + '.json', 'utf8'));
  assert.equal(side.tool, 'composite');
  assert.deepEqual(side.inputs, [f.scene, f.product, f.shadow]);
});

test('composite: without --x/--y the product stands centre-bottom on the floor line (85%)', { skip: !hasFfmpeg }, async (t) => {
  const f = fixtures(t);
  const out = path.join(f.dir, 'still.png');
  const r = await run(SCRIPT, ['--scene', f.scene, '--product', f.product, '--shadow', f.shadow,
    '--scale', '2', '--out', out], { cwd: f.dir });
  assert.equal(r.code, 0, r.stderr);
  const px = pixels(out);
  // 80x80 frame with its bottom centre at (100, 85): red square at 80..120 x 25..65
  assert.deepEqual(px(100, 45), [255, 0, 0]);
  assert.deepEqual(px(100, 2), SCENE);
  assert.ok(px(100, 75).every((v, i) => v < SCENE[i]), 'shadow at default opacity darkens');
});

test('composite: a missing input fails with one line', async () => {
  const r = await run(SCRIPT, ['--scene', '/nope.png', '--product', '/nope.png', '--shadow', '/nope.png', '--out', '/tmp/x.png']);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /not found: \/nope\.png/);
});

test('composite: a scaled semi-transparent edge gets no dark fringe', { skip: !hasFfmpeg }, async (t) => {
  const f = fixtures(t);
  // white product, opaque 8..32 with a 50%-alpha ring around it: it can only brighten the scene
  const prod = [];
  for (let y = 0; y < 40; y++) for (let x = 0; x < 40; x++) {
    const d = Math.max(Math.abs(x - 19.5), Math.abs(y - 19.5));
    prod.push(...(d < 16 ? [255, 255, 255, d < 12 ? 255 : 128] : [0, 0, 0, 0]));
  }
  const white = png(path.join(f.dir, 'white.png'), 40, 40, 'rgba', prod, 'rgba64le');
  const out = path.join(f.dir, 'fringe.png');
  const r = await run(SCRIPT, ['--scene', f.scene, '--product', white, '--shadow', f.shadow,
    '--x', '100', '--y', '60', '--scale', '0.5', '--shadow-opacity', '0', '--out', out], { cwd: f.dir });
  assert.equal(r.code, 0, r.stderr);
  const px = pixels(out);
  for (let y = 35; y < 65; y++) for (let x = 85; x < 115; x++) {
    assert.ok(px(x, y).every((v, i) => v >= SCENE[i] - 1), `dark fringe at ${x},${y}: ${px(x, y)}`);
  }
});

test('composite: file names are taken literally (%, leading -), out must be .png', { skip: !hasFfmpeg }, async (t) => {
  const f = fixtures(t);
  const scene = path.join(f.dir, 'scene%1d.png');
  fs.copyFileSync(f.scene, scene);
  png(path.join(f.dir, 'scene1.png'), 200, 100, 'rgb24', Array(200 * 100 * 3).fill(0), 'rgb24'); // decoy
  const args = ['--scene', scene, '--product', f.product, '--shadow', f.shadow];
  const r = await run(SCRIPT, [...args, '--out=-still%1d.png'], { cwd: f.dir });
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(pixels(path.join(f.dir, '-still%1d.png'))(5, 5), SCENE);
  const bad = await run(SCRIPT, [...args, '--out', path.join(f.dir, 'still.jpg')], { cwd: f.dir });
  assert.equal(bad.code, 1);
  assert.match(bad.stderr, /--out must be a \.png/);
});
