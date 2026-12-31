import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { keysFile } from './_helpers.mjs';

const GATE = path.join(import.meta.dirname, '..', 'scripts', 'oe-spend.mjs');
const ledgerIn = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'oe-spend-')), 'spend.jsonl');
const lines = (ledger) => fs.readFileSync(ledger, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const gate = (ledger, ...args) => new Promise((resolve) => {
  const child = spawn(process.execPath, [GATE, ...args], { env: { ...process.env,
    OE_SPEND_LEDGER: ledger, OE_JOB: 'job-t', OE_RUN: '1', OE_KEYS_FILE: keysFile('') } });
  let stdout = '', stderr = '';
  child.stdout.on('data', (d) => { stdout += d; });
  child.stderr.on('data', (d) => { stderr += d; });
  child.on('close', (code) => resolve({ code, stdout, stderr, json: (() => {
    try { return JSON.parse(stdout); } catch { return null; } })() }));
});

test('40 reservations at once against the $10 cap: exactly 14 of $0.70 fit', async () => {
  const ledger = ledgerIn();
  const runs = await Promise.all(Array.from({ length: 40 }, () => gate(ledger, 'reserve', '0.7', 'openrouter')));
  assert.equal(runs.filter((r) => r.code === 0).length, 14);
  assert.equal(runs.filter((r) => r.code === 4).length, 26);
  assert.equal(lines(ledger).filter((l) => l.kind === 'reserve').length, 14);
  assert.equal((await gate(ledger, 'status')).json.reserved.toFixed(2), '9.80');
});

test('a second settle is refused; an actual over the reservation is recorded and flagged', async () => {
  const ledger = ledgerIn();
  const { json: { id } } = await gate(ledger, 'reserve', '1', 'kling');
  assert.equal((await gate(ledger, 'settle', id, '1.5')).code, 0);
  const again = await gate(ledger, 'settle', id, '1');
  assert.equal(again.code, 1);
  assert.match(again.stderr, /already settled/);
  const actual = lines(ledger).find((l) => l.kind === 'actual');
  assert.deepEqual([actual.usd, actual.over], [1.5, 0.5]);
  assert.equal((await gate(ledger, 'status')).json.spent, 1.5);
});

test('a lock left by a crashed holder is broken once stale; reserve still gets through', async () => {
  const ledger = ledgerIn();
  fs.writeFileSync(ledger + '.lock', 'someone-else');
  const t0 = Date.now();
  const r = await gate(ledger, 'reserve', '1', 'openrouter');
  assert.equal(r.code, 0, r.stderr);
  assert.ok(Date.now() - t0 >= 1500, 'waited for the lock to go stale');
  assert.ok(!fs.existsSync(ledger + '.lock'));
});

test('an unreadable ledger refuses (exit 4, a refused line); a torn last line is skipped', async () => {
  const ledger = ledgerIn();
  fs.writeFileSync(ledger, '{"kind":"actual","usd":1}\n{"kind":"act');
  assert.equal((await gate(ledger, 'status')).json.spent, 1);
  fs.writeFileSync(ledger, 'garbage\n{"kind":"actual","usd":1}\n');
  const r = await gate(ledger, 'reserve', '1', 'openrouter');
  assert.equal(r.code, 4, r.stderr);
  const last = JSON.parse(fs.readFileSync(ledger, 'utf8').trim().split('\n').at(-1));
  assert.deepEqual([last.kind, last.usd, last.job], ['refused', 1, 'job-t']);
});

test('a torn last line is cut off before the next append, so the ledger stays readable', async () => {
  const ledger = ledgerIn();
  fs.writeFileSync(ledger, '{"kind":"actual","usd":1}\n{"kind":"act');
  assert.equal((await gate(ledger, 'reserve', '1', 'openrouter')).code, 0);
  assert.equal((await gate(ledger, 'reserve', '1', 'openrouter')).code, 0);
  const s = (await gate(ledger, 'status')).json;
  assert.deepEqual([s.spent, s.reserved], [1, 2]);
});

test('the engine passes the key values reserve scrubs from provider and note (its own keys.env)', async () => {
  const { reserve } = await import('../lib/common.mjs');
  const ledger = ledgerIn(), KEY = 'engine-keys-env-0123456789';
  reserve({ ledger, usd: 1, provider: `runpod ${KEY}`, note: KEY, secrets: [KEY] });
  assert.deepEqual([lines(ledger)[0].provider, lines(ledger)[0].note], ['runpod [redacted]', '[redacted]']);
});

test('a cap file that is not a cap refuses every reservation; no cap file means $10', async () => {
  for (const bad of ['{"cap":"none"}', '{"cap":0', '{"cap":-1}', '{"cap":null}', '{}', 'null', '']) {
    const ledger = ledgerIn();
    fs.writeFileSync(path.join(path.dirname(ledger), 'spend.json'), bad);
    const r = await gate(ledger, 'reserve', '0.01', 'kling');
    assert.equal(r.code, 4, `${bad || '(empty)'} let a reservation through`);
    assert.match(r.stderr, /spend\.json must be/);
    assert.equal(lines(ledger).some((l) => l.kind === 'reserve'), false);
  }
  const ledger = ledgerIn();
  assert.equal((await gate(ledger, 'reserve', '10', 'kling')).code, 0);
  assert.equal((await gate(ledger, 'reserve', '0.01', 'kling')).code, 4);
});
