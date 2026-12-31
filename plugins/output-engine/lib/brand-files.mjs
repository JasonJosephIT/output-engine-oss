// The org's brand file registry (brand-kit/brand-files.json): logos, photos, visuals, destination scenes and
// product shots, each with its rights. A file is blocked until its rights say otherwise. Shared by
// brand-kit/scripts/brand-files.mjs (the only writer), flow.mjs, links.mjs and ads.mjs. Dependency-free, Node 22.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { findBrandKit, slugify, writeJson } from './common.mjs';

export const REGISTRY = 'brand-files.json';
export const KINDS = ['logo', 'photo', 'visual', 'destination', 'product'];
export const USES = ['paid', 'organic', 'landing', 'print', 'flow'];
const RIGHTS = ['owned', 'licensed', 'client-supplied', 'ai-generated', 'unknown'];
const PEOPLE = ['none', 'fictional-ai', 'real-consented', 'real-unconsented', 'unknown'];
const ORIGINS = ['shoot', 'stock', 'client', 'generated', 'unknown'];
const IMAGE = /\.(png|jpe?g|webp|svg)$/i;
const posix = (p) => p.split(path.sep).join('/');
export const sha256 = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

// The kit that holds the files: the live brand-kit/ when it can be reached (a snapshot leaves the media out),
// else whatever findBrandKit reads (a cloud room's snapshot). null when there is none.
export function kitFor(start = process.cwd()) {
  try { return findBrandKit(start, { write: true }) ?? findBrandKit(start); } catch { return findBrandKit(start); }
}

export function load(kit) {
  const file = path.join(kit, REGISTRY);
  if (!fs.existsSync(file)) return { schema: 1, org: path.basename(path.dirname(kit)), updated: null, files: [] };
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { throw new Error(`${REGISTRY} is not valid JSON: ${file}`); }
}
const save = (kit, reg) => writeJson(path.join(kit, REGISTRY), { ...reg, updated: new Date().toISOString() });

// never uploaded to a generator: a logo (marks are composited in post) or anything whose usage says so
export const neverFlow = (row) => row.kind === 'logo' || (row.usage?.never ?? []).includes('flow');

// why a file may not be used, as the scripts print it; [] when nothing blocks it
export function blockers(row, kit) {
  const r = row.rights ?? {}, why = [], file = path.join(kit, row.file ?? '');
  if (row.status === 'blocked') why.push(`blocked: ${row.blocked_reason ?? 'no reason given'}`);
  if ((r.status ?? 'unknown') === 'unknown') why.push('rights unknown');
  if (['real-unconsented', 'unknown'].includes(r.people ?? 'unknown')) why.push('people in image: consent missing');
  if (!neverFlow(row) && r.upload_ok !== true) why.push('upload permission not recorded');
  if (r.expires && r.expires < new Date().toISOString().slice(0, 10)) why.push(`licence expired ${r.expires}`);
  if (!row.file || !fs.existsSync(file)) why.push('file missing');
  else if (sha256(file) !== row.sha256) why.push('file changed since intake: run intake again');
  return why;
}

// blocked | never-flow | candidate | ready. Computed, never stored.
export const stateOf = (row, kit) => blockers(row, kit).length ? 'blocked' : neverFlow(row) ? 'never-flow'
  : row.status === 'approved' ? 'ready' : 'candidate';
// the Flow handle: @dest-<id> for a destination scene, @brand-<id> for the rest; a never-flow file has none
export const handleOf = (row) => neverFlow(row) ? null : `@${row.kind === 'destination' ? 'dest' : 'brand'}-${row.id}`;
export const describe = (row, kit) => ({ id: row.id, kind: row.kind, file: row.file, status: row.status,
  state: stateOf(row, kit), blockers: blockers(row, kit), handle: handleOf(row),
  ...row.destination && { destination: row.destination }, ...row.product && { product: row.product },
  tags: row.tags ?? [], never: row.usage?.never ?? [] });

