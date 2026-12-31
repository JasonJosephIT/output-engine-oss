import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { project, run, serve, SKILLS } from './_helpers.mjs';

const SCRIPT = 'marketing-research/scripts/rem.mjs';
const A = await import(pathToFileURL(path.join(SKILLS, 'marketing-research/scripts/adlib.mjs')).href);
const FIX = path.join(import.meta.dirname, 'fixtures', 'rem');
const DAY = 86_400;
// "@10@" in a fixture is replaced by the unix time 10 days ago, so the dates never go stale.
const fixture = (name) => fs.readFileSync(path.join(FIX, name), 'utf8')
  .replace(/"@(\d+)@"/g, (_, n) => String(Math.floor(Date.now() / 1000) - Number(n) * DAY));
const meta = { brand: 'Acme' };

// A fake REM install: just enough dist/ for fill to recompute the scorecard (one row per paid channel).
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'oe-adlib-rem-'));
const REM = path.join(HOME, '5b78198b2578', 'dist');
fs.mkdirSync(path.join(REM, 'analyze'), { recursive: true });
fs.writeFileSync(path.join(REM, 'cli.js'), '');
fs.writeFileSync(path.join(REM, 'evidence.js'), 'export class EvidenceStore { items = []; unknowns = []; }');
fs.writeFileSync(path.join(REM, 'analyze', 'scorecard.js'), `export const scorecard = (s) =>
  ['meta_ads', 'google_ads', 'linkedin_ads'].map((src) => ({ channel: 'paid_' + src.split('_')[0],
    status: s.items.some((e) => e.source === src) ? 'active' : 'unknown', evidence: s.items.filter((e) => e.source === src).map((e) => e.id) }));`);

const unknowns = () => [
  { channel: 'paid_tiktok', reason: 'no library', manualCheck: 'https://t.example' },
  { channel: 'paid_meta', reason: 'SCRAPECREATORS_API_KEY not set', manualCheck: 'https://m.example' },
  { channel: 'paid_google', reason: 'SCRAPECREATORS_API_KEY not set', manualCheck: 'https://g.example' },
  { channel: 'paid_linkedin', reason: 'SCRAPECREATORS_API_KEY not set', manualCheck: 'https://l.example' },
];
function runWith(extra = {}) {
  const dir = project();
  const runDir = path.join(dir, 'research', 'acme');
  fs.mkdirSync(runDir, { recursive: true });
  const bundle = {
    brand: 'Acme', target: { domain: 'www.acme.com', aliases: [] },
    evidence: [{ id: 'E2', source: 'website', kind: 'observation', title: 'Home', data: {} }, { id: 'E9', source: 'seo', kind: 'observation', title: 'Seo', data: {} }],
    unknowns: unknowns(), content: [], sources: [], scorecard: [{ channel: 'paid_meta', status: 'unknown', evidence: [] }], ...extra,
  };
  fs.writeFileSync(path.join(runDir, 'evidence.json'), JSON.stringify(bundle));
  return { dir, read: () => JSON.parse(fs.readFileSync(path.join(runDir, 'evidence.json'), 'utf8')) };
}

const now = () => Math.floor(Date.now() / 1000);
const creative = (adv, id, fmt, last) => ({ 1: adv, 2: id, 4: fmt, 6: { 1: String(now() - 40 * DAY) }, 7: { 1: String(last) }, 12: 'Acme Inc', 14: 'acme.com' });
const creatives = [creative('AR1', 'CR1', 2, now() - DAY), creative('AR1', 'CR2', 3, now() - 90 * DAY)];
// domain: 'acme.com' | 'empty'; the fake answers like the real RPCs
const googleFake = ({ domainHit = true, status = 200 } = {}) => serve((call, res) => {
  if (status !== 200) { res.writeHead(status); res.end('boom'); return; }
  const req = JSON.parse(new URLSearchParams(call.text).get('f.req'));
  if (call.url.includes('SearchSuggestions')) return { 1: [{ 1: { 1: 'Acme Studios', 2: 'AR9', 3: 'US' } }, { 1: { 1: 'Acme Inc', 2: 'AR1', 3: 'US' } }], 3: 'x' };
  if (req[3]?.[12]) return domainHit && req[3][12][1] === 'acme.com' ? { 1: creatives, 4: '88', 5: '90' } : {};
  if (req[3]?.[13]) return { 1: creatives, 4: '2', 5: '2' };
  return {};
});
const linkedinFake = (file = 'linkedin-acme.html') => serve((call, res) => {
  res.writeHead(200, { 'content-type': 'text/html' });
  res.end(fixture(file));
});
const env = (g, l) => ({
  OE_REM_HOME: HOME, OE_BROWSER: path.join(HOME, 'no-such-browser.exe'),
  ...(g && { OE_ADLIB_GOOGLE_URL: g.url }), ...(l && { OE_ADLIB_LINKEDIN_URL: l.url }),
});

