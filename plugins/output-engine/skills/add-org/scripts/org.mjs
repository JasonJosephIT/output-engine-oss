#!/usr/bin/env node
// Make the project you are in an Output Engine org. No network, no dependencies.
//   org.mjs scan [--dir <path>]
//     finds the project root (nearest .git) and lists its brand material: design docs, logos,
//     favicons, fonts, colours (Tailwind config and CSS custom properties), brand folders,
//     character / prop / setting reference folders, an old engine.json project, an existing org
//   org.mjs add [--dir <path>] [--name <name>] [--source <project-relative path>]...
//     scaffolds <root>/output-engine/ (workspace.json, brand-kit/, cast/, projects/, .gitignore),
//     never overwriting; merges --source paths into workspace.json's brand_sources; adds the root to
//     workspaces.json, which the engine watches. Your files are referenced, never moved or copied.
// Env: OE_CONFIG_DIR (default ~/.config/output-engine), OE_ORG_ROOT (default ~/Output Engine Orgs).
// Prints JSON.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { main, print, slugify } from '../../../lib/common.mjs';

const CONFIG_DIR = process.env.OE_CONFIG_DIR || path.join(os.homedir(), '.config', 'output-engine');
const ORG_ROOT = process.env.OE_ORG_ROOT || path.join(os.homedir(), 'Output Engine Orgs');
const REGISTRY = path.join(CONFIG_DIR, 'workspaces.json');

// folders that never hold the brand's own material
const SKIP = new Set(['node_modules', 'dist', 'build', 'out', 'coverage', 'vendor', 'target', 'output-engine',
  '__pycache__', 'venv', 'generated', 'tmp', 'temp']);
const MAX_DEPTH = 6;
const MAX_ENTRIES = 20_000;
const MAX_LIST = 50;
const IMAGE = /\.(svg|png|jpe?g|webp|gif|avif)$/i;
const FONT = /\.(woff2?|ttf|otf)$/i;
const DESIGN_DOC = /^(design|brand|brand[-_ ]?guide(lines)?|style[-_ ]?guide)\.(md|pdf)$/i;
const LOGO = /logo|wordmark|logomark|brandmark/i;
const FAVICON = /^(favicon\.|apple-touch-icon|android-chrome-|mstile-)/i;
const BRAND_DIR = /^(brand|branding|brand-kit|press|press-kit|media-kit|brand-assets)$/i;
const CAST = { characters: 'characters', cast: 'characters', props: 'props', products: 'props',
  settings: 'settings', locations: 'settings', sets: 'settings' };

const posix = (p) => p.split(path.sep).join('/');
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const listDir = (d) => { try { return fs.readdirSync(d, { withFileTypes: true }); } catch { return []; } };
const normHex = (h) => {
  h = h.toLowerCase();
  return h.length === 4 ? '#' + [...h.slice(1)].map((c) => c + c).join('') : h;
};

function findRoot(start) {
  for (let d = path.resolve(start); ; d = path.dirname(d)) {
    if (fs.existsSync(path.join(d, '.git'))) return d;
    if (path.dirname(d) === d) return path.resolve(start);
  }
}

