import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { project, run } from './_helpers.mjs';

const SCRIPT = 'flow-bridge/scripts/flow.mjs';
const URL_ = 'https://labs.google/fx/tools/flow/project/abc123';
const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

const sheet = (dir, folder, slug, md, { status = 'locked', body = '', refs = {} } = {}) => {
  const d = path.join(dir, folder, slug);
  fs.mkdirSync(path.join(d, 'refs'), { recursive: true });
  fs.writeFileSync(path.join(d, md), `---\nname: ${slug}\nslug: ${slug}\nstatus: ${status}\n---\n\n# ${slug}\n\n${body}\n`);
  for (const [f, data] of Object.entries(refs)) fs.writeFileSync(path.join(d, 'refs', f), data);
};

// a campaign: nora locked and clean, mia blocked on consent, diner unlocked, soda locked with a sidecar,
// can blocked with no approved references, and the template's own {{…}} blocker option (not a blocker)
const campaign = () => {
  const dir = project({ name: 'Two Drinks' });
  sheet(dir, 'characters', 'nora', 'character.md', { refs: { 'face-lock.png': 'NORA', 'face-lock.png.json': '{}' },
    body: '- Likeness consent: {{recorded — where | not needed (fictional) | MISSING — BLOCKER}}\n- Likeness consent: not needed (fictional)' });
  sheet(dir, 'characters', 'mia', 'character.md', { refs: { 'face.png': 'MIA' }, body: '- Likeness consent: MISSING — BLOCKER' });
  sheet(dir, 'settings', 'diner', 'setting.md', { status: 'candidate', refs: { 'Master Wide.JPG': 'DINER' } });
  sheet(dir, 'assets', 'soda', 'asset.md', { refs: { 'front.webp': 'SODA', 'notes.txt': 'not an image' } });
  sheet(dir, 'assets', 'can', 'asset.md', { refs: { 'can.png': 'CAN' }, body: '- Approved references: NONE UPLOADED' });
  return dir;
};
const init = (cwd) => run(SCRIPT, ['init', '--url', URL_], { cwd });
const flowJson = (dir) => JSON.parse(fs.readFileSync(path.join(dir, 'flow.json'), 'utf8'));
const byAsset = (refs) => Object.fromEntries(refs.map((r) => [r.asset, r]));

test('init writes flow.json with the engine name, keeps synced assets for the same URL and resets them for a new one', async () => {
  const dir = campaign();
  let r = await init(dir);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(flowJson(dir), { project_url: URL_, project_name: 'Two Drinks', synced_assets: {} });
  await run(SCRIPT, ['mark-synced', '--asset', 'characters/nora/refs/face-lock.png', '--handle', '@nora', '--kind', 'character'], { cwd: dir });
  r = await run(SCRIPT, ['init', '--url', URL_, '--name', 'Renamed'], { cwd: dir });
  assert.equal(flowJson(dir).project_name, 'Renamed');
  assert.ok(flowJson(dir).synced_assets['characters/nora/refs/face-lock.png']);
  r = await run(SCRIPT, ['init', '--url', 'https://flow.google/project/other'], { cwd: dir });
  assert.equal(r.json.reset, true);
  assert.deepEqual(flowJson(dir).synced_assets, {});
  assert.equal(flowJson(dir).project_name, 'Renamed');
});

test('init refuses a URL that is not https on flow.google or labs.google', async () => {
  const dir = campaign();
  for (const bad of ['http://labs.google/fx/flow', 'https://evil.com/labs.google', 'https://labs.google.evil.com/x', 'not a url']) {
    const r = await run(SCRIPT, ['init', '--url', bad], { cwd: dir });
    assert.equal(r.code, 1, bad);
    assert.equal(r.stderr.trim().split('\n').length, 1);
  }
  assert.equal(fs.existsSync(path.join(dir, 'flow.json')), false);
});

test('status classifies every ref: blocked, unlocked, unsynced, in_sync and stale', async () => {
  const dir = campaign();
  let r = await run(SCRIPT, ['status'], { cwd: dir });
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.json.flow, null);
  let refs = byAsset(r.json.refs);
  assert.deepEqual(Object.keys(refs).sort(), ['assets/can/refs/can.png', 'assets/soda/refs/front.webp',
    'characters/mia/refs/face.png', 'characters/nora/refs/face-lock.png', 'settings/diner/refs/Master Wide.JPG']);
  assert.equal(refs['characters/mia/refs/face.png'].state, 'blocked');
  assert.equal(refs['assets/can/refs/can.png'].state, 'blocked');
  assert.equal(refs['settings/diner/refs/Master Wide.JPG'].state, 'unlocked');
  assert.equal(refs['characters/nora/refs/face-lock.png'].state, 'unsynced');
  assert.equal(refs['characters/nora/refs/face-lock.png'].sha256, sha('NORA'));
  assert.equal(refs['settings/diner/refs/Master Wide.JPG'].kind, 'scene');
  const mia = r.json.sheets.find((s) => s.slug === 'mia');
  assert.deepEqual(mia.blockers, ['Likeness consent: MISSING — BLOCKER']);
  assert.deepEqual(r.json.sheets.find((s) => s.slug === 'nora').blockers, []);

  await init(dir);
  await run(SCRIPT, ['mark-synced', '--asset', 'characters/nora/refs/face-lock.png', '--handle', '@nora', '--kind', 'character'], { cwd: dir });
  await run(SCRIPT, ['mark-synced', '--asset', 'assets/soda/refs/front.webp', '--handle', '@soda-can', '--kind', 'ingredient'], { cwd: dir });
  fs.writeFileSync(path.join(dir, 'assets', 'soda', 'refs', 'front.webp'), 'SODA v2');
  r = await run(SCRIPT, ['status'], { cwd: dir });
  refs = byAsset(r.json.refs);
  assert.equal(r.json.flow.project_url, URL_);
  assert.equal(refs['characters/nora/refs/face-lock.png'].state, 'in_sync');
  assert.equal(refs['assets/soda/refs/front.webp'].state, 'stale');
  assert.equal(refs['assets/soda/refs/front.webp'].handle, '@soda-can');
  assert.deepEqual(r.json.counts, { in_sync: 1, stale: 1, unsynced: 0, unlocked: 1, blocked: 2 });
});

test('status reads dash variants of the blocker line and CRLF sheets', async () => {
  const dir = project();
  sheet(dir, 'characters', 'a', 'character.md', { refs: { 'a.png': 'A' }, body: '- Voice consent: MISSING -- BLOCKER' });
  sheet(dir, 'characters', 'b', 'character.md', { refs: { 'b.png': 'B' }, body: '- Voice consent: MISSING - BLOCKER' });
  sheet(dir, 'settings', 'c', 'setting.md', { refs: { 'c.png': 'C' }, body: '- Marks: logo — MISSING CLEARANCE — BLOCKER' });
  const crlf = path.join(dir, 'characters', 'a', 'character.md');
  fs.writeFileSync(crlf, fs.readFileSync(crlf, 'utf8').replace(/\n/g, '\r\n'));
  sheet(dir, 'characters', 'd', 'character.md', { refs: { 'd.png': 'D' } });
  fs.writeFileSync(path.join(dir, 'characters', 'd', 'character.md'), '---\r\nslug: d\r\nstatus: locked\r\n---\r\n');
  const r = await run(SCRIPT, ['status'], { cwd: dir });
  assert.equal(r.code, 0, r.stderr);
  const refs = byAsset(r.json.refs);
  for (const a of ['characters/a/refs/a.png', 'characters/b/refs/b.png', 'settings/c/refs/c.png']) assert.equal(refs[a].state, 'blocked', a);
  assert.equal(refs['characters/d/refs/d.png'].state, 'unsynced');
});

