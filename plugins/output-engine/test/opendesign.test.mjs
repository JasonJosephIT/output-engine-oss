import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { serve, deadUrl, project, keysFile, run } from './_helpers.mjs';

const SCRIPT = 'open-design-bridge/scripts/opendesign.mjs';

// A stand-in for "/Applications/Open Design.app": start only checks that it exists.
function fakeApp() {
  const app = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'oe-app-')), 'Open Design.app');
  fs.mkdirSync(app);
  return app;
}

// Fake ps, lsof and open first on PATH. ps lists the app's daemon-sidecar.mjs (pid 4242) once the
// app is "open" (always, unless `closed`); lsof lists `ports` as its listening sockets; open logs its args.
function fakeMac(ports, { closed = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oe-bin-'));
  const marker = path.join(dir, 'app-open');
  if (!closed) fs.writeFileSync(marker, '');
  const sh = (name, body) => fs.writeFileSync(path.join(dir, name), `#!/bin/sh\n${body}\nexit 0\n`, { mode: 0o755 });
  sh('ps', `echo "    1 /sbin/launchd"\n[ -f "${marker}" ] && echo "4242 /Applications/Open Design.app/Contents/Frameworks/Open Design Helper.app/Contents/MacOS/Open Design Helper /Applications/Open Design.app/Contents/Resources/app/prebundled/daemon/daemon-sidecar.mjs"`);
  sh('lsof', `[ "$4" = 4242 ] || exit 1\necho "COMMAND PID USER FD TYPE DEVICE SIZE/OFF NODE NAME"\n`
    + ports.map((p) => `echo "Open 4242 u 20u IPv4 0x1 0t0 TCP 127.0.0.1:${p} (LISTEN)"`).join('\n'));
  sh('open', `echo "$@" >> "${dir}/open.log"\n: > "${marker}"`);
  const log = () => (fs.existsSync(path.join(dir, 'open.log')) ? fs.readFileSync(path.join(dir, 'open.log'), 'utf8') : '');
  return { env: { PATH: `${dir}:${process.env.PATH}` }, log };
}

const port = (url) => new URL(url).port;
const daemonFake = (extra = () => undefined) => serve((call, res) => (call.url === '/api/projects' ? { projects: [{ id: 'a' }] } : extra(call, res)));

test('health counts projects; no daemon exits 2 and points at start', async () => {
  const s = await daemonFake();
  const up = await run(SCRIPT, ['health'], { cwd: project(), env: { OE_OPEN_DESIGN_URL: s.url } });
  await s.close();
  assert.equal(up.code, 0, up.stderr);
  assert.deepEqual(up.json, { url: s.url, up: true, projects: 1 });

  const down = await run(SCRIPT, ['health'], { cwd: project(), env: { OE_OPEN_DESIGN_URL: await deadUrl() } });
  assert.equal(down.code, 2);
  assert.equal(down.stdout, '');
  assert.match(down.stderr, /^Open Design is not running: .*opendesign\.mjs start.*\n$/);
});

test('discovery: engine.json override if it answers, else the app daemon found by ps + lsof', async () => {
  const other = await serve(() => ({ hello: 'not the daemon' }));
  const s = await daemonFake();
  const mac = fakeMac([port(other.url), port(s.url)]);
  const found = await run(SCRIPT, ['health'], { cwd: project({ open_design_daemon: await deadUrl() }), env: mac.env });
  assert.equal(found.code, 0, found.stderr);
  assert.equal(found.json.url, s.url);

  const override = await daemonFake();
  const pinned = await run(SCRIPT, ['health'], { cwd: project({ open_design_daemon: override.url + '/' }), env: fakeMac([port(s.url)]).env });
  assert.equal(pinned.json.url, override.url);

  const none = await run(SCRIPT, ['health'], { cwd: project({ open_design_daemon: '' }), env: fakeMac([port(other.url)]).env });
  assert.equal(none.code, 2);
  await Promise.all([other.close(), s.close(), override.close()]);
});

test('start opens the app hidden but not headless (export needs its desktop renderer) once and waits for its daemon', async () => {
  const s = await daemonFake();
  const mac = fakeMac([port(s.url)], { closed: true });
  const env = { ...mac.env, OE_OPEN_DESIGN_APP: fakeApp() };
  const r = await run(SCRIPT, ['start'], { cwd: project({ open_design_daemon: '' }), env });
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(r.json, { url: s.url, started: true });
  assert.equal(mac.log(), `-g -j ${env.OE_OPEN_DESIGN_APP}\n`);

  const again = await run(SCRIPT, ['start'], { cwd: project({ open_design_daemon: '' }), env });
  await s.close();
  assert.deepEqual(again.json, { url: s.url, started: false });
  assert.equal(mac.log().split('\n').length, 2, 'open ran only once');
});

test('create-project posts the documented body', async () => {
  const s = await daemonFake(({ method, json }) => (method === 'POST' ? { project: json } : undefined));
  const r = await run(SCRIPT, ['create-project', '--name', 'Spring Launch Ads', '--design-system', 'linear', '--skill', 'ad-creative'],
    { cwd: project(), env: { OE_OPEN_DESIGN_URL: s.url } });
  await s.close();
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(s.calls.find((c) => c.method === 'POST').json, {
    id: 'spring-launch-ads', name: 'Spring Launch Ads', skipDiscoveryBrief: true, designSystemId: 'linear', skillId: 'ad-creative',
  });
});

// POST /api/runs answers 202 with runId (not id), like Open Design 0.24.0.
const accepted = (res, runId) => {
  res.writeHead(202, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ runId, conversationId: 'c1', assistantMessageId: 'm1', clientRequestId: 'x', reused: false, resumed: false }));
};

