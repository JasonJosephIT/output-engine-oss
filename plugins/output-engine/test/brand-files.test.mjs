import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { run } from './_helpers.mjs';
import { expandHome, findBrandKit } from '../lib/common.mjs';
import { promptProblems } from '../lib/brand-files.mjs';
import { snapshot } from '../../../brandkit.js';

const SCRIPT = 'brand-kit/scripts/brand-files.mjs';
const write = (file, data) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, data); return file; };

// <tmp>/acme/{brand-kit/, spring/engine.json} plus a source folder shaped like a real brand's files
const org = () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oe-org-')), acme = path.join(root, 'acme');
  const kit = path.join(acme, 'brand-kit'), campaign = path.join(acme, 'spring'), src = path.join(root, 'src');
  write(path.join(kit, 'DESIGN.md'), '---\nstatus: locked\n---\n');
  write(path.join(campaign, 'engine.json'), JSON.stringify({ name: 'Spring', slug: 'spring' }));
  return { root, acme, kit, campaign, src };
};
const reg = (kit) => JSON.parse(fs.readFileSync(path.join(kit, 'brand-files.json'), 'utf8'));
const CLEAR = ['--rights', 'ai-generated', '--people', 'fictional-ai', '--upload-ok', 'yes'];

test('expandHome takes ~/ and the Windows ~\\ form, and leaves ~name alone', () => {
  assert.equal(expandHome('~/a'), os.homedir() + '/a');
  assert.equal(expandHome('~\\a'), os.homedir() + '\\a');
  assert.equal(expandHome('~'), os.homedir());
  assert.equal(expandHome('~bob/a'), '~bob/a');
});

test('findBrandKit reads engine.json brand_kit, then the snapshot, then an ancestor; write takes the live kit only', () => {
  const o = org();
  assert.equal(findBrandKit(o.campaign), o.kit);
  assert.equal(findBrandKit(o.kit), o.kit);
  assert.equal(findBrandKit(path.join(o.kit, 'logos')), o.kit);
  assert.equal(findBrandKit(o.acme), o.kit);
  const snap = path.join(o.campaign, 'brand-kit-snapshot');
  fs.mkdirSync(snap);
  assert.equal(findBrandKit(o.campaign), snap);
  assert.equal(findBrandKit(o.campaign, { write: true }), o.kit);
  assert.throws(() => findBrandKit(snap, { write: true }), /snapshot/);
  // engine.json brand_kit wins, relative to the campaign
  const other = path.join(o.root, 'elsewhere', 'brand-kit');
  fs.mkdirSync(other, { recursive: true });
  fs.writeFileSync(path.join(o.campaign, 'engine.json'), JSON.stringify({ brand_kit: '../../elsewhere/brand-kit' }));
  assert.equal(findBrandKit(o.campaign), other);
  fs.writeFileSync(path.join(o.campaign, 'engine.json'), JSON.stringify({ brand_kit: 'brand-kit-snapshot' }));
  assert.equal(findBrandKit(o.campaign), snap);
  assert.throws(() => findBrandKit(o.campaign, { write: true }), /snapshot/);
  // nothing to find
  assert.equal(findBrandKit(fs.mkdtempSync(path.join(os.tmpdir(), 'oe-none-'))), null);
});

test('brandkit.js snapshot leaves photos/, visuals/, destinations/, jobs/ and the spend ledger out', () => {
  const o = org(), snap = path.join(o.campaign, 'brand-kit-snapshot');
  for (const f of ['photos/a.png', 'visuals/b.png', 'destinations/lisbon/step-1.webp', 'jobs/j1/job.json', 'spend.jsonl',
    'logos/mark.svg', 'brand-files.json', 'products/tin/photos/kept.png']) write(path.join(o.kit, f), 'x');
  snapshot(o.kit, snap);
  assert.deepEqual(fs.readdirSync(snap).sort(), ['DESIGN.md', 'brand-files.json', 'logos', 'products']);
  assert.ok(fs.existsSync(path.join(snap, 'products', 'tin', 'photos', 'kept.png')));
});

