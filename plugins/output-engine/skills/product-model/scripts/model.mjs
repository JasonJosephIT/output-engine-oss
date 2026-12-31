#!/usr/bin/env node
// Product 3D model builder via Sculta CLI. Dependency-free, Node 22.
// Prints JSON on stdout (raw text for `spec`); one-line error on stderr on failure.
// Exit codes: 0 = ok, 1 = usage/build/dimension error, 2 = sculta unreachable, 3 = strict manifold failure.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { fail, print, writeJson } from '../../../lib/common.mjs';

const USAGE = 'usage: model.mjs status [--sculta <path>]'
  + ' | model.mjs build <script.sculta> --out <file.glb> [--preview <file.png>] [--view <view>] [--size <px>]'
  + ' [--blueprint <file.svg>] [--unit <unit>] [--dimensions <WxDxH unit>] [--tolerance <frac>] [--sculta <path>]'
  + ' | model.mjs lint <script.sculta> [--unit <unit>] [--sculta <path>]'
  + ' | model.mjs spec [deform|curves|uv|remesh|scene] [--dialect pipe|compact] [--gbnf] [--sculta <path>]';

const UNIT_TO_MM = { um: 0.001, mm: 1, cm: 10, m: 1000, in: 25.4, ft: 304.8 };
const VIEWS = ['quad', 'front', 'back', 'right', 'left', 'top', 'iso'];
const TOPICS = ['deform', 'curves', 'uv', 'remesh', 'scene'];

export function findSculta(flag) {
  if (flag) return flag;
  if (process.env.SCULTA) return process.env.SCULTA;
  return process.platform === 'win32' ? 'sculta.cmd' : 'sculta';
}

export function stripBom(text) {
  return String(text).replace(/^\uFEFF/, '');
}

