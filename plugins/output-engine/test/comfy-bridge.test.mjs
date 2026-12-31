import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { project, keysFile, ledgerIn, pendingIn, run, until } from './_helpers.mjs';
import { COMFY_KEY, PNG, fakeComfy } from '../../../test/fake-comfy.js';

const SCRIPT = 'comfy-bridge/scripts/comfy.mjs';
const SHIPPED = path.join(import.meta.dirname, '..', 'comfy', 'workflows');
const FIXTURES = path.join(import.meta.dirname, '..', '..', '..', 'test', 'fixtures', 'comfy');

// a project folder with a reference image; env points the script at the fake and the fixtures
const setup = (url, { cap } = {}) => {
  const dir = project();
  fs.mkdirSync(path.join(dir, 'refs'));
  fs.writeFileSync(path.join(dir, 'refs', 'pack.png'), 'pack bytes');
  if (cap !== undefined) fs.writeFileSync(path.join(dir, 'spend.json'), JSON.stringify({ cap }));
  const env = { OE_COMFY_URL: url, OE_COMFY_WORKFLOWS: FIXTURES, OE_KEYS_FILE: keysFile(`COMFY_CLOUD_API_KEY=${COMFY_KEY}\n`) };
  return { dir, env };
};

test('workflows lists each slug with its inputs and whether it calls a Partner Node', async () => {
  const r = await run(SCRIPT, ['workflows'], { cwd: project(), env: { OE_COMFY_WORKFLOWS: FIXTURES } });
  assert.equal(r.code, 0, r.stderr);
  const tiny = r.json.find((w) => w.slug === 'tiny');
  assert.deepEqual(tiny, { slug: 'tiny', inputs: ['prompt', 'seed', 'width', 'height', 'image'], partner: false, min_usd: 0.25, notes: null });
  assert.equal(r.json.find((w) => w.slug === 'partner').partner, true);
});

