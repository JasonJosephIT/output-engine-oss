// No-key ad-library collectors for REM runs: Google Ads Transparency (plain HTTP), LinkedIn Ad Library
// (plain HTTP) and Meta Ad Library (a headless browser). `fill` reads them for the paid_* unknowns of an
// existing run and merges each finding into evidence.json in REM's own evidence shapes (sources/paid.ts).
// The script does all the reading; page text is stored as evidence and never acted on.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { request, writeJson } from '../../../lib/common.mjs';
import { openBrowser } from './cdp.mjs';

const COLLECTOR = 'output-engine adlib (no key)';
const DAY = 86_400;
const SUFFIX = /(\s+(inc|llc|ltd|limited|corp|co|gmbh|bv|sa|pty))+$/;

export const CHANNELS = {
  meta: { channel: 'paid_meta', source: 'meta_ads', run: 'adlib_meta' },
  google: { channel: 'paid_google', source: 'google_ads', run: 'adlib_google' },
  linkedin: { channel: 'paid_linkedin', source: 'linkedin_ads', run: 'adlib_linkedin' },
};

// ---- small helpers --------------------------------------------------------------------------------

export const norm = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
// "Example App Inc" and "Example App" give the same key: a trailing legal suffix goes first.
export const brandKey = (s) => norm(String(s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().replace(SUFFIX, ''));
// Two names are the same advertiser only when they share a non-empty key: a name with no latin letters
// or digits has an empty key and must not match every other such name.
export const sameName = (a, b, key = brandKey) => key(a) !== '' && key(a) === key(b);
const clip = (s, n) => (s == null ? undefined : String(s).replace(/\s+/g, ' ').trim().slice(0, n));
const day = (unix) => (unix ? new Date(Number(unix) * 1000).toISOString().slice(0, 10) : undefined);
const tally = (xs) => {
  const out = {};
  for (const x of xs) if (typeof x === 'string' && x) out[x] = (out[x] ?? 0) + 1;
  return Object.fromEntries(Object.entries(out).sort((a, b) => b[1] - a[1]).slice(0, 12));
};
const unent = (s) => String(s ?? '').replace(/&(amp|quot|lt|gt|#39|#x27);/g, (_, e) =>
  ({ amp: '&', quot: '"', lt: '<', gt: '>', '#39': "'", '#x27': "'" })[e]).trim();
const bareDomain = (d) => String(d ?? '').replace(/^www\./, '');

// ---- Google Ads Transparency ----------------------------------------------------------------------

const FORMATS = { 1: 'text', 2: 'image', 3: 'video' };
const googleBase = () => process.env.OE_ADLIB_GOOGLE_URL || 'https://adstransparency.google.com';
const adLink = (adv, cr) => `https://adstransparency.google.com/advertiser/${adv}/creative/${cr}?region=anywhere`;

export function parseGoogleSuggestions(j) {
  return (j?.['1'] ?? []).filter((s) => s?.['1']?.['2']).map((s) => ({ name: s['1']['1'], id: s['1']['2'], country: s['1']['3'] }));
}

export function parseGoogleCreatives(j) {
  const ads = (j?.['1'] ?? []).map((c) => ({
    advertiserId: c['1'], creativeId: c['2'], format: FORMATS[c['4']],
    firstShown: day(c['6']?.['1']), lastShown: day(c['7']?.['1']), advertiser: c['12'], domain: c['14'],
    lastShownUnix: Number(c['7']?.['1']) || 0,
  }));
  // ponytail: "4" is the count Google shows (a lower bound when it says 50000+); "5" is the upper bound.
  const total = [j?.['4'], j?.['5']].map((v) => parseInt(v, 10)).find(Number.isFinite);
  if (ads.length && total === undefined) throw new Error('Google Ads Transparency gave ads but no total count (layout change)');
  return { total: total ?? 0, ads };
}

async function googlePost(rpc, req) {
  const r = await request(googleBase(), `/anji/_/rpc/SearchService/${rpc}?authuser=`, {
    method: 'POST', raw: true, timeoutMs: 30_000,
    headers: { 'content-type': 'application/x-www-form-urlencoded;charset=UTF-8' },
    body: new URLSearchParams({ 'f.req': JSON.stringify(req) }).toString(),
  });
  if (r.status !== 200) throw new Error(`Google Ads Transparency ${rpc} answered HTTP ${r.status}`);
  try { return JSON.parse(r.buf.toString('utf8')); } catch { throw new Error(`Google Ads Transparency ${rpc} did not answer JSON`); }
}

const PAGE = { 1: 1, 2: 0, 3: 2344 };
const byDomain = (d) => googlePost('SearchCreatives', { 2: 40, 3: { 12: { 1: d, 2: true } }, 7: PAGE }).then(parseGoogleCreatives);
const byAdvertiser = (id) => googlePost('SearchCreatives', { 2: 40, 3: { 13: { 1: [id] } }, 7: PAGE }).then(parseGoogleCreatives);

export async function collectGoogle({ brand, domain, aliases = [] }) {
  const domains = [...new Set([domain, ...aliases].filter(Boolean).map(bareDomain))];
  let found = null;
  for (const d of domains) {
    const r = await byDomain(d);
    if (r.ads.length) { found = { ...r, matchedBy: 'domain', domain: d }; break; }
  }
  if (!found && brand) {
    const sug = parseGoogleSuggestions(await googlePost('SearchSuggestions', { 1: brand, 2: 10, 3: 10 }))
      .find((s) => sameName(s.name, brand));
    if (sug) {
      const r = await byAdvertiser(sug.id);
      if (r.ads.length) found = { ...r, matchedBy: 'advertiser_name', advertiser: sug };
    }
  }
  const checked = `${domains.length ? `domain ${domains.join(', ')} and ` : ''}exact advertiser name "${brand}" only`;
  if (!found) {
    return {
      method: 'http', content: [],
      evidence: {
        source: 'google_ads', kind: 'observation',
        title: `Google ads: none found for ${domains.join(', ') || 'the domain'} or advertiser "${brand}"`,
        url: domains[0] ? `https://adstransparency.google.com/?region=anywhere&domain=${domains[0]}` : 'https://adstransparency.google.com/?region=anywhere',
        data: { estimate: 0, shownLast30d: 0, sampled: 0, note: `Checked ${checked}.` },
      },
    };
  }
  const { ads, total, matchedBy } = found;
  const now = Date.now() / 1000;
  const recent = ads.filter((a) => a.lastShownUnix && now - a.lastShownUnix < 30 * DAY).length;
  const formats = tally(ads.map((a) => a.format));
  const advertisers = tally(ads.map((a) => a.advertiser));
  const subject = matchedBy === 'domain' ? `pointing at ${found.domain}` : `by ${found.advertiser.name}`;
  return {
    method: 'http',
    evidence: {
      source: 'google_ads', kind: 'observation',
      title: `Google ads: ~${total} ads ${subject} (${recent} shown in last 30d of ${ads.length} sampled), formats ${Object.keys(formats).join('/') || 'n/a'}`,
      url: matchedBy === 'domain'
        ? `https://adstransparency.google.com/?region=anywhere&domain=${found.domain}`
        : `https://adstransparency.google.com/advertiser/${found.advertiser.id}?region=anywhere`,
      data: {
        matchedBy,
        ...(matchedBy === 'domain' ? { domain: found.domain } : { advertiser: { id: found.advertiser.id, name: found.advertiser.name, country: found.advertiser.country } }),
        estimate: total, sampled: ads.length, formats, advertisers,
        note: [Object.keys(advertisers).length > 1 && 'Multiple advertiser names bid on this domain — check for resellers, affiliates or agencies.',
          total > ads.length && `shownLast30d is counted in the ${ads.length} sampled ads, not all ${total}.`].filter(Boolean).join(' ') || undefined,
        shownLast30d: recent,
        sample: ads.slice(0, 8).map((a) => ({ advertiser: a.advertiser, format: a.format, firstShown: a.firstShown, lastShown: a.lastShown, url: adLink(a.advertiserId, a.creativeId) })),
      },
    },
    content: ads.map((a) => ({
      id: `google:${a.creativeId}`, platform: 'google_ads', kind: 'ad', url: adLink(a.advertiserId, a.creativeId),
      title: `${a.format ?? 'ad'} by ${a.advertiser ?? '?'}`, author: a.advertiser, date: a.firstShown,
      status: a.lastShownUnix && now - a.lastShownUnix < 30 * DAY ? 'active' : 'inactive', tags: [a.format].filter(Boolean),
    })),
  };
}

// ---- LinkedIn Ad Library --------------------------------------------------------------------------

export function parseLinkedin(html) {
  return String(html).split(/<li class="search-result-item/).slice(1).map((b) => {
    const id = b.match(/\/ad-library\/detail\/(\d+)/)?.[1];
    return id && {
      id,
      advertiser: unent(b.match(/font-bold[^>]*>\s*([^<]+?)\s*<\/div>/)?.[1]),
      type: b.match(/data-creative-type="(\w+)"/)?.[1],
      body: unent(b.match(/commentary__content[^>]*>([^<]*)/)?.[1]),
      headline: unent(b.match(/<h2[^>]*>\s*([^<]*?)\s*<\/h2>/)?.[1]),
    };
  }).filter(Boolean);
}

export async function collectLinkedin({ brand }) {
  const base = process.env.OE_ADLIB_LINKEDIN_URL || 'https://www.linkedin.com';
  const r = await request(base, `/ad-library/search?accountOwner=${encodeURIComponent(brand)}`, {
    raw: true, timeoutMs: 30_000, headers: { 'user-agent': 'Mozilla/5.0', 'accept-language': 'en-US,en;q=0.9' },
  });
  if (r.status !== 200) throw new Error(`LinkedIn Ad Library answered HTTP ${r.status}`);
  const html = r.buf.toString('utf8');
  if (!/search-results-container|bg-emptyWaiting/.test(html)) throw new Error('the LinkedIn Ad Library page held no results markup (login wall, block or layout change)');
  const all = parseLinkedin(html);
  // The search is fuzzy ("Notion" also returns "Notion Studios"); keep exact advertiser matches, as REM does.
  const ads = all.filter((a) => sameName(a.advertiser, brand, norm));
  const others = Object.keys(tally(all.filter((a) => !ads.includes(a)).map((a) => a.advertiser))).slice(0, 8);
  const manual = `https://www.linkedin.com/ad-library/search?accountOwner=${encodeURIComponent(brand)}`;
  const url = (a) => `https://www.linkedin.com/ad-library/detail/${a.id}`;
  if (!ads.length) {
    return {
      method: 'http', content: [],
      evidence: {
        source: 'linkedin_ads', kind: 'observation', title: `LinkedIn ads: none found for advertiser "${brand}"`, url: manual,
        data: { otherAdvertisersMatched: others, note: `Checked exact advertiser name "${brand}" only.` },
      },
    };
  }
  return {
    method: 'http',
    evidence: {
      source: 'linkedin_ads', kind: 'observation',
      title: `LinkedIn ads: ${ads.length} ads by ${ads[0].advertiser} in first page (${all.length} fuzzy matches)`, url: manual,
      data: {
        adTypes: tally(ads.map((a) => a.type)), otherAdvertisersMatched: others,
        sample: ads.slice(0, 8).map((a) => ({ headline: clip(a.headline, 140), body: clip(a.body, 300), type: a.type, url: url(a) })),
      },
    },
    content: ads.map((a) => ({
      id: `liad:${a.id}`, platform: 'linkedin_ads', kind: 'ad', url: url(a), title: clip(a.headline, 140) || undefined,
      text: clip(a.body, 500) || undefined, author: a.advertiser, tags: [a.type].filter(Boolean),
    })),
  };
}

// ---- Meta Ad Library (browser) --------------------------------------------------------------------

// The page is ready when its embedded JSON holds ads, or a result count (which may be 0).
export const META_READY = `[...document.querySelectorAll('script[type="application/json"]')].some((s) => /ad_archive_id|search_results_connection/.test(s.textContent))`;
const metaUrl = (status, extra) => `https://www.facebook.com/ads/library/?active_status=${status}&ad_type=all&country=ALL&${extra}`;

// { ads: [every object with an ad_archive_id, once each], count: search_results_connection.count or null }
export function extractMeta(html) {
  const ads = new Map();
  let count = null;
  const walk = (o) => {
    if (!o || typeof o !== 'object') return;
    if (o.ad_archive_id && !ads.has(o.ad_archive_id)) ads.set(o.ad_archive_id, o);
    if (count === null && Number.isFinite(o.search_results_connection?.count)) count = o.search_results_connection.count;
    for (const v of Object.values(o)) walk(v);
  };
  for (const m of String(html).matchAll(/<script type="application\/json"[^>]*>([\s\S]*?)<\/script>/g)) {
    if (!/ad_archive_id|search_results_connection/.test(m[1])) continue;
    try { walk(JSON.parse(m[1])); } catch {}
  }
  return { ads: [...ads.values()], count };
}

// Pages the keyword results hold, most ads first; the exact one is the page named like the brand.
export function metaPages(ads, brand) {
  const pages = new Map();
  for (const a of ads) {
    const id = a.page_id ?? a.snapshot?.page_id;
    if (!id) continue;
    const p = pages.get(id) ?? { id, name: a.page_name ?? a.snapshot?.page_name, ads: 0, likes: a.snapshot?.page_like_count };
    p.ads++;
    pages.set(id, p);
  }
  const list = [...pages.values()].sort((a, b) => b.ads - a.ads);
  const same = list.filter((p) => sameName(p.name, brand));
  return { page: same[0] ?? null, sameName: same.length, candidates: list };
}

// host + path of an ad's landing link, as REM keys them.
function landingKey(u) {
  try {
    const x = new URL(u);
    return /^(fb\.me|l\.facebook\.com)$/.test(x.hostname) ? null : `${x.hostname.replace(/^www\./, '')}${x.pathname.replace(/\/$/, '')}`;
  } catch { return null; }
}

function metaMedia(snap) {
  const cards = [snap ?? {}, ...(snap?.cards ?? [])];
  let thumb, video;
  for (const c of cards) {
    const v = (c.videos ?? [])[0] ?? c;
    video ??= v?.video_hd_url ?? v?.video_sd_url ?? undefined;
    thumb ??= v?.video_preview_image_url ?? c.images?.[0]?.resized_image_url ?? c.images?.[0]?.original_image_url ?? c.resized_image_url ?? c.original_image_url ?? undefined;
  }
  return { thumb: thumb || undefined, video: video || undefined };
}

// getHtml(url) -> the rendered page HTML. Injected so tests need no browser.
export async function collectMeta({ brand }, getHtml) {
  const keyword = extractMeta(await getHtml(metaUrl('all', `q=${encodeURIComponent(brand)}&search_type=keyword_unordered`)));
  if (!keyword.ads.length) throw new Error('the Meta Ad Library page held no ad data (login wall, block or layout change)');
  const { page, sameName, candidates } = metaPages(keyword.ads, brand);
  if (!page) {
    throw new Error(`no Meta page matched "${brand}" exactly (candidates: ${candidates.slice(0, 4).map((p) => p.name).join(', ') || 'none'})`);
  }
  const view = async (status) => extractMeta(await getHtml(metaUrl(status, `view_all_page_id=${page.id}&search_type=page&media_type=all`)));
  const all = await view('all');
  if (!Number.isFinite(all.count)) throw new Error(`the Meta page view for ${page.name} showed no result count`);
  const active = await view('active');
  if (!Number.isFinite(active.count)) throw new Error(`the Meta page view for ${page.name} showed no active-ad count`);
  const seen = new Set();
  const ads = [...all.ads, ...active.ads].filter((a) => !seen.has(a.ad_archive_id) && seen.add(a.ad_archive_id));
  const now = Date.now() / 1000;
  const ranDays = (a) => (a.start_date && (a.is_active || a.end_date) ? Math.max(1, Math.round(((a.is_active ? now : a.end_date) - a.start_date) / DAY)) : 0);
  const adView = (a) => ({
    runningDays: ranDays(a), active: Boolean(a.is_active), started: day(a.start_date), ended: a.is_active ? undefined : day(a.end_date),
    format: a.snapshot?.display_format, variants: a.collation_count ?? 1,
    title: clip(a.snapshot?.title ?? a.snapshot?.cards?.[0]?.title, 140), body: clip(a.snapshot?.body?.text ?? a.snapshot?.cards?.[0]?.body, 400),
    cta: a.snapshot?.cta_text, landing: a.snapshot?.link_url, url: `https://www.facebook.com/ads/library/?id=${a.ad_archive_id}`,
  });
  const total = all.count;
  const activeNow = active.count;
  const launched = ads.filter((a) => a.start_date && now - a.start_date <= 30 * DAY).length;
  const lastRan = ads.map((a) => (a.is_active ? now : a.end_date ?? 0)).reduce((m, x) => Math.max(m, x), 0);
  const activeText = activeNow === undefined ? '' : `, ${activeNow} active now${activeNow === 0 && total ? ` (paused — last ran ${day(lastRan) ?? 'unknown'})` : ''}`;
  return {
    method: 'browser',
    evidence: {
      source: 'meta_ads', kind: 'observation',
      title: `Meta ads: ${total} ads in library${activeText}, ${launched} launched in last 30d (sample of ${ads.length})`,
      url: `https://www.facebook.com/ads/library/?active_status=all&ad_type=all&country=ALL&view_all_page_id=${page.id}`,
      data: {
        page: { id: page.id, name: page.name, likes: page.likes },
        // Several pages can carry a brand's name (resellers, impostors): say so instead of guessing silently.
        ...(sameName > 1 && { note: `${sameName} Meta pages are named like "${brand}"; this is the one with the most ads in the keyword results.` }),
        totalInLibrary: total, activeNow, sampled: ads.length, activeInSample: ads.filter((a) => a.is_active).length,
        lastRan: lastRan ? day(lastRan) : null, launchedLast30d: launched,
        formats: tally(ads.map((a) => a.snapshot?.display_format)), ctas: tally(ads.map((a) => a.snapshot?.cta_text)),
        platforms: tally(ads.flatMap((a) => a.publisher_platform ?? [])),
        landingPages: tally(ads.map((a) => landingKey(a.snapshot?.link_url)).filter(Boolean)),
        longestRunning: [...ads].sort((x, y) => ranDays(y) - ranDays(x)).slice(0, 8).map(adView),
        newest: [...ads].sort((x, y) => (y.start_date ?? 0) - (x.start_date ?? 0)).slice(0, 5).map(adView),
      },
    },
    content: ads.map((a) => {
      const v = adView(a), m = metaMedia(a.snapshot);
      return {
        id: `meta:${a.ad_archive_id}`, platform: 'meta_ads', kind: 'ad', url: v.url, title: v.title || undefined, text: v.body || undefined,
        thumb: m.thumb, video: m.video, author: a.page_name, date: v.started, status: a.is_active ? 'active' : 'inactive',
        metrics: { runningDays: v.runningDays, variants: v.variants }, tags: [v.runningDays >= 60 ? 'proven (60d+)' : '', v.format, v.cta].filter(Boolean),
      };
    }),
  };
}

// ---- fill: merge into the run's evidence.json -----------------------------------------------------

const STRIP = /; adlib \(no key\): .*$/;

// Pure: adds one collector result to the bundle. Evidence ids continue from the bundle's max, never reused.
export function mergeResult(bundle, spec, result, ms = 0) {
  bundle.evidence ??= []; bundle.unknowns ??= []; bundle.content ??= []; bundle.sources ??= [];
  const next = Math.max(0, ...bundle.evidence.map((e) => Number(/^E(\d+)$/.exec(e.id)?.[1] ?? 0))) + 1;
  const item = { id: `E${next}`, observedAt: new Date().toISOString(), ...result.evidence };
  item.data = { ...item.data, collector: COLLECTOR, method: result.method };
  bundle.evidence.push(item);
  bundle.unknowns = bundle.unknowns.filter((u) => u.channel !== spec.channel);
  for (const c of result.content) {
    if (c.url && !bundle.content.some((x) => x.id === c.id)) bundle.content.push({ ...c, evidence: item.id });
  }
  bundle.sources.push({ source: spec.run, status: 'ok', ms });
  return item;
}

export function noteFailure(bundle, spec, reason, ms = 0) {
  bundle.unknowns ??= []; bundle.sources ??= [];
  const u = bundle.unknowns.find((x) => x.channel === spec.channel);
  if (u) u.reason = `${String(u.reason).replace(STRIP, '')}; adlib (no key): ${reason}`;
  bundle.sources.push({ source: spec.run, status: 'error', reason, ms });
  return u;
}

// REM's own scorecard over the merged items; null when REM is not installed.
async function rescore(bundle, remDist) {
  if (!remDist || !fs.existsSync(path.join(remDist, 'analyze', 'scorecard.js'))) return null;
  const { EvidenceStore } = await import(pathToFileURL(path.join(remDist, 'evidence.js')).href);
  const { scorecard } = await import(pathToFileURL(path.join(remDist, 'analyze', 'scorecard.js')).href);
  const store = new EvidenceStore();
  const adSources = Object.values(CHANNELS).map((c) => c.source);
  const newest = new Map(bundle.evidence.filter((e) => adSources.includes(e.source)).map((e) => [e.source, e]));
  store.items.push(...bundle.evidence.filter((e) => !newest.has(e.source) || newest.get(e.source) === e));
  store.unknowns.push(...bundle.unknowns);
  return scorecard(store);
}

// deps.getHtml(url) replaces the browser (tests). Returns the summary `fill` prints.
export async function fill(runDir, { only, force = false, remDist = null, deps = {} } = {}) {
  const file = path.resolve(runDir, 'evidence.json');
  if (!fs.existsSync(file)) throw new Error(`no evidence.json in ${runDir}`);
  const bundle = JSON.parse(fs.readFileSync(file, 'utf8'));
  const want = only?.length ? only : Object.keys(CHANNELS);
  const bad = want.filter((k) => !CHANNELS[k]);
  if (bad.length) throw new Error(`unknown channel(s): ${bad.join(', ')}; use: ${Object.keys(CHANNELS).join(', ')}`);
  const unknownNow = (spec) => (bundle.unknowns ?? []).some((u) => u.channel === spec.channel);
  const todo = want.filter((k) => force || unknownNow(CHANNELS[k]));
  const target = { brand: bundle.brand, domain: bundle.target?.domain, aliases: bundle.target?.aliases ?? [] };
  if (!target.brand) throw new Error('the run has no brand name to look up');

  let browser = null, browserPath = null;
  const getHtml = deps.getHtml ?? (async (url) => {
    browser ??= await openBrowser();
    browserPath = browser.exe;
    return browser.goto(url, META_READY);
  });
  const collectors = {
    meta: () => collectMeta(target, getHtml),
    google: () => collectGoogle(target),
    linkedin: () => collectLinkedin(target),
  };
  const outcomes = [];
  try {
    await Promise.all(todo.map(async (k) => {
      const t0 = Date.now();
      try { outcomes.push({ k, result: await collectors[k](), ms: Date.now() - t0 }); }
      catch (e) { outcomes.push({ k, error: String(e.message || e), ms: Date.now() - t0 }); }
    }));
  } finally { await browser?.close(); }

  const filled = [], stillUnknown = [], failed = [];
  for (const k of todo) {
    const spec = CHANNELS[k], o = outcomes.find((x) => x.k === k);
    if (o.result) {
      const e = mergeResult(bundle, spec, o.result, o.ms);
      filled.push({ channel: spec.channel, id: e.id, source: spec.source, title: e.title, url: e.url });
    } else {
      const u = noteFailure(bundle, spec, o.error, o.ms);
      if (u) stillUnknown.push({ channel: spec.channel, reason: o.error, manualCheck: u.manualCheck ?? null });
      else failed.push({ channel: spec.channel, reason: o.error });
    }
  }
  const before = bundle.scorecard ?? [];
  const rows = filled.length ? await rescore(bundle, remDist).catch(() => null) : before;
  if (rows) bundle.scorecard = rows;
  if (filled.length || stillUnknown.length || failed.length) writeJson(file, bundle);
  const old = new Map(before.map((r) => [r.channel, JSON.stringify(r)]));
  return {
    run: runDir, browser: browserPath, filled, still_unknown: stillUnknown, ...(failed.length && { failed }),
    scorecard: (rows ?? []).filter((r) => old.get(r.channel) !== JSON.stringify(r)),
    scorecard_stale: filled.length > 0 && !rows,
  };
}
