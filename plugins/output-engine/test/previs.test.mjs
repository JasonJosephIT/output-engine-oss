import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import {
  validate, normalize, findBlender, kelvinToRgb, profileDir, profileEnv, mpfbVersion, mpfbReady, status, setup, MPFB_VERSION,
  STANCES,
} from '../skills/scene-blocking/scripts/previs.mjs';
import { serve, deadUrl } from './_helpers.mjs';

const SCRIPT = path.join(import.meta.dirname, '..', 'skills', 'scene-blocking', 'scripts', 'previs.mjs');
const FIXTURE = path.join(import.meta.dirname, 'fixtures', 'previs-scene.json');
const REFERENCE = path.join(import.meta.dirname, '..', 'skills', 'scene-blocking', 'references', 'two-drinks-lit.json');
// Stands in for Blender: prints the PREVIS_RESULT line for the scene it is given, renders nothing.
const FAKE_BLENDER = path.join(import.meta.dirname, 'fixtures', 'fake-blender.mjs');
const scene = () => JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'oe-previs-'));
const USAGE = 'usage: previs.mjs build <scene.json> [--out <dir>] [--blender <path>] [--profile <dir>] [--dry-run]'
  + ' | previs.mjs approve <out-dir> --by <name> | previs.mjs setup [--profile <dir>] [--blender <path>]'
  + ' | previs.mjs status [--profile <dir>] [--blender <path>]';

// The timeout makes a hung Blender fail the test instead of hanging it; BLENDER_MS leaves room for the first Cycles
// render after the Metal kernel cache is lost, which compiles kernels for 2-3.5 min. OE_BLENDER_PROFILE points at a
// fresh, nonexistent folder unless a test passes its own, so no result depends on a profile this machine may have.
const BLENDER_MS = 300_000;
function cli(args, { cwd = tmp(), env = {}, script = SCRIPT } = {}) {
  const r = spawnSync(process.execPath, [script, ...args], {
    cwd, encoding: 'utf8', env: { ...process.env, OE_BLENDER_PROFILE: path.join(tmp(), 'no-profile'), ...env }, timeout: BLENDER_MS,
  });
  let json;
  try { json = JSON.parse(r.stdout); } catch {}
  return { ...r, json, cwd };
}

function writeScene(s) {
  const f = path.join(tmp(), 'scene.json');
  fs.writeFileSync(f, JSON.stringify(s));
  return f;
}

test('the fixture scene is valid', () => {
  assert.deepEqual(validate(scene()), []);
});

test('the reference scene is valid and, as an example with no records, has no sources', () => {
  const ref = JSON.parse(fs.readFileSync(REFERENCE, 'utf8'));
  assert.deepEqual(validate(ref), []);
  assert.deepEqual(ref.sources, []);
});

test('the reference example: in every shot the MPFB woman, dressed, holds the drink at her right and looks at it', () => {
  const n = normalize(JSON.parse(fs.readFileSync(REFERENCE, 'utf8')), { mpfb: true });
  const by = Object.fromEntries(n.elements.map((e) => [e.name, e]));
  const { woman, drink_her_right: drink } = by;
  assert.equal(woman.rig, 'mpfb');
  assert.deepEqual(Object.keys(woman.outfit), ['top', 'bottom', 'shoes']);
  assert.deepEqual(n.warnings, []);
  // Her front stays behind the counter's back edge; the drink stands within an arm's reach of her.
  assert.ok(woman.at[1] >= 0.4 && woman.at[1] - drink.at[1] <= 0.35 + 1e-9, `woman y ${woman.at[1]}, drink y ${drink.at[1]}`);
  for (const s of n.shots) {
    const { pose } = s.poses.woman;
    assert.equal(pose.hands.right.grip.object, 'drink_her_right', s.id);
    assert.deepEqual(pose.hands.left, { shape: 'relaxed' }, s.id);
    assert.deepEqual(pose.look.at, [drink.at[0], drink.at[1], drink.at[2] + 0.6 * drink.size[2]], s.id);
    assert.match(s.action, /hand|fingers/, s.id);
  }
});

test('validate names every problem', () => {
  const s = scene();
  s.elements.push({ name: 'pouch', kind: 'product', size: [1, 1, 1], at: [0, 0, 0] });
  s.elements.push({ name: 'ghost', kind: 'prop', at: [0, 0] });
  s.elements.push({ name: 'slab', kind: 'set', at: [0, 0, 0] });
  s.shots[0].camera.look_at = 'nobody';
  s.shots[1].moves.Bob = { at: [0, 0, 0] };
  s.shots[2].id = 'S 03';
  s.resolution = [1024];
  const errs = validate(s);
  for (const want of [
    /pouch\): duplicate name/, /ghost\): kind must be/, /ghost\): at must be/, /slab\): size must be/,
    /S01\): camera.look_at must be/, /S02\): moves names unknown element Bob/, /shots\[2\].*id is required/,
    /resolution must be/,
  ]) assert.ok(errs.some((e) => want.test(e)), `missing ${want} in ${errs.join(' | ')}`);
  assert.deepEqual(validate({}), ['elements must be an array', 'shots must be a non-empty array']);
});

test('person fields on a set or product are named by validate, and normalize draws no person for them', () => {
  const ref = () => JSON.parse(fs.readFileSync(REFERENCE, 'utf8'));
  const s = ref();
  Object.assign(s.elements[3], { rig: 'mpfb', body: { height_m: 1.7 }, outfit: {}, pose: {} });
  assert.deepEqual(validate(s), ['rig', 'body', 'outfit', 'pose'].map((k) => `elements[3] (counter): ${k} applies to person elements`));
  const stray = ref();
  stray.elements[3].rig = 'mpfb';
  for (const mpfb of [true, false]) {
    assert.deepEqual(Object.keys(normalize(stray, { mpfb }).shots[0].poses), mpfb ? ['woman'] : [], `mpfb ${mpfb}`);
  }
});

// Patches a copy of the fixture and asserts validate reports a problem matching `want`.
function bad(patch, want) {
  const s = scene();
  patch(s);
  const errs = validate(s);
  assert.ok(errs.some((e) => want.test(e)), `missing ${want} in ${errs.join(' | ')}`);
}
const L = (s) => (s.lighting ??= {});

test('validate names every bad lighting, render and material value', () => {
  bad((s) => { s.key_light = { azimuth: 50 }; }, /^key_light is now lighting\.key$/);
  bad((s) => { s.sources = ['a.md', 3]; }, /^sources must be an array of strings$/);
  bad((s) => { s.render = 'cycles'; }, /^render must be an object$/);
  bad((s) => { s.render = { engine: 'workbench' }; }, /^render\.engine must be cycles or eevee$/);
  bad((s) => { s.render = { samples: 0 }; }, /^render\.samples must be an integer 1\.\.4096$/);
  bad((s) => { s.render = { samples: 2.5 }; }, /^render\.samples must be/);
  bad((s) => { s.render = { denoise: 'yes' }; }, /^render\.denoise must be true or false$/);
  bad((s) => { s.lighting = []; }, /^lighting must be an object$/);
  bad((s) => { L(s).key = 5; }, /^lighting\.key must be an object$/);
  bad((s) => { L(s).key = { azimuth: 'west' }; }, /^lighting\.key\.azimuth must be degrees$/);
  bad((s) => { L(s).key = { elevation: 95 }; }, /^lighting\.key\.elevation must be -90\.\.90$/);
  bad((s) => { L(s).key = { strength: 0 }; }, /^lighting\.key\.strength must be > 0$/);
  bad((s) => { L(s).key = { kelvin: 900 }; }, /^lighting\.key\.kelvin must be 1000\.\.20000$/);
  bad((s) => { L(s).key = { softness: 91 }; }, /^lighting\.key\.softness must be 0\.\.90$/);
  const win = { in: 'back_wall', at: [0, 1.6, 1.5], size: [1, 0.5, 1] };
  bad((s) => { L(s).window = { ...win, in: 'pouch' }; }, /^lighting\.window\.in must name a set element with shape box$/);
  bad((s) => { s.elements[0].shape = 'cylinder'; L(s).window = win; }, /^lighting\.window\.in must name/);
  bad((s) => { L(s).window = { ...win, at: [0, 1] }; }, /^lighting\.window\.at must be \[x, y, z\]$/);
  bad((s) => { L(s).window = { ...win, size: [1, 0, 1] }; }, /^lighting\.window\.size must be \[x, y, z\] > 0$/);
  // The window cutter is world-fixed, so the wall it is cut into must stay put.
  bad((s) => { L(s).window = win; s.shots[1].moves.back_wall = { at: [0, 2, 0] }; }, /^shots\[1\] \(S02\): moves cannot move back_wall: it holds lighting\.window$/);
  bad((s) => { L(s).fill = { strength: 1 }; }, /^lighting\.fill needs exactly one of hdri or color$/);
  bad((s) => { L(s).fill = { hdri: 'interior', color: [0, 0, 0] }; }, /^lighting\.fill needs exactly one of hdri or color$/);
  bad((s) => { L(s).fill = { hdri: 'moon' }; }, /^lighting\.fill\.hdri must be a file path or one of city, courtyard/);
  bad((s) => { L(s).fill = { hdri: '' }; }, /^lighting\.fill\.hdri must be/);
  bad((s) => { L(s).fill = { color: [0, 0, 2] }; }, /^lighting\.fill\.color must be \[r, g, b\] in 0\.\.1$/);
  bad((s) => { L(s).fill = { color: [0, 0, 0], strength: -1 }; }, /^lighting\.fill\.strength must be >= 0$/);
  bad((s) => { L(s).fill = { hdri: 'studio', rotation: 'left' }; }, /^lighting\.fill\.rotation must be degrees$/);
  bad((s) => { L(s).fill = { color: [0, 0, 0], rotation: 90 }; }, /^lighting\.fill\.rotation needs hdri$/);
  bad((s) => { L(s).practicals = {}; }, /^lighting\.practicals must be an array$/);
  const lamp = { type: 'area', at: [1, -1, 2], power: 40 };
  bad((s) => { L(s).practicals = [{ ...lamp, type: 'spot' }]; }, /^lighting\.practicals\[0\]\.type must be point or area$/);
  bad((s) => { L(s).practicals = [{ ...lamp, at: 'up' }]; }, /^lighting\.practicals\[0\]\.at must be \[x, y, z\]$/);
  bad((s) => { L(s).practicals = [{ ...lamp, power: 0 }]; }, /^lighting\.practicals\[0\]\.power must be watts > 0$/);
  bad((s) => { L(s).practicals = [{ ...lamp, size: 0 }]; }, /^lighting\.practicals\[0\]\.size must be > 0 \(area only\)$/);
  bad((s) => { L(s).practicals = [{ ...lamp, type: 'point', size: 0.5 }]; }, /^lighting\.practicals\[0\]\.size must be/);
  bad((s) => { L(s).practicals = [{ ...lamp, kelvin: 25000 }]; }, /^lighting\.practicals\[0\]\.kelvin must be 1000\.\.20000$/);
  bad((s) => { L(s).practicals = [{ ...lamp, look_at: 'nobody' }]; }, /^lighting\.practicals\[0\]\.look_at must be \[x, y, z\] or an element name \(area only\)$/);
  bad((s) => { L(s).practicals = [{ ...lamp, type: 'point', look_at: 'Isa' }]; }, /^lighting\.practicals\[0\]\.look_at must be/);
  bad((s) => { L(s).exposure = '+1'; }, /^lighting\.exposure must be a number$/);
  bad((s) => { L(s).white_balance = 1500; }, /^lighting\.white_balance must be 1800\.\.20000$/);
  bad((s) => { L(s).view_transform = 'Log'; }, /^lighting\.view_transform must be one of Standard, AgX, Filmic, Khronos PBR Neutral$/);
  bad((s) => { s.elements[4].material = 'metal'; }, /mug\): material must be matte or glass$/);
  bad((s) => { s.elements[4].liquid = { level: 0.5, color: [1, 1, 0] }; }, /mug\): liquid needs material glass$/);
  bad((s) => { Object.assign(s.elements[4], { material: 'glass', liquid: { level: 0, color: [1, 1, 0] } }); }, /mug\): liquid\.level must be in \(0, 1\]$/);
  bad((s) => { Object.assign(s.elements[4], { material: 'glass', liquid: { level: 1.2, color: [1, 1, 0] } }); }, /mug\): liquid\.level must be/);
  bad((s) => { Object.assign(s.elements[4], { material: 'glass', liquid: { level: 0.5, color: [1, 1] } }); }, /mug\): liquid\.color must be \[r, g, b\] in 0\.\.1$/);
  // A full, good lighting block passes.
  const s = scene();
  s.render = { engine: 'cycles', samples: 16, denoise: false };
  s.sources = ['records/09-camera.v2.md'];
  s.lighting = {
    key: { azimuth: 270, elevation: 30, strength: 4, kelvin: 5600, softness: 2 }, window: win,
    fill: { hdri: 'interior', strength: 0.5, rotation: 0 },
    practicals: [{ ...lamp, look_at: 'Isa', size: 0.6, kelvin: 3200 }, { type: 'point', at: [0, 0, 2], power: 10 }],
    exposure: -0.5, white_balance: 5600, view_transform: 'AgX',
  };
  Object.assign(s.elements[4], { material: 'glass', liquid: { level: 0.8, color: [0.98, 0.84, 0.25] } });
  assert.deepEqual(validate(s), []);
});

