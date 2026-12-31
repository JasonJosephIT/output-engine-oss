import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { serve, run } from './_helpers.mjs';

const SCRIPT = 'campaign-links/scripts/links.mjs';
const FIXTURE = path.join(import.meta.dirname, 'fixtures', 'campaign-links');

// a copy of the fixture campaign; edit(links) may change links.json before the run
const campaign = (edit) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oe-links-'));
  fs.cpSync(FIXTURE, dir, { recursive: true });
  if (edit) {
    const file = path.join(dir, 'links', 'links.json'), links = JSON.parse(fs.readFileSync(file, 'utf8'));
    edit(links, dir);
    fs.writeFileSync(file, JSON.stringify(links));
  }
  return dir;
};

test('check passes a valid link plan and its landing specs', async () => {
  const r = await run(SCRIPT, ['check'], { cwd: campaign() });
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(r.json, { ok: true, links: 3, pages: 2, problems: [] });
});

test('check lists every problem: ids, paths, UTMs, personal data, expiry, short codes, missing pages', async () => {
  const dir = campaign((l, d) => {
    l.links.push({ id: 'ag1-final', use: 'dup', path: 'go/no-slash', utm_content: 'AG2' });
    l.links.push({ id: 'zip', use: 'pii', path: '/visit?zip=00000', utm_content: 'x' });
    l.links.push({ id: 'other', use: 'wrong campaign', path: '/', utm: { source: 'flyer', medium: 'print', campaign: 'other' } });
    l.links.push({ id: 'dated', use: 'no after', path: '/', utm_content: 'd', expires: '2026-10-22T17:00:00-04:00' });
    l.links.push({ id: 'short2', use: 'dup code', path: '/', utm_content: 's', short: 'exc' });
    l.links.push({ id: 'ghost', use: 'missing page', path: '/go/ghost', utm_content: 'g' });
    const spec = path.join(d, 'links', 'landing', 'prepare-your-visit.json'), s = JSON.parse(fs.readFileSync(spec, 'utf8'));
    s.content = [{ type: 'CTA', props: { label: 'x', href: '/' } }, { type: 'Carousel', props: {} }];
    fs.writeFileSync(spec, JSON.stringify(s));
  });
  const r = await run(SCRIPT, ['check'], { cwd: dir });
  assert.equal(r.code, 1);
  const text = r.json.problems.join('\n');
  for (const want of [/duplicate id ag1-final/, /go\/no-slash.*must start with \//, /AG2.*lowercase/, /zip.*personal data/,
    /utm_campaign other.*demo26-c1-visit-prep/, /dated.*expires without after/, /short code exc.*used twice/,
    /ghost.*no landing spec landing\/ghost\.json/, /prepare-your-visit\.json.*Hero.*h1/, /block Carousel is not one of/])
    assert.match(text, want);
});

test('export writes the files the site reads, the redirects and the Ads URL rows', async () => {
  const dir = campaign(), to = fs.mkdtempSync(path.join(os.tmpdir(), 'oe-site-'));
  const r = await run(SCRIPT, ['export', '--to', to], { cwd: dir });
  assert.equal(r.code, 0, r.stderr);
  const out = path.join(to, 'demo26-c1-visit-prep');
  assert.deepEqual(fs.readdirSync(path.join(out, 'landing')).sort(), ['early-entry-example-county.json', 'prepare-your-visit.json']);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(out, 'redirects.json'), 'utf8')), [{ code: 'exc',
    to: '/go/early-entry-example-county?utm_source=flyer&utm_medium=print&utm_campaign=demo26-c1-visit-prep&utm_content=example-county',
    expires: '2026-11-01T19:00:00-04:00', after: '/go/prepare-your-visit' }]);
  // Google Ads rows: the Final URL stays clean; the UTMs ride in the campaign's Final URL suffix
  const csv = fs.readFileSync(path.join(dir, 'links', 'ads-urls.csv'), 'utf8').trim().split('\n');
  assert.equal(csv[0], 'id,use,final_url,final_url_suffix,short_url');
  assert.equal(csv[1], 'ag1-final,asset group C1 final URL,https://events.example.com/go/prepare-your-visit,' +
    'utm_source=google&utm_medium=cpc&utm_campaign=demo26-c1-visit-prep&utm_content=ag1,');
  assert.match(csv[3], /^flyer-county,"printed flyer, Example County",.*,https:\/\/events\.example\.com\/r\/exc$/);
});

