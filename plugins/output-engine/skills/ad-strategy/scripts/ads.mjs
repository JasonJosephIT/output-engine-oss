#!/usr/bin/env node
// A campaign's ad strategy and its ads. Run from the campaign folder. The folders are the truth: nothing here
// keeps an index, and nothing here reads or writes <campaign>/campaign.json (that file is the engine's).
//   ads.mjs init [--locales en,fr,ht] [--window seasonal|trigger|evergreen] [--research-run research/<run>]
//       writes strategy/ad-strategy.md and strategy/plan.json
//   ads.mjs status                              a summary computed from the folders
//   ads.mjs new-ad <ad-id> --angle <id> --hook <id> [--offer <id>] [--audience <id>] --row <channel>:<placement>[:<ratio>]...
//       [--locales en,fr] [--seconds <n>] [--kind image|video] [--model <name>] [--no-logo]      writes ads/<ad-id>/
//   ads.mjs new-social <post-id> --channel <channel> --placement <placement> [--locale en] [--ratio 9:16] [--seconds <n>]
//       [--companion-of <ad-id>] [--link <link-id>]                                               writes social/<post-id>/
//   ads.mjs check                               every deterministic check; exits 1 on any problem
// Prints JSON; one-line reason on stderr and exit 1 on a refusal. No model, no network.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { findBrandKit, findEngine, main, print, writeJson } from '../../../lib/common.mjs';
import * as bf from '../../../lib/brand-files.mjs';

const SKILL = path.join(import.meta.dirname, '..');
const PLACEMENTS = JSON.parse(fs.readFileSync(path.join(SKILL, 'references', 'placements.json'), 'utf8'));
const CHANNELS = ['meta', 'google', 'tiktok', 'youtube', 'whatsapp', 'instagram', 'facebook', 'print', 'site'];
const CAMPAIGN = ['planning', 'production', 'ready', 'live', 'ended'];
const UNIT = ['draft', 'in-production', 'qa', 'approved', 'live', 'retired'];
const CLAIMS = ['price', 'availability', 'entry-rule', 'comparative', 'testimonial', 'legal', 'partner'];
const SLUG = /^[a-z0-9][a-z0-9-]*$/, LOCALE = /^[a-z]{2,3}(-[A-Za-z0-9]+)*$/;