test('pack stages ready refs with clean names, never a blocked one, and writes the manifest and checklist', async () => {
  const dir = campaign();
  assert.match((await run(SCRIPT, ['pack'], { cwd: dir })).stderr, /flow\.mjs init/);
  await init(dir);
  const r = await run(SCRIPT, ['pack'], { cwd: dir });
  assert.equal(r.code, 0, r.stderr);
  assert.ok(r.json.out.startsWith(path.join(dir, 'generated', 'flow', 'pack-')));
  assert.deepEqual(fs.readdirSync(r.json.out).sort(),
    ['UPLOAD-CHECKLIST.md', 'asset-soda-front.webp', 'character-nora-face-lock.png', 'manifest.json']);
  assert.equal(fs.readFileSync(path.join(r.json.out, 'character-nora-face-lock.png'), 'utf8'), 'NORA');
  const m = JSON.parse(fs.readFileSync(r.json.manifest, 'utf8'));
  assert.equal(m.flow_project_url, URL_);
  assert.deepEqual(m.files.map((f) => [f.file, f.bucket, f.handle, f.kind]), [
    ['character-nora-face-lock.png', 'Characters', '@nora', 'character'],
    ['asset-soda-front.webp', 'Uploads / Ingredients', '@soda', 'ingredient']]);
  assert.deepEqual(m.blocked.map((b) => b.asset).sort(), ['assets/can/refs/can.png', 'characters/mia/refs/face.png']);
  assert.deepEqual(m.skipped, [{ asset: 'settings/diner/refs/Master Wide.JPG', state: 'unlocked' }]);
  const md = fs.readFileSync(r.json.checklist, 'utf8');
  assert.match(md, /- \[ \] `character-nora-face-lock\.png` → Characters as `@nora`/);
  assert.match(md, /- \[ \] `asset-soda-front\.webp` → Uploads \/ Ingredients as `@soda`/);
  assert.match(md, /## Blocked \(not packed\)\n\n- (assets\/can|characters\/mia)/);
  assert.match(md, /mark-synced --from-pack/);
  // a second pack in the same second gets its own folder
  const again = await run(SCRIPT, ['pack'], { cwd: dir });
  assert.notEqual(again.json.out, r.json.out);
});

test('pack --include-unlocked adds candidates (still no blocked), skips in_sync, and compiles a prompt', async () => {
  const dir = campaign(), out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'oe-flow-')), 'pack');
  await init(dir);
  await run(SCRIPT, ['mark-synced', '--asset', 'characters/nora/refs/face-lock.png', '--handle', '@nora', '--kind', 'character'], { cwd: dir });
  const r = await run(SCRIPT, ['pack', '--out', out, '--include-unlocked', '--prompt', '@nora sips @soda in @diner beside @mia and @ghost'], { cwd: dir });
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.json.out, out);
  assert.deepEqual(fs.readdirSync(out).filter((f) => !f.endsWith('.json') && !f.endsWith('.md')).sort(),
    ['asset-soda-front.webp', 'setting-diner-master-wide.jpg']);
  assert.deepEqual(r.json.skipped, [{ asset: 'characters/nora/refs/face-lock.png', state: 'in_sync' }]);
  assert.deepEqual(r.json.prompt.handles.map((h) => h.handle), ['@nora', '@soda', '@diner']);
  assert.deepEqual(r.json.prompt.unknown, ['@ghost']);
  assert.deepEqual(r.json.prompt.blocked, ['@mia']);
  assert.match(r.json.prompt.text, /References:\n@nora: character \(Characters\)\n@soda: ingredient/);
  assert.match(fs.readFileSync(path.join(out, 'UPLOAD-CHECKLIST.md'), 'utf8'), /## Prompt/);
});

test('mark-synced records sha, handle, kind and UTC time; --from-pack marks a whole pack; bad input refused', async () => {
  const dir = campaign();
  assert.match((await run(SCRIPT, ['mark-synced', '--asset', 'characters/nora/refs/face-lock.png', '--handle', '@nora',
    '--kind', 'character'], { cwd: dir })).stderr, /flow\.mjs init/);
  await init(dir);
  // a Windows-style relative path lands under the same posix key
  let r = await run(SCRIPT, ['mark-synced', '--asset', path.join('characters', 'nora', 'refs', 'face-lock.png'),
    '--handle', '@nora', '--kind', 'character'], { cwd: dir });
  assert.equal(r.code, 0, r.stderr);
  const e = flowJson(dir).synced_assets['characters/nora/refs/face-lock.png'];
  assert.equal(e.sha256, sha('NORA'));
  assert.equal(e.handle, '@nora');
  assert.equal(e.kind, 'character');
  assert.match(e.synced_at, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);

  for (const [args, why] of [
    [['--asset', 'characters/mia/refs/face.png', '--handle', '@mia', '--kind', 'character'], /blocked/],
    [['--asset', 'characters/nora/refs/face-lock.png', '--handle', 'nora', '--kind', 'character'], /@slug/],
    [['--asset', 'characters/nora/refs/face-lock.png', '--handle', '@nora', '--kind', 'hero'], /kind must be/],
    [['--asset', 'characters/nora/refs/nope.png', '--handle', '@nora', '--kind', 'character'], /no such file/],
    [['--asset', 'characters/nora/refs/face-lock.png'], /needs --asset, --handle and --kind/]]) {
    r = await run(SCRIPT, ['mark-synced', ...args], { cwd: dir });
    assert.equal(r.code, 1);
    assert.match(r.stderr, why);
  }

  const p = await run(SCRIPT, ['pack', '--include-unlocked'], { cwd: dir });
  r = await run(SCRIPT, ['mark-synced', '--from-pack', p.json.manifest], { cwd: dir });
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(r.json.synced.sort(), ['assets/soda/refs/front.webp', 'settings/diner/refs/Master Wide.JPG']);
  const s = await run(SCRIPT, ['status'], { cwd: dir });
  assert.deepEqual(s.json.counts, { in_sync: 2, stale: 0, unsynced: 0, unlocked: 1, blocked: 2 });
});

