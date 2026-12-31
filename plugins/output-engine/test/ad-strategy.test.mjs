import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { run } from './_helpers.mjs';

const SCRIPT = 'ad-strategy/scripts/ads.mjs', BRAND = 'brand-kit/scripts/brand-files.mjs', FLOW = 'flow-bridge/scripts/flow.mjs';
const FAKE_PROBE = `${process.execPath}|${path.join(import.meta.dirname, 'fixtures', 'fake-ffprobe.mjs')}`;
const NO_PROBE = path.join(os.tmpdir(), 'oe-no-such-ffprobe');
const put = (file, data) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, typeof data === 'string' ? data : JSON.stringify(data, null, 2)); return file; };
const read = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const edit = (file, fn) => { const v = read(file); fn(v); put(file, v); };
const probe = (w, h, seconds) => JSON.stringify({ streams: [{ width: w, height: h }], format: { duration: String(seconds) } });
const AD = 'a1-h1-reel15', PROMISE = 'Lisbon on foot, one street at a time';

// <tmp>/acme/brand-kit + <tmp>/acme/lisbon, an engine campaign that already has the engine's own campaign.json
const bare = (engine = {}) => {
  const top = fs.mkdtempSync(path.join(os.tmpdir(), 'oe-ads-')), kit = path.join(top, 'acme', 'brand-kit'), dir = path.join(top, 'acme', 'lisbon');
  fs.mkdirSync(kit, { recursive: true });
  put(path.join(dir, 'engine.json'), { name: 'Lisbon', slug: 'lisbon-spring-2027', ...engine });
  put(path.join(dir, 'campaign.json'), '{"cloud":{"pod":"p1"},"volume":"vol-1","openrouterKey":"or-key-id","archived":false}\n');
  return { top, kit, dir, go: (args, env) => run(SCRIPT, args, { cwd: dir, env: { OE_FFPROBE: NO_PROBE, ...env } }) };
};

