// Cast at org level: sheets under <org>/cast/{characters,props,settings}/ shared by every project of the org,
// with the old per-project characters/ assets/ settings/ still read (and a project sheet shadowing an org one).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { castSheets, findCastRoot, findOrgRoot, resolveCastDir } from '../lib/common.mjs';
import { project, run } from './_helpers.mjs';

const FLOW = 'flow-bridge/scripts/flow.mjs', CAST = 'character-creation/scripts/cast.mjs';
const URL_ = 'https://labs.google/fx/tools/flow/project/abc123';
const FAKE = path.join(import.meta.dirname, 'fixtures', 'fake-gflow.mjs');
const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'oe-cast-')));
const put = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
const sheet = (base, slug, md, { status = 'locked', body = '', refs = {} } = {}) => {
  put(path.join(base, slug, md), `---\nname: ${slug}\nslug: ${slug}\nstatus: ${status}\n---\n\n# ${slug}\n\n${body}\n`);
  for (const [f, data] of Object.entries(refs)) put(path.join(base, slug, 'refs', f), data);
};
// an add-org org: <repo>/output-engine/{workspace.json, cast/, projects/<p>/engine.json}
const orgProject = (name = 'spring') => {
  const org = path.join(tmp(), 'output-engine'), dir = path.join(org, 'projects', name);
  put(path.join(org, 'workspace.json'), JSON.stringify({ name: 'Example Brand', slug: 'example-brand' }));
  put(path.join(dir, 'engine.json'), JSON.stringify({ name: 'Spring', slug: name }));
  return { org, dir };
};

test('findOrgRoot: an add-org org, a bare output-engine/projects/<p>, a classic org with brand-kit/, and none', () => {
  const a = orgProject();
  assert.equal(findOrgRoot(a.dir), a.org);
  assert.equal(findCastRoot(a.dir), path.join(a.org, 'cast'));
  // from a subfolder of the project too (engine.json is found first)
  fs.mkdirSync(path.join(a.dir, 'records'));
  assert.equal(findOrgRoot(path.join(a.dir, 'records')), a.org);

  const bare = path.join(tmp(), 'output-engine'), p = path.join(bare, 'projects', 'x');
  put(path.join(p, 'engine.json'), '{}');
  assert.equal(findOrgRoot(p), bare);

  const classic = path.join(tmp(), 'Example Brand'), camp = path.join(classic, 'summer');
  fs.mkdirSync(path.join(classic, 'brand-kit'), { recursive: true });
  put(path.join(camp, 'engine.json'), '{}');
  assert.equal(findOrgRoot(camp), classic);

  const lone = project();
  assert.equal(findOrgRoot(lone), null);
  assert.equal(findCastRoot(lone), null);
});

test('resolveCastDir: new sheets go to the org cast, an old project sheet stays where it is, no org means the project', () => {
  const { org, dir } = orgProject();
  let r = resolveCastDir('characters', { start: dir, slug: 'nora' });
  assert.deepEqual(r, { kind: 'characters', scope: 'org', base: path.join(org, 'cast', 'characters'),
    dir: path.join(org, 'cast', 'characters', 'nora'), sheet: path.join(org, 'cast', 'characters', 'nora', 'character.md'), exists: false });
  sheet(path.join(org, 'cast', 'characters'), 'nora', 'character.md');
  assert.equal(resolveCastDir('characters', { start: dir, slug: 'nora' }).exists, true);
  // a legacy campaign sheet with the same slug wins (backwards compatible)
  sheet(path.join(dir, 'characters'), 'nora', 'character.md');
  r = resolveCastDir('characters', { start: dir, slug: 'nora' });
  assert.equal(r.scope, 'project');
  assert.equal(r.sheet, path.join(dir, 'characters', 'nora', 'character.md'));

  // props: asset.md, legacy folder assets/; the old names are accepted
  for (const k of ['props', 'assets', 'prop']) {
    r = resolveCastDir(k, { start: dir, slug: 'soda' });
    assert.equal(r.kind, 'props');
    assert.equal(r.sheet, path.join(org, 'cast', 'props', 'soda', 'asset.md'));
  }
  sheet(path.join(dir, 'assets'), 'can', 'asset.md');
  assert.equal(resolveCastDir('props', { start: dir, slug: 'can' }).sheet, path.join(dir, 'assets', 'can', 'asset.md'));
  assert.equal(resolveCastDir('settings', { start: dir, slug: 'pier' }).sheet, path.join(org, 'cast', 'settings', 'pier', 'setting.md'));

  const lone = project();
  r = resolveCastDir('settings', { start: lone, slug: 'diner' });
  assert.equal(r.scope, 'project');
  assert.equal(r.sheet, path.join(lone, 'settings', 'diner', 'setting.md'));
  assert.throws(() => resolveCastDir('vehicles', { start: lone }), /characters, props or settings/);
  assert.throws(() => resolveCastDir('characters', { start: lone, slug: '../x' }), /cast slug/);
});