test('brandKey drops punctuation and a trailing legal suffix', () => {
  assert.equal(A.brandKey('Example App Inc'), A.brandKey('Example App'));
  assert.equal(A.brandKey('Acme Pty Ltd.'), 'acme');
  assert.notEqual(A.brandKey('Acme Studios'), A.brandKey('Acme'));
  assert.equal(A.brandKey('Co'), 'co');
});

test('parsers read Google creatives and suggestions, LinkedIn blocks, and Meta embedded JSON', () => {
  const g = A.parseGoogleCreatives({ 1: creatives, 4: '2', 5: '2' });
  assert.equal(g.total, 2);
  assert.deepEqual(g.ads.map((a) => [a.advertiserId, a.creativeId, a.format]), [['AR1', 'CR1', 'image'], ['AR1', 'CR2', 'video']]);
  assert.deepEqual(A.parseGoogleCreatives({}), { total: 0, ads: [] });
  assert.deepEqual(A.parseGoogleSuggestions({ 1: [{ 1: { 1: 'Acme Inc', 2: 'AR1', 3: 'US' } }, { 2: { 1: 'acme.fr' } }] }), [{ name: 'Acme Inc', id: 'AR1', country: 'US' }]);

  const li = A.parseLinkedin(fixture('linkedin-acme.html'));
  assert.deepEqual(li.map((a) => [a.id, a.advertiser, a.type]), [['111', 'Acme', 'SPONSORED_VIDEO'], ['112', 'Acme', 'SINGLE_IMAGE'], ['113', 'Acme Studios', 'SINGLE_IMAGE']]);
  assert.equal(li[0].headline, 'Ship faster & safer');
  assert.deepEqual(A.parseLinkedin(fixture('linkedin-none.html')), []);

  const m = A.extractMeta(fixture('meta-keyword-acme.html'));
  assert.equal(m.ads.length, 3);
  assert.equal(m.count, 50001);
  assert.equal(A.metaPages(m.ads, 'Acme').page.id, '777');
  assert.equal(A.extractMeta(fixture('meta-blocked.html')).ads.length, 0);
});

test('fill: Google by domain and LinkedIn exact match merge as REM evidence, ids continue, unknowns go', async () => {
  const g = await googleFake(), l = await linkedinFake();
  const { dir, read } = runWith();
  const r = await run(SCRIPT, ['fill', '--run', 'research/acme'], { cwd: dir, env: env(g, l) });
  await g.close(); await l.close();
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(r.json.filled.map((f) => [f.channel, f.id, f.source]), [['paid_google', 'E10', 'google_ads'], ['paid_linkedin', 'E11', 'linkedin_ads']]);
  assert.deepEqual(r.json.still_unknown.map((u) => u.channel), ['paid_meta']);
  assert.match(r.json.still_unknown[0].reason, /OE_BROWSER does not exist/);
  assert.equal(r.json.still_unknown[0].manualCheck, 'https://m.example');
  assert.equal(r.json.scorecard_stale, false);
  assert.deepEqual(r.json.scorecard.map((s) => s.channel).sort(), ['paid_google', 'paid_linkedin']);

  const b = read();
  assert.deepEqual(b.unknowns.map((u) => u.channel), ['paid_tiktok', 'paid_meta']);
  assert.match(b.unknowns[1].reason, /^SCRAPECREATORS_API_KEY not set; adlib \(no key\): OE_BROWSER does not exist/);
  assert.equal(b.unknowns[1].manualCheck, 'https://m.example');
  const ge = b.evidence.find((e) => e.id === 'E10');
  assert.equal(ge.kind, 'observation');
  assert.equal(ge.data.matchedBy, 'domain');
  assert.equal(ge.data.estimate, 88);
  assert.equal(ge.data.shownLast30d, 1);
  assert.equal(ge.data.collector, 'output-engine adlib (no key)');
  assert.equal(ge.data.method, 'http');
  assert.match(ge.title, /^Google ads: ~88 ads pointing at acme.com/);
  const le = b.evidence.find((e) => e.id === 'E11');
  assert.equal(le.data.sample.length, 2);
  assert.deepEqual(le.data.otherAdvertisersMatched, ['Acme Studios']);
  assert.equal(le.data.sample[0].headline, 'Ship faster & safer');
  assert.deepEqual(b.content.map((c) => [c.id, c.evidence, c.platform]), [
    ['google:CR1', 'E10', 'google_ads'], ['google:CR2', 'E10', 'google_ads'], ['liad:111', 'E11', 'linkedin_ads'], ['liad:112', 'E11', 'linkedin_ads']]);
  assert.equal(b.content[0].status, 'active');
  assert.equal(b.content[1].status, 'inactive');
  assert.deepEqual(b.sources.map((s) => [s.source, s.status]), [['adlib_meta', 'error'], ['adlib_google', 'ok'], ['adlib_linkedin', 'ok']]);
  assert.equal(b.scorecard.length, 3);
});

