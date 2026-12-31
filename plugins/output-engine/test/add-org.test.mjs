import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { run } from './_helpers.mjs';

const SCRIPT = 'add-org/scripts/org.mjs';
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const put = (root, rel, text = 'x') => {
  const f = path.join(root, rel);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, text);
};
// config dir (workspaces.json) and org root are always temp folders, never the user's
const envs = () => ({ OE_CONFIG_DIR: tmp('oe-cfg-'), OE_ORG_ROOT: tmp('oe-orgs-') });

// a small website-shaped repo with brand material, cast refs and noise that must be skipped
function site() {
  const root = tmp('oe-site-');
  fs.mkdirSync(path.join(root, '.git'));
  put(root, 'README.md', '# Example Brand\n\nA yacht brand.\n');
  put(root, 'package.json', JSON.stringify({ name: '@acme/example-brand-web' }));
  put(root, 'DESIGN.md', '# Design\n');
  put(root, 'public/logo.svg', '<svg/>');
  put(root, 'public/favicon.ico');
  put(root, 'public/apple-touch-icon.png');
  put(root, 'src/fonts/Canela-Regular.woff2');
  put(root, 'tailwind.config.js', "module.exports = { theme: { extend: { colors: { navy: '#0B1F3A', sand: '#E8DCC4' } } } }");
  put(root, 'src/styles.css', ':root { --brand-gold: #C9A227; --text: #111; }\nbody { color: #0b1f3a; }');
  put(root, 'brand/press-kit.pdf');
  put(root, 'characters/captain-lou/front.png');
  put(root, 'characters/captain-lou/side.png');
  put(root, 'locations/harbour-bar/wide.jpg');
  put(root, 'node_modules/some-lib/logo.png');
  put(root, 'dist/logo.svg');
  fs.mkdirSync(path.join(root, 'src', 'pages'), { recursive: true });
  return root;
}

test('scan finds the project root from a subfolder and reports its brand material', async () => {
  const root = site();
  const r = await run(SCRIPT, ['scan'], { cwd: path.join(root, 'src', 'pages'), env: envs() });
  assert.equal(r.code, 0, r.stderr);
  const s = r.json;
  assert.equal(s.project.root, root);
  assert.equal(s.project.name, 'Example Brand');
  assert.equal(s.project.name_from, 'README.md');
  assert.equal(s.project.suggested_id, 'example-brand');
  assert.deepEqual(s.design_docs, ['DESIGN.md']);
  assert.deepEqual(s.logos, ['public/logo.svg']);
  assert.deepEqual(s.favicons, ['public/apple-touch-icon.png', 'public/favicon.ico']);
  assert.deepEqual(s.fonts, ['src/fonts/Canela-Regular.woff2']);
  const hexes = s.colors.map((c) => c.value);
  for (const h of ['#0b1f3a', '#e8dcc4', '#c9a227']) assert.ok(hexes.includes(h), h);
  assert.equal(new Set(hexes).size, hexes.length, 'colours are deduplicated');
  assert.deepEqual(s.colors.find((c) => c.value === '#c9a227'), { value: '#c9a227', name: 'brand-gold', source: 'src/styles.css' });
  assert.deepEqual(s.brand_dirs, ['brand']);
  assert.deepEqual(s.cast, [
    { kind: 'characters', dir: 'characters', items: [{ slug: 'captain-lou', images: 2 }] },
    { kind: 'settings', dir: 'locations', items: [{ slug: 'harbour-bar', images: 1 }] },
  ]);
  assert.equal(s.existing_org, null);
  assert.equal(s.legacy_project, null);
});

test('add scaffolds output-engine/, records the chosen sources and registers the folder once', async () => {
  const root = site();
  const env = envs();
  const a = await run(SCRIPT, ['add', '--source', 'DESIGN.md', '--source', 'public/logo.svg'], { cwd: root, env });
  assert.equal(a.code, 0, a.stderr);
  const dir = path.join(root, 'output-engine');
  assert.equal(a.json.id, 'example-brand');
  assert.equal(a.json.path, dir);
  assert.equal(a.json.created, true);
  for (const d of ['brand-kit', 'cast/characters', 'cast/props', 'cast/settings', 'projects'])
    assert.ok(fs.statSync(path.join(dir, d)).isDirectory(), d);
  const ws = JSON.parse(fs.readFileSync(path.join(dir, 'workspace.json'), 'utf8'));
  assert.equal(ws.name, 'Example Brand');
  assert.equal(ws.slug, 'example-brand');
  assert.deepEqual(ws.brand_sources, ['DESIGN.md', 'public/logo.svg']);
  assert.match(fs.readFileSync(path.join(dir, '.gitignore'), 'utf8'), /generated\//);
  const registry = path.join(env.OE_CONFIG_DIR, 'workspaces.json');
  assert.deepEqual(JSON.parse(fs.readFileSync(registry, 'utf8')), [{ path: root }]);

  const b = await run(SCRIPT, ['add'], { cwd: root, env });
  assert.equal(b.code, 0, b.stderr);
  assert.equal(b.json.created, false);
  assert.deepEqual(JSON.parse(fs.readFileSync(registry, 'utf8')), [{ path: root }]);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'workspace.json'), 'utf8')).brand_sources,
    ['DESIGN.md', 'public/logo.svg']);
});

