#!/usr/bin/env node
// Mechanical QA for a brand kit's DESIGN.md, and for the campaign and product guides built on it.
//   node brand-qa.mjs <file> [--kind brand|campaign|product] [--design <DESIGN.md>] [--foreign "Brand A,Brand B"]
// A campaign or product guide's DESIGN.md comes from --design or its `design:` frontmatter
// (relative to the guide). Prints {ok, errors, warnings, contrast}; exit 1 on errors, 2 if the file can't be read.
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { fail, print } from '../../../lib/common.mjs';

const REQUIRED = {
  brand: ['Identity', 'Story', 'Guiding principles', 'Brand assets', 'Voice and tone', 'Messaging', 'Common descriptors', 'Logo',
    'Colours', 'Typography', 'Imagery style', 'References', 'Legal', 'Never', 'Folders'],
  campaign: ['Campaign on a page', 'Inherits', 'Break register', 'Idea and system', 'Messaging', 'Visual layer', 'Products',
    'Partners', 'Executions', 'Claims', 'Measurement', 'Approvals'],
  product: ['Range on a page', 'Products', 'Inherits', 'Break register', 'Naming', 'Brand block and lockups', 'Packaging',
    'Variant system', 'Voice and messaging', 'Imagery', 'Label and claims', 'Files'],
};
const NEED = { body: 4.5, large: 3, graphic: 3 };
// Misspellings found in the 50 audited real guides, plus close cousins.
const MISSPELT = { typeography: 'typography', typograpy: 'typography', pallete: 'palette', palete: 'palette',
  pallette: 'palette', colur: 'colour', guidlines: 'guidelines', guidline: 'guideline', nuetraface: 'Neutraface',
  accesible: 'accessible', seperate: 'separate', primery: 'primary', secondry: 'secondary', minumum: 'minimum' };
const FREE = /\b(ofl|free|apache|open|system)\b/i;

const { values: opts, positionals } = parseArgs({ allowPositionals: true, options: {
  foreign: { type: 'string', default: '' }, kind: { type: 'string', default: 'brand' }, design: { type: 'string' } } });
if (!REQUIRED[opts.kind]) fail(`--kind must be brand, campaign or product, not ${opts.kind}`);
const file = positionals[0];
let raw;
try { raw = fs.readFileSync(file, 'utf8'); } catch { fail(`cannot read ${file ?? '(no file given)'}`, 2); }

// Frontmatter (flat key: value) and ## sections of a markdown file.
function parse(source) {
  const md = source.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n'); // a Windows checkout has CRLF
  const front = {};
  const fm = md.match(/^---\n([\s\S]*?)\n---\n/);
  for (const line of fm ? fm[1].split('\n') : []) {
    const m = line.match(/^(\w+):\s*(.*)$/);
    if (m) front[m[1]] = m[2].trim();
  }
  const text = fm ? md.slice(fm[0].length) : md;
  const sections = {};
  for (const part of text.split(/^## /m).slice(1)) {
    const nl = part.indexOf('\n');
    sections[part.slice(0, nl).trim()] = part.slice(nl + 1);
  }
  return { front, text, sections };
}
const { front, text, sections } = parse(raw);

const errors = [];
const warnings = [];
const contrast = [];

// Markdown tables in a block of text, as arrays of {lowercased header: cell}.
function tables(block) {
  const out = [];
  let rows = [];
  for (const line of [...block.split('\n'), '']) {
    if (line.trim().startsWith('|')) { rows.push(line.trim().slice(1, -1).split('|').map((c) => c.trim())); continue; }
    if (rows.length > 2) {
      const head = rows[0].map((h) => h.toLowerCase());
      out.push(rows.slice(2).map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] ?? '']))));
    }
    rows = [];
  }
  return out;
}

for (const name of REQUIRED[opts.kind]) {
  const body = sections[name];
  if (body === undefined) { errors.push(`missing section: ${name}`); continue; }
  const src = body.match(/^Source:(.*)$/m);
  if (name !== 'Folders' && !src) errors.push(`${name}: no Source line`);
  else if (src && /^\s*(TBD)?\s*$/.test(src[1])) warnings.push(`${name}: source TBD`);
  const tbd = (body.match(/\bTBD\b/g) || []).length;
  if (tbd) warnings.push(`${name}: ${tbd} TBD`);
}