test('validate checks the scene id, colours, and which elements take a material', () => {
  for (const id of ['../escape', 'a..b', '.hidden', 'a/b', '', 7]) bad((s) => { s.id = id; }, /^id must be letters, digits, \. _ - and no \.\.$/);
  for (const id of ['two-drinks-lit', 'v1.2_x', 'A']) assert.deepEqual(validate({ ...scene(), id }), []);
  // A person takes no material and no liquid, and gets one message rather than two for a liquid.
  bad((s) => { s.elements[5].material = 'matte'; }, /Isa\): material applies to set and product elements$/);
  const person = scene();
  person.elements[5].liquid = { level: 0.5, color: [1, 1, 0] };
  assert.deepEqual(validate(person), ['elements[5] (Isa): material applies to set and product elements']);
  // EEVEE cannot show liquid inside glass.
  const glass = (s) => Object.assign(s.elements[4], { material: 'glass' });
  bad((s) => { s.render = { engine: 'eevee' }; glass(s); }, /mug\): glass needs render\.engine cycles$/);
  assert.deepEqual(validate({ ...scene(), render: { engine: 'eevee' } }), []);
  // Colours previs.py paints with.
  bad((s) => { s.floor_color = [1, 1, 2]; }, /^floor_color must be \[r, g, b\] in 0\.\.1$/);
  bad((s) => { s.elements[3].color = [0.5, 0.5]; }, /pouch\): color must be \[r, g, b\] in 0\.\.1$/);
  bad((s) => { s.elements[5].colors = 'red'; }, /Isa\): colors must be an object$/);
  for (const n of ['skin', 'hair']) {
    bad((s) => { s.elements[5].colors = { [n]: [1, 0, -0.1] }; }, new RegExp(`Isa\\): colors\\.${n} must be \\[r, g, b\\] in 0\\.\\.1$`));
  }
  const painted = scene();
  painted.floor_color = [0.55, 0.5, 0.45];
  painted.elements[3].color = [0.9, 0.2, 0.1];
  painted.elements[5].colors = { skin: [0.78, 0.6, 0.48], hair: [0.08, 0.06, 0.05] };
  painted.elements[5].outfit = { top: [0.12, 0.28, 0.62], bottom: [0.9, 0.88, 0.84], shoes: [0.14, 0.13, 0.12] };
  assert.deepEqual(validate(painted), []);
});

test('shot ids follow the scene id rule: one plain path segment', () => {
  for (const id of ['.', '..', '../S01', 'a..b', '.hidden', 'S/1', 'S 01', '', 7]) {
    bad((s) => { s.shots[0].id = id; }, /^shots\[0\].*: id is required \(letters, digits, \. _ - and no \.\.\)$/);
  }
  for (const id of ['S01', 'v1.2_x', 'A-1', '_1']) {
    const s = scene();
    s.shots[0].id = id;
    assert.deepEqual(validate(s), [], id);
  }
});

test('null means undecided: validate names every null by path and reports it once', () => {
  const nul = (patch, p) => bad(patch, new RegExp(`^${p.replace(/[.[\]]/g, '\\$&')} is null \\(undecided\\): decide it or leave it out$`));
  const lamp = { type: 'area', at: [1, -1, 2], power: 40 };
  nul((s) => { s.id = null; }, 'id');
  nul((s) => { s.sources = null; }, 'sources');
  nul((s) => { s.render = null; }, 'render');
  nul((s) => { s.render = { samples: null }; }, 'render.samples');
  nul((s) => { s.lighting = null; }, 'lighting');
  nul((s) => { s.lighting.key = null; }, 'lighting.key');
  nul((s) => { s.lighting.key.azimuth = null; }, 'lighting.key.azimuth');
  nul((s) => { s.lighting.window = null; }, 'lighting.window');
  nul((s) => { s.lighting.window = { in: 'back_wall', at: null, size: [1, 0.5, 1] }; }, 'lighting.window.at');
  nul((s) => { s.lighting.fill = null; }, 'lighting.fill');
  nul((s) => { s.lighting.fill = { color: [0.2, 0.2, 0.2], strength: null }; }, 'lighting.fill.strength');
  nul((s) => { s.lighting.practicals = null; }, 'lighting.practicals');
  nul((s) => { s.lighting.practicals = [{ ...lamp, kelvin: null }]; }, 'lighting.practicals[0].kelvin');
  nul((s) => { s.lighting.practicals = [{ ...lamp, look_at: null }]; }, 'lighting.practicals[0].look_at');
  nul((s) => { s.lighting.white_balance = null; }, 'lighting.white_balance');
  nul((s) => { s.lighting.exposure = null; }, 'lighting.exposure');
  nul((s) => { s.elements[5].facing = null; }, 'elements[5].facing');
  nul((s) => { s.elements[3].at = null; }, 'elements[3].at');
  nul((s) => { s.elements[3].at = [0, null, 0]; }, 'elements[3].at[1]');
  nul((s) => { s.elements[4].liquid = null; }, 'elements[4].liquid');
  nul((s) => { s.shots[0].framing = null; }, 'shots[0].framing');
  nul((s) => { s.shots[0].camera.lens = null; }, 'shots[0].camera.lens');
  nul((s) => { s.shots[1].moves.Isa.facing = null; }, 'shots[1].moves.Isa.facing');
  // An optional field that is null is not also reported as a bad value.
  for (const [patch, p] of [
    [(s) => { s.lighting.white_balance = null; }, 'lighting.white_balance'],
    [(s) => { s.lighting.window = null; }, 'lighting.window'],
    [(s) => { s.lighting.fill = { hdri: null, color: [0.2, 0.2, 0.2] }; }, 'lighting.fill.hdri'],
    [(s) => { s.elements[5].facing = null; }, 'elements[5].facing'],
    [(s) => { s.elements[5].material = null; }, 'elements[5].material'],
    [(s) => { s.elements[4].liquid = null; }, 'elements[4].liquid'],
    [(s) => { s.shots[0].camera.lens = null; }, 'shots[0].camera.lens'],
  ]) {
    const s = scene();
    patch(s);
    assert.deepEqual(validate(s), [`${p} is null (undecided): decide it or leave it out`]);
  }
});

test('an element may be named floor', () => {
  const s = scene();
  s.elements.push({ name: 'floor', kind: 'set', size: [3, 2, 0.01], at: [0, 0, 0] });
  assert.deepEqual(validate(s), []);
});

test('kelvinToRgb is a normalised linear blackbody colour', () => {
  assert.ok(kelvinToRgb(6500).every((c) => c >= 0.95), String(kelvinToRgb(6500)));
  const [r, g, b] = kelvinToRgb(3200);
  assert.ok(r > g && g > b, String([r, g, b]));
  const cool = kelvinToRgb(10000);
  assert.ok(cool[2] > cool[0], String(cool));
  for (const k of [1000, 3200, 5600, 6500, 10000, 20000]) {
    const c = kelvinToRgb(k);
    assert.equal(Math.max(...c), 1);
    assert.ok(c.every((x) => x >= 0 && Math.round(x * 1e4) / 1e4 === x));
  }
});

test('normalize fills the lighting and render defaults and passes sources through', () => {
  const minimal = {
    elements: [{ name: 'box', kind: 'product', size: [1, 1, 1], at: [0, 0, 0] }],
    shots: [{ id: 'A', camera: { at: [0, -3, 1], look_at: 'box' } }],
  };
  const n = normalize(minimal);
  assert.deepEqual(n.render, { engine: 'cycles', samples: 64, denoise: true });
  // No window and no white balance: left out, never null (null means undecided).
  assert.deepEqual(n.lighting, {
    key: { azimuth: 50, elevation: 40, strength: 3, kelvin: 5600, softness: 3, rgb: kelvinToRgb(5600) },
    fill: { color: [0.317, 0.317, 0.317], strength: 1 },
    practicals: [],
    exposure: 0,
    view_transform: 'Standard',
  });
  assert.deepEqual(n.sources, []);
  assert.equal(n.elements[0].material, 'matte');
  assert.equal('key_light' in n, false);
  assert.deepEqual(n.warnings, []);
  assert.deepEqual(n.shots[0].poses, {});

  const lit = normalize({
    ...minimal,
    sources: ['records/09-camera.v2.md'],
    render: { samples: 8 },
    lighting: {
      key: { kelvin: 3200 },
      fill: { hdri: 'interior', strength: 0.5 },
      practicals: [
        { type: 'area', at: [1.5, -1.5, 2.2], look_at: 'box', power: 40, size: 0.6, kelvin: 3200 },
        { type: 'point', at: [0, 0, 2], power: 10 },
      ],
    },
  });
  assert.deepEqual(lit.sources, ['records/09-camera.v2.md']);
  assert.deepEqual(lit.render, { engine: 'cycles', samples: 8, denoise: true });
  assert.deepEqual(lit.lighting.key, { azimuth: 50, elevation: 40, strength: 3, kelvin: 3200, softness: 3, rgb: kelvinToRgb(3200) });
  assert.deepEqual(lit.lighting.fill, { hdri: 'interior', strength: 0.5, rotation: 0 });
  // An area practical aimed at an element uses the camera aim point (a prop's centre); every practical gains rgb.
  assert.deepEqual(lit.lighting.practicals[0].target, [0, 0, 0.5]);
  assert.deepEqual(lit.lighting.practicals[0].rgb, kelvinToRgb(3200));
  assert.deepEqual(lit.lighting.practicals[1].rgb, kelvinToRgb(6500));
});