test('ingest copies a Flow download into generated/flow with a google-flow provenance sidecar', async () => {
  const dir = campaign(), dl = fs.mkdtempSync(path.join(os.tmpdir(), 'oe-dl-'));
  await init(dir);
  const clip = path.join(dl, 'Flow Clip 01.MP4');
  fs.writeFileSync(clip, 'VIDEO');
  let r = await run(SCRIPT, ['ingest', clip, '--kind', 'video', '--model', 'veo-3.1', '--prompt', '@nora sips @soda',
    '--ref', '@nora', '--ref', path.join('characters', 'nora', 'refs', 'face-lock.png'), '--credits', '0', '--record', 'records/11-generative.v1.md'], { cwd: dir });
  assert.equal(r.code, 0, r.stderr);
  assert.equal(path.dirname(r.json.file), path.join(dir, 'generated', 'flow'));
  assert.match(path.basename(r.json.file), /^\d{8}-\d{6}-flow-clip-01\.mp4$/);
  assert.equal(fs.readFileSync(r.json.file, 'utf8'), 'VIDEO');
  assert.ok(fs.existsSync(clip));
  const side = JSON.parse(fs.readFileSync(r.json.sidecar, 'utf8'));
  assert.equal(r.json.sidecar, r.json.file + '.json');
  assert.deepEqual({ ...side, created: undefined }, { tool: 'google-flow', model: 'veo-3.1', prompt: '@nora sips @soda',
    inputs: ['@nora', 'characters/nora/refs/face-lock.png'], created: undefined,
    source_ids: { flow_project_url: URL_, kind: 'video', credits: 0 }, cost_if_known: 0, engine_record: 'records/11-generative.v1.md' });

  const still = path.join(dl, 'still.png');
  fs.writeFileSync(still, 'IMG');
  r = await run(SCRIPT, ['ingest', still, '--kind', 'image', '--model', 'nano-banana-pro', '--slug', 'Hero Still', '--credits', '5',
    '--out', path.join(dl, 'out'), '--move'], { cwd: dir });
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.json.moved, true);
  assert.equal(fs.existsSync(still), false);
  assert.match(path.basename(r.json.file), /-hero-still\.png$/);
  const s2 = JSON.parse(fs.readFileSync(r.json.sidecar, 'utf8'));
  assert.equal(s2.cost_if_known, null);
  assert.equal(s2.source_ids.credits, 5);
  assert.equal(s2.prompt, null);
});

test('ingest refuses a missing file, a bad kind, no model and bad credits', async () => {
  const dir = campaign(), f = path.join(dir, 'x.png');
  fs.writeFileSync(f, 'X');
  for (const [args, why] of [
    [['nope.png', '--kind', 'image', '--model', 'm'], /no such file/],
    [[f, '--kind', 'audio', '--model', 'm'], /--kind image\|video/],
    [[f, '--kind', 'image'], /--model/],
    [[f, '--kind', 'image', '--model', 'm', '--credits', '-1'], /--credits/]]) {
    const r = await run(SCRIPT, ['ingest', ...args], { cwd: dir });
    assert.equal(r.code, 1);
    assert.match(r.stderr, why);
  }
  assert.equal(fs.existsSync(path.join(dir, 'generated', 'flow')), false);
});

// ---- v2: org brand files, ads and prompt rules ----
const BRAND = 'brand-kit/scripts/brand-files.mjs';
const CLEAR = ['--rights', 'ai-generated', '--people', 'fictional-ai', '--upload-ok', 'yes'];
const put = (file, data) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, data); return file; };

// <tmp>/acme/brand-kit + <tmp>/acme/spring (a campaign with nora locked). Brand files: two Lisbon scenes (step-1
// approved, step-2 candidate), an approved hero photo, a blocked photo (rights unknown), a logo and one unselected visual.
const orgCampaign = async () => {
  const top = fs.mkdtempSync(path.join(os.tmpdir(), 'oe-org-')), kit = path.join(top, 'acme', 'brand-kit'), dir = path.join(top, 'acme', 'spring');
  const src = path.join(top, 'src');
  fs.mkdirSync(kit, { recursive: true });
  put(path.join(dir, 'engine.json'), JSON.stringify({ name: 'Spring', slug: 'spring' }));
  sheet(dir, 'characters', 'nora', 'character.md', { refs: { 'face-lock.png': 'NORA' } });
  for (const n of [1, 2]) put(path.join(src, 'dest', 'lisbon', `step-${n}.webp`), `LIS${n}`);
  const go = (args) => run(BRAND, args, { cwd: dir });
  await go(['intake', '--from', path.join(src, 'dest'), '--kind', 'destination', ...CLEAR]);
  await go(['intake', put(path.join(src, 'hero.png'), 'HERO'), '--kind', 'photo', '--tags', 'couple', ...CLEAR]);
  await go(['intake', put(path.join(src, 'street.jpg'), 'STREET'), '--kind', 'photo', '--tags', 'couple']);
  await go(['intake', put(path.join(src, 'mark.svg'), 'MARK'), '--kind', 'logo', '--rights', 'owned', '--people', 'none']);
  await go(['intake', put(path.join(src, 'pastel.png'), 'PASTEL'), '--kind', 'visual', ...CLEAR]);
  const a = await go(['approve', 'lisbon-step-1', 'hero', 'mark', '--by', 'Jo']);
  assert.equal(a.code, 0, a.stderr);
  put(path.join(dir, 'strategy', 'plan.json'), JSON.stringify({ brand_assets: { destinations: ['lisbon'], tags: ['couple'], ids: [] } }));
  return { top, kit, dir, src };
};

test('status lists the brand files the campaign takes, with handles and states; sheet handles and counts are unchanged', async () => {
  const { dir } = await orgCampaign();
  let r = await run(SCRIPT, ['status', '--brand-id', 'mark'], { cwd: dir });
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(r.json.counts, { in_sync: 0, stale: 0, unsynced: 1, unlocked: 0, blocked: 0 });
  assert.equal(r.json.refs[0].handle, '@nora');
  assert.deepEqual(r.json.brand.map((b) => [b.asset, b.state, b.handle, b.kind]), [
    ['brand:lisbon-step-1', 'unsynced', '@dest-lisbon-step-1', 'scene'], ['brand:lisbon-step-2', 'candidate', '@dest-lisbon-step-2', 'scene'],
    ['brand:hero', 'unsynced', '@brand-hero', 'ingredient'], ['brand:street', 'blocked', '@brand-street', 'ingredient'],
    ['brand:mark', 'never_flow', null, 'ingredient']]);
  assert.deepEqual(r.json.brand.find((b) => b.id === 'street').blockers, ['rights unknown', 'people in image: consent missing', 'upload permission not recorded']);
  assert.deepEqual(r.json.brand_counts, { in_sync: 0, stale: 0, unsynced: 2, candidate: 1, never_flow: 1, blocked: 1 });
  // without the flag the logo is not selected; the unselected visual never shows
  r = await run(SCRIPT, ['status'], { cwd: dir });
  assert.deepEqual(r.json.brand.map((b) => b.id), ['lisbon-step-1', 'lisbon-step-2', 'hero', 'street']);
});

