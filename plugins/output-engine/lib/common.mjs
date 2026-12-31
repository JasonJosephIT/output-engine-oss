// Shared helpers for the Output Engine bridge scripts. Dependency-free, Node 22.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const secrets = new Set();

export function redact(text) {
  let s = String(text);
  for (const v of secrets) s = s.split(v).join('[REDACTED]');
  return s;
}

// One-line reason on stderr, then exit. Exit 2 = app unreachable, 1 = anything else.
export function fail(msg, code = 1) {
  process.stderr.write(redact(String(msg).replace(/\s+/g, ' ').trim()) + '\n');
  process.exit(code);
}

export function print(obj) {
  process.stdout.write(redact(JSON.stringify(obj, null, 2)) + '\n');
}

export class Unreachable extends Error {}
export class HttpError extends Error {
  constructor(msg, status) { super(msg); this.status = status; }
}

// Run main(); turn errors into the one-line stderr contract. Exit 4 = refused by the spend gate.
export function main(fn, appName, hint = '') {
  fn().catch((e) => {
    if (e instanceof SpendRefused) fail(e.message, 4);
    if (e instanceof Unreachable) fail(`${appName} is not reachable at ${e.message}. ${hint}`, 2);
    fail(e.message || e, 1);
  });
}

// engine.json from the current directory or the nearest parent; {} when there is none.
export function findEngine(start = process.cwd()) {
  for (let d = path.resolve(start); ; d = path.dirname(d)) {
    const file = path.join(d, 'engine.json');
    if (fs.existsSync(file)) {
      try { return { root: d, file, cfg: JSON.parse(fs.readFileSync(file, 'utf8')) }; }
      catch { fail(`engine.json is not valid JSON: ${file}`); }
    }
    if (path.dirname(d) === d) return { root: path.resolve(start), file: null, cfg: {} };
  }
}

export function saveEngine(eng) {
  if (eng.file) fs.writeFileSync(eng.file, JSON.stringify(eng.cfg, null, 2) + '\n');
}

export const expandHome = (p) => p.replace(/^~(?=[\\/]|$)/, os.homedir());

// The org's brand kit folder, or null. Read: engine.json brand_kit, then the campaign's brand-kit-snapshot/
// (all a cloud room has), then the nearest brand-kit/ at or above start. Write: the live brand-kit/ only;
// a snapshot is a copy the engine replaces, so writing into one throws.
export function findBrandKit(start = process.cwd(), { write = false } = {}) {
  const eng = findEngine(start), isDir = (d) => fs.existsSync(d) && fs.statSync(d).isDirectory();
  const refuse = (d) => { throw new Error(`${d} is a brand-kit snapshot (a copy): write to the org's live brand-kit/ instead`); };
  if (eng.cfg.brand_kit) {
    const kit = path.resolve(eng.root, expandHome(eng.cfg.brand_kit));
    if (write && path.basename(kit) === 'brand-kit-snapshot') refuse(kit);
    return isDir(kit) ? kit : null;
  }
  if (!write && eng.file && isDir(path.join(eng.root, 'brand-kit-snapshot'))) return path.join(eng.root, 'brand-kit-snapshot');
  for (let d = path.resolve(start); ; d = path.dirname(d)) {
    if (path.basename(d) === 'brand-kit-snapshot') { if (write) refuse(d); return d; }
    if (path.basename(d) === 'brand-kit') return d;
    if (isDir(path.join(d, 'brand-kit'))) return path.join(d, 'brand-kit');
    if (path.dirname(d) === d) return null;
  }
}

