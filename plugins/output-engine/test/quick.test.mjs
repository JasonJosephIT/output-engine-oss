import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fakeHf, keysFile, ledgerIn, pendingIn, project, run, serve, until } from './_helpers.mjs';

const SCRIPT = 'quick-generate/scripts/quick.mjs';
const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0;
const KEYS = keysFile('OPENROUTER_API_KEY=fk-or-test-123456\n');
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const ledgerOf = (dir) => fs.readFileSync(path.join(dir, 'spend.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));

// A fake OpenRouter: chat completions answer one png; /videos submits, reports `status` on the first poll, serves an mp4.
// The returned object's fields break it while a test runs: `drop` GETs end in a dropped socket (counted down), a POST's
// answer is lost (`dropSubmit`) or unreadable (`garble`), or the clip is `gone` (404).
async function fakeOR(t, { status = 'completed', imageError = null } = {}) {
  const fake = { status, drop: 0, garble: false, dropSubmit: false, gone: false };
  const or = await serve((call, res) => {
    if (call.method === 'POST' && fake.dropSubmit) { res.destroy(); return; }
    if (call.method === 'POST' && fake.garble) { res.writeHead(200, { 'content-type': 'text/html' }); res.end('<html>bad gateway'); return; }
    if (call.method === 'GET' && fake.drop > 0) { fake.drop--; res.destroy(); return; }
    if (call.method === 'GET' && fake.gone) return;
    if (call.url === '/chat/completions') {
      if (imageError) { res.writeHead(400, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: imageError })); return; }
      return { id: 'gen-1', usage: { cost: 0.1415 }, choices: [{ message: { images: [{ image_url: { url: `data:image/png;base64,${PNG.toString('base64')}` } }] } }] };
    }
    if (call.url === '/videos') return { id: 'vid-1', status: 'pending' };
    if (call.url === '/videos/vid-1') return { id: 'vid-1', status: fake.status, usage: { cost: 0.42 } };
    if (call.url.startsWith('/videos/vid-1/content')) { res.writeHead(200, { 'content-type': 'video/mp4' }); res.end('mp4'); return; }
  });
  t.after(or.close);
  return Object.assign(fake, { calls: or.calls, env: { OE_OPENROUTER_URL: or.url, OE_KEYS_FILE: KEYS } });
}

function withRefs(engine) {
  const dir = project(engine);
  fs.mkdirSync(path.join(dir, 'refs'));
  fs.writeFileSync(path.join(dir, 'refs', 'face.png'), PNG);
  fs.writeFileSync(path.join(dir, 'refs', 'end.jpg'), PNG);
  return dir;
}

test('engine reports the default, the engine.json choice, and --set writes it', async () => {
  const dir = project();
  assert.deepEqual((await run(SCRIPT, ['engine'], { cwd: dir })).json,
    { engine: 'openrouter', source: 'default', kinds: ['image', 'video'], known: ['openrouter', 'higgsfield'] });
  const set = await run(SCRIPT, ['engine', '--set', 'higgsfield'], { cwd: dir });
  assert.equal(set.json.engine, 'higgsfield');
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'engine.json'), 'utf8')).quick_engine, 'higgsfield');
  assert.equal((await run(SCRIPT, ['engine'], { cwd: dir })).json.source, 'engine.json');
  const bad = await run(SCRIPT, ['engine', '--set', 'nope'], { cwd: dir });
  assert.equal(bad.code, 1);
  assert.match(bad.stderr, /unknown engine nope/);
});