test('normalize derives every target itself and fills the quieter defaults', () => {
  const s = {
    elements: [
      { name: 'wall', kind: 'set', size: [4, 0.1, 2.5], at: [0, 2, 0] }, // shape omitted: a box
      { name: 'box', kind: 'product', size: [1, 1, 1], at: [0, 0, 0] },
    ],
    shots: [{ id: 'A', camera: { at: [0, -3, 1], look_at: 'box', target: [9, 9, 9] }, state: { box: { at: [9, 9, 9], facing: 9 } } }],
    lighting: {
      window: { in: 'wall', at: [0, 2, 1.5], size: [1, 0.5, 1] },
      fill: { color: [0.2, 0.2, 0.2] },
      practicals: [
        { type: 'area', at: [1, -1, 2], power: 40, look_at: [0, 0, 1], target: [9, 9, 9], rgb: [0, 0, 0] },
        { type: 'point', at: [0, 0, 2], power: 10, target: [9, 9, 9] },
      ],
      white_balance: 4000,
    },
  };
  assert.deepEqual(validate(s), []);
  const n = normalize(s);
  assert.equal(n.elements[0].shape, 'box');
  assert.deepEqual(n.lighting.window, s.lighting.window);
  assert.deepEqual(n.lighting.fill, { color: [0.2, 0.2, 0.2], strength: 1 });
  assert.equal(n.lighting.white_balance, 4000);
  // Targets and colours come from look_at and kelvin only; anything the scene supplies for them is ignored.
  assert.deepEqual(n.lighting.practicals[0].target, [0, 0, 1]);
  assert.deepEqual(n.lighting.practicals[0].rgb, kelvinToRgb(6500));
  assert.equal('target' in n.lighting.practicals[1], false);
  assert.deepEqual(n.shots[0].camera.target, [0, 0, 0.5]);
  assert.deepEqual(n.shots[0].state.box, { at: [0, 0, 0], facing: 0 });
});

test('normalize resolves per-shot state and camera targets', () => {
  const n = normalize(scene());
  assert.deepEqual(n.resolution, [1024, 576]);
  const [s1, s2, s3] = n.shots;
  // Unmoved elements keep their base placement; moves replace it for that shot only.
  assert.deepEqual(s1.state.Isa, { at: [-0.45, 0.65, 0], facing: 0 });
  assert.deepEqual(s2.state.Isa, { at: [-0.05, 0.5, 0], facing: -20 });
  assert.deepEqual(s2.state.pouch, { at: [0.15, -0.05, 0.92], facing: 0 });
  // A point target stays as given; a person is aimed at 0.8 of their height, a prop at its centre.
  assert.deepEqual(s1.camera.target, [0, 0.3, 1.1]);
  assert.deepEqual(s2.camera.target, [-0.05, 0.5, 0.8 * 1.68]);
  assert.deepEqual(s3.camera.target, [0.15, -0.05, 0.92 + 0.11]);
  assert.equal(n.elements.find((e) => e.name === 'counter').shape, 'box');
  // Without a ready MPFB, Isa (rig mpfb by default) is drawn as the mannequin, and the scene says so.
  assert.deepEqual(n.warnings, ['Isa: MPFB is not set up (run previs.mjs setup); drawn as the mannequin without its pose']);
  assert.deepEqual(n.shots.map((x) => x.poses), [{}, {}, {}]);
  const isa = n.elements.find((e) => e.name === 'Isa');
  assert.deepEqual([isa.rig, isa.body], ['mannequin', { gender: 0.5, age: 25, weight: 0.5, muscle: 0.5, height_m: 1.68 }]);
});

test('normalize fills defaults', () => {
  const n = normalize({
    elements: [{ name: 'box', kind: 'product', size: [1, 1, 1], at: [0, 0, 0] }],
    shots: [{ id: 'A', camera: { at: [0, -3, 1], look_at: 'box' } }],
  });
  assert.equal(n.id, 'previs');
  assert.equal(n.floor, true);
  assert.equal(n.shots[0].camera.lens, 35);
  assert.equal(n.elements[0].facing, 0);
});

// ----------------------------------------------------------------------------------- people: body, outfit, pose

const FALLBACK = (n) => `${n}: MPFB is not set up (run previs.mjs setup); drawn as the mannequin without its pose`;
const isa = (s) => s.elements[5];
// A person's pose on the fixture, with the mug made a round glass so Isa can hold it.
const posed = (pose) => (s) => { s.elements[4].material = 'glass'; isa(s).pose = pose; };
// One person p (1.75 m, at the origin, facing -Y) and one shot; `more` adds elements.
const solo = (p = {}, more = []) => ({
  elements: [{ name: 'p', kind: 'person', at: [0, 0, 0], body: { height_m: 1.75 }, ...p }, ...more],
  shots: [{ id: 'A', camera: { at: [0, -3, 1], look_at: [0, 0, 1] } }],
});
const GLASS = { name: 'g', kind: 'product', shape: 'cylinder', material: 'glass', size: [0.08, 0.08, 0.15], at: [0.2, -0.3, 0.9] };
// The engine pose normalize hands previs.py for p in shot A.
const enginePose = (pose, p = {}) => normalize(solo({ pose, ...p }, [GLASS]), { mpfb: true }).shots[0].poses.p.pose;

test('validate checks every person field and names the renamed ones', () => {
  bad((s) => { isa(s).height = 1.68; }, /^elements\[5\] \(Isa\): height is now body\.height_m$/);
  for (const n of ['top', 'bottom']) {
    bad((s) => { isa(s).colors = { [n]: [0.1, 0.2, 0.3] }; }, new RegExp(`^elements\\[5\\] \\(Isa\\): colors\\.${n} is now outfit\\.${n}$`));
  }
  bad((s) => { isa(s).rig = 'robot'; }, /Isa\): rig must be mpfb or mannequin$/);
  bad((s) => { delete isa(s).body; }, /Isa\): body\.height_m is required$/);
  bad((s) => { isa(s).body = {}; }, /Isa\): body\.height_m is required$/);
  for (const h of [0.4, 2.6, '1.7']) bad((s) => { isa(s).body.height_m = h; }, /Isa\): body\.height_m must be 0\.5\.\.2\.5$/);
  bad((s) => { isa(s).body.gender = 1.5; }, /Isa\): body\.gender must be 0\.\.1 \(0 female, 1 male\)$/);
  for (const a of [0, 91]) bad((s) => { isa(s).body.age = a; }, /Isa\): body\.age must be 1\.\.90 \(years\)$/);
  for (const k of ['weight', 'muscle']) bad((s) => { isa(s).body[k] = -0.1; }, new RegExp(`Isa\\): body\\.${k} must be 0\\.\\.1$`));
  bad((s) => { isa(s).body.race = { african: 1 }; }, /Isa\): body\.race is not a body field \(gender, age, height_m, weight, muscle\)$/);
  for (const k of ['top', 'bottom', 'shoes']) {
    bad((s) => { isa(s).outfit = { [k]: [0, 0, 1.2] }; }, new RegExp(`Isa\\): outfit\\.${k} must be \\[r, g, b\\] in 0\\.\\.1$`));
  }
  bad((s) => { isa(s).outfit = { hat: [0, 0, 0] }; }, /Isa\): outfit\.hat is not an outfit field \(top, bottom, shoes\)$/);
  bad((s) => { Object.assign(isa(s), { rig: 'mannequin', pose: { preset: 'standing' } }); }, /Isa\): pose needs rig mpfb$/);
  const ok = scene();
  Object.assign(isa(ok), {
    rig: 'mpfb', body: { gender: 0, age: 30, height_m: 1.68, weight: 0.4, muscle: 0.6 },
    outfit: { top: [0.12, 0.28, 0.62], bottom: [0.9, 0.88, 0.84], shoes: [0.1, 0.1, 0.1] },
  });
  assert.deepEqual(validate(ok), []);
  assert.deepEqual(validate({ ...scene(), elements: scene().elements.map((e) => (e.kind === 'person' ? { ...e, rig: 'mannequin' } : e)) }), []);
});

test('validate checks every pose field, on the person and in a shot; the look caps cannot be set', () => {
  bad(posed({ neck_limits: { rot: 90 } }), /^elements\[5\] \(Isa\): pose\.neck_limits is not a pose field \(preset, stance, look_at, gaze, hands, fingers\)$/);
  bad(posed({ preset: 'lying' }), /Isa\): pose\.preset must be one of standing, seated, tall_kneel, seiza, squat$/);
  bad(posed({ stance: 'wide' }), /Isa\): pose\.stance must be even, left or right$/);
  for (const t of ['Isa', 'nobody', [1, 2], 3]) {
    bad(posed({ look_at: t }), /Isa\): pose\.look_at must be \[x, y, z\], camera, or another element's name$/);
    bad(posed({ gaze: t }), /Isa\): pose\.gaze must be \[x, y, z\], camera, or another element's name$/);
  }
  for (const h of [{ middle: 'relaxed' }, 'relaxed']) bad(posed({ hands: h }), /Isa\): pose\.hands takes left and right$/);
  for (const h of ['waving', {}, { grip: 'mug', point: 'camera' }, { wave: 1 }]) {
    bad(posed({ hands: { right: h } }), /Isa\): pose\.hands\.right must be relaxed, \{grip\}, \{point\} or \{reach\}$/);
  }
  const grip = /Isa\): pose\.hands\.right\.grip must name a round glass element \(material glass, shape cylinder, size x = y\)$/;
  for (const n of ['pouch', 'counter', 'Isa', 'nobody']) bad(posed({ hands: { right: { grip: n } } }), grip);
  bad((s) => { isa(s).pose = { hands: { right: { grip: 'mug' } } }; }, grip); // a matte mug
  bad((s) => { posed({ hands: { right: { grip: 'mug' } } })(s); s.elements[4].size = [0.09, 0.08, 0.11]; }, grip);
  bad(posed({ hands: { left: { point: 'Isa' } } }), /Isa\): pose\.hands\.left\.point must be \[x, y, z\], camera, or another element's name$/);
  bad(posed({ hands: { left: { reach: 'up' } } }), /Isa\): pose\.hands\.left\.reach must be \[x, y, z\]$/);
  bad(posed({ fingers: { left: 'claw' } }), /Isa\): pose\.fingers\.left must be one of open, relaxed, fist, point, hold-glass$/);
  bad(posed({ fingers: { thumb: 'open' } }), /Isa\): pose\.fingers takes left and right$/);
  bad(posed('sitting'), /Isa\): pose must be an object$/);
  // In a shot.
  bad((s) => { s.shots[1].moves.pouch = { pose: {} }; }, /^shots\[1\] \(S02\): moves\.pouch\.pose needs a person$/);
  bad((s) => { isa(s).rig = 'mannequin'; s.shots[1].moves.Isa.pose = { look_at: 'camera' }; }, /^shots\[1\] \(S02\): moves\.Isa\.pose needs rig mpfb$/);
  bad((s) => { s.shots[1].moves.Isa.pose = { preset: 'lying' }; }, /^shots\[1\] \(S02\): moves\.Isa\.pose\.preset must be one of standing/);
  bad((s) => { s.shots[1].moves.Isa.pose = { neck_limits: {} }; }, /^shots\[1\] \(S02\): moves\.Isa\.pose\.neck_limits is not a pose field/);
  bad((s) => { s.shots[1].moves.Isa.pose = { hands: { left: { point: 'Isa' } } }; }, /^shots\[1\] \(S02\): moves\.Isa\.pose\.hands\.left\.point must be/);
  // A full pose passes.
  const ok = scene();
  ok.elements[4].material = 'glass';
  isa(ok).pose = { preset: 'standing', stance: 'left', look_at: 'mug', gaze: 'camera',
    hands: { right: { grip: 'mug' }, left: 'relaxed' }, fingers: { left: 'open', right: 'hold-glass' } };
  ok.shots[1].moves.Isa.pose = { look_at: [0, -2, 1.5], hands: { left: { point: 'pouch' } } };
  ok.shots[2].moves.Isa.pose = { hands: { left: { reach: [0.1, -0.3, 1] } }, fingers: { left: 'fist' } };
  assert.deepEqual(validate(ok), []);
});