test('fill: Google falls back from an empty domain result to the exact advertiser name', async () => {
  const g = await googleFake({ domainHit: false });
  const { dir, read } = runWith();
  const r = await run(SCRIPT, ['fill', '--run', 'research/acme', '--only', 'google'], { cwd: dir, env: env(g) });
  await g.close();
  assert.equal(r.code, 0, r.stderr);
  const e = read().evidence.find((x) => x.id === 'E10');
  assert.equal(e.data.matchedBy, 'advertiser_name');
  assert.deepEqual(e.data.advertiser, { id: 'AR1', name: 'Acme Inc', country: 'US' });
  assert.match(e.title, /by Acme Inc/);
  assert.equal(e.url, 'https://adstransparency.google.com/advertiser/AR1?region=anywhere');
  assert.equal(read().content[0].url, 'https://adstransparency.google.com/advertiser/AR1/creative/CR1?region=anywhere');
  assert.ok(g.calls.some((c) => c.url.includes('SearchSuggestions')));
});

test('fill: a checked library with no ads is evidence that says what was checked', async () => {
  const g = await googleFake({ domainHit: false });
  g.calls.length = 0;
  const l = await linkedinFake('linkedin-none.html');
  const { dir, read } = runWith({ brand: 'Nobody Corp' });
  const r = await run(SCRIPT, ['fill', '--run', 'research/acme', '--only', 'google,linkedin'], { cwd: dir, env: env(g, l) });
  await g.close(); await l.close();
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.json.filled.length, 2);
  const b = read();
  assert.match(b.evidence.find((e) => e.source === 'google_ads').data.note, /Checked domain acme.com and exact advertiser name "Nobody Corp" only/);
  assert.match(b.evidence.find((e) => e.source === 'linkedin_ads').title, /none found for advertiser "Nobody Corp"/);
  assert.deepEqual(b.unknowns.map((u) => u.channel), ['paid_tiktok', 'paid_meta']);
});

test('fill: an HTTP 500 keeps that unknown with the failure in its reason; the others still fill', async () => {
  const g = await googleFake({ status: 500 }), l = await linkedinFake();
  const { dir, read } = runWith();
  const r = await run(SCRIPT, ['fill', '--run', 'research/acme', '--only', 'google,linkedin'], { cwd: dir, env: env(g, l) });
  await g.close(); await l.close();
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(r.json.filled.map((f) => f.channel), ['paid_linkedin']);
  assert.match(r.json.still_unknown[0].reason, /HTTP 500/);
  const b = read();
  const u = b.unknowns.find((x) => x.channel === 'paid_google');
  assert.match(u.reason, /^SCRAPECREATORS_API_KEY not set; adlib \(no key\): .*HTTP 500/);
  assert.equal(u.manualCheck, 'https://g.example');
  // a second run replaces the earlier adlib note instead of stacking another
  const r2 = await run(SCRIPT, ['fill', '--run', 'research/acme', '--only', 'google'], { cwd: dir, env: { ...env(null, null), OE_ADLIB_GOOGLE_URL: 'http://127.0.0.1:1' } });
  assert.equal(r2.code, 0, r2.stderr);
  assert.equal((read().unknowns.find((x) => x.channel === 'paid_google').reason.match(/adlib \(no key\)/g) || []).length, 1);
});

