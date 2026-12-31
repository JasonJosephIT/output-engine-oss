import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fakeHf, ledgerIn, pendingIn, project, run, serve, until } from './_helpers.mjs';

const SCRIPT = 'higgsfield-bridge/scripts/higgsfield.mjs';
const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0;
const ledgerOf = (dir) => fs.readFileSync(path.join(dir, 'spend.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));

// a project with a storyboard frame, and a 1924×1076 clip like Kling 4.0's served for download
async function setup(t) {
  const dir = project();
  fs.mkdirSync(path.join(dir, 'board'));
  fs.writeFileSync(path.join(dir, 'board', 's1.png'), 'frame');
  const clip = path.join(dir, 'raw.mp4');
  if (hasFfmpeg) spawnSync('ffmpeg', ['-nostdin', '-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=1924x1076:rate=24:duration=0.2',
    '-pix_fmt', 'yuv420p', clip]);
  const cdn = await serve((call, res) => { res.writeHead(200, { 'content-type': 'video/mp4' }); res.end(fs.readFileSync(clip)); });
  t.after(cdn.close);
  return { dir, url: cdn.url };
}

test('cost quotes credits and dollars at the engine.json rate without creating a job', async (t) => {
  const { dir, url } = await setup(t);
  const hf = fakeHf(t, url);
  fs.writeFileSync(path.join(dir, 'engine.json'), JSON.stringify({ higgsfield_usd_per_credit: 0.1 }));
  const r = await run(SCRIPT, ['cost', '--image', 'board/s1.png', '--prompt', 'she lifts the glass'], { cwd: dir, env: hf.env });
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(r.json, { model: 'kling4_0', credits: 16.25, usd: 1.625 });
  const [call] = hf.calls();
  assert.deepEqual(call.slice(0, 6), ['--json', 'generate', 'cost', 'kling4_0', '--mode', 'image-to-video']);
  assert.ok(call.includes(path.join(fs.realpathSync(dir), 'board', 's1.png')));
  assert.equal(fs.existsSync(path.join(dir, 'spend.jsonl')), false);
});

test('run reserves on the gate, scales the clip to 1920x1080 and files it with a sidecar', { skip: !hasFfmpeg }, async (t) => {
  const { dir, url } = await setup(t);
  const hf = fakeHf(t, url);
  const r = await run(SCRIPT, ['run', '--image', 'board/s1.png', '--prompt', 'she lifts the glass', '--ref', 'board/s1.png',
    '--slug', 's1', '--record', 'records/11-generative.v1.md'], { cwd: dir, env: hf.env });
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.json.file, /^generated[\\/]higgsfield[\\/]\d{8}-\d{6}-s1\.mp4$/);
  assert.equal(r.json.size, '1920x1080');
  const probe = spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'v', '-show_entries', 'stream=width,height', '-of', 'csv=p=0',
    path.join(dir, r.json.file)], { encoding: 'utf8' });
  assert.equal(probe.stdout.trim(), '1920,1080');
  const side = JSON.parse(fs.readFileSync(path.join(dir, r.json.file + '.json'), 'utf8'));
  assert.equal(side.tool, 'higgsfield');
  assert.equal(side.cost_if_known, 1.54375);
  assert.deepEqual(side.source_ids, { higgsfield_job: 'job-1', credits: 16.25 });
  assert.ok(hf.calls('create')[0].includes('reference-to-video'));
  assert.deepEqual(ledgerOf(dir).map((e) => [e.kind, e.usd]), [['reserve', 1.54375], ['actual', 1.54375], ['release', 1.54375]]);
});

test('a job that does not complete is settled at $0 and fails', async (t) => {
  const { dir, url } = await setup(t);
  const r = await run(SCRIPT, ['run', '--image', 'board/s1.png', '--prompt', 'x'], { cwd: dir, env: fakeHf(t, url, { status: 'nsfw' }).env });
  assert.equal(r.code, 1);
  assert.match(r.stderr, /job-1: nsfw/);
  assert.deepEqual(ledgerOf(dir).filter((e) => e.kind === 'actual').map((e) => e.usd), [0]);
});

test('the spend gate refuses a clip over the cap (exit 4) before anything is created', async (t) => {
  const { dir, url } = await setup(t);
  fs.writeFileSync(path.join(dir, 'spend.json'), JSON.stringify({ cap: 1 }));
  const hf = fakeHf(t, url);
  const r = await run(SCRIPT, ['run', '--image', 'board/s1.png', '--prompt', 'x'], { cwd: dir, env: hf.env });
  assert.equal(r.code, 4);
  assert.equal(hf.calls().length, 1); // the cost quote only
});

test('a CLI that is not logged in exits 2 with the login hint; a plan refusal is passed through', async (t) => {
  const { dir, url } = await setup(t);
  let r = await run(SCRIPT, ['cost', '--image', 'board/s1.png', '--prompt', 'x'],
    { cwd: dir, env: fakeHf(t, url, { err: 'Error: not logged in, run higgsfield auth login' }).env });
  assert.equal(r.code, 2);
  assert.match(r.stderr, /auth login/);
  r = await run(SCRIPT, ['cost', '--image', 'board/s1.png', '--prompt', 'x'],
    { cwd: dir, env: fakeHf(t, url, { err: 'Error: "Pro" or "Ultimate" plan required' }).env });
  assert.equal(r.code, 1);
  assert.match(r.stderr, /higgsfield: "Pro" or "Ultimate" plan required/);
});