test('castSheets lists the project sheets and the org sheets; a project sheet shadows the org one with its slug', () => {
  const { org, dir } = orgProject();
  sheet(path.join(org, 'cast', 'characters'), 'nora', 'character.md');
  sheet(path.join(org, 'cast', 'characters'), 'lou', 'character.md');
  sheet(path.join(org, 'cast', 'props'), 'soda', 'asset.md');
  sheet(path.join(org, 'cast', 'settings'), 'pier', 'setting.md');
  sheet(path.join(dir, 'characters'), 'lou', 'character.md');
  sheet(path.join(dir, 'assets'), 'can', 'asset.md');
  fs.mkdirSync(path.join(org, 'cast', 'characters', 'no-sheet'), { recursive: true });
  assert.deepEqual(castSheets(dir).map((s) => `${s.kind}/${s.slug}:${s.scope}`),
    ['characters/lou:project', 'characters/nora:org', 'props/can:project', 'props/soda:org', 'settings/pier:org']);
});

test('cast.mjs where and list print the resolved paths and each sheet status', async () => {
  const { org, dir } = orgProject();
  sheet(path.join(org, 'cast', 'characters'), 'nora', 'character.md', { status: 'candidate' });
  sheet(path.join(dir, 'settings'), 'diner', 'setting.md');
  let r = await run(CAST, ['where', 'characters', 'nora'], { cwd: dir });
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.json.scope, 'org');
  assert.equal(r.json.exists, true);
  r = await run(CAST, ['where', 'props', 'soda'], { cwd: dir });
  assert.equal(r.json.sheet, path.join(org, 'cast', 'props', 'soda', 'asset.md'));
  r = await run(CAST, ['list'], { cwd: dir });
  assert.equal(r.json.org, org);
  assert.deepEqual(r.json.sheets.map((s) => [s.kind, s.slug, s.scope, s.status]),
    [['characters', 'nora', 'org', 'candidate'], ['settings', 'diner', 'project', 'locked']]);
  r = await run(CAST, ['where', 'vehicles', 'x'], { cwd: dir });
  assert.equal(r.code, 1);
  assert.match(r.stderr, /characters, props or settings/);
});

// an org project with org cast (nora locked, mia blocked, soda locked, pier unlocked) and its own legacy sheet (diner)
const flowOrg = async () => {
  const o = orgProject();
  const cast = path.join(o.org, 'cast');
  sheet(path.join(cast, 'characters'), 'nora', 'character.md', { refs: { 'face-lock.png': 'NORA' } });
  sheet(path.join(cast, 'characters'), 'mia', 'character.md', { refs: { 'face.png': 'MIA' }, body: '- Likeness consent: MISSING — BLOCKER' });
  sheet(path.join(cast, 'props'), 'soda', 'asset.md', { refs: { 'front.webp': 'SODA' } });
  sheet(path.join(cast, 'settings'), 'pier', 'setting.md', { status: 'candidate', refs: { 'wide.png': 'PIER' } });
  sheet(path.join(o.dir, 'settings'), 'diner', 'setting.md', { refs: { 'master.png': 'DINER' } });
  const r = await run(FLOW, ['init', '--url', URL_], { cwd: o.dir });
  assert.equal(r.code, 0, r.stderr);
  return o;
};
const NORA = 'org:cast/characters/nora/refs/face-lock.png', SODA = 'org:cast/props/soda/refs/front.webp';