test('check --live fetches each page and compares its h1 with the spec', async () => {
  const site = await serve((call, res) => {
    const page = { '/go/prepare-your-visit': '<h1>Prepare for your visit</h1>',
      '/go/early-entry-example-county': '<h1 class="x">Something else</h1>', '/exhibits': '<h1>Exhibits</h1>' }[call.url.split('?')[0]];
    if (!page) return undefined;
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(page);
  });
  const dir = campaign((l) => { l.base = site.url; });
  const r = await run(SCRIPT, ['check', '--live'], { cwd: dir });
  await site.close();
  assert.equal(r.code, 1);
  assert.deepEqual(r.json.problems, ['flyer-county: page h1 "Something else" does not match the spec\'s "Early entry in Example County: Oct 19 to Nov 1"']);
});

// ---- v2: languages, WhatsApp, commercial blocks, draft vs strict ----
const BRAND = 'brand-kit/scripts/brand-files.mjs';
const put = (file, data) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, typeof data === 'string' ? data : JSON.stringify(data, null, 2)); return file; };
const t3 = (en) => ({ en, fr: `${en} (fr)`, ht: `${en} (ht)` });

// <tmp>/acme/brand-kit + <tmp>/acme/lisbon: a three-language travel campaign. The hero photo is a cleared
// candidate, the price claim is not reviewed and the translations are not reviewed: fine for a draft, not for export.
const travel = async (edit) => {
  const top = fs.mkdtempSync(path.join(os.tmpdir(), 'oe-travel-')), kit = path.join(top, 'acme', 'brand-kit'), dir = path.join(top, 'acme', 'lisbon');
  fs.mkdirSync(kit, { recursive: true });
  put(path.join(dir, 'engine.json'), { name: 'Lisbon', slug: 'lisbon-spring-2027' });
  const go = (args) => run(BRAND, args, { cwd: dir });
  await go(['intake', put(path.join(top, 'src', 'step-1.webp'), 'HERO'), '--kind', 'destination', '--destination', 'lisbon',
    '--rights', 'ai-generated', '--people', 'fictional-ai', '--upload-ok', 'yes']);
  await go(['intake', put(path.join(top, 'src', 'street.jpg'), 'STREET'), '--kind', 'photo']);
  await go(['intake', put(path.join(top, 'src', 'mark.svg'), 'MARK'), '--kind', 'logo', '--rights', 'owned', '--people', 'none']);
  const strategy = { schema: 1, ads: [{ id: 'a1-h1-reel15' }], claims: [
    { id: 'c-price', type: 'price', status: 'not-reviewed', reviewer: null, expires: '2099-01-01' },
    { id: 'c-window', type: 'availability', status: 'approved', reviewer: 'Jo', expires: '2099-01-01' }] };
  const plan = { campaign: 'lisbon-spring-2027', base: 'https://travel.example.com', locales: { en: '/en', fr: '/fr', ht: '/kr' },
    whatsapp: '+15550100200', links: [
      { id: 'a1-h1-reel15-meta-paid-reel-en', ad: 'a1-h1-reel15', locale: 'en', path: '/go/lisbon-spring',
        utm: { source: 'meta', medium: 'paid_social', content: 'a1-h1-reel15-meta-paid-reel-en', term: 'couples' } },
      { id: 'a1-h1-reel15-meta-paid-reel-ht', ad: 'a1-h1-reel15', locale: 'ht', path: '/go/lisbon-spring', short: 'lis',
        utm: { source: 'meta', medium: 'paid_social', content: 'a1-h1-reel15-meta-paid-reel-ht' } },
      { id: 'bio', use: 'no ad: free utm content', locale: 'fr', path: '/go/lisbon-spring', utm: { source: 'instagram', medium: 'organic_social', content: 'profile' } },
      { id: 'cta-en', locale: 'en', wa: { ref: 'lis-en', text: 'Hello, I would like help planning a Lisbon trip (ref LIS-EN).' } },
      { id: 'cta-fr', locale: 'fr', wa: { ref: 'lis-fr', text: 'Bonjour, je voudrais organiser un voyage à Lisbonne (réf LIS-FR).' } },
      { id: 'cta-ht', locale: 'ht', short: 'lis-wa', wa: { ref: 'lis-ht', text: 'Bonjou, mwen ta renmen planifye yon vwayaj Lizbòn (ref LIS-HT).' } }] };
  const page = { root: { props: { title: t3('Lisbon on foot'), description: t3('Two walking routes in one booking.'), locales: ['en', 'fr', 'ht'],
      translation_reviewed: { fr: false, ht: false }, noindex: true, conversion: 'enquiry_submitted', claims: ['c-window'] } },
    content: [
      { type: 'Hero', props: { h1: t3('Lisbon on foot, one street at a time'), sub: t3('Tiled streets and a river view.'),
        image: 'brand:lisbon-step-1', image_alt: t3('Two walkers on a tiled stairway') } },
      { type: 'ProofStrip', props: { items: [{ label: t3('A local guide leads it') }, { label: t3('Tours run from March'), claim: 'c-window' }] } },
      { type: 'PackageTiers', props: { tiers: [{ level: 'lower', name: 'Option one', area: t3('Alfama'), suits: t3('Couples'),
          price: { min_usd: 100, max_usd: 200, unit: 'per-room-per-night', covers: t3('Room only'), source: 'supplier site', checked_on: '2026-10-05' } }],
        disclaimer: t3('Example prices only.'), claim: 'c-price' } },
      { type: 'InquiryBar', props: { prefill: { where: 'lisbon' }, label: t3('Check dates') } },
      { type: 'FAQ', props: { items: [{ q: t3('Do I need to print the ticket?'), a: t3('No.') }] } },
      { type: 'CTA', props: { label: t3('Message the guide'), link: { en: 'cta-en', fr: 'cta-fr', ht: 'cta-ht' } } },
      { type: 'Sources', props: { links: ['https://example.com/tour-terms/'] } }] };
  edit?.({ plan, page, strategy, dir, kit, top });
  put(path.join(dir, 'strategy', 'plan.json'), strategy);
  put(path.join(dir, 'links', 'links.json'), plan);
  put(path.join(dir, 'links', 'landing', 'lisbon-spring.json'), page);
  return { top, kit, dir };
};