test('cost quotes the model price without a key or a ledger entry', async () => {
  const dir = project();
  assert.deepEqual((await run(SCRIPT, ['cost', '--kind', 'image'], { cwd: dir })).json,
    { engine: 'openrouter', model: 'google/gemini-3-pro-image', usd: 0.16 });
  assert.equal((await run(SCRIPT, ['cost', '--kind', 'video', '--duration', '10'], { cwd: dir })).json.usd, 0.84);
  assert.equal((await run(SCRIPT, ['cost', '--kind', 'video', '--duration', '3'], { cwd: dir })).json.usd, 0.42);
  const unknown = await run(SCRIPT, ['cost', '--kind', 'image', '--model', 'x/y'], { cwd: dir });
  assert.match(unknown.stderr, /pass --estimate/);
  assert.equal(fs.existsSync(path.join(dir, 'spend.jsonl')), false);
});

test('an image run sends refs as base64, files the png with a sidecar and settles at the reported cost', async (t) => {
  const dir = withRefs();
  const or = await fakeOR(t);
  const r = await run(SCRIPT, ['run', '--kind', 'image', '--prompt', 'her face, golden hour', '--image', 'refs/face.png',
    '--aspect', '9:16', '--slug', 'Golden Hour'], { cwd: dir, env: or.env });
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.json.file, /^generated[\\/]quick[\\/]\d{8}-\d{6}-golden-hour\.png$/);
  assert.equal(r.json.cost, 0.1415);
  const [call] = or.calls;
  assert.equal(call.headers.authorization, 'Bearer fk-or-test-123456');
  assert.equal(call.json.image_config.aspect_ratio, '9:16');
  assert.equal(call.json.messages[0].content[1].image_url.url, `data:image/png;base64,${PNG.toString('base64')}`);
  assert.deepEqual(fs.readFileSync(path.join(dir, r.json.file)), PNG);
  const side = JSON.parse(fs.readFileSync(path.join(dir, r.json.file + '.json'), 'utf8'));
  assert.equal(side.tool, 'openrouter');
  assert.deepEqual(side.inputs, [{ input: 'image', path: 'refs/face.png' }]);
  assert.deepEqual(ledgerOf(dir).map((e) => [e.kind, e.usd]), [['reserve', 0.16], ['actual', 0.1415], ['release', 0.16]]);
});

test('a refused image call settles at $0', async (t) => {
  const dir = project();
  const r = await run(SCRIPT, ['run', '--kind', 'image', '--prompt', 'x'], { cwd: dir, env: (await fakeOR(t, { imageError: 'blocked' })).env });
  assert.equal(r.code, 1);
  assert.match(r.stderr, /HTTP 400/);
  assert.deepEqual(ledgerOf(dir).filter((e) => e.kind === 'actual').map((e) => e.usd), [0]);
});

test('a video run sends first and last frames, polls, downloads, and warns about extra images', async (t) => {
  const dir = withRefs();
  const or = await fakeOR(t);
  const r = await run(SCRIPT, ['run', '--kind', 'video', '--prompt', 'locked-off camera; she smiles', '--image', 'refs/face.png',
    '--image', 'refs/face.png', '--last-image', 'refs/end.jpg', '--duration', '5'], { cwd: dir, env: or.env });
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.json.file, /\.mp4$/);
  assert.equal(r.json.cost, 0.42);
  assert.equal(r.json.warnings.length, 1);
  const submit = or.calls.find((c) => c.url === '/videos').json;
  assert.equal(submit.model, 'kwaivgi/kling-v3.0-std');
  assert.deepEqual(submit.frame_images.map((f) => [f.frame_type, f.image_url.url.split(';')[0]]),
    [['first_frame', 'data:image/png'], ['last_frame', 'data:image/jpeg']]);
});

test('a failed clip settles at $0', async (t) => {
  const dir = project();
  const r = await run(SCRIPT, ['run', '--kind', 'video', '--prompt', 'x'], { cwd: dir, env: (await fakeOR(t, { status: 'failed' })).env });
  assert.equal(r.code, 1);
  assert.match(r.stderr, /vid-1: failed/);
  assert.deepEqual(ledgerOf(dir).filter((e) => e.kind === 'actual').map((e) => e.usd), [0]);
});

