#!/usr/bin/env node
// Google Flow: the campaign folder stays the truth, Flow holds copies.
// Mode A, by hand (no network, no gflow): init --url, status, pack, mark-synced, ingest.
// Mode B, through the signed-in gflow CLI (lib/gflow.mjs): init --create, sync, gen. Same blockers, same flow.json.
//   flow.mjs init --url <flow-project-url> [--name <project-name>] [--project-id <id>]   writes flow.json at the campaign root
//   flow.mjs init --create [--name <title>]                              B: makes the Flow project (gflow project create)
//   flow.mjs status [--brand-tag t]... [--brand-dest d]... [--brand-id id]...
//       every sheet ref (the campaign's own characters/ assets/ settings/, and its org's cast/characters|props|settings/,
//       keyed org:cast/…; a campaign sheet shadows an org sheet with the same slug):
//       in_sync | stale | unsynced | unlocked | blocked; and the org brand files this campaign takes
//       (strategy/plan.json brand_assets plus the flags): the same states, or candidate | never_flow
//   flow.mjs pack [--out <dir>] [--include-unlocked] [--prompt <text> [--prompt-kind image|video]] [--brand-…]
//       stages an upload folder: never a blocked ref, never a logo or other never-flow brand file
//   flow.mjs mark-synced --asset <rel-path|org:cast/…|brand:id> --handle <@slug> --kind character|scene|ingredient|frame
//   flow.mjs mark-synced --from-pack <manifest.json>
//   flow.mjs ingest <file> --kind image|video --model <model> [--ad <ad-id> --placement <placement>]
//     [--prompt <text>] [--ref <handle-or-path>]... [--slug <name>] [--credits <n>] [--record <path>] [--out <dir>] [--move]
//   flow.mjs sync [--include-unlocked] [--characters] [--trash-replaced] [--brand-…]
//       B: uploads what pack would stage (gflow image upload) and records each media_id in flow.json.
//       --characters makes each character sheet's first ref a Flow character (gflow character create --image)
//   flow.mjs gen --kind image|video --prompt <text> --model <alias> [--ref <@handle|brand:id|path>]... [--mode r2v|i2v]
//     [--ad <ad-id> --placement <placement>] [--aspect <ratio>] [--duration <s>] [--max-credits <n>] [--slug <name>]
//     [--record <path>] [--out <dir>] [--dry-run]
//       B: checks the prompt rules, the ad and every ref, then submits ONE generation (it spends credits and is not
//       idempotent) and ingests the result. --dry-run stops after the checks and prints the gflow command.
// Prints JSON. Exit 2: gflow is not installed or not signed in (gflow auth login).
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { castSheets, findBrandKit, findEngine, findOrgRoot, main, print, slugify, stamp, uniquePath, Unreachable, writeJson, writeSidecar } from '../../../lib/common.mjs';
import * as bf from '../../../lib/brand-files.mjs';
import { gflow, signedIn } from '../../../lib/gflow.mjs';

// cast kind (lib/common.mjs CAST_KINDS), file-name prefix, Flow kind, Flow bucket. A sheet is the project's own
// (characters/ assets/ settings/) or its org's (<org>/cast/characters|props|settings/), see castSheets.
const SHEETS = [
  { cast: 'characters', prefix: 'character', kind: 'character', bucket: 'Characters' },
  { cast: 'settings', prefix: 'setting', kind: 'scene', bucket: 'Uploads / Ingredients' },
  { cast: 'props', prefix: 'asset', kind: 'ingredient', bucket: 'Uploads / Ingredients' },
];
const KINDS = ['character', 'scene', 'ingredient', 'frame'];
const IMAGE = /\.(png|jpe?g|webp)$/i;
const HANDLE = /^@[a-z0-9][a-z0-9-]*$/;
// a filled-in rights line: MISSING — BLOCKER (any dash), MISSING CLEARANCE — BLOCKER, NONE UPLOADED; template {{…}} lines skipped
const BLOCKER = /\bMISSING\b[^\n]*?BLOCKER\b|\bNONE UPLOADED\b/i;

