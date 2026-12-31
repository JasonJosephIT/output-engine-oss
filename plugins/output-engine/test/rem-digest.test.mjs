import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { SKILLS } from './_helpers.mjs';

const { trim, playbooksFor, digest } = await import(pathToFileURL(path.join(SKILLS, 'marketing-research/scripts/digest.mjs')).href);

const BUNDLE = {
  brand: 'Acme', target: { domain: 'acme.com' }, generatedAt: '2026-12-01T10:00:00Z',
  scorecard: [
    { channel: 'paid_meta', status: 'active', strength: 3, signal: '40 active now', evidence: ['E2'] },
    { channel: 'seo', status: 'none', strength: 0, signal: 'thin', evidence: ['E1'] },
    { channel: 'paid_google', status: 'unknown', strength: 0, signal: 'not checked', evidence: [] },
  ],
  evidence: [
    { id: 'E1', source: 'seo', kind: 'observation', title: 'Sitemap', data: { urls: 3 } },
    { id: 'E2', source: 'meta_ads', kind: 'observation', title: 'Meta ads', url: 'https://x.test/lib',
      data: { activeNow: 40, longestRunning: Array.from({ length: 9 }, (_, i) => ({ body: 'b'.repeat(500), thumb: 'https://cdn.test/a.jpg', n: i })), empty: [], none: null } },
  ],
  unknowns: [{ channel: 'paid_google', reason: 'no key', manualCheck: 'https://g.test' }],
  identity: { founders: [{ name: 'Ann', confidence: 'high' }] },
  content: [{}, {}],
};

test('trim clips strings and arrays, drops media links and empty values', () => {
  const t = trim(BUNDLE.evidence[1].data, { chars: 20, items: 2 });
  assert.equal(t.activeNow, 40);
  assert.equal(t.longestRunning.length, 3);
  assert.equal(t.longestRunning[2], '…7 more');
  assert.equal(t.longestRunning[0].body, `${'b'.repeat(20)}…`);
  assert.ok(!('thumb' in t.longestRunning[0]) && !('empty' in t) && !('none' in t));
  assert.deepEqual(trim({ formats: { video: 40, image: 2 }, video: 'https://cdn.test/v.mp4' }), { formats: { video: 40, image: 2 } });
});

test('playbooksFor names only channels with a signal, plus the funnel', () => {
  assert.deepEqual(playbooksFor(BUNDLE.scorecard), ['funnel-monetization', 'paid-meta']);
});

test('digest keeps every evidence id, splits known from unchecked channels, and is far smaller', () => {
  const d = digest(BUNDLE);
  assert.deepEqual(d.evidence.map((e) => e.id), ['E1', 'E2']);
  assert.deepEqual(d.scorecard, ['paid_meta | active | 3 | 40 active now | E2', 'seo | none | 0 | thin | E1']);
  assert.deepEqual(d.not_checked, ['paid_google']);
  assert.deepEqual(d.unknowns, [{ channel: 'paid_google', reason: 'no key', check: 'https://g.test' }]);
  assert.equal(d.content_items, 2);
  assert.ok(d.harness_files.includes('playbooks/paid-meta.md') && d.harness_files.includes('guardrails.md'));
  assert.ok(JSON.stringify(d).length < JSON.stringify(BUNDLE).length / 2);
});

test('digest with the harness inlines only the files this run needs', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oe-harness-'));
  fs.mkdirSync(path.join(dir, 'playbooks'));
  for (const f of ['system.md', 'guardrails.md', 'report-template.md', 'lessons.md', 'playbooks/paid-meta.md', 'playbooks/reddit.md', 'playbooks/funnel-monetization.md']) {
    fs.writeFileSync(path.join(dir, f), `# ${f}\n`);
  }
  const d = digest(BUNDLE, { harnessDir: dir, withHarness: true });
  assert.equal(d.harness['playbooks/paid-meta.md'], '# playbooks/paid-meta.md');
  assert.ok(!('playbooks/reddit.md' in d.harness));
  assert.throws(() => digest(BUNDLE, { harnessDir: path.join(dir, 'nope'), withHarness: true }), /not installed/);
});
