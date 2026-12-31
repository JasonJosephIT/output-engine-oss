#!/usr/bin/env node
// Stands in for Blender in tests. `-b --version` prints a version; `--command extension install-file` "installs"
// MPFB 2.0.17 into $BLENDER_USER_EXTENSIONS; otherwise it reads the scene previs.mjs hands it
// (`... -- <scene.json> <out-dir>`) and prints the PREVIS_RESULT line previs.py would, without rendering anything:
// each shot gets a zero look split for every MPFB person it poses. With FAKE_BLENDER_LIMITS (a JSON array of hits) it
// prints PREVIS_LIMITS <hits> and exits 3, as previs.py's pose gate does. With FAKE_BLENDER_LOG set, each call appends
// { argv, env } (env: the BLENDER_USER_* variables set) to that file.
import fs from 'node:fs';
import path from 'node:path';

const argv = process.argv.slice(2);
if (process.env.FAKE_BLENDER_LOG) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.startsWith('BLENDER_USER_')));
  fs.appendFileSync(process.env.FAKE_BLENDER_LOG, `${JSON.stringify({ argv, env })}\n`);
}

if (argv.includes('--version')) console.log('Blender 9.9.9 (fake)');
else if (argv.includes('install-file')) {
  const dir = path.join(process.env.BLENDER_USER_EXTENSIONS, 'user_default', 'mpfb');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'blender_manifest.toml'), 'id = "mpfb"\nversion = "2.0.17"\n');
  console.log('STATUS Installed "mpfb"');
} else if (process.env.FAKE_BLENDER_LIMITS) {
  console.log(`PREVIS_LIMITS ${process.env.FAKE_BLENDER_LIMITS}`);
  process.exitCode = 3;
} else {
  const [scene, out] = argv.slice(argv.indexOf('--') + 1);
  const split = { neck: { yaw: 0, pitch: 0, tilt: 0 }, chest: { yaw: 0, pitch: 0, bend: 0 }, eyes: { yaw: 0, pitch: 0 }, body_turn: 0 };
  const shots = JSON.parse(fs.readFileSync(scene, 'utf8')).shots.map(({ id, poses }) => ({
    id,
    files: Object.fromEntries(['beauty', 'depth', 'lineart'].map((p) => [p, path.join(out, id, `${p}.png`)])),
    depth_range: [1, 2],
    poses: Object.fromEntries(Object.keys(poses).map((n) => [n, { split, notes: [] }])),
  }));
  console.log(`PREVIS_RESULT ${JSON.stringify({ blender: 'fake', blend: path.join(out, 'previs.blend'), shots })}`);
}