test('fill: only channels still unknown run; --force re-checks and appends a new id', async () => {
  const g = await googleFake(), l = await linkedinFake();
  const { dir, read } = runWith();
  const args = ['fill', '--run', 'research/acme', '--only', 'google'];
  await run(SCRIPT, args, { cwd: dir, env: env(g, l) });
  g.calls.length = 0;
  let r = await run(SCRIPT, args, { cwd: dir, env: env(g, l) });
  assert.deepEqual(r.json.filled, []);
  assert.equal(g.calls.length, 0, 'no request for a channel that is not unknown');
  r = await run(SCRIPT, [...args, '--force'], { cwd: dir, env: env(g, l) });
  await g.close(); await l.close();
  assert.equal(r.json.filled[0].id, 'E11');
  assert.equal(read().evidence.filter((e) => e.source === 'google_ads').length, 2);
  assert.equal(read().content.filter((c) => c.id === 'google:CR1').length, 1, 'content is not duplicated');
});

test('fill without REM installed keeps the old scorecard and says so', async () => {
  const l = await linkedinFake();
  const { dir, read } = runWith();
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'oe-adlib-empty-'));
  const r = await run(SCRIPT, ['fill', '--run', 'research/acme', '--only', 'linkedin'], { cwd: dir, env: { ...env(null, l), OE_REM_HOME: empty } });
  await l.close();
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.json.scorecard_stale, true);
  assert.deepEqual(read().scorecard, [{ channel: 'paid_meta', status: 'unknown', evidence: [] }]);
});

test('fill: OE_BROWSER at a missing file leaves paid_meta unknown with a clear reason, exit 0', async () => {
  const { dir, read } = runWith();
  const r = await run(SCRIPT, ['fill', '--run', 'research/acme', '--only', 'meta'], { cwd: dir, env: env() });
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(r.json.filled, []);
  assert.match(r.json.still_unknown[0].reason, /OE_BROWSER does not exist: .*no-such-browser/);
  assert.ok(read().unknowns.some((u) => u.channel === 'paid_meta'));
});

test('fill rejects unknown channels and a missing run', async () => {
  const { dir } = runWith();
  let r = await run(SCRIPT, ['fill', '--run', 'research/acme', '--only', 'tiktok'], { cwd: dir, env: env() });
  assert.equal(r.code, 1);
  assert.match(r.stderr, /unknown channel\(s\): tiktok/);
  r = await run(SCRIPT, ['fill', '--run', 'research/none'], { cwd: dir, env: env() });
  assert.match(r.stderr, /no evidence.json/);
});

const pages = (blocked) => async (url) => fixture(blocked ? 'meta-blocked.html'
  : url.includes('keyword_unordered') ? 'meta-keyword-acme.html'
    : url.includes('active_status=active') ? 'meta-page-active-acme.html' : 'meta-page-all-acme.html');

test('collectMeta: picks the exact page, counts from the page views, never from keyword results', async () => {
  const seen = [];
  const get = pages();
  const r = await A.collectMeta(meta, async (url) => { seen.push(url); return get(url); });
  assert.equal(r.method, 'browser');
  assert.match(seen[1], /view_all_page_id=777&search_type=page/);
  const d = r.evidence.data;
  assert.equal(d.totalInLibrary, 120);
  assert.equal(d.activeNow, 7);
  assert.ok(d.landingPages['acme.example/app'] >= 1, 'landing pages tallied by host + path');
  assert.equal(d.note, undefined, 'one page of that name: no same-name warning');
  assert.equal(d.sampled, 2);
  assert.equal(d.launchedLast30d, 1);
  assert.deepEqual(d.page, { id: '777', name: 'Acme', likes: 1234 });
  assert.equal(d.longestRunning[0].runningDays, 100);
  assert.match(r.evidence.title, /^Meta ads: 120 ads in library, 7 active now, 1 launched in last 30d \(sample of 2\)/);
  assert.equal(r.evidence.url, 'https://www.facebook.com/ads/library/?active_status=all&ad_type=all&country=ALL&view_all_page_id=777');
  assert.deepEqual(r.content.map((c) => [c.id, c.status]), [['meta:2', 'active'], ['meta:4', 'inactive']]);
  assert.equal(r.content[0].thumb, 'https://img.example/2.jpg');
  assert.equal(r.content[0].url, 'https://www.facebook.com/ads/library/?id=2');
});