test('run reads runId from the 202, polls until the run finishes and prints previewUrl', async () => {
  let polls = 0;
  const s = await daemonFake(({ method, url }, res) => {
    if (method === 'POST' && url === '/api/runs') return accepted(res, 'run1');
    if (url === '/api/runs/run1') return ++polls < 3 ? { status: 'running' } : { status: 'succeeded', previewUrl: 'http://127.0.0.1:5000/p/x' };
  });
  const dir = project();
  fs.writeFileSync(path.join(dir, 'msg.md'), 'Make a 1080x1350 ad card.');
  const r = await run(SCRIPT, ['run', '--project', 'p1', '--message-file', 'msg.md', '--skill', 'ad-creative', '--agent', 'claude'],
    { cwd: dir, env: { OE_OPEN_DESIGN_URL: s.url } });
  await s.close();
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(r.json, { runId: 'run1', conversationId: 'c1', status: 'succeeded', previewUrl: 'http://127.0.0.1:5000/p/x' });
  const body = s.calls.find((c) => c.url === '/api/runs').json;
  assert.equal(body.projectId, 'p1');
  assert.equal(body.message, 'Make a 1080x1350 ad card.');
  assert.equal(body.skillId, 'ad-creative');
  assert.equal(body.agentId, 'claude');
  assert.match(body.clientRequestId, /^[0-9a-f-]{36}$/);
  assert.equal(polls, 3);
  assert.ok(!s.calls.some((c) => c.url.includes('undefined')));
});

test('a failed run exits 1 with error, errorCode, failureCategory and the sign-in hint', async () => {
  const failed = { status: 'failed', error: 'Claude Code could not authenticate. Run `claude`, use `/login`, then retry', errorCode: 'AGENT_AUTH_REQUIRED', failureCategory: 'auth' };
  const s = await daemonFake(({ method, url }, res) => (method === 'POST' ? accepted(res, 'r2') : url === '/api/runs/r2' ? failed : undefined));
  const dir = project();
  fs.writeFileSync(path.join(dir, 'msg.md'), 'x');
  const r = await run(SCRIPT, ['run', '--project', 'p1', '--message-file', 'msg.md'], { cwd: dir, env: { OE_OPEN_DESIGN_URL: s.url } });
  await s.close();
  assert.equal(r.code, 1);
  assert.equal(r.json.status, 'failed');
  assert.equal(r.json.errorCode, 'AGENT_AUTH_REQUIRED');
  assert.equal(r.json.failureCategory, 'auth');
  assert.match(r.json.error, /could not authenticate/);
  assert.match(r.json.hint, /not signed in for Open Design.*\/login.*agents.*settings/);
  assert.equal(r.stderr.trim().split('\n').length, 1);
  assert.match(r.stderr, /^run r2 failed: AGENT_AUTH_REQUIRED; auth; .*not signed in/);
});