// the rows a campaign takes: by destination, tag or id (any match). An empty selection takes nothing.
export function select(reg, { destinations = [], tags = [], ids = [] } = {}) {
  return (reg.files ?? []).filter((r) => ids.includes(r.id) || destinations.includes(r.destination)
    || (r.tags ?? []).some((t) => tags.includes(t)));
}

// every image under dir, masters only: previous/ archives, raw/ folders and @160-style size variants are skipped
function walk(dir, base = dir, out = { files: [], skipped: [] }) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const p = path.join(dir, e.name), rel = posix(path.relative(base, p));
    if (e.isDirectory()) {
      if (/^(previous|raw)/i.test(e.name)) out.skipped.push({ file: rel + '/', why: 'archive or raw folder' });
      else walk(p, base, out);
    } else if (!IMAGE.test(e.name)) out.skipped.push({ file: rel, why: 'not an image' });
    else if (/@\d+/.test(e.name)) out.skipped.push({ file: rel, why: 'size variant' });
    else out.files.push(p);
  }
  return out;
}

const list = (v, allowed, what) => {
  const a = String(v).split(',').map((s) => s.trim()).filter(Boolean);
  for (const x of allowed ? a : []) if (!allowed.includes(x)) throw new Error(`${what} must be any of ${allowed.join(', ')}, got ${x}`);
  return a;
};
const oneOf = (v, allowed, what) => { if (!allowed.includes(v)) throw new Error(`${what} must be one of ${allowed.join(', ')}, got ${v}`); return v; };