const root = findEngine().root, P = (...a) => path.join(root, ...a);
const PLAN = P('strategy', 'plan.json');
const readJson = (file) => fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
const readPlan = () => readJson(PLAN) ?? (() => { throw new Error('no strategy/plan.json here: run ads.mjs init first'); })();
const dirs = (d) => fs.existsSync(d) ? fs.readdirSync(d, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort() : [];
const status = (file) => fs.existsSync(file) ? fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n').match(/^---\n([\s\S]*?)\n---/)?.[1].match(/^status:\s*(\S+)/m)?.[1] ?? null : null;
// a Windows checkout (core.autocrlf) holds the templates as CRLF: what is written is always LF
const fill = (name, vars) => fs.readFileSync(path.join(SKILL, 'templates', name), 'utf8').replace(/\r\n/g, '\n').replace(/\{\{(\w+)\}\}/g, (m, k) => vars[k] ?? m);
const csv = (v) => String(v ?? '').split(',').map((s) => s.trim()).filter(Boolean);
const need = (v, re, what) => { if (!re.test(v ?? '')) throw new Error(`${what} must be a lowercase slug, got ${v}`); return v; };
const today = () => new Date().toISOString().slice(0, 10);
// the finished file of a row: <dir>/final/<name>.<ext>, its .json sidecar aside
const finalOf = (dir, name) => {
  const d = path.join(dir, 'final'), f = fs.existsSync(d) && fs.readdirSync(d).find((x) => !x.endsWith('.json') && path.basename(x, path.extname(x)) === name);
  return f ? path.join(d, f) : null;
};
// raw generated files filed for an ad or post: generated/<tool>/<id>/* with their sidecars
const candidates = (id) => dirs(P('generated')).flatMap((tool) => {
  const d = P('generated', tool, id);
  return fs.existsSync(d) ? fs.readdirSync(d).filter((f) => !f.endsWith('.json')).map((f) => path.join(d, f)) : [];
});
// an ad and a post go through the same row checks: a post is one row
const units = () => [
  ...dirs(P('ads')).map((id) => ({ type: 'ad', id, dir: P('ads', id), data: readJson(P('ads', id, 'ad.json')) })),
  ...dirs(P('social')).map((id) => ({ type: 'post', id, dir: P('social', id), data: readJson(P('social', id, 'post.json')) })),
].map((u) => ({ ...u, rows: u.type === 'ad' ? u.data?.rows ?? [] : u.data ? [{ ...u.data, id: u.id, final: u.data.final ?? u.id }] : [] }));

function init(o) {
  if (fs.existsSync(PLAN)) throw new Error('strategy/plan.json already exists: edit it, or remove it to start over');
  const locales = o.locales ? csv(o.locales) : ['en'], kind = o.window ?? 'seasonal';
  for (const l of locales) if (!LOCALE.test(l)) throw new Error(`--locales takes language codes like en,fr,ht, got ${l}`);
  if (!['seasonal', 'trigger', 'evergreen'].includes(kind)) throw new Error('--window is seasonal, trigger or evergreen');
  if (o['research-run'] && !fs.existsSync(P(o['research-run'], 'evidence.json'))) throw new Error(`no evidence.json in ${o['research-run']} (marketing-research writes it)`);
  const campaign = findEngine().cfg.slug ?? path.basename(root), warnings = [];
  if (status(P('campaign-guide.md')) !== 'locked') warnings.push('campaign-guide.md is missing or not locked: the strategy should follow a locked campaign guide');
  fs.mkdirSync(P('strategy'), { recursive: true });
  writeJson(PLAN, { schema: 1, campaign, status: 'planning', dates: { start: null, end: null },
    window: { kind, label: null, opens: null, peaks: [], closes: null, source: null },
    locales, locale_review: Object.fromEntries(locales.slice(1).map((l) => [l, null])),
    budget_cap: { media_usd: null, currency: 'USD' }, brand_assets: { destinations: [], tags: [], ids: [] },
    research_run: o['research-run']?.split(path.sep).join('/') ?? null,
    audiences: [], angles: [], hooks: [], offers: [], ads: [], posts: [], claims: [], lexicon: { banned: [] } });
  const md = P('strategy', 'ad-strategy.md');
  if (!fs.existsSync(md)) fs.writeFileSync(md, fill('ad-strategy.md', { campaign, date: today() }));
  return { plan: PLAN, strategy: md, warnings };
}

// one row per channel x placement x language (x ratio, when the placement has several and none is named).
// Rows of one placement, language and ratio share a final file whatever the channel: one 9:16 cut serves all.
function rowsFor(adId, specs, locales, seconds) {
  const rows = [];
  for (const spec of specs) {
    const [channel, placement, ...rest] = spec.split(':'), ratio = rest.join(':') || null, p = PLACEMENTS[placement];
    if (!CHANNELS.includes(channel)) throw new Error(`--row ${spec}: channel must be one of ${CHANNELS.join(', ')}`);
    if (!p) throw new Error(`--row ${spec}: placement must be one of ${Object.keys(PLACEMENTS).join(', ')}`);
    if (ratio && !(p.ratios ?? []).includes(ratio)) throw new Error(`--row ${spec}: ${placement} takes ${(p.ratios ?? ['no ratio']).join(' or ')}`);
    for (const locale of locales) for (const r of p.media ? ratio ? [ratio] : p.ratios : [null]) {
      const tail = `${locale}${r && p.ratios.length > 1 ? '-' + r.replace(':', 'x') : ''}`, id = `${channel}-${placement}-${tail}`;
      if (rows.some((x) => x.id === id)) throw new Error(`--row ${spec} makes ${id} twice`);
      rows.push({ id, channel, placement, locale, ratio: r, seconds: p.media && p.max_seconds ? seconds : null, media: p.media,
        link_id: placement === 'landing-hero' ? null : `${adId}-${id}`, ...p.media && { final: `${placement}-${tail}` } });
    }
  }
  return rows;
}

function newAd(id, o) {
  const plan = readPlan();
  need(id, SLUG, 'the ad id');
  if (fs.existsSync(P('ads', id))) throw new Error(`ads/${id}/ already exists`);
  const find = (list, key, what) => o[key] === undefined ? null
    : plan[list].find((x) => x.id === o[key])?.id ?? (() => { throw new Error(`--${key} ${o[key]} is not a ${what} in strategy/plan.json (it has: ${plan[list].map((x) => x.id).join(', ') || 'none'})`); })();
  if (!o.angle || !o.hook) throw new Error('new-ad needs --angle and --hook (ids from strategy/plan.json)');
  const angle = find('angles', 'angle', 'angle'), hook = find('hooks', 'hook', 'hook'), offer = find('offers', 'offer', 'offer'), audience = find('audiences', 'audience', 'audience');
  if (plan.hooks.find((h) => h.id === hook).angle !== angle) throw new Error(`hook ${hook} belongs to angle ${plan.hooks.find((h) => h.id === hook).angle}, not ${angle}`);
  if (!o.row?.length) throw new Error('new-ad needs at least one --row <channel>:<placement>[:<ratio>]');
  const locales = o.locales ? csv(o.locales) : [plan.locales[0]];
  for (const l of locales) if (!plan.locales.includes(l)) throw new Error(`--locales ${l} is not one of the campaign's: ${plan.locales.join(', ')}`);
  const seconds = o.seconds === undefined ? 15 : Number(o.seconds);
  if (!(seconds > 0)) throw new Error(`--seconds must be a number above 0, got ${o.seconds}`);
  if (o.kind && !['image', 'video'].includes(o.kind)) throw new Error('--kind is image or video');
  const rows = rowsFor(id, o.row, locales, seconds);
  const ad = { schema: 1, id, status: 'draft', angle, hook, offer, audience, needs_logo: !o['no-logo'], claims: [],
    copy: Object.fromEntries(locales.map((l) => [l, { primary: null, headline: null, description: null, cta: null, on_screen: [],
      ...rows.some((r) => !r.media) && { headlines: [], descriptions: [] } }])),
    rows, flow: { kind: o.kind ?? (rows.some((r) => PLACEMENTS[r.placement].max_seconds) ? 'video' : 'image'), model: o.model ?? null, prompt: null, handles: [] },
    approved_by: null };
  fs.mkdirSync(P('ads', id), { recursive: true });
  writeJson(P('ads', id, 'ad.json'), ad);
  fs.writeFileSync(P('ads', id, 'ad.md'), fill('ad.md', { id, campaign: plan.campaign, angle, hook,
    rows: rows.map((r) => `- \`${r.id}\`: ${r.channel}, ${r.placement}, ${r.locale}${r.ratio ? ', ' + r.ratio : ''}${r.media ? '' : ', text only'}`).join('\n') }));
  if (!plan.ads.some((a) => a.id === id)) { plan.ads.push({ id, angle, hook, offer, audience, wave: 1 }); writeJson(PLAN, plan); }
  return { ad: P('ads', id, 'ad.json'), brief: P('ads', id, 'ad.md'), rows: rows.map((r) => r.id), links_to_add: rows.map((r) => r.link_id).filter(Boolean) };
}

function newSocial(id, o) {
  const plan = readPlan(), p = PLACEMENTS[o.placement];
  need(id, SLUG, 'the post id');
  if (fs.existsSync(P('social', id))) throw new Error(`social/${id}/ already exists`);
  if (!CHANNELS.includes(o.channel)) throw new Error(`new-social needs --channel, one of ${CHANNELS.join(', ')}`);
  if (!p || p.use !== 'organic') throw new Error(`new-social needs --placement, one of ${Object.keys(PLACEMENTS).filter((k) => PLACEMENTS[k].use === 'organic').join(', ')}`);
  const locale = o.locale ?? plan.locales[0], ratio = o.ratio ?? p.ratios[0];
  if (!plan.locales.includes(locale)) throw new Error(`--locale ${locale} is not one of the campaign's: ${plan.locales.join(', ')}`);
  if (!p.ratios.includes(ratio)) throw new Error(`--ratio: ${o.placement} takes ${p.ratios.join(' or ')}`);
  if (o['companion-of'] && !plan.ads.some((a) => a.id === o['companion-of'])) throw new Error(`--companion-of ${o['companion-of']} is not an ad in strategy/plan.json`);
  const post = { schema: 1, id, status: 'draft', channel: o.channel, placement: o.placement, locale, ratio,
    seconds: p.max_seconds ? Number(o.seconds ?? 15) : null, media: true, companion_of: o['companion-of'] ?? null, link_id: o.link ?? null,
    claims: [], copy: { caption: null, hashtags: [] }, flow: { kind: p.max_seconds ? 'video' : 'image', model: null, prompt: null, handles: [] }, approved_by: null };
  fs.mkdirSync(P('social', id), { recursive: true });
  writeJson(P('social', id, 'post.json'), post);
  fs.writeFileSync(P('social', id, 'post.md'), fill('post.md', { id, campaign: plan.campaign, channel: o.channel, placement: o.placement, locale,
    companion: post.companion_of ?? 'none (a standalone post)' }));
  if (!plan.posts.some((x) => x.id === id)) { plan.posts.push({ id, companion_of: post.companion_of }); writeJson(PLAN, plan); }
  return { post: P('social', id, 'post.json'), brief: P('social', id, 'post.md') };
}

function summary() {
  const plan = readPlan(), all = units(), links = readJson(P('links', 'links.json'));
  const row = (u) => ({ id: u.id, status: u.data?.status ?? null, rows: u.rows.length, channels: [...new Set(u.rows.map((r) => r.channel))],
    finals: new Set(u.rows.filter((r) => r.media !== false && finalOf(u.dir, r.final ?? r.id)).map((r) => r.final ?? r.id)).size,
    finals_needed: new Set(u.rows.filter((r) => r.media !== false).map((r) => r.final ?? r.id)).size, candidates: candidates(u.id).length });
  const made = new Set(all.map((u) => u.id));
  return { campaign: plan.campaign, status: plan.status, dates: plan.dates, window: plan.window, locales: plan.locales,
    locale_review: plan.locale_review, budget_cap: plan.budget_cap, research_run: plan.research_run,
    strategy: { file: 'strategy/ad-strategy.md', status: status(P('strategy', 'ad-strategy.md')) },
    ads: all.filter((u) => u.type === 'ad').map(row),
    posts: all.filter((u) => u.type === 'post').map((u) => ({ ...row(u), companion_of: u.data?.companion_of ?? null })),
    not_made_yet: [...plan.ads, ...plan.posts].map((x) => x.id).filter((id) => !made.has(id)),
    links: links?.links?.length ?? 0, landing_pages: fs.existsSync(P('links', 'landing')) ? fs.readdirSync(P('links', 'landing')).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)) : [],
    flow_project_url: readJson(P('flow.json'))?.project_url ?? null };
}