test('a video input gives its last frame as the start frame', { skip: !hasFfmpeg }, async (t) => {
  const dir = project();
  spawnSync('ffmpeg', ['-nostdin', '-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=64x36:rate=10:duration=1',
    '-pix_fmt', 'yuv420p', path.join(dir, 'in.mp4')]);
  const or = await fakeOR(t);
  const r = await run(SCRIPT, ['run', '--kind', 'video', '--prompt', 'continue the shot', '--video', 'in.mp4'], { cwd: dir, env: or.env });
  assert.equal(r.code, 0, r.stderr);
  const [frame] = or.calls.find((c) => c.url === '/videos').json.frame_images;
  assert.equal(frame.frame_type, 'first_frame');
  assert.match(frame.image_url.url, /^data:image\/png;base64,iVBOR/);
});

const HF = { credits: 2, id: 'job-9', file: 'out.png' };

test('the higgsfield engine quotes an image without refs, then runs it with refs and settles at the quote', async (t) => {
  const dir = withRefs({ quick_engine: 'higgsfield' });
  const cdn = await serve((call, res) => { res.writeHead(200, { 'content-type': 'image/png' }); res.end(PNG); });
  t.after(cdn.close);
  const hfb = fakeHf(t, cdn.url, HF);
  const q = await run(SCRIPT, ['cost', '--kind', 'image', '--prompt', 'x', '--image', 'refs/face.png'], { cwd: dir, env: hfb.env });
  assert.deepEqual(q.json, { engine: 'higgsfield', model: 'nano_banana_pro', credits: 2, usd: 0.19 });
  const r = await run(SCRIPT, ['run', '--kind', 'image', '--prompt', 'her face', '--image', 'refs/face.png', '--aspect', '4:5'],
    { cwd: dir, env: hfb.env });
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.json.file, /^generated[\\/]quick[\\/]\d{8}-\d{6}-image\.png$/);
  const [quote] = hfb.calls('cost'), [create] = hfb.calls('create');
  assert.equal(quote.includes('--image-references'), false);
  assert.deepEqual(create.slice(0, 4), ['--json', 'generate', 'create', 'nano_banana_pro']);
  assert.ok(create.includes(path.join(fs.realpathSync(dir), 'refs', 'face.png')));
  assert.equal(create[create.indexOf('--aspect_ratio') + 1], '4:5');
  const side = JSON.parse(fs.readFileSync(path.join(dir, r.json.file + '.json'), 'utf8'));
  assert.deepEqual(side.source_ids, { higgsfield_job: 'job-9', credits: 2, aspect: '4:5' });
  assert.deepEqual(ledgerOf(dir).map((e) => [e.kind, e.provider, e.usd]),
    [['reserve', 'higgsfield', 0.19], ['actual', 'higgsfield', 0.19], ['release', 'higgsfield', 0.19]]);
});

test('--variant reaches the higgsfield quote, create and sidecar', async (t) => {
  const dir = project({ quick_engine: 'higgsfield' });
  const cdn = await serve((call, res) => { res.writeHead(200, { 'content-type': 'image/png' }); res.end(PNG); });
  t.after(cdn.close);
  const hfb = fakeHf(t, cdn.url, HF);
  const q = await run(SCRIPT, ['cost', '--kind', 'image', '--model', 'flux_2', '--variant', 'max'], { cwd: dir, env: hfb.env });
  assert.deepEqual(q.json, { engine: 'higgsfield', model: 'flux_2', variant: 'max', credits: 2, usd: 0.19 });
  const r = await run(SCRIPT, ['run', '--kind', 'image', '--prompt', 'x', '--model', 'flux_2', '--variant', 'max'], { cwd: dir, env: hfb.env });
  assert.equal(r.code, 0, r.stderr);
  for (const call of [...hfb.calls('cost'), ...hfb.calls('create')]) assert.equal(call[call.indexOf('--variant') + 1], 'max');
  const side = JSON.parse(fs.readFileSync(path.join(dir, r.json.file + '.json'), 'utf8'));
  assert.equal(side.source_ids.variant, 'max');
});