test('pack stages ready brand files beside sheet refs, and never a blocked one, a logo or an unapproved one', async () => {
  const { dir } = await orgCampaign();
  await init(dir);
  let r = await run(SCRIPT, ['pack', '--brand-id', 'mark', '--prompt', '@nora at @dest-lisbon-step-1 near @brand-street and @brand-mark'], { cwd: dir });
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(fs.readdirSync(r.json.out).sort(),
    ['UPLOAD-CHECKLIST.md', 'brand-hero.png', 'character-nora-face-lock.png', 'dest-lisbon-step-1.webp', 'manifest.json']);
  assert.equal(fs.readFileSync(path.join(r.json.out, 'dest-lisbon-step-1.webp'), 'utf8'), 'LIS1');
  const m = JSON.parse(fs.readFileSync(r.json.manifest, 'utf8'));
  assert.deepEqual(m.files.map((f) => [f.file, f.asset, f.bucket, f.handle, f.kind, !!f.brand]), [
    ['character-nora-face-lock.png', 'characters/nora/refs/face-lock.png', 'Characters', '@nora', 'character', false],
    ['dest-lisbon-step-1.webp', 'brand:lisbon-step-1', 'Uploads / Ingredients', '@dest-lisbon-step-1', 'scene', true],
    ['brand-hero.png', 'brand:hero', 'Uploads / Ingredients', '@brand-hero', 'ingredient', true]]);
  assert.deepEqual(m.blocked.map((b) => b.asset), ['brand:street']);
  assert.deepEqual(m.never_flow.map((b) => b.asset), ['brand:mark']);
  assert.deepEqual(m.skipped, [{ asset: 'brand:lisbon-step-2', state: 'candidate' }]);
  assert.deepEqual(m.prompt.handles.map((h) => h.handle), ['@nora', '@dest-lisbon-step-1']);
  assert.deepEqual(m.prompt.blocked, ['@brand-street']);
  assert.deepEqual(m.prompt.unknown, ['@brand-mark']);
  const md = fs.readFileSync(r.json.checklist, 'utf8');
  assert.match(md, /- \[ \] `dest-lisbon-step-1\.webp` → Uploads \/ Ingredients as `@dest-lisbon-step-1` \(scene, unsynced\)/);
  assert.match(md, /## Not for Flow\n\n[^\n]+\n\n- brand:mark/);
  assert.doesNotMatch(md, /\[ \] `[^`]*(street|mark)/);

  // --include-unlocked adds the candidate scene, still not the blocked photo or the logo
  r = await run(SCRIPT, ['pack', '--include-unlocked', '--brand-id', 'mark'], { cwd: dir });
  assert.deepEqual(fs.readdirSync(r.json.out).filter((f) => /^(dest|brand)-/.test(f)).sort(),
    ['brand-hero.png', 'dest-lisbon-step-1.webp', 'dest-lisbon-step-2.webp']);
});

test('mark-synced takes brand:<id>, refuses blocked and never-flow files on --asset and --from-pack, and a changed file goes stale', async () => {
  const { dir, kit } = await orgCampaign();
  await init(dir);
  let r = await run(SCRIPT, ['mark-synced', '--asset', 'brand:hero'], { cwd: dir });
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(r.json.synced, ['brand:hero']);
  const e = flowJson(dir).synced_assets['brand:hero'];
  assert.deepEqual([e.handle, e.kind, e.sha256], ['@brand-hero', 'ingredient', sha('HERO')]);
  for (const [args, why] of [
    [['--asset', 'brand:street'], /brand:street is blocked \(rights unknown.*must not be in Flow/],
    [['--asset', 'brand:mark', '--handle', '@mark', '--kind', 'ingredient'], /brand:mark never goes to Flow/],
    [['--asset', 'brand:ghost'], /no brand file ghost/],
    [['--asset', 'brand:hero', '--handle', 'hero'], /@slug/]]) {
    r = await run(SCRIPT, ['mark-synced', ...args], { cwd: dir });
    assert.equal(r.code, 1, args.join(' '));
    assert.match(r.stderr, why);
    assert.equal(r.stderr.trim().split('\n').length, 1);
  }
  const p = await run(SCRIPT, ['pack'], { cwd: dir });
  r = await run(SCRIPT, ['mark-synced', '--from-pack', p.json.manifest], { cwd: dir });
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(r.json.synced, ['characters/nora/refs/face-lock.png', 'brand:lisbon-step-1']);
  // a manifest edited to carry a logo or a blocked file is refused whole
  for (const [asset, why] of [['brand:mark', /never goes to Flow/], ['brand:street', /is blocked/]]) {
    const m = JSON.parse(fs.readFileSync(p.json.manifest, 'utf8'));
    m.files.push({ asset, handle: '@x', kind: 'ingredient', sha256: 'x' });
    const bad = path.join(path.dirname(p.json.manifest), 'edited.json');
    fs.writeFileSync(bad, JSON.stringify(m));
    r = await run(SCRIPT, ['mark-synced', '--from-pack', bad], { cwd: dir });
    assert.equal(r.code, 1);
    assert.match(r.stderr, why);
  }
  assert.equal(flowJson(dir).synced_assets['brand:mark'], undefined);
  let s = await run(SCRIPT, ['status'], { cwd: dir });
  assert.deepEqual(s.json.brand_counts, { in_sync: 2, stale: 0, unsynced: 0, candidate: 1, never_flow: 0, blocked: 1 });
  // the hero is replaced in the kit: its upload is stale (and it is a candidate again until approved)
  const again = put(path.join(kit, '..', 'new', 'hero.png'), 'HERO v2');
  await run(BRAND, ['intake', again, '--kind', 'photo', '--replace'], { cwd: dir });
  await run(BRAND, ['approve', 'hero', '--by', 'Jo'], { cwd: dir });
  s = await run(SCRIPT, ['status'], { cwd: dir });
  assert.equal(s.json.brand.find((b) => b.id === 'hero').state, 'stale');
});

test('ingest --ad --placement files the download under generated/flow/<ad-id>/ and records the ad in the sidecar', async () => {
  const { dir, top } = await orgCampaign();
  await init(dir);
  put(path.join(dir, 'ads', 'a1-h1-reel15', 'ad.json'), JSON.stringify({ id: 'a1-h1-reel15', rows: [
    { id: 'meta-paid-reel-en', channel: 'meta', placement: 'paid-reel', locale: 'en' }, { id: 'landing-hero-en', placement: 'landing-hero', locale: 'en' }] }));
  const clip = put(path.join(top, 'dl', 'Take 3.mp4'), 'VIDEO');
  let r = await run(SCRIPT, ['ingest', clip, '--kind', 'video', '--model', 'veo-3.1', '--ad', 'a1-h1-reel15', '--placement', 'paid-reel',
    '--ref', '@nora', '--ref', '@dest-lisbon-step-1'], { cwd: dir });
  assert.equal(r.code, 0, r.stderr);
  assert.equal(path.dirname(r.json.file), path.join(dir, 'generated', 'flow', 'a1-h1-reel15'));
  assert.match(path.basename(r.json.file), /^\d{8}-\d{6}-paid-reel-take-3\.mp4$/);
  assert.equal(r.json.warning, undefined);
  const side = JSON.parse(fs.readFileSync(r.json.sidecar, 'utf8'));
  assert.deepEqual(side.source_ids, { flow_project_url: URL_, kind: 'video', credits: null, ad_id: 'a1-h1-reel15', placement: 'paid-reel' });
  assert.equal('blocked_inputs' in side, false);

  // inputs that are blocked or never meant for Flow: the download is still filed, with a warning and a record
  r = await run(SCRIPT, ['ingest', clip, '--kind', 'video', '--model', 'veo-3.1', '--ad', 'a1-h1-reel15', '--placement', 'paid-reel',
    '--ref', '@brand-street', '--ref', 'brand:mark', '--ref', '@nora'], { cwd: dir });
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(r.json.blocked_inputs, ['@brand-street', 'brand:mark']);
  assert.match(r.json.warning, /blocked inputs \(@brand-street, brand:mark\)/);
  assert.deepEqual(JSON.parse(fs.readFileSync(r.json.sidecar, 'utf8')).blocked_inputs, ['@brand-street', 'brand:mark']);

  for (const [args, why] of [
    [['--ad', 'ghost', '--placement', 'paid-reel'], /no such ad: ads\/ghost\/ad\.json/],
    [['--ad', '../x', '--placement', 'paid-reel'], /no such ad/],
    [['--ad', 'a1-h1-reel15', '--placement', 'paid-feed'], /has no paid-feed row; its rows: meta-paid-reel-en \(paid-reel\), landing-hero-en \(landing-hero\)/],
    [['--ad', 'a1-h1-reel15'], /--ad <ad-id> and --placement <placement> together/]]) {
    r = await run(SCRIPT, ['ingest', clip, '--kind', 'video', '--model', 'veo-3.1', ...args], { cwd: dir });
    assert.equal(r.code, 1, args.join(' '));
    assert.match(r.stderr, why);
  }
  assert.equal(fs.readdirSync(path.join(dir, 'generated', 'flow', 'a1-h1-reel15')).filter((f) => f.endsWith('.mp4')).length, 2);
});

test('pack --prompt checks the org prompt rules by kind: "no HDR" passes, a short hex and a hotel name do not', async () => {
  const { dir, kit } = await orgCampaign();
  await init(dir);
  fs.copyFileSync(path.join(import.meta.dirname, '..', 'skills', 'brand-kit', 'templates', 'prompt-rules.json'), path.join(kit, 'prompt-rules.json'));
  const good = '@nora on a balcony, soft light from frame left. Negatives: no HDR, no split-screen.';
  let r = await run(SCRIPT, ['pack', '--prompt', good, '--prompt-kind', 'image'], { cwd: dir });
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(r.json.prompt.rules, []);
  r = await run(SCRIPT, ['pack', '--prompt', '@nora by the Hilton pool, HDR, towel in #fc9', '--prompt-kind', 'image'], { cwd: dir });
  assert.deepEqual(r.json.prompt.rules.map((x) => x.split(':')[0]), ['colour-words', 'no-brand-names', 'no-hdr', 'one-frame', 'light-direction']);
  assert.match(fs.readFileSync(r.json.checklist, 'utf8'), /Brand prompt rules this prompt breaks:\n\n- colour-words:/);
  // a Veo prompt is camera and motion only: the still rules stay out of it
  r = await run(SCRIPT, ['pack', '--prompt', 'Slow push in on @nora, curtains move.', '--prompt-kind', 'video'], { cwd: dir });
  assert.deepEqual(r.json.prompt.rules, []);
  r = await run(SCRIPT, ['pack', '--prompt', 'x', '--prompt-kind', 'audio'], { cwd: dir });
  assert.match(r.stderr, /--prompt-kind is image or video/);
});

// ---- Mode B: the gflow CLI, through a fake that takes only the options gflow 0.112.0 lists ----
const FAKE = path.join(import.meta.dirname, 'fixtures', 'fake-gflow.mjs');
const gf = (mode) => {
  const log = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'oe-gflow-')), 'calls.jsonl');
  return { env: { OE_GFLOW_BIN: FAKE, FAKE_GFLOW_LOG: log, ...mode && { FAKE_GFLOW_MODE: mode } },
    calls: () => fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [] };
};
const verbs = (g) => g.calls().map((c) => c.slice(0, 2).join(' '));
const NO_GFLOW = { OE_GFLOW_BIN: 'no-such-gflow-binary-xyz' };
const AD = 'a1-h1-reel15';
const NORA = 'characters/nora/refs/face-lock.png';
// orgCampaign plus a blocked sheet (mia), an unlocked one (diner) and an ad; linked to the Flow project abc123
const modeB = async () => {
  const c = await orgCampaign();
  sheet(c.dir, 'characters', 'mia', 'character.md', { refs: { 'face.png': 'MIA' }, body: '- Likeness consent: MISSING — BLOCKER' });
  sheet(c.dir, 'settings', 'diner', 'setting.md', { status: 'candidate', refs: { 'wide.png': 'DINER' } });
  put(path.join(c.dir, 'ads', AD, 'ad.json'), JSON.stringify({ id: AD, rows: [{ id: 'meta-paid-reel-en', channel: 'meta', placement: 'paid-reel', locale: 'en' }] }));
  await init(c.dir);
  return c;
};