test("validate checks each shot's merged pose and names a base-pose problem once", () => {
  const errs = (patch) => { const s = scene(); patch(s); return validate(s); };
  assert.deepEqual(errs(posed({ preset: 'seated', stance: 'left' })), ['shots[0] (S01): Isa: pose.stance needs preset standing']);
  assert.deepEqual(errs(posed({ fingers: { left: 'hold-glass' } })), ['shots[0] (S01): Isa: pose.fingers.left hold-glass needs hands.left grip']);
  assert.deepEqual(errs(posed({ hands: { right: { grip: 'mug' } }, fingers: { right: 'fist' } })),
    ['shots[0] (S01): Isa: pose.hands.right grip takes fingers hold-glass']);
  assert.deepEqual(errs(posed({ hands: { left: { grip: 'mug' }, right: { grip: 'mug' } } })),
    ['shots[0] (S01): Isa: pose.hands cannot grip mug with both hands']);
  // A shot's override is checked merged with the base pose.
  assert.deepEqual(errs((s) => { posed({ hands: { right: { grip: 'mug' } } })(s); s.shots[1].moves.Isa.pose = { hands: { left: { grip: 'mug' } } }; }),
    ['shots[1] (S02): Isa: pose.hands cannot grip mug with both hands']);
  assert.deepEqual(errs((s) => { posed({ preset: 'seated' })(s); s.shots[2].moves.Isa.pose = { stance: 'right' }; }),
    ['shots[2] (S03): Isa: pose.stance needs preset standing']);
  // A mannequin's pose is refused once, and not checked further.
  assert.deepEqual(errs((s) => { isa(s).rig = 'mannequin'; isa(s).pose = { preset: 'seated', stance: 'left' }; }),
    ['elements[5] (Isa): pose needs rig mpfb']);
});

test('normalize gives an MPFB person body defaults, the age macro, clothes by gender and the outfit defaults', () => {
  const one = (p) => normalize(solo(p), { mpfb: true }).elements[0];
  const e = one({ body: { height_m: 1.7 } });
  assert.equal(e.rig, 'mpfb');
  assert.deepEqual(e.body, { gender: 0.5, age: 25, weight: 0.5, muscle: 0.5, height_m: 1.7 });
  assert.deepEqual(e.mpfb, {
    height: 1.7, body: { gender: 0.5, age: 0.5, weight: 0.5, muscle: 0.5 },
    clothes: [{ name: 'male_casualsuit02', top: [0.36, 0.42, 0.5], bottom: [0.2, 0.22, 0.26] }, { name: 'shoes01', color: [0.14, 0.13, 0.12] }],
  });
  assert.deepEqual(e.placements, [{ at: [0, 0, 0], facing: 0 }]);
  for (const [age, macro] of [[1, 0], [11, 0.2083], [25, 0.5], [30, 0.5385], [90, 1]]) {
    assert.equal(one({ body: { height_m: 1.7, age } }).mpfb.body.age, macro, `age ${age}`);
  }
  for (const [gender, suit] of [[0, 'female_casualsuit01'], [0.5, 'male_casualsuit02'], [1, 'male_casualsuit02']]) {
    assert.equal(one({ body: { height_m: 1.7, gender } }).mpfb.clothes[0].name, suit, `gender ${gender}`);
  }
  const dressed = one({ body: { height_m: 1.6, gender: 0 }, outfit: { top: [0.1, 0.2, 0.3] }, colors: { skin: [0.8, 0.6, 0.5], hair: [0, 0, 0] } });
  assert.deepEqual(dressed.mpfb.clothes, [
    { name: 'female_casualsuit01', top: [0.1, 0.2, 0.3], bottom: [0.2, 0.22, 0.26] }, { name: 'shoes01', color: [0.14, 0.13, 0.12] }]);
  assert.deepEqual(dressed.mpfb.color, [0.8, 0.6, 0.5]);
  assert.deepEqual([dressed.outfit, dressed.colors], [{ top: [0.1, 0.2, 0.3] }, { skin: [0.8, 0.6, 0.5], hair: [0, 0, 0] }]);
  assert.equal('color' in one({ body: { height_m: 1.7 }, colors: { hair: [0, 0, 0] } }).mpfb, false);
});

test('an MPFB person is built once per distinct mark, and each shot names the one it uses', () => {
  const n = normalize(scene(), { mpfb: true });
  const e = n.elements.find((x) => x.name === 'Isa');
  // Isa moves to the same mark in S02 and S03.
  assert.deepEqual(e.placements, [{ at: [-0.45, 0.65, 0], facing: 0 }, { at: [-0.05, 0.5, 0], facing: -20 }]);
  assert.deepEqual(n.shots.map((s) => s.poses.Isa.placement), [0, 1, 1]);
  assert.deepEqual(n.warnings, []);
  // No pose: the engine's default stance, the head at rest, the arms hanging.
  assert.deepEqual(n.shots[0].poses.Isa.pose, {});
});

test("a preset is placed by the person's mark, facing and height; stance right mirrors stance left", () => {
  const p = enginePose({ preset: 'seated' }, { at: [1, 2, 0], facing: 90, body: { height_m: 1.575 } });
  assert.deepEqual(p.pelvis, { at: [1, 2, 0.495], tilt: -30 });
  assert.deepEqual(p.legs, { left: { ankle: [1.36, 2.135], foot: { yaw: 8 } }, right: { ankle: [1.36, 1.865], foot: { yaw: 8 } } });
  assert.deepEqual(p.torso, { lean: 25, lumbar: 12 });
  assert.deepEqual(p.look, { at: [2.458, 2, 1.044] });
  assert.deepEqual(p.hands.left, { reach: [1.198, 2.135, 0.576], palm: [0, 0, -1], fingers: [1, 0.1, -0.15], shape: 'relaxed' });
  assert.equal('ground' in p, false);
  assert.equal(enginePose({ preset: 'seiza' }).ground, true);
  const mirror = ({ pelvis, legs, torso }) => {
    const mx = ([x, ...rest]) => [-x, ...rest];
    const leg = (l) => ({ ...l, ankle: mx(l.ankle) });
    return { pelvis: { ...pelvis, at: mx(pelvis.at), obliquity: -pelvis.obliquity },
      legs: { left: leg(legs.right), right: leg(legs.left) }, torso: { ...torso, bend: -torso.bend } };
  };
  assert.deepEqual(STANCES.right, mirror(STANCES.left));
  assert.deepEqual(enginePose({ stance: 'left' }), STANCES.left);
  assert.deepEqual(enginePose({ preset: 'standing', stance: 'right' }), mirror(STANCES.left));
  assert.deepEqual(enginePose({ stance: 'even' }), {});
});

test('look, gaze and point targets resolve per shot: a point, the camera, eye height, 0.6 of a prop', () => {
  const s = scene();
  s.elements.push({ name: 'Ben', kind: 'person', at: [1, 0.7, 0], body: { height_m: 1.8 } });
  isa(s).pose = { look_at: 'pouch', gaze: 'camera', hands: { left: { point: 'Ben' } } };
  s.shots[1].moves.pouch = { at: [0.3, 0, 0.92] };
  s.shots[2].moves.Isa.pose = { look_at: [0, -2, 1.5] };
  assert.deepEqual(validate(s), []);
  const n = normalize(s, { mpfb: true });
  const [p1, p2, p3] = n.shots.map((x) => x.poses.Isa.pose);
  assert.deepEqual(p1.look, { at: [0.15, -0.05, 0.92 + 0.6 * 0.22] });
  assert.deepEqual(p2.look, { at: [0.3, 0, 0.92 + 0.6 * 0.22] });
  assert.deepEqual(p3.look, { at: [0, -2, 1.5] });
  assert.deepEqual([p1.gaze, p2.gaze, p3.gaze], n.shots.map((x) => x.camera.at));
  assert.deepEqual(p1.hands.left, { point_at: [1, 0.7, 0.93 * 1.8], shape: 'point' });
  assert.deepEqual(n.shots[0].poses.Ben, { placement: 0, pose: {} });
});

test('hands: relaxed, grip, point and reach, the fingers overriding the shape', () => {
  assert.deepEqual(enginePose({ hands: { left: 'relaxed', right: { grip: 'g' } } }).hands,
    { left: { shape: 'relaxed' }, right: { grip: { object: 'g', height: 0.45 }, shape: 'hold-glass' } });
  assert.deepEqual(enginePose({ hands: { left: { point: [1, -2, 1.5] }, right: { reach: [-0.2, -0.4, 1.1] } } }).hands,
    { left: { point_at: [1, -2, 1.5], shape: 'point' }, right: { reach: [-0.2, -0.4, 1.1], shape: 'relaxed' } });
  assert.deepEqual(enginePose({ hands: { left: 'relaxed', right: { point: 'camera' } }, fingers: { left: 'fist', right: 'open' } }).hands,
    { left: { shape: 'fist' }, right: { point_at: [0, -3, 1], shape: 'open' } });
  assert.deepEqual(enginePose({ hands: { left: { reach: [0.2, -0.4, 1.1] } }, fingers: { left: 'point' } }).hands,
    { left: { reach: [0.2, -0.4, 1.1], shape: 'point' } });
  // No hand given: the preset's (seiza rests them on the thighs), else the engine's hanging arm.
  const seiza = enginePose({ preset: 'seiza', fingers: { left: 'fist' } }).hands;
  assert.deepEqual(seiza.left, { reach: [0.13, -0.14, 0.33], palm: [0, 0, -1], fingers: [0.1, -1, -0.2], shape: 'fist' });
  assert.equal(seiza.right.shape, 'relaxed');
  assert.deepEqual(enginePose({ fingers: { right: 'open' } }).hands, { right: { shape: 'open' } });
  assert.equal('hands' in enginePose({}), false);
});

test("a shot's pose override merges hands and fingers by side", () => {
  const s = solo({ pose: { look_at: 'camera', hands: { right: { grip: 'g' } } } }, [GLASS]);
  const cam = { at: [0, -3, 1], look_at: [0, 0, 1] };
  s.shots = [
    { id: 'A', camera: cam, moves: { p: { pose: { hands: { left: { point: 'camera' } } } } } },
    { id: 'B', camera: cam, moves: { p: { pose: { hands: { right: 'relaxed' } } } } },
  ];
  assert.deepEqual(validate(s), []);
  const [a, b] = normalize(s, { mpfb: true }).shots.map((x) => x.poses.p.pose);
  assert.deepEqual(a.hands, { right: { grip: { object: 'g', height: 0.45 }, shape: 'hold-glass' }, left: { point_at: [0, -3, 1], shape: 'point' } });
  assert.deepEqual(b.hands, { right: { shape: 'relaxed' } });
  assert.deepEqual([a.look, b.look], [{ at: [0, -3, 1] }, { at: [0, -3, 1] }]);
});

test('without a ready MPFB a person falls back to the mannequin with a warning; rig mannequin never warns', () => {
  const n = normalize(solo({ pose: { look_at: 'camera' } }));
  assert.deepEqual(n.warnings, [FALLBACK('p')]);
  assert.equal(n.elements[0].rig, 'mannequin');
  assert.equal('mpfb' in n.elements[0], false);
  assert.deepEqual(n.shots[0].poses, {});
  const m = normalize(solo({ rig: 'mannequin' }), { mpfb: true });
  assert.deepEqual([m.warnings, m.elements[0].rig, m.shots[0].poses], [[], 'mannequin', {}]);
});