test('--variant is refused outside higgsfield images, before the gate', async () => {
  const dir = project();
  const r = await run(SCRIPT, ['run', '--kind', 'image', '--prompt', 'x', '--variant', 'max'], { cwd: dir });
  assert.equal(r.code, 1);
  assert.match(r.stderr, /--variant is for higgsfield images only/);
  assert.equal(fs.existsSync(path.join(dir, 'spend.jsonl')), false);
});

test('a flagged higgsfield image settles at $0', async (t) => {
  const dir = project({ quick_engine: 'higgsfield' });
  const r = await run(SCRIPT, ['run', '--kind', 'image', '--prompt', 'x'], { cwd: dir, env: fakeHf(t, 'http://127.0.0.1:9', { ...HF, status: 'nsfw' }).env });
  assert.equal(r.code, 1);
  assert.match(r.stderr, /job-9: nsfw/);
  assert.deepEqual(ledgerOf(dir).filter((e) => e.kind === 'actual').map((e) => e.usd), [0]);
});

test('a missing OpenRouter key stops before the gate', async () => {
  const dir = project();
  const r = await run(SCRIPT, ['run', '--kind', 'image', '--prompt', 'x'], { cwd: dir });
  assert.equal(r.code, 1);
  assert.match(r.stderr, /OPENROUTER_API_KEY is missing/);
  assert.equal(fs.existsSync(path.join(dir, 'spend.jsonl')), false);
});

// OE-R01: the agent types --estimate, so it must not be able to talk a paid call past the cap
test('--estimate 0 cannot get a paid call under its price: refused at a $0 cap with nothing sent, booked in full otherwise', async (t) => {
  const or = await fakeOR(t);
  const tries = [[['--kind', 'image'], 0.16], [['--kind', 'video', '--duration', '10'], 0.84],
    // a model with no known price is held at the dearest known one of its kind
    [['--kind', 'image', '--model', 'x/y'], 0.16], [['--kind', 'video', '--model', 'x/y'], 0.56]];
  for (const [args, usd] of tries) {
    const dir = project();
    fs.writeFileSync(path.join(dir, 'spend.json'), '{"cap":0}');
    const r = await run(SCRIPT, ['run', ...args, '--prompt', 'x', '--estimate', '0'], { cwd: dir, env: or.env });
    assert.equal(r.code, 4, r.stderr);
    assert.deepEqual(ledgerIn(dir), [['refused', usd]]);
  }
  assert.equal(or.calls.length, 0);
  const dir = project();
  await run(SCRIPT, ['run', '--kind', 'image', '--prompt', 'x', '--estimate', '0'], { cwd: dir, env: or.env });
  assert.deepEqual(ledgerIn(dir)[0], ['reserve', 0.16]);
  // it can still go up
  assert.equal((await run(SCRIPT, ['cost', '--kind', 'image', '--estimate', '0.5'], { cwd: dir })).json.usd, 0.5);
});

const VIDEO = ['run', '--kind', 'video', '--prompt', 'she smiles', '--slug', 'smile'];
const submits = (or) => or.calls.filter((c) => c.method === 'POST').length;

test('a video run rides out dropped polls and downloads', async (t) => {
  const dir = project(), or = await fakeOR(t);
  or.drop = 3;
  const r = await run(SCRIPT, VIDEO, { cwd: dir, env: or.env });
  assert.equal(r.code, 0, r.stderr);
  assert.equal(submits(or), 1);
  assert.deepEqual(pendingIn(dir), []);
});