const root = findEngine().root;
const FLOW = path.join(root, 'flow.json');
const rel = (p) => path.relative(root, path.resolve(p)).split(path.sep).join('/');
// The org's cast is keyed org:cast/<kind>/<slug>/refs/<file> in flow.json; a project's own file by its path from root.
const ORG = findOrgRoot(root), ORG_CAST = ORG && path.join(ORG, 'cast');
const under = (dir, p) => { const r = path.relative(dir, p); return !!r && !r.startsWith('..') && !path.isAbsolute(r); };
const assetKey = (p) => ORG_CAST && under(ORG_CAST, path.resolve(p))
  ? 'org:' + path.relative(ORG, path.resolve(p)).split(path.sep).join('/') : rel(p);
const assetPath = (key) => key.startsWith('org:') && ORG ? path.join(ORG, ...key.slice(4).split('/')) : path.resolve(root, key);
const sha256 = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const readFlow = () => fs.existsSync(FLOW) ? JSON.parse(fs.readFileSync(FLOW, 'utf8')) : null;
const needFlow = () => readFlow() ?? (() => { throw new Error('no flow.json here: run flow.mjs init --url <flow-project-url> first'); })();
// gflow needs the Flow project id: flow.json project_id, else the id a …/project/<id> URL ends in
const PROJECT_ID = /^[A-Za-z0-9-]{1,128}$/;
const projectOf = (flow) => flow.project_id ?? new URL(flow.project_url).pathname.match(/\/project\/([A-Za-z0-9-]{1,128})\/?$/)?.[1]
  ?? (() => { throw new Error('flow.json has no Flow project id: run flow.mjs init --url <flow-project-url> --project-id <id>'); })();
// retired by Flow on 2026-12-05 (gflow docs, #1375), under gflow's alias or Flow's own name
const RETIRED = ['omni-flash', 'veo-fast', 'veo-quality', 'veo-3-1-fast', 'veo-3-1-quality'];

function checkUrl(url) {
  let u;
  try { u = new URL(url); } catch { throw new Error(`not a URL: ${url}`); }
  const host = u.hostname;
  if (u.protocol !== 'https:' || !['flow.google', 'labs.google'].some((d) => host === d || host.endsWith('.' + d)))
    throw new Error(`a Flow project URL is https:// on flow.google or labs.google, got ${url}`);
  return u.href;
}

// every sheet and every ref image under it, classified against flow.json
function scan(flow) {
  const synced = flow?.synced_assets ?? {}, sheets = [], refs = [], all = castSheets(root);
  for (const s of SHEETS) {
    for (const { slug, scope, dir: sheetDir, sheet: md } of all.filter((c) => c.kind === s.cast)) {
      const text = fs.readFileSync(md, 'utf8').replace(/\r\n/g, '\n');
      const status = text.match(/^---\n([\s\S]*?)\n---/)?.[1].match(/^status:\s*(\S+)/m)?.[1] ?? 'candidate';
      const blockers = text.split('\n').filter((l) => !l.includes('{{') && BLOCKER.test(l)).map((l) => l.replace(/^[\s>*-]+/, '').trim());
      sheets.push({ sheet: assetKey(md), type: s.prefix, slug, scope, status, blockers });
      const dir = path.join(sheetDir, 'refs');
      const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => IMAGE.test(f) && fs.statSync(path.join(dir, f)).isFile()).sort() : [];
      for (const f of files) {
        const file = path.join(dir, f), asset = assetKey(file), hash = sha256(file), was = synced[asset];
        const state = blockers.length ? 'blocked' : status !== 'locked' ? 'unlocked'
          : !was ? 'unsynced' : was.sha256 === hash ? 'in_sync' : 'stale';
        refs.push({ asset, type: s.prefix, slug, scope, state, sha256: hash, handle: was?.handle ?? `@${slug}`,
          kind: was?.kind ?? s.kind, bucket: s.bucket, prefix: s.prefix, src: file, ...was && { synced_at: was.synced_at }, ...was?.media_id && { media_id: was.media_id } });
      }
    }
  }
  return { sheets, refs };
}

