// One compact read of a research run for the model that writes the teardown: the scorecard, every
// evidence item with its data trimmed, the unknowns, and only the harness files this run needs.
// It replaces opening evidence.json, show per source, and reading every playbook.
import fs from 'node:fs';
import path from 'node:path';

// Which REM playbook covers which scorecard channel.
export const PLAYBOOKS = {
  paid_meta: 'paid-meta', paid_tiktok: 'paid-meta', paid_google: 'paid-search', paid_linkedin: 'paid-b2b',
  paid_apple: 'apps', app_store: 'apps', organic_tiktok: 'organic-short-form',
  organic_instagram: 'organic-short-form', organic_youtube: 'organic-short-form', organic_x: 'founder-led',
  organic_linkedin: 'paid-b2b', founder_led: 'founder-led', seo: 'seo-geo', geo: 'seo-geo',
  community: 'community-launches', launches: 'community-launches', reddit_marketing: 'reddit',
};
const CORE = ['system.md', 'guardrails.md', 'report-template.md', 'lessons.md'];
// Media links are long and tell the writer nothing. (A count under such a key, as in a formats tally, stays.)
const DROP = /^(thumb|image|video|logo|logos|imageUrl|video_hd_url|video_sd_url|page_profile_picture_url)$/i;

// Strings to `chars`, arrays to `items` entries (the rest counted), empty values and media dropped.
export function trim(v, { chars = 240, items = 5, depth = 5 } = {}) {
  if (typeof v === 'string') return v.length > chars ? `${v.slice(0, chars)}…` : v;
  if (v === null || v === undefined || typeof v !== 'object') return v;
  if (depth <= 0) return Array.isArray(v) ? `[${v.length} items]` : '{…}';
  const next = { chars, items, depth: depth - 1 };
  if (Array.isArray(v)) {
    const out = v.slice(0, items).map((x) => trim(x, next));
    if (v.length > items) out.push(`…${v.length - items} more`);
    return out;
  }
  const out = {};
  for (const [k, x] of Object.entries(v)) {
    if ((DROP.test(k) && typeof x !== 'number') || x === null || x === undefined || x === '' || (Array.isArray(x) && !x.length)) continue;
    out[k] = trim(x, next);
  }
  return out;
}

// The playbooks worth reading: one per channel the scorecard found something on, plus the funnel.
export function playbooksFor(scorecard = []) {
  const live = scorecard.filter((s) => s.strength > 0 || ['active', 'likely', 'dormant'].includes(s.status));
  return [...new Set([...live.map((s) => PLAYBOOKS[s.channel]).filter(Boolean), 'funnel-monetization'])].sort();
}

export function digest(bundle, { harnessDir = null, withHarness = false, chars, items } = {}) {
  const card = bundle.scorecard ?? [];
  const books = playbooksFor(card);
  const files = [...CORE, ...books.map((b) => `playbooks/${b}.md`)];
  const out = {
    brand: bundle.brand,
    domain: bundle.target?.domain ?? null,
    generatedAt: bundle.generatedAt,
    // channel | status | strength | signal | evidence ids
    scorecard: card.filter((s) => s.status !== 'unknown')
      .map((s) => `${s.channel} | ${s.status} | ${s.strength} | ${s.signal} | ${(s.evidence ?? []).join(',')}`),
    not_checked: card.filter((s) => s.status === 'unknown').map((s) => s.channel),
    evidence: (bundle.evidence ?? []).map((e) => ({
      id: e.id, source: e.source, title: e.title, ...(e.url && { url: e.url }), data: trim(e.data, { chars, items }),
    })),
    unknowns: (bundle.unknowns ?? []).map((u) => ({ channel: u.channel, reason: trim(u.reason, { chars: 160 }), ...(u.manualCheck && { check: u.manualCheck }) })),
    founders: (bundle.identity?.founders ?? []).map((f) => ({ name: f.name, role: f.role ?? null, confidence: f.confidence ?? null })),
    content_items: (bundle.content ?? []).length,
    harness_files: files,
  };
  if (withHarness) {
    if (!harnessDir || !fs.existsSync(harnessDir)) throw new Error('REM is not installed; run: rem.mjs setup');
    out.harness = Object.fromEntries(files.filter((f) => fs.existsSync(path.join(harnessDir, f)))
      .map((f) => [f, fs.readFileSync(path.join(harnessDir, f), 'utf8').trim()]));
  }
  return out;
}