test('a draft passes with a candidate hero image, an unreviewed claim and unreviewed translations; --strict and export refuse them', async () => {
  const { dir, top } = await travel();
  let r = await run(SCRIPT, ['check'], { cwd: dir });
  assert.equal(r.code, 0, JSON.stringify(r.json?.problems));
  assert.deepEqual(r.json, { ok: true, links: 6, pages: 1, problems: [] });
  r = await run(SCRIPT, ['check', '--strict'], { cwd: dir });
  assert.equal(r.code, 1);
  assert.deepEqual(r.json.problems, [
    'landing/lisbon-spring.json: the fr translation is not reviewed (root.props.translation_reviewed.fr)',
    'landing/lisbon-spring.json: the ht translation is not reviewed (root.props.translation_reviewed.ht)',
    'landing/lisbon-spring.json: Hero.image brand:lisbon-step-1 is not approved (brand-files.mjs approve)',
    'landing/lisbon-spring.json: PackageTiers: claim c-price is not approved by a named reviewer']);
  r = await run(SCRIPT, ['export', '--to', path.join(top, 'site')], { cwd: dir });
  assert.equal(r.code, 1);
  assert.match(r.stderr, /fix these first.*translation is not reviewed/);
  assert.equal(fs.existsSync(path.join(top, 'site')), false);
});

test('export of a cleared plan: locale prefixes (ht serves at /kr), wa.me short links, the wider CSV and the hero image', async () => {
  const { dir, top } = await travel(({ page, strategy }) => {
    page.root.props.translation_reviewed = { fr: true, ht: true };
    Object.assign(strategy.claims[0], { status: 'approved', reviewer: 'Counsel' });
  });
  await run(BRAND, ['approve', 'lisbon-step-1', '--by', 'Jo'], { cwd: dir });
  let r = await run(SCRIPT, ['check', '--strict'], { cwd: dir });
  assert.equal(r.code, 0, JSON.stringify(r.json?.problems));
  r = await run(SCRIPT, ['export', '--to', path.join(top, 'site')], { cwd: dir });
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.json.media, 1);
  const out = path.join(top, 'site', 'lisbon-spring-2027');
  assert.equal(fs.readFileSync(path.join(out, 'media', 'lisbon-step-1.webp'), 'utf8'), 'HERO');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(out, 'redirects.json'), 'utf8')), [
    { code: 'lis', to: '/kr/go/lisbon-spring?utm_source=meta&utm_medium=paid_social&utm_campaign=lisbon-spring-2027&utm_content=a1-h1-reel15-meta-paid-reel-ht' },
    { code: 'lis-wa', to: 'https://wa.me/15550100200?text=' + encodeURIComponent('Bonjou, mwen ta renmen planifye yon vwayaj Lizbòn (ref LIS-HT).') }]);
  const csv = fs.readFileSync(path.join(dir, 'links', 'ads-urls.csv'), 'utf8').trim().split('\n');
  assert.equal(csv[0], 'id,use,final_url,final_url_suffix,short_url,locale,url_params,wa_url');
  assert.equal(csv[1], 'a1-h1-reel15-meta-paid-reel-en,,https://travel.example.com/en/go/lisbon-spring,,,en,' +
    'utm_source=meta&utm_medium=paid_social&utm_campaign=lisbon-spring-2027&utm_content=a1-h1-reel15-meta-paid-reel-en&utm_term=couples,');
  assert.match(csv[2], /^a1-h1-reel15-meta-paid-reel-ht,,https:\/\/travel\.example\.com\/kr\/go\/lisbon-spring,,https:\/\/travel\.example\.com\/r\/lis,ht,/);
  assert.match(csv[4], /^cta-en,,,,,en,,https:\/\/wa\.me\/15550100200\?text=Hello%2C%20I%20would/);
  assert.match(csv[6], /^cta-ht,,,,https:\/\/travel\.example\.com\/r\/lis-wa,ht,,https:\/\/wa\.me\/15550100200\?text=Bonjou/);
});