// a campaign planned as far as one ad: strategy, brand files, links and the landing page all in step
const planned = async () => {
  const c = bare(), { top, dir, go } = c, brand = (args) => run(BRAND, args, { cwd: dir });
  await brand(['intake', put(path.join(top, 'src', 'step-1.webp'), 'SCENE'), '--kind', 'destination', '--destination', 'lisbon',
    '--rights', 'ai-generated', '--people', 'fictional-ai', '--upload-ok', 'yes']);
  await brand(['intake', put(path.join(top, 'src', 'street.jpg'), 'STREET'), '--kind', 'photo']);
  await brand(['intake', put(path.join(top, 'src', 'flat.png'), 'FLAT'), '--kind', 'visual', '--rights', 'owned', '--people', 'none', '--upload-ok', 'yes', '--never', 'paid']);
  await brand(['intake', put(path.join(top, 'src', 'mark.svg'), 'MARK'), '--kind', 'logo', '--rights', 'owned', '--people', 'none']);
  await brand(['approve', 'lisbon-step-1', 'mark', '--by', 'Jo']);
  put(path.join(dir, 'campaign-guide.md'), '---\nstatus: locked\n---\n# Guide\n');
  let r = await go(['init', '--locales', 'en,fr']);
  assert.equal(r.code, 0, r.stderr);
  edit(path.join(dir, 'strategy', 'plan.json'), (p) => {
    p.audiences = [{ id: 'couples', name: 'Friends planning a city weekend' }];
    p.angles = [{ id: 'a1', name: 'Quiet mornings', promise: { en: PROMISE, fr: 'Lisbonne à pied' }, evidence: ['campaign-guide.md#Idea'], claims: ['c-window'] }];
    p.hooks = [{ id: 'h1', angle: 'a1', text: { en: 'Which street will you walk first?' } }];
    p.offers = [{ id: 'o1', name: 'Two walking routes in one booking' }];
    p.claims = [{ id: 'c-window', type: 'availability', text: { en: 'Tours run from March' }, checked_on: '2026-10-05', expires: '2099-01-01', reviewer: 'Jo', status: 'approved' }];
    p.lexicon = { banned: ['bargain tours'] };
    p.brand_assets = { destinations: ['lisbon'], tags: [], ids: [] };
  });
  r = await go(['new-ad', AD, '--angle', 'a1', '--hook', 'h1', '--offer', 'o1', '--audience', 'couples',
    '--row', 'meta:paid-reel', '--row', 'tiktok:paid-reel', '--row', 'google:paid-search', '--row', 'site:landing-hero:16:9']);
  assert.equal(r.code, 0, r.stderr);
  edit(path.join(dir, 'ads', AD, 'ad.json'), (a) => {
    a.claims = ['c-window'];
    a.copy.en = { primary: 'Tiled streets and a river view.', headline: 'Lisbon on foot', description: null, cta: 'LEARN_MORE', on_screen: ['Quiet mornings'],
      headlines: ['Lisbon on foot', 'Two routes, one booking', 'Small groups, local guide'], descriptions: ['Two walking routes in one booking.', 'Headsets and tickets included.'] };
    a.flow = { kind: 'video', model: 'veo-3.1', prompt: 'Slow push in on a balcony at @dest-lisbon-step-1.', handles: ['@dest-lisbon-step-1', '@couple'] };
  });
  put(path.join(dir, 'links', 'links.json'), { campaign: 'lisbon-spring-2027', base: 'https://travel.example.com', locales: { en: '/en', fr: '/fr' },
    links: r.json.links_to_add.map((id) => ({ id, ad: AD, locale: 'en', path: '/go/lisbon-spring', utm: { source: id.split('-')[3], medium: 'paid_social', content: id } })) });
  put(path.join(dir, 'links', 'landing', 'lisbon-spring.json'), { root: { props: { title: { en: 'Lisbon', fr: 'Lisbonne' }, locales: ['en', 'fr'] } },
    content: [{ type: 'Hero', props: { h1: { en: PROMISE, fr: 'Lisbonne à pied' }, image: `ad:${AD}` } }] });
  return c;
};
// a finished file with its sidecar and what the fake ffprobe says about it
const final = (dir, name, { size = [1080, 1920, 15], inputs = ['generated/flow/take.mp4', 'brand:mark'], sidecar = true } = {}) => {
  const f = put(path.join(dir, 'ads', AD, 'final', name), 'MEDIA');
  if (sidecar) put(f + '.json', { tool: 'openchatcut', inputs });
  if (size) put(f + '.probe', probe(...size));
  return f;
};

