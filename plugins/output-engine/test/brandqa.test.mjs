import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { run } from './_helpers.mjs';

const SCRIPT = 'brand-kit/scripts/brand-qa.mjs';
const FIX = path.join(import.meta.dirname, 'fixtures');
const read = (...p) => fs.readFileSync(path.join(FIX, ...p), 'utf8').replace(/\r\n/g, '\n'); // a Windows checkout has CRLF
const clean = read('brand-clean.md');

function tmp(text) {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'oe-brand-')), 'DESIGN.md');
  fs.writeFileSync(f, text);
  return f;
}
const has = (list, re) => list.some((m) => re.test(m));

test('brand-qa: a complete DESIGN.md passes', async () => {
  const r = await run(SCRIPT, [path.join(FIX, 'brand-clean.md')]);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.equal(r.json.ok, true);
  assert.deepEqual(r.json.errors, []);
  assert.equal(r.json.contrast.length, 2);
});

test('brand-qa: Windows line endings and a BOM give the same answer', async () => {
  const unix = clean.replace(/\r\n/g, '\n');
  const want = (await run(SCRIPT, [tmp(unix)])).json, got = await run(SCRIPT, [tmp('\uFEFF' + unix.replace(/\n/g, '\r\n'))]);
  assert.equal(got.code, 0, got.stdout + got.stderr);
  assert.deepEqual([got.json.errors, got.json.warnings, got.json.contrast], [want.errors, want.warnings, want.contrast]);
});

test('brand-qa: Example Community defects (contrast, typo, paid font, missing section)', async () => {
  const r = await run(SCRIPT, [path.join(FIX, 'brand-example-community.md')]);
  assert.equal(r.code, 1);
  const e = r.json.errors;
  assert.ok(has(e, /Ember on White.*4\.0\d:1.*body/), e.join('\n'));
  assert.ok(has(e, /Marigold on White.*1\.7\d:1.*graphic/), e.join('\n'));
  assert.ok(has(e, /misspelling: "Secondry"/));
  assert.ok(has(e, /missing section: Typography/));
  assert.ok(has(e, /Harrowgate Slab Bold.*fallback/));
  assert.ok(!has(e, /Ember on Black/), 'ember on black passes');
  assert.ok(r.json.warnings.length > 0, 'TBDs are warnings');
});