test('--dry-run writes the normalized scene and the Blender command without running it', () => {
  const r = cli(['build', FIXTURE, '--out', 'out', '--dry-run', '--blender', '/nope/blender']);
  assert.equal(r.status, 0, r.stderr);
  const sceneOut = path.join(r.cwd, 'out', 'scene.json');
  assert.equal(r.json.scene, path.join(fs.realpathSync(r.cwd), 'out', 'scene.json'));
  assert.deepEqual(JSON.parse(fs.readFileSync(sceneOut, 'utf8')), normalize(scene()));
  const [bin, ...args] = r.json.command;
  assert.equal(bin, '/nope/blender');
  assert.deepEqual(args.slice(0, 5), ['-b', '--factory-startup', '--python-exit-code', '1', '-P']);
  assert.match(args[5], /previs\.py$/);
  assert.ok(!fs.existsSync(path.join(r.cwd, 'out', 'previs.json')));
});

test('--dry-run defaults the output to generated/previs/<scene id> under the cwd', () => {
  const r = cli(['build', FIXTURE, '--dry-run', '--blender', '/nope/blender']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.json.scene, path.join(fs.realpathSync(r.cwd), 'generated', 'previs', 'pouch-kitchen', 'scene.json'));
});

test('fill.hdri file paths resolve against the scene file and must exist', () => {
  const s = scene();
  s.lighting.fill = { hdri: 'sky/dusk.exr' };
  const f = writeScene(s);
  const r = cli(['build', f, '--out', 'out', '--dry-run', '--blender', '/nope/blender']);
  assert.equal(r.status, 1);
  assert.equal(r.stderr.trim(), `fill.hdri file not found: ${path.join(path.dirname(f), 'sky', 'dusk.exr')}`);
  // A directory by that name is not an HDRI.
  fs.mkdirSync(path.join(path.dirname(f), 'sky', 'dusk.exr'), { recursive: true });
  const dir = cli(['build', f, '--out', 'out', '--dry-run', '--blender', '/nope/blender']);
  assert.equal(dir.status, 1);
  assert.equal(dir.stderr.trim(), `fill.hdri file not found: ${path.join(path.dirname(f), 'sky', 'dusk.exr')}`);
  fs.rmdirSync(path.join(path.dirname(f), 'sky', 'dusk.exr'));
  fs.writeFileSync(path.join(path.dirname(f), 'sky', 'dusk.exr'), '');
  const ok = cli(['build', f, '--out', 'out', '--dry-run', '--blender', '/nope/blender']);
  assert.equal(ok.status, 0, ok.stderr);
  const written = JSON.parse(fs.readFileSync(ok.json.scene, 'utf8'));
  assert.equal(written.lighting.fill.hdri, path.join(path.dirname(f), 'sky', 'dusk.exr'));
});

test('a re-render drops an earlier approval, even when it fails or is a dry run', () => {
  const approved = (dir) => {
    fs.mkdirSync(path.join(dir, 'out'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'out', 'previs.json'), JSON.stringify({ tool: 'blender', shots: [{ id: 'S01' }] }));
    assert.equal(cli(['approve', path.join(dir, 'out'), '--by', 'Jo']).status, 0);
    return dir;
  };
  const failed = cli(['build', FIXTURE, '--out', 'out', '--blender', '/usr/bin/false'], { cwd: approved(tmp()) });
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /^Blender failed \(exit 1\)/);
  assert.ok(!fs.existsSync(path.join(failed.cwd, 'out', 'previs.json')));
  const dry = cli(['build', FIXTURE, '--out', 'out', '--dry-run', '--blender', '/nope/blender'], { cwd: approved(tmp()) });
  assert.equal(dry.status, 0, dry.stderr);
  assert.ok(!fs.existsSync(path.join(dry.cwd, 'out', 'previs.json')));
});

test('a rebuild after approve writes a manifest without approved (fake Blender)', () => {
  const cwd = tmp();
  const s = scene();
  s.sources = ['records/09-camera.v2.md', 'records/07-art.v1.md'];
  s.render = { samples: 8 };
  s.lighting.white_balance = 5000;
  const src = writeScene(s);
  const first = cli(['build', src, '--out', 'out', '--blender', FAKE_BLENDER], { cwd });
  assert.equal(first.status, 0, first.stderr);
  const m = first.json;
  assert.equal(m.id, 'pouch-kitchen');
  assert.deepEqual(m.sources, ['records/09-camera.v2.md', 'records/07-art.v1.md']);
  assert.deepEqual(m.render, { engine: 'cycles', samples: 8, denoise: true });
  assert.deepEqual(m.lighting, {
    key: { azimuth: 50, elevation: 40, strength: 2, kelvin: 5600, softness: 3, rgb: kelvinToRgb(5600) },
    fill: { color: [0.317, 0.317, 0.317], strength: 1 },
    practicals: [],
    exposure: 0,
    white_balance: 5000,
    view_transform: 'Standard',
  });
  assert.deepEqual(m.shots.map(({ id, prompt_id, framing, action, lens }) => ({ id, prompt_id, framing, action, lens })),
    s.shots.map(({ id, prompt_id, framing, action, camera }) => ({ id, prompt_id, framing, action, lens: camera.lens })));
  const ok = cli(['approve', path.join(cwd, 'out'), '--by', 'Jo'], { cwd });
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(ok.json.approved.by, 'Jo');
  const again = cli(['build', src, '--out', 'out', '--blender', FAKE_BLENDER], { cwd });
  assert.equal(again.status, 0, again.stderr);
  assert.equal('approved' in again.json, false);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(cwd, 'out', 'previs.json'), 'utf8')), again.json);
});

test('a build clears approval as soon as the output dir is known, even when the scene is then invalid (fake Blender)', () => {
  const approve = (cwd, dir) => assert.equal(cli(['approve', path.join(cwd, dir), '--by', 'Jo'], { cwd }).status, 0);
  const invalid = scene();
  invalid.shots[0].camera.look_at = 'nobody';
  // --out names the dir.
  const cwd = tmp();
  assert.equal(cli(['build', FIXTURE, '--out', 'out', '--blender', FAKE_BLENDER], { cwd }).status, 0);
  approve(cwd, 'out');
  const r = cli(['build', writeScene(invalid), '--out', 'out', '--blender', FAKE_BLENDER], { cwd });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /^invalid scene: .*look_at/);
  assert.ok(!fs.existsSync(path.join(cwd, 'out', 'previs.json')));
  // Without --out, a valid id names it.
  const def = path.join('generated', 'previs', 'pouch-kitchen');
  assert.equal(cli(['build', FIXTURE, '--blender', FAKE_BLENDER], { cwd }).status, 0);
  approve(cwd, def);
  assert.equal(cli(['build', writeScene(invalid), '--blender', FAKE_BLENDER], { cwd }).status, 1);
  assert.ok(!fs.existsSync(path.join(cwd, def, 'previs.json')));
  // A scene that does not parse, or an invalid id without --out, names no dir: nothing is touched.
  assert.equal(cli(['build', FIXTURE, '--out', 'out', '--blender', FAKE_BLENDER], { cwd }).status, 0);
  approve(cwd, 'out');
  const broken = path.join(tmp(), 'scene.json');
  fs.writeFileSync(broken, '{');
  assert.equal(cli(['build', broken, '--out', 'out'], { cwd }).status, 1);
  assert.equal(JSON.parse(fs.readFileSync(path.join(cwd, 'out', 'previs.json'), 'utf8')).approved.by, 'Jo');
  const prev = path.join(cwd, 'generated', 'previs', 'x', 'previs.json');
  fs.mkdirSync(path.dirname(prev), { recursive: true });
  fs.writeFileSync(prev, '{"approved":{"by":"Jo"}}');
  assert.equal(cli(['build', writeScene({ ...scene(), id: 'x/../x' })], { cwd }).status, 1);
  assert.ok(fs.existsSync(prev));
});

test('the CLI runs when invoked through a symlink', () => {
  const link = path.join(tmp(), 'previs.mjs');
  fs.symlinkSync(SCRIPT, link);
  const r = cli(['build', FIXTURE, '--out', 'out', '--dry-run', '--blender', '/nope/blender'], { script: link });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.json.dry_run, true);
});

test('the manifest gives paths inside the working directory relative to it, others absolute (fake Blender)', () => {
  const cwd = tmp();
  fs.mkdirSync(path.join(cwd, 'generated', 'previs', 'pouch-kitchen'), { recursive: true });
  const src = path.join('generated', 'previs', 'pouch-kitchen', 'source.json');
  fs.copyFileSync(FIXTURE, path.join(cwd, src));
  const r = cli(['build', src, '--blender', FAKE_BLENDER], { cwd });
  assert.equal(r.status, 0, r.stderr);
  const dir = path.join('generated', 'previs', 'pouch-kitchen');
  assert.equal(r.json.source, src);
  assert.equal(r.json.scene, path.join(dir, 'scene.json'));
  assert.equal(r.json.blend, path.join(dir, 'previs.blend'));
  for (const shot of r.json.shots) {
    assert.deepEqual(shot.files, Object.fromEntries(['beauty', 'depth', 'lineart'].map((p) => [p, path.join(dir, shot.id, `${p}.png`)])));
  }
  // A scene file and an output folder outside the working directory stay absolute.
  const away = tmp();
  const o = cli(['build', FIXTURE, '--out', away, '--blender', FAKE_BLENDER], { cwd });
  assert.equal(o.status, 0, o.stderr);
  assert.equal(o.json.source, FIXTURE);
  assert.equal(o.json.scene, path.join(away, 'scene.json'));
  assert.equal(o.json.blend, path.join(away, 'previs.blend'));
  assert.equal(o.json.shots[0].files.beauty, path.join(away, 'S01', 'beauty.png'));
});

test('approve records who approved the render and when', () => {
  const dir = tmp();
  const before = { tool: 'blender', shots: [{ id: 'S01' }] };
  fs.writeFileSync(path.join(dir, 'previs.json'), JSON.stringify(before));
  const r = cli(['approve', dir, '--by', 'Jo']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.json.approved.by, 'Jo');
  assert.equal(new Date(r.json.approved.at).toISOString(), r.json.approved.at);
  assert.deepEqual(r.json, { ...before, approved: r.json.approved });
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'previs.json'), 'utf8')), r.json);
});

test('approve needs a built previs and a name', () => {
  const dir = tmp();
  const r = cli(['approve', dir, '--by', 'Jo']);
  assert.equal(r.status, 1);
  assert.equal(r.stderr.trim(), `no previs.json in ${dir}; run build first`);
  const u = cli(['approve', dir]);
  assert.equal(u.status, 1);
  assert.equal(u.stderr, `${USAGE}\n`);
});

test('approve refuses a previs.json it cannot use, in one line', () => {
  const dir = tmp();
  const file = path.join(dir, 'previs.json');
  fs.writeFileSync(file, '{\n"tool":\nnope}');
  const r = cli(['approve', dir, '--by', 'Jo']);
  assert.equal(r.status, 1);
  assert.equal(r.stderr.split('\n').length, 2, r.stderr);
  assert.ok(r.stderr.startsWith(`cannot read ${file}: `), r.stderr);
  for (const text of ['[1, 2]', 'null', '"approved"']) {
    fs.writeFileSync(file, text);
    const n = cli(['approve', dir, '--by', 'Jo']);
    assert.equal(n.status, 1, text);
    assert.equal(n.stderr, `${file} is not a previs manifest\n`);
    assert.equal(fs.readFileSync(file, 'utf8'), text);
  }
});