test('a video whose polls never get through is booked, named and collected by resume without paying again', async (t) => {
  const dir = project(), or = await fakeOR(t);
  or.drop = Infinity;
  let r = await run(SCRIPT, VIDEO, { cwd: dir, env: or.env });
  assert.equal(r.code, 1);
  assert.match(r.stderr, /collect it with quick\.mjs resume vid-1, don't run it again/);
  assert.deepEqual(ledgerIn(dir, 'actual'), [['actual', 0.42]]);
  assert.deepEqual(pendingIn(dir), ['vid-1.json']);
  or.drop = 0;
  assert.deepEqual((await run(SCRIPT, ['resume'], { cwd: dir, env: or.env })).json.map((j) => j.id), ['vid-1']);
  r = await run(SCRIPT, ['resume', 'vid-1'], { cwd: dir, env: or.env });
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.json.file, /-smile\.mp4$/);
  assert.equal(fs.readFileSync(path.join(dir, r.json.file), 'utf8'), 'mp4');
  assert.equal(r.json.cost, 0);
  assert.equal(submits(or), 1);
  assert.deepEqual(ledgerIn(dir, 'actual'), [['actual', 0.42]]);
  assert.deepEqual(pendingIn(dir), []);
});

test('a killed video run leaves its reservation open; resume settles it, also when the clip failed or is gone', async (t) => {
  for (const [end, usd, code] of [[{ status: 'completed' }, 0.42, 0], [{ status: 'failed' }, 0, 1], [{ gone: true }, 0.42, 1]]) {
    const dir = project(), or = await fakeOR(t, { status: 'in_progress' }), kill = new AbortController();
    const going = run(SCRIPT, VIDEO, { cwd: dir, env: or.env, signal: kill.signal });
    await until(() => pendingIn(dir).includes('vid-1.json'));
    kill.abort();
    await going;
    assert.deepEqual(ledgerIn(dir), [['reserve', 0.42]]);
    Object.assign(or, end);
    const r = await run(SCRIPT, ['resume', 'vid-1'], { cwd: dir, env: or.env });
    assert.equal(r.code, code, r.stderr);
    assert.deepEqual(ledgerIn(dir, 'actual', 'release'), [['actual', usd], ['release', 0.42]]);
    assert.deepEqual(pendingIn(dir), []);
  }
});

test('a paid call whose answer is lost or unreadable is booked, never $0', async (t) => {
  for (const broken of ['dropSubmit', 'garble']) for (const [kind, usd] of [['image', 0.16], ['video', 0.42]]) {
    const dir = project(), or = await fakeOR(t);
    or[broken] = true;
    const r = await run(SCRIPT, ['run', '--kind', kind, '--prompt', 'x'], { cwd: dir, env: or.env });
    assert.equal(r.code, 1);
    assert.match(r.stderr, /may have taken it, so \$0\.\d+ is booked/);
    assert.equal(submits(or), 1);
    assert.deepEqual(ledgerIn(dir, 'actual'), [['actual', usd]]);
  }
});

test('a lost higgsfield image is collected by resume', async (t) => {
  const dir = project({ quick_engine: 'higgsfield' });
  const cdn = await serve((call, res) => { res.writeHead(200, { 'content-type': 'image/png' }); res.end(PNG); });
  t.after(cdn.close);
  const hf = fakeHf(t, cdn.url, { ...HF, mode: 'hang' }), kill = new AbortController();
  const going = run(SCRIPT, ['run', '--kind', 'image', '--prompt', 'her face'], { cwd: dir, env: hf.env, signal: kill.signal });
  await until(() => hf.jobs().length === 1);
  kill.abort();
  await going;
  hf.finish();
  const r = await run(SCRIPT, ['resume', pendingIn(dir)[0].replace('.json', '')], { cwd: dir, env: hf.env });
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(fs.readFileSync(path.join(dir, r.json.file)), PNG);
  assert.equal(hf.calls('create').length, 1);
  assert.deepEqual(ledgerIn(dir), [['reserve', 0.19], ['actual', 0.19], ['release', 0.19]]);
});