// The org brand files this campaign takes (all of them with all: true), classified like sheet refs.
// Keyed in flow.json as brand:<id>. A logo or other never-flow file has no handle and is never staged.
function brandScan(flow, o = {}, all = false) {
  const kit = bf.kitFor(root);
  if (!kit) return [];
  const planFile = path.join(root, 'strategy', 'plan.json');
  const sel = fs.existsSync(planFile) ? JSON.parse(fs.readFileSync(planFile, 'utf8')).brand_assets ?? {} : {};
  const reg = bf.load(kit), synced = flow?.synced_assets ?? {};
  const rows = all ? reg.files : bf.select(reg, { destinations: [...sel.destinations ?? [], ...o['brand-dest'] ?? []],
    tags: [...sel.tags ?? [], ...o['brand-tag'] ?? []], ids: [...sel.ids ?? [], ...o['brand-id'] ?? []] });
  return rows.map((row) => {
    const d = bf.describe(row, kit), asset = `brand:${row.id}`, was = synced[asset];
    const state = d.state === 'blocked' ? 'blocked' : d.state === 'never-flow' ? 'never_flow' : d.state === 'candidate' ? 'candidate'
      : !was ? 'unsynced' : was.sha256 === row.sha256 ? 'in_sync' : 'stale';
    return { asset, id: row.id, type: row.kind, state, sha256: row.sha256, handle: d.handle && (was?.handle ?? d.handle),
      kind: was?.kind ?? (row.kind === 'destination' ? 'scene' : 'ingredient'), bucket: 'Uploads / Ingredients',
      prefix: row.kind === 'destination' ? 'dest' : 'brand', src: path.join(kit, row.file),
      ...d.blockers.length && { blockers: d.blockers }, ...was && { synced_at: was.synced_at }, ...was?.media_id && { media_id: was.media_id } };
  });
}
const NEVER = 'never goes to Flow: logos and composite-only files are put on in post';

const count = (refs) => Object.fromEntries(['in_sync', 'stale', 'unsynced', 'unlocked', 'blocked']
  .map((k) => [k, refs.filter((r) => r.state === k).length]));
const brandCount = (brand) => Object.fromEntries(['in_sync', 'stale', 'unsynced', 'candidate', 'never_flow', 'blocked']
  .map((k) => [k, brand.filter((r) => r.state === k).length]));
const pub = ({ bucket, prefix, src, ...r }) => r;

function compilePrompt(text, refs, kind) {
  refs = refs.filter((r) => r.handle);
  const known = new Map(refs.filter((r) => r.state !== 'blocked').map((r) => [r.handle, r]));
  const blocked = new Set(refs.filter((r) => r.state === 'blocked').map((r) => r.handle));
  const used = [...new Set(text.match(/@[a-z0-9][a-z0-9-]*/g) ?? [])];
  const handles = used.filter((h) => known.has(h)).map((h) => ({ handle: h, kind: known.get(h).kind, bucket: known.get(h).bucket }));
  const lines = handles.map((h) => `${h.handle}: ${h.kind} (${h.bucket})`);
  return { text: lines.length ? `${text}\n\nReferences:\n${lines.join('\n')}` : text, handles,
    unknown: used.filter((h) => !known.has(h) && !blocked.has(h)), blocked: used.filter((h) => blocked.has(h) && !known.has(h)),
    // the org's prompt-rules.json, when it has one
    rules: bf.promptProblems(findBrandKit(root), text, { kind }) };
}

// What a pack (A) or a sync (B) may send to Flow: never a blocked ref, never a logo or other never-flow brand file,
// and an unlocked sheet or unapproved brand file only with --include-unlocked.
function triage(o, refs, brand) {
  const ready = new Set(['unsynced', 'stale', ...o['include-unlocked'] ? ['unlocked', 'candidate'] : []]);
  const clash = brand.find((b) => ready.has(b.state) && refs.some((r) => ready.has(r.state) && r.handle === b.handle));
  if (clash) throw new Error(`${clash.asset} and a sheet ref would both be ${clash.handle} in Flow: rename the sheet's handle`);
  const both = [...refs, ...brand];
  return { ready, both, blocked: both.filter((r) => r.state === 'blocked').map(pub),
    never_flow: brand.filter((b) => b.state === 'never_flow').map((b) => ({ asset: b.asset, id: b.id, type: b.type, reason: NEVER })),
    skipped: both.filter((r) => !['blocked', 'never_flow'].includes(r.state) && !ready.has(r.state)).map((r) => ({ asset: r.asset, state: r.state })) };
}