test('Mode A needs no gflow: init, status, pack, mark-synced and ingest run with the gflow binary missing', async () => {
  const dir = campaign(), o = { cwd: dir, env: NO_GFLOW };
  for (const args of [['init', '--url', URL_], ['status'], ['pack'],
    ['mark-synced', '--asset', NORA, '--handle', '@nora', '--kind', 'character'],
    ['ingest', path.join(dir, 'characters', 'nora', 'refs', 'face-lock.png'), '--kind', 'image', '--model', 'nano2']]) {
    const r = await run(SCRIPT, args, o);
    assert.equal(r.code, 0, `${args[0]}: ${r.stderr}`);
  }
  // and the gflow commands say so in one line, exit 2
  for (const args of [['sync', '--include-unlocked'], ['gen', '--kind', 'image', '--prompt', 'a can', '--model', 'nano2']]) {
    const r = await run(SCRIPT, args, o);
    assert.equal(r.code, 2, args[0]);
    assert.match(r.stderr, /not installed/);
    assert.equal(r.stderr.trim().split('\n').length, 1);
  }
});

test('init --create makes the Flow project through gflow; init --url --project-id links an existing one', async () => {
  let dir = campaign(), g = gf();
  let r = await run(SCRIPT, ['init', '--create'], { cwd: dir, env: g.env });
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(flowJson(dir), { project_id: 'proj-new-1', project_url: 'https://labs.google/fx/tools/flow/project/proj-new-1',
    project_name: 'Two Drinks', synced_assets: {} });
  assert.equal(r.json.created, true);
  assert.deepEqual(g.calls(), [['auth', 'status'], ['project', 'create', '--name', 'Two Drinks', '--json', '--']]);
  // a second project is never made over a linked one
  r = await run(SCRIPT, ['init', '--create', '--name', 'Again'], { cwd: dir, env: g.env });
  assert.equal(r.code, 1);
  assert.match(r.stderr, /already links/);
  assert.equal(g.calls().length, 2);

  dir = campaign(); g = gf();
  r = await run(SCRIPT, ['init', '--create', '--name', 'Spring Push'], { cwd: dir, env: g.env });
  assert.equal(flowJson(dir).project_name, 'Spring Push');
  assert.deepEqual(g.calls()[1].slice(0, 4), ['project', 'create', '--name', 'Spring Push']);

  dir = campaign(); g = gf();
  assert.match((await run(SCRIPT, ['init', '--create', '--url', URL_], { cwd: dir, env: g.env })).stderr, /--create or --url/);
  assert.match((await run(SCRIPT, ['init', '--url', URL_, '--project-id', 'bad id!'], { cwd: dir, env: g.env })).stderr, /--project-id is letters/);
  assert.equal(fs.existsSync(path.join(dir, 'flow.json')), false);
  r = await run(SCRIPT, ['init', '--url', 'https://flow.google/p/x', '--project-id', 'ID-77'], { cwd: dir, env: g.env });
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(flowJson(dir), { project_id: 'ID-77', project_url: 'https://flow.google/p/x', project_name: 'Two Drinks', synced_assets: {} });
  // the same URL again keeps the id and the sync record; status shows the id
  await run(SCRIPT, ['mark-synced', '--asset', NORA, '--handle', '@nora', '--kind', 'character'], { cwd: dir });
  r = await run(SCRIPT, ['init', '--url', 'https://flow.google/p/x'], { cwd: dir, env: g.env });
  assert.equal(r.json.reset, false);
  assert.equal(flowJson(dir).project_id, 'ID-77');
  assert.ok(flowJson(dir).synced_assets[NORA]);
  assert.equal((await run(SCRIPT, ['status'], { cwd: dir })).json.flow.project_id, 'ID-77');
  // another project id is another project: its uploads are not there
  r = await run(SCRIPT, ['init', '--url', 'https://flow.google/p/x', '--project-id', 'ID-78'], { cwd: dir, env: g.env });
  assert.equal(r.json.reset, true);
  assert.deepEqual(flowJson(dir).synced_assets, {});
  assert.deepEqual(g.calls(), []);
  // a signed-out gflow creates nothing
  dir = campaign(); g = gf('signed-out');
  r = await run(SCRIPT, ['init', '--create'], { cwd: dir, env: g.env });
  assert.equal(r.code, 2);
  assert.match(r.stderr, /gflow auth login/);
  assert.equal(fs.existsSync(path.join(dir, 'flow.json')), false);
});