// Colours: HEX and RGB agree, no copy-pasted swatches.
const colours = new Map();
for (const row of tables(text).filter((t) => 'hex' in t[0]).flat()) {
  const name = row.name;
  const hex = row.hex.replace(/^#?/, '#').toUpperCase();
  if (!/^#[0-9A-F]{6}$/.test(hex)) { (/TBD|BLOCKER/.test(row.hex) ? warnings : errors).push(`Colours: ${name}: HEX "${row.hex}" is not a value`); continue; }
  const rgb = hex.match(/[0-9A-F]{2}/g).map((h) => parseInt(h, 16));
  if (/^\d+\/\d+\/\d+$/.test(row.rgb) && row.rgb !== rgb.join('/')) {
    errors.push(`Colours: ${name}: HEX ${hex} is ${rgb.join('/')} but RGB ${row.rgb}`);
  }
  const same = [...colours].find(([, c]) => c.hex === hex);
  if (same) errors.push(`Colours: ${name} has the same value as ${same[0]} (${hex})`);
  colours.set(name, { hex, rgb });
}

// WCAG 2.x contrast for every recommended pairing.
const lum = (rgb) => {
  const [r, g, b] = rgb.map((v) => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const pairs = tables(text).filter((t) => 'background' in t[0]).flat();
if (!pairs.length && colours.size) errors.push('Colours: no Accessible pairings table');
for (const { text: fg, background: bg, use } of pairs) {
  const a = colours.get(fg);
  const b = colours.get(bg);
  for (const [n, c] of [[fg, a], [bg, b]]) if (!c) errors.push(`Accessible pairings: ${n} is not in the colour table`);
  if (!a || !b) continue;
  const [hi, lo] = [lum(a.rgb), lum(b.rgb)].sort((x, y) => y - x);
  const ratio = (hi + 0.05) / (lo + 0.05);
  const need = NEED[use] ?? NEED.body;
  const pass = ratio >= need;
  contrast.push({ text: fg, background: bg, use, ratio: Math.round(ratio * 100) / 100, pass });
  if (!pass) errors.push(`Contrast: ${fg} on ${bg} is ${ratio.toFixed(2)}:1, below ${need}:1 for ${use}`);
}

// Principles are the base guides inherit; each must say when breaking it is deliberate.
for (const row of tables(sections['Guiding principles'] ?? '').flat()) {
  if (row.principle && !row['when breaking it makes sense']) warnings.push(`Guiding principles: ${row.principle}: no "when breaking it makes sense"`);
}

// An asset may bend in a campaign or product guide only if it is famous and unique.
const yes = (v) => /^yes$/i.test(v ?? '');
for (const row of tables(sections['Brand assets'] ?? '').flat()) {
  if (yes(row['may bend']) && !(yes(row.famous) && yes(row.unique))) {
    errors.push(`Brand assets: ${row.asset} may bend only if it is famous and unique`);
  }
}

// Campaign and product guides: every break names a DESIGN.md principle or a bendable asset.
if (opts.kind !== 'brand') {
  const here = path.dirname(file);
  const designPath = opts.design ?? (front.design && path.resolve(here, front.design));
  let design;
  try { design = parse(fs.readFileSync(designPath, 'utf8')); } catch {
    errors.push(`cannot read DESIGN.md at ${designPath ?? '(set design: in the frontmatter or pass --design)'}`);
  }
  if (design) {
    const principles = tables(design.sections['Guiding principles'] ?? '').flat().map((r) => r.principle?.toLowerCase());
    const assets = new Map(tables(design.sections['Brand assets'] ?? '').flat().map((r) => [r.asset?.toLowerCase(), r]));
    for (const row of tables(sections['Break register'] ?? '').flat()) {
      const name = row.breaks;
      if (!name) continue;
      const asset = assets.get(name.toLowerCase());
      if (asset && !yes(asset['may bend'])) errors.push(`Break register: ${name} is a brand asset that may not bend`);
      else if (!asset && !principles.includes(name.toLowerCase())) {
        errors.push(`Break register: "${name}" names no guiding principle or brand asset in DESIGN.md`);
      }
      for (const col of ['change', 'reason', 'approved by', 'until']) {
        if (!row[col]) errors.push(`Break register: ${name}: no ${col[0].toUpperCase() + col.slice(1)}`);
      }
    }
  }
  if (opts.kind === 'campaign') {
    if (!front.ends) errors.push('no ends: date in the frontmatter; a campaign guide always ends');
    else if (Number.isNaN(Date.parse(front.ends))) errors.push(`ends: "${front.ends}" is not a date`);
    else if (new Date(front.ends) < new Date()) warnings.push(`ends date ${front.ends} has passed`);
  }
  const col = opts.kind === 'product' ? 'entry' : 'product guide';
  for (const row of tables(sections.Products ?? '').flat()) {
    if (row[col] && !fs.existsSync(path.resolve(here, row[col]))) warnings.push(`Products: ${row[col]} does not exist`);
  }
}

// Fonts anywhere in the file: paid or bundled ones need a free fallback.
for (const row of tables(text).filter((t) => 'free fallback' in t[0]).flat()) {
  if (!row.font || row.font === 'TBD') continue;
  if (!row['free fallback'] && !FREE.test(row.licence ?? '')) {
    errors.push(`Typography: ${row.font} (${row.licence || 'licence unknown'}) has no free fallback`);
  }
}

for (const m of new Set(text.match(/\b(lorem|ipsum|TODO|TBC|XXX|FIXME|coming soon)\b/gi) || [])) errors.push(`placeholder text found: ${m}`);
for (const w of new Set(text.match(/[A-Za-z]+/g))) {
  const fix = MISSPELT[w.toLowerCase()];
  if (fix) errors.push(`misspelling: "${w}" should be "${fix}"`);
}
for (const brand of opts.foreign.split(',').map((s) => s.trim()).filter(Boolean)) {
  if (text.toLowerCase().includes(brand.toLowerCase())) errors.push(`other brand's name found: ${brand}`);
}

print({ ok: errors.length === 0, errors, warnings, contrast });
process.exit(errors.length ? 1 : 0);