function pack(o) {
  if (o['prompt-kind'] && !['image', 'video'].includes(o['prompt-kind'])) throw new Error('--prompt-kind is image or video');
  const flow = needFlow(), { refs } = scan(flow), brand = brandScan(flow, o);
  const { ready, both, blocked, never_flow, skipped } = triage(o, refs, brand);
  let out = o.out ? path.resolve(o.out) : path.join(root, 'generated', 'flow', `pack-${stamp()}`);
  if (!o.out) for (let i = 2, b = out; fs.existsSync(out); i++) out = `${b}-${i}`;
  fs.mkdirSync(out, { recursive: true });
  const files = [];
  for (const r of refs.filter((x) => ready.has(x.state))) {
    const ext = path.extname(r.asset).slice(1).toLowerCase();
    const dest = uniquePath(out, `${r.prefix}-${r.slug}-${slugify(path.basename(r.asset, path.extname(r.asset)))}`, ext);
    fs.copyFileSync(r.src, dest);
    files.push({ file: path.basename(dest), asset: r.asset, sha256: r.sha256, kind: r.kind, bucket: r.bucket, handle: r.handle, state: r.state });
  }
  for (const b of brand.filter((x) => ready.has(x.state))) {
    const dest = uniquePath(out, `${b.prefix}-${b.id}`, path.extname(b.src).slice(1).toLowerCase());
    fs.copyFileSync(b.src, dest);
    files.push({ file: path.basename(dest), asset: b.asset, sha256: b.sha256, kind: b.kind, bucket: b.bucket, handle: b.handle, state: b.state, brand: true, id: b.id });
  }
  const prompt = o.prompt ? compilePrompt(o.prompt, both, o['prompt-kind']) : null;
  const manifest = { created: new Date().toISOString(), flow_project_url: flow.project_url, project_name: flow.project_name,
    files, blocked, skipped, ...never_flow.length && { never_flow }, ...prompt && { prompt } };
  writeJson(path.join(out, 'manifest.json'), manifest);
  const md = [`# Flow upload: ${flow.project_name}`, '', `Project: ${flow.project_url}`, '',
    'Upload each file to its bucket and name it with its handle. Blocked refs are not here and must not be uploaded.', '',
    ...files.map((f) => `- [ ] \`${f.file}\` → ${f.bucket} as \`${f.handle}\` (${f.kind}, ${f.state})`),
    ...blocked.length ? ['', '## Blocked (not packed)', '', ...blocked.map((b) => `- ${b.asset}`)] : [],
    ...never_flow.length ? ['', '## Not for Flow', '', 'Logos and composite-only files are never uploaded: Flow redraws them. Put them on in post.', '',
      ...never_flow.map((b) => `- ${b.asset}`)] : [],
    ...prompt ? ['', '## Prompt', '', '```', prompt.text, '```',
      ...prompt.rules.length ? ['', 'Brand prompt rules this prompt breaks:', '', ...prompt.rules.map((r) => `- ${r}`)] : []] : [],
    '', 'When every box is ticked, record the sync:', '', '```sh',
    `node "<skill-dir>/scripts/flow.mjs" mark-synced --from-pack "${rel(path.join(out, 'manifest.json'))}"`, '```', ''];
  fs.writeFileSync(path.join(out, 'UPLOAD-CHECKLIST.md'), md.join('\n'));
  return { out, manifest: path.join(out, 'manifest.json'), checklist: path.join(out, 'UPLOAD-CHECKLIST.md'),
    files: files.length, blocked, skipped, ...never_flow.length && { never_flow }, ...prompt && { prompt } };
}