test('sync uploads unsynced refs and brand files and stores each media id; never a blocked, never-flow or unlocked one', async () => {
  const { dir } = await modeB(), g = gf();
  let r = await run(SCRIPT, ['sync', '--brand-id', 'mark'], { cwd: dir, env: g.env });
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.json.project_id, 'abc123');
  assert.deepEqual(r.json.synced.map((s) => [s.asset, s.handle, s.kind, s.was]), [[NORA, '@nora', 'character', 'unsynced'],
    ['brand:lisbon-step-1', '@dest-lisbon-step-1', 'scene', 'unsynced'], ['brand:hero', '@brand-hero', 'ingredient', 'unsynced']]);
  assert.deepEqual(r.json.blocked.map((b) => b.asset).sort(), ['brand:street', 'characters/mia/refs/face.png']);
  assert.deepEqual(r.json.never_flow.map((b) => b.asset), ['brand:mark']);
  assert.deepEqual(r.json.skipped, [{ asset: 'settings/diner/refs/wide.png', state: 'unlocked' }, { asset: 'brand:lisbon-step-2', state: 'candidate' }]);
  assert.deepEqual(r.json.trashed, []);
  // exactly three uploads into the project, as gflow 0.112.0 takes them
  assert.deepEqual(verbs(g), ['auth status', 'image upload', 'image upload', 'image upload']);
  const ups = g.calls().slice(1);
  for (const c of ups) assert.deepEqual(c.slice(2, 6), ['--project', 'abc123', '--json', '--']);
  assert.deepEqual(ups.map((c) => path.basename(c[6])), ['face-lock.png', 'step-1.webp', 'hero.png']);
  assert.doesNotMatch(JSON.stringify(g.calls()), /street|mark\.svg|mia|diner|step-2/);
  const f = flowJson(dir).synced_assets;
  assert.deepEqual(Object.keys(f), [NORA, 'brand:lisbon-step-1', 'brand:hero']);
  assert.deepEqual([f[NORA].handle, f[NORA].kind, f[NORA].sha256, f[NORA].media_id], ['@nora', 'character', sha('NORA'), r.json.synced[0].media_id]);
  assert.match(f[NORA].media_id, /^media-\d+$/);
  assert.match(f['brand:hero'].synced_at, /^\d{4}-\d\d-\d\dT/);
  assert.equal(new Set(Object.values(f).map((e) => e.media_id)).size, 3);
  const s = await run(SCRIPT, ['status'], { cwd: dir });
  assert.equal(byAsset(s.json.refs)[NORA].state, 'in_sync');
  assert.equal(byAsset(s.json.refs)[NORA].media_id, f[NORA].media_id);

  // in sync: nothing goes up, and gflow is not even asked
  r = await run(SCRIPT, ['sync'], { cwd: dir, env: g.env });
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(r.json.synced, []);
  assert.ok(r.json.skipped.some((x) => x.asset === NORA && x.state === 'in_sync'));
  assert.equal(g.calls().length, 4);

  // --include-unlocked adds the unlocked sheet and the unapproved scene; still not the blocked ones or the logo
  r = await run(SCRIPT, ['sync', '--include-unlocked', '--brand-id', 'mark'], { cwd: dir, env: g.env });
  assert.deepEqual(r.json.synced.map((x) => [x.asset, x.was]), [['settings/diner/refs/wide.png', 'unlocked'], ['brand:lisbon-step-2', 'candidate']]);
  assert.doesNotMatch(JSON.stringify(g.calls()), /street|mark\.svg|mia/);
});

test('sync re-uploads a stale ref; --trash-replaced trashes the old media id after the new upload', async () => {
  const { dir } = await modeB(), g = gf();
  await run(SCRIPT, ['sync'], { cwd: dir, env: g.env });
  const old = flowJson(dir).synced_assets[NORA].media_id, hero = flowJson(dir).synced_assets['brand:hero'].media_id;
  fs.writeFileSync(path.join(dir, NORA), 'NORA v2');
  const before = g.calls().length;
  let r = await run(SCRIPT, ['sync', '--trash-replaced'], { cwd: dir, env: g.env });
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(r.json.synced.map((x) => [x.asset, x.was]), [[NORA, 'stale']]);
  assert.deepEqual(r.json.trashed, [old]);
  const e = flowJson(dir).synced_assets[NORA];
  assert.notEqual(e.media_id, old);
  assert.equal(e.sha256, sha('NORA v2'));
  assert.equal(flowJson(dir).synced_assets['brand:hero'].media_id, hero);
  assert.deepEqual(g.calls().slice(before).map((c) => c.slice(0, 2).join(' ')), ['auth status', 'image upload', 'media trash']);
  assert.deepEqual(g.calls().at(-1), ['media', 'trash', '--project', 'abc123', '--yes', '--json', '--', old]);

  // without the flag the old copy is left alone; a failed trash is reported and the new id is kept
  fs.writeFileSync(path.join(dir, NORA), 'NORA v3');
  r = await run(SCRIPT, ['sync'], { cwd: dir, env: g.env });
  assert.deepEqual(r.json.trashed, []);
  assert.equal(verbs(g).filter((v) => v === 'media trash').length, 1);
  fs.writeFileSync(path.join(dir, NORA), 'NORA v4');
  const g2 = gf('fail-trash');
  r = await run(SCRIPT, ['sync', '--trash-replaced'], { cwd: dir, env: g2.env });
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(r.json.trashed, []);
  assert.match(r.json.trash_failed[0].error, /gflow media trash: No media/);
  assert.equal(flowJson(dir).synced_assets[NORA].sha256, sha('NORA v4'));
});