test('collectMeta: no exact page, or no embedded ad JSON, throws a reason that names what it saw', async () => {
  await assert.rejects(A.collectMeta(meta, async () => fixture('meta-keyword-nomatch.html')), /no Meta page matched "Acme" exactly \(candidates: Other Co, Acme Labs\)/);
  await assert.rejects(A.collectMeta(meta, pages(true)), /held no ad data \(login wall, block or layout change\)/);
});

test('mergeResult never reuses an id and keeps unknowns of other channels', () => {
  const bundle = { evidence: [{ id: 'E4' }], unknowns: unknowns(), content: [{ id: 'meta:2', url: 'u' }] };
  const r = { method: 'browser', evidence: { source: 'meta_ads', kind: 'observation', title: 't', data: {} }, content: [{ id: 'meta:2', url: 'u' }, { id: 'meta:3', url: 'u3' }] };
  const e = A.mergeResult(bundle, A.CHANNELS.meta, r);
  assert.equal(e.id, 'E5');
  assert.deepEqual(bundle.content.map((c) => c.id), ['meta:2', 'meta:3']);
  assert.equal(bundle.unknowns.length, 3);
});

// ---- cases from the branch review ---------------------------------------------------------------------

test('names with no latin letters or digits never match each other', () => {
  assert.equal(A.sameName('Acme Inc', 'acme'), true);
  assert.equal(A.sameName('株式会社', 'Компания'), false);
  assert.equal(A.metaPages([{ ad_archive_id: '1', page_id: '9', page_name: '株式会社' }], 'Компания').page, null);
});

test('Google total is the count Google gave ("50000+" reads as 50000), never the sample size', () => {
  const one = [{ 1: 'AR1', 2: 'CR1', 4: 3, 12: 'Acme Inc' }];
  assert.equal(A.parseGoogleCreatives({ 1: one, 4: '50000+' }).total, 50000);
  assert.equal(A.parseGoogleCreatives({}).total, 0);
  assert.throws(() => A.parseGoogleCreatives({ 1: one }), /no total count/);
});

test('fill: a LinkedIn page with neither results nor the empty state keeps the unknown', async () => {
  const l = await linkedinFake('linkedin-blocked.html');
  const { dir, read } = runWith();
  const r = await run(SCRIPT, ['fill', '--run', 'research/acme', '--only', 'linkedin'], { cwd: dir, env: env(null, l) });
  await l.close();
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(r.json.filled, []);
  assert.match(r.json.still_unknown[0].reason, /no results markup/);
  assert.ok(read().unknowns.some((u) => u.channel === 'paid_linkedin'));
  assert.ok(!read().evidence.some((e) => e.source === 'linkedin_ads'));
});

test('fill --force: the scorecard reads the newest item, and a failed re-check is "failed", not unknown', async () => {
  const l = await linkedinFake();
  const { dir, read } = runWith();
  const args = ['fill', '--run', 'research/acme', '--only', 'linkedin'];
  const first = await run(SCRIPT, args, { cwd: dir, env: env(null, l) });
  const again = await run(SCRIPT, [...args, '--force'], { cwd: dir, env: env(null, l) });
  await l.close();
  assert.equal(again.code, 0, again.stderr);
  assert.notEqual(again.json.filled[0].id, first.json.filled[0].id);
  assert.deepEqual(read().scorecard.find((r) => r.channel === 'paid_linkedin').evidence, [again.json.filled[0].id]);
  const dead = await run(SCRIPT, [...args, '--force'], { cwd: dir, env: { ...env(), OE_ADLIB_LINKEDIN_URL: 'http://127.0.0.1:9' } });
  assert.equal(dead.code, 0, dead.stderr);
  assert.deepEqual(dead.json.still_unknown, []);
  assert.equal(dead.json.failed[0].channel, 'paid_linkedin');
});
