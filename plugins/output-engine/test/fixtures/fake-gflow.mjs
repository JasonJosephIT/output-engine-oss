#!/usr/bin/env node
// A stand-in for the gflow CLI (gflow-cli 0.112.0) for flow-bridge tests: no network, no credits.
// It takes only the options the real `gflow <verb> --help` lists, so a guessed flag fails the test (exit 2).
// FAKE_GFLOW_LOG: a JSONL file, one argv per call. FAKE_GFLOW_MODE: signed-out | expired | fail-trash.
import fs from 'node:fs';
import path from 'node:path';

const argv = process.argv.slice(2), log = process.env.FAKE_GFLOW_LOG, mode = process.env.FAKE_GFLOW_MODE;
const n = log && fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).length + 1 : 1;
if (log) fs.appendFileSync(log, JSON.stringify(argv) + '\n');
const out = (doc, code = 0) => { process.stdout.write(JSON.stringify(doc, null, 2) + '\n'); process.exit(code); };
const usage = (msg) => { process.stderr.write(`Usage: gflow ${argv.slice(0, 2).join(' ')} [OPTIONS]\nError: ${msg}\n`); process.exit(2); };

const GEN_IMAGE = { '--model': 1, '--aspect': 1, '--count': 1, '--out': 1, '--out-file': 1, '--profile': 1, '--project': 1,
  '--project-name': 1, '--reference-entity': 1, '--reference-entity-name': 1, '--output': 1, '--json': 0 };
const GEN_VIDEO = { '--aspect': 1, '--model': 1, '--duration': 1, '--resolution': 1, '--count': 1, '--profile': 1, '--max-credits': 1,
  '--no-max-credits': 0, '--project': 1, '--project-name': 1, '--out-dir': 1, '--out-file': 1, '--output': 1, '--json': 0 };
// verb: { option: takes a value? }
const VERBS = {
  'auth status': { '--profile': 1 },
  'project create': { '--name': 1, '--title': 1, '--project-name': 1, '--profile': 1, '--output': 1, '--json': 0 },
  'image upload': { '--project': 1, '--profile': 1, '--transport': 1, '--output': 1, '--json': 0 },
  'image t2i': GEN_IMAGE,
  'image i2i': { ...GEN_IMAGE, '--ref': 1 },
  'character create': { '--project': 1, '--name': 1, '--face-prompt': 1, '--image': 1, '--body-image': 1, '--model': 1, '--profile': 1, '--output': 1, '--json': 0 },
  'video gen': { ...GEN_VIDEO, '--reference-entity': 1, '--reference-entity-name': 1, '--initial-frame': 1, '--end-frame': 1, '--ref': 1 },
  'video i2v': { ...GEN_VIDEO, '--initial-frame': 1, '--end-frame': 1 },
  'video r2v': { ...GEN_VIDEO, '--ref': 1, '--reference-entity': 1, '--reference-entity-name': 1 },
  'media trash': { '--project': 1, '--profile': 1, '--yes': 0, '--output': 1, '--json': 0 },
};
const IMAGE_MODELS = ['nano2', 'nano21', 'nano2.1', 'nano-2.1', 'nano-pro', 'nano2-lite', 'image4', 'imagen4'];
const VIDEO_MODELS = ['omni-flash', 'omni-1.2-flash', 'omni-1.2', 'veo-lite', 'veo-fast', 'veo-quality', 'veo-lite-lp'];

const verb = argv.slice(0, 2).join(' '), spec = VERBS[verb];
if (!spec) usage(`No such command '${verb}'.`);
const o = {}, pos = [];
for (let i = 2, raw = false; i < argv.length; i++) {
  const a = argv[i];
  if (raw || !a.startsWith('--')) { pos.push(a); continue; }
  if (a === '--') { raw = true; continue; }
  if (!(a in spec)) usage(`No such option: ${a}`);
  (o[a] ??= []).push(spec[a] ? argv[++i] : true);
}
const one = (k) => o[k]?.[0];