test('intake registers a file blocked by default; the same file with rights flags clears it and stays one row', async () => {
  const o = org(), f = write(path.join(o.src, 'Hero Couple.JPG'), 'HERO');
  let r = await run(SCRIPT, ['intake', f, '--kind', 'photo', '--tags', 'couple,hero'], { cwd: o.campaign });
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.json.kit, o.kit);
  assert.deepEqual(r.json.added.map((a) => [a.id, a.file, a.state, a.handle]), [['hero-couple', 'photos/hero-couple.jpg', 'blocked', '@brand-hero-couple']]);
  assert.deepEqual(r.json.added[0].blockers, ['rights unknown', 'people in image: consent missing', 'upload permission not recorded']);
  assert.equal(fs.readFileSync(path.join(o.kit, 'photos', 'hero-couple.jpg'), 'utf8'), 'HERO');
  const row = reg(o.kit).files[0];
  assert.deepEqual(Object.keys(row).sort(), ['added', 'alt', 'approved_by', 'destination', 'file', 'id', 'kind', 'product',
    'provenance', 'rights', 'sha256', 'status', 'tags', 'usage']);
  assert.equal('bytes' in row, false);
  assert.equal('derived_from' in row.provenance, false);
  assert.deepEqual(row.tags, ['couple', 'hero']);

  r = await run(SCRIPT, ['intake', f, ...CLEAR, '--origin', 'generated', '--alt', 'A couple on a balcony'], { cwd: o.acme });
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(r.json.updated.map((a) => [a.id, a.state]), [['hero-couple', 'candidate']]);
  assert.equal(reg(o.kit).files.length, 1);
  assert.deepEqual(reg(o.kit).files[0].tags, ['couple', 'hero']);
  assert.deepEqual(reg(o.kit).files[0].alt, { en: 'A couple on a balcony' });
});

test('intake --from walks a folder: previous/ and raw/ skipped, non-images skipped, ids take the destination and the extension', async () => {
  const o = org();
  for (const d of ['lisbon', 'porto']) for (const n of [1, 2]) write(path.join(o.src, 'dest', d, `step-${n}.webp`), `${d}${n}`);
  write(path.join(o.src, 'dest', 'lisbon', 'raw', 'step-1.png'), 'RAW');
  write(path.join(o.src, 'dest', 'lisbon', 'step-1@160.webp'), 'SMALL');
  write(path.join(o.src, 'dest', 'lisbon', 'notes.txt'), 'not an image');
  let r = await run(SCRIPT, ['intake', '--from', path.join(o.src, 'dest'), '--kind', 'destination', ...CLEAR], { cwd: o.kit });
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(r.json.added.map((a) => [a.id, a.file, a.handle, a.state]), [
    ['lisbon-step-1', 'destinations/lisbon/step-1.webp', '@dest-lisbon-step-1', 'candidate'],
    ['lisbon-step-2', 'destinations/lisbon/step-2.webp', '@dest-lisbon-step-2', 'candidate'],
    ['porto-step-1', 'destinations/porto/step-1.webp', '@dest-porto-step-1', 'candidate'],
    ['porto-step-2', 'destinations/porto/step-2.webp', '@dest-porto-step-2', 'candidate']]);
  assert.deepEqual(r.json.skipped, [{ file: 'lisbon/notes.txt', why: 'not an image' }, { file: 'lisbon/raw/', why: 'archive or raw folder' },
    { file: 'lisbon/step-1@160.webp', why: 'size variant' }]);
  assert.equal(fs.readFileSync(path.join(o.kit, 'destinations', 'porto', 'step-1.webp'), 'utf8'), 'porto1');

  // logos: same stem, two extensions; an archive of old marks; a flat-colour mark that may never run
  for (const [f, d] of [['logo.svg', 'SVG'], ['logo.png', 'PNG'], ['lockup.svg', 'LOCKUP'], ['previous/old.svg', 'OLD'],
    ['previous-map-v10/older.svg', 'OLDER'], ['alternatives/logo-flat-colors.svg', 'FLAT'], ['favicon.ico', 'ICO']]) write(path.join(o.src, 'logo', f), d);
  r = await run(SCRIPT, ['intake', '--from', path.join(o.src, 'logo'), '--kind', 'logo', '--rights', 'owned', '--people', 'none'], { cwd: o.kit });
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(r.json.added.map((a) => [a.id, a.file, a.state, a.handle]), [
    ['logo-flat-colors', 'logos/logo-flat-colors.svg', 'never-flow', null], ['lockup', 'logos/lockup.svg', 'never-flow', null],
    ['logo-png', 'logos/logo-png.png', 'never-flow', null], ['logo-svg', 'logos/logo-svg.svg', 'never-flow', null]]);
  assert.deepEqual(r.json.skipped.map((s) => s.file), ['favicon.ico', 'previous/', 'previous-map-v10/']);
  r = await run(SCRIPT, ['intake', '--from', path.join(o.src, 'logo'), '--match', 'flat-colors', '--never', 'paid,organic,landing'], { cwd: o.kit });
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(r.json.updated.map((a) => [a.id, a.never]), [['logo-flat-colors', ['paid', 'organic', 'landing', 'flow']]]);
  assert.equal(reg(o.kit).files.length, 8);
});