// width, height and length of a media file from ffprobe; null when ffprobe is not installed (OE_FFPROBE names another one)
const FFPROBE = (process.env.OE_FFPROBE ?? 'ffprobe').split('|');
function probe(file) {
  const r = spawnSync(FFPROBE[0], [...FFPROBE.slice(1), '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height:format=duration', '-of', 'json', file], { encoding: 'utf8' });
  if (r.error) return null;
  try {
    const j = JSON.parse(r.stdout), s = j.streams?.[0];
    return s?.width ? { width: s.width, height: s.height, seconds: Number(j.format?.duration) || null } : { unreadable: true };
  } catch { return { unreadable: true }; }
}

function check() {
  const plan = readPlan(), problems = [], warnings = [], unchecked = [];
  const list = (k) => Array.isArray(plan[k]) ? plan[k] : (problems.push(`plan.json: ${k} must be a list`), []);
  const ids = (k) => new Set(list(k).map((x) => x.id));

  // the plan and its cross-references
  if (!CAMPAIGN.includes(plan.status)) problems.push(`plan.json: status must be one of ${CAMPAIGN.join(', ')}, got ${plan.status}`);
  const locales = Array.isArray(plan.locales) && plan.locales.length ? plan.locales : (problems.push('plan.json: locales must list at least one language code'), []);
  for (const k of ['audiences', 'angles', 'hooks', 'offers', 'ads', 'posts', 'claims']) {
    const seen = new Set();
    for (const x of list(k)) {
      if (!SLUG.test(x.id ?? '')) problems.push(`plan.json: ${k} id ${x.id} must be a lowercase slug`);
      if (seen.has(x.id)) problems.push(`plan.json: ${k} id ${x.id} is used twice`);
      seen.add(x.id);
    }
  }
  const angles = new Map(list('angles').map((a) => [a.id, a])), hooks = new Map(list('hooks').map((h) => [h.id, h]));
  const claims = new Map(list('claims').map((c) => [c.id, c])), offers = ids('offers'), audiences = ids('audiences'), declaredAds = ids('ads'), declaredPosts = ids('posts');
  for (const h of list('hooks')) if (!angles.has(h.angle)) problems.push(`plan.json: hook ${h.id} names angle ${h.angle}, which does not exist`);
  const refs = (where, x) => {
    if (!angles.has(x.angle)) problems.push(`${where}: angle ${x.angle} is not in plan.json`);
    if (!hooks.has(x.hook)) problems.push(`${where}: hook ${x.hook} is not in plan.json`);
    else if (hooks.get(x.hook).angle !== x.angle) problems.push(`${where}: hook ${x.hook} belongs to angle ${hooks.get(x.hook).angle}, not ${x.angle}`);
    if (x.offer != null && !offers.has(x.offer)) problems.push(`${where}: offer ${x.offer} is not in plan.json`);
    if (x.audience != null && !audiences.has(x.audience)) problems.push(`${where}: audience ${x.audience} is not in plan.json`);
  };
  for (const a of list('ads')) refs(`plan.json ad ${a.id}`, a);
  for (const p of list('posts')) if (p.companion_of != null && !declaredAds.has(p.companion_of)) problems.push(`plan.json post ${p.id}: companion_of ${p.companion_of} is not a declared ad`);
  for (const c of claims.values()) {
    if (!CLAIMS.includes(c.type)) problems.push(`plan.json claim ${c.id}: type must be one of ${CLAIMS.join(', ')}`);
    if (!['approved', 'not-reviewed'].includes(c.status)) problems.push(`plan.json claim ${c.id}: status must be approved or not-reviewed`);
  }
  const strategyMd = P('strategy', 'ad-strategy.md');
  if (!fs.existsSync(strategyMd)) problems.push('strategy/ad-strategy.md is missing');

  // research evidence: every [E#] cited in the strategy or an ad must be in the research run's evidence.json
  const all = units(), text = (f) => fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '';
  const texts = [['strategy/plan.json', JSON.stringify(plan)], ['strategy/ad-strategy.md', text(strategyMd)],
    ...all.map((u) => [`${u.type === 'ad' ? 'ads' : 'social'}/${u.id}/${u.type}.md`, text(path.join(u.dir, `${u.type}.md`))])];
  const cited = texts.flatMap(([where, t]) => [...new Set(t.match(/\[E\d+\]/gi) ?? [])].map((c) => [where, c.toUpperCase()]));
  if (plan.research_run) {
    const bundle = readJson(P(plan.research_run, 'evidence.json'));
    if (!bundle) problems.push(`research_run ${plan.research_run} has no evidence.json`);
    else {
      const have = new Set((bundle.evidence ?? []).map((e) => `[${String(e.id).toUpperCase()}]`));
      for (const [where, c] of cited) if (!have.has(c)) problems.push(`${where} cites ${c}, which is not in ${plan.research_run}/evidence.json`);
    }
  } else if (cited.length) unchecked.push('evidence citations ([E#]) not checked: plan.json has no research_run');

  // declared and made
  for (const u of all) if (!(u.type === 'ad' ? declaredAds : declaredPosts).has(u.id)) problems.push(`${u.type} ${u.id} has a folder but is not declared in strategy/plan.json`);
  const made = new Set(all.map((u) => u.id));
  for (const id of [...declaredAds, ...declaredPosts]) if (!made.has(id)) warnings.push(`${id} is declared in plan.json but not made yet (ads.mjs new-ad / new-social)`);

  const linkPlan = readJson(P('links', 'links.json')), links = new Map((linkPlan?.links ?? []).map((l) => [l.id, l]));
  const kit = bf.kitFor(root), files = kit ? bf.load(kit).files : [], rulesKit = findBrandKit(root);
  let pending = 0, ffprobeMissing = false;

  for (const u of all) {
    const d = u.data, at = `${u.type} ${u.id}`, bad = (msg) => problems.push(`${at}: ${msg}`);
    if (!d) { bad(`${u.type === 'ad' ? 'ad.json' : 'post.json'} is missing`); continue; }
    if (d.id !== u.id) bad(`id ${d.id} does not match its folder`);
    if (!UNIT.includes(d.status)) bad(`status must be one of ${UNIT.join(', ')}, got ${d.status}`);
    const shipping = ['qa', 'approved', 'live'].includes(d.status);
    if (['approved', 'live'].includes(d.status) && !d.approved_by) bad(`status ${d.status} needs approved_by`);
    if (d.status === 'retired') continue;
    if (u.type === 'ad') refs(at, d);
    else if (d.companion_of != null && !declaredAds.has(d.companion_of)) bad(`companion_of ${d.companion_of} is not a declared ad`);

    // claims: on file, approved by a named reviewer, in date
    for (const cid of d.claims ?? []) {
      const c = claims.get(cid);
      if (!c) bad(`claim ${cid} is not in plan.json`);
      else if (c.status !== 'approved' || !c.reviewer) bad(`claim ${cid} is not approved by a named reviewer`);
      else if (c.expires && c.expires < today()) bad(`claim ${cid} expired on ${c.expires}`);
    }

    if (!u.rows.length) bad('has no rows');
    const seen = new Set(), probed = new Map();
    for (const r of u.rows) {
      const p = PLACEMENTS[r.placement], rat = `${at} row ${r.id}`, rbad = (msg) => problems.push(`${rat}: ${msg}`);
      if (seen.has(r.id)) rbad('row id is used twice');
      seen.add(r.id);
      if (!CHANNELS.includes(r.channel)) rbad(`channel must be one of ${CHANNELS.join(', ')}, got ${r.channel}`);
      if (!p) { rbad(`placement must be one of ${Object.keys(PLACEMENTS).join(', ')}, got ${r.placement}`); continue; }
      if (!locales.includes(r.locale)) rbad(`locale ${r.locale} is not one of the campaign's: ${locales.join(', ')}`);
      else if (r.locale !== locales[0] && !plan.locale_review?.[r.locale])
        (shipping ? problems : warnings).push(`${rat}: no native reviewer is named for ${r.locale} (plan.json locale_review)`);
      const media = r.media !== false;
      if (media !== p.media) rbad(`${r.placement} is ${p.media ? 'a media' : 'a text-only'} placement: media must be ${p.media}`);
      if (p.media && !p.ratios.includes(r.ratio)) rbad(`ratio ${r.ratio} is not ${p.ratios.join(' or ')}`);

      // the link: there, this unit's, in this language; and for an ad the page says what the angle promises
      const promise = u.type === 'ad' ? angles.get(d.angle)?.promise : null;
      if (u.type === 'ad' && promise && !(typeof promise === 'string' ? promise : promise[r.locale])) rbad(`angle ${d.angle} has no ${r.locale} promise`);
      if (r.link_id == null) { if (u.type === 'ad' && r.placement !== 'landing-hero') rbad('needs a link_id'); }
      else if (!linkPlan) rbad(`link ${r.link_id}: links/links.json is missing (campaign-links)`);
      else {
        const l = links.get(r.link_id);
        if (!l) rbad(`link ${r.link_id} is not in links/links.json`);
        else {
          if (l.ad !== u.id) rbad(`link ${r.link_id} names ${l.ad ?? 'no ad'}, not ${u.id}`);
          if (l.locale && l.locale !== r.locale) rbad(`link ${r.link_id} is a ${l.locale} link`);
          const slug = l.path?.match(/^\/go\/([^/?#]+)/)?.[1], page = slug && readJson(P('links', 'landing', `${slug}.json`));
          const h1 = page?.content?.find((b) => b?.type === 'Hero')?.props?.h1, want = promise && (typeof promise === 'string' ? promise : promise[r.locale]);
          const got = h1 && typeof h1 === 'object' ? h1[r.locale] : h1;
          if (slug && !page) rbad(`link ${r.link_id}: landing/${slug}.json is missing`);
          else if (page && want && got !== want) rbad(`message match: landing/${slug}.json h1 "${got ?? ''}" is not the angle's promise "${want}"`);
        }
      }

      // copy: there, inside the placement's limits, clean of banned phrases, prices backed by a claim
      const copy = u.type === 'ad' ? d.copy?.[r.locale] : d.copy;
      if (!copy) rbad(`no ${r.locale} copy`);
      else {
        for (const k of ['headlines', 'descriptions'].filter((x) => p[x])) {
          const v = Array.isArray(copy[k]) ? copy[k] : [];
          if (v.length < p[k].min || v.length > p[k].max) rbad(`${k}: ${v.length} given, needs ${p[k].min} to ${p[k].max}`);
          for (const t of v) if (String(t).length > p[k].chars) rbad(`${k}: "${t}" is ${String(t).length} characters, over ${p[k].chars}`);
        }
        const text = JSON.stringify(copy);
        for (const phrase of plan.lexicon?.banned ?? []) if (text.toLowerCase().includes(String(phrase).toLowerCase())) rbad(`copy uses the banned phrase "${phrase}"`);
        if (/\$\s?\d/.test(text) && !(d.claims ?? []).some((cid) => claims.get(cid)?.type === 'price')) rbad('copy shows a dollar figure without a price claim');
      }

      // the finished file: only a row that is shipping must have one; a final needs its sidecar and passes ffprobe
      if (!media) continue;
      const name = r.final ?? r.id, final = finalOf(u.dir, name);
      if (!final) { if (shipping) rbad(`no final file final/${name}.<ext>`); else pending++; continue; }
      const side = readJson(final + '.json');
      if (!side) rbad(`final/${path.basename(final)} has no provenance sidecar (${path.basename(final)}.json)`);
      else if (d.needs_logo && !(side.inputs ?? []).some((i) => files.some((f) => f.kind === 'logo' && i === `brand:${f.id}`)))
        rbad(`final/${path.basename(final)}: needs_logo, but no brand:<logo id> is among the sidecar's inputs`);
      if (!probed.has(final)) probed.set(final, probe(final));
      const m = probed.get(final);
      if (!m) { ffprobeMissing = true; unchecked.push(`${rat}: media (ratio, size, length) not checked`); continue; }
      if (m.unreadable) { rbad(`ffprobe could not read final/${path.basename(final)}`); continue; }
      const [a, b] = r.ratio.split(':').map(Number);
      if (Math.abs(m.width / m.height - a / b) > 0.01 * (a / b)) rbad(`final is ${m.width}x${m.height}, not ${r.ratio}`);
      if (p.min_width && m.width < p.min_width) rbad(`final is ${m.width} px wide, under ${p.min_width}`);
      if (p.max_seconds && m.seconds > p.max_seconds) rbad(`final runs ${m.seconds} s, over the placement's ${p.max_seconds} s`);
      if (r.seconds && m.seconds > r.seconds + 1) rbad(`final runs ${m.seconds} s, over the planned ${r.seconds} s`);
    }

    // rights: every brand handle the prompt uses is a registered file, not blocked, and allowed where the rows run
    const uses = [...new Set(u.rows.map((r) => PLACEMENTS[r.placement]?.use).filter(Boolean))];
    for (const h of d.flow?.handles ?? []) {
      if (!/^@(brand|dest)-/.test(h)) continue;
      const f = files.find((x) => `@${x.kind === 'destination' ? 'dest' : 'brand'}-${x.id}` === h);
      if (!f) { bad(`handle ${h} is not a file in the org's brand-files.json`); continue; }
      const why = bf.blockers(f, kit);
      if (why.length) bad(`handle ${h} is blocked: ${why.join('; ')}`);
      else if (bf.neverFlow(f)) bad(`handle ${h} is a file that never goes to a generator`);
      for (const use of uses) if ((f.usage?.never ?? []).includes(use)) bad(`handle ${h} may not be used in ${use} work`);
    }
    for (const line of bf.promptProblems(rulesKit, d.flow?.prompt, { kind: d.flow?.kind ?? null })) bad(`prompt breaks the org rule ${line}`);
    // a generated file made from an input that was blocked
    for (const c of candidates(u.id)) {
      const blocked = readJson(c + '.json')?.blocked_inputs;
      if (blocked?.length) bad(`${path.relative(root, c).split(path.sep).join('/')} was made from blocked inputs (${blocked.join(', ')}): clear them or remove the file`);
    }
  }
  if (ffprobeMissing) unchecked.unshift('ffprobe was not found: install ffmpeg, or set OE_FFPROBE');
  if (['ready', 'live'].includes(plan.status))
    for (const u of all.filter((x) => x.type === 'ad' && x.data && !['approved', 'live', 'retired'].includes(x.data.status)))
      problems.push(`plan.json status ${plan.status}: ad ${u.id} is ${u.data.status}, not approved`);
  return { ok: !problems.length, ads: all.filter((u) => u.type === 'ad').length, posts: all.filter((u) => u.type === 'post').length,
    pending_finals: pending, problems, warnings, unchecked };
}

main(async () => {
  const [cmd, ...rest] = process.argv.slice(2), str = { type: 'string' };
  const { values: o, positionals } = parseArgs({ args: rest, allowPositionals: true, options: {
    locales: str, window: str, 'research-run': str, angle: str, hook: str, offer: str, audience: str, row: { type: 'string', multiple: true },
    seconds: str, kind: str, model: str, 'no-logo': { type: 'boolean' }, channel: str, placement: str, locale: str, ratio: str,
    'companion-of': str, link: str } });
  if (cmd === 'init') return print(init(o));
  if (cmd === 'status') return print(summary());
  if (cmd === 'new-ad') return print(newAd(positionals[0], o));
  if (cmd === 'new-social') return print(newSocial(positionals[0], o));
  if (cmd === 'check') {
    const r = check();
    print(r);
    if (!r.ok) process.exitCode = 1;
    return;
  }
  throw new Error('usage: ads.mjs init | status | new-ad | new-social | check (see the header of ads.mjs)');
}, 'ad strategy');