test('flow.mjs status and pack pick up locked org cast sheets beside the campaign sheets', async () => {
  const { dir } = await flowOrg();
  let r = await run(FLOW, ['status'], { cwd: dir });
  assert.equal(r.code, 0, r.stderr);
  const refs = Object.fromEntries(r.json.refs.map((x) => [x.asset, x]));
  assert.deepEqual(Object.keys(refs).sort(), ['org:cast/characters/mia/refs/face.png', NORA, SODA,
    'org:cast/settings/pier/refs/wide.png', 'settings/diner/refs/master.png'].sort());
  assert.equal(refs[NORA].state, 'unsynced');
  assert.equal(refs[NORA].scope, 'org');
  assert.equal(refs[NORA].handle, '@nora');
  assert.equal(refs[NORA].kind, 'character');
  assert.equal(refs[SODA].kind, 'ingredient');
  assert.equal(refs['org:cast/characters/mia/refs/face.png'].state, 'blocked');
  assert.equal(refs['org:cast/settings/pier/refs/wide.png'].state, 'unlocked');
  assert.equal(refs['settings/diner/refs/master.png'].scope, 'project');
  assert.ok(r.json.sheets.some((s) => s.sheet === 'org:cast/characters/nora/character.md' && s.scope === 'org'));
  assert.deepEqual(r.json.counts, { in_sync: 0, stale: 0, unsynced: 3, unlocked: 1, blocked: 1 });

  r = await run(FLOW, ['pack'], { cwd: dir });
  assert.equal(r.code, 0, r.stderr);
  const m = JSON.parse(fs.readFileSync(r.json.manifest, 'utf8'));
  assert.deepEqual(m.files.map((f) => f.asset).sort(), [NORA, SODA, 'settings/diner/refs/master.png'].sort());
  const nora = m.files.find((f) => f.asset === NORA);
  assert.equal(fs.readFileSync(path.join(r.json.out, nora.file), 'utf8'), 'NORA');
  assert.deepEqual(m.blocked.map((b) => b.asset), ['org:cast/characters/mia/refs/face.png']);

  // the pack marks the org refs synced under their org: keys; a single org ref by key too
  r = await run(FLOW, ['mark-synced', '--from-pack', r.json.manifest], { cwd: dir });
  assert.equal(r.code, 0, r.stderr);
  r = await run(FLOW, ['status'], { cwd: dir });
  assert.equal(r.json.refs.find((x) => x.asset === NORA).state, 'in_sync');
  r = await run(FLOW, ['mark-synced', '--asset', 'org:cast/characters/mia/refs/face.png', '--handle', '@mia', '--kind', 'character'], { cwd: dir });
  assert.equal(r.code, 1);
  assert.match(r.stderr, /blocked/);
});

test('a campaign sheet shadows the org sheet with the same slug in flow.mjs status', async () => {
  const { dir } = await flowOrg();
  sheet(path.join(dir, 'characters'), 'nora', 'character.md', { refs: { 'local.png': 'LOCAL NORA' } });
  const r = await run(FLOW, ['status'], { cwd: dir });
  const nora = r.json.refs.filter((x) => x.slug === 'nora');
  assert.deepEqual(nora.map((x) => [x.asset, x.scope]), [['characters/nora/refs/local.png', 'project']]);
});

test('flow.mjs sync uploads org cast refs through gflow and gen --dry-run takes an org @handle', async () => {
  const { dir } = await flowOrg();
  const log = path.join(tmp(), 'calls.jsonl'), env = { OE_GFLOW_BIN: FAKE, FAKE_GFLOW_LOG: log };
  let r = await run(FLOW, ['sync'], { cwd: dir, env });
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(r.json.synced.map((s) => s.asset).sort(), [NORA, SODA, 'settings/diner/refs/master.png'].sort());
  const flow = JSON.parse(fs.readFileSync(path.join(dir, 'flow.json'), 'utf8'));
  assert.ok(flow.synced_assets[NORA].media_id);
  const ups = fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((c) => c[1] === 'upload');
  assert.ok(ups.some((c) => c.at(-1).endsWith(path.join('cast', 'characters', 'nora', 'refs', 'face-lock.png'))));
  r = await run(FLOW, ['gen', '--kind', 'image', '--model', 'nano2', '--prompt', 'Nora on the pier @nora', '--ref', '@nora', '--dry-run'], { cwd: dir, env });
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.json.dry_run, true);
  assert.ok(r.json.gflow.includes(flow.synced_assets[NORA].media_id));
  r = await run(FLOW, ['gen', '--kind', 'image', '--model', 'nano2', '--prompt', 'x', '--ref', '@mia', '--dry-run'], { cwd: dir, env });
  assert.equal(r.code, 1);
  assert.match(r.stderr, /blocked/);
});