// Register files in the live brand kit. o: the CLI flags; files: paths, or o.from a folder to walk.
// A file already registered (same hash, or same id and hash) is updated with the flags given and nothing else.
export function intake(start, files, o = {}) {
  const kit = findBrandKit(start, { write: true });
  if (!kit) throw new Error('no brand-kit/ folder found here or above: run this from the org, its brand kit or a campaign');
  if (o.kind !== undefined) oneOf(o.kind, KINDS, '--kind');
  let skipped = [], from = null;
  if (o.from) {
    from = path.resolve(o.from);
    if (!fs.existsSync(from) || !fs.statSync(from).isDirectory()) throw new Error(`--from needs a folder, got ${o.from}`);
    const w = walk(from);
    files = w.files.filter((f) => !o.match || posix(path.relative(from, f)).includes(o.match));
    skipped = w.skipped;
  }
  if (!files.length && !skipped.length) throw new Error('intake needs a file, or --from <dir>');
  if (o.id && files.length > 1) throw new Error('--id names one file: pass one file with it');
  for (const f of files) {
    if (!fs.existsSync(f) || !fs.statSync(f).isFile()) throw new Error(`no such file: ${f}`);
    if (!IMAGE.test(f)) throw new Error(`not an image (png, jpg, jpeg, webp, svg): ${f}`);
  }
  // only the flags given change a row
  const patch = { rights: {}, provenance: {}, usage: {} };
  if (o.rights !== undefined) patch.rights.status = oneOf(o.rights, RIGHTS, '--rights');
  if (o.people !== undefined) patch.rights.people = oneOf(o.people, PEOPLE, '--people');
  if (o['upload-ok'] !== undefined) patch.rights.upload_ok = oneOf(o['upload-ok'], ['yes', 'no'], '--upload-ok') === 'yes';
  if (o.expires !== undefined) {
    if (!/^\d{4}-\d\d-\d\d$/.test(o.expires)) throw new Error(`--expires must be YYYY-MM-DD, got ${o.expires}`);
    patch.rights.expires = o.expires;
  }
  for (const [flag, key] of [['holder', 'holder'], ['license', 'license'], ['consent', 'consent_ref']])
    if (o[flag] !== undefined) patch.rights[key] = o[flag];
  if (o.origin !== undefined) patch.provenance.origin = oneOf(o.origin, ORIGINS, '--origin');
  for (const k of ['tool', 'model', 'record']) if (o[k] !== undefined) patch.provenance[k] = o[k];
  if (o.never !== undefined) patch.usage.never = list(o.never, USES, '--never');
  if (o.notes !== undefined) patch.usage.notes = o.notes;

  const reg = load(kit), now = new Date().toISOString(), added = [], updated = [];
  const stemOf = (f) => slugify(path.basename(f, path.extname(f))), extOf = (f) => path.extname(f).slice(1).toLowerCase();
  // the group a file belongs to: --destination / --product, else its first folder under --from
  const groupOf = (f) => {
    const sub = from ? posix(path.relative(from, f)).split('/') : [];
    return sub.length > 1 ? slugify(sub[0]) : null;
  };
  const plan = files.map((f) => {
    const hash = sha256(f), known = reg.files.find((r) => r.sha256 === hash);
    const kind = o.kind ?? known?.kind;
    if (!kind) throw new Error('intake needs --kind logo|photo|visual|destination|product');
    const need = (flag, v) => v ? slugify(v) : (() => { throw new Error(`--kind ${kind} needs --${flag} (or one folder per ${flag} under --from): ${f}`); })();
    const destination = kind === 'destination' ? need('destination', o.destination ?? known?.destination ?? groupOf(f)) : null;
    const product = kind === 'product' ? need('product', o.product ?? known?.product ?? groupOf(f)) : null;
    const group = destination ?? product;
    return { f, hash, known, kind, destination, product, ext: extOf(f), base: o.id ? slugify(o.id) : [group, stemOf(f)].filter(Boolean).join('-') };
  });
  for (const p of plan) {
    // two extensions of one stem (logo.svg + logo.png) each take their extension, here or against the registry
    const clash = plan.some((q) => q !== p && q.base === p.base && q.ext !== p.ext)
      || reg.files.some((r) => r.id === p.base && r.sha256 !== p.hash && path.extname(r.file).slice(1) !== p.ext);
    p.id = p.known?.id ?? (clash && !o.id ? `${p.base}-${p.ext}` : p.base);
  }
  for (const p of plan) {
    const twin = plan.find((q) => q !== p && q.id === p.id);
    if (twin) throw new Error(`${p.f} and ${twin.f} would both be ${p.id}: pass --id for one of them`);
    const old = reg.files.find((r) => r.id === p.id);
    if (old && old.sha256 !== p.hash && !o.replace)
      throw new Error(`${p.id} is already registered with different contents (${old.file}): pass --replace to overwrite it, or --id to register this one under a new name`);
    const name = `${p.destination && p.id.startsWith(p.destination + '-') ? p.id.slice(p.destination.length + 1)
      : p.product && p.id.startsWith(p.product + '-') ? p.id.slice(p.product.length + 1) : p.id}.${p.ext}`;
    const file = old?.sha256 === p.hash ? old.file : posix(path.join({ logo: 'logos', photo: 'photos', visual: 'visuals',
      destination: `destinations/${p.destination}`, product: `products/${p.product}/refs` }[p.kind], name));
    const row = old ?? { id: p.id, kind: p.kind, file, sha256: p.hash, status: 'candidate', approved_by: null,
      destination: p.destination, product: p.product, tags: [], alt: {},
      rights: { status: 'unknown', holder: null, license: null, expires: null, people: 'unknown', consent_ref: null, upload_ok: null },
      provenance: { origin: 'unknown', source: posix(path.resolve(p.f)), tool: null, model: null, record: null },
      usage: { never: [], notes: null }, added: now };
    if (old && old.sha256 !== p.hash) Object.assign(row, { file, sha256: p.hash, status: 'candidate', approved_by: null });
    Object.assign(row.rights, patch.rights);
    Object.assign(row.provenance, patch.provenance);
    Object.assign(row.usage, patch.usage);
    if (o.tags !== undefined) row.tags = list(o.tags);
    if (o.alt !== undefined) row.alt = { ...row.alt, [o['alt-locale'] ?? 'en']: o.alt };
    // a logo is never sent to a generator
    if (row.kind === 'logo' && !row.usage.never.includes('flow')) row.usage.never = [...row.usage.never, 'flow'];
    if (!o['dry-run']) {
      const dest = path.join(kit, row.file);
      if (path.resolve(p.f) !== dest) { fs.mkdirSync(path.dirname(dest), { recursive: true }); fs.copyFileSync(p.f, dest); }
      if (!old) reg.files.push(row);
    }
    // a dry run reports the state the file would have once copied
    const d = describe(row, kit);
    if (o['dry-run'] && !old) {
      d.blockers = d.blockers.filter((b) => b !== 'file missing');
      d.state = d.blockers.length ? 'blocked' : neverFlow(row) ? 'never-flow' : 'candidate';
    }
    (old ? updated : added).push(d);
  }
  if (!o['dry-run']) save(kit, reg);
  return { kit, registry: path.join(kit, REGISTRY), dry_run: !!o['dry-run'], added, updated, skipped };
}

