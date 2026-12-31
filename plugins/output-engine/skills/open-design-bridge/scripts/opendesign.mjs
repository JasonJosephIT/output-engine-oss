#!/usr/bin/env node
// Open Design bridge: drives the Open Design app's local daemon over its HTTP API. Prints JSON; one-line error on stderr.
// Never calls a DELETE route and never sends provider keys.
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import {
  main, fail, print, redact, request, findEngine, HttpError, Unreachable,
  poll, pollEvery, stamp, slugify, uniquePath, extForType, writeSidecar,
} from '../../../lib/common.mjs';

const USAGE = 'usage: opendesign.mjs health | start | projects | agents | skills | design-systems | '
  + 'create-project --name <n> [--id <id>] [--design-system <id>] [--skill <id>] | '
  + 'run --project <id> --message-file <file> [--skill <id>] [--agent <id>] [--model <m>] [--timeout <s>] [--detach] | '
  + 'run-status --run <id> | '
  + 'files --project <id> | put --project <id> --path <p> --file <local-text-file> | get --project <id> --path <p> [--out <file>] [--record <path>] | '
  + 'export --project <id> --file <p> --format html|pdf|image|pptx [--width <px> --height <px>] [--out <path>] [--record <path>]';

let args;
try {
  const s = { type: 'string' };
  args = parseArgs({
    allowPositionals: true,
    options: {
      name: s, id: s, 'design-system': s, skill: s, project: s, 'message-file': s, agent: s, model: s,
      timeout: s, path: s, out: s, file: s, format: s, record: s, run: s, width: s, height: s, detach: { type: 'boolean' },
    },
  });
} catch (e) { fail(`${e.message}. ${USAGE}`); }
const { values: o, positionals: [cmd] } = args;

const eng = findEngine();
const enc = encodeURIComponent;
const need = (...names) => { for (const n of names) if (!o[n]) fail(`--${n} is required. ${USAGE}`); };

const APP = process.env.OE_OPEN_DESIGN_APP || '/Applications/Open Design.app';
const START = 'Run `opendesign.mjs start` (opens the Open Design app hidden, in the background), then retry.';

// A daemon is whatever answers GET /api/projects with {projects:[...]}.
async function isDaemon(url) {
  try { return Array.isArray((await request(url, '/api/projects', { timeoutMs: 3000 })).projects); } catch { return false; }
}