if (verb === 'auth status') {
  if (mode === 'signed-out') { process.stdout.write('default: no saved session. Run gflow auth login.\n'); process.exit(1); }
  process.stdout.write('default: session verified\n');
  process.exit(0);
}
if (!o['--json']) usage('the fake answers --json only');
// a session that dies after the status probe: gflow's RFC 9457 envelope, exit 3
if (mode === 'expired') out({ status: 'fail', error: { type: 'https://gflow-cli.dev/errors/auth-expired', title: 'Authentication expired',
  detail: 'The saved Google session is no longer valid.', class: 'AuthExpiredError', exit_code: 3, retryable: false, charged: 'no', next_action: 'reauth' } }, 3);
const file = (p) => { if (!p || !fs.existsSync(p)) usage(`File '${p}' does not exist.`); return p; };
if (verb === 'project create') out({ status: 'ok', project_id: 'proj-new-1', title: one('--name') ?? 'Untitled', profile: 'default' });
const project = one('--project') ?? usage("Missing option '--project'.");
if (verb === 'image upload') {
  const data = fs.readFileSync(file(pos[0]));
  out({ status: 'ok', media_id: `media-${n}`, mime: 'image/png', bytes: data.length, project_id: project, display_name: path.basename(pos[0]), width: null, height: null });
}
if (verb === 'character create') {
  file(one('--image'));
  out({ status: 'ok', character: { entity_id: `entity-${n}`, project_id: project, name: one('--name'), workflow_ids: [], primary_media_ids: [`media-${n}`], voice: null, image_paths: [null] } });
}
if (verb === 'media trash') {
  if (!o['--yes']) usage('confirmation required: pass --yes');
  if (mode === 'fail-trash') out({ status: 'fail', error: { title: 'Media not found', detail: `No media ${pos[0]} in the local catalog.`, exit_code: 1, charged: 'no', next_action: 'fix_input' } }, 1);
  out({ media_id: pos[0], project_id: project, workflow_id: null, profile: 'default', status: 'trashed', archived: true, charged: 'no', route: 'direct', visibility: 'headless' });
}
const image = verb.startsWith('image'), model = one('--model'), prompt = pos[pos.length - 1];
if (model && !(image ? IMAGE_MODELS : VIDEO_MODELS).includes(model)) usage(`Invalid value for '--model': '${model}' is not one of the aliases.`);
if (verb === 'image i2i' && !o['--ref']) usage("Missing option '--ref'.");
if (verb === 'video r2v') { if (!o['--ref'] && !o['--reference-entity']) usage('r2v needs --ref or --reference-entity'); (o['--ref'] ?? []).forEach(file); }
const dest = one('--out-file') ?? usage('the fake needs --out-file');
fs.mkdirSync(path.dirname(dest), { recursive: true });
fs.writeFileSync(dest, `${image ? 'PNG' : 'MP4'} ${prompt}`);
if (image) out({ status: 'ok', command: verb, project_id: project, model, count: 1, images: [{ media_name: `gen-${n}`, workflow_id: `wf-${n}`,
  seed: 1, prompt, model_name_type: model, aspect_ratio: one('--aspect') ?? '9:16', dimensions: { width: 9, height: 16 }, fife_url: null,
  is_signed_url: false, local_path: dest }], route: 'direct', visibility: 'headless', retried: false, ...o['--ref'] && { ref_count: o['--ref'].length } });
out({ status: 'ok', command: verb, media_id: `gen-${n}`, generation_status: 'MEDIA_GENERATION_STATUS_SUCCESSFUL', succeeded: true, local_path: dest,
  failure_reasons: [], error_message: null, request: { model, mode: verb.split(' ')[1], aspect: one('--aspect') ?? '9:16', duration: Number(one('--duration')) || null, count: 1 },
  route: 'direct', visibility: 'headless', retried: false, quoted_credits: 10 });
