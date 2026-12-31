#!/usr/bin/env node
// NodeTool bridge: drives a local NodeTool server over its REST API (engine.json nodetool_url).
// Prints JSON on stdout; one-line error on stderr. Uses no keys: provider keys live in NodeTool.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { parseArgs } from 'node:util';
import {
  main, fail, print, request, findEngine, saveEngine, HttpError, Unreachable,
  stamp, slugify, uniquePath, extForType, writeSidecar,
} from '../../../lib/common.mjs';

const USAGE = 'usage: nodetool.mjs health | workflows | workflow <id> [--full] | examples | '
  + 'import-example <package> <name> | run <id> --params <json-file> [--out <dir>] [--slug <slug>] [--record <path>] [--timeout <s>]';

let args;
try {
  args = parseArgs({
    allowPositionals: true,
    options: {
      params: { type: 'string' }, out: { type: 'string' }, slug: { type: 'string' },
      record: { type: 'string' }, timeout: { type: 'string' }, full: { type: 'boolean' },
    },
  });
} catch (e) { fail(`${e.message}. ${USAGE}`); }
const { values: o, positionals: [cmd, ...rest] } = args;

const eng = findEngine();
const base = (eng.cfg.nodetool_url || 'http://127.0.0.1:7777').replace(/\/+$/, '');
const api = (route, opts) => request(base, route, opts);
const enc = encodeURIComponent;
const listOf = (r) => (Array.isArray(r) ? r : r.workflows || []);

const isInput = (n) => /(^|\.)input\./i.test(n.type || '') || /Input$/.test(n.type || '');
const isOutput = (n) => /(^|\.)output\./i.test(n.type || '') || /Output$/.test(n.type || '');

function modelsOf(wf) {
  const found = new Set();
  for (const n of wf?.graph?.nodes || []) {
    const m = n.data?.model;
    if (typeof m === 'string' && m) found.add(m);
    else if (m && typeof m === 'object' && (m.id || m.name)) found.add([m.provider, m.id || m.name].filter(Boolean).join('/'));
  }
  return [...found];
}

function summarize(wf) {
  const nodes = wf.graph?.nodes || [];
  return {
    id: wf.id,
    name: wf.name,
    description: wf.description || '',
    inputs: nodes.filter(isInput).map((n) => ({
      name: n.data?.name ?? n.id, type: n.type, default: n.data?.value ?? null,
      ...(n.data?.description ? { description: n.data.description } : {}),
    })),
    outputs: nodes.filter(isOutput).map((n) => ({ name: n.data?.name ?? n.id, type: n.type })),
    models: modelsOf(wf),
    ...(wf.input_schema ? { input_schema: wf.input_schema } : {}),
  };
}

const promptOf = (params) => {
  const hit = Object.entries(params).find(([k, v]) => typeof v === 'string' && /prompt|text/i.test(k));
  return hit ? hit[1] : null;
};

const isAsset = (v) => v && typeof v === 'object' && !Array.isArray(v) && (v.uri || v.data);

// Bytes of an asset output: inline data, a data:/file: uri, or a download from NodeTool or a URL.
async function assetBytes(v) {
  if (typeof v.data === 'string' && v.data) return { buf: Buffer.from(v.data.replace(/^data:[^,]*,/, ''), 'base64') };
  if (Array.isArray(v.data)) return { buf: Buffer.from(v.data) };
  const uri = String(v.uri);
  if (uri.startsWith('data:')) return { buf: Buffer.from(uri.slice(uri.indexOf(',') + 1), 'base64'), type: uri.slice(5).split(/[;,]/)[0] };
  if (uri.startsWith('file://')) return { buf: fs.readFileSync(new URL(uri)) };
  const target = /^https?:/.test(uri) ? uri
    : uri.startsWith('/') ? uri
    : `/api/storage/${uri.replace(/^[a-z]+:\/\//, '')}`;
  const r = await api(target, { raw: true, timeoutMs: 600_000 });
  if (r.status !== 200) throw new HttpError(`download of output ${uri} -> HTTP ${r.status}`, r.status);
  return { buf: r.buf, type: r.type };
}