function markSynced(o) {
  const flow = needFlow(), { refs } = scan(flow), brand = brandScan(flow, {}, true), now = new Date().toISOString();
  const brandRow = (asset) => brand.find((b) => b.asset === asset) ?? (() => { throw new Error(`no brand file ${asset.slice(6)}: see brand-files.mjs status`); })();
  let rows;
  if (o['from-pack']) {
    const m = JSON.parse(fs.readFileSync(path.resolve(o['from-pack']), 'utf8'));
    rows = (m.files ?? []).map((f) => ({ asset: f.asset, handle: f.handle, kind: f.kind, sha256: f.sha256 }));
  } else {
    if (o.asset?.startsWith('brand:')) {
      // a brand file is named by id; its handle and kind default to the registry's
      const b = brandRow(o.asset);
      if (b.state === 'never_flow') throw new Error(`${b.asset} ${NEVER}`);
      rows = [{ asset: b.asset, handle: o.handle ?? b.handle, kind: o.kind ?? b.kind, sha256: b.sha256 }];
    } else {
      if (!o.asset || !o.handle || !o.kind) throw new Error('mark-synced needs --asset, --handle and --kind, or --from-pack <manifest.json>');
      const file = assetPath(o.asset);
      if (!fs.existsSync(file)) throw new Error(`no such file: ${o.asset}`);
      rows = [{ asset: assetKey(file), handle: o.handle, kind: o.kind, sha256: sha256(file) }];
    }
  }
  for (const r of rows) {
    if (!HANDLE.test(r.handle)) throw new Error(`handle must look like @slug, got ${r.handle}`);
    if (!KINDS.includes(r.kind)) throw new Error(`kind must be one of ${KINDS.join(', ')}, got ${r.kind}`);
    if (refs.find((x) => x.asset === r.asset)?.state === 'blocked') throw new Error(`${r.asset} is blocked: it must not be in Flow`);
    if (!r.asset.startsWith('brand:')) continue;
    const b = brandRow(r.asset);
    if (b.state === 'blocked') throw new Error(`${r.asset} is blocked (${b.blockers.join('; ')}): it must not be in Flow`);
    if (b.state === 'never_flow') throw new Error(`${r.asset} ${NEVER}`);
  }
  for (const { asset, ...r } of rows) flow.synced_assets[asset] = { ...r, synced_at: now };
  writeJson(FLOW, flow);
  return { flow: FLOW, synced: rows.map((r) => r.asset) };
}

// --ad and --placement name one row of one ad
function checkAd(o, cmd) {
  if (!o.ad && !o.placement) return;
  if (!o.ad || !o.placement) throw new Error(`${cmd} takes --ad <ad-id> and --placement <placement> together`);
  const adFile = path.join(root, 'ads', o.ad, 'ad.json');
  if (!HANDLE.test('@' + o.ad) || !fs.existsSync(adFile)) throw new Error(`no such ad: ads/${o.ad}/ad.json (make it with ads.mjs new-ad)`);
  const rows = JSON.parse(fs.readFileSync(adFile, 'utf8')).rows ?? [];
  if (!rows.some((r) => r.placement === o.placement))
    throw new Error(`ad ${o.ad} has no ${o.placement} row; its rows: ${rows.map((r) => `${r.id} (${r.placement})`).join(', ') || 'none'}`);
}

// more: what gen adds to the sidecar ({ via, source_ids })
function ingest(file, o, more = {}) {
  if (!file || !fs.existsSync(file)) throw new Error(`no such file: ${file}`);
  if (!['image', 'video'].includes(o.kind)) throw new Error('ingest needs --kind image|video');
  if (!o.model) throw new Error('ingest needs --model (the Flow model that made it, e.g. veo-3.1)');
  const credits = o.credits === undefined ? null : Number(o.credits);
  if (credits !== null && !(Number.isFinite(credits) && credits >= 0)) throw new Error(`--credits must be a number >= 0, got ${o.credits}`);
  checkAd(o, 'ingest');
  const ext = path.extname(file).slice(1).toLowerCase() || 'bin';
  const dest = uniquePath(o.out ? path.resolve(o.out) : path.join(root, 'generated', 'flow', ...o.ad ? [o.ad] : []),
    `${stamp()}-${o.ad ? o.placement + '-' : ''}${slugify(o.slug ?? path.basename(file, path.extname(file)))}`, ext);
  if (o.move) {
    try { fs.renameSync(file, dest); } catch (e) { if (e.code !== 'EXDEV') throw e; fs.copyFileSync(file, dest); fs.rmSync(file); }
  } else fs.copyFileSync(file, dest);
  const inputs = (o.ref ?? []).map((r) => r.startsWith('@') || !fs.existsSync(r) ? r : assetKey(r));
  // An input that is blocked now (or never meant for Flow) is recorded, not hidden: the download is already
  // made, and ads.mjs check fails the file.
  const flow = readFlow(), { refs } = inputs.length ? scan(flow) : { refs: [] }, brand = inputs.length ? brandScan(flow, {}, true) : [];
  const bad = [...refs.filter((r) => r.state === 'blocked'), ...brand.filter((b) => ['blocked', 'never_flow'].includes(b.state))];
  const blocked_inputs = inputs.filter((i) => bad.some((b) => i === b.asset || (b.handle && i === b.handle)));
  const sidecar = writeSidecar(dest, { tool: 'google-flow', model: o.model, prompt: o.prompt ?? null, inputs,
    source_ids: { flow_project_url: flow?.project_url ?? null, kind: o.kind, credits, ...o.ad && { ad_id: o.ad, placement: o.placement }, ...more.source_ids },
    cost_if_known: credits === 0 ? 0 : null, engine_record: o.record ?? null, ...more.via && { via: more.via }, ...blocked_inputs.length && { blocked_inputs } });
  return { file: dest, sidecar, moved: !!o.move, ...o.ad && { ad_id: o.ad, placement: o.placement },
    ...blocked_inputs.length && { blocked_inputs, warning: `made from blocked inputs (${blocked_inputs.join(', ')}): this file must not be used until they are cleared; ads.mjs check fails it` } };
}