test('intake refuses to overwrite an id with different contents unless --replace; a changed file is blocked', async () => {
  const o = org(), a = write(path.join(o.src, 'a', 'beach.png'), 'ONE'), b = write(path.join(o.src, 'b', 'beach.png'), 'TWO');
  let r = await run(SCRIPT, ['intake', a, '--kind', 'visual', ...CLEAR], { cwd: o.kit });
  assert.equal(r.code, 0, r.stderr);
  r = await run(SCRIPT, ['intake', b, '--kind', 'visual'], { cwd: o.kit });
  assert.equal(r.code, 1);
  assert.match(r.stderr, /beach is already registered with different contents.*--replace/);
  assert.equal(r.stderr.trim().split('\n').length, 1);
  assert.equal(fs.readFileSync(path.join(o.kit, 'visuals', 'beach.png'), 'utf8'), 'ONE');
  // a new name keeps both
  r = await run(SCRIPT, ['intake', b, '--kind', 'visual', '--id', 'Beach Two'], { cwd: o.kit });
  assert.deepEqual(r.json.added.map((x) => x.file), ['visuals/beach-two.png']);
  // the kit's copy edited by hand: blocked until intake runs again
  fs.writeFileSync(path.join(o.kit, 'visuals', 'beach.png'), 'EDITED');
  r = await run(SCRIPT, ['status', '--id', 'beach'], { cwd: o.kit });
  assert.deepEqual(r.json.files[0].blockers, ['file changed since intake: run intake again']);
  r = await run(SCRIPT, ['intake', path.join(o.kit, 'visuals', 'beach.png'), '--kind', 'visual', '--replace'], { cwd: o.kit });
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(r.json.updated.map((x) => [x.id, x.state]), [['beach', 'candidate']]);
  assert.equal(reg(o.kit).files.length, 2);
});

test('intake refuses bad input with one line and writes nothing on --dry-run or inside a snapshot', async () => {
  const o = org(), f = write(path.join(o.src, 'x.png'), 'X'), txt = write(path.join(o.src, 'x.txt'), 'T');
  for (const [args, why] of [
    [[f], /needs --kind/], [[f, '--kind', 'banner'], /--kind must be one of/], [[txt, '--kind', 'photo'], /not an image/],
    [[path.join(o.src, 'nope.png'), '--kind', 'photo'], /no such file/], [[f, '--kind', 'destination'], /needs --destination/],
    [[f, '--kind', 'product'], /needs --product/], [[f, '--kind', 'photo', '--rights', 'mine'], /--rights must be one of/],
    [[f, '--kind', 'photo', '--never', 'tv'], /--never must be any of/], [[f, '--kind', 'photo', '--expires', 'soon'], /YYYY-MM-DD/],
    [[], /needs a file/]]) {
    const r = await run(SCRIPT, ['intake', ...args], { cwd: o.kit });
    assert.equal(r.code, 1, args.join(' '));
    assert.match(r.stderr, why);
    assert.equal(r.stderr.trim().split('\n').length, 1);
  }
  let r = await run(SCRIPT, ['intake', f, '--kind', 'product', '--product', 'Tin Box', ...CLEAR, '--dry-run'], { cwd: o.kit });
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(r.json.added.map((a) => [a.id, a.file, a.state]), [['tin-box-x', 'products/tin-box/refs/x.png', 'candidate']]);
  assert.equal(r.json.dry_run, true);
  assert.equal(fs.existsSync(path.join(o.kit, 'brand-files.json')), false);
  assert.equal(fs.existsSync(path.join(o.kit, 'products')), false);
  // a snapshot is a copy: never written
  const snap = path.join(o.campaign, 'brand-kit-snapshot');
  fs.mkdirSync(snap);
  r = await run(SCRIPT, ['intake', f, '--kind', 'photo'], { cwd: snap });
  assert.equal(r.code, 1);
  assert.match(r.stderr, /snapshot/);
  // from the campaign the live kit is written, not the snapshot
  r = await run(SCRIPT, ['intake', f, '--kind', 'photo'], { cwd: o.campaign });
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.json.kit, o.kit);
  assert.deepEqual(fs.readdirSync(snap), []);
  // nowhere near a brand kit
  r = await run(SCRIPT, ['intake', f, '--kind', 'photo'], { cwd: fs.mkdtempSync(path.join(os.tmpdir(), 'oe-none-')) });
  assert.match(r.stderr, /no brand-kit\/ folder/);
});