// ---- Cast: characters, props and settings locked once per org and shared by its projects ----
// Org layout: <org>/cast/{characters,props,settings}/<slug>/<sheet>.md with refs/ beside it. A project's own
// legacy sheets (<project>/{characters,assets,settings}/) keep working: a project sheet with the same slug wins.
export const CAST_KINDS = {
  characters: { legacy: 'characters', md: 'character.md' },
  props: { legacy: 'assets', md: 'asset.md' },
  settings: { legacy: 'settings', md: 'setting.md' },
};
const castKind = (kind) => {
  const k = kind === 'assets' || kind === 'asset' || kind === 'prop' ? 'props'
    : kind === 'character' ? 'characters' : kind === 'setting' ? 'settings' : kind;
  if (!CAST_KINDS[k]) throw new Error(`cast kind is characters, props or settings, got ${kind}`);
  return k;
};
const isDirP = (d) => { try { return fs.statSync(d).isDirectory(); } catch { return false; } };

// The org folder a project belongs to, or null: the nearest folder at or above the project root holding
// cast/, brand-kit/ or workspace.json (an add-org org, or an org under ~/Output Engine Orgs/), or the
// output-engine/ folder above <org>/projects/<project>/ before it has any of those.
export function findOrgRoot(start = process.cwd()) {
  for (let d = path.resolve(findEngine(start).root); ; d = path.dirname(d)) {
    if (isDirP(path.join(d, 'cast')) || isDirP(path.join(d, 'brand-kit')) || fs.existsSync(path.join(d, 'workspace.json'))) return d;
    const up = path.dirname(d);
    if (path.basename(up) === 'projects' && path.basename(path.dirname(up)) === 'output-engine') return path.dirname(up);
    if (up === d) return null;
  }
}

// The org's cast/ folder (it may not exist yet), or null when the project has no org.
export function findCastRoot(start = process.cwd()) {
  const org = findOrgRoot(start);
  return org && path.join(org, 'cast');
}

// Where one kind's sheets live. With a slug: the folder holding that sheet (the project's legacy sheet first,
// then the org's), or, for a new sheet, the org's cast/ when there is an org, else the project's legacy folder.
// Returns { kind, scope: 'org' | 'project', base, dir, sheet, exists }.
export function resolveCastDir(kind, { start = process.cwd(), slug = null } = {}) {
  const k = castKind(kind), { legacy, md } = CAST_KINDS[k], root = findEngine(start).root, cast = findCastRoot(start);
  const places = [{ scope: 'project', base: path.join(root, legacy) }, ...cast ? [{ scope: 'org', base: path.join(cast, k) }] : []];
  if (slug != null && (!/^[a-z0-9][a-z0-9-]*$/.test(slug))) throw new Error(`a cast slug is lowercase letters, digits and -, got ${slug}`);
  const at = (p) => ({ kind: k, scope: p.scope, base: p.base, ...slug && { dir: path.join(p.base, slug), sheet: path.join(p.base, slug, md) } });
  if (slug) {
    const found = places.find((p) => fs.existsSync(path.join(p.base, slug, md)));
    if (found) return { ...at(found), exists: true };
  }
  return { ...at(places.at(-1)), exists: false };
}

// Every cast sheet a project can use: its own legacy sheets and its org's, each { kind, scope, slug, dir, sheet }.
// A project sheet shadows an org sheet of the same kind and slug.
export function castSheets(start = process.cwd()) {
  const root = findEngine(start).root, cast = findCastRoot(start), out = [];
  for (const [k, { legacy, md }] of Object.entries(CAST_KINDS)) {
    const seen = new Set();
    for (const [scope, base] of [['project', path.join(root, legacy)], ...cast ? [['org', path.join(cast, k)]] : []]) {
      if (!isDirP(base)) continue;
      for (const slug of fs.readdirSync(base).sort()) {
        const sheet = path.join(base, slug, md);
        if (seen.has(slug) || !fs.existsSync(sheet)) continue;
        seen.add(slug);
        out.push({ kind: k, scope, slug, dir: path.join(base, slug), sheet });
      }
    }
  }
  return out;
}

// Parse keys.env without a shell. Every value becomes a secret that redact() hides.
export function loadKeys(cfg = {}) {
  return parseKeys(expandHome(process.env.OE_KEYS_FILE || cfg.keys_file || '~/.config/output-engine/keys.env'));
}

