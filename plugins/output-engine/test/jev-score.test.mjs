import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { serve, deadUrl, project, keysFile, run } from './_helpers.mjs';

const SCRIPT = 'idea-stress-test/scripts/jev-score.mjs';
const KEY = 'ts-live-SECRET-0123456789';
const KEYS = keysFile(`OPENROUTER_API_KEY=or-other-secret-999\nexport TYPESAFE_API_KEY="${KEY}"\n`);
const IDS = ['clarity', 'audience', 'distinctiveness', 'credibility', 'shareability', 'brand_safety', 'feasibility'];

function conceptDir() {
  const root = project();
  fs.writeFileSync(path.join(root, 'brief.md'), '---\ntitle: Bike launch\n---\nBudget: 20k.');
  const dir = path.join(root, 'stress-tests', '2026-09-25-bike');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'concept.v2.md'), '# Concept\nThe single claim: fastest commute.');
  return { root, dir };
}

const answer = (score) => ({ type: 'score', score, confidence: 0.8, legend: {}, probabilities: { 0: 0, 1: 0, 2: 0.2, 3: 0.8, 4: 0 } });

test('scores a concept in one request and writes scores.vN.json', async () => {
  const s = await serve(() => ({
    model: 'jev-1.13.0',
    answers: {
      ...Object.fromEntries(IDS.map((id) => [id, answer(3.2)])),
      audience: answer(1.6),
      unsupported_claim: { type: 'noul', noul: 0.2 },
    },
    usage: { input_tokens: 900, output_tokens: 40 },
  }));
  const { root, dir } = conceptDir();
  const r = await run(SCRIPT, [path.join(dir, 'concept.v2.md')], { cwd: root, env: { OE_KEYS_FILE: KEYS, OE_TYPESAFE_URL: `${s.url}/v1/systemone` } });
  await s.close();
  assert.equal(r.code, 0, r.stderr);

  assert.equal(s.calls.length, 1);
  const req = s.calls[0];
  assert.equal(req.url, '/v1/systemone');
  assert.equal(req.headers.authorization, `Bearer ${KEY}`);
  assert.equal(req.json.model, 'jev-latest');
  assert.equal(req.json.state.concept, '# Concept\nThe single claim: fastest commute.');
  assert.match(req.json.state.brief, /Budget: 20k/);
  for (const id of IDS) {
    assert.equal(req.json.questions[id].type, 'score');
    assert.equal(req.json.questions[id].criteria.length, 5);
  }
  assert.equal(req.json.questions.unsupported_claim.type, 'noul');

  const file = path.join(dir, 'scores.v2.json');
  assert.equal(fs.realpathSync(r.json.file), fs.realpathSync(file));
  const doc = JSON.parse(fs.readFileSync(file));
  assert.equal(doc.tool, 'typesafe-jev');
  assert.equal(doc.model, 'jev-1.13.0');
  assert.equal(doc.scores.audience.normalized, 0.4);
  assert.equal(doc.scores.clarity.normalized, 0.8);
  assert.equal(doc.weakest[0], 'audience');
  assert.equal(doc.pass, false);
  assert.deepEqual(doc.unsupported_claim, { noul: 0.2, flagged: false });
  assert.equal(r.json.pass, false);
  assert.match(r.json.table, /\| Audience specificity \| 1\.60\/4 \| 0\.40 \| 0\.80 \| no \|/);
  assert.ok(!r.stdout.includes(KEY));
});

test('a key echoed in an error is redacted', async () => {
  const s = await serve(({ headers }, res) => {
    res.writeHead(401, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ detail: `invalid key: ${headers.authorization}; other: or-other-secret-999` }));
  });
  const { root, dir } = conceptDir();
  const r = await run(SCRIPT, [path.join(dir, 'concept.v2.md')], { cwd: root, env: { OE_KEYS_FILE: KEYS, OE_TYPESAFE_URL: s.url } });
  await s.close();
  assert.equal(r.code, 1);
  assert.equal(r.stderr.trim().split('\n').length, 1);
  assert.match(r.stderr, /TypeSafe .*HTTP 401/);
  assert.match(r.stderr, /\[REDACTED\]/);
  assert.ok(!r.stderr.includes(KEY));
  assert.ok(!r.stderr.includes('or-other-secret-999'));
  assert.equal(fs.existsSync(path.join(dir, 'scores.v2.json')), false);
});

test('a key straddling the 300-char error cut is not printed in part', async () => {
  // The key starts 10 characters before the cut: truncating before redacting would print "ts-live-SE".
  const s = await serve(({ headers }, res) => {
    res.writeHead(401, { 'content-type': 'application/json' });
    res.end(`{"detail":"${'x'.repeat(290 - 11 - 7)}${headers.authorization}"}`);
  });
  const { root, dir } = conceptDir();
  const r = await run(SCRIPT, [path.join(dir, 'concept.v2.md')], { cwd: root, env: { OE_KEYS_FILE: KEYS, OE_TYPESAFE_URL: s.url } });
  await s.close();
  assert.equal(r.code, 1);
  assert.match(r.stderr, /HTTP 401/);
  assert.ok(!r.stderr.includes('ts-live-'), r.stderr);
});

test('missing key fails before any request; unreachable exits 2', async () => {
  const { root, dir } = conceptDir();
  const noKey = await run(SCRIPT, [path.join(dir, 'concept.v2.md')], { cwd: root, env: { OE_TYPESAFE_URL: await deadUrl() } });
  assert.equal(noKey.code, 1);
  assert.match(noKey.stderr, /TYPESAFE_API_KEY is not set/);

  const down = await run(SCRIPT, [path.join(dir, 'concept.v2.md')], { cwd: root, env: { OE_KEYS_FILE: KEYS, OE_TYPESAFE_URL: await deadUrl() } });
  assert.equal(down.code, 2);
  assert.match(down.stderr, /^TypeSafe is not reachable/);
  assert.ok(!down.stderr.includes(KEY));
});