test('init writes the strategy and the campaign fields into strategy/plan.json, and never touches campaign.json', async () => {
  const { dir, go } = bare(), engineFile = fs.readFileSync(path.join(dir, 'campaign.json'), 'utf8');
  put(path.join(dir, 'research', 'acme-2026-12-01', 'evidence.json'), { evidence: [{ id: 'E1' }] });
  let r = await go(['init', '--locales', 'en,fr,ht', '--window', 'trigger', '--research-run', path.join('research', 'acme-2026-12-01')]);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(r.json.warnings, ['campaign-guide.md is missing or not locked: the strategy should follow a locked campaign guide']);
  const plan = read(path.join(dir, 'strategy', 'plan.json'));
  assert.deepEqual(plan, { schema: 1, campaign: 'lisbon-spring-2027', status: 'planning', dates: { start: null, end: null },
    window: { kind: 'trigger', label: null, opens: null, peaks: [], closes: null, source: null },
    locales: ['en', 'fr', 'ht'], locale_review: { fr: null, ht: null }, budget_cap: { media_usd: null, currency: 'USD' },
    brand_assets: { destinations: [], tags: [], ids: [] }, research_run: 'research/acme-2026-12-01',
    audiences: [], angles: [], hooks: [], offers: [], ads: [], posts: [], claims: [], lexicon: { banned: [] } });
  const md = fs.readFileSync(path.join(dir, 'strategy', 'ad-strategy.md'), 'utf8');
  assert.match(md, /^---\ncampaign: lisbon-spring-2027\nstatus: draft\n/);
  for (const h of ['Objective and funnel', 'Channels and roles', 'Audiences and languages', 'Creative angles', 'Budget and testing', 'Claims and compliance'])
    assert.match(md, new RegExp(`## \\d\\. ${h}`));
  assert.deepEqual(fs.readdirSync(path.join(dir, 'strategy')).sort(), ['ad-strategy.md', 'plan.json']);
  assert.equal(fs.readFileSync(path.join(dir, 'campaign.json'), 'utf8'), engineFile);

  for (const [args, why] of [[['init'], /already exists/]]) {
    r = await go(args);
    assert.equal(r.code, 1);
    assert.match(r.stderr, why);
    assert.equal(r.stderr.trim().split('\n').length, 1);
  }
  const other = bare();
  for (const [args, why] of [[['init', '--locales', 'English'], /language codes/], [['init', '--window', 'someday'], /seasonal, trigger or evergreen/],
    [['init', '--research-run', 'research/nope'], /no evidence\.json/], [['status'], /run ads\.mjs init first/], [['check'], /run ads\.mjs init first/],
    [['new-ad', 'x', '--angle', 'a1', '--hook', 'h1'], /run ads\.mjs init first/], [['publish'], /usage/]]) {
    r = await other.go(args);
    assert.equal(r.code, 1, args.join(' '));
    assert.match(r.stderr, why);
  }
  assert.equal(fs.existsSync(path.join(other.dir, 'strategy')), false);
});