// The same, for one given file (the engine passes its own keysFile).
export function parseKeys(file) {
  const keys = {};
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch { return { file, keys }; }
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s*(?:export\s+)?([A-Za-z_]\w*)\s*=\s*(.*?)\s*$/);
    if (!m) continue;
    // A trailing ` # comment` outside quotes goes, then matching surrounding quotes.
    const q = m[2].match(/^(["'])(.*?)\1(?:\s+#.*)?$/);
    const v = q ? q[2] : m[2].replace(/\s+#.*$/, '');
    if (!v) continue;
    keys[m[1]] = v;
    if (v.length >= 6) secrets.add(v);
  }
  return { file, keys };
}

// Every given value (8+ characters) in text becomes [redacted]: what the engine writes. Longest
// first, so a key holding another key goes whole; the JSON-escaped form goes too (stream.jsonl).
export const scrub = (text, values) => [...new Set(values.filter((v) => v.length >= 8)
  .flatMap((v) => [v, JSON.stringify(v).slice(1, -1)]))].sort((a, b) => b.length - a.length)
  .reduce((s, v) => s.split(v).join('[redacted]'), String(text));

// The spend gate (oe-spend). Every paid call reserves its worst case first and settles its actual
// after. Ledger: spend.jsonl, one { ts, id, job, run, provider, kind, usd, note } per line, kind
// reserve | actual | release | refused | cap. Cap: { cap } in spend.json beside it, default $10.
export class SpendRefused extends Error {}
// USD to the micro-dollar, so sums of floats compare cleanly
export const round = (v) => Math.round(v * 1e6) / 1e6;
// a JSON file replaced whole (tmp + rename), never seen half written
export const writeJson = (file, v) => {
  fs.writeFileSync(file + '.tmp', JSON.stringify(v, null, 2) + '\n');
  fs.renameSync(file + '.tmp', file);
  return v;
};
// A torn last line (an append in progress, or a crash mid-append) is skipped; any other bad
// line throws, and reserve then refuses.
export const ledgerLines = (ledger) => {
  let text;
  try { text = fs.readFileSync(ledger, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return []; throw e; }
  const rows = text.split('\n');
  return rows.flatMap((l, i) => {
    if (!l) return [];
    try { return [JSON.parse(l)]; } catch {
      if (i === rows.length - 1) return [];
      throw new Error(`spend ledger ${ledger}: line ${i + 1} is not JSON`);
    }
  });
};
const capFileOf = (ledger) => path.join(path.dirname(ledger), 'spend.json');
// $10 only when there is no cap file. One that cannot be read as a cap throws, and reserve then refuses.
function capOf(ledger) {
  const file = capFileOf(ledger);
  let text, cap;
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return 10; throw e; }
  try { cap = JSON.parse(text.replace(/^\uFEFF/, ''))?.cap; } catch {}
  if (!(Number.isFinite(cap) && cap >= 0)) throw new Error(`spend cap ${file} must be {"cap": <USD, 0 or more>}: fix it, or delete it for the $10 default`);
  return cap;
}
// { cap, spent: the actuals, reserved: the open reservations }
export function spent(ledger) {
  const cap = capOf(ledger);
  let actual = 0;
  const open = new Map();
  for (const e of ledgerLines(ledger)) {
    if (e.kind === 'reserve') open.set(e.id, e.usd);
    if (e.kind === 'release') open.delete(e.id);
    if (e.kind === 'actual') actual += e.usd;
  }
  return { cap, spent: actual, reserved: [...open.values()].reduce((a, b) => a + b, 0) };
}
// what the cap has left: not spent and not reserved
export const remaining = (ledger) => { const s = spent(ledger); return round(s.cap - s.spent - s.reserved); };
export const sleepSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
// A lock older than 2 s was left by a crash (a holder only reads the ledger and appends a line):
// it is moved aside first, and put back if another waiter had already replaced it.
const breakStale = (lock) => {
  try {
    if (Date.now() - fs.statSync(lock).mtimeMs < 2000) return;
    const aside = `${lock}.${crypto.randomUUID()}`;
    fs.renameSync(lock, aside);
    if (Date.now() - fs.statSync(aside).mtimeMs < 2000) try { fs.linkSync(aside, lock); } catch {}
    fs.rmSync(aside, { force: true });
  } catch {}
};
// ponytail: one lock file per ledger holding the holder's token; waits up to 15 s.
export const locked = (ledger, f) => {
  const lock = ledger + '.lock', token = crypto.randomUUID();
  for (const end = Date.now() + 15_000; ;) {
    try { fs.writeFileSync(lock, token, { flag: 'wx' }); break; } catch (e) { if (e.code !== 'EEXIST') throw e; }
    breakStale(lock);
    if (Date.now() > end) throw new Error(`spend ledger is locked: ${lock}`);
    sleepSync(10);
  }
  try { return f(); } finally {
    try { if (fs.readFileSync(lock, 'utf8') === token) fs.rmSync(lock); } catch {}
  }
};
// Under the lock, a torn last line (a crash mid-append) is cut off first: that line was never
// written whole, and an append after it would leave a bad line mid-ledger that wedges the gate.
export const append = (ledger, e, repair = true) => {
  if (repair) {
    let text = '';
    try { text = fs.readFileSync(ledger, 'utf8'); } catch (err) { if (err.code !== 'ENOENT') throw err; }
    if (text && !text.endsWith('\n')) fs.truncateSync(ledger, Buffer.byteLength(text.slice(0, text.lastIndexOf('\n') + 1)));
  }
  fs.appendFileSync(ledger, JSON.stringify({ ts: new Date().toISOString(), ...e }) + '\n');
};
// Returns the reservation id, or appends a refused line and throws SpendRefused. It fails closed:
// a lock it cannot get or a ledger it cannot read is a refusal too. secrets: the key values to scrub
// (the engine passes its own keys.env's; an agent's gate loads its run's keys file).
export function reserve({ ledger, usd, provider, job = null, run = null, note = null,
  secrets = Object.values(loadKeys().keys) }) {
  if (!ledger) throw new Error('no spend ledger (OE_SPEND_LEDGER)');
  if (!(Number.isFinite(usd) && usd >= 0)) throw new Error(`usd must be a number >= 0, got ${usd}`);
  // the agent writes provider and note: no key value of its own may land in the ledger
  const hide = (v) => v == null ? null : scrub(v, secrets);
  const e = { id: null, job, run, provider: hide(provider), usd, note: hide(note) };
  let logged = false;
  try {
    return locked(ledger, () => {
      const s = spent(ledger), left = s.cap - s.spent - s.reserved;
      if (usd > left + 1e-9) {
        append(ledger, { ...e, kind: 'refused' });
        logged = true;
        throw new SpendRefused(`spend gate: $${usd} for ${e.provider} does not fit; ` +
          `$${round(left)} of the $${s.cap} cap is left`);
      }
      const id = 'sp-' + crypto.randomUUID().slice(0, 8);
      append(ledger, { ...e, id, kind: 'reserve' });
      return id;
    });
  } catch (err) {
    if (logged) throw err;
    // outside the lock: no repair, a holder may be mid-append
    append(ledger, { ...e, kind: 'refused', note: `gate error: ${err.message}` }, false);
    throw new SpendRefused(`spend gate refused: ${err.message}`);
  }
}
const isOpen = (all) => {
  const done = new Set(all.filter((e) => e.kind === 'release').map((e) => e.id));
  return (e) => e.kind === 'reserve' && !done.has(e.id);
};
// Records the actual cost of a reservation and releases it. An actual over the reservation is
// recorded (the money is spent) and flagged with `over`.
export function settle({ ledger, id, usd }) {
  if (!(Number.isFinite(usd) && usd >= 0)) throw new Error(`usd must be a number >= 0, got ${usd}`);
  locked(ledger, () => {
    const all = ledgerLines(ledger);
    const r = all.find((e) => e.kind === 'reserve' && e.id === id);
    if (!r) throw new Error(`no reservation ${id}`);
    if (!isOpen(all)(r)) throw new Error(`reservation ${id} is already settled`);
    const { ts, ...e } = r;
    append(ledger, { ...e, kind: 'actual', usd, ...usd > r.usd + 1e-9 && { over: round(usd - r.usd) } });
    append(ledger, { ...e, kind: 'release' });
  });
}
// A run ended: every reservation it left open is settled at its worst case.
export function closeRun({ ledger, job, run }) {
  if (!fs.existsSync(ledger)) return;
  locked(ledger, () => {
    const all = ledgerLines(ledger);
    for (const r of all.filter(isOpen(all))) {
      if (r.job !== job || r.run !== run) continue;
      const { ts, ...e } = r;
      append(ledger, { ...e, kind: 'actual', note: 'not settled when the run ended' });
      append(ledger, { ...e, kind: 'release' });
    }
  });
}
// settle for a job collected later: its run may have died first (its reservation is still open) or booked it already.
export function settleIfOpen({ ledger, id, usd }) {
  const all = ledgerLines(ledger), r = all.find((e) => e.kind === 'reserve' && e.id === id);
  if (r && isOpen(all)(r)) settle({ ledger, id, usd });
}

// Pending jobs: a paid job is on record as <dir>/pending/<id>.json from its submit until its file lands, so a
// dropped connection or a killed run loses nothing. `resume` in each bridge collects it without paying again.
const pendingFile = (dir, id) => path.join(dir, 'pending', `${encodeURIComponent(id)}.json`);
export function savePending(dir, record) {
  fs.mkdirSync(path.join(dir, 'pending'), { recursive: true });
  return writeJson(pendingFile(dir, record.id), { ...record, submitted: record.submitted ?? new Date().toISOString() });
}
export const dropPending = (dir, id) => fs.rmSync(pendingFile(dir, id), { force: true });
export function listPending(dir) {
  let names = [];
  try { names = fs.readdirSync(path.join(dir, 'pending')); } catch {}
  return names.filter((f) => f.endsWith('.json')).sort().map((f) => JSON.parse(fs.readFileSync(path.join(dir, 'pending', f), 'utf8')));
}
export function readPending(dir, id) {
  const found = listPending(dir).find((r) => r.id === id);
  if (!found) throw new Error(`no pending job ${id} in ${path.join(dir, 'pending')}`);
  return found;
}

// An approval: the cap rises by what `need` lacks of fitting in what is left. Returns the new cap.
export function raiseCap({ ledger, need, job = null }) {
  return locked(ledger, () => {
    const s = spent(ledger), raise = round(Math.max(0, need - (s.cap - s.spent - s.reserved)));
    const cap = round(s.cap + raise);
    writeJson(capFileOf(ledger), { cap });
    append(ledger, { id: null, job, run: null, provider: null, kind: 'cap', usd: raise, cap, note: null });
    return cap;
  });
}

// HTTP with clear failures. Returns parsed JSON, or {status, type, buf} with raw: true
// (raw never throws on an HTTP status).
export async function request(base, route, { method = 'GET', json, body, headers = {}, timeoutMs = 60_000, raw = false } = {}) {
  const url = /^https?:/.test(route) ? route : base.replace(/\/+$/, '') + route;
  const init = { method, headers: { ...headers }, signal: AbortSignal.timeout(timeoutMs) };
  if (json !== undefined) { init.headers['content-type'] = 'application/json'; init.body = JSON.stringify(json); }
  else if (body !== undefined) init.body = body;
  let res;
  try { res = await fetch(url, init); }
  catch (e) {
    if (e.name === 'TimeoutError') throw new HttpError(`${method} ${url} got no answer within ${Math.round(timeoutMs / 1000)} s`);
    const why = e.cause?.code || e.cause?.message || e.message, code = e.cause?.code;
    // An absolute URL elsewhere (e.g. a model's CDN) failing says nothing about the app itself.
    if (!url.startsWith(base.replace(/\/+$/, ''))) throw Object.assign(new HttpError(`${method} ${url} failed (${why})`), { code });
    throw Object.assign(new Unreachable(`${base} (${why})`), { code });
  }
  const buf = Buffer.from(await res.arrayBuffer());
  if (raw) return { status: res.status, type: res.headers.get('content-type') || '', buf };
  // Redact before cutting, so a key straddling the cut cannot print in part.
  const text = redact(buf.toString('utf8'));
  if (!res.ok) throw new HttpError(`${method} ${route} -> HTTP ${res.status}: ${text.slice(0, 300)}`, res.status);
  try { return text ? JSON.parse(buf.toString('utf8')) : {}; }
  catch { throw new HttpError(`${method} ${route} -> not JSON: ${text.slice(0, 200)}`, res.status); }
}

// Faults from before a request leaves this machine.
const NOT_SENT = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH', 'UND_ERR_CONNECT_TIMEOUT']);
const refused = (status) => status >= 400 && status < 500;
// Whether a paid POST that failed may have bought something all the same: yes for a lost answer, a 5xx or an answer
// that can't be read (a 200 that isn't JSON), no when it never left or was refused (4xx).
export const maybeBought = (e) => e.status ? !refused(e.status) : !NOT_SENT.has(e.code ?? e.cause?.code);

// A GET that fails on the network, a 5xx, a 429 or an unreadable answer is asked again, waiting delayMs, then twice that, and so on (about a
// minute at 2 s). Never for a POST: repeating one can pay twice.
export async function retrying(get, { tries = 6, delayMs = pollEvery(2000), signal } = {}) {
  for (let i = 1; ; i++) {
    try { return await get(); } catch (e) {
      if (i === tries || signal?.aborted || (refused(e.status) && e.status !== 429)) throw e;
      await sleep(delayMs * 2 ** (i - 1));
    }
  }
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const pollEvery = (ms) => Number(process.env.OE_POLL_MS) || ms;

// Call fn until it returns a truthy value; throw `${what}` after timeoutMs.
export async function poll(fn, { every, timeoutMs, what }) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const r = await fn();
    if (r) return r;
    if (Date.now() > end) throw new Error(`${what}: no result after ${Math.round(timeoutMs / 1000)} s`);
    await sleep(every);
  }
}

// YYYYMMDD-HHMMSS (UTC)
export const stamp = (d = new Date()) => d.toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);

export const slugify = (s) =>
  String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'output';

export function uniquePath(dir, base, ext) {
  fs.mkdirSync(dir, { recursive: true });
  let p = path.join(dir, `${base}.${ext}`);
  for (let i = 2; fs.existsSync(p); i++) p = path.join(dir, `${base}-${i}.${ext}`);
  return p;
}

const TYPES = {
  'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif', 'image/svg+xml': 'svg',
  'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov',
  'audio/mpeg': 'mp3', 'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/ogg': 'ogg',
  'text/html': 'html', 'text/plain': 'txt', 'text/markdown': 'md', 'application/pdf': 'pdf', 'application/json': 'json',
};
export const extForType = (type) => TYPES[String(type).split(';')[0].trim()] || 'bin';

// The provenance sidecar every generated or downloaded file gets: <file>.json
export function writeSidecar(file, { tool, model = null, prompt = null, inputs = [], source_ids = {}, cost_if_known = null, engine_record = null, ...extra }) {
  const side = { tool, model, prompt, inputs, created: new Date().toISOString(), source_ids, cost_if_known, engine_record, ...extra };
  fs.writeFileSync(file + '.json', JSON.stringify(side, null, 2) + '\n');
  return file + '.json';
}
