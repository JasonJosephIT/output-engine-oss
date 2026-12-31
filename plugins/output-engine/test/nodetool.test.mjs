import assert from 'node:assert/strict';
import fs from 'node:fs';
import zlib from 'node:zlib';
import path from 'node:path';
import { test } from 'node:test';
import { serve, deadUrl, project, run } from './_helpers.mjs';

const SCRIPT = 'nodetool-bridge/scripts/nodetool.mjs';
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);

const WF = {
  id: 'wf1',
  name: 'Hero Shot',
  graph: {
    nodes: [
      { id: 'n1', type: 'nodetool.input.StringInput', data: { name: 'prompt', value: '' } },
      { id: 'n2', type: 'nodetool.input.ImageInput', data: { name: 'reference', value: null } },
      { id: 'n3', type: 'openai.image.CreateImage', data: { model: { provider: 'openrouter', id: 'img-1' } } },
      { id: 'n4', type: 'nodetool.output.ImageOutput', data: { name: 'image' } },
    ],
    edges: [],
  },
};

test('health reports status and version', async () => {
  const s = await serve(({ url }) => (url === '/health' ? { status: 'ok' } : url === '/api/health' ? { version: '0.7.0' } : undefined));
  const r = await run(SCRIPT, ['health'], { cwd: project({ nodetool_url: s.url }) });
  await s.close();
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(r.json, { url: s.url, ok: true, http: 200, status: 'ok', version: '0.7.0' });
});

test('unreachable NodeTool exits 2 with one line', async () => {
  const r = await run(SCRIPT, ['health'], { cwd: project({ nodetool_url: await deadUrl() }) });
  assert.equal(r.code, 2);
  assert.equal(r.stdout, '');
  assert.equal(r.stderr.trim().split('\n').length, 1);
  assert.match(r.stderr, /NodeTool is not reachable .*open -a Nodetool/);
});

test('workflow lists Input nodes as params', async () => {
  const s = await serve(({ url }) => (url === '/api/workflows/wf1' ? WF : undefined));
  const r = await run(SCRIPT, ['workflow', 'wf1'], { cwd: project({ nodetool_url: s.url }) });
  await s.close();
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(r.json.inputs.map((i) => i.name), ['prompt', 'reference']);
  assert.deepEqual(r.json.outputs.map((i) => i.name), ['image']);
  assert.deepEqual(r.json.models, ['openrouter/img-1']);
});

test('import-example creates a workflow once and records it in engine.json', async () => {
  const s = await serve(({ method, url, json }) => {
    if (url === '/api/workflows/examples/nodetool-base/Image%20Gen') return { id: 'ex', name: 'Image Gen', graph: WF.graph };
    if (method === 'POST' && url === '/api/workflows') return { ...json, id: 'new1' };
    if (url === '/api/workflows/new1') return { ...WF, id: 'new1', name: 'Image Gen' };
  });
  const dir = project({ nodetool_url: s.url });
  const first = await run(SCRIPT, ['import-example', 'nodetool-base', 'Image Gen'], { cwd: dir });
  const second = await run(SCRIPT, ['import-example', 'nodetool-base', 'Image Gen'], { cwd: dir });
  await s.close();
  assert.equal(first.code, 0, first.stderr);
  assert.equal(first.json.id, 'new1');
  assert.equal(first.json.reused, false);
  assert.equal(s.calls.find((c) => c.method === 'POST').json.id, undefined);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'engine.json'))).nodetool_workflows, { 'Image Gen': 'new1' });
  assert.equal(second.json.reused, true);
  assert.equal(s.calls.filter((c) => c.method === 'POST').length, 1);
});