test('status, approve and block: approve needs --by and clear rights; block and an expired licence stop a file', async () => {
  const o = org(), a = write(path.join(o.src, 'a.png'), 'A'), b = write(path.join(o.src, 'b.png'), 'B'), c = write(path.join(o.src, 'c.png'), 'C');
  await run(SCRIPT, ['intake', a, '--kind', 'photo', ...CLEAR, '--tags', 'hero'], { cwd: o.kit });
  await run(SCRIPT, ['intake', b, '--kind', 'photo'], { cwd: o.kit });
  await run(SCRIPT, ['intake', c, '--kind', 'photo', '--rights', 'licensed', '--people', 'none', '--upload-ok', 'yes', '--expires', '2020-01-01'], { cwd: o.kit });
  let r = await run(SCRIPT, ['approve', 'a'], { cwd: o.kit });
  assert.match(r.stderr, /--by/);
  r = await run(SCRIPT, ['approve', 'b', '--by', 'Jo'], { cwd: o.kit });
  assert.match(r.stderr, /b cannot be approved: rights unknown/);
  r = await run(SCRIPT, ['approve', 'ghost', '--by', 'Jo'], { cwd: o.kit });
  assert.match(r.stderr, /no brand file ghost/);
  r = await run(SCRIPT, ['approve', 'a', '--by', 'Jo'], { cwd: o.campaign });
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(r.json.approved.map((x) => [x.id, x.state]), [['a', 'ready']]);
  assert.equal(reg(o.kit).files[0].approved_by, 'Jo');
  r = await run(SCRIPT, ['status'], { cwd: o.campaign });
  assert.deepEqual(r.json.counts, { ready: 1, candidate: 0, 'never-flow': 0, blocked: 2 });
  assert.deepEqual(r.json.files.find((f) => f.id === 'c').blockers, ['licence expired 2020-01-01']);
  assert.deepEqual((await run(SCRIPT, ['status', '--tag', 'hero'], { cwd: o.kit })).json.files.map((f) => f.id), ['a']);
  r = await run(SCRIPT, ['block', 'a'], { cwd: o.kit });
  assert.match(r.stderr, /--reason/);
  r = await run(SCRIPT, ['block', 'a', '--reason', 'owner dropped it'], { cwd: o.kit });
  assert.deepEqual(r.json.blocked.map((x) => [x.id, x.state, x.blockers]), [['a', 'blocked', ['blocked: owner dropped it']]]);
  r = await run(SCRIPT, ['approve', 'a', '--by', 'Jo'], { cwd: o.kit });
  assert.deepEqual(r.json.approved.map((x) => x.state), ['ready']);
});

test('prompt rules: kind filter, negated words pass, short hex and brand names are caught, a bad pattern is reported', () => {
  const kit = org().kit;
  assert.deepEqual(promptProblems(kit, 'anything'), []);
  fs.writeFileSync(path.join(kit, 'prompt-rules.json'), JSON.stringify([
    { id: 'no-hdr', kind: 'image', forbid: '\\bHDR\\b', message: 'no HDR look' },
    { id: 'light', kind: 'image', require: 'from frame (left|right)', message: 'name the light direction' },
    { id: 'one-frame', kind: 'image', require: 'no split-screen', message: 'say "no split-screen"' },
    { id: 'no-edits', kind: 'video', forbid: 'cross-dissolve|crossfade|\\bfade\\b|\\bwipe\\b', message: 'no edit words in image-to-video prompts' },
    { id: 'colour-words', forbid: '#[0-9a-fA-F]{3,8}\\b', message: 'colour words only, no hex' },
    { id: 'no-brands', forbid: '\\b(Hilton|Marriott|Gucci)\\b', message: 'no hotel or fashion brand names' },
    { id: 'people', when: '\\b(woman|man|couple)\\b', require: 'in (his|her|their) \\d0s', message: 'say how old they are' },
    { id: 'broken', forbid: '(' }]));
  const still = 'A couple in their 40s on a balcony, soft light from frame left. Negatives: no HDR, no plastic skin smoothing, no split-screen.';
  assert.deepEqual(promptProblems(kit, still, { kind: 'image' }), ['broken: prompt-rules.json has a bad pattern']);
  // a Veo image-to-video prompt: camera and motion only, so the still-only rules do not run
  assert.deepEqual(promptProblems(kit, 'Slow push in, curtains move in the breeze.', { kind: 'video' }), ['broken: prompt-rules.json has a bad pattern']);
  assert.deepEqual(promptProblems(kit, 'Slow push in, then a cross-dissolve to the sea.', { kind: 'video' }).slice(0, 1), ['no-edits: no edit words in image-to-video prompts']);
  const bad = promptProblems(kit, 'A couple at the Hilton pool, HDR look, sand in #fc9 and sea in #1B4F72.', { kind: 'image' });
  assert.deepEqual(bad, ['no-hdr: no HDR look', 'light: name the light direction', 'one-frame: say "no split-screen"',
    'colour-words: colour words only, no hex', 'no-brands: no hotel or fashion brand names', 'people: say how old they are',
    'broken: prompt-rules.json has a bad pattern']);
  // with no kind given, only the rules without a kind run
  assert.deepEqual(promptProblems(kit, 'HDR beach, no people'), ['broken: prompt-rules.json has a bad pattern']);
});