test('brand-qa: HEX and RGB that disagree, and duplicate swatches', async () => {
  const text = clean
    .replace('| #1B2A41 | 27/42/65 |', '| #1B2A41 | 27/42/66 |')
    .replace('| Cream | background | #FFF8E7 | 255/248/231 |', '| Cream | background | #1B2A41 | 27/42/65 |');
  const r = await run(SCRIPT, [tmp(text)]);
  assert.equal(r.code, 1);
  assert.ok(has(r.json.errors, /Navy.*HEX #1B2A41.*RGB 27\/42\/66/), r.json.errors.join('\n'));
  assert.ok(has(r.json.errors, /Cream.*same value as Navy/));
});

test('brand-qa: placeholders, foreign brand names, missing Source lines', async () => {
  const text = clean
    .replace('A loaf shaped like a harbour wall.', 'Lorem ipsum, see the Northwind guide.')
    .replace('Morning light, flour dust, hands at work.\n\nSource: process/03-stylescapes.md', 'Morning light.');
  const r = await run(SCRIPT, [tmp(text), '--foreign', 'Northwind,Example Community']);
  assert.equal(r.code, 1);
  assert.ok(has(r.json.errors, /placeholder.*lorem/i), r.json.errors.join('\n'));
  assert.ok(has(r.json.errors, /other brand.*Northwind/));
  assert.ok(has(r.json.errors, /Imagery style.*no Source line/));
});

test('brand-qa: a pairing naming an unknown colour is an error', async () => {
  const r = await run(SCRIPT, [tmp(clean.replace('| Cream | Navy | body |', '| Gold | Navy | body |'))]);
  assert.equal(r.code, 1);
  assert.ok(has(r.json.errors, /Gold.*not in the colour table/));
});

test('brand-qa: a missing file exits 2 with a reason', async () => {
  const r = await run(SCRIPT, ['/nonexistent/DESIGN.md']);
  assert.equal(r.code, 2);
  assert.match(r.stderr, /cannot read/);
});

test('brand-qa: the common base is required, and principles say when they may be broken', async () => {
  const text = clean
    .replace(/## Legal[\s\S]*?(?=## Never)/, '')
    .replace('| A late-opening event |', '|  |');
  const r = await run(SCRIPT, [tmp(text)]);
  assert.equal(r.code, 1);
  assert.ok(has(r.json.errors, /missing section: Legal/), r.json.errors.join('\n'));
  assert.ok(has(r.json.warnings, /Morning, not night.*when breaking/i), r.json.warnings.join('\n'));
});

test('brand-qa: an asset may bend only when it is famous and unique', async () => {
  const r = await run(SCRIPT, [tmp(clean.replace('| Navy | building | no | no |', '| Navy | building | no | yes |'))]);
  assert.equal(r.code, 1);
  assert.ok(has(r.json.errors, /Brand assets: Navy.*famous and unique/), r.json.errors.join('\n'));
});

// Child guides: copy a fixture folder so the guide's relative DESIGN.md and entry paths resolve.
function tree(sub, edit = (s) => s) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oe-guide-'));
  fs.cpSync(path.join(FIX, sub), dir, { recursive: true });
  return dir;
}
const CAMPAIGN = 'campaign-guide.md';


test('brand-qa campaign: a clean campaign guide passes against its DESIGN.md', async () => {
  const dir = tree('campaign');
  const r = await run(SCRIPT, [path.join(dir, CAMPAIGN), '--kind', 'campaign']);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.deepEqual(r.json.errors, []);
});

test('brand-qa campaign: unregistered rules, unbendable assets, missing approver and end date', async () => {
  const dir = tree('campaign');
  const f = path.join(dir, CAMPAIGN);
  fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n')
    .replace('ends: 2099-12-31\n', '')
    .replace('| Morning, not night | Dusk light and lamp glow | The campaign is about evenings | Sam Lee |',
      '| Be nocturnal | Dusk light | Evenings |  |')
    .replace('| Loaf mark | Mark drawn as a lit window |', '| Navy | Navy swapped for black |'));
  const r = await run(SCRIPT, [f, '--kind', 'campaign']);
  assert.equal(r.code, 1);
  const e = r.json.errors.join('\n');
  assert.match(e, /Break register: "Be nocturnal" names no guiding principle or brand asset/);
  assert.match(e, /Break register: Be nocturnal: no Approved by/);
  assert.match(e, /Break register: Navy is a brand asset that may not bend/);
  assert.match(e, /no ends: date/);
});

test('brand-qa product: a clean range guide passes; a missing product entry is a warning', async () => {
  const dir = tree('brand-kit');
  const f = path.join(dir, 'products/morning-loaves/guide.md');
  let r = await run(SCRIPT, [f, '--kind', 'product']);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  fs.rmSync(path.join(dir, 'products/morning-loaves/sourdough/product.md'));
  r = await run(SCRIPT, [f, '--kind', 'product']);
  assert.equal(r.code, 0);
  assert.ok(has(r.json.warnings, /Products: sourdough\/product\.md does not exist/), r.json.warnings.join('\n'));
});

test('brand-qa product: missing sections and a missing DESIGN.md are errors', async () => {
  const dir = tree('brand-kit');
  fs.rmSync(path.join(dir, 'DESIGN.md'));
  const f = path.join(dir, 'products/morning-loaves/guide.md');
  fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n').replace(/## Variant system[\s\S]*?(?=## Voice)/, ''));
  const r = await run(SCRIPT, [f, '--kind', 'product']);
  assert.equal(r.code, 1);
  assert.ok(has(r.json.errors, /missing section: Variant system/));
  assert.ok(has(r.json.errors, /cannot read DESIGN\.md/), r.json.errors.join('\n'));
});

test('brand-qa campaign: an ends: value that is not a date is an error', async () => {
  const dir = tree('campaign');
  const f = path.join(dir, CAMPAIGN);
  fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n').replace('ends: 2099-12-31', 'ends: <YYYY-MM-DD>'));
  const r = await run(SCRIPT, [f, '--kind', 'campaign']);
  assert.equal(r.code, 1);
  assert.ok(has(r.json.errors, /ends: "<YYYY-MM-DD>" is not a date/), r.json.errors.join('\n'));
});