test('run sends the workflow to Comfy Cloud through the spend gate and files the output with a sidecar', async (t) => {
  const comfy = await fakeComfy(t);
  const { dir, env } = setup(comfy.url);
  const r = await run(SCRIPT, ['run', 'tiny', '--inputs', JSON.stringify({ prompt: 'a cereal box', seed: 7 }),
    '--images', JSON.stringify({ image: 'refs/pack.png' }), '--estimate', '0.4', '--slug', 'box',
    '--record', 'records/11-generative.v1.md'], { cwd: dir, env });
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.json.cost, 0.00252);
  assert.equal(r.json.files.length, 1);
  const [file] = r.json.files;
  assert.match(file, /^generated[\\/]comfy[\\/]\d{8}-\d{6}-box\.png$/);
  assert.deepEqual(fs.readFileSync(path.join(dir, file)), PNG);
  const side = JSON.parse(fs.readFileSync(path.join(dir, file + '.json'), 'utf8'));
  assert.equal(side.tool, 'comfy-cloud');
  assert.equal(side.model, 'tiny');
  assert.equal(side.prompt, 'a cereal box');
  assert.equal(side.engine_record, 'records/11-generative.v1.md');
  // outside an engine job the project's own ledger is the gate: reserved, then settled at the actual
  const ledger = fs.readFileSync(path.join(dir, 'spend.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(ledger.map((e) => e.kind), ['reserve', 'actual', 'release']);
  assert.equal(ledger[1].usd, 0.00252);
  assert.ok(!fs.readFileSync(path.join(dir, 'spend.jsonl'), 'utf8').includes(COMFY_KEY));
});

test('run is refused when the estimate does not fit the cap, before anything is sent', async (t) => {
  const comfy = await fakeComfy(t);
  const { dir, env } = setup(comfy.url, { cap: 0.1 });
  const r = await run(SCRIPT, ['run', 'tiny', '--inputs', '{"prompt":"x"}', '--estimate', '0.4'], { cwd: dir, env });
  assert.equal(r.code, 4);
  assert.match(r.stderr, /does not fit/);
  assert.equal(comfy.calls.length, 0);
});

test('every shipped workflow has a price above $0', async () => {
  const r = await run(SCRIPT, ['workflows'], { cwd: project() });
  assert.equal(r.code, 0, r.stderr);
  assert.ok(r.json.length >= 14);
  for (const w of r.json) assert.ok(w.min_usd > 0, w.slug);
});

// OE-R01: the audit's run, --estimate 0 at a $0 cap
test('--estimate 0 on a paid workflow is refused at a $0 cap with nothing sent, and booked at the price otherwise', async (t) => {
  const comfy = await fakeComfy(t);
  for (const [slug, inputs, usd] of [['still-nano-banana-pro', {}, 0.16], ['character-sheet-nbp', {}, 0.48],
    ['i2v-kling', { duration: 10, resolution: '1080p' }, 1.12], ['i2v-kling', { resolution: '4k' }, 2.1]]) {
    const { dir, env } = setup(comfy.url, { cap: 0 });
    const r = await run(SCRIPT, ['run', slug, '--inputs', JSON.stringify(inputs), '--estimate', '0'],
      { cwd: dir, env: { ...env, OE_COMFY_WORKFLOWS: SHIPPED } });
    assert.equal(r.code, 4, r.stderr);
    assert.deepEqual(ledgerIn(dir), [['refused', usd]]);
  }
  assert.equal(comfy.calls.length, 0);
  const { dir, env } = setup(comfy.url);
  const r = await run(SCRIPT, ['run', 'still-nano-banana-pro', '--estimate', '0'], { cwd: dir, env: { ...env, OE_COMFY_WORKFLOWS: SHIPPED } });
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(ledgerIn(dir), [['reserve', 0.16], ['actual', 0.16], ['release', 0.16]]);
});

const PARTNER_RUN = ['run', 'partner', '--inputs', '{"prompt":"icons"}', '--estimate', '0.3', '--slug', 'icons'];
const submits = (comfy) => comfy.calls.filter((c) => c.method === 'POST' && c.path === '/api/v2/jobs').length;

test('a run whose polls never get through is booked, named and collected by resume without paying again', async (t) => {
  const comfy = await fakeComfy(t);
  const { dir, env } = setup(comfy.url);
  comfy.drop = Infinity;
  let r = await run(SCRIPT, PARTNER_RUN, { cwd: dir, env });
  assert.equal(r.code, 1);
  assert.match(r.stderr, /j-1.*collect it with comfy\.mjs resume j-1, don't run it again/);
  assert.deepEqual(ledgerIn(dir, 'actual'), [['actual', 0.3]]);
  comfy.drop = 0;
  assert.deepEqual((await run(SCRIPT, ['resume'], { cwd: dir, env })).json.map((j) => j.id), ['j-1']);
  assert.ok(!fs.readFileSync(path.join(dir, 'generated', 'pending', 'j-1.json'), 'utf8').includes(COMFY_KEY));
  r = await run(SCRIPT, ['resume', 'j-1', '--slug', 'icons'], { cwd: dir, env });
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual([r.json.cost, r.json.booked], [0, 0.3]);
  assert.deepEqual(fs.readFileSync(path.join(dir, r.json.files[0])), PNG);
  const side = JSON.parse(fs.readFileSync(path.join(dir, r.json.files[0] + '.json'), 'utf8'));
  assert.deepEqual([side.model, side.prompt, side.cost_if_known, side.source_ids], ['partner', 'icons', 0.3, { comfy_job: 'j-1' }]);
  assert.equal(submits(comfy), 1);
  assert.deepEqual(ledgerIn(dir, 'actual'), [['actual', 0.3]]);
  assert.deepEqual(pendingIn(dir), []);
});

test('a killed run is collected by resume, from inside another ledger too, and its own reservation is settled', async (t) => {
  const comfy = await fakeComfy(t, { finish: 'running' });
  const { dir, env } = setup(comfy.url), kill = new AbortController();
  const going = run(SCRIPT, PARTNER_RUN, { cwd: dir, env, signal: kill.signal });
  await until(() => pendingIn(dir).includes('j-1.json'));
  kill.abort();
  await going;
  assert.deepEqual(ledgerIn(dir), [['reserve', 0.3]]);
  comfy.finish = 'succeeded';
  const other = path.join(project(), 'spend.jsonl');
  const r = await run(SCRIPT, ['resume', 'j-1'], { cwd: dir, env: { ...env, OE_SPEND_LEDGER: other } });
  assert.equal(r.code, 0, r.stderr);
  assert.equal(submits(comfy), 1);
  assert.deepEqual(ledgerIn(dir), [['reserve', 0.3], ['actual', 0.3], ['release', 0.3]]);
  assert.equal(fs.existsSync(other), false);
});