test('an ad:<id> hero image: a declared ad is enough for a draft; strict needs the ad approved and its landing-hero final', async () => {
  const { dir, top } = await travel(({ page, strategy }) => {
    page.content[0].props.image = 'ad:a1-h1-reel15';
    page.root.props.translation_reviewed = { fr: true, ht: true };
    Object.assign(strategy.claims[0], { status: 'approved', reviewer: 'Counsel' });
  });
  let r = await run(SCRIPT, ['check'], { cwd: dir });
  assert.equal(r.code, 0, JSON.stringify(r.json?.problems));
  r = await run(SCRIPT, ['check', '--strict'], { cwd: dir });
  assert.deepEqual(r.json.problems, ['landing/lisbon-spring.json: Hero.image ad:a1-h1-reel15: the ad is not approved',
    'landing/lisbon-spring.json: Hero.image ad:a1-h1-reel15: ads/a1-h1-reel15/final/ has no landing-hero file']);
  put(path.join(dir, 'ads', 'a1-h1-reel15', 'ad.json'), { id: 'a1-h1-reel15', status: 'approved', approved_by: 'Jo' });
  put(path.join(dir, 'ads', 'a1-h1-reel15', 'final', 'landing-hero-en.jpg'), 'FINAL');
  put(path.join(dir, 'ads', 'a1-h1-reel15', 'final', 'landing-hero-en.jpg.json'), {});
  r = await run(SCRIPT, ['export', '--to', path.join(top, 'site')], { cwd: dir });
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(fs.readdirSync(path.join(top, 'site', 'lisbon-spring-2027', 'media')), ['a1-h1-reel15-landing-hero-en.jpg']);
});