test('an unreadable scene exits 1 with one line', () => {
  const f = path.join(tmp(), 'scene.json');
  fs.writeFileSync(f, '{\n"id":\nnope}');
  const r = cli(['build', f, '--dry-run']);
  assert.equal(r.status, 1);
  assert.equal(r.stderr.split('\n').length, 2, r.stderr);
  assert.ok(r.stderr.startsWith(`cannot read ${f}: `), r.stderr);
});

test('an invalid scene exits 1 with one line', () => {
  const s = scene();
  s.shots[0].camera.look_at = 'nobody';
  const r = cli(['build', writeScene(s)]);
  assert.equal(r.status, 1);
  assert.equal(r.stdout, '');
  assert.equal(r.stderr.trim().split('\n').length, 1);
  assert.match(r.stderr, /^invalid scene: .*look_at/);
});

test('missing Blender is a clear error', () => {
  const r = cli(['build', FIXTURE, '--blender', '/nope/blender']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /Blender not found at \/nope\/blender/);
});

test('usage on a bad command, and setup and status take no positional argument', () => {
  for (const args of [['render'], ['setup', 'x'], ['status', 'x'], ['build']]) {
    const r = cli(args);
    assert.equal(r.status, 1, args.join(' '));
    assert.equal(r.stderr, `${USAGE}\n`);
  }
});

// ----------------------------------------------------------------------------------------- the MPFB profile

const FIX = (n) => path.join(import.meta.dirname, 'fixtures', n);
const sha256 = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
// The two pinned files, stood in for by test fixtures; their checksums are computed here, never hard-coded.
const FILES = () => ['mpfb-addon.zip', 'mpfb-assets.zip'].map((n) => ({ name: n, url: pathToFileURL(FIX(n)).href, sha256: sha256(FIX(n)) }));
const MANIFEST = (p) => path.join(p, 'extensions', 'user_default', 'mpfb', 'blender_manifest.toml');
const DATA = (p) => path.join(p, 'extensions', '.user', 'user_default', 'mpfb', 'data');
const ASSETS = ['clothes/female_casualsuit01/female_casualsuit01.mhclo', 'clothes/male_casualsuit02/male_casualsuit02.mhclo',
  'clothes/shoes01/shoes01.mhclo', 'eyebrows/eyebrow001/eyebrow001.mhclo', 'eyelashes/eyelashes01/eyelashes01.mhclo'];
const OWN = [path.join(os.homedir(), 'Library', 'Application Support', 'Blender', '5.2'), path.join(os.homedir(), '.config', 'blender')];
const NO_PROFILE_ENV = Object.fromEntries(Object.keys(profileEnv('/x')).map((k) => [k, undefined]));

// Runs fn with process.env patched (undefined deletes), then restores it.
async function withEnv(vars, fn) {
  const saved = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  const put = (v) => { for (const [k, x] of Object.entries(v)) { if (x === undefined) delete process.env[k]; else process.env[k] = x; } };
  put(vars);
  try { return await fn(); } finally { put(saved); }
}

// One JSON line per fake Blender call; [] when it was never called.
const calls = (log) => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);
const installs = (log) => calls(log).filter((c) => c.argv.includes('install-file'));

// A profile that is ready without setup: the manifest plus the five asset files.
function readyProfile() {
  const p = path.join(tmp(), 'profile');
  fs.mkdirSync(path.dirname(MANIFEST(p)), { recursive: true });
  fs.writeFileSync(MANIFEST(p), `id = "mpfb"\nversion = "${MPFB_VERSION}"\n`);
  for (const f of ASSETS) {
    fs.mkdirSync(path.dirname(path.join(DATA(p), f)), { recursive: true });
    fs.writeFileSync(path.join(DATA(p), f), 'fixture\n');
  }
  return p;
}

test('profileDir: a flag beats OE_BLENDER_PROFILE, which beats ~/.output-engine/blender-mpfb; relative paths resolve', async () => {
  const def = path.join(os.homedir(), '.output-engine', 'blender-mpfb');
  await withEnv({ OE_BLENDER_PROFILE: '/tmp/env-profile' }, () => {
    assert.equal(profileDir('/tmp/flag-profile'), '/tmp/flag-profile');
    assert.equal(profileDir(), '/tmp/env-profile');
    assert.equal(profileDir('rel/profile'), path.resolve('rel/profile'));
  });
  await withEnv({ OE_BLENDER_PROFILE: 'rel/env' }, () => assert.equal(profileDir(), path.resolve('rel/env')));
  await withEnv({ OE_BLENDER_PROFILE: '' }, () => assert.equal(profileDir(), def));
  await withEnv({ OE_BLENDER_PROFILE: undefined }, () => assert.equal(profileDir(), def));
});

test("the user's own Blender profile is refused by status, setup and build, in one line", () => {
  for (const p of [...OWN, path.join(os.homedir(), 'Library', 'Application Support', 'Blender')]) {
    for (const args of [['status'], ['setup'], ['build', FIXTURE, '--dry-run']]) {
      const r = cli([...args, '--profile', p, '--blender', FAKE_BLENDER]);
      assert.equal(r.status, 1, `${args[0]} ${p}`);
      assert.equal(r.stderr, `refusing to use the user's own Blender profile: ${p}\n`);
    }
  }
  // The env variable is checked the same way; a sibling folder is not the profile.
  const env = cli(['status', '--blender', FAKE_BLENDER], { env: { OE_BLENDER_PROFILE: OWN[1] } });
  assert.match(env.stderr, /^refusing to use the user's own Blender profile/);
  // macOS folders are case-insensitive: another spelling is the same folder.
  assert.throws(() => profileDir(path.join(os.homedir(), 'library', 'Application Support', 'BLENDER', '5.2')), /^Error: refusing/);
  assert.throws(() => profileDir(path.join(OWN[1], 'x', '..', '5.2')), /^Error: refusing/);
  assert.equal(profileDir(path.join(os.homedir(), '.config', 'blender-mpfb')), path.join(os.homedir(), '.config', 'blender-mpfb'));
});

test('profileEnv points all five BLENDER_USER_* folders into the profile', () => {
  assert.deepEqual(profileEnv('/p/prof'), {
    BLENDER_USER_RESOURCES: '/p/prof', BLENDER_USER_CONFIG: '/p/prof/config', BLENDER_USER_SCRIPTS: '/p/prof/scripts',
    BLENDER_USER_EXTENSIONS: '/p/prof/extensions', BLENDER_USER_DATAFILES: '/p/prof/datafiles',
  });
});

test('status on an empty profile reports nothing installed, and a missing Blender is not an error (fake Blender)', () => {
  const p = path.join(tmp(), 'profile');
  const r = cli(['status', '--profile', p, '--blender', FAKE_BLENDER]);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.json, {
    blender: { path: FAKE_BLENDER, version: '9.9.9' }, profile: p,
    mpfb: { installed: false, version: null, wanted: '2.0.17' }, assets: false, ready: false,
  });
  assert.equal(fs.existsSync(p), false, 'status creates nothing');
  const none = cli(['status', '--profile', p, '--blender', '/nonexistent']);
  assert.equal(none.status, 0, none.stderr);
  assert.deepEqual(none.json.blender, { path: '/nonexistent', version: null });
  // A ready profile is ready only with a Blender.
  const ready = readyProfile();
  assert.equal(mpfbReady(ready), true);
  assert.equal(status({ profile: ready, blender: FAKE_BLENDER }).ready, true);
  assert.equal(status({ profile: ready, blender: '/nonexistent' }).ready, false);
});

test('setup installs MPFB and the assets from the pinned files, and a second run does nothing (fake Blender)', async () => {
  const p = path.join(tmp(), 'profile');
  const log = path.join(tmp(), 'blender.log');
  const first = await withEnv({ FAKE_BLENDER_LOG: log }, () => setup({ profile: p, blender: FAKE_BLENDER, files: FILES() }));
  assert.deepEqual(first, {
    ...status({ profile: p, blender: FAKE_BLENDER }), downloaded: ['mpfb-addon.zip', 'mpfb-assets.zip'], installed: true, unpacked: true,
  });
  assert.equal(first.ready, true);
  assert.deepEqual(first.mpfb, { installed: true, version: '2.0.17', wanted: '2.0.17' });
  assert.equal(mpfbVersion(p), '2.0.17');
  for (const f of ASSETS) assert.equal(fs.readFileSync(path.join(DATA(p), f), 'utf8'), 'fixture\n', f);
  assert.equal(fs.existsSync(path.join(p, 'mpfb-downloads')), false);
  const [install] = installs(log);
  assert.equal(installs(log).length, 1);
  assert.deepEqual(install.argv, ['--command', 'extension', 'install-file', '-r', 'user_default', '-e', path.join(p, 'mpfb-downloads', 'mpfb-addon.zip')]);
  assert.deepEqual(install.env, profileEnv(p));
  const again = await withEnv({ FAKE_BLENDER_LOG: log }, () => setup({ profile: p, blender: FAKE_BLENDER, files: FILES() }));
  assert.deepEqual([again.downloaded, again.installed, again.unpacked, again.ready], [[], false, false, true]);
  assert.equal(installs(log).length, 1, 'no second install');
  assert.equal(fs.existsSync(path.join(p, 'mpfb-downloads')), false);
});

test('setup refuses a file whose sha256 does not match and keeps nothing of it (fake Blender)', async () => {
  const p = path.join(tmp(), 'profile');
  const files = FILES();
  files[0].sha256 = '0'.repeat(64);
  await assert.rejects(setup({ profile: p, blender: FAKE_BLENDER, files }),
    { message: `sha256 mismatch for mpfb-addon.zip: got ${sha256(FIX('mpfb-addon.zip'))}, want ${'0'.repeat(64)}` });
  assert.deepEqual(fs.readdirSync(path.join(p, 'mpfb-downloads')), []);
  assert.equal(mpfbVersion(p), null);
  assert.equal(fs.existsSync(DATA(p)), false);
});

test('setup reuses a verified zip a failed run left behind', async () => {
  const p = path.join(tmp(), 'profile');
  const files = FILES();
  files[1].sha256 = '0'.repeat(64);
  await assert.rejects(setup({ profile: p, blender: FAKE_BLENDER, files }), /^Error: sha256 mismatch for mpfb-assets\.zip/);
  // The extension went in, and its zip stays for the retry; the bad asset zip does not.
  assert.equal(mpfbVersion(p), '2.0.17');
  assert.deepEqual(fs.readdirSync(path.join(p, 'mpfb-downloads')), ['mpfb-addon.zip']);
  fs.rmSync(path.dirname(MANIFEST(p)), { recursive: true });
  const r = await setup({ profile: p, blender: FAKE_BLENDER, files: FILES() });
  assert.deepEqual([r.downloaded, r.installed, r.unpacked, r.ready], [['mpfb-assets.zip'], true, true, true]);
});

test('setup downloads the asset pack over HTTP and names a failed download (fake Blender)', async () => {
  const srv = await serve((call, res) => {
    if (call.url === '/assets.zip') res.end(fs.readFileSync(FIX('mpfb-assets.zip')));
  });
  try {
    const p = path.join(tmp(), 'profile');
    const files = FILES();
    files[1].url = `${srv.url}/assets.zip`;
    const r = await setup({ profile: p, blender: FAKE_BLENDER, files });
    assert.deepEqual([r.downloaded, r.unpacked, r.assets, r.ready], [['mpfb-addon.zip', 'mpfb-assets.zip'], true, true, true]);
    assert.ok(srv.calls.some((c) => c.url === '/assets.zip'));
    files[1].url = `${srv.url}/missing.zip`;
    await assert.rejects(setup({ profile: path.join(tmp(), 'profile'), blender: FAKE_BLENDER, files }),
      { message: 'download failed for mpfb-assets.zip: HTTP 404' });
  } finally { await srv.close(); }
  const files = FILES();
  files[1].url = `${await deadUrl()}/assets.zip`;
  const p = path.join(tmp(), 'profile');
  await assert.rejects(setup({ profile: p, blender: FAKE_BLENDER, files }), /^Error: download failed for mpfb-assets\.zip: .*ECONNREFUSED/);
  assert.deepEqual(fs.readdirSync(path.join(p, 'mpfb-downloads')), ['mpfb-addon.zip']);
});

