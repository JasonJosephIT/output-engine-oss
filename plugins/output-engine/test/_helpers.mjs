// Test helpers: local http fakes, a temp project folder, and a script runner. No real network.
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

export const SKILLS = path.join(import.meta.dirname, '..', 'skills');

// handler(req, body, res) may return an object (sent as JSON) or write to res itself.
export async function serve(handler) {
  const calls = [];
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = Buffer.concat(chunks);
    const call = { method: req.method, url: req.url, headers: req.headers, body, text: body.toString('utf8') };
    try { call.json = JSON.parse(call.text); } catch {}
    calls.push(call);
    const out = await handler(call, res);
    if (res.writableEnded) return;
    if (out === undefined) { res.writeHead(404, { 'content-type': 'application/json' }); res.end('{"error":"not found"}'); return; }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(out));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}`;
  return { url, calls, close: () => new Promise((r) => { server.closeAllConnections(); server.close(r); }) };
}

// A URL where nothing listens.
export async function deadUrl() {
  const s = await serve(() => ({}));
  await s.close();
  return s.url;
}

export function project(engine = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oe-test-'));
  fs.writeFileSync(path.join(dir, 'engine.json'), JSON.stringify({ name: 'Test', slug: 'test', ...engine }, null, 2));
  return dir;
}

export function keysFile(text = '') {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'oe-keys-')), 'keys.env');
  fs.writeFileSync(f, text, { mode: 0o600 });
  return f;
}

const EMPTY_KEYS = keysFile('');
// Real keys in the shell (OPENROUTER_API_KEY, ...) would make a test spend money: scripts never see them.
const BASE_ENV = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/(_API_KEY|_TOKEN|_SECRET)$/i.test(k)));

// A fake `higgsfield` CLI (HIGGSFIELD_BIN; a .mjs, which Windows can run too). It logs its args, quotes `credits`, and
// keeps an account of jobs that `list` and `get` answer from. `create` makes job `id` with `status` and prints it.
// `mode` changes that: `refused` makes no job and fails, `lost` makes one still in progress and fails as a timeout does,
// `hang` makes one and never answers. `err` fails every command. set({ ... }) changes any of these, `unlisted` (list
// fails) or the jobs later.
export function fakeHf(t, url, { credits = 16.25, id = 'job-1', status = 'completed', err = null, mode = 'ok', file = 'clip.mp4' } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oe-hf-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bin = path.join(dir, 'higgsfield.mjs'), log = path.join(dir, 'args.log'), state = path.join(dir, 'state.json');
  const read = () => JSON.parse(fs.readFileSync(state, 'utf8'));
  const set = (o) => fs.writeFileSync(state, JSON.stringify({ ...read(), ...o }));
  fs.writeFileSync(log, '');
  fs.writeFileSync(state, JSON.stringify({ credits, id, status, err, mode, unlisted: false, jobs: [] }));
  fs.writeFileSync(bin, `import fs from 'node:fs';
const a = process.argv.slice(2), cmd = a[2], state = ${JSON.stringify(state)}, s = JSON.parse(fs.readFileSync(state, 'utf8'));
const say = (v) => { console.log(JSON.stringify(v)); process.exit(0); }, die = (m) => { console.error(m); process.exit(1); };
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(a) + '\\n');
if (s.err) die(s.err);
if (cmd === 'cost') say({ credits: s.credits });
if (cmd === 'list') s.unlisted ? die('Error: connection reset') : say(s.jobs);
if (cmd === 'get') { const j = s.jobs.find((x) => x.id === a[3]); j ? say(j) : die('Error: job not found'); }
if (s.mode === 'refused') die('Error: not enough credits');
const job = { id: s.id, status: s.mode === 'ok' ? s.status : 'in_progress', created_at: new Date().toISOString(),
  params: { prompt: a[a.indexOf('--prompt') + 1] }, result_url: ${JSON.stringify(`${url}/${file}`)} };
fs.writeFileSync(state, JSON.stringify({ ...s, jobs: [job, ...s.jobs] }));
if (s.mode === 'ok') say([job]);
if (s.mode === 'lost') die('Error: timed out waiting for the job');
setTimeout(() => {}, 20_000); // not for ever: a killed script leaves it behind
`);
  return { env: { HIGGSFIELD_BIN: bin }, set, jobs: () => read().jobs,
    finish: (status = 'completed') => set({ jobs: read().jobs.map((j) => ({ ...j, status })) }),
    calls: (cmd) => fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((c) => !cmd || c[2] === cmd) };
}

export const until = async (ok, ms = 10_000) => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 20))) if (ok()) return;
  throw new Error('waited too long');
};
export const pendingIn = (dir) => { try { return fs.readdirSync(path.join(dir, 'generated', 'pending')); } catch { return []; } };
export const ledgerIn = (dir, ...kinds) => fs.readFileSync(path.join(dir, 'spend.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
  .filter((e) => !kinds.length || kinds.includes(e.kind)).map((e) => [e.kind, e.usd]);

// Runs a skill script asynchronously (the fakes live in this process) and parses its stdout. Aborting `signal` kills it.
export function run(script, args, { cwd, env = {}, signal } = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(SKILLS, script), ...args], {
      cwd, env: { ...BASE_ENV, OE_KEYS_FILE: EMPTY_KEYS, OE_POLL_MS: '10', ...env },
    });
    signal?.addEventListener('abort', () => child.kill('SIGKILL'));
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    // a killed script's own child may hold its pipes open: don't wait for them
    child.on(signal ? 'exit' : 'close', (code) => {
      let json;
      try { json = JSON.parse(stdout); } catch {}
      resolve({ code, stdout, stderr, json });
    });
  });
}