// NodeTool hands image outputs back as raw RGBA bytes under a .png name; wrap them in a real PNG.
const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
function rawRgbaSize(v, buf) {
  const w = Number(v.width), h = Number(v.height);
  if (!(w > 0 && h > 0) || buf.length !== w * h * 4) return null;
  return v.mimeType === 'image/x-raw-rgba' || !buf.subarray(0, 8).equals(PNG_SIG) ? { w, h } : null;
}
function rgbaToPng(buf, w, h) {
  const chunk = (type, data) => {
    const td = Buffer.concat([Buffer.from(type), data]);
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6; // 8-bit RGBA
  const rows = Buffer.alloc(h * (w * 4 + 1)); // each row: filter byte 0, then pixels
  for (let y = 0; y < h; y++) buf.copy(rows, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4);
  return Buffer.concat([PNG_SIG, chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}

const KIND_EXT = { image: 'png', video: 'mp4', audio: 'mp3', text: 'txt', document: 'pdf' };
function extOf(v, type) {
  const fromUri = path.extname(new URL(String(v.uri || 'x:/x'), 'http://x').pathname).slice(1).toLowerCase();
  if (/^[a-z0-9]{2,5}$/.test(fromUri)) return fromUri;
  if (type && extForType(type) !== 'bin') return extForType(type);
  return KIND_EXT[v.type] || 'bin';
}

const commands = {
  async health() {
    const r = await api('/health', { raw: true, timeoutMs: 5000 });
    let body = {};
    try { body = JSON.parse(r.buf.toString('utf8')); } catch {}
    let version = null;
    try { version = (await api('/api/health', { timeoutMs: 5000 })).version ?? null; } catch (e) { if (e instanceof Unreachable) throw e; }
    print({ url: base, ok: r.status === 200, http: r.status, status: body.status ?? null, version });
  },

  async workflows() {
    const list = listOf(await api('/api/workflows'));
    print({ count: list.length, workflows: list.map(({ id, name, description, tags }) => ({ id, name, description, tags })) });
  },

  async workflow(id) {
    if (!id) fail(USAGE);
    const wf = await api(`/api/workflows/${enc(id)}`);
    print(o.full ? wf : summarize(wf));
  },

  async examples() {
    const list = listOf(await api('/api/workflows/examples'));
    print({
      count: list.length,
      examples: list.map(({ package_name, name, id, description, tags }) => ({ package_name, name, id, description, tags })),
    });
  },

  async 'import-example'(pkg, name) {
    if (!pkg || !name) fail(USAGE);
    const known = eng.cfg.nodetool_workflows?.[name];
    if (known) {
      try {
        const wf = await api(`/api/workflows/${enc(known)}`);
        return print({ ...summarize(wf), reused: true });
      } catch (e) { if (e.status !== 404) throw e; }
    }
    const ex = await api(`/api/workflows/examples/${enc(pkg)}/${enc(name)}`);
    const { id, created_at, updated_at, user_id, ...body } = ex;
    const made = await api('/api/workflows', { method: 'POST', json: { ...body, name: ex.name || name, access: 'private' } });
    if (!made.id) throw new Error(`NodeTool did not return an id for the imported workflow ${name}`);
    eng.cfg.nodetool_workflows = { ...(eng.cfg.nodetool_workflows || {}), [name]: made.id };
    saveEngine(eng);
    print({ ...summarize({ ...ex, ...made }), reused: false, recorded_in: eng.file });
  },

  async run(id) {
    if (!id || !o.params) fail(USAGE);
    let params;
    try { params = JSON.parse(fs.readFileSync(o.params, 'utf8')); } catch (e) { fail(`cannot read params JSON ${o.params}: ${e.message}`); }
    let wf = null;
    try { wf = await api(`/api/workflows/${enc(id)}`); } catch (e) { if (e instanceof Unreachable) throw e; }
    const res = await api(`/api/workflows/${enc(id)}/run`, {
      method: 'POST', json: { params }, timeoutMs: (Number(o.timeout) || 1800) * 1000,
    });
    if (res.error || /fail|error|cancel/i.test(res.status || '')) {
      print({ job_id: res.job_id ?? null, workflow_id: id, status: res.status ?? 'failed', error: res.error ?? null });
      process.exit(1);
    }

    const outDir = path.resolve(o.out || path.join(eng.root, 'generated', 'nodetool'));
    const prefix = `${stamp()}-${slugify(o.slug || wf?.name || id)}`;
    const models = modelsOf(wf);
    const meta = (node, extra = {}) => ({
      tool: 'nodetool',
      model: models.join(', ') || params.model || null,
      prompt: promptOf(params),
      inputs: params,
      source_ids: { workflow_id: id, workflow_name: wf?.name ?? null, job_id: res.job_id ?? null, node, ...extra },
      cost_if_known: res.cost ?? null,
      engine_record: o.record || null,
    });

    const files = [];
    const values = {};
    for (const [node, value] of Object.entries(res.outputs || {})) {
      const items = Array.isArray(value) && value.some(isAsset) ? value : [value];
      for (const v of items) {
        if (isAsset(v)) {
          let { buf, type } = await assetBytes(v);
          const extra = v.asset_id ? { asset_id: v.asset_id } : {};
          const size = rawRgbaSize(v, buf);
          if (size) {
            buf = rgbaToPng(buf, size.w, size.h);
            type = 'image/png';
            extra.converted = `raw RGBA ${size.w}x${size.h} -> PNG`;
          }
          const file = uniquePath(outDir, prefix, size ? 'png' : extOf(v, type));
          fs.writeFileSync(file, buf);
          files.push({ node, path: file, sidecar: writeSidecar(file, meta(node, extra)) });
        } else if (typeof v === 'string' && v) {
          const file = uniquePath(outDir, prefix, 'txt');
          fs.writeFileSync(file, v);
          files.push({ node, path: file, sidecar: writeSidecar(file, meta(node)) });
        } else {
          values[node] = v;
        }
      }
    }
    print({ job_id: res.job_id ?? null, workflow_id: id, status: res.status ?? 'completed', files, values });
  },
};

if (!commands[cmd]) fail(USAGE);
main(() => commands[cmd](...rest), 'NodeTool',
  'Open NodeTool (open -a Nodetool) or run `nodetool serve`, then retry.');