test('add on an existing org merges new sources and keeps every other field', async () => {
  const root = site();
  put(root, 'output-engine/workspace.json', JSON.stringify({ name: 'BV', slug: 'bv', created: '2026-01-01', brand_sources: ['DESIGN.md'], notes: 'keep me' }));
  const r = await run(SCRIPT, ['add', '--source', 'public/logo.svg', '--source', 'DESIGN.md'], { cwd: root, env: envs() });
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.json.id, 'bv');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root, 'output-engine', 'workspace.json'), 'utf8')),
    { name: 'BV', slug: 'bv', created: '2026-01-01', brand_sources: ['DESIGN.md', 'public/logo.svg'], notes: 'keep me' });
});

test('add refuses sources outside the project, missing sources, id clashes and a garbage registry', async () => {
  const root = site();
  const env = envs();
  const outside = await run(SCRIPT, ['add', '--source', '../elsewhere.png'], { cwd: root, env });
  assert.equal(outside.code, 1);
  assert.match(outside.stderr, /inside the project/);
  const missing = await run(SCRIPT, ['add', '--source', 'nope.svg'], { cwd: root, env });
  assert.equal(missing.code, 1);
  assert.match(missing.stderr, /nope\.svg/);
  assert.ok(!fs.existsSync(path.join(root, 'output-engine')), 'a refused add writes nothing');

  fs.mkdirSync(path.join(env.OE_ORG_ROOT, 'example-brand'));
  const clash = await run(SCRIPT, ['add'], { cwd: root, env });
  assert.equal(clash.code, 1);
  assert.match(clash.stderr, /example-brand/);
  const renamed = await run(SCRIPT, ['add', '--name', 'Example Brand Web'], { cwd: root, env });
  assert.equal(renamed.code, 0, renamed.stderr);
  assert.equal(renamed.json.id, 'example-brand-web');

  const env2 = envs();
  fs.writeFileSync(path.join(env2.OE_CONFIG_DIR, 'workspaces.json'), '{oops');
  const garbage = await run(SCRIPT, ['add'], { cwd: site(), env: env2 });
  assert.equal(garbage.code, 1);
  assert.match(garbage.stderr, /workspaces\.json/);
  assert.equal(fs.readFileSync(path.join(env2.OE_CONFIG_DIR, 'workspaces.json'), 'utf8'), '{oops');
});

test('an old plugin project folder is reported by scan and recorded by add, never moved', async () => {
  const root = site();
  put(root, 'engine.json', JSON.stringify({ name: 'Spring Launch', slug: 'spring-launch' }));
  put(root, 'brief.md', '# Brief');
  const env = envs();
  const s = await run(SCRIPT, ['scan'], { cwd: root, env });
  assert.deepEqual(s.json.legacy_project, { slug: 'spring-launch', name: 'Spring Launch' });
  const a = await run(SCRIPT, ['add'], { cwd: root, env });
  assert.equal(a.code, 0, a.stderr);
  const ws = JSON.parse(fs.readFileSync(path.join(root, 'output-engine', 'workspace.json'), 'utf8'));
  assert.deepEqual(ws.legacy_projects, [{ path: '.', slug: 'spring-launch' }]);
  assert.ok(fs.existsSync(path.join(root, 'engine.json')) && fs.existsSync(path.join(root, 'brief.md')));
});

test('the engine lists an org that add registered', async (t) => {
  const { createServer } = await import('../../../server.js');
  const base = tmp('oe-engine-');
  const env = { OE_CONFIG_DIR: path.join(base, 'config'), OE_ORG_ROOT: path.join(base, 'orgs') };
  const server = createServer({ dataDir: path.join(base, 'data'), orgRoot: env.OE_ORG_ROOT,
    tokenFile: path.join(env.OE_CONFIG_DIR, 'engine-token') });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => new Promise((r) => server.close(r)));
  const token = fs.readFileSync(path.join(env.OE_CONFIG_DIR, 'engine-token'), 'utf8').trim();
  const root = site();
  const a = await run(SCRIPT, ['add'], { cwd: root, env });
  assert.equal(a.code, 0, a.stderr);
  const deadline = Date.now() + 15_000;
  let list = [];
  while (Date.now() < deadline) {
    const r = await fetch(`http://127.0.0.1:${server.address().port}/api/workspaces`,
      { headers: { authorization: `Bearer ${token}` } });
    list = await r.json();
    if (list.length) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.deepEqual(list.map((w) => [w.id, w.name, w.path]), [['example-brand', 'Example Brand', path.join(root, 'output-engine')]]);
});