// The app's daemon (daemon-sidecar.mjs) listens on a random localhost port it records nowhere:
// find it from the process list and that process's listening sockets (macOS ps + lsof, no shell).
function appPorts() {
  const out = (cmd, a) => { try { return execFileSync(cmd, a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return ''; } };
  const pids = out('ps', ['-axo', 'pid=,command=']).split('\n')
    .filter((l) => l.includes('daemon-sidecar.mjs') && l.includes('Open Design'))
    .map((l) => l.trim().split(/\s+/)[0]);
  return pids.flatMap((pid) => [...out('lsof', ['-nP', '-a', '-p', pid, '-iTCP', '-sTCP:LISTEN']).matchAll(/127\.0\.0\.1:(\d+)/g)]
    .map((m) => `http://127.0.0.1:${m[1]}`));
}

// OE_OPEN_DESIGN_URL (tests) -> engine.json open_design_daemon if it answers -> the running app's daemon.
async function findDaemon() {
  const env = process.env.OE_OPEN_DESIGN_URL;
  if (env) return (await isDaemon(env)) ? env : null;
  const cfg = (eng.cfg.open_design_daemon || '').replace(/\/+$/, '');
  if (cfg && await isDaemon(cfg)) return cfg;
  for (const url of appPorts()) if (await isDaemon(url)) return url;
  return null;
}

let base = null;
const daemon = async () => (base ??= (await findDaemon())
  || fail(`Open Design is not running: no daemon answered (engine.json open_design_daemon, then the app's own). ${START}`, 2));
const api = async (route, opts) => request(await daemon(), route, opts);

const genDir = () => path.join(eng.root, 'generated', 'open-design');
const DONE = new Set(['succeeded', 'failed', 'canceled']);
const AUTH_HINT = 'The chosen agent is not signed in for Open Design: sign in (e.g. run `claude`, then `/login`), '
  + 'pick another agent from `agents` with --agent, or configure a provider in Open Design\'s settings.';

// Print a run's state; a finished run that did not succeed exits 1 with its reason.
function report(result, r) {
  const out = { ...result, status: r.status ?? 'unknown', previewUrl: r.previewUrl ?? null };
  for (const k of ['artifactRef', 'error', 'errorCode', 'failureCategory', 'failureDetail']) if (r[k] != null) out[k] = r[k];
  if (r.errorCode === 'AGENT_AUTH_REQUIRED') out.hint = AUTH_HINT;
  print(out);
  if (DONE.has(r.status) && r.status !== 'succeeded') {
    const why = [r.errorCode, r.failureCategory, r.error].filter(Boolean).join('; ') || 'no reason given';
    fail(`run ${result.runId} ${r.status}: ${why}${out.hint ? `. ${out.hint}` : ''}`);
  }
}

// First array in a list response ({agents:[...]}, {skills:[...]}, or a bare array), trimmed to ids.
function compact(r) {
  const list = Array.isArray(r) ? r : Object.values(r).find(Array.isArray) || [];
  return list.map((x) => (typeof x !== 'object' || !x ? x : Object.fromEntries(
    ['id', 'name', 'version', 'description', 'models', 'available']
      .filter((k) => x[k] !== undefined)
      .map((k) => [k, k === 'description' ? String(x[k]).slice(0, 160) : x[k]]),
  )));
}

const commands = {
  async health() {
    const r = await api('/api/projects', { timeoutMs: 5000 });
    print({ url: base, up: true, projects: (r.projects || []).length });
  },

  // Hidden (-g -j) but not --headless: a headless app has no desktop renderer, so pdf/image/pptx
  // export fails. `open` reuses a running app, so this never starts a second instance, and nothing
  // here ever quits the app.
  async start() {
    const found = await findDaemon();
    if (found) return print({ url: found, started: false });
    if (!fs.existsSync(APP)) fail(`Open Design is not installed at ${APP}`, 2);
    const r = spawnSync('open', ['-g', '-j', APP], { encoding: 'utf8' });
    if (r.error || r.status !== 0) fail(`\`open -g -j "${APP}"\` failed: ${r.error?.message || r.stderr || `exit ${r.status}`}`);
    const url = await poll(findDaemon, { every: pollEvery(1000), timeoutMs: 45_000, what: 'Open Design was opened but its daemon did not answer' });
    print({ url, started: true });
  },

  async projects() { print(await api('/api/projects')); },
  async agents() { print(compact(await api('/api/agents'))); },
  async skills() { print(compact(await api('/api/skills'))); },
  async 'design-systems'() { print(compact(await api('/api/design-systems'))); },

  async 'create-project'() {
    need('name');
    const body = { id: o.id || slugify(o.name), name: o.name, skipDiscoveryBrief: true };
    if (o['design-system']) body.designSystemId = o['design-system'];
    if (o.skill) body.skillId = o.skill;
    print(await api('/api/projects', { method: 'POST', json: body }));
  },

  async run() {
    need('project', 'message-file');
    let message;
    try { message = fs.readFileSync(o['message-file'], 'utf8'); } catch (e) { fail(`cannot read ${o['message-file']}: ${e.message}`); }
    const body = { projectId: o.project, clientRequestId: randomUUID(), message };
    if (o.skill) body.skillId = o.skill;
    if (o.agent) body.agentId = o.agent;
    if (o.model) body.model = o.model;
    // 202 {runId, conversationId, ...}. Runs normally take 5-30 minutes: poll every 30 s, never cancel.
    const started = await api('/api/runs', { method: 'POST', json: body });
    const runId = started.runId ?? started.id;
    if (!runId) fail(`POST /api/runs answered without a runId: ${redact(JSON.stringify(started)).slice(0, 200)}`);
    const result = { runId, conversationId: started.conversationId ?? null };
    if (o.detach) return print({ ...result, status: 'started' });
    const timeoutS = Number(o.timeout) || 2700;
    let last = {};
    try {
      await poll(async () => {
        last = await api(`/api/runs/${enc(runId)}`);
        return DONE.has(last.status);
      }, { every: pollEvery(30_000), timeoutMs: timeoutS * 1000, what: 'run' });
    } catch (e) {
      if (e instanceof Unreachable || e instanceof HttpError) throw e;
      print({ ...result, status: last.status ?? 'unknown', previewUrl: last.previewUrl ?? null, timed_out: true });
      fail(`run ${runId} still ${last.status ?? 'unknown'} after ${timeoutS} s; it keeps going in Open Design: check with \`run-status --run ${runId}\``);
    }
    report(result, last);
  },

  async 'run-status'() {
    need('run');
    const r = await api(`/api/runs/${enc(o.run)}`);
    report({ runId: o.run, conversationId: r.conversationId ?? null }, r);
  },

  async files() {
    need('project');
    print(await api(`/api/projects/${enc(o.project)}/files`));
  },

  async put() {
    need('project', 'path', 'file');
    let content;
    try { content = fs.readFileSync(o.file, 'utf8'); } catch (e) { fail(`cannot read ${o.file}: ${e.message}`); }
    print(await api(`/api/projects/${enc(o.project)}/files`, { method: 'POST', json: { path: o.path, content } }));
  },

  async get() {
    need('project', 'path');
    const rel = o.path.replace(/^\/+/, '');
    const r = await api(`/api/projects/${enc(o.project)}/raw/${rel.split('/').map(enc).join('/')}`, { raw: true, timeoutMs: 300_000 });
    if (r.status !== 200) throw new HttpError(`GET raw ${rel} -> HTTP ${r.status}: ${redact(r.buf.toString('utf8')).slice(0, 200)}`, r.status);
    const ext = path.extname(rel).slice(1) || extForType(r.type);
    const out = o.out ? path.resolve(o.out) : uniquePath(genDir(), `${stamp()}-${slugify(path.basename(rel, path.extname(rel)))}`, ext);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, r.buf);
    const sidecar = writeSidecar(out, {
      tool: 'open-design', inputs: [rel], source_ids: { project: o.project, path: rel }, engine_record: o.record || null,
    });
    print({ path: out, sidecar, bytes: r.buf.length });
  },

  // POST /api/projects/:id/export, the route the app's CLI wraps; the CLI drops width/height.
  // width/height set the render viewport (CSS px; images come out at 2x).
  async export() {
    need('project', 'file', 'format');
    const ext = { html: 'html', pdf: 'pdf', image: 'png', pptx: 'pptx' }[o.format];
    if (!ext) fail(`--format must be html, pdf, image or pptx. ${USAGE}`);
    const body = { fileName: o.file, format: o.format };
    for (const k of ['width', 'height']) if (o[k]) body[k] = Number(o[k]) || fail(`--${k} must be a number of pixels`);
    // Just after `start` the daemon answers before the desktop renderer's socket exists: wait up to 30 s.
    let r;
    try {
      await poll(async () => {
        r = await api(`/api/projects/${enc(o.project)}/export`, { method: 'POST', json: body, raw: true, timeoutMs: (Number(o.timeout) || 300) * 1000 });
        return !/desktop renderer unavailable: connect (ENOENT|ECONNREFUSED)/.test(r.buf.toString('utf8'));
      }, { every: pollEvery(2000), timeoutMs: 30_000, what: 'renderer' });
    } catch (e) { if (e instanceof Unreachable || e instanceof HttpError) throw e; }
    if (r.status !== 200) {
      const why = redact(r.buf.toString('utf8')).slice(0, 300);
      const hint = /unknown desktop action/.test(why) ? ' Open Design is running headless: Quit Open Design, run `opendesign.mjs start`, then retry.' : '';
      fail(`export failed: HTTP ${r.status}: ${why}.${hint}`);
    }
    const out = o.out ? path.resolve(o.out) : uniquePath(genDir(), `${stamp()}-${slugify(path.basename(o.file, path.extname(o.file)))}`, ext);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, r.buf);
    const sidecar = writeSidecar(out, {
      tool: 'open-design', inputs: [o.file],
      source_ids: { project: o.project, file: o.file, format: o.format }, engine_record: o.record || null,
    });
    print({ path: out, sidecar });
  },
};

if (!commands[cmd]) fail(USAGE);
main(() => commands[cmd](), 'The Open Design daemon', START);
