import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';

// The demo-video workspace tools (skills/demo-video/_tools): deterministic checks only, no browser,
// no ffmpeg (the media checks skip themselves only by failing; they are exercised on a real run).
const SKILL = path.join(import.meta.dirname, '..', 'skills', 'demo-video');
const CHECK = path.join(SKILL, '_tools', 'check.mjs');
const LINKS = path.join(SKILL, '_tools', 'links.mjs');
const run = (script, args) => {
  const r = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });
  let json = null;
  try { json = JSON.parse(r.stdout); } catch {}
  return { status: r.status, json, stderr: r.stderr };
};
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'oe-demo-video-'));

const concept = () => ({
  slug: 'test-reveal', org: 'example-brand', project: 'lisbon-spring-2027', made: '2026-12-21',
  format: { aspect: '9:16', width: 1080, height: 1920, fps: 30 },
  duration_s: 12,
  hook: { start: 0, end: 3, type: 'text-card', line: 'I let a coin pick my next vacation.', delivery: 'Kinetic title card' },
  screen_beats: [
    { id: 'logo', start: 3, end: 5.4, title: 'Logo build', on_screen_text: ['Example Brand'], motion: 'draws in', assets: [] },
    { id: 'idea', start: 5.4, end: 7.8, title: 'Idea line', on_screen_text: ['Good trips,', 'simply planned.'], motion: 'fades up', assets: [] },
    { id: 'color', start: 7.8, end: 9.9, title: 'Colour card', on_screen_text: ['Coral Pink'], motion: 'fills', assets: [] },
    { id: 'end', start: 9.9, end: 12, title: 'End card', on_screen_text: ['Example Brand', 'travel.example.com'], motion: 'hold', assets: [] },
  ],
  plate: { device: 'laptop', setting: 'warm dim room, laptop on a book, lamp glow', screen_aspect: '16:10', source: 'generated' },
  audio: { kind: 'licensed-music', title: 'Bed', source: 'local', licence: 'test only', cost_usd: 0 },
  end_card: { line: 'Good trips, simply planned.', cta: 'Check dates', url: 'travel.example.com' },
  paid_calls_estimate_usd: 0.2,
});

test('demo-video: the shipped workspace links resolve', () => {
  const r = run(LINKS, []);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.json.ok, true);
  assert.ok(r.json.links > 10);
});

test('demo-video: a valid concept passes; the template with TODO placeholders fails', () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'concept.json'), JSON.stringify(concept()));
  const ok = run(CHECK, ['concept', dir]);
  assert.equal(ok.status, 0, JSON.stringify(ok.json));
  assert.equal(ok.json.ok, true);
  const todo = { ...concept(), hook: { ...concept().hook, line: 'TODO one approved hook line' } };
  fs.writeFileSync(path.join(dir, 'concept.json'), JSON.stringify(todo));
  const bad = run(CHECK, ['concept', dir]);
  assert.equal(bad.status, 1);
  assert.ok(bad.json.errors.some((e) => /placeholder text/.test(e)));
});

test('demo-video: concept catches a long hook, a beat gap and unreadable text', () => {
  const dir = tmp();
  const c = concept();
  c.hook.end = 5;
  c.screen_beats[1].start = 6;
  c.screen_beats[1].on_screen_text = ['This line is far too long for a single beat to read comfortably in two seconds'];
  fs.writeFileSync(path.join(dir, 'concept.json'), JSON.stringify(c));
  const r = run(CHECK, ['concept', dir]);
  assert.equal(r.status, 1);
  const errs = r.json.errors.join('\n');
  assert.match(errs, /hook\.end 5 s is outside/);
  assert.match(errs, /does not meet the previous beat end/);
  assert.match(errs, /words/);
  assert.match(errs, /needs .* s to read/);
});

test('demo-video: scene catches a quad outside the plate and camera drift over 3%', () => {
  const dir = tmp();
  const c = concept();
  const cdir = path.join(dir, '01_concept', 'output'); fs.mkdirSync(cdir, { recursive: true });
  fs.writeFileSync(path.join(cdir, 'concept.json'), JSON.stringify(c));
  const sout = path.join(dir, '02_scene_plate', 'output'); fs.mkdirSync(sout, { recursive: true });
  // 24-byte PNG header is enough for the size reader (no pixels needed for this check)
  const png = Buffer.alloc(24); Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(png, 0);
  png.writeUInt32BE(1080, 16); png.writeUInt32BE(1920, 20);
  fs.writeFileSync(path.join(sout, 'plate.png'), png);
  fs.writeFileSync(path.join(sout, 'quad-overlay.png'), png);
  const scene = {
    plate: 'plate.png', width: 1080, height: 1920,
    source: { kind: 'generated', prompt: 'warm dim room at night, an open laptop on a book, the screen is dark and blank, warm lamp light from frame left', model: 'x', cost_usd: 0.14, licence: 'test' },
    screen_quad: [[260, 430], [820, 430], [820, 780], [260, 780]],
    camera: { move: 'push', start_scale: 1.0, end_scale: 1.03, start_offset: [0, 0], end_offset: [0, 0] },
    screen_segment: { start: 3, end: 12 },
  };
  fs.writeFileSync(path.join(sout, 'scene.json'), JSON.stringify(scene));
  const ok = run(CHECK, ['scene', sout]);
  assert.equal(ok.status, 0, JSON.stringify(ok.json));
  scene.screen_quad[2] = [1200, 780];
  scene.camera.end_scale = 1.08;
  fs.writeFileSync(path.join(sout, 'scene.json'), JSON.stringify(scene));
  const bad = run(CHECK, ['scene', sout]);
  assert.equal(bad.status, 1);
  const errs = bad.json.errors.join('\n');
  assert.match(errs, /corner outside the plate/);
  assert.match(errs, /exceeds 1\.03/);
});