test('sync --characters makes the first ref of a character sheet a Flow character; gen then references the entity', async () => {
  const { dir } = await modeB(), g = gf();
  fs.writeFileSync(path.join(dir, 'characters', 'nora', 'refs', 'outfit.png'), 'NORA OUTFIT');
  let r = await run(SCRIPT, ['sync', '--characters'], { cwd: dir, env: g.env });
  assert.equal(r.code, 0, r.stderr);
  const c = g.calls().find((x) => x[0] === 'character');
  assert.deepEqual(c.slice(0, 7), ['character', 'create', '--project', 'abc123', '--name', 'nora', '--image']);
  assert.equal(path.basename(c[7]), 'face-lock.png');
  assert.deepEqual(verbs(g), ['auth status', 'character create', 'image upload', 'image upload', 'image upload']);
  const e = flowJson(dir).synced_assets[NORA];
  assert.match(e.entity_id, /^entity-\d+$/);
  assert.equal(flowJson(dir).synced_assets['characters/nora/refs/outfit.png'].entity_id, undefined);
  r = await run(SCRIPT, ['gen', '--kind', 'video', '--prompt', 'Slow push in on @nora', '--model', 'veo-lite', '--ref', '@nora'], { cwd: dir, env: g.env });
  assert.equal(r.code, 0, r.stderr);
  const v = g.calls().at(-1);
  assert.deepEqual(v.slice(0, 2), ['video', 'r2v']);
  assert.equal(v[v.indexOf('--reference-entity') + 1], e.entity_id);
  assert.equal(v.includes('--ref'), false);
});

test('sync and gen exit 2 when gflow is signed out or its session has died, and change nothing', async () => {
  const { dir } = await modeB();
  for (const mode of ['signed-out', 'expired']) {
    const g = gf(mode);
    for (const args of [['sync'], ['gen', '--kind', 'image', '--prompt', 'a can on a table', '--model', 'nano2']]) {
      const r = await run(SCRIPT, args, { cwd: dir, env: g.env });
      assert.equal(r.code, 2, `${mode} ${args[0]}: ${r.stderr}`);
      assert.match(r.stderr, /not signed in: run gflow auth login/);
      assert.equal(r.stderr.trim().split('\n').length, 1);
    }
    if (mode === 'signed-out') assert.deepEqual(verbs(g), ['auth status', 'auth status']);
  }
  assert.deepEqual(flowJson(dir).synced_assets, {});
  assert.equal(fs.existsSync(path.join(dir, 'generated', 'flow')), false);
  // a project URL with no id in it needs --project-id
  const g = gf();
  await run(SCRIPT, ['init', '--url', 'https://flow.google/somewhere'], { cwd: dir });
  const r = await run(SCRIPT, ['sync'], { cwd: dir, env: g.env });
  assert.equal(r.code, 1);
  assert.match(r.stderr, /--project-id/);
  assert.deepEqual(g.calls(), []);
});

