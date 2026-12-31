#!/usr/bin/env node
// Final video clips on Higgsfield's Kling 4.0, through the logged-in `higgsfield` CLI (subscription credits).
//   higgsfield.mjs cost --image <path> --prompt <text> [--duration 5] [--aspect 16:9] [--resolution 1080p] [--ref <path>]...
//   higgsfield.mjs run  (the same) [--slug <name>] [--out <dir>] [--record <path>]
//   higgsfield.mjs resume [<id>]        collects a paid clip whose run failed or was killed; without an id, lists them
// With --ref the clip is reference-to-video (up to 8 refs), else image-to-video from --image as the first frame.
// run reserves credits × higgsfield_usd_per_credit (engine.json; default 0.095 = Starter $19 / 200 credits) on the
// spend gate: the job's ledger (OE_SPEND_LEDGER) inside an engine job, else the project's spend.jsonl. Kling 4.0
// returns slightly off sizes (1924×1076), so the clip is scaled to the exact frame size before it is filed.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { dropPending, findEngine, listPending, main, print, readPending, reserve, round, settle, settleIfOpen, stamp, uniquePath,
  writeSidecar } from '../../../lib/common.mjs';
import { createJob, downloadResult, hf, resumeJob, usdPerCredit } from '../../../lib/higgsfield.mjs';

const MODEL = 'kling4_0';
const SIZES = { '1080p': { '16:9': [1920, 1080], '9:16': [1080, 1920], '1:1': [1080, 1080] },
  '720p': { '16:9': [1280, 720], '9:16': [720, 1280], '1:1': [720, 720] } };
const USAGE = 'usage: higgsfield.mjs cost|run --image <path> --prompt <text> [--duration 5] [--aspect 16:9] '
  + '[--resolution 1080p] [--ref <path>]... [--slug <name>] [--out <dir>] [--record <path>] | resume [<id>]';
const TOOL = 'higgsfield-clip', MINUTES = 30;

// A job that ended, filed: downloaded, scaled to the exact frame size, with its sidecar. Returns what to print.
async function file(root, record, job) {
  const { size: [w, h], request: o, credits, usd } = record;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'oe-higgsfield-'));
  try {
    const got = await downloadResult(job.result_url), raw = path.join(tmp, 'raw.mp4');
    fs.writeFileSync(raw, got.buf);
    const out = path.resolve(root, o.out ?? path.join('generated', 'higgsfield'));
    const dest = uniquePath(out, `${stamp()}-${o.slug ?? 'clip'}`, 'mp4');
    const f = spawnSync('ffmpeg', ['-nostdin', '-y', '-v', 'error', '-i', raw, '-vf', `scale=${w}:${h},setsar=1`,
      '-c:v', 'libx264', '-crf', '16', '-pix_fmt', 'yuv420p', '-c:a', 'copy', '-movflags', '+faststart', dest], { encoding: 'utf8' });
    if (f.error?.code === 'ENOENT') throw new Error('ffmpeg not found; install it (brew install ffmpeg)');
    if (f.status !== 0) throw new Error(`ffmpeg failed: ${f.stderr.trim().split('\n').pop()}`);
    writeSidecar(dest, { tool: 'higgsfield', model: MODEL, prompt: record.prompt, cost_if_known: usd, engine_record: o.record ?? null,
      inputs: [{ input: 'start_image', path: o.image }, ...o.ref.map((p) => ({ input: 'image_reference', path: p }))],
      source_ids: { higgsfield_job: job.id, credits } });
    return { file: path.relative(root, dest), credits, cost: usd, size: `${w}x${h}` };
  } catch (e) {
    throw new Error(`higgsfield job ${job.id} finished but ${e.message}. It is paid for: collect it with higgsfield.mjs resume ${record.id}, or from ${job.result_url}`);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}
const done = (job) => job?.status === 'completed' && job.result_url;

async function resume(id) {
  const { root } = findEngine(), dir = path.join(root, 'generated');
  if (!id) return print(listPending(dir).filter((r) => r.tool === TOOL));
  const record = readPending(dir, id), job = await resumeJob(record, dir, { minutes: MINUTES });
  // the run booked it already, or died first and left its reservation open
  const book = (usd) => settleIfOpen({ ledger: record.ledger, id, usd });
  if (!done(job)) {
    book(0);
    dropPending(dir, id);
    throw new Error(job ? `higgsfield job ${job.id}: ${job.status}` : `Higgsfield never took job ${id}: nothing to collect, run it again`);
  }
  book(record.usd);
  const made = await file(root, record, job);
  dropPending(dir, id);
  print({ ...made, cost: 0, booked: record.usd });
}

main(async () => {
  const [cmd, ...rest] = process.argv.slice(2);
  if (cmd === 'resume') return resume(rest[0]);
  if (cmd !== 'cost' && cmd !== 'run') throw new Error(USAGE);
  const { values: o } = parseArgs({ args: rest, options: { image: { type: 'string' }, prompt: { type: 'string' },
    duration: { type: 'string', default: '5' }, aspect: { type: 'string', default: '16:9' },
    resolution: { type: 'string', default: '1080p' }, ref: { type: 'string', multiple: true, default: [] },
    slug: { type: 'string' }, out: { type: 'string' }, record: { type: 'string' } } });
  const size = SIZES[o.resolution]?.[o.aspect];
  if (!o.image || !o.prompt || !size) throw new Error(USAGE);
  const eng = findEngine(), root = eng.root;
  for (const p of [o.image, ...o.ref]) if (!fs.existsSync(path.resolve(root, p))) throw new Error(`no such file: ${p}`);
  const params = [MODEL, '--mode', o.ref.length ? 'reference-to-video' : 'image-to-video', '--prompt', o.prompt,
    '--start-image', path.resolve(root, o.image), ...o.ref.flatMap((p) => ['--image-references', path.resolve(root, p)]),
    '--duration', o.duration, '--resolution', o.resolution, '--aspect_ratio', o.aspect];
  const { credits } = hf(['generate', 'cost', ...params]);
  const usd = round(credits * usdPerCredit(eng.cfg));
  if (cmd === 'cost') return print({ model: MODEL, credits, usd });

  const ledger = process.env.OE_SPEND_LEDGER || path.join(root, 'spend.jsonl');
  const id = reserve({ ledger, usd, provider: 'higgsfield', job: process.env.OE_JOB ?? null,
    run: process.env.OE_RUN ? Number(process.env.OE_RUN) : null, note: `${MODEL} ${o.duration}s ${o.resolution}` });
  const dir = path.join(root, 'generated'), record = { id, tool: TOOL, resume: 'higgsfield.mjs', prompt: o.prompt, usd, credits, ledger, size,
    request: { image: o.image, ref: o.ref, slug: o.slug, out: o.out, record: o.record } };
  let cost = 0;
  try {
    const job = await createJob(params, record, dir, { minutes: MINUTES, interval: '10s' }).catch((e) => { cost = e.cost ?? usd; throw e; });
    if (!done(job)) {
      dropPending(dir, id);
      throw new Error(`higgsfield job ${job?.id}: ${job?.status ?? 'no result'}`);
    }
    cost = usd; // a finished job is charged its quoted credits; a failed one is refunded
    const made = await file(root, record, job);
    dropPending(dir, id);
    print(made);
  } finally {
    settle({ ledger, id, usd: cost });
  }
}, 'Higgsfield CLI', 'Install it, then run `higgsfield auth login`.');