test('run downloads an asset uri output with a provenance sidecar', async () => {
  const s = await serve(({ method, url }, res) => {
    if (url === '/api/workflows/wf1') return WF;
    if (method === 'POST' && url === '/api/workflows/wf1/run') {
      return {
        job_id: 'job9', workflow_id: 'wf1', status: 'completed', error: null,
        outputs: { image: { type: 'image', uri: '/api/storage/abc123', asset_id: 'a1' }, caption: 'a red bike', count: 1 },
      };
    }
    if (url === '/api/storage/abc123') { res.writeHead(200, { 'content-type': 'image/png' }); res.end(PNG); return; }
  });
  const dir = project({ nodetool_url: s.url });
  fs.writeFileSync(path.join(dir, 'params.json'), JSON.stringify({ prompt: 'a red bike on a pier' }));
  const r = await run(SCRIPT, ['run', 'wf1', '--params', 'params.json', '--slug', 'Hero Bike', '--record', 'records/11-generative.v1.md'], { cwd: dir });
  await s.close();
  assert.equal(r.code, 0, r.stderr);
  assert.equal(s.calls.find((c) => c.url === '/api/workflows/wf1/run').text, '{"params":{"prompt":"a red bike on a pier"}}');

  const img = r.json.files.find((f) => f.node === 'image');
  assert.equal(path.dirname(img.path), path.join(fs.realpathSync(dir), 'generated', 'nodetool'));
  assert.match(path.basename(img.path), /^\d{8}-\d{6}-hero-bike\.png$/);
  assert.deepEqual(fs.readFileSync(img.path), PNG);
  const side = JSON.parse(fs.readFileSync(img.sidecar));
  assert.equal(img.sidecar, img.path + '.json');
  assert.equal(side.tool, 'nodetool');
  assert.equal(side.model, 'openrouter/img-1');
  assert.equal(side.prompt, 'a red bike on a pier');
  assert.deepEqual(side.inputs, { prompt: 'a red bike on a pier' });
  assert.deepEqual(side.source_ids, { workflow_id: 'wf1', workflow_name: 'Hero Shot', job_id: 'job9', node: 'image', asset_id: 'a1' });
  assert.equal(side.engine_record, 'records/11-generative.v1.md');
  assert.ok(side.created);
  assert.equal(side.cost_if_known, null);

  const txt = r.json.files.find((f) => f.node === 'caption');
  assert.equal(fs.readFileSync(txt.path, 'utf8'), 'a red bike');
  assert.ok(fs.existsSync(txt.sidecar));
  assert.deepEqual(r.json.values, { count: 1 });
});

test('run reports a failed job and exits 1', async () => {
  const s = await serve(({ url }) => (url === '/api/workflows/wf1/run' ? { job_id: 'j', status: 'failed', error: 'no provider key', outputs: {} } : undefined));
  const dir = project({ nodetool_url: s.url });
  fs.writeFileSync(path.join(dir, 'p.json'), '{}');
  const r = await run(SCRIPT, ['run', 'wf1', '--params', 'p.json'], { cwd: dir });
  await s.close();
  assert.equal(r.code, 1);
  assert.equal(r.json.error, 'no provider key');
  assert.equal(fs.existsSync(path.join(dir, 'generated')), false);
});

test('a failed download from an external URL does not blame NodeTool', async () => {
  const cdn = await deadUrl();
  const s = await serve(({ url }) => (url === '/api/workflows/wf1/run'
    ? { job_id: 'j', status: 'completed', outputs: { image: { type: 'image', uri: `${cdn}/out.png` } } } : undefined));
  const dir = project({ nodetool_url: s.url });
  fs.writeFileSync(path.join(dir, 'p.json'), '{}');
  const r = await run(SCRIPT, ['run', 'wf1', '--params', 'p.json'], { cwd: dir });
  await s.close();
  assert.equal(r.code, 1);
  assert.doesNotMatch(r.stderr, /not reachable/);
  assert.match(r.stderr, new RegExp(`GET ${cdn}/out\\.png failed \\(ECONNREFUSED\\)`));
});

test('run converts a raw RGBA image output to a real PNG and records it', async () => {
  const raw = Buffer.from([255, 0, 0, 255, 0, 0, 255, 128]); // 2x1: red, half-transparent blue
  const s = await serve(({ url }, res) => {
    if (url === '/api/workflows/wf1/run') {
      return { job_id: 'j', status: 'completed', outputs: { image: {
        type: 'image', mimeType: 'image/x-raw-rgba', width: '2', height: '1', uri: 'asset://raw1.png', data: { 0: 0 },
      } } };
    }
    if (url === '/api/storage/raw1.png') { res.writeHead(200, { 'content-type': 'image/png' }); res.end(raw); return; }
  });
  const dir = project({ nodetool_url: s.url });
  fs.writeFileSync(path.join(dir, 'p.json'), '{}');
  const r = await run(SCRIPT, ['run', 'wf1', '--params', 'p.json'], { cwd: dir });
  await s.close();
  assert.equal(r.code, 0, r.stderr);
  const img = r.json.files[0];
  assert.match(img.path, /\.png$/);
  const png = fs.readFileSync(img.path);
  assert.deepEqual(png.subarray(0, 8), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  assert.equal(png.readUInt32BE(16), 2);
  assert.equal(png.readUInt32BE(20), 1);
  const idat = png.indexOf('IDAT');
  const pixels = zlib.inflateSync(png.subarray(idat + 4, idat + 4 + png.readUInt32BE(idat - 4)));
  assert.deepEqual(pixels, Buffer.concat([Buffer.from([0]), raw]));
  assert.equal(JSON.parse(fs.readFileSync(img.sidecar)).source_ids.converted, 'raw RGBA 2x1 -> PNG');
});