// ---- Mode B: the gflow CLI ----

function sync(o) {
  const flow = needFlow(), project = projectOf(flow), { refs } = scan(flow), brand = brandScan(flow, o);
  const { ready, both, blocked, never_flow, skipped } = triage(o, refs, brand);
  const send = both.filter((r) => ready.has(r.state)), synced = [], trashed = [], trash_failed = [], made = new Set();
  if (send.length) signedIn();
  for (const r of send) {
    const file = r.src, was = flow.synced_assets[r.asset];
    // --characters: a character sheet's first ref becomes its Flow character (one per sheet), the rest are plain uploads
    const character = o.characters && r.type === 'character' && !made.has(r.slug)
      && !refs.some((x) => x.type === 'character' && x.slug === r.slug && x.asset !== r.asset && flow.synced_assets[x.asset]?.entity_id);
    let ids;
    if (character) {
      made.add(r.slug);
      const c = gflow(['character', 'create'], ['--project', project, '--name', r.handle.slice(1), '--image', file]).character ?? {};
      ids = { media_id: c.primary_media_ids?.[0] ?? null, entity_id: c.entity_id ?? null };
    } else ids = { media_id: gflow(['image', 'upload'], ['--project', project], [file]).media_id ?? null };
    if (!ids.media_id && !ids.entity_id) throw new Error(`gflow returned no id for ${r.asset}: check the Flow project before syncing again`);
    // written after every upload: an upload is not idempotent, so what Flow already holds is never lost
    flow.synced_assets[r.asset] = { handle: r.handle, kind: r.kind, sha256: r.sha256, ...ids, synced_at: new Date().toISOString() };
    writeJson(FLOW, flow);
    synced.push({ asset: r.asset, handle: r.handle, kind: r.kind, was: r.state, ...ids });
    if (o['trash-replaced'] && was?.media_id) {
      try { gflow(['media', 'trash'], ['--project', project, '--yes'], [was.media_id]); trashed.push(was.media_id); }
      catch (e) { if (e instanceof Unreachable) throw e; trash_failed.push({ media_id: was.media_id, error: e.message }); }
    }
  }
  return { flow: FLOW, project_id: project, synced, skipped, blocked, never_flow, trashed, ...trash_failed.length && { trash_failed } };
}

// One --ref as what gflow gets: [{ file, media_id }] or [{ entity_id }]. A handle with several refs gives them all.
// Refused here, before any gflow call: a blocked ref, a logo or other never-flow file (by handle, brand:<id>, path,
// or a copy with the same bytes), and an unlocked or unapproved one that was never synced.
function resolveRef(ref, flow, both) {
  let hits, file = null;
  if (ref.startsWith('@')) hits = both.filter((r) => r.handle === ref);
  else if (ref.startsWith('brand:')) hits = both.filter((r) => r.asset === ref);
  else {
    file = path.resolve(ref);
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) throw new Error(`no such ref: ${ref} (a ref is @handle, brand:<id> or a file)`);
    const hash = sha256(file);
    hits = both.filter((r) => path.resolve(r.src) === file || r.sha256 === hash);
  }
  if (!file && !hits.length) throw new Error(`unknown ref ${ref}: see flow.mjs status`);
  const now = (r) => flow.synced_assets[r.asset]?.sha256 === r.sha256 ? flow.synced_assets[r.asset] : null;
  for (const r of hits) {
    if (r.state === 'blocked') throw new Error(`${ref} is blocked (${r.asset}${r.blockers ? ': ' + r.blockers.join('; ') : ''}): it must not go to Flow`);
    if (r.state === 'never_flow') throw new Error(`${ref} (${r.asset}) ${NEVER}`);
    if (['unlocked', 'candidate'].includes(r.state) && !now(r))
      throw new Error(`${ref} is ${r.state} (${r.asset}): lock or approve it, or run flow.mjs sync --include-unlocked first`);
  }
  const entity = hits.map(now).find((w) => w?.entity_id);
  if (entity) return [{ entity_id: entity.entity_id }];
  return file ? [{ file, media_id: hits.map(now).find((w) => w?.media_id)?.media_id ?? null }] : hits.map((r) => ({ file: r.src, media_id: now(r)?.media_id ?? null }));
}