test("setup removes only the zips it fetched, never the profile's own downloads or Downloads folder (fake Blender)", async () => {
  const p = path.join(tmp(), 'profile');
  // On a case-sensitive disk these are two folders; on macOS they are one.
  for (const d of ['downloads', 'Downloads']) {
    fs.mkdirSync(path.join(p, d), { recursive: true });
    fs.writeFileSync(path.join(p, d, `${d}.txt`), 'keep\n');
  }
  for (const run of ['first', 'no-op']) {
    const r = await setup({ profile: p, blender: FAKE_BLENDER, files: FILES() });
    assert.equal(r.ready, true, run);
    for (const d of ['downloads', 'Downloads']) assert.equal(fs.readFileSync(path.join(p, d, `${d}.txt`), 'utf8'), 'keep\n', run);
    assert.equal(fs.existsSync(path.join(p, 'mpfb-downloads')), false, run);
  }
});

test('the home folder and every folder above it are refused as the profile', () => {
  const msg = (p) => `refusing to use the home folder or a folder above it as the profile: ${p}`;
  for (const p of [os.homedir(), path.dirname(os.homedir()), '/', os.homedir().toUpperCase()]) {
    assert.throws(() => profileDir(p), { message: msg(p) });
  }
  const r = cli(['setup', '--profile', os.homedir(), '--blender', FAKE_BLENDER]);
  assert.deepEqual([r.status, r.stderr], [1, `${msg(os.homedir())}\n`]);
});

test('setup needs Blender before it downloads anything', async () => {
  const p = path.join(tmp(), 'profile');
  await assert.rejects(setup({ profile: p, blender: '/nonexistent/blender', files: FILES() }),
    { message: 'Blender not found at /nonexistent/blender; pass --blender <path> or set BLENDER' });
  assert.equal(fs.existsSync(path.join(p, 'mpfb-downloads')), false);
  const r = cli(['setup', '--profile', p, '--blender', '/nonexistent/blender']);
  assert.equal(r.status, 1);
  assert.equal(r.stderr, 'Blender not found at /nonexistent/blender; pass --blender <path> or set BLENDER\n');
  assert.equal(fs.existsSync(path.join(p, 'mpfb-downloads')), false);
});

test('setup refuses a profile holding another MPFB version (fake Blender)', async () => {
  const p = path.join(tmp(), 'profile');
  fs.mkdirSync(path.dirname(MANIFEST(p)), { recursive: true });
  fs.writeFileSync(MANIFEST(p), 'schema_version = "1.0.0"\nid = "mpfb"\nversion = "2.0.16"\n');
  assert.equal(mpfbVersion(p), '2.0.16');
  await assert.rejects(setup({ profile: p, blender: FAKE_BLENDER, files: FILES() }),
    { message: `MPFB 2.0.16 is installed in ${p}; remove ${path.dirname(MANIFEST(p))} or use another --profile` });
  assert.equal(fs.existsSync(path.join(p, 'mpfb-downloads')), false);
});

test('build runs Blender with the profile env only when the profile folder exists (fake Blender)', () => {
  const p = path.join(tmp(), 'profile');
  fs.mkdirSync(p);
  const log = path.join(tmp(), 'blender.log');
  const r = cli(['build', FIXTURE, '--out', 'out', '--blender', FAKE_BLENDER, '--profile', p], { env: { FAKE_BLENDER_LOG: log } });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(calls(log).map((c) => c.env), [profileEnv(p)]);
  assert.deepEqual(calls(log)[0].argv.slice(0, 2), ['-b', '--factory-startup']);
  // No folder there: Blender gets this process's env, with no BLENDER_USER_* of ours.
  for (const args of [['--profile', path.join(tmp(), 'nope')], []]) {
    const none = path.join(tmp(), 'blender.log');
    const n = cli(['build', FIXTURE, '--out', 'out', '--blender', FAKE_BLENDER, ...args], { env: { FAKE_BLENDER_LOG: none, ...NO_PROFILE_ENV } });
    assert.equal(n.status, 0, n.stderr);
    assert.deepEqual(calls(none).map((c) => c.env), [{}]);
  }
});

test('--dry-run reports the profile it would use and whether MPFB is ready there', () => {
  const dry = (args) => {
    const r = cli(['build', FIXTURE, '--out', 'out', '--dry-run', '--blender', '/nope/blender', ...args]);
    assert.equal(r.status, 0, r.stderr);
    return [r.json.profile, r.json.mpfb];
  };
  assert.deepEqual(dry([]), [null, false]);
  assert.deepEqual(dry(['--profile', path.join(tmp(), 'nope')]), [null, false]);
  const empty = tmp();
  assert.deepEqual(dry(['--profile', empty]), [empty, false]);
  const ready = readyProfile();
  assert.deepEqual(dry(['--profile', ready]), [ready, true]);
  // One missing asset file, or another version, is not ready.
  fs.rmSync(path.join(DATA(ready), ASSETS[4]));
  assert.deepEqual(dry(['--profile', ready]), [ready, false]);
  const old = readyProfile();
  fs.writeFileSync(MANIFEST(old), 'version = "2.0.16"\n');
  assert.deepEqual(dry(['--profile', old]), [old, false]);
});

test('--dry-run names each person that falls back to the mannequin', () => {
  const none = cli(['build', FIXTURE, '--out', 'out', '--dry-run', '--blender', '/nope/blender']);
  assert.equal(none.status, 0, none.stderr);
  assert.deepEqual(none.json.warnings, [FALLBACK('Isa')]);
  const ready = cli(['build', FIXTURE, '--out', 'out', '--dry-run', '--blender', '/nope/blender', '--profile', readyProfile()]);
  assert.deepEqual(ready.json.warnings, []);
});

test("the manifest records each person, the warnings and each shot's solved look; the pose gate exits 3 (fake Blender)", () => {
  const p = readyProfile();
  const cwd = tmp();
  const r = cli(['build', REFERENCE, '--out', 'out', '--blender', FAKE_BLENDER, '--profile', p], { cwd });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.json.persons, { woman: { rig: 'mpfb', body: { gender: 0, age: 30, height_m: 1.68, weight: 0.5, muscle: 0.5 }, mpfb: '2.0.17' } });
  assert.deepEqual(r.json.warnings, []);
  assert.deepEqual(r.json.shots[0].poses.woman.split.neck, { yaw: 0, pitch: 0, tilt: 0 });
  assert.deepEqual(r.json.shots.map((x) => Object.keys(x.poses)), [['woman'], ['woman'], ['woman']]);
  // The gate: one stderr line naming each hit, exit 3, and no manifest (the build already dropped the old one).
  const gate = cli(['build', REFERENCE, '--out', 'out', '--blender', FAKE_BLENDER, '--profile', p],
    { cwd, env: { FAKE_BLENDER_LIMITS: '["S01 woman: neck rotation 52.0 > 50"]' } });
  assert.equal(gate.status, 3);
  assert.equal(gate.stderr, 'pose limits hit (1): S01 woman: neck rotation 52.0 > 50\n');
  assert.equal(gate.stdout, '');
  assert.equal(fs.existsSync(path.join(cwd, 'out', 'previs.json')), false);
  const two = cli(['build', REFERENCE, '--out', 'out', '--blender', FAKE_BLENDER, '--profile', p],
    { cwd, env: { FAKE_BLENDER_LIMITS: '["S01 woman: a", "S02 woman: b"]' } });
  assert.deepEqual([two.status, two.stderr], [3, 'pose limits hit (2): S01 woman: a; S02 woman: b\n']);
  // A fallback is named in the manifest, and its person has no MPFB version and no poses.
  const fb = cli(['build', REFERENCE, '--out', 'out', '--blender', FAKE_BLENDER]);
  assert.equal(fb.status, 0, fb.stderr);
  assert.deepEqual(fb.json.persons, { woman: { rig: 'mannequin', body: { gender: 0, age: 30, height_m: 1.68, weight: 0.5, muscle: 0.5 } } });
  assert.deepEqual(fb.json.warnings, [FALLBACK('woman')]);
  assert.deepEqual(fb.json.shots[0].poses, {});
});

// OE_SKIP_BLENDER=1 skips every real-Blender test without starting Blender, even where Blender is installed.
const BLENDER = findBlender();
const hasBlender = !process.env.OE_SKIP_BLENDER && spawnSync(BLENDER, ['-b', '--version'], { encoding: 'utf8', timeout: 120_000 }).status === 0;

test('renders three passes per shot with Blender', { skip: !hasBlender && 'no Blender, or OE_SKIP_BLENDER set', timeout: BLENDER_MS }, () => {
  const s = scene();
  s.resolution = [192, 108];
  s.elements.find((e) => e.name === 'Isa').rig = 'mannequin';
  // A design element named floor must not be mistaken for the internal floor plane.
  s.elements.push({ name: 'floor', kind: 'set', size: [3, 2, 0.01], at: [0, 0, 0] });
  const r = cli(['build', writeScene(s), '--out', 'previs']);
  assert.equal(r.status, 0, r.stderr);
  const m = r.json;
  assert.equal(m.tool, 'blender');
  assert.deepEqual(m.shots.map((x) => x.id), ['S01', 'S02', 'S03']);
  for (const shot of m.shots) {
    assert.ok(shot.depth_range[0] < shot.depth_range[1]);
    // The 40 m floor plane is left out of the depth range; the set ends within 10 m of every camera.
    assert.ok(shot.depth_range[1] < 10, `${shot.id} depth range ${shot.depth_range}`);
    for (const pass of ['beauty', 'depth', 'lineart']) {
      const f = shot.files[pass];
      assert.equal(f, path.join('previs', shot.id, `${pass}.png`));
      const png = fs.readFileSync(path.join(r.cwd, f));
      assert.equal(png.subarray(1, 4).toString(), 'PNG');
      assert.equal(png.readUInt32BE(16), 192);
      assert.equal(png.readUInt32BE(20), 108);
    }
  }
  assert.equal(m.blend, path.join('previs', 'previs.blend'));
  assert.ok(fs.statSync(path.join(r.cwd, m.blend)).size > 0);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(r.cwd, 'previs', 'previs.json'), 'utf8')), m);
});