// Detect explicit units("...") in Sculta-Pipe or `units ...` in compact dialect; defaults to 'm'.
export function detectUnit(source, explicitUnit) {
  if (explicitUnit) return explicitUnit;
  const m = source.match(/^\s*units\s*\(\s*["'](um|mm|cm|m|in|ft)["']\s*\)/m)
    || source.match(/^\s*units\s+(um|mm|cm|m|in|ft)\b/m);
  return m ? m[1] : 'm';
}

// Parse product.md dimensions strings such as "66x66x210 mm", "20 x 30 x 7 cm", "0.066×0.066×0.21 m", "3x3x8 in".
// Returns [x, y, z] in mm, or null when unparseable.
export function parseDimensions(raw) {
  if (typeof raw !== 'string') return null;
  const s = raw.trim().toLowerCase();
  const m = s.match(/^(\d+(?:\.\d+)?)\s*[x×*]\s*(\d+(?:\.\d+)?)\s*[x×*]\s*(\d+(?:\.\d+)?)\s*(um|mm|cm|m|in|ft)?$/);
  if (!m) return null;
  const unit = m[4] || 'mm';
  const k = UNIT_TO_MM[unit];
  if (!k) return null;
  const nums = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (nums.some((n) => !Number.isFinite(n) || n <= 0)) return null;
  return nums.map((n) => Math.round(n * k * 1000) / 1000);
}

// Compute overall scene bounding box across exported parts in model units.
export function assemblyBbox(parts) {
  const vals = Object.values(parts || {});
  if (!vals.length) return null;
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const p of vals) {
    if (!Array.isArray(p?.bbox_min) || !Array.isArray(p?.bbox_max)) continue;
    for (let i = 0; i < 3; i++) {
      min[i] = Math.min(min[i], p.bbox_min[i]);
      max[i] = Math.max(max[i], p.bbox_max[i]);
    }
  }
  if (!Number.isFinite(min[0])) return null;
  const round3 = (n) => Math.round(n * 1000) / 1000;
  return {
    min: min.map(round3),
    max: max.map(round3),
    size: [0, 1, 2].map((i) => round3(max[i] - min[i])),
  };
}

// Compare actual assembly size (mm) against expected dimensions (mm), sorted ascending so W/D/H axis
// order in product.md (e.g. "20x30x7 cm" vs [200, 70, 300]) never causes false failures.
export function checkDimensions(actualMm, expectedMm, tolerance = 0.02) {
  const a = [...actualMm].sort((x, y) => x - y);
  const e = [...expectedMm].sort((x, y) => x - y);
  const rels = a.map((v, i) => Math.abs(v - e[i]) / e[i]);
  const maxRel = Math.round(Math.max(...rels) * 1e4) / 1e4;
  return {
    ok: maxRel <= tolerance,
    expected_mm: expectedMm,
    actual_mm: actualMm,
    max_rel_error: maxRel,
    tolerance,
  };
}

// Resolve npm's Windows .cmd shim directly to its target .mjs/.js script so spawnSync never needs shell: true.
function resolveWindowsShim(bin) {
  if (process.platform !== 'win32' || !/\.(cmd|bat)$/i.test(bin)) return null;
  let full = bin;
  if (!path.isAbsolute(full)) {
    const dirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
    full = dirs.map((d) => path.join(d, bin)).find((p) => fs.existsSync(p)) || '';
  }
  if (!full || !fs.existsSync(full)) return null;
  try {
    const body = fs.readFileSync(full, 'utf8');
    const m = body.match(/%dp0%[\\/]([^"\r\n]+\.(?:m?js))/i);
    if (m) {
      const target = path.join(path.dirname(full), m[1]);
      if (fs.existsSync(target)) return target;
    }
  } catch {}
  return null;
}

// Run sculta synchronously; supports JS/MJS test fakes and Windows npm shims directly via node without shell: true.
export function runSculta(bin, args, { input } = {}) {
  const shimTarget = resolveWindowsShim(bin);
  const script = shimTarget || (/\.(m?js)$/i.test(bin) ? bin : null);
  const cmd = script ? process.execPath : bin;
  const argv = script ? [script, ...args] : args;
  return spawnSync(cmd, argv, {
    encoding: 'utf8',
    input,
    timeout: 60_000,
    maxBuffer: 16 * 1024 * 1024,
  });
}

export function status(bin) {
  const ver = runSculta(bin, ['--version']);
  if (ver.error || ver.status !== 0) {
    const reason = ver.error?.message || ver.stderr?.trim() || `exit ${ver.status}`;
    return { ok: false, bin, error: `sculta is not reachable (${bin}): ${reason}` };
  }
  const versionLine = (ver.stdout || '').trim().split(/\r?\n/)[0] || '';
  const version = versionLine.replace(/^sculta\s+/i, '').trim() || versionLine;
  const help = runSculta(bin, ['--help']);
  const helpText = `${help.stdout || ''}\n${help.stderr || ''}`;
  const isWasm = /\(WASM\)/i.test(helpText);
  const runtime = isWasm ? 'wasm' : 'native';
  return {
    ok: true,
    bin,
    version,
    runtime,
    load_supported: runtime === 'native',
  };
}

function parseJsonOutput(raw, label) {
  const s = (raw || '').trim();
  if (!s) throw new Error(`${label}: empty output from sculta`);
  try { return JSON.parse(s); } catch (e) {
    throw new Error(`${label}: invalid JSON from sculta: ${e.message}`);
  }
}

export function lint(bin, scriptPath, { unit } = {}) {
  if (!fs.existsSync(scriptPath)) throw new Error(`script not found: ${scriptPath}`);
  const source = stripBom(fs.readFileSync(scriptPath, 'utf8'));
  const args = ['lint', '--strict', '--json'];
  if (unit) args.push('--unit', unit);
  args.push('-');
  const r = runSculta(bin, args, { input: source });
  if (r.error) throw Object.assign(new Error(`sculta is not reachable (${bin}): ${r.error.message}`), { exitCode: 2 });
  if (r.status !== 0) {
    const msg = (r.stderr || r.stdout || `exit ${r.status}`).trim();
    throw Object.assign(new Error(msg), { exitCode: r.status === 3 ? 3 : 1 });
  }
  return { ok: true, ...parseJsonOutput(r.stdout, 'lint') };
}

export function build(bin, scriptPath, opts = {}) {
  const { out, preview, view = 'quad', size = 512, blueprint, unit, dimensions, tolerance = 0.02 } = opts;
  if (!scriptPath) throw new Error('missing <script.sculta>');
  if (!out) throw new Error('--out <file.glb> is required');
  if (!fs.existsSync(scriptPath)) throw new Error(`script not found: ${scriptPath}`);
  if (!VIEWS.includes(view)) throw new Error(`--view must be one of ${VIEWS.join(', ')}`);
  if (unit && !Object.hasOwn(UNIT_TO_MM, unit)) throw new Error(`--unit must be one of ${Object.keys(UNIT_TO_MM).join(', ')}`);
  const expectedMm = dimensions ? parseDimensions(dimensions) : null;
  if (dimensions && !expectedMm) throw new Error(`invalid --dimensions "${dimensions}" (expected e.g. "66x66x210 mm")`);

  const source = stripBom(fs.readFileSync(scriptPath, 'utf8'));
  const resolvedUnit = detectUnit(source, unit);
  const outAbs = path.resolve(out);
  fs.mkdirSync(path.dirname(outAbs), { recursive: true });
  const previewAbs = preview ? path.resolve(preview) : null;
  if (previewAbs) fs.mkdirSync(path.dirname(previewAbs), { recursive: true });
  const blueprintAbs = blueprint ? path.resolve(blueprint) : null;
  if (blueprintAbs) fs.mkdirSync(path.dirname(blueprintAbs), { recursive: true });

  const args = ['eval', '--strict', '--critique', '--scene', '--json', '--out', outAbs];
  if (unit) args.push('--unit', unit);
  if (previewAbs) args.push('--render', previewAbs, '--view', view, '--size', String(size));
  if (blueprintAbs) args.push('--draw', blueprintAbs);
  args.push('-');

  const r = runSculta(bin, args, { input: source });
  if (r.error) throw Object.assign(new Error(`sculta is not reachable (${bin}): ${r.error.message}`), { exitCode: 2 });
  if (r.status !== 0) {
    fs.rmSync(outAbs, { force: true });
    const msg = (r.stderr || r.stdout || `sculta eval failed with exit ${r.status}`).trim();
    throw Object.assign(new Error(msg), { exitCode: r.status === 3 ? 3 : 1 });
  }

  const data = parseJsonOutput(r.stdout, 'eval');
  if (!data.ok || !data.parts || !Object.keys(data.parts).length) {
    fs.rmSync(outAbs, { force: true });
    throw new Error('sculta eval produced no exported parts');
  }

  // Enforce strict manifold invariants on every exported part.
  const broken = [];
  for (const [name, p] of Object.entries(data.parts)) {
    if (!p.watertight || p.non_manifold_edges > 0 || p.non_manifold_verts > 0 || p.boundary_edges > 0) {
      broken.push(`${name} (WT=${p.watertight ? 'ok' : 'FAIL'} NM=${p.non_manifold_edges} B=${p.boundary_edges})`);
    }
  }
  if (broken.length) {
    fs.rmSync(outAbs, { force: true });
    throw Object.assign(new Error(`strict manifold check failed: ${broken.join(', ')}`), { exitCode: 3 });
  }

  const bbox = assemblyBbox(data.parts);
  const scaleToMm = UNIT_TO_MM[resolvedUnit] ?? 1000;
  const round3 = (n) => Math.round(n * 1000) / 1000;
  const sizeMm = bbox ? bbox.size.map((v) => round3(v * scaleToMm)) : null;
  const bboxMm = bbox ? {
    min: bbox.min.map((v) => round3(v * scaleToMm)),
    max: bbox.max.map((v) => round3(v * scaleToMm)),
  } : null;

  let dimCheck = null;
  if (expectedMm && sizeMm) {
    dimCheck = checkDimensions(sizeMm, expectedMm, tolerance);
    if (!dimCheck.ok) {
      fs.rmSync(outAbs, { force: true });
      throw new Error(
        `dimensions mismatch: got [${sizeMm.join(' x ')}] mm vs expected [${expectedMm.join(' x ')}] mm `
        + `(max error ${(dimCheck.max_rel_error * 100).toFixed(1)}% > ${(tolerance * 100).toFixed(1)}%)`
      );
    }
  }

  // Keep a BOM-free copy of the parametric .sculta source beside the exported model.
  const sourceDest = path.join(path.dirname(outAbs), `${path.parse(outAbs).name}.sculta`);
  if (path.resolve(scriptPath) !== path.resolve(sourceDest)) {
    fs.writeFileSync(sourceDest, source, 'utf8');
  }

  const st = status(bin);
  const manifest = {
    ok: true,
    tool: 'sculta',
    version: st.ok ? st.version : null,
    runtime: st.ok ? st.runtime : null,
    model: outAbs,
    source: sourceDest,
    ...(previewAbs && { preview: previewAbs }),
    ...(blueprintAbs && { blueprint: blueprintAbs }),
    unit: resolvedUnit,
    elapsed_ms: data.elapsed_ms ?? null,
    size_mm: sizeMm,
    bbox_mm: bboxMm,
    parts: Object.fromEntries(Object.entries(data.parts).map(([k, p]) => [k, {
      verts: p.verts,
      faces: p.faces,
      watertight: p.watertight,
      non_manifold_edges: p.non_manifold_edges,
      boundary_edges: p.boundary_edges,
      size: p.size,
      bbox_min: p.bbox_min,
      bbox_max: p.bbox_max,
    }])),
    warnings: data.warnings ?? [],
    lint: data.lint ?? null,
    ...(dimCheck && { dimensions_check: dimCheck }),
    created: new Date().toISOString(),
  };

  writeJson(path.join(path.dirname(outAbs), 'model.json'), manifest);
  return manifest;
}

function cli() {
  const [cmd, ...rest] = process.argv.slice(2);
  if (!cmd || cmd === '-h' || cmd === '--help') {
    process.stdout.write(USAGE + '\n');
    return;
  }

  if (cmd === 'status') {
    const { values } = parseArgs({ args: rest, options: { sculta: { type: 'string' } } });
    const res = status(findSculta(values.sculta));
    if (!res.ok) fail(res.error, 2);
    print(res);
    return;
  }

  if (cmd === 'spec') {
    const { values, positionals } = parseArgs({
      args: rest,
      allowPositionals: true,
      options: {
        dialect: { type: 'string' },
        gbnf: { type: 'boolean', default: false },
        sculta: { type: 'string' },
      },
    });
    const topic = positionals[0];
    if (topic && !TOPICS.includes(topic)) fail(`spec topic must be one of ${TOPICS.join(', ')}`);
    const args = ['spec'];
    if (topic) args.push('--topic', topic);
    if (values.dialect) args.push('--dialect', values.dialect);
    if (values.gbnf) args.push('--gbnf');
    const r = runSculta(findSculta(values.sculta), args);
    if (r.error) fail(`sculta is not reachable: ${r.error.message}`, 2);
    if (r.status !== 0) fail((r.stderr || r.stdout || `exit ${r.status}`).trim(), 1);
    process.stdout.write(r.stdout);
    return;
  }

  if (cmd === 'lint') {
    const { values, positionals } = parseArgs({
      args: rest,
      allowPositionals: true,
      options: { unit: { type: 'string' }, sculta: { type: 'string' } },
    });
    if (!positionals[0]) fail('lint requires <script.sculta>');
    try {
      print(lint(findSculta(values.sculta), positionals[0], { unit: values.unit }));
    } catch (e) {
      fail(e.message, e.exitCode || 1);
    }
    return;
  }

  if (cmd === 'build') {
    const { values, positionals } = parseArgs({
      args: rest,
      allowPositionals: true,
      options: {
        out: { type: 'string', short: 'o' },
        preview: { type: 'string' },
        view: { type: 'string' },
        size: { type: 'string' },
        blueprint: { type: 'string' },
        unit: { type: 'string', short: 'u' },
        dimensions: { type: 'string' },
        tolerance: { type: 'string' },
        sculta: { type: 'string' },
      },
    });
    const tol = values.tolerance !== undefined ? Number(values.tolerance) : 0.02;
    const sz = values.size !== undefined ? Number(values.size) : 512;
    if (!Number.isFinite(tol) || tol < 0 || tol > 1) fail('--tolerance must be a number in 0..1');
    if (!Number.isInteger(sz) || sz < 64 || sz > 4096) fail('--size must be an integer 64..4096');
    try {
      const res = build(findSculta(values.sculta), positionals[0], {
        out: values.out,
        preview: values.preview,
        view: values.view,
        size: sz,
        blueprint: values.blueprint,
        unit: values.unit,
        dimensions: values.dimensions,
        tolerance: tol,
      });
      print(res);
    } catch (e) {
      fail(e.message, e.exitCode || 1);
    }
    return;
  }

  fail(USAGE, 1);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  cli();
}