function gen(o) {
  const image = o.kind === 'image';
  if (!['image', 'video'].includes(o.kind)) throw new Error('gen needs --kind image|video');
  if (!o.prompt || !o.model) throw new Error('gen needs --prompt <text> and --model <alias> (nano2, nano-pro, veo-lite, omni-1.2)');
  // first, before anything is sent: the org's prompt rules
  const rules = bf.promptProblems(findBrandKit(root), o.prompt, { kind: o.kind });
  if (rules.length) throw new Error(`the prompt breaks the brand prompt rules, nothing was sent: ${rules.join('; ')}`);
  if (RETIRED.includes(o.model.toLowerCase().replace(/[_.]/g, '-')))
    throw new Error(`model ${o.model} is retired in Flow: use veo-lite or omni-1.2 for video, nano2 or nano-pro for an image`);
  for (const k of ['max-credits', 'duration']) {
    if (o[k] === undefined) continue;
    if (image) throw new Error(`--${k} is for video: gflow's image commands do not take it`);
    if (!/^\d+$/.test(o[k])) throw new Error(`--${k} must be a whole number, got ${o[k]}`);
  }
  if (o.mode && (image || !['r2v', 'i2v'].includes(o.mode))) throw new Error('--mode is r2v (refs as ingredients, the default) or i2v (one ref as the first frame), video only');
  checkAd(o, 'gen');
  const flow = needFlow(), project = projectOf(flow), { refs } = o.ref ? scan(flow) : { refs: [] }, brand = o.ref ? brandScan(flow, {}, true) : [];
  const items = (o.ref ?? []).flatMap((x) => resolveRef(x, flow, [...refs, ...brand]));
  const files = items.filter((i) => i.file), entities = [...new Set(items.map((i) => i.entity_id).filter(Boolean))];
  if (o.mode && !items.length) throw new Error(`--mode ${o.mode} needs a --ref`);
  if (o.mode === 'i2v' && (files.length !== 1 || entities.length)) throw new Error('--mode i2v takes exactly one --ref image, the first frame');
  // gflow 0.112.0: i2i --ref and i2v --initial-frame take a local path or a media id of this project; r2v --ref takes files only
  const verb = image ? ['image', files.length ? 'i2i' : 't2i'] : ['video', !items.length ? 'gen' : o.mode ?? 'r2v'];
  const opts = ['--model', o.model, '--project', project, ...o.aspect ? ['--aspect', o.aspect] : [],
    ...o.duration ? ['--duration', o.duration] : [], ...o['max-credits'] ? ['--max-credits', o['max-credits']] : [],
    ...entities.flatMap((e) => ['--reference-entity', e]),
    ...verb[1] === 'i2v' ? ['--initial-frame', files[0].media_id ?? files[0].file]
      : files.flatMap((f) => ['--ref', image ? f.media_id ?? f.file : f.file])];
  if (o['dry-run']) return { dry_run: true, gflow: [...verb, ...opts, '--', o.prompt] };
  signedIn();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'oe-gflow-')), want = path.join(tmp, image ? 'out.png' : 'out.mp4');
  try {
    const doc = gflow(verb, [...opts, '--out-file', want], [o.prompt]);
    const flow_media_id = (image ? doc.images?.[0]?.media_name : doc.media_id) ?? null;
    const file = [image ? doc.images?.[0]?.local_path : doc.local_path, want].find((p) => p && fs.existsSync(p));
    if (!file) throw new Error(`gflow ${verb.join(' ')} gave no file (media ${flow_media_id}): it is in the Flow project, download it and use flow.mjs ingest`);
    const r = ingest(file, { ...o, move: true, slug: o.slug ?? o.prompt.slice(0, 40), credits: doc.quoted_credits }, { via: 'gflow-cli',
      source_ids: { flow_project_id: project, flow_media_id, command: verb.join(' '), ...o.aspect && { aspect: o.aspect }, ...o.duration && { duration: Number(o.duration) } } });
    return { ...r, project_id: project, flow_media_id, command: verb.join(' ') };
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

main(async () => {
  const [cmd, ...rest] = process.argv.slice(2);
  const { values: o, positionals } = parseArgs({ args: rest, allowPositionals: true, options: {
    url: { type: 'string' }, name: { type: 'string' }, out: { type: 'string' }, 'include-unlocked': { type: 'boolean' },
    prompt: { type: 'string' }, asset: { type: 'string' }, handle: { type: 'string' }, kind: { type: 'string' },
    'from-pack': { type: 'string' }, model: { type: 'string' }, ref: { type: 'string', multiple: true },
    slug: { type: 'string' }, credits: { type: 'string' }, record: { type: 'string' }, move: { type: 'boolean' },
    ad: { type: 'string' }, placement: { type: 'string' }, 'prompt-kind': { type: 'string' }, 'brand-tag': { type: 'string', multiple: true },
    'brand-dest': { type: 'string', multiple: true }, 'brand-id': { type: 'string', multiple: true },
    create: { type: 'boolean' }, 'project-id': { type: 'string' }, characters: { type: 'boolean' }, 'trash-replaced': { type: 'boolean' },
    aspect: { type: 'string' }, duration: { type: 'string' }, 'max-credits': { type: 'string' }, mode: { type: 'string' }, 'dry-run': { type: 'boolean' } } });
  if (cmd === 'init') {
    const old = readFlow(), id = o['project-id'];
    if (id !== undefined && !PROJECT_ID.test(id)) throw new Error(`--project-id is letters, digits and hyphens, got ${id}`);
    if (o.create) {
      if (o.url || id) throw new Error('init takes --create or --url, not both');
      // a second project would hold none of the uploads flow.json records
      if (old) throw new Error(`flow.json already links ${old.project_url}: remove flow.json to start a new Flow project`);
      signedIn();
      const name = o.name ?? findEngine().cfg.name ?? path.basename(root), p = gflow(['project', 'create'], ['--name', name]);
      if (!PROJECT_ID.test(p.project_id ?? '')) throw new Error('gflow project create returned no project id');
      // the editor URL without a locale segment, as gflow builds it: Flow adds the account's own
      const flow = { project_id: p.project_id, project_url: `https://labs.google/fx/tools/flow/project/${p.project_id}`,
        project_name: p.title ?? name, synced_assets: {} };
      writeJson(FLOW, flow);
      return print({ flow: FLOW, ...flow, created: true });
    }
    if (!o.url) throw new Error('init needs --url <flow-project-url>, or --create to make the project with gflow');
    const url = checkUrl(o.url);
    // a different Flow project holds none of the old uploads
    const same = old?.project_url === url && (!id || !old.project_id || old.project_id === id), pid = id ?? (same ? old.project_id : undefined);
    const flow = { ...pid && { project_id: pid }, project_url: url, project_name: o.name ?? old?.project_name ?? findEngine().cfg.name ?? path.basename(root),
      synced_assets: same ? old.synced_assets ?? {} : {} };
    writeJson(FLOW, flow);
    return print({ flow: FLOW, ...flow, reset: !!old && !same });
  }
  if (cmd === 'status') {
    const flow = readFlow(), { sheets, refs } = scan(flow), brand = brandScan(flow, o);
    return print({ flow: flow && { ...flow.project_id && { project_id: flow.project_id }, project_url: flow.project_url, project_name: flow.project_name }, counts: count(refs), sheets, refs: refs.map(pub),
      brand_counts: brandCount(brand), brand: brand.map(pub) });
  }
  if (cmd === 'pack') return print(pack(o));
  if (cmd === 'mark-synced') return print(markSynced(o));
  if (cmd === 'ingest') return print(ingest(positionals[0], o));
  if (cmd === 'sync') return print(sync(o));
  if (cmd === 'gen') return print(gen(o));
  throw new Error('usage: flow.mjs init | status | pack | mark-synced | ingest | sync | gen (see the header of flow.mjs)');
}, 'Google Flow (gflow)', 'Mode A needs no gflow: flow.mjs pack, mark-synced and ingest.');