test('new-ad puts the channel on each row: one 9:16 concept serves Meta and TikTok from one final, and search is text only', async () => {
  const { dir, go } = await planned();
  const ad = read(path.join(dir, 'ads', AD, 'ad.json'));
  assert.deepEqual(ad.rows, [
    { id: 'meta-paid-reel-en', channel: 'meta', placement: 'paid-reel', locale: 'en', ratio: '9:16', seconds: 15, media: true, link_id: `${AD}-meta-paid-reel-en`, final: 'paid-reel-en' },
    { id: 'tiktok-paid-reel-en', channel: 'tiktok', placement: 'paid-reel', locale: 'en', ratio: '9:16', seconds: 15, media: true, link_id: `${AD}-tiktok-paid-reel-en`, final: 'paid-reel-en' },
    { id: 'google-paid-search-en', channel: 'google', placement: 'paid-search', locale: 'en', ratio: null, seconds: null, media: false, link_id: `${AD}-google-paid-search-en` },
    { id: 'site-landing-hero-en-16x9', channel: 'site', placement: 'landing-hero', locale: 'en', ratio: '16:9', seconds: null, media: true, link_id: null, final: 'landing-hero-en-16x9' }]);
  assert.equal('channel' in ad, false);
  assert.deepEqual([ad.status, ad.angle, ad.hook, ad.offer, ad.audience, ad.needs_logo], ['draft', 'a1', 'h1', 'o1', 'couples', true]);
  assert.deepEqual(read(path.join(dir, 'strategy', 'plan.json')).ads, [{ id: AD, angle: 'a1', hook: 'h1', offer: 'o1', audience: 'couples', wave: 1 }]);
  const md = fs.readFileSync(path.join(dir, 'ads', AD, 'ad.md'), 'utf8');
  assert.match(md, /- `google-paid-search-en`: google, paid-search, en, text only/);
  assert.match(md, /## 9:16 safe zone/);
  assert.match(md, /top 288 px/);

  // two languages, and a placement with two ratios makes a row per ratio
  let r = await go(['new-ad', 'a1-h1-feed', '--angle', 'a1', '--hook', 'h1', '--row', 'meta:paid-feed', '--locales', 'en,fr', '--kind', 'image', '--no-logo']);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(r.json.rows, ['meta-paid-feed-en-4x5', 'meta-paid-feed-en-1x1', 'meta-paid-feed-fr-4x5', 'meta-paid-feed-fr-1x1']);
  const feed = read(path.join(dir, 'ads', 'a1-h1-feed', 'ad.json'));
  assert.deepEqual([feed.needs_logo, feed.flow.kind, Object.keys(feed.copy), feed.rows[0].final], [false, 'image', ['en', 'fr'], 'paid-feed-en-4x5']);

  edit(path.join(dir, 'strategy', 'plan.json'), (p) => { p.angles.push({ id: 'a2', promise: { en: 'x' } }); p.hooks.push({ id: 'h2', angle: 'a2' }); });
  for (const [args, why] of [
    [[AD, '--angle', 'a1', '--hook', 'h1', '--row', 'meta:paid-reel'], /already exists/],
    [['Bad Id', '--angle', 'a1', '--hook', 'h1', '--row', 'meta:paid-reel'], /lowercase slug/],
    [['n1', '--angle', 'a9', '--hook', 'h1', '--row', 'meta:paid-reel'], /--angle a9 is not a angle in strategy\/plan\.json \(it has: a1, a2\)/],
    [['n1', '--angle', 'a1', '--hook', 'h2', '--row', 'meta:paid-reel'], /hook h2 belongs to angle a2, not a1/],
    [['n1', '--angle', 'a1', '--hook', 'h1'], /at least one --row/], [['n1', '--hook', 'h1', '--row', 'meta:paid-reel'], /needs --angle and --hook/],
    [['n1', '--angle', 'a1', '--hook', 'h1', '--row', 'myspace:paid-reel'], /channel must be one of/],
    [['n1', '--angle', 'a1', '--hook', 'h1', '--row', 'meta:billboard'], /placement must be one of/],
    [['n1', '--angle', 'a1', '--hook', 'h1', '--row', 'meta:paid-reel:1:1'], /paid-reel takes 9:16/],
    [['n1', '--angle', 'a1', '--hook', 'h1', '--row', 'meta:paid-reel', '--row', 'meta:paid-reel'], /twice/],
    [['n1', '--angle', 'a1', '--hook', 'h1', '--row', 'meta:paid-reel', '--locales', 'es'], /not one of the campaign's: en, fr/]]) {
    r = await go(['new-ad', ...args]);
    assert.equal(r.code, 1, args.join(' '));
    assert.match(r.stderr, why);
    assert.equal(r.stderr.trim().split('\n').length, 1);
  }
  assert.equal(fs.existsSync(path.join(dir, 'ads', 'n1')), false);
});

test('new-social makes a post, and status is computed from the folders each time: no stored index', async () => {
  const { dir, go } = await planned(), engineFile = fs.readFileSync(path.join(dir, 'campaign.json'), 'utf8');
  let r = await go(['new-social', 'p1-morning', '--channel', 'instagram', '--placement', 'social-reel', '--companion-of', AD, '--seconds', '12']);
  assert.equal(r.code, 0, r.stderr);
  const post = read(path.join(dir, 'social', 'p1-morning', 'post.json'));
  assert.deepEqual([post.channel, post.placement, post.locale, post.ratio, post.seconds, post.companion_of, post.link_id, post.status],
    ['instagram', 'social-reel', 'en', '9:16', 12, AD, null, 'draft']);
  assert.equal('planned_for' in post, false);
  assert.match(fs.readFileSync(path.join(dir, 'social', 'p1-morning', 'post.md'), 'utf8'), /\*\*Companion of:\*\* a1-h1-reel15/);
  assert.deepEqual(read(path.join(dir, 'strategy', 'plan.json')).posts, [{ id: 'p1-morning', companion_of: AD }]);
  for (const [args, why] of [[['p2', '--channel', 'instagram', '--placement', 'paid-reel'], /--placement, one of social-reel, social-feed, social-story/],
    [['p2', '--placement', 'social-feed'], /needs --channel/], [['p2', '--channel', 'instagram', '--placement', 'social-feed', '--companion-of', 'ghost'], /not an ad/],
    [['p2', '--channel', 'instagram', '--placement', 'social-feed', '--ratio', '16:9'], /takes 4:5 or 1:1/],
    [['p1-morning', '--channel', 'instagram', '--placement', 'social-feed'], /already exists/]]) {
    r = await go(['new-social', ...args]);
    assert.equal(r.code, 1, args.join(' '));
    assert.match(r.stderr, why);
  }

  edit(path.join(dir, 'strategy', 'plan.json'), (p) => { p.ads.push({ id: 'a1-h1-later', angle: 'a1', hook: 'h1' }); });
  const before = fs.readFileSync(path.join(dir, 'strategy', 'plan.json'), 'utf8');
  r = await go(['status']);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(r.json.ads, [{ id: AD, status: 'draft', rows: 4, channels: ['meta', 'tiktok', 'google', 'site'], finals: 0, finals_needed: 2, candidates: 0 }]);
  assert.deepEqual(r.json.posts, [{ id: 'p1-morning', status: 'draft', rows: 1, channels: ['instagram'], finals: 0, finals_needed: 1, candidates: 0, companion_of: AD }]);
  assert.deepEqual([r.json.campaign, r.json.status, r.json.locales, r.json.links, r.json.landing_pages, r.json.not_made_yet, r.json.flow_project_url, r.json.strategy.status],
    ['lisbon-spring-2027', 'planning', ['en', 'fr'], 3, ['lisbon-spring'], ['a1-h1-later'], null, 'draft']);

  // a Flow take is ingested for the ad and a final is filed: status sees both with nothing rewritten
  await run(FLOW, ['init', '--url', 'https://labs.google/fx/tools/flow/project/abc'], { cwd: dir });
  const take = put(path.join(dir, '..', '..', 'dl', 'take.mp4'), 'TAKE');
  r = await run(FLOW, ['ingest', take, '--kind', 'video', '--model', 'veo-3.1', '--ad', AD, '--placement', 'paid-reel', '--ref', '@dest-lisbon-step-1'], { cwd: dir });
  assert.equal(r.code, 0, r.stderr);
  final(dir, 'paid-reel-en.mp4');
  r = await go(['status']);
  assert.deepEqual([r.json.ads[0].finals, r.json.ads[0].candidates, r.json.flow_project_url], [1, 1, 'https://labs.google/fx/tools/flow/project/abc']);
  assert.equal(fs.readFileSync(path.join(dir, 'strategy', 'plan.json'), 'utf8'), before);
  assert.equal(fs.readFileSync(path.join(dir, 'campaign.json'), 'utf8'), engineFile);
});

test('check passes a planned draft: finals are pending, not failures; then every broken cross-reference is listed', async () => {
  const { dir, kit, go } = await planned();
  let r = await go(['check']);
  assert.equal(r.code, 0, JSON.stringify(r.json?.problems));
  assert.deepEqual(r.json, { ok: true, ads: 1, posts: 0, pending_finals: 3, problems: [], warnings: [], unchecked: [] });

  await go(['new-social', 'p1-morning', '--channel', 'instagram', '--placement', 'social-reel', '--locale', 'fr', '--companion-of', AD]);
  edit(path.join(dir, 'social', 'p1-morning', 'post.json'), (p) => { p.copy.caption = 'Bonjour'; });
  r = await go(['check']);
  assert.equal(r.code, 0, JSON.stringify(r.json?.problems));
  assert.deepEqual(r.json.warnings, ['post p1-morning row p1-morning: no native reviewer is named for fr (plan.json locale_review)']);

  fs.copyFileSync(path.join(import.meta.dirname, '..', 'skills', 'brand-kit', 'templates', 'prompt-rules.json'), path.join(kit, 'prompt-rules.json'));
  edit(path.join(dir, 'strategy', 'plan.json'), (p) => {
    p.hooks.push({ id: 'h9', angle: 'a9' });
    p.claims.push({ id: 'c-old', type: 'entry-rule', status: 'approved', reviewer: 'Jo', expires: '2020-01-01' },
      { id: 'c-new', type: 'legal', status: 'not-reviewed', reviewer: null }, { id: 'c-odd', type: 'rumour', status: 'maybe' });
    p.posts[0].companion_of = 'a-ghost';
    p.ads.push({ id: 'declared-only', angle: 'a1', hook: 'h1' });
  });
  edit(path.join(dir, 'social', 'p1-morning', 'post.json'), (p) => { p.status = 'qa'; p.companion_of = 'a-ghost'; p.copy.caption = 'Bargain tours from $199'; });
  edit(path.join(dir, 'ads', AD, 'ad.json'), (a) => {
    a.claims = ['c-window', 'c-old', 'c-new', 'c-ghost'];
    a.copy.en.headlines = ['This headline runs well past thirty characters', 'Two'];
    a.rows[1].link_id = 'no-such-link';
    a.rows[3].locale = 'es';
    a.rows.push({ id: 'meta-paid-feed-en', channel: 'myspace', placement: 'paid-feed', locale: 'en', ratio: '16:9', media: true, link_id: null },
      { id: 'meta-paid-feed-en', channel: 'meta', placement: 'billboard', locale: 'en' });
    a.flow.prompt = 'Slow crossfade to the Hilton pool in #fc9, no HDR.';
    a.flow.handles = ['@dest-lisbon-step-1', '@brand-street', '@brand-flat', '@brand-mark', '@brand-ghost', '@couple'];
  });
  edit(path.join(dir, 'links', 'links.json'), (l) => { l.links[0].ad = 'other-ad'; l.links[0].locale = 'fr'; });
  edit(path.join(dir, 'links', 'landing', 'lisbon-spring.json'), (s) => { s.content[0].props.h1.en = 'Lisbon, any time'; });
  put(path.join(dir, 'ads', 'orphan', 'ad.json'), { id: 'someone-else', status: 'approved', rows: [] });
  put(path.join(dir, 'generated', 'flow', AD, 'take.mp4'), 'TAKE');
  put(path.join(dir, 'generated', 'flow', AD, 'take.mp4.json'), { tool: 'google-flow', blocked_inputs: ['@brand-street'] });
  r = await go(['check']);
  assert.equal(r.code, 1);
  const text = r.json.problems.join('\n');
  for (const want of [
    /plan\.json: hook h9 names angle a9, which does not exist/, /plan\.json post p1-morning: companion_of a-ghost is not a declared ad/,
    /plan\.json claim c-odd: type must be one of/, /plan\.json claim c-odd: status must be approved or not-reviewed/,
    /ad orphan has a folder but is not declared in strategy\/plan\.json/, /ad orphan: id someone-else does not match its folder/, /ad orphan: status approved needs approved_by/,
    /ad a1-h1-reel15: claim c-old expired on 2020-01-01/, /ad a1-h1-reel15: claim c-new is not approved by a named reviewer/, /ad a1-h1-reel15: claim c-ghost is not in plan\.json/,
    /row meta-paid-reel-en: link a1-h1-reel15-meta-paid-reel-en names other-ad, not a1-h1-reel15/, /row meta-paid-reel-en: link a1-h1-reel15-meta-paid-reel-en is a fr link/,
    /row meta-paid-reel-en: message match: landing\/lisbon-spring\.json h1 "Lisbon, any time" is not the angle's promise "Lisbon on foot/,
    /row tiktok-paid-reel-en: link no-such-link is not in links\/links\.json/, /row site-landing-hero-en-16x9: locale es is not one of the campaign's: en, fr/,
    /row google-paid-search-en: headlines: 2 given, needs 3 to 15/, /headlines: "This headline runs well past thirty characters" is 46 characters, over 30/,
    /row meta-paid-feed-en: channel must be one of .*got myspace/, /row meta-paid-feed-en: ratio 16:9 is not 4:5 or 1:1/, /row meta-paid-feed-en: needs a link_id/,
    /row meta-paid-feed-en: row id is used twice/, /row meta-paid-feed-en: placement must be one of .*got billboard/,
    /ad a1-h1-reel15: handle @brand-street is blocked: rights unknown/, /handle @brand-flat may not be used in paid work/,
    /handle @brand-mark is a file that never goes to a generator/, /handle @brand-ghost is not a file in the org's brand-files\.json/,
    /ad a1-h1-reel15: prompt breaks the org rule colour-words:/, /prompt breaks the org rule no-brand-names:/, /prompt breaks the org rule no-edit-words:/,
    /generated\/flow\/a1-h1-reel15\/take\.mp4 was made from blocked inputs \(@brand-street\)/,
    /post p1-morning: companion_of a-ghost is not a declared ad/, /post p1-morning row p1-morning: no native reviewer is named for fr/,
    /post p1-morning row p1-morning: copy uses the banned phrase "bargain tours"/, /post p1-morning row p1-morning: copy shows a dollar figure without a price claim/,
    /post p1-morning row p1-morning: no final file final\/p1-morning\.<ext>/])
    assert.match(text, want);
  // "no HDR" in the prompt is a negative, the still-only rules do not run on a video prompt, and @couple is a sheet handle
  assert.doesNotMatch(text, /no-hdr|one-frame|light-direction|@couple|@dest-lisbon-step-1 /);
  assert.deepEqual(r.json.warnings, ['declared-only is declared in plan.json but not made yet (ads.mjs new-ad / new-social)']);
});

test('check verifies cited [E#] evidence against the research run, and says so when it cannot', async () => {
  const { dir, go } = await planned();
  edit(path.join(dir, 'strategy', 'plan.json'), (p) => { p.angles[0].evidence = ['[E1]', '[E7]']; });
  fs.appendFileSync(path.join(dir, 'ads', AD, 'ad.md'), '\nWinning angle per [E2] and [e9].\n');
  let r = await go(['check']);
  assert.equal(r.code, 0, JSON.stringify(r.json?.problems));
  assert.deepEqual(r.json.unchecked, ['evidence citations ([E#]) not checked: plan.json has no research_run']);
  edit(path.join(dir, 'strategy', 'plan.json'), (p) => { p.research_run = 'research/acme-2026-12-01'; });
  r = await go(['check']);
  assert.deepEqual(r.json.problems, ['research_run research/acme-2026-12-01 has no evidence.json']);
  put(path.join(dir, 'research', 'acme-2026-12-01', 'evidence.json'), { evidence: [{ id: 'E1' }, { id: 'E2' }] });
  r = await go(['check']);
  assert.equal(r.code, 1);
  assert.deepEqual(r.json.problems, ['strategy/plan.json cites [E7], which is not in research/acme-2026-12-01/evidence.json',
    'ads/a1-h1-reel15/ad.md cites [E9], which is not in research/acme-2026-12-01/evidence.json']);
  assert.deepEqual(r.json.unchecked, []);
});

test('check on finals: without ffprobe media is unchecked, never passed; with it ratio, size and length are checked', async () => {
  const { dir, go } = await planned();
  final(dir, 'paid-reel-en.mp4');
  final(dir, 'landing-hero-en-16x9.jpg', { size: [1600, 900, 0] });
  let r = await go(['check']);
  assert.equal(r.code, 0, JSON.stringify(r.json?.problems));
  assert.equal(r.json.pending_finals, 0);
  assert.deepEqual(r.json.unchecked, ['ffprobe was not found: install ffmpeg, or set OE_FFPROBE',
    'ad a1-h1-reel15 row meta-paid-reel-en: media (ratio, size, length) not checked', 'ad a1-h1-reel15 row tiktok-paid-reel-en: media (ratio, size, length) not checked',
    'ad a1-h1-reel15 row site-landing-hero-en-16x9: media (ratio, size, length) not checked']);
  r = await go(['check'], { OE_FFPROBE: FAKE_PROBE });
  assert.equal(r.code, 0, JSON.stringify(r.json?.problems));
  assert.deepEqual([r.json.ok, r.json.unchecked], [true, []]);

  // approved with every row passing
  edit(path.join(dir, 'ads', AD, 'ad.json'), (a) => { a.status = 'approved'; a.approved_by = 'Jo'; });
  edit(path.join(dir, 'strategy', 'plan.json'), (p) => { p.status = 'ready'; });
  r = await go(['check'], { OE_FFPROBE: FAKE_PROBE });
  assert.equal(r.code, 0, JSON.stringify(r.json?.problems));

  // a wide, small, long cut with no logo among its inputs; a hero with no sidecar; a file ffprobe cannot read
  final(dir, 'paid-reel-en.mp4', { size: [480, 480, 75], inputs: ['generated/flow/take.mp4'] });
  final(dir, 'landing-hero-en-16x9.jpg', { size: [1600, 900, 0], sidecar: false });
  fs.rmSync(path.join(dir, 'ads', AD, 'final', 'landing-hero-en-16x9.jpg.json'));
  r = await go(['check'], { OE_FFPROBE: FAKE_PROBE });
  assert.equal(r.code, 1);
  assert.deepEqual(r.json.problems, [
    'ad a1-h1-reel15 row meta-paid-reel-en: final/paid-reel-en.mp4: needs_logo, but no brand:<logo id> is among the sidecar\'s inputs',
    'ad a1-h1-reel15 row meta-paid-reel-en: final is 480x480, not 9:16', 'ad a1-h1-reel15 row meta-paid-reel-en: final is 480 px wide, under 540',
    'ad a1-h1-reel15 row meta-paid-reel-en: final runs 75 s, over the placement\'s 60 s', 'ad a1-h1-reel15 row meta-paid-reel-en: final runs 75 s, over the planned 15 s',
    'ad a1-h1-reel15 row tiktok-paid-reel-en: final/paid-reel-en.mp4: needs_logo, but no brand:<logo id> is among the sidecar\'s inputs',
    'ad a1-h1-reel15 row tiktok-paid-reel-en: final is 480x480, not 9:16', 'ad a1-h1-reel15 row tiktok-paid-reel-en: final is 480 px wide, under 540',
    'ad a1-h1-reel15 row tiktok-paid-reel-en: final runs 75 s, over the placement\'s 60 s', 'ad a1-h1-reel15 row tiktok-paid-reel-en: final runs 75 s, over the planned 15 s',
    'ad a1-h1-reel15 row site-landing-hero-en-16x9: final/landing-hero-en-16x9.jpg has no provenance sidecar (landing-hero-en-16x9.jpg.json)']);
  fs.rmSync(path.join(dir, 'ads', AD, 'final', 'paid-reel-en.mp4.probe'));
  r = await go(['check'], { OE_FFPROBE: FAKE_PROBE });
  assert.match(r.json.problems.join('\n'), /row meta-paid-reel-en: ffprobe could not read final\/paid-reel-en\.mp4/);

  // a ready campaign needs every ad approved, and an ad at qa needs its finals
  fs.rmSync(path.join(dir, 'ads', AD, 'final'), { recursive: true });
  edit(path.join(dir, 'ads', AD, 'ad.json'), (a) => { a.status = 'qa'; a.approved_by = null; });
  r = await go(['check'], { OE_FFPROBE: FAKE_PROBE });
  assert.deepEqual(r.json.problems, ['ad a1-h1-reel15 row meta-paid-reel-en: no final file final/paid-reel-en.<ext>',
    'ad a1-h1-reel15 row tiktok-paid-reel-en: no final file final/paid-reel-en.<ext>', 'ad a1-h1-reel15 row site-landing-hero-en-16x9: no final file final/landing-hero-en-16x9.<ext>',
    'plan.json status ready: ad a1-h1-reel15 is qa, not approved']);
});