// The name people use for the project: README's first heading, then package.json, then the folder.
function projectName(root) {
  const readme = listDir(root).find((e) => e.isFile() && /^readme\.md$/i.test(e.name));
  const h1 = readme && fs.readFileSync(path.join(root, readme.name), 'utf8').match(/^#\s+(.+?)\s*#*\s*$/m)?.[1];
  if (h1) return { name: h1.replace(/[*_`]/g, '').trim(), from: readme.name };
  const pkg = readJson(path.join(root, 'package.json'))?.name;
  if (typeof pkg === 'string' && pkg) return { name: pkg.replace(/^@[^/]+\//, ''), from: 'package.json' };
  return { name: path.basename(root), from: 'folder' };
}

// The org id the engine will use: workspace.json's slug if valid, else the slugified name (orgs.js).
function orgIdentity(root, nameOverride) {
  const meta = readJson(path.join(root, 'output-engine', 'workspace.json'));
  if (meta && typeof meta.slug === 'string' && /^[a-z0-9][a-z0-9-]*$/.test(meta.slug))
    return { meta, name: typeof meta.name === 'string' && meta.name ? meta.name : path.basename(root), id: meta.slug };
  const name = nameOverride || projectName(root).name;
  return { meta, name, id: slugify(name) || 'workspace' };
}

// Colours from Tailwind config files (hex values, keyed by the property name before them) and CSS
// custom properties (--name: #hex). Plain colour uses elsewhere in CSS are left out: too noisy.
function colours(root, files) {
  const out = new Map();
  const add = (value, name, source) => {
    const v = normHex(value);
    if (!out.has(v)) out.set(v, { value: v, name, source });
  };
  for (const rel of files) {
    const file = path.join(root, rel);
    if (fs.statSync(file).size > 200_000) continue;
    const text = fs.readFileSync(file, 'utf8');
    if (/tailwind\.config\./.test(rel)) {
      for (const m of text.matchAll(/['"]?([\w-]+)['"]?\s*:\s*['"](#[0-9a-f]{3,6})['"]/gi)) add(m[2], m[1], rel);
    } else {
      for (const m of text.matchAll(/--([\w-]+)\s*:\s*(#[0-9a-f]{6}|#[0-9a-f]{3})\b/gi)) add(m[2], m[1], rel);
    }
  }
  return [...out.values()].slice(0, MAX_LIST);
}

function scan(root) {
  const found = { design_docs: [], logos: [], favicons: [], fonts: [], brand_dirs: [], cast: [] };
  const colourFiles = [];
  const cast = [];
  let entries = 0;
  const walk = (dir, depth) => {
    for (const e of listDir(dir).sort((a, b) => a.name.localeCompare(b.name))) {
      if (++entries > MAX_ENTRIES) return;
      const abs = path.join(dir, e.name);
      const rel = posix(path.relative(root, abs));
      if (e.isDirectory()) {
        if (e.name.startsWith('.') || SKIP.has(e.name.toLowerCase())) continue;
        if (BRAND_DIR.test(e.name)) found.brand_dirs.push(rel);
        const kind = CAST[e.name.toLowerCase()];
        if (kind) {
          const items = listDir(abs).filter((s) => s.isDirectory() && !s.name.startsWith('.'))
            .map((s) => ({ slug: s.name, images: listDir(path.join(abs, s.name)).filter((f) => f.isFile() && IMAGE.test(f.name)).length }))
            .filter((s) => s.images > 0);
          if (items.length) cast.push({ kind, dir: rel, items });
        }
        if (depth < MAX_DEPTH) walk(abs, depth + 1);
        continue;
      }
      if (!e.isFile()) continue;
      if (DESIGN_DOC.test(e.name)) found.design_docs.push(rel);
      else if (FAVICON.test(e.name)) found.favicons.push(rel);
      else if (IMAGE.test(e.name) && (LOGO.test(e.name) || /(^|\/)logos?\//i.test(rel))) found.logos.push(rel);
      else if (FONT.test(e.name)) found.fonts.push(rel);
      if (/^tailwind\.config\.(js|cjs|mjs|ts)$/.test(e.name) || /\.(css|scss)$/i.test(e.name)) colourFiles.push(rel);
    }
  };
  walk(root, 0);
  for (const k of Object.keys(found)) if (k !== 'cast') found[k] = found[k].sort().slice(0, MAX_LIST);
  found.cast = cast;
  const legacyCfg = readJson(path.join(root, 'engine.json'));
  const existing = readJson(path.join(root, 'output-engine', 'workspace.json'));
  const { name, from } = projectName(root);
  return {
    project: { root, name, name_from: from, suggested_id: orgIdentity(root).id },
    ...found,
    colors: colours(root, colourFiles),
    existing_org: existing && { name: existing.name ?? null, slug: existing.slug ?? null, brand_sources: existing.brand_sources ?? [] },
    legacy_project: legacyCfg && { slug: legacyCfg.slug ?? null, name: legacyCfg.name ?? null },
    truncated: entries > MAX_ENTRIES,
  };
}

function readRegistry() {
  if (!fs.existsSync(REGISTRY)) return [];
  const list = readJson(REGISTRY);
  if (!Array.isArray(list))
    throw new Error(`${REGISTRY} is not a JSON list; fix or remove it by hand (nothing was changed)`);
  return list;
}

function writeAtomic(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
}

function add(root, { name, sources }) {
  // check everything before writing anything
  const clean = sources.map((s) => {
    const abs = path.resolve(root, s);
    const rel = path.relative(root, abs);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) throw new Error(`source must be inside the project: ${s}`);
    if (!fs.existsSync(abs)) throw new Error(`source not found: ${s}`);
    return posix(rel);
  });
  const list = readRegistry();
  const known = list.some((w) => typeof w?.path === 'string' && path.resolve(w.path) === root);
  const { meta, name: orgName, id } = orgIdentity(root, name);
  if (!known) {
    if (fs.existsSync(path.join(ORG_ROOT, id)))
      throw new Error(`an org named "${id}" already exists in ${ORG_ROOT}; pass --name to pick another name`);
    const taken = list.find((w) => typeof w?.path === 'string' && path.resolve(w.path) !== root &&
      orgIdentity(path.resolve(w.path)).id === id);
    if (taken) throw new Error(`"${id}" is already the org for ${taken.path}; pass --name to pick another name`);
  }

  const dir = path.join(root, 'output-engine');
  for (const d of ['brand-kit', 'cast/characters', 'cast/props', 'cast/settings', 'projects'])
    fs.mkdirSync(path.join(dir, d), { recursive: true });
  const gitignore = path.join(dir, '.gitignore');
  if (!fs.existsSync(gitignore))
    fs.writeFileSync(gitignore, '# generated media and run logs stay out of git\nprojects/*/generated/\nprojects/*/jobs/*/runs/\n');
  const metaFile = path.join(dir, 'workspace.json');
  const created = !meta;
  const legacy = readJson(path.join(root, 'engine.json'));
  const next = meta ? { ...meta } : { name: orgName, slug: id, created: new Date().toISOString(), brand_sources: [] };
  next.brand_sources = [...new Set([...(Array.isArray(next.brand_sources) ? next.brand_sources : []), ...clean])];
  if (legacy && !(next.legacy_projects || []).some((p) => p.path === '.'))
    next.legacy_projects = [...(next.legacy_projects || []), { path: '.', slug: legacy.slug ?? slugify(legacy.name || 'project') }];
  if (created || JSON.stringify(next) !== JSON.stringify(meta)) writeAtomic(metaFile, JSON.stringify(next, null, 2) + '\n');
  if (!known) writeAtomic(REGISTRY, JSON.stringify([...list, { path: root }], null, 2) + '\n');
  return { id, name: next.name, path: dir, project: root, created, registered: !known, registry: REGISTRY,
    brand_sources: next.brand_sources, ...next.legacy_projects && { legacy_projects: next.legacy_projects } };
}

main(async () => {
  const { positionals, values } = parseArgs({ allowPositionals: true, options: {
    dir: { type: 'string' }, name: { type: 'string' }, source: { type: 'string', multiple: true } } });
  const root = findRoot(values.dir || process.cwd());
  const cmd = positionals[0];
  if (cmd === 'scan') return print(scan(root));
  if (cmd === 'add') return print(add(root, { name: values.name, sources: values.source || [] }));
  throw new Error('usage: org.mjs scan|add [--dir <path>] [--name <name>] [--source <path>]...');
}, 'org');
