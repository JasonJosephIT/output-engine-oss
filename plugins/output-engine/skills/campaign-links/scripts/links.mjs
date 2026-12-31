#!/usr/bin/env node
// A campaign's link plan (links/links.json) and landing specs (links/landing/<slug>.json): check them,
// and export what the website reads plus the ad URL rows.
//   links.mjs check [--strict] [--live]  every draft rule below; --strict adds what must hold before anything ships
//                                        (approved images and claims, reviewed translations); --live also fetches
//                                        each page and compares its h1
//   links.mjs export --to <dir>          strict check, then <dir>/<campaign>/{links.json,landing/,redirects.json,media/}
//                                        and links/ads-urls.csv
// Prints JSON; check exits 1 when it finds problems.
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { findEngine, main, print } from '../../../lib/common.mjs';
import * as bf from '../../../lib/brand-files.mjs';

const SLUG = /^[a-z0-9][a-z0-9-]*$/, LOWER = /^[a-z0-9_-]+$/, LOCALE = /^[a-z]{2,3}(-[A-Za-z0-9]+)*$/;
// the landing blocks a site may render (SKILL.md); anything else would render as nothing
const BLOCKS = ['Hero', 'Text', 'Steps', 'CTA', 'LocationLookup', 'Sources', 'PackageTiers', 'ProofStrip', 'InquiryBar', 'FAQ'];
// personal data must never ride in a URL (privacy rule): named fields, or a bare ZIP-like number
const PII = /(?:^|[?&/_-])(?:zip|postal|postcode|address|addr|email|phone|lat|lng|dob)(?:=|$)|(?<![\d.])\d{5}(?![\d.])/i;
// nor in a prefilled WhatsApp message: an email address or a phone number written out
const EMAIL = /[^\s@]+@[^\s@]+\.[a-z]{2,}/i;
const PHONE = /(?<!\d)(?:\+?\d{1,3}[\s.-]?)?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}(?!\d)|\+\d[\d\s().-]{6,}\d/;

const readJson = (file) => fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
const load = () => {
  const root = findEngine().root, dir = path.join(root, 'links');
  const plan = JSON.parse(fs.readFileSync(path.join(dir, 'links.json'), 'utf8'));
  const landing = path.join(dir, 'landing');
  const pages = Object.fromEntries((fs.existsSync(landing) ? fs.readdirSync(landing) : []).filter((f) => f.endsWith('.json'))
    .map((f) => [f.slice(0, -5), JSON.parse(fs.readFileSync(path.join(landing, f), 'utf8'))]));
  // the ad strategy's machine file (claims, declared ads), when the campaign has one
  return { root, dir, plan, pages, strategy: readJson(path.join(root, 'strategy', 'plan.json')) };
};
const heroOf = (spec) => Array.isArray(spec?.content) ? spec.content.find((b) => b?.type === 'Hero') : undefined;
const h1Of = (spec) => heroOf(spec)?.props?.h1;
// a text prop is a string, or a map of locale to string
const loc = (v, locale) => v && typeof v === 'object' ? v[locale] : v;
// a link's UTMs: explicit utm wins; a bare utm_content is a Google Ads link (its source/medium come from the suffix)
const utmOf = (plan, l) => l.utm ? { source: l.utm.source, medium: l.utm.medium, campaign: l.utm.campaign ?? plan.campaign,
  content: l.utm.content, term: l.utm.term } : { content: l.utm_content };
