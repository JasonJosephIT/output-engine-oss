// The logged-in `higgsfield` CLI (subscription credits), shared by higgsfield-bridge and quick-generate.
import { execFile, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Unreachable, dropPending, pollEvery, savePending, settleIfOpen, sleep } from './common.mjs';

export const BIN = process.env.HIGGSFIELD_BIN || 'higgsfield';
// USD per credit: engine.json higgsfield_usd_per_credit, default 0.095 = Starter $19 / 200 credits
export const usdPerCredit = (cfg = {}) => cfg.higgsfield_usd_per_credit ?? 0.095;

// the CLI's JSON; its own "Error: ..." line on failure. Not logged in is exit 2 (unreachable).
// A .mjs/.js bin (a test shim) runs under this Node: Windows has no shebangs.
export const hf = (args) => {
  const js = /\.(mjs|js)$/i.test(BIN);
  const r = spawnSync(js ? process.execPath : BIN, [...js ? [BIN] : [], '--json', ...args], { encoding: 'utf8', maxBuffer: 1 << 26 });
  if (r.error?.code === 'ENOENT') throw new Unreachable(`${BIN} (not installed)`);
  const err = (r.stderr || r.stdout).trim().split('\n').find((l) => l.startsWith('Error:')) ?? r.stderr.trim();
  if (r.status !== 0) {
    if (/log ?in|unauthori[sz]ed|not authenticated/i.test(err)) throw new Unreachable(`${BIN} (not logged in)`);
    throw new Error(`higgsfield: ${err.replace(/^Error:\s*/, '')}`);
  }
  return JSON.parse(r.stdout);
};

const RUNNING = /^(queued|pending|created|submitted|waiting|in_?progress|processing|running|started)$/i;
const SKEW_MS = 10 * 60_000; // this clock against Higgsfield's

const listJobs = () => [hf(['generate', 'list', '--size', '50'])].flat();

// The job a create made, found in the account's list by its prompt: { job }, { job: null } when the create made none,
// or { unsure: true } when the list can't say (it can't be read, or holds a new job with another prompt). `known`: the
// ids listed before the create. A job whose time can't be read counts as new: better booked than missed.
function findJob({ prompt, since, known }) {
  let list;
  try { list = listJobs(); } catch { return { unsure: true }; }
  const fresh = list.filter((j) => !known.includes(j.id) && !(Date.parse(j.created_at) < since - SKEW_MS))
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  const job = fresh.find((j) => String(j.params?.prompt ?? '').trim() === prompt.trim());
  return job ? { job } : fresh.length ? { unsure: true } : { job: null };
}

// Polls a job until it ends or `until`; a poll that fails is tried again until then. Null when time ran out.
async function waitFor(id, until) {
  for (;;) {
    try {
      const job = [hf(['generate', 'get', id])].flat()[0];
      if (job?.status && !RUNNING.test(job.status)) return job;
    } catch (e) { if (/not found/i.test(e.message)) throw Object.assign(e, { over: true }); }
    if (Date.now() > until) return null;
    await sleep(pollEvery(10_000));
  }
}

const unfinished = (record) => Object.assign(new Error(`higgsfield job ${record.job ?? '(id unknown)'} has not finished. $${record.usd} is booked for it: `
  + `collect it later with ${record.resume} resume ${record.id}, don't run it again`), { cost: record.usd });

// One paid generation, submitted and waited for in one CLI call. `record` ({ id: the reservation, prompt, usd, resume:
// the script that collects it, … }) stays in <dir>/pending/ until keepJob or a certain end drops it. When the CLI fails
// (a timeout, a dropped connection), the account's job list says what became of the job. Returns the ended job; an
// error's `cost` is what to book: 0 only when nothing was bought.
export async function createJob(params, record, dir, { minutes, interval }) {
  let known = [];
  try { known = listJobs().map((j) => j.id).filter(Boolean); } catch {} // free; without it the time and the prompt still tell
  const since = Date.now(), until = since + minutes * 60_000;
  record = savePending(dir, { ...record, since, known });
  try { return [hf(['generate', 'create', ...params, '--wait', '--wait-timeout', `${minutes}m`, '--wait-interval', interval])].flat()[0]; }
  catch (e) {
    const found = findJob(record);
    if (found.job === null) { dropPending(dir, record.id); throw Object.assign(e, { cost: 0 }); }
    if (found.unsure) throw Object.assign(new Error(`${e.message}. The job may still be running, so $${record.usd} is booked: `
      + `try ${record.resume} resume ${record.id} before running it again`), { cost: record.usd });
    savePending(dir, { ...record, job: found.job.id });
    const job = RUNNING.test(found.job.status) ? await waitFor(found.job.id, until) : found.job;
    if (!job) throw unfinished({ ...record, job: found.job.id });
    return job;
  }
}

// The job of a pending record, waited for again. Null (and the record dropped) when the create never made one. A job
// Higgsfield no longer has is dropped too, and booked if its run never got to.
export async function resumeJob(record, dir, { minutes }) {
  let id = record.job;
  if (!id) {
    const found = findJob(record);
    if (found.job === null) { dropPending(dir, record.id); return null; }
    if (found.unsure) throw Object.assign(new Error(`can't tell which Higgsfield job is ${record.id}: look for its prompt in higgsfield generate list`), { cost: record.usd });
    savePending(dir, { ...record, job: id = found.job.id });
  }
  const job = await waitFor(id, Date.now() + minutes * 60_000).catch((e) => {
    if (e.over) {
      settleIfOpen(record);
      dropPending(dir, record.id);
    }
    throw e;
  });
  if (!job) throw unfinished({ ...record, job: id });
  return job;
}

// A finished job's file. Higgsfield's result host resets Node's connection now and then (ECONNRESET) while
// curl gets the same URL fine, so: fetch with backoff on network errors and 5xx/429, then curl as a fallback.
// A 4xx other than 429 is final. Returns { buf, type }.
export async function downloadResult(url, { tries = 3, delayMs = Number(process.env.OE_POLL_MS ?? 1000) } = {}) {
  let last;
  for (let i = 0; i < tries; i++) {
    if (i) await new Promise((r) => setTimeout(r, delayMs * 2 ** (i - 1)));
    let res;
    try { res = await fetch(url); } catch (e) { last = e.cause?.code ?? e.message; continue; }
    if (res.ok) return { buf: Buffer.from(await res.arrayBuffer()), type: res.headers.get('content-type') || '' };
    if (res.status < 500 && res.status !== 429) throw new Error(`download HTTP ${res.status}`);
    last = `HTTP ${res.status}`;
  }
  const curl = process.env.CURL_BIN || 'curl';
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'oe-dl-'));
  try {
    const file = path.join(tmp, 'out');
    const c = await new Promise((resolve) => execFile(curl, ['-sS', '-L', '--fail', '--retry', '3', '--retry-all-errors',
      '-o', file, '-w', '%{content_type}', url], { encoding: 'utf8', timeout: 10 * 60 * 1000 },
    (error, stdout, stderr) => resolve({ error, stdout, stderr })));
    if (c.error || !fs.existsSync(file)) {
      const why = c.error?.code === 'ENOENT' ? `${curl} not installed` : (c.stderr || '').trim().split('\n').pop() || `exit ${c.error?.code}`;
      throw new Error(`download failed after ${tries} tries (${last}); curl: ${why}`);
    }
    return { buf: fs.readFileSync(file), type: (c.stdout || '').trim() };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