test('renders a lit Cycles scene: window, HDRI fill, area practical, glass with liquid', { skip: !hasBlender && 'no Blender, or OE_SKIP_BLENDER set', timeout: BLENDER_MS }, () => {
  const s = {
    id: 'lit',
    resolution: [320, 180],
    sources: ['records/09-camera.v2.md'],
    render: { engine: 'cycles', samples: 4 },
    lighting: {
      key: { azimuth: 270, elevation: 30, strength: 4, kelvin: 5600, softness: 2 },
      window: { in: 'side_wall', at: [-2.5, 0.2, 1.6], size: [0.6, 1.2, 1.2] },
      fill: { hdri: 'interior', strength: 0.5 },
      practicals: [{ type: 'area', at: [1.5, -1.5, 2.2], look_at: 'woman', power: 40, size: 0.6, kelvin: 3200 }],
      white_balance: 5600,
      view_transform: 'AgX',
    },
    elements: [
      { name: 'side_wall', kind: 'set', shape: 'box', size: [0.15, 4, 2.8], at: [-2.5, 0, 0] },
      { name: 'counter', kind: 'set', size: [1.6, 0.6, 0.92], at: [0, 0, 0] },
      { name: 'drink', kind: 'product', shape: 'cylinder', size: [0.09, 0.09, 0.17], at: [-0.3, -0.05, 0.92],
        material: 'glass', liquid: { color: [0.98, 0.84, 0.25], level: 1 } },
      { name: 'woman', kind: 'person', rig: 'mannequin', body: { height_m: 1.68 }, at: [0, 0.6, 0] },
    ],
    shots: [{ id: 'S01', camera: { at: [0, -3, 1.4], look_at: [0, 0.3, 1.1], lens: 32 } }],
  };
  const cwd = tmp();
  // A stale approval from an earlier render must not survive a rebuild.
  fs.mkdirSync(path.join(cwd, 'generated', 'previs', 'lit'), { recursive: true });
  fs.writeFileSync(path.join(cwd, 'generated', 'previs', 'lit', 'previs.json'), JSON.stringify({ approved: { by: 'Jo', at: 'then' } }));
  const r = cli(['build', writeScene(s)], { cwd });
  assert.equal(r.status, 0, r.stderr);
  const onDisk = JSON.parse(fs.readFileSync(path.join(cwd, 'generated', 'previs', 'lit', 'previs.json'), 'utf8'));
  assert.deepEqual(onDisk, r.json);
  assert.equal('approved' in onDisk, false);
  assert.deepEqual(onDisk.render, { engine: 'cycles', samples: 4, denoise: true });
  assert.equal(onDisk.lighting.fill.hdri, 'interior');
  assert.equal(onDisk.lighting.window.in, 'side_wall');
  assert.deepEqual(onDisk.sources, ['records/09-camera.v2.md']);
  // Cycles renders on the GPU (Metal on a Mac) unless there is none, which the manifest then says.
  const cpu = 'Cycles: no Metal, OptiX or CUDA GPU; rendered on the CPU';
  assert.ok([0, 1].includes(onDisk.warnings.length) && onDisk.warnings.every((w) => w === cpu), String(onDisk.warnings));
  for (const shot of onDisk.shots) {
    for (const pass of ['beauty', 'depth', 'lineart']) {
      assert.ok(fs.statSync(path.join(cwd, shot.files[pass])).size > 0, `${shot.id} ${pass}`);
      assert.equal(fs.readFileSync(path.join(cwd, shot.files[pass])).readUInt32BE(16), 320);
    }
  }
  // Moved elsewhere, previs.blend still finds its HDRI; a full glass keeps its liquid 5 mm under the rim.
  const moved = path.join(cwd, 'lit-take-1'); // a different depth, so a '//..' relative path would break
  fs.renameSync(path.join(cwd, 'generated', 'previs', 'lit'), moved);
  const expr = [
    'import bpy, json, os',
    "img = next(i for i in bpy.data.images if i.source == 'FILE')",
    "mat = lambda n: next(o for o in bpy.data.objects if o.active_material and o.active_material.name == n)",
    "g, l = mat('glass'), mat('liquid_drink')",
    'sc = bpy.context.scene',
    "print('CHECK ' + json.dumps({'hdri': img.filepath, 'found': os.path.isfile(bpy.path.abspath(img.filepath)),"
      + " 'gap': (g.location.z + g.scale.z) - (l.location.z + l.scale.z), 'lift': g.location.z - g.scale.z, 'device': sc.cycles.device,"
      + " 'gpu_denoise': sc.cycles.denoising_use_gpu, 'persistent': sc.render.use_persistent_data,"
      + " 'color_mode': sc.render.image_settings.color_mode}))",
  ].join('\n');
  const b = spawnSync(BLENDER, ['-b', '--factory-startup', path.join(moved, 'previs.blend'), '--python-exit-code', '1', '--python-expr', expr], { encoding: 'utf8', timeout: 120_000 });
  assert.equal(b.status, 0, b.stderr);
  const check = JSON.parse(b.stdout.split('\n').find((l) => l.startsWith('CHECK ')).slice(6));
  assert.ok(path.isAbsolute(check.hdri) && !check.hdri.startsWith('//'), check.hdri);
  assert.equal(check.found, true, check.hdri);
  assert.ok(check.gap >= 0.005 - 1e-6, `liquid top ${check.gap} m under the rim`);
  // A glass stands 0.1 mm proud of its base, so its bottom never shares a plane with the counter top.
  assert.ok(Math.abs(check.lift - 0.0001) < 1e-6, `glass bottom ${check.lift} m above its base`);
  // The render speed settings that keep the look.
  assert.equal(check.device, onDisk.warnings.includes(cpu) ? 'CPU' : 'GPU');
  // Apple silicon has Metal; a macOS VM may list no Metal device, and then the CPU path above is right.
  const vm = spawnSync('sysctl', ['-n', 'kern.hv_vmm_present'], { encoding: 'utf8' }).stdout?.trim() === '1';
  if (process.platform === 'darwin' && process.arch === 'arm64' && !vm) assert.equal(check.device, 'GPU', 'Apple silicon has Metal');
  assert.deepEqual([check.gpu_denoise, check.persistent], [true, true]);
  // The line-art and depth passes save greyscale; previs.blend itself renders in colour.
  assert.equal(check.color_mode, 'RGB');
});

// The MPFB tests run against the profile OE_BLENDER_PROFILE names (or the default one) once setup has filled it.
const MPFB_PROFILE = profileDir();
const hasMpfb = hasBlender && mpfbReady(MPFB_PROFILE);
const mpfbScene = (pose) => ({
  id: 'mpfb', resolution: [256, 144], render: { engine: 'cycles', samples: 4 },
  elements: [
    { name: 'counter', kind: 'set', size: [1.6, 0.6, 0.92], at: [0, 0, 0] },
    { name: 'drink', kind: 'product', shape: 'cylinder', size: [0.09, 0.09, 0.17], at: [-0.3, 0.1, 0.92], material: 'glass' },
    { name: 'woman', kind: 'person', at: [0, 0.45, 0], body: { gender: 0, age: 30, height_m: 1.68 },
      outfit: { top: [0.12, 0.28, 0.62], bottom: [0.9, 0.88, 0.84] }, pose },
  ],
  shots: [{ id: 'S01', camera: { at: [0, -2.4, 1.4], look_at: [0, 0.3, 1.1], lens: 40 } }],
});

test('poses an MPFB woman holding a glass inside the look caps, and renders her (Blender + MPFB)',
  { skip: !hasMpfb && 'no Blender (or OE_SKIP_BLENDER set), or MPFB not set up (previs.mjs setup)', timeout: BLENDER_MS }, () => {
    const r = cli(['build', writeScene(mpfbScene({ look_at: 'drink', hands: { right: { grip: 'drink' } } })), '--out', 'out'],
      { env: { OE_BLENDER_PROFILE: MPFB_PROFILE } });
    assert.equal(r.status, 0, r.stderr);
    const m = r.json;
    assert.equal(m.persons.woman.rig, 'mpfb');
    assert.deepEqual(m.warnings.filter((w) => !w.startsWith('Cycles:')), []);
    const { neck } = m.shots[0].poses.woman.split;
    assert.ok(Math.abs(neck.yaw) <= 50.5 && Math.abs(neck.pitch) <= 30.5, JSON.stringify(neck));
    for (const pass of ['beauty', 'depth', 'lineart']) {
      const png = fs.readFileSync(path.join(r.cwd, m.shots[0].files[pass]));
      assert.equal(png.subarray(1, 4).toString(), 'PNG', pass);
      assert.equal(png.readUInt32BE(16), 256, pass);
    }
  });

test('a look far behind the shoulder turns the whole body, and the split records that turn (Blender + MPFB)',
  { skip: !hasMpfb && 'no Blender (or OE_SKIP_BLENDER set), or MPFB not set up (previs.mjs setup)', timeout: BLENDER_MS }, () => {
    // Behind her right shoulder: past neck + chest + eyes, the pelvis turns its 30 over the feet and the feet re-plant.
    const r = cli(['build', writeScene(mpfbScene({ look_at: [-0.6, 2.4, 1.5] })), '--out', 'out'],
      { env: { OE_BLENDER_PROFILE: MPFB_PROFILE } });
    assert.equal(r.status, 0, r.stderr);
    const { split, notes } = r.json.shots[0].poses.woman;
    const turn = notes.join(' ').match(/the whole body turns (-?[\d.]+) deg/);
    assert.ok(turn, JSON.stringify(notes));
    assert.ok(Number(turn[1]) < -30, turn[1]);
    assert.equal(split.body_turn, Number(turn[1]));
    assert.ok(Math.abs(split.neck.yaw) <= 50.5, JSON.stringify(split.neck));
  });

test('the pose gate fails a build whose pose passes a joint limit, before any render (Blender + MPFB)',
  { skip: !hasMpfb && 'no Blender (or OE_SKIP_BLENDER set), or MPFB not set up (previs.mjs setup)', timeout: BLENDER_MS }, () => {
    const r = cli(['build', writeScene(mpfbScene({ hands: { right: { point: [0, 2.5, 1.5] } } })), '--out', 'out'],
      { env: { OE_BLENDER_PROFILE: MPFB_PROFILE } });
    assert.equal(r.status, 3, r.stderr);
    assert.match(r.stderr, /^pose limits hit \(\d+\): S01 woman: /);
    assert.equal(r.stderr.split('\n').length, 2, r.stderr);
    assert.equal(fs.existsSync(path.join(r.cwd, 'out', 'previs.json')), false);
    assert.equal(fs.existsSync(path.join(r.cwd, 'out', 'S01', 'beauty.png')), false);
  });

test('validate accepts .glb/.gltf model on product/set elements, rejects on person or window wall, and build resolves relative paths', () => {
  const s = scene();
  const prod = s.elements.find((e) => e.kind === 'product');
  prod.model = 'models/bottle.glb';
  assert.deepEqual(validate(s), []);

  bad((x) => { x.elements.find((e) => e.kind === 'person').model = 'a.glb'; }, /model applies to set and product elements/);
  bad((x) => { x.elements.find((e) => e.kind === 'product').model = 'a.obj'; }, /model must be a \.glb or \.gltf file path/);
  bad((x) => {
    const wall = x.elements.find((e) => e.kind === 'set');
    wall.model = 'wall.glb';
    x.lighting = { window: { in: wall.name, at: [0, 0, 1], size: [1, 0.2, 1] } };
  }, /lighting\.window\.in must name a set element with shape box/);

  // Dry-run resolves relative model path next to scene.json and fails when missing
  const dir = tmp();
  const glb = path.join(dir, 'models', 'bottle.glb');
  fs.mkdirSync(path.dirname(glb), { recursive: true });
  fs.writeFileSync(glb, 'fake-glb');
  const sp = path.join(dir, 'scene.json');
  fs.writeFileSync(sp, JSON.stringify(s));
  const ok = cli(['build', sp, '--out', path.join(dir, 'out'), '--dry-run']);
  assert.equal(ok.status, 0, ok.stderr);
  const written = JSON.parse(fs.readFileSync(path.join(dir, 'out', 'scene.json'), 'utf8'));
  assert.equal(written.elements.find((e) => e.kind === 'product').model, glb);

  fs.rmSync(glb);
  const missing = cli(['build', sp, '--out', path.join(dir, 'out2'), '--dry-run']);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /model file not found/);
});