const query = (u) => Object.entries(u).filter(([, v]) => v).map(([k, v]) => `utm_${k}=${v}`).join('&');
// the site path of a link: its locale's prefix first (plan.locales), a closing slash when the site wants one
const pathOf = (plan, l) => {
  const [p, rest = ''] = ((plan.locales?.[l.locale] ?? '') + l.path).split(/(?=[?#])/);
  return (plan.trailing_slash && !p.endsWith('/') && !/\.[a-z0-9]+$/i.test(p) ? p + '/' : p) + rest;
};
const waUrl = (plan, l) => `https://wa.me/${String(plan.whatsapp).replace(/\D/g, '')}?text=${encodeURIComponent(l.wa.text)}`;
const slugOf = (l) => l.path?.match(/^\/go\/([^/?#]+)/)?.[1];
// the final file of an ad's landing-hero row: ads/<ad-id>/final/landing-hero*.<ext> (sidecars aside)
const adHeroes = (root, ad) => {
  const dir = path.join(root, 'ads', ad, 'final');
  return fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.startsWith('landing-hero') && !f.endsWith('.json')).map((f) => path.join(dir, f)) : [];
};

// Draft rules always; strict adds the ones that would deadlock drafting (an approved image needs the ad that
// needs this page) and so only hold before export.
function check({ root, plan, pages, strategy }, strict = false) {
  const problems = [], ids = new Set(), codes = new Set(), locales = plan.locales ? Object.keys(plan.locales) : null;
  if (!SLUG.test(plan.campaign ?? '')) problems.push(`campaign must be a lowercase slug, got ${plan.campaign}`);
  if (!/^https:\/\/[^/]+$/.test(plan.base ?? '') && !/^http:\/\/127\.0\.0\.1:\d+$/.test(plan.base ?? ''))
    problems.push(`base must be https://<host> with no path, got ${plan.base}`);
  if (plan.suffix && !plan.suffix.includes(`utm_campaign=${plan.campaign}`)) problems.push(`suffix must carry utm_campaign=${plan.campaign}`);
  for (const [code, prefix] of Object.entries(plan.locales ?? {}))
    if (!LOCALE.test(code) || !/^(\/[a-z0-9-]+)?$/.test(prefix)) problems.push(`locales: ${code} -> ${prefix} must be a language code and a /prefix (or "")`);
  if (plan.whatsapp != null && !/^\+[1-9]\d{6,14}$/.test(plan.whatsapp)) problems.push(`whatsapp must be an E.164 number like +15551234567, got ${plan.whatsapp}`);
  for (const b of plan.blocks ?? []) if (!BLOCKS.includes(b)) problems.push(`blocks: ${b} is not one of ${BLOCKS.join(', ')}`);
  const allowed = plan.blocks ?? BLOCKS, links = new Map((plan.links ?? []).map((l) => [l.id, l]));

  for (const l of plan.links ?? []) {
    const id = l.id ?? '(no id)';
    if (ids.has(id)) problems.push(`duplicate id ${id}`);
    ids.add(id);
    if (!SLUG.test(id)) problems.push(`${id}: id must be a lowercase slug`);
    const utm = utmOf(plan, l);
    for (const [k, v] of Object.entries(utm)) if (v !== undefined && !LOWER.test(v)) problems.push(`${id}: utm_${k} ${v} must be lowercase letters, digits, - or _`);
    if (utm.campaign && utm.campaign !== plan.campaign) problems.push(`${id}: utm_campaign ${utm.campaign} is not ${plan.campaign}`);
    if (locales && !locales.includes(l.locale)) problems.push(`${id}: locale ${l.locale} is not one of ${locales.join(', ')}`);
    // a link that names its ad or post carries its own id as utm_content, so every channel reports the same name
    if (l.ad !== undefined) {
      if (!SLUG.test(l.ad)) problems.push(`${id}: ad ${l.ad} must be a lowercase slug`);
      if ((l.utm || l.utm_content) && utm.content !== id) problems.push(`${id}: utm_content ${utm.content} must equal the link id (the link names an ad)`);
    }
    if (l.wa !== undefined) {
      // a WhatsApp click-to-message link: no page, no UTMs on the URL; the ref in the text is the attribution
      if (l.path !== undefined) problems.push(`${id}: a link has path or wa, never both`);
      if (!plan.whatsapp) problems.push(`${id}: a wa link needs the plan's whatsapp number`);
      if (typeof l.wa?.text !== 'string' || !l.wa.text.trim()) problems.push(`${id}: wa.text must be the prefilled message, in the link's language`);
      else if (PII.test(l.wa.text) || EMAIL.test(l.wa.text) || PHONE.test(l.wa.text)) problems.push(`${id}: wa.text looks like it carries personal data (an email, phone number or ZIP)`);
      if (l.wa?.ref !== undefined && !SLUG.test(l.wa.ref)) problems.push(`${id}: wa.ref ${l.wa.ref} must be a lowercase slug`);
    } else {
      if (typeof l.path !== 'string' || !l.path.startsWith('/')) problems.push(`${id}: path ${l.path} must start with /`);
      if (!l.utm && !l.utm_content) problems.push(`${id}: needs utm_content (Google Ads) or utm { source, medium, content }`);
      if ([l.path, ...Object.values(utm)].some((v) => v && PII.test(v))) problems.push(`${id}: ${l.path} looks like it carries personal data`);
    }
    if (l.expires && (Number.isNaN(Date.parse(l.expires)) || !l.after)) problems.push(`${id}: expires without after, or a bad date`);
    if (l.short !== undefined) {
      if (!SLUG.test(l.short)) problems.push(`${id}: short code ${l.short} must be a lowercase slug`);
      if (codes.has(l.short)) problems.push(`${id}: short code ${l.short} is used twice`);
      codes.add(l.short);
    }
    const slug = slugOf(l);
    if (slug && !pages[slug]) problems.push(`${id}: ${l.path} has no landing spec landing/${slug}.json`);
    const pageLocales = slug && pages[slug]?.root?.props?.locales;
    if (Array.isArray(pageLocales) && l.locale && !pageLocales.includes(l.locale)) problems.push(`${id}: landing/${slug}.json has no ${l.locale} version`);
  }

  const claims = new Map((strategy?.claims ?? []).map((c) => [c.id, c])), today = new Date().toISOString().slice(0, 10);
  let registry;
  for (const [slug, spec] of Object.entries(pages)) {
    const p = spec?.root?.props ?? {}, at = `landing/${slug}.json`, bad = (msg) => problems.push(`${at}: ${msg}`);
    const content = Array.isArray(spec?.content) ? spec.content : [];
    if (!SLUG.test(slug)) bad('the file name must be a lowercase slug');
    if (!p.title) bad('root.props.title is missing');
    if (!Array.isArray(spec?.content) || !h1Of(spec)) bad('needs a Hero block with an h1');
    for (const b of content) if (!allowed.includes(b?.type)) bad(`block ${b?.type} is not one of ${allowed.join(', ')}`);
    if (p.expires && (Number.isNaN(Date.parse(p.expires)) || !p.after)) bad('expires without after, or a bad date');

    // localized props: every text map carries every language the page is in
    const pageLocales = Array.isArray(p.locales) ? p.locales : locales ?? [];
    for (const code of pageLocales) if (locales && !locales.includes(code)) bad(`locale ${code} is not in the link plan's locales`);
    const known = new Set([...pageLocales, ...locales ?? []]);
    const isMap = (v) => v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length > 0
      && Object.entries(v).every(([k, x]) => known.has(k) && (x === null || typeof x === 'string'));
    const walk = (v, where) => {
      if (Array.isArray(v)) return v.forEach((x, i) => walk(x, `${where}[${i}]`));
      if (!v || typeof v !== 'object') return;
      if (isMap(v)) { for (const code of pageLocales) if (!v[code]?.trim()) bad(`${where} has no ${code} text`); return; }
      for (const [k, x] of Object.entries(v)) if (k !== 'translation_reviewed') walk(x, where ? `${where}.${k}` : k);
    };
    walk({ title: p.title, description: p.description }, 'root');
    for (const b of content) walk(b?.props, b?.type);
    if (strict) for (const code of pageLocales.slice(1))
      if (p.translation_reviewed?.[code] !== true) bad(`the ${code} translation is not reviewed (root.props.translation_reviewed.${code})`);

    // a claim the page makes: it exists in the ad strategy; before export it is approved, reviewed and in date
    const claim = (cid, where, type) => {
      const c = claims.get(cid);
      if (!c) return bad(`${where}: claim ${cid} is not in strategy/plan.json`);
      if (type && c.type !== type) bad(`${where}: claim ${cid} is a ${c.type} claim, not a ${type} claim`);
      if (!strict) return;
      if (c.status !== 'approved' || !c.reviewer) bad(`${where}: claim ${cid} is not approved by a named reviewer`);
      if (c.expires && c.expires < today) bad(`${where}: claim ${cid} expired on ${c.expires}`);
    };
    for (const cid of p.claims ?? []) claim(cid, 'root.props.claims');
    for (const b of content) {
      const q = b?.props ?? {};
      if (b?.type === 'Hero' && q.image !== undefined) {
        const [kind, ref] = String(q.image).split(/:(.*)/);
        if (kind === 'brand' && ref) {
          const kit = bf.kitFor(root), row = kit && (registry ??= bf.load(kit)).files.find((r) => r.id === ref);
          if (!row) bad(`Hero.image ${q.image} is not in the org's brand-files.json`);
          else {
            const why = bf.blockers(row, kit);
            if (why.length) bad(`Hero.image ${q.image} is blocked: ${why.join('; ')}`);
            if (row.kind === 'logo' || (row.usage?.never ?? []).includes('landing')) bad(`Hero.image ${q.image} may not be used on a landing page`);
            if (strict && row.status !== 'approved') bad(`Hero.image ${q.image} is not approved (brand-files.mjs approve)`);
          }
        } else if (kind === 'ad' && ref) {
          if (!(strategy?.ads ?? []).some((a) => a.id === ref)) bad(`Hero.image ${q.image} is not an ad declared in strategy/plan.json`);
          else if (strict) {
            const ad = readJson(path.join(root, 'ads', ref, 'ad.json'));
            if (!['approved', 'live'].includes(ad?.status)) bad(`Hero.image ${q.image}: the ad is not approved`);
            if (!adHeroes(root, ref).length) bad(`Hero.image ${q.image}: ads/${ref}/final/ has no landing-hero file`);
          }
        } else bad(`Hero.image must be brand:<id> or ad:<ad-id>, got ${q.image}`);
      }
      if (b?.type === 'CTA') {
        if (!!q.href === !!q.link) bad('CTA needs exactly one of href and link');
        // link: one link id, or one per language, so each language's click is counted as its own
        for (const [code, lid] of q.link && typeof q.link === 'object' ? Object.entries(q.link) : q.link ? [[null, q.link]] : []) {
          const l = links.get(lid);
          if (!l) bad(`CTA.link ${lid} is not a link id in links.json`);
          else if (code && l.locale && l.locale !== code) bad(`CTA.link ${lid} is a ${l.locale} link under ${code}`);
        }
      }
      if (b?.type === 'FAQ' && !(Array.isArray(q.items) && q.items.length)) bad('FAQ needs at least one item');
      if (b?.type === 'ProofStrip') {
        if (!(Array.isArray(q.items) && q.items.length)) bad('ProofStrip needs at least one item');
        for (const [i, item] of (Array.isArray(q.items) ? q.items : []).entries()) if (item?.claim) claim(item.claim, `ProofStrip.items[${i}]`);
      }
      if (b?.type === 'PackageTiers') {
        if (!(Array.isArray(q.tiers) && q.tiers.length)) bad('PackageTiers needs at least one tier');
        else if (q.tiers.some((t) => t?.price)) {
          // a price never stands alone: it needs its disclaimer and a price claim someone checked
          if (!q.disclaimer) bad('PackageTiers shows a price without a disclaimer');
          if (!q.claim) bad('PackageTiers shows a price without a price claim');
        }
        if (q.claim) claim(q.claim, 'PackageTiers', 'price');
      }
    }
  }
  return problems;
}

// GET each distinct page URL (WhatsApp links have none); a /go/ page's first <h1> must read as its spec's h1
// in the link's language
async function live({ plan, pages }) {
  const problems = [], seen = new Set();
  for (const l of plan.links) {
    if (l.wa) continue;
    const url = plan.base + pathOf(plan, l);
    if (seen.has(url)) continue;
    seen.add(url);
    let res;
    try { res = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(20_000) }); }
    catch (e) { problems.push(`${l.id}: ${url} did not answer (${e.message})`); continue; }
    if (res.status !== 200) { problems.push(`${l.id}: ${url} answered HTTP ${res.status}`); continue; }
    const want = loc(h1Of(pages[slugOf(l)]), l.locale);
    if (!want) continue;
    const got = (await res.text()).match(/<h1[^>]*>([\s\S]*?)<\/h1>/i)?.[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
    if (got !== want) problems.push(`${l.id}: page h1 "${got ?? ''}" does not match the spec's "${want}"`);
  }
  return problems;
}

const csv = (v) => /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;

main(async () => {
  const [cmd, ...rest] = process.argv.slice(2);
  const { values: o } = parseArgs({ args: rest, options: { live: { type: 'boolean' }, strict: { type: 'boolean' }, to: { type: 'string' } } });
  const c = load();
  if (cmd === 'check') {
    const problems = [...check(c, o.strict), ...(o.live ? await live(c) : [])];
    print({ ok: !problems.length, links: c.plan.links.length, pages: Object.keys(c.pages).length, problems });
    if (problems.length) process.exitCode = 1;
    return;
  }
  if (cmd !== 'export' || !o.to) throw new Error('usage: links.mjs check [--strict] [--live] | export --to <dir>');
  const problems = check(c, true);
  if (problems.length) throw new Error(`fix these first (links.mjs check --strict):\n${problems.join('\n')}`);
  const { root, plan, pages, dir } = c, out = path.join(path.resolve(o.to), plan.campaign);
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(path.join(out, 'landing'), { recursive: true });
  fs.copyFileSync(path.join(dir, 'links.json'), path.join(out, 'links.json'));
  for (const slug of Object.keys(pages)) fs.copyFileSync(path.join(dir, 'landing', `${slug}.json`), path.join(out, 'landing', `${slug}.json`));
  // each page's hero image travels with it: media/<id>.<ext> for a brand file, media/<ad-id>-<file> for an ad's final
  let media = 0;
  for (const spec of Object.values(pages)) {
    const [kind, ref] = String(heroOf(spec)?.props?.image ?? '').split(/:(.*)/);
    const kit = kind === 'brand' && bf.kitFor(root), row = kit && bf.load(kit).files.find((r) => r.id === ref);
    const files = row ? [[path.join(kit, row.file), ref + path.extname(row.file)]]
      : kind === 'ad' ? adHeroes(root, ref).map((f) => [f, `${ref}-${path.basename(f)}`]) : [];
    for (const [from, name] of files) {
      fs.mkdirSync(path.join(out, 'media'), { recursive: true });
      fs.copyFileSync(from, path.join(out, 'media', name));
      media++;
    }
  }
  const redirects = plan.links.filter((l) => l.short).map((l) => {
    const to = l.wa ? waUrl(plan, l) : pathOf(plan, l);
    return { code: l.short, to: l.wa ? to : `${to}${to.includes('?') ? '&' : '?'}${query(utmOf(plan, l))}`, ...l.expires && { expires: l.expires, after: l.after } };
  });
  fs.writeFileSync(path.join(out, 'redirects.json'), JSON.stringify(redirects, null, 2) + '\n');
  // Google Ads: the Final URL stays clean and the UTMs ride in the Final URL suffix; other links carry theirs.
  // A plan with languages or WhatsApp gains three columns: locale, url_params (Meta's URL parameters field), wa_url.
  const v2 = !!(plan.locales || plan.whatsapp);
  const rows = plan.links.map((l) => [l.id, l.use ?? '', l.wa ? '' : plan.base + pathOf(plan, l),
    l.utm || l.wa ? '' : [plan.suffix, query({ content: l.utm_content })].filter(Boolean).join('&'),
    l.short ? `${plan.base}/r/${l.short}` : '',
    ...v2 ? [l.locale ?? '', l.utm ? query(utmOf(plan, l)) : '', l.wa ? waUrl(plan, l) : ''] : []].map((v) => csv(String(v))).join(','));
  fs.writeFileSync(path.join(dir, 'ads-urls.csv'), [`id,use,final_url,final_url_suffix,short_url${v2 ? ',locale,url_params,wa_url' : ''}`, ...rows].join('\n') + '\n');
  print({ campaign: plan.campaign, to: out, pages: Object.keys(pages).length, redirects: redirects.length, media, csv: path.join(dir, 'ads-urls.csv') });
}, 'campaign links');