test('check lists the v2 problems: locales, WhatsApp, ad links, missing translations, blocks, images, claims', async () => {
  const { dir } = await travel(({ plan, page }) => {
    plan.blocks = ['Hero', 'ProofStrip', 'PackageTiers', 'FAQ', 'CTA', 'Sources', 'Carousel'];
    plan.links[0].utm.content = 'reel-en';                                  // names an ad: content must be the id
    plan.links[1].locale = 'es';
    plan.links.push({ id: 'both', locale: 'en', path: '/', wa: { text: 'Hi' }, utm: { source: 'x', medium: 'y', content: 'z' } });
    plan.links.push({ id: 'mail', locale: 'en', wa: { text: 'Write to jo@example.com please' } });
    plan.links.push({ id: 'call', locale: 'en', wa: { text: 'Call me on (555) 010-0199' } });
    plan.links.push({ id: 'intl', locale: 'en', wa: { text: 'My number is +44 0000 0000 00' } });
    plan.links.push({ id: 'empty', locale: 'en', wa: { ref: 'Bad Ref', text: ' ' } });
    plan.links.push({ id: 'dated', locale: 'en', wa: { text: 'Travel 2027-04-15 to 2027-05-15, ref LIS-A2, 3 routes' } });  // dates are not phone numbers
    plan.links.push({ id: 'fr-only', locale: 'fr', path: '/go/english-only', utm: { source: 'x', medium: 'y', content: 'z' } });
    page.content[0].props.h1.ht = null;
    delete page.content[0].props.sub.fr;
    page.content[0].props.image = 'brand:street';
    page.content[2].props.disclaimer = undefined;
    page.content[2].props.claim = 'c-window';
    page.content[3] = { type: 'InquiryBar', props: {} };
    page.content[4].props.items = [];
    page.content[5].props = { label: t3('Go'), href: '/x', link: { en: 'cta-fr', fr: 'ghost', ht: 'cta-ht' } };
    page.content[1].props.items[0].claim = 'c-ghost';
  });
  put(path.join(dir, 'links', 'landing', 'english-only.json'), { root: { props: { title: 'Only English', locales: ['en'] } },
    content: [{ type: 'Hero', props: { h1: 'Only English', image: 'brand:mark' } }, { type: 'Hero', props: { h1: 'x', image: 'ad:ghost' } },
      { type: 'Hero', props: { h1: 'x', image: 'https://example.com/a.jpg' } }, { type: 'Hero', props: { h1: 'x', image: 'brand:nope' } }] });
  const r = await run(SCRIPT, ['check'], { cwd: dir });
  assert.equal(r.code, 1);
  const text = r.json.problems.join('\n');
  for (const want of [/blocks: Carousel is not one of/, /a1-h1-reel15-meta-paid-reel-en: utm_content reel-en must equal the link id/,
    /a1-h1-reel15-meta-paid-reel-ht: locale es is not one of en, fr, ht/, /both: a link has path or wa, never both/,
    /mail: wa\.text looks like it carries personal data/, /call: wa\.text looks like it carries personal data/, /intl: wa\.text looks like/,
    /empty: wa\.text must be the prefilled message/, /empty: wa\.ref Bad Ref must be a lowercase slug/,
    /fr-only: landing\/english-only\.json has no fr version/,
    /lisbon-spring\.json: Hero\.h1 has no ht text/, /lisbon-spring\.json: Hero\.sub has no fr text/,
    /lisbon-spring\.json: Hero\.image brand:street is blocked: rights unknown/, /PackageTiers shows a price without a disclaimer/,
    /PackageTiers: claim c-window is a availability claim, not a price claim/, /block InquiryBar is not one of Hero, ProofStrip/,
    /FAQ needs at least one item/, /CTA needs exactly one of href and link/, /CTA\.link cta-fr is a fr link under en/, /CTA\.link ghost is not a link id/,
    /ProofStrip\.items\[0\]: claim c-ghost is not in strategy\/plan\.json/,
    /english-only\.json: Hero\.image brand:mark may not be used on a landing page/, /Hero\.image ad:ghost is not an ad declared in strategy\/plan\.json/,
    /Hero\.image must be brand:<id> or ad:<ad-id>, got https:\/\/example\.com\/a\.jpg/, /Hero\.image brand:nope is not in the org's brand-files\.json/])
    assert.match(text, want);
  assert.doesNotMatch(text, /^(bio|dated|cta-en|cta-fr|cta-ht):/m);
  // a wa link with no number on the plan, and a number that is not E.164
  const two = await travel(({ plan }) => { plan.whatsapp = '(555) 010-0200'; });
  assert.match((await run(SCRIPT, ['check'], { cwd: two.dir })).json.problems.join('\n'), /whatsapp must be an E\.164 number/);
  const three = await travel(({ plan }) => { delete plan.whatsapp; });
  assert.match((await run(SCRIPT, ['check'], { cwd: three.dir })).json.problems.join('\n'), /cta-en: a wa link needs the plan's whatsapp number/);
});

test('check --live fetches each language once at its own URL, skips WhatsApp links and compares the h1 in that language', async () => {
  const hits = [];
  const site = await serve((call, res) => {
    hits.push(call.url.split('?')[0]);
    const page = { '/en/go/lisbon-spring/': '<h1>Lisbon on foot, one street at a time</h1>',
      '/fr/go/lisbon-spring/': '<h1>Lisbon on foot, one street at a time (fr)</h1>',
      '/kr/go/lisbon-spring/': '<h1>Lisbon on foot, one street at a time</h1>' }[call.url.split('?')[0]];
    if (!page) return undefined;
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(page);
  });
  const { dir } = await travel(({ plan }) => {
    plan.base = site.url;
    plan.trailing_slash = true;
    plan.links.push({ id: 'second-en', locale: 'en', path: '/go/lisbon-spring', utm: { source: 'x', medium: 'y', content: 'z' } });
  });
  const r = await run(SCRIPT, ['check', '--live'], { cwd: dir });
  await site.close();
  assert.deepEqual(hits.sort(), ['/en/go/lisbon-spring/', '/fr/go/lisbon-spring/', '/kr/go/lisbon-spring/']);
  assert.equal(r.code, 1);
  assert.deepEqual(r.json.problems, ['a1-h1-reel15-meta-paid-reel-ht: page h1 "Lisbon on foot, one street at a time" does not match the spec\'s ' +
    '"Lisbon on foot, one street at a time (ht)"']);
});