test('gen refuses, before gflow is called: a prompt that breaks the rules, a blocked or never-flow ref, a retired model, a bad ad', async () => {
  const { dir, kit, top } = await modeB(), g = gf();
  fs.copyFileSync(path.join(import.meta.dirname, '..', 'skills', 'brand-kit', 'templates', 'prompt-rules.json'), path.join(kit, 'prompt-rules.json'));
  const good = '@nora on a balcony, soft light from frame left. Negatives: no HDR, no split-screen.';
  const copy = put(path.join(top, 'elsewhere', 'logo-copy.svg'), 'MARK');
  const img = ['--kind', 'image', '--model', 'nano2', '--prompt', good], vid = ['--kind', 'video', '--prompt', 'Slow push in.', '--model'];
  for (const [args, why] of [
    [['--kind', 'image', '--model', 'nano2', '--prompt', '@nora by the Hilton pool, HDR, towel in #fc9'], /breaks the brand prompt rules, nothing was sent: colour-words/],
    [[...img, '--ref', '@brand-street'], /@brand-street is blocked \(brand:street: rights unknown/],
    [[...img, '--ref', 'brand:street'], /is blocked/],
    [[...img, '--ref', '@mia'], /@mia is blocked/],
    [[...img, '--ref', path.join('characters', 'mia', 'refs', 'face.png')], /is blocked/],
    [[...img, '--ref', 'brand:mark'], /brand:mark \(brand:mark\) never goes to Flow/],
    [[...img, '--ref', path.join(kit, 'logos', 'mark.svg')], /never goes to Flow/],
    [[...img, '--ref', copy], /never goes to Flow/],
    [[...img, '--ref', '@nora', '--ref', '@diner'], /@diner is unlocked/],
    [[...img, '--ref', '@dest-lisbon-step-2'], /is candidate/],
    [[...img, '--ref', '@ghost'], /unknown ref @ghost/],
    [[...img, '--ref', 'nope.png'], /no such ref/],
    [[...vid, 'omni_flash'], /omni_flash is retired in Flow: use veo-lite or omni-1\.2/],
    [[...vid, 'veo_3_1_fast'], /retired/],
    [[...vid, 'veo_3_1_quality'], /retired/],
    [[...vid, 'veo-fast'], /retired/],
    [[...vid, 'veo-quality'], /retired/],
    [[...img, '--max-credits', '5'], /--max-credits is for video/],
    [[...vid, 'veo-lite', '--max-credits', 'lots'], /whole number/],
    [[...vid, 'veo-lite', '--mode', 'i2v'], /needs a --ref/],
    [[...vid, 'veo-lite', '--ad', 'ghost', '--placement', 'paid-reel'], /no such ad/],
    [[...vid, 'veo-lite', '--ad', AD, '--placement', 'paid-feed'], /has no paid-feed row/],
    [[...vid, 'veo-lite', '--ad', AD], /gen takes --ad <ad-id> and --placement <placement> together/],
    [['--kind', 'audio', '--model', 'x', '--prompt', 'x'], /--kind image\|video/],
    [['--kind', 'image', '--prompt', 'x'], /--prompt <text> and --model/]]) {
    const r = await run(SCRIPT, ['gen', ...args], { cwd: dir, env: g.env });
    assert.equal(r.code, 1, `${args.join(' ')}: ${r.stderr}`);
    assert.match(r.stderr, why);
    assert.equal(r.stderr.trim().split('\n').length, 1);
  }
  assert.deepEqual(g.calls(), []);
  assert.equal(fs.existsSync(path.join(dir, 'generated', 'flow')), false);
  // --dry-run: every check, then the command it would run, and still no call
  const r = await run(SCRIPT, ['gen', ...img, '--ref', '@nora', '--dry-run'], { cwd: dir, env: g.env });
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(r.json, { dry_run: true, gflow: ['image', 'i2i', '--model', 'nano2', '--project', 'abc123', '--ref', path.join(dir, NORA), '--', good] });
  assert.deepEqual(g.calls(), []);
});

test('gen runs nano2 and nano-pro images and ingests each with a google-flow / gflow-cli sidecar, under the ad when one is named', async () => {
  const { dir } = await modeB(), g = gf();
  let r = await run(SCRIPT, ['gen', '--kind', 'image', '--model', 'nano2', '--prompt', 'A can on a table', '--record', 'records/11-generative.v1.md'], { cwd: dir, env: g.env });
  assert.equal(r.code, 0, r.stderr);
  let c = g.calls().at(-1);
  assert.deepEqual(verbs(g), ['auth status', 'image t2i']);
  assert.deepEqual(c.slice(0, 7), ['image', 't2i', '--model', 'nano2', '--project', 'abc123', '--out-file']);
  assert.deepEqual(c.slice(8), ['--json', '--', 'A can on a table']);
  assert.equal(fs.existsSync(path.dirname(c[7])), false, 'the temp folder is removed');
  assert.equal(path.dirname(r.json.file), path.join(dir, 'generated', 'flow'));
  assert.match(path.basename(r.json.file), /^\d{8}-\d{6}-a-can-on-a-table\.png$/);
  assert.equal(fs.readFileSync(r.json.file, 'utf8'), 'PNG A can on a table');
  assert.match(r.json.flow_media_id, /^gen-\d+$/);
  let side = JSON.parse(fs.readFileSync(r.json.sidecar, 'utf8'));
  assert.deepEqual({ ...side, created: undefined }, { tool: 'google-flow', model: 'nano2', prompt: 'A can on a table', inputs: [], created: undefined,
    source_ids: { flow_project_url: URL_, kind: 'image', credits: null, flow_project_id: 'abc123', flow_media_id: r.json.flow_media_id, command: 'image t2i' },
    cost_if_known: null, engine_record: 'records/11-generative.v1.md', via: 'gflow-cli' });

  // refs: a synced one goes by its media id, an unsynced path as the file; filed under the ad
  await run(SCRIPT, ['sync'], { cwd: dir, env: g.env });
  const f = flowJson(dir).synced_assets, extra = put(path.join(dir, 'scratch', 'mood.png'), 'MOOD');
  r = await run(SCRIPT, ['gen', '--kind', 'image', '--model', 'nano-pro', '--prompt', '@nora at @dest-lisbon-step-1', '--aspect', '16:9', '--slug', 'Hero Still',
    '--ref', '@nora', '--ref', 'brand:lisbon-step-1', '--ref', extra, '--ad', AD, '--placement', 'paid-reel'], { cwd: dir, env: g.env });
  assert.equal(r.code, 0, r.stderr);
  c = g.calls().at(-1);
  assert.deepEqual(c.slice(0, 14), ['image', 'i2i', '--model', 'nano-pro', '--project', 'abc123', '--aspect', '16:9',
    '--ref', f[NORA].media_id, '--ref', f['brand:lisbon-step-1'].media_id, '--ref', extra]);
  assert.equal(path.dirname(r.json.file), path.join(dir, 'generated', 'flow', AD));
  assert.match(path.basename(r.json.file), /^\d{8}-\d{6}-paid-reel-hero-still\.png$/);
  assert.deepEqual([r.json.ad_id, r.json.placement, r.json.command], [AD, 'paid-reel', 'image i2i']);
  side = JSON.parse(fs.readFileSync(r.json.sidecar, 'utf8'));
  assert.deepEqual(side.inputs, ['@nora', 'brand:lisbon-step-1', 'scratch/mood.png']);
  assert.deepEqual(side.source_ids, { flow_project_url: URL_, kind: 'image', credits: null, ad_id: AD, placement: 'paid-reel',
    flow_project_id: 'abc123', flow_media_id: r.json.flow_media_id, command: 'image i2i', aspect: '16:9' });
  assert.equal(side.via, 'gflow-cli');
  assert.equal('blocked_inputs' in side, false);
});

test('gen runs veo-lite video with --max-credits: r2v takes files, i2v a media id, no ref is text-to-video', async () => {
  const { dir } = await modeB(), g = gf();
  await run(SCRIPT, ['sync'], { cwd: dir, env: g.env });
  const id = flowJson(dir).synced_assets[NORA].media_id;
  let r = await run(SCRIPT, ['gen', '--kind', 'video', '--model', 'veo-lite', '--prompt', 'Slow push in on @nora, curtains move.', '--ref', '@nora',
    '--max-credits', '20', '--duration', '8', '--aspect', '9:16', '--ad', AD, '--placement', 'paid-reel'], { cwd: dir, env: g.env });
  assert.equal(r.code, 0, r.stderr);
  let c = g.calls().at(-1);
  assert.deepEqual(c.slice(0, 14), ['video', 'r2v', '--model', 'veo-lite', '--project', 'abc123', '--aspect', '9:16', '--duration', '8',
    '--max-credits', '20', '--ref', path.join(dir, NORA)]);
  assert.equal(path.dirname(r.json.file), path.join(dir, 'generated', 'flow', AD));
  assert.match(path.basename(r.json.file), /^\d{8}-\d{6}-paid-reel-slow-push-in-on-nora-curtains-move\.mp4$/);
  const side = JSON.parse(fs.readFileSync(r.json.sidecar, 'utf8'));
  assert.deepEqual([side.tool, side.via, side.model, side.cost_if_known], ['google-flow', 'gflow-cli', 'veo-lite', null]);
  assert.deepEqual(side.source_ids, { flow_project_url: URL_, kind: 'video', credits: 10, ad_id: AD, placement: 'paid-reel',
    flow_project_id: 'abc123', flow_media_id: r.json.flow_media_id, command: 'video r2v', aspect: '9:16', duration: 8 });

  r = await run(SCRIPT, ['gen', '--kind', 'video', '--model', 'veo-lite', '--prompt', 'She turns to camera.', '--ref', '@nora', '--mode', 'i2v', '--max-credits', '20'], { cwd: dir, env: g.env });
  assert.equal(r.code, 0, r.stderr);
  c = g.calls().at(-1);
  assert.deepEqual(c.slice(0, 10), ['video', 'i2v', '--model', 'veo-lite', '--project', 'abc123', '--max-credits', '20', '--initial-frame', id]);

  r = await run(SCRIPT, ['gen', '--kind', 'video', '--model', 'omni-1.2', '--prompt', 'Waves at dusk.'], { cwd: dir, env: g.env });
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(g.calls().at(-1).slice(0, 6), ['video', 'gen', '--model', 'omni-1.2', '--project', 'abc123']);
  assert.equal(path.dirname(r.json.file), path.join(dir, 'generated', 'flow'));
  // an alias gflow does not know is its usage error, in one line, with nothing filed
  r = await run(SCRIPT, ['gen', '--kind', 'video', '--model', 'nano2', '--prompt', 'Waves at dusk.'], { cwd: dir, env: g.env });
  assert.equal(r.code, 1);
  assert.match(r.stderr, /^gflow video gen: Invalid value for '--model'/);
  assert.equal(fs.readdirSync(path.join(dir, 'generated', 'flow')).filter((x) => x.endsWith('.mp4')).length, 2);
});