test('run --detach returns the runId at once; run-status reports it', async () => {
  const s = await daemonFake(({ method, url }, res) => {
    if (method === 'POST' && url === '/api/runs') return accepted(res, 'r3');
    if (url === '/api/runs/r3') return { status: 'running', conversationId: 'c1', artifactRef: { path: 'index.html' } };
  });
  const dir = project();
  fs.writeFileSync(path.join(dir, 'msg.md'), 'x');
  const env = { OE_OPEN_DESIGN_URL: s.url };
  const d = await run(SCRIPT, ['run', '--project', 'p1', '--message-file', 'msg.md', '--detach'], { cwd: dir, env });
  assert.equal(d.code, 0, d.stderr);
  assert.deepEqual(d.json, { runId: 'r3', conversationId: 'c1', status: 'started' });
  assert.ok(!s.calls.some((c) => c.url === '/api/runs/r3'));
  const st = await run(SCRIPT, ['run-status', '--run', 'r3'], { cwd: dir, env });
  await s.close();
  assert.equal(st.code, 0, st.stderr);
  assert.deepEqual(st.json, { runId: 'r3', conversationId: 'c1', status: 'running', previewUrl: null, artifactRef: { path: 'index.html' } });
});

test('get downloads a project file into generated/open-design with a sidecar', async () => {
  const s = await daemonFake(({ url }, res) => {
    if (url === '/api/projects/p1/raw/out/ad%20card.html') { res.writeHead(200, { 'content-type': 'text/html' }); res.end('<h1>ad</h1>'); }
  });
  const dir = project();
  const r = await run(SCRIPT, ['get', '--project', 'p1', '--path', 'out/ad card.html', '--record', 'records/12-post.v1.md'], { cwd: dir, env: { OE_OPEN_DESIGN_URL: s.url } });
  await s.close();
  assert.equal(r.code, 0, r.stderr);
  assert.match(path.relative(fs.realpathSync(dir), r.json.path), /^generated\/open-design\/\d{8}-\d{6}-ad-card\.html$/);
  assert.equal(fs.readFileSync(r.json.path, 'utf8'), '<h1>ad</h1>');
  const side = JSON.parse(fs.readFileSync(r.json.path + '.json'));
  assert.equal(side.tool, 'open-design');
  assert.deepEqual(side.source_ids, { project: 'p1', path: 'out/ad card.html' });
  assert.equal(side.engine_record, 'records/12-post.v1.md');
});

test('export posts to the daemon export route, passes --width/--height and writes a sidecar', async () => {
  const s = await daemonFake(({ method, url, json }, res) => {
    if (method !== 'POST' || url !== '/api/projects/p1/export') return;
    if (json.fileName === 'bad.html') { res.writeHead(503, { 'content-type': 'application/json' }); res.end('{"error":"boom"}'); return; }
    res.writeHead(200, { 'content-type': 'image/png' }); res.end('PNG');
  });
  const dir = project();
  const env = { OE_OPEN_DESIGN_URL: s.url };
  const r = await run(SCRIPT, ['export', '--project', 'p1', '--file', 'card.html', '--format', 'image', '--width', '1080', '--height', '1080'], { cwd: dir, env });
  assert.equal(r.code, 0, r.stderr);
  assert.match(path.basename(r.json.path), /^\d{8}-\d{6}-card\.png$/);
  assert.equal(fs.readFileSync(r.json.path, 'utf8'), 'PNG');
  assert.deepEqual(s.calls.at(-1).json, { fileName: 'card.html', format: 'image', width: 1080, height: 1080 });
  assert.equal(JSON.parse(fs.readFileSync(r.json.sidecar)).source_ids.format, 'image');

  const pdf = await run(SCRIPT, ['export', '--project', 'p1', '--file', 'index.html', '--format', 'pdf'], { cwd: dir, env });
  assert.equal(pdf.code, 0, pdf.stderr);
  assert.deepEqual(s.calls.at(-1).json, { fileName: 'index.html', format: 'pdf' });

  const bad = await run(SCRIPT, ['export', '--project', 'p1', '--file', 'bad.html', '--format', 'pdf'], { cwd: dir, env });
  await s.close();
  assert.equal(bad.code, 1);
  assert.match(bad.stderr, /export failed: .*HTTP 503.*boom/);
});

