import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { project, keysFile, run, SKILLS } from './_helpers.mjs';

const SCRIPT = 'marketing-research/scripts/rem.mjs';
const { runDirName, childEnv, pick, COMMIT } = await import(pathToFileURL(path.join(SKILLS, SCRIPT)).href);
const KEY = 'sc-live-SECRET-0123456789';
const KEYS = keysFile(`SCRAPECREATORS_API_KEY=${KEY}\n`);

// A fake REM install: dist/cli.js echoes its args and env into the bundle; dist/index.js validates.
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'oe-rem-'));
const DIST = path.join(HOME, COMMIT.slice(0, 12), 'dist');
fs.mkdirSync(DIST, { recursive: true });
fs.writeFileSync(path.join(DIST, 'cli.js'), `
const a = process.argv.slice(2);
if (a[0] === 'doctor') { console.log('doctor ok'); process.exit(0); }
if (a[0] === 'fail.example') { console.error('boom: site down'); process.exit(1); }
process.stdout.write(JSON.stringify({
  brand: 'Acme', target: { domain: 'www.acme.com' }, generatedAt: '2026-12-01T10:00:00Z',
  harness: { version: '3', sha: 'abc' }, scorecard: [{ channel: 'seo', strength: 2 }],
  evidence: [{ id: 'E1', source: 'website', kind: 'observation', title: 'Homepage', data: {} },
             { id: 'E2', source: 'meta_ads', kind: 'observation', title: 'Ad', data: {} }],
  unknowns: [{ channel: 'paid_tiktok', reason: 'no library' }], content: [{ platform: 'meta_ads' }],
  credits: { scrapecreators: 12 }, identity: { founders: [{ name: 'Ann', confidence: 'high' }] },
  args: a, sc: process.env.SCRAPECREATORS_API_KEY || null, anthropic: process.env.ANTHROPIC_API_KEY || null,
}));
`);
fs.writeFileSync(path.join(DIST, 'index.js'), `
export function validateReport(md, b) { return { ok: md.includes('[E1]'), score: 1, checks: [{ name: 'n', ok: true, detail: String(b.evidence.length) }] }; }
`);
const ENV = { OE_REM_HOME: HOME, OE_KEYS_FILE: KEYS, ANTHROPIC_API_KEY: 'fk-ant-should-not-pass-1234' };

test('runDirName strips www and slugs the domain; childEnv drops LLM keys', () => {
  assert.equal(runDirName({ target: { domain: 'www.Acme.com' }, generatedAt: '2026-12-01T10:00:00Z' }), 'acme-com-2026-12-01');
  assert.equal(runDirName({ brand: 'Example App', target: {}, generatedAt: '2026-12-01T10:00:00Z' }), 'example-app-2026-12-01');
  const env = childEnv({ SCRAPECREATORS_API_KEY: 'k' }, { ANTHROPIC_API_KEY: 'a', OPENAI_API_KEY: 'o', PATH: 'p' });
  assert.deepEqual(env, { PATH: 'p', SCRAPECREATORS_API_KEY: 'k' });
});

test('pick returns asked ids and names missing ones, or a whole source', () => {
  const b = { evidence: [{ id: 'E1', source: 'website' }, { id: 'E2', source: 'meta_ads' }], content: [{ platform: 'meta_ads' }] };
  assert.deepEqual(pick(b, { ids: 'e2, E9' }), { evidence: [{ id: 'E2', source: 'meta_ads' }], missing: ['E9'] });
  assert.equal(pick(b, { source: 'meta_ads' }).content.length, 1);
  assert.throws(() => pick(b, {}), /--ids/);
});

test('run needs engine.json', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oe-noeng-'));
  const r = await run(SCRIPT, ['run', '--url', 'acme.com'], { cwd: dir, env: ENV });
  assert.equal(r.code, 1);
  assert.match(r.stderr, /no engine.json/);
});

test('run writes research/<domain>-<date>/evidence.json, passes the key, never an LLM key', async () => {
  const dir = project();
  const r = await run(SCRIPT, ['run', '--url', 'acme.com', '--only', 'paid,social', '--handle', 'tiktok=acme', '--max-credits', '30'], { cwd: dir, env: ENV });
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.json.run, 'research/acme-com-2026-12-01');
  assert.equal(r.json.scrapecreators_key, true);
  assert.equal(r.json.credits_used, 12);
  assert.deepEqual(r.json.evidence.map((e) => e.id), ['E1', 'E2']);
  assert.ok(!r.stdout.includes(KEY), 'key printed');
  const b = JSON.parse(fs.readFileSync(path.join(dir, 'research/acme-com-2026-12-01/evidence.json'), 'utf8'));
  assert.equal(b.sc, KEY);
  assert.equal(b.anthropic, null);
  assert.deepEqual(b.args, ['acme.com', '--json', '--no-ai', '--quiet', '--max-credits', '30', '--only', 'paid,social', '--handle', 'tiktok=acme']);
});

test('run rejects unknown areas and malformed handles, and reports REM failures', async () => {
  const dir = project();
  let r = await run(SCRIPT, ['run', '--url', 'acme.com', '--only', 'ads'], { cwd: dir, env: ENV });
  assert.equal(r.code, 1);
  assert.match(r.stderr, /unknown area\(s\): ads/);
  r = await run(SCRIPT, ['run', '--url', 'acme.com', '--handle', 'tiktok'], { cwd: dir, env: ENV });
  assert.match(r.stderr, /platform=name/);
  r = await run(SCRIPT, ['run', '--url', 'fail.example'], { cwd: dir, env: ENV });
  assert.equal(r.code, 1);
  assert.match(r.stderr, /REM failed: boom: site down/);
});

test('validate checks teardown.md with REM validator; show reads the run', async () => {
  const dir = project();
  await run(SCRIPT, ['run', '--url', 'acme.com'], { cwd: dir, env: ENV });
  const runDir = 'research/acme-com-2026-12-01';
  let r = await run(SCRIPT, ['validate', '--run', runDir], { cwd: dir, env: ENV });
  assert.equal(r.code, 1);
  assert.match(r.stderr, /no report at/);
  fs.writeFileSync(path.join(dir, runDir, 'teardown.md'), '# How Acme gets customers\n- x [E1]\n');
  r = await run(SCRIPT, ['validate', '--run', runDir], { cwd: dir, env: ENV });
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.json.ok, true);
  assert.equal(r.json.checks[0].detail, '2');
  r = await run(SCRIPT, ['show', '--run', runDir, '--ids', 'E2'], { cwd: dir, env: ENV });
  assert.equal(r.json.evidence[0].source, 'meta_ads');
  r = await run(SCRIPT, ['digest', '--run', runDir], { cwd: dir, env: ENV });
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.stdout.trim().split('\n').length, 1, 'digest prints one compact line');
  assert.deepEqual(r.json.evidence.map((e) => e.id), ['E1', 'E2']);
  assert.ok(!r.stdout.includes(KEY), 'key printed');
});

test('setup is a no-op when installed; commands before setup say so', async () => {
  let r = await run(SCRIPT, ['setup'], { env: ENV });
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.json.already, true);
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'oe-rem-empty-'));
  r = await run(SCRIPT, ['run', '--url', 'acme.com'], { cwd: project(), env: { ...ENV, OE_REM_HOME: empty } });
  assert.match(r.stderr, /REM is not installed; run: rem.mjs setup/);
  r = await run(SCRIPT, ['where'], { env: { ...ENV, OE_REM_HOME: empty } });
  assert.equal(r.json.installed, false);
});
