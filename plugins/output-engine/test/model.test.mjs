import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import {
  parseDimensions,
  assemblyBbox,
  checkDimensions,
  detectUnit,
  stripBom,
  status,
  build,
  lint,
  findSculta,
} from '../skills/product-model/scripts/model.mjs';

const SCRIPT = path.join(import.meta.dirname, '..', 'skills', 'product-model', 'scripts', 'model.mjs');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'oe-model-'));

// Write a tiny fake sculta JS executable to test CLI orchestration without needing the real binary.
function writeFakeSculta(dir, mode = 'ok') {
  const file = path.join(dir, 'fake-sculta.mjs');
  fs.writeFileSync(file, `
import fs from 'node:fs';
const args = process.argv.slice(2);
const mode = ${JSON.stringify(mode)};
if (args[0] === '--version') { console.log('sculta 0.4.6'); process.exit(0); }
if (args[0] === '--help') { console.log('sculta 0.4.6 (WASM)'); process.exit(0); }
if (args[0] === 'spec') { console.log('Sculta-Pipe spec ' + args.join(' ')); process.exit(0); }
const stdin = fs.readFileSync(0, 'utf8');
if (stdin.startsWith('\\uFEFF')) { console.error('ERR: unexpected BOM'); process.exit(1); }
if (args[0] === 'lint') {
  console.log(JSON.stringify({ clean: true, contacts: [], findings: [], text: 'OK lint: 0 findings' }));
  process.exit(0);
}
if (args[0] === 'eval') {
  const outIdx = args.indexOf('--out');
  const renIdx = args.indexOf('--render');
  if (mode === 'fail-strict') {
    console.error('ERR: non-manifold');
    process.exit(3);
  }
  if (outIdx >= 0) fs.writeFileSync(args[outIdx + 1], 'glTF-fake');
  if (renIdx >= 0) fs.writeFileSync(args[renIdx + 1], 'PNG-fake');
  const bad = mode === 'bad-manifold';
  console.log(JSON.stringify({
    ok: true,
    elapsed_ms: 12.5,
    parts: {
      body: {
        verts: 64, faces: 32, watertight: !bad,
        non_manifold_edges: bad ? 2 : 0, non_manifold_verts: 0, boundary_edges: 0,
        bbox_min: [-33, -33, 0], bbox_max: [33, 33, 122], size: [66, 66, 122],
      },
    },
    warnings: [],
    lint: { clean: true, contacts: [], findings: [] },
  }));
  process.exit(0);
}
process.exit(2);
`);
  return file;
}

test('parseDimensions handles mm, cm, m, in and rejects invalid strings', () => {
  assert.deepEqual(parseDimensions('66x66x210 mm'), [66, 66, 210]);
  assert.deepEqual(parseDimensions('20 x 30 x 7 cm'), [200, 300, 70]);
  assert.deepEqual(parseDimensions('0.066×0.066×0.122 m'), [66, 66, 122]);
  assert.deepEqual(parseDimensions('2x2x4 in'), [50.8, 50.8, 101.6]);
  assert.equal(parseDimensions('tall bottle'), null);
  assert.equal(parseDimensions('0x10x10 mm'), null);
});

test('detectUnit and stripBom extract model unit cleanly', () => {
  assert.equal(stripBom('\uFEFFunits("mm")\nbox(1,1,1)'), 'units("mm")\nbox(1,1,1)');
  assert.equal(detectUnit('units("mm")\nbox(10,10,10)'), 'mm');
  assert.equal(detectUnit('units cm\nnew b 1 1 1'), 'cm');
  assert.equal(detectUnit('box(1,1,1)'), 'm');
  assert.equal(detectUnit('box(1,1,1)', 'mm'), 'mm');
});

test('assemblyBbox and checkDimensions compute assembly extents and tolerance', () => {
  const bbox = assemblyBbox({
    body: { bbox_min: [-33, -33, 0], bbox_max: [33, 33, 200] },
    cap: { bbox_min: [-15, -15, 196], bbox_max: [15, 15, 212] },
  });
  assert.deepEqual(bbox, { min: [-33, -33, 0], max: [33, 33, 212], size: [66, 66, 212] });
  assert.equal(checkDimensions([66, 66, 212], [66, 66, 210], 0.02).ok, true);
  assert.equal(checkDimensions([66, 66, 250], [66, 66, 210], 0.02).ok, false);
  // Axis-order agnostic (product.md WxHxD vs model XxYxZ)
  assert.equal(checkDimensions([200, 70, 300], [200, 300, 70], 0.01).ok, true);
});