const rowsFor = (reg, ids) => ids.map((id) => reg.files.find((r) => r.id === id) ?? (() => { throw new Error(`no brand file ${id}: see brand-files.mjs status`); })());

export function approve(start, ids, by) {
  const kit = findBrandKit(start, { write: true });
  if (!kit) throw new Error('no brand-kit/ folder found here or above');
  if (!by) throw new Error('approve needs --by <name>');
  if (!ids.length) throw new Error('approve needs at least one id');
  const reg = load(kit), rows = rowsFor(reg, ids);
  for (const r of rows) {
    const why = blockers({ ...r, status: 'candidate' }, kit);
    if (why.length) throw new Error(`${r.id} cannot be approved: ${why.join('; ')}`);
  }
  for (const r of rows) { r.status = 'approved'; r.approved_by = by; delete r.blocked_reason; }
  save(kit, reg);
  return { kit, approved: rows.map((r) => describe(r, kit)) };
}

export function block(start, ids, reason) {
  const kit = findBrandKit(start, { write: true });
  if (!kit) throw new Error('no brand-kit/ folder found here or above');
  if (!reason) throw new Error('block needs --reason "<why>"');
  if (!ids.length) throw new Error('block needs at least one id');
  const reg = load(kit), rows = rowsFor(reg, ids);
  for (const r of rows) { r.status = 'blocked'; r.blocked_reason = reason; r.approved_by = null; }
  save(kit, reg);
  return { kit, blocked: rows.map((r) => describe(r, kit)) };
}

// brand-kit/prompt-rules.json: [{ id, kind?: image|video, when?, require?, forbid?, message }], each pattern a
// case-insensitive regular expression. A rule with a kind runs only on prompts of that kind. A forbidden word
// that the prompt negates ("no HDR", "without lens flare") is not a breach. Returns the broken rules as lines.
const NEGATED = /\b(?:no|not|non|never|without|avoid)[\s-]+(?:\w+[\s-]+){0,1}$/i;
export function promptProblems(kit, text, { kind = null } = {}) {
  const file = kit && path.join(kit, 'prompt-rules.json');
  if (!file || !fs.existsSync(file) || !text) return [];
  let rules;
  try { rules = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return ['prompt-rules.json is not valid JSON']; }
  const out = [];
  for (const r of Array.isArray(rules) ? rules : rules.rules ?? []) {
    if (r.kind && r.kind !== kind) continue;
    let when, require, forbid;
    try {
      when = r.when && new RegExp(r.when, 'i'); require = r.require && new RegExp(r.require, 'i');
      forbid = r.forbid && new RegExp(r.forbid, 'gi');
    } catch { out.push(`${r.id}: prompt-rules.json has a bad pattern`); continue; }
    if (when && !when.test(text)) continue;
    const hit = forbid && [...text.matchAll(forbid)].find((m) => !NEGATED.test(text.slice(0, m.index)));
    if ((require && !require.test(text)) || hit) out.push(`${r.id}: ${r.message ?? (hit ? `"${hit[0]}" is not allowed` : `needs ${r.require}`)}`);
  }
  return out;
}