test('export from a headless app says to quit Open Design and run start', async () => {
  const s = await daemonFake(({ method }, res) => {
    if (method !== 'POST') return;
    res.writeHead(503, { 'content-type': 'application/json' });
    res.end('{"error":{"code":"UPSTREAM_UNAVAILABLE","message":"desktop renderer unavailable: unknown desktop action: render-slides"}}');
  });
  const r = await run(SCRIPT, ['export', '--project', 'p1', '--file', 'card.html', '--format', 'image'], { cwd: project(), env: { OE_OPEN_DESIGN_URL: s.url } });
  await s.close();
  assert.equal(r.code, 1);
  assert.match(r.stderr, /desktop renderer unavailable.*Quit Open Design.*opendesign\.mjs start/);
});

test('export waits while a just-started app is still bringing up its desktop renderer', async () => {
  let posts = 0;
  const s = await daemonFake(({ method }, res) => {
    if (method !== 'POST') return;
    if (++posts < 3) {
      res.writeHead(502, { 'content-type': 'application/json' });
      res.end('{"error":{"code":"UPSTREAM_UNAVAILABLE","message":"desktop renderer unavailable: connect ENOENT <path>"}}');
      return;
    }
    res.writeHead(200, { 'content-type': 'image/png' }); res.end('PNG');
  });
  const r = await run(SCRIPT, ['export', '--project', 'p1', '--file', 'card.html', '--format', 'image'], { cwd: project(), env: { OE_OPEN_DESIGN_URL: s.url } });
  await s.close();
  assert.equal(r.code, 0, r.stderr);
  assert.equal(posts, 3);
});

test('put seeds a project file such as DESIGN.md', async () => {
  const s = await daemonFake(({ method, url }) => (method === 'POST' && url === '/api/projects/p1/files' ? { ok: true } : undefined));
  const dir = project();
  fs.writeFileSync(path.join(dir, 'DESIGN.md'), '# Design\nPalette: from records/07-art.v2.md');
  const r = await run(SCRIPT, ['put', '--project', 'p1', '--path', 'DESIGN.md', '--file', 'DESIGN.md'], { cwd: dir, env: { OE_OPEN_DESIGN_URL: s.url } });
  await s.close();
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(s.calls.find((c) => c.method === 'POST').json, { path: 'DESIGN.md', content: '# Design\nPalette: from records/07-art.v2.md' });
});

test('no command calls DELETE or sends apiKey/byokProvider', async () => {
  const s = await daemonFake(({ method, url }, res) => {
    if (method === 'POST' && url === '/api/runs') return accepted(res, 'r9');
    if (url === '/api/runs/r9') return { status: 'succeeded' };
    if (url.startsWith('/api/projects/p1/raw/')) { res.writeHead(200, { 'content-type': 'text/html' }); res.end('x'); return; }
    return { ok: true, agents: [], skills: [], designSystems: [] };
  });
  const dir = project();
  fs.writeFileSync(path.join(dir, 'msg.md'), 'x');
  const env = { OE_OPEN_DESIGN_URL: s.url, OE_KEYS_FILE: keysFile('OPENROUTER_API_KEY=fk-or-secret-123\n') };
  for (const a of [
    ['health'], ['start'], ['projects'], ['agents'], ['skills'], ['design-systems'], ['create-project', '--name', 'X'],
    ['put', '--project', 'p1', '--path', 'm.md', '--file', 'msg.md'], ['files', '--project', 'p1'],
    ['run', '--project', 'p1', '--message-file', 'msg.md', '--agent', 'claude', '--model', 'm'], ['run-status', '--run', 'r9'],
    ['get', '--project', 'p1', '--path', 'index.html', '--out', path.join(dir, 'o.html')],
  ]) {
    const r = await run(SCRIPT, a, { cwd: dir, env });
    assert.equal(r.code, 0, `${a[0]}: ${r.stderr}`);
  }
  await s.close();
  assert.ok(s.calls.length > 12);
  for (const c of s.calls) {
    assert.notEqual(c.method, 'DELETE', c.url);
    assert.doesNotMatch(c.text, /apiKey|byokProvider|fk-or-secret/, c.url);
  }
});