test('status, build, and lint work with fake sculta, strip BOM, and write model.json', () => {
  const d = tmp();
  const fake = writeFakeSculta(d, 'ok');
  const st = status(fake);
  assert.deepEqual(st, { ok: true, bin: fake, version: '0.4.6', runtime: 'wasm', load_supported: false });

  const src = path.join(d, 'draft.sculta');
  fs.writeFileSync(src, '\uFEFFunits("mm")\nbody = cyl(33, 122, z0=0)\n', 'utf8');

  const outDir = path.join(d, 'model');
  const outGlb = path.join(outDir, 'can.glb');
  const outPng = path.join(outDir, 'preview.png');
  const res = build(fake, src, { out: outGlb, preview: outPng, dimensions: '66x66x122 mm' });

  assert.equal(res.ok, true);
  assert.deepEqual(res.size_mm, [66, 66, 122]);
  assert.equal(res.dimensions_check.ok, true);
  assert.ok(fs.existsSync(outGlb));
  assert.ok(fs.existsSync(outPng));
  assert.ok(fs.existsSync(path.join(outDir, 'can.sculta')));
  assert.ok(!fs.readFileSync(path.join(outDir, 'can.sculta'), 'utf8').startsWith('\uFEFF'));
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(outDir, 'model.json'), 'utf8')).size_mm, [66, 66, 122]);

  const l = lint(fake, src);
  assert.equal(l.clean, true);
});

test('build rejects dimension mismatches and strict manifold failures and deletes bad .glb', () => {
  const d = tmp();
  const okFake = writeFakeSculta(d, 'ok');
  const src = path.join(d, 'can.sculta');
  fs.writeFileSync(src, 'units("mm")\nbody = cyl(33, 122, z0=0)\n');

  const badDimGlb = path.join(d, 'm1', 'can.glb');
  assert.throws(() => build(okFake, src, { out: badDimGlb, dimensions: '100x100x200 mm' }), /dimensions mismatch/);
  assert.equal(fs.existsSync(badDimGlb), false);

  fs.mkdirSync(path.join(d, 'b'), { recursive: true });
  const badFake = writeFakeSculta(path.join(d, 'b'), 'bad-manifold');
  const badGlb = path.join(d, 'm2', 'can.glb');
  assert.throws(() => build(badFake, src, { out: badGlb }), (e) => e.exitCode === 3 && /strict manifold/.test(e.message));
  assert.equal(fs.existsSync(badGlb), false);
});

test('CLI status exits 2 when sculta binary is missing', () => {
  const r = spawnSync(process.execPath, [SCRIPT, 'status', '--sculta', path.join(tmp(), 'no-such-sculta')], {
    encoding: 'utf8',
  });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /not reachable/);
});

test('live Sculta CLI end-to-end build (skipped when OE_SKIP_SCULTA=1 or sculta missing)', (t) => {
  if (process.env.OE_SKIP_SCULTA === '1') return t.skip('OE_SKIP_SCULTA=1');
  const bin = findSculta();
  const st = status(bin);
  if (!st.ok) return t.skip(`sculta not installed: ${st.error}`);

  const d = tmp();
  const src = path.join(d, 'can.sculta');
  fs.writeFileSync(src, `units("mm")
can = cyl(33, 122, segs=32, z0=0)
  | mat("aluminum", color=(0.82, 0.84, 0.86), metallic=0.9, roughness=0.25)
`);
  const outGlb = path.join(d, 'model', 'can.glb');
  const outPng = path.join(d, 'model', 'preview.png');
  const res = build(bin, src, { out: outGlb, preview: outPng, dimensions: '66x66x122 mm' });
  assert.equal(res.ok, true);
  assert.equal(res.dimensions_check.ok, true);
  assert.ok(fs.statSync(outGlb).size > 100);
  assert.ok(fs.statSync(outPng).size > 100);
});