test('bad arguments and missing files fail with usage', async (t) => {
  const { dir, url } = await setup(t);
  const env = fakeHf(t, url).env;
  assert.match((await run(SCRIPT, ['run', '--prompt', 'x'], { cwd: dir, env })).stderr, /usage/);
  assert.match((await run(SCRIPT, ['run', '--image', 'board/s1.png', '--prompt', 'x', '--aspect', '4:3'], { cwd: dir, env })).stderr, /usage/);
  assert.match((await run(SCRIPT, ['run', '--image', 'nope.png', '--prompt', 'x'], { cwd: dir, env })).stderr, /no such file: nope.png/);
});

const CLIP = ['run', '--image', 'board/s1.png', '--prompt', 'she lifts the glass'];

test('a create that times out finds its job in the account list and files the clip, bought once', { skip: !hasFfmpeg }, async (t) => {
  const { dir, url } = await setup(t);
  const hf = fakeHf(t, url, { mode: 'lost' });
  const going = run(SCRIPT, CLIP, { cwd: dir, env: hf.env });
  await until(() => hf.calls('get').length > 1);
  assert.equal(pendingIn(dir).length, 1);
  hf.finish();
  const r = await going;
  assert.equal(r.code, 0, r.stderr);
  assert.ok(fs.existsSync(path.join(dir, r.json.file)));
  assert.equal(hf.calls('create').length, 1);
  assert.deepEqual(ledgerIn(dir, 'actual'), [['actual', 1.54375]]);
  assert.deepEqual(pendingIn(dir), []);
});

test('a create that times out with no way to look books the quote and says how to collect it', async (t) => {
  const { dir, url } = await setup(t);
  const hf = fakeHf(t, url, { mode: 'lost' });
  hf.set({ unlisted: true });
  const r = await run(SCRIPT, CLIP, { cwd: dir, env: hf.env });
  assert.equal(r.code, 1);
  const [id] = pendingIn(dir).map((f) => f.replace('.json', ''));
  assert.match(r.stderr, new RegExp(`\\$1.54375 is booked: try higgsfield.mjs resume ${id} before running it again`));
  assert.deepEqual(ledgerIn(dir, 'actual'), [['actual', 1.54375]]);
});

test('a create Higgsfield refuses costs nothing and leaves nothing pending', async (t) => {
  const { dir, url } = await setup(t);
  const r = await run(SCRIPT, CLIP, { cwd: dir, env: fakeHf(t, url, { mode: 'refused' }).env });
  assert.equal(r.code, 1);
  assert.match(r.stderr, /not enough credits/);
  assert.deepEqual(ledgerIn(dir, 'actual'), [['actual', 0]]);
  assert.deepEqual(pendingIn(dir), []);
});

test('a job list whose times cannot be read never books a lost create at $0', async (t) => {
  const { dir, url } = await setup(t);
  const hf = fakeHf(t, url, { mode: 'refused' });
  const going = run(SCRIPT, CLIP, { cwd: dir, env: hf.env });
  await until(() => hf.calls('list').length === 1);
  hf.set({ jobs: [{ id: 'job-x', status: 'in_progress' }] });
  const r = await going;
  assert.equal(r.code, 1);
  assert.deepEqual(ledgerIn(dir, 'actual'), [['actual', 1.54375]]);
});

test('a killed run is collected by resume: nothing is bought again and its open reservation is settled', { skip: !hasFfmpeg }, async (t) => {
  const { dir, url } = await setup(t);
  const hf = fakeHf(t, url, { mode: 'hang' }), kill = new AbortController();
  const going = run(SCRIPT, [...CLIP, '--slug', 's1'], { cwd: dir, env: hf.env, signal: kill.signal });
  await until(() => hf.jobs().length === 1);
  kill.abort();
  await going;
  assert.deepEqual(ledgerIn(dir), [['reserve', 1.54375]]);
  hf.finish();
  const listed = await run(SCRIPT, ['resume'], { cwd: dir, env: hf.env });
  assert.equal(listed.json.length, 1, listed.stderr);
  const r = await run(SCRIPT, ['resume', listed.json[0].id], { cwd: dir, env: hf.env });
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.json.file, /-s1\.mp4$/);
  assert.deepEqual([r.json.cost, r.json.booked], [0, 1.54375]);
  assert.equal(hf.calls('create').length, 1);
  assert.deepEqual(ledgerIn(dir), [['reserve', 1.54375], ['actual', 1.54375], ['release', 1.54375]]);
  assert.deepEqual(pendingIn(dir), []);
  assert.match((await run(SCRIPT, ['resume', listed.json[0].id], { cwd: dir, env: hf.env })).stderr, /no pending job/);
});

test('resume of a job that ended without a clip settles $0; of one Higgsfield no longer has, the quote', async (t) => {
  for (const [end, usd, why] of [[(hf) => hf.finish('failed'), 0, /job-1: failed/], [(hf) => hf.set({ jobs: [], unlisted: true }), 1.54375, /not found/]]) {
    const { dir, url } = await setup(t);
    const hf = fakeHf(t, url, { mode: 'lost' }), kill = new AbortController();
    const going = run(SCRIPT, CLIP, { cwd: dir, env: hf.env, signal: kill.signal });
    await until(() => hf.calls('get').length > 0);
    kill.abort();
    await going;
    end(hf);
    const [id] = pendingIn(dir).map((f) => f.replace('.json', ''));
    const r = await run(SCRIPT, ['resume', id], { cwd: dir, env: hf.env });
    assert.equal(r.code, 1);
    assert.match(r.stderr, why);
    assert.deepEqual(ledgerIn(dir, 'actual', 'release'), [['actual', usd], ['release', 1.54375]]);
    assert.deepEqual(pendingIn(dir), []);
  }
});
