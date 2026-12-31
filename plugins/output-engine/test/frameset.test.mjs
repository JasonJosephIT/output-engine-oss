// frameset.mjs: init copies and hashes the ref, structure passes, add files looks and finals from their
// sidecars and refuses anything made from the ref itself, status sums the spend.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { project, run } from './_helpers.mjs';

const SCRIPT = 'frameset/scripts/frameset.mjs';
const HAS_FFMPEG = !spawnSync('ffmpeg', ['-version']).error;
const DEPTH_HOME = path.join(os.homedir(), '.output-engine', 'depth');
const PY = path.join(DEPTH_HOME, 'venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
const HAS_DEPTH = fs.existsSync(PY) && fs.existsSync(path.join(DEPTH_HOME, 'models', 'da2-small.onnx'));

function withRef() {
  const dir = project();
  const ref = path.join(dir, 'ref.png');
  if (HAS_FFMPEG) spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=320x180', '-frames:v', '1', ref]);
  else fs.writeFileSync(ref, Buffer.from('89504e470d0a1a0a', 'hex'));
  return { dir, ref };
}
async function initIn(dir, extra = []) {
  const r = await run(SCRIPT, ['init', '--shot', 'S03', '--ref', 'ref.png', '--source', 'Example Soda, shot 3', ...extra], { cwd: dir });
  assert.equal(r.code, 0, r.stderr);
  return { r, fs: path.join(dir, r.json.dir) };
}
// a generated file with a quick-generate style sidecar
function generated(dir, name, side) {
  const f = path.join(dir, 'generated', 'quick', name);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, 'img');
  fs.writeFileSync(f + '.json', JSON.stringify(side));
  return path.relative(dir, f);
}

test('init copies the ref into generated/frameset with its hash, source and tags', async () => {
  const { dir } = withRef();
  const { r, fs: d } = await initIn(dir, ['--tags', '{"shot_size":"medium_closeup"}']);
  assert.match(r.json.dir, /^generated\/frameset\/s03-ref-\d{8}-\d{6}$/);
  const rec = JSON.parse(fs.readFileSync(path.join(d, 'frameset.json'), 'utf8'));
  assert.equal(rec.shot, 'S03');
  assert.equal(rec.ref.file, '1-ref.png');
  assert.equal(rec.ref.source, 'Example Soda, shot 3');
  assert.deepEqual(rec.ref.tags, { shot_size: 'medium_closeup' });
  assert.match(rec.ref.sha256, /^[0-9a-f]{64}$/);
  assert.deepEqual(fs.readFileSync(path.join(d, '1-ref.png')), fs.readFileSync(path.join(dir, 'ref.png')));
});

test('init refuses a missing ref and bad tags', async () => {
  const { dir } = withRef();
  const a = await run(SCRIPT, ['init', '--shot', 'S03', '--ref', 'nope.png'], { cwd: dir });
  assert.equal(a.code, 1);
  assert.match(a.stderr, /--ref/);
  const b = await run(SCRIPT, ['init', '--shot', 'S03', '--ref', 'ref.png', '--tags', '{bad'], { cwd: dir });
  assert.equal(b.code, 1);
  assert.match(b.stderr, /--tags is not valid JSON/);
});

test('lineart writes the edge pass and records it', { skip: !HAS_FFMPEG && 'ffmpeg not installed' }, async () => {
  const { dir } = withRef();
  const { fs: d } = await initIn(dir);
  const r = await run(SCRIPT, ['lineart', d], { cwd: dir });
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.json.structure.kind, 'lineart');
  assert.ok(fs.statSync(path.join(d, '2-lineart.png')).size > 0);
});

test('depth without the local setup says how to set it up', async () => {
  const { dir } = withRef();
  const { fs: d } = await initIn(dir);
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'oe-depth-'));
  const r = await run(SCRIPT, ['depth', d], { cwd: dir, env: { OE_DEPTH_HOME: empty, OE_DEPTH_PYTHON: path.join(empty, 'no-python') } });
  assert.equal(r.code, 1);
  assert.match(r.stderr, /depth is not set up .*depth-setup/);
  const s = await run(SCRIPT, ['depth-setup'], { cwd: dir, env: { OE_DEPTH_HOME: empty } });
  assert.equal(s.json.ready, false);
  assert.ok(s.json.steps.some((x) => x.includes('da2-small.onnx') && x.includes('Apache-2.0')));
});

test('depth makes a 16-bit map and an 8-bit preview at the ref size', { skip: (!HAS_DEPTH || !HAS_FFMPEG) && 'local depth not set up' }, async () => {
  const { dir } = withRef();
  const { fs: d } = await initIn(dir);
  const r = await run(SCRIPT, ['depth', d], { cwd: dir });
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.json.structure.kind, 'depth');
  assert.match(r.json.structure.model, /Small \(Apache-2\.0\)/);
  const probe = (f) => spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=width,height,pix_fmt', '-of', 'csv=p=0', path.join(d, f)], { encoding: 'utf8' }).stdout.trim();
  assert.equal(probe('2-depth16.png'), '320,180,gray16be');
  assert.equal(probe('2-depth.png'), '320,180,gray');
});

test('add files a look and a final from their sidecars; status sums the spend and names the next step', async () => {
  const { dir } = withRef();
  const { fs: d } = await initIn(dir);
  const look = generated(dir, 'look.png', { tool: 'openrouter', model: 'openai/gpt-5.4-image-2', prompt: 'look prompt', cost_if_known: 0.15,
    inputs: [{ input: 'image', path: '2-depth.png' }] });
  const a = await run(SCRIPT, ['add', d, '--step', 'look', '--file', look], { cwd: dir });
  assert.equal(a.code, 0, a.stderr);
  assert.equal(a.json.file, '3-look-1-openai-gpt-5-4-image-2.png');
  assert.deepEqual(a.json.inputs, ['2-depth.png']);
  const mid = await run(SCRIPT, ['status', d], { cwd: dir });
  assert.equal(mid.json.next, 'final');
  const fin = generated(dir, 'final.png', { model: 'google/gemini-3-pro-image', prompt: 'final', cost_if_known: 0.14 });
  const b = await run(SCRIPT, ['add', d, '--step', 'final', '--file', fin, '--variant', 'character-only', '--inputs', '3-look-1.png, woman.png'], { cwd: dir });
  assert.equal(b.json.file, '4-final-1-character-only.png');
  assert.deepEqual(b.json.inputs, ['3-look-1.png', 'woman.png']);
  const s = await run(SCRIPT, ['status', d], { cwd: dir });
  assert.equal(s.json.cost_usd, 0.29);
  assert.equal(s.json.next, 'review');
});

test('add refuses an image made from the ref frame itself', async () => {
  const { dir } = withRef();
  const { fs: d } = await initIn(dir);
  const bad = generated(dir, 'bad.png', { model: 'x', inputs: [{ input: 'image', path: path.join(d, '1-ref.png') }] });
  const r = await run(SCRIPT, ['add', d, '--step', 'look', '--file', bad], { cwd: dir });
  assert.equal(r.code, 1);
  assert.match(r.stderr, /made from the reference frame itself/);
  const rec = JSON.parse(fs.readFileSync(path.join(d, 'frameset.json'), 'utf8'));
  assert.equal(rec.looks.length, 0);
});
