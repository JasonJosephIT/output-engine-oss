#!/usr/bin/env node
// Quick one-shot image or video on whichever engine is active.
//   quick.mjs engine [--set <name>]
//   quick.mjs cost --kind image|video [--duration 5] [--engine <name>] [--model <id>]
//   quick.mjs run  --kind image|video --prompt <text> [--image <path>]... [--video <path>] [--video-at last|first|<s>]
//                  [--last-image <path>] [--aspect 16:9] [--duration 5] [--engine <name>] [--model <id>] [--variant <v>]
//                  [--slug <name>] [--out <dir>] [--record <path>]
//   quick.mjs resume [<id>]            collects a paid job whose run failed or was killed; without an id, lists them
// The engine is --engine, else engine.json `quick_engine`, else openrouter. openrouter makes images with Nano
// Banana Pro (chat completions, refs as base64 data URLs) and clips with Kling 3.0 Std (/videos, image 1 as the
// first frame). higgsfield makes images through the logged-in CLI (Nano Banana Pro, credits) and hands clips to the
// higgsfield-bridge script (Kling 4.0, 1080p); refs are uploaded only on run. A --video input gives
// one frame (its last, by default) that joins the image inputs. run reserves the model's price (or --estimate, when
// that is more: it can't go under the price; for a model not in PRICES, not under the dearest one) on the spend gate
// (OE_SPEND_LEDGER inside an engine job, else the project's spend.jsonl) and settles at the reported cost.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { HttpError, dropPending, extForType, findEngine, listPending, loadKeys, main, maybeBought, poll, pollEvery, print,
  readPending, request, reserve, retrying, round, saveEngine, savePending, settle, settleIfOpen, slugify, stamp, uniquePath, writeSidecar }
  from '../../../lib/common.mjs';
import { createJob, downloadResult, hf, resumeJob, usdPerCredit } from '../../../lib/higgsfield.mjs';

const MODELS = { image: 'google/gemini-3-pro-image', video: 'kwaivgi/kling-v3.0-std' };
// USD reserved per call: a flat price per image; per second (billed for at least 5 s) per clip
const PRICES = { 'google/gemini-3-pro-image': { flat: 0.16 }, 'google/gemini-2.5-flash-image': { flat: 0.04 },
  'kwaivgi/kling-v3.0-std': { perSec: 0.084 }, 'kwaivgi/kling-v3.0-pro': { perSec: 0.112 } };
const ENGINES = { openrouter: ['image', 'video'], higgsfield: ['image', 'video'] };
const HIGGSFIELD = path.join(import.meta.dirname, '..', '..', 'higgsfield-bridge', 'scripts', 'higgsfield.mjs');
const USAGE = 'usage: quick.mjs engine [--set <name>] | cost|run --kind image|video [--prompt <text>] [--image <path>]... '
  + '[--video <path>] [--video-at last|first|<s>] [--last-image <path>] [--aspect 16:9] [--duration 5] [--engine <name>] '
  + '[--model <id>] [--variant <v>] [--estimate <usd>] [--slug <name>] [--out <dir>] [--record <path>] | resume [<id>]';
const MIME = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif' };

// The agent types --estimate, so it can raise the price below but never lower it (OE-R01). A model with no known price
// is reserved at least at the dearest known one of its kind; the reported cost is what gets booked.
const estimate = (kind, model, duration, given) => {
  const price = (p) => p.flat ?? p.perSec * Math.max(5, duration), known = PRICES[model];
  if (!known && given == null) throw new Error(`no price known for ${model}; pass --estimate <usd>`);
  const least = known ? price(known) : Math.max(...Object.values(PRICES).filter((p) => (kind === 'image') === ('flat' in p)).map(price));
  return round(Math.max(given == null ? 0 : Number(given), least));
};

const TOOLS = ['openrouter-video', 'higgsfield-image'];
const extOf = (type, fallback) => { const ext = extForType(type); return ext === 'bin' ? fallback : ext; };

// A Higgsfield image that ended: downloaded and filed with its sidecar. Returns what to print.
async function fileImage(root, record, job) {
  const { request: o, model, credits, usd } = record;
  const got = await downloadResult(job.result_url).catch((e) => {
    throw new Error(`higgsfield job ${job.id} finished but ${e.message}. It is paid for: collect it with quick.mjs resume ${record.id}, or from ${job.result_url}`);
  });
  const dest = uniquePath(path.resolve(root, o.out ?? path.join('generated', 'quick')), `${stamp()}-${slugify(o.slug ?? 'image')}`,
    extOf(got.type, path.extname(new URL(job.result_url).pathname).slice(1) || 'png'));
  fs.writeFileSync(dest, got.buf);
  writeSidecar(dest, { tool: 'higgsfield', model, prompt: record.prompt, cost_if_known: usd, engine_record: o.record ?? null, inputs: o.inputs,
    source_ids: { higgsfield_job: job.id, credits, aspect: o.aspect, ...(o.variant && { variant: o.variant }) } });
  return { file: path.relative(root, dest), engine: 'higgsfield', model, credits, cost: usd };
}
const finished = (job) => job?.status === 'completed' && job.result_url;

const openRouter = (cfg) => {
  const key = process.env.OPENROUTER_API_KEY || loadKeys(cfg).keys.OPENROUTER_API_KEY;
  if (!key) throw new Error('OPENROUTER_API_KEY is missing from the keys file (~/.config/output-engine/keys.env)');
  return { api: process.env.OE_OPENROUTER_URL || cfg.openrouter_url || 'https://openrouter.ai/api/v1', headers: { authorization: `Bearer ${key}` } };
};

// Waits for a submitted OpenRouter video and files it. Returns what to print. An error's `cost` is what to book: 0 for a
// job that ended without a clip (its pending record is dropped), else its price, and the message says how to collect it.
async function collectVideo(root, record, dir, { api, headers }) {
  const { id, usd, model, request: o } = record;
  let ended = false;
  try {
    const job = await poll(async () => {
      const j = await retrying(() => request(api, `/videos/${id}`, { headers }));
      return ['completed', 'failed', 'cancelled', 'expired'].includes(j.status) && j;
    }, { every: pollEvery(10_000), timeoutMs: 30 * 60_000, what: `openrouter video ${id}` });
    if (job.status !== 'completed') { ended = true; throw new Error(`openrouter video ${id}: ${job.status} ${JSON.stringify(job.error ?? '').slice(0, 300)}`); }
    const cost = job.usage?.cost ?? job.cost ?? usd;
    const v = await retrying(async () => {
      const r = await request(api, `/videos/${id}/content?index=0`, { headers, raw: true, timeoutMs: 300_000 });
      if (r.status !== 200) throw new HttpError(`download HTTP ${r.status}`, r.status);
      return r;
    });
    const dest = uniquePath(path.resolve(root, o.out ?? path.join('generated', 'quick')), `${stamp()}-${slugify(o.slug ?? 'video')}`,
      extOf(v.type || 'video/mp4', 'mp4'));
    fs.writeFileSync(dest, v.buf);
    writeSidecar(dest, { tool: 'openrouter', model, prompt: record.prompt, cost_if_known: cost, engine_record: o.record ?? null, inputs: o.inputs,
      source_ids: { openrouter_id: id, aspect: o.aspect, duration: o.duration } });
    dropPending(dir, id);
    return { file: path.relative(root, dest), engine: 'openrouter', model, cost };
  } catch (e) {
    if (ended || e.status === 404) dropPending(dir, id);
    if (ended) throw Object.assign(e, { cost: 0 });
    throw Object.assign(new Error(`${e.message}${e.status === 404 ? '' : `; openrouter video ${id} is submitted and $${usd} is booked: collect it with quick.mjs resume ${id}, don't run it again`}`), { cost: usd, over: e.status === 404 });
  }
}

// Collects a pending job. Nothing is bought: its run booked it, or died first and left the reservation open.
async function resume(eng, id) {
  const root = eng.root, dir = path.join(root, 'generated');
  if (!id) return print(listPending(dir).filter((r) => TOOLS.includes(r.tool)));
  const record = readPending(dir, id), book = (usd) => settleIfOpen({ ledger: record.ledger, id: record.reservation ?? id, usd });
  if (record.tool === 'openrouter-video') {
    const made = await collectVideo(root, record, dir, openRouter(eng.cfg)).catch((e) => { if (e.cost === 0 || e.over) book(e.cost); throw e; });
    book(made.cost);
    return print({ ...made, cost: 0, booked: record.usd });
  }
  if (record.tool !== 'higgsfield-image') throw new Error(`${id} is a ${record.tool} job: collect it with that bridge's own resume`);
  const job = await resumeJob(record, dir, { minutes: 10 });
  if (!finished(job)) {
    book(0);
    dropPending(dir, id);
    throw new Error(job ? `higgsfield job ${job.id}: ${job.status}` : `Higgsfield never took job ${id}: nothing to collect, run it again`);
  }
  book(record.usd);
  const made = await fileImage(root, record, job);
  dropPending(dir, id);
  print({ ...made, cost: 0, booked: record.usd });
}

// one frame of a video as a png in tmp: last (default), first, or at a time in seconds
function frameOf(video, at, tmp) {
  const out = path.join(tmp, `frame-${path.basename(video)}-${at}.png`);
  const seek = at === 'last' ? ['-sseof', '-0.1'] : ['-ss', at === 'first' ? '0' : String(Number(at))];
  const f = spawnSync('ffmpeg', ['-nostdin', '-y', '-v', 'error', ...seek, '-i', video, '-frames:v', '1', '-update', '1', out],
    { encoding: 'utf8' });
  if (f.error?.code === 'ENOENT') throw new Error('ffmpeg not found; install it (brew install ffmpeg)');
  if (f.status !== 0 || !fs.existsSync(out)) throw new Error(`could not take the ${at} frame of ${video}: ${f.stderr.trim()}`);
  return out;
}

const dataUrl = (file) => `data:${MIME[path.extname(file).toLowerCase()] ?? 'image/png'};base64,${fs.readFileSync(file).toString('base64')}`;

main(async () => {
  const [cmd, ...rest] = process.argv.slice(2);
  if (cmd === 'resume') return resume(findEngine(), rest[0]);
  const { values: o } = parseArgs({ args: rest, options: { kind: { type: 'string' }, prompt: { type: 'string' },
    image: { type: 'string', multiple: true, default: [] }, video: { type: 'string' }, 'video-at': { type: 'string', default: 'last' },
    'last-image': { type: 'string' }, aspect: { type: 'string', default: '16:9' }, duration: { type: 'string', default: '5' },
    engine: { type: 'string' }, model: { type: 'string' }, variant: { type: 'string' }, estimate: { type: 'string' }, set: { type: 'string' },
    slug: { type: 'string' }, out: { type: 'string' }, record: { type: 'string' } } });
  const eng = findEngine(), root = eng.root;
  const name = o.engine ?? eng.cfg.quick_engine ?? 'openrouter';

  if (cmd === 'engine') {
    if (o.set) {
      if (!ENGINES[o.set]) throw new Error(`unknown engine ${o.set}; known: ${Object.keys(ENGINES).join(', ')}`);
      if (!eng.file) throw new Error('no engine.json here; pass --engine on each run instead');
      eng.cfg.quick_engine = o.set;
      saveEngine(eng);
    }
    const active = o.set ?? name;
    return print({ engine: active, source: o.set ? 'set' : o.engine ? 'flag' : eng.cfg.quick_engine ? 'engine.json' : 'default',
      kinds: ENGINES[active] ?? [], known: Object.keys(ENGINES) });
  }
  if ((cmd !== 'cost' && cmd !== 'run') || !['image', 'video'].includes(o.kind)) throw new Error(USAGE);
  if (!ENGINES[name]) throw new Error(`unknown engine ${name}; known: ${Object.keys(ENGINES).join(', ')}`);
  if (!ENGINES[name].includes(o.kind)) throw new Error(`the ${name} engine does not make ${o.kind}s; use --engine openrouter`);
  if (o.variant && !(name === 'higgsfield' && o.kind === 'image')) throw new Error('--variant is for higgsfield images only (e.g. flux_2 pro|flex|max)');
  const duration = Number(o.duration);
  if (o.kind === 'video' && !(duration >= 3 && duration <= 15) && name === 'openrouter') throw new Error('--duration takes 3–15 s on openrouter');

  // inputs: the images in order, then the video's frame
  const inputs = [...o.image, ...(o['last-image'] ? [o['last-image']] : []), ...(o.video ? [o.video] : [])];
  for (const p of inputs) if (!fs.existsSync(path.resolve(root, p))) throw new Error(`no such file: ${p}`);

  const ledger = process.env.OE_SPEND_LEDGER || path.join(root, 'spend.jsonl');
  const gate = (usd, provider, note) => reserve({ ledger, usd, provider, job: process.env.OE_JOB ?? null,
    run: process.env.OE_RUN ? Number(process.env.OE_RUN) : null, note });

  if (name === 'higgsfield' && o.kind === 'image') {
    const model = o.model ?? eng.cfg.quick_higgsfield_image_model ?? 'nano_banana_pro';
    const params = [model, '--prompt', o.prompt ?? '-', '--aspect_ratio', o.aspect, ...(o.variant ? ['--variant', o.variant] : [])];
    const { credits } = hf(['generate', 'cost', ...params]); // quoted without refs: nothing is uploaded before run
    const usd = round(credits * usdPerCredit(eng.cfg));
    if (cmd === 'cost') return print({ engine: name, model, ...(o.variant && { variant: o.variant }), credits, usd });
    if (!o.prompt) throw new Error(USAGE);
    const id = gate(usd, 'higgsfield', `${model} image`), dir = path.join(root, 'generated');
    const record = { id, tool: 'higgsfield-image', resume: 'quick.mjs', prompt: o.prompt, model, usd, credits, ledger, request: { aspect: o.aspect,
      variant: o.variant, slug: o.slug, out: o.out, record: o.record,
      inputs: [...o.image.map((p) => ({ input: 'image_reference', path: p })), ...(o.video ? [{ input: 'video_frame', path: o.video, at: o['video-at'] }] : [])] } };
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'oe-quick-'));
    let cost = 0;
    try {
      const imgs = [...o.image.map((p) => path.resolve(root, p)), ...(o.video ? [frameOf(path.resolve(root, o.video), o['video-at'], tmp)] : [])];
      const job = await createJob([...params, ...imgs.flatMap((p) => ['--image-references', p])], record, dir, { minutes: 10, interval: '5s' })
        .catch((e) => { cost = e.cost ?? usd; throw e; });
      if (!finished(job)) {
        dropPending(dir, id);
        throw new Error(`higgsfield job ${job?.id}: ${job?.status ?? 'no result'}`);
      }
      cost = usd; // a finished job is charged its quoted credits; a failed one is refunded
      const made = await fileImage(root, record, job);
      dropPending(dir, id);
      return print(made);
    } finally {
      settle({ ledger, id, usd: cost });
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }

  if (name === 'higgsfield') {
    // the bridge owns its quote, gate, size fix and sidecar; a video input becomes its start frame when no image is given
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'oe-quick-'));
    try {
      const imgs = [...o.image, ...(o.video ? [frameOf(path.resolve(root, o.video), o['video-at'], tmp)] : [])];
      if (cmd === 'run' && !imgs.length) throw new Error('higgsfield needs a start image: pass --image or --video');
      const args = [cmd, '--image', imgs[0] ?? '-', '--prompt', o.prompt ?? '-', '--duration', o.duration, '--aspect', o.aspect,
        ...imgs.slice(1).flatMap((p) => ['--ref', p]), ...['slug', 'out', 'record'].flatMap((k) => o[k] ? [`--${k}`, o[k]] : [])];
      if (cmd === 'cost' && !imgs.length) return print({ engine: name, model: 'kling4_0', usd: null, note: 'pass --image for a quote' });
      const r = spawnSync(process.execPath, [HIGGSFIELD, ...args], { cwd: root, stdio: 'inherit' });
      process.exitCode = r.status ?? 1;
      return;
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  }

  const model = o.model ?? eng.cfg[`quick_${o.kind}_model`] ?? MODELS[o.kind];
  const usd = estimate(o.kind, model, duration, o.estimate);
  if (cmd === 'cost') return print({ engine: name, model, usd });
  if (!o.prompt) throw new Error(USAGE);

  const or = openRouter(eng.cfg), { api, headers } = or;
  const id = gate(usd, 'openrouter', `${model} ${o.kind}`);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'oe-quick-'));
  let cost = 0;
  const warnings = [];
  try {
    const imgs = [...o.image.map((p) => path.resolve(root, p)), ...(o.video ? [frameOf(path.resolve(root, o.video), o['video-at'], tmp)] : [])];
    const inputsUsed = [...o.image.map((p) => ({ input: 'image', path: p })), ...(o['last-image'] ? [{ input: 'last_frame', path: o['last-image'] }] : []),
      ...(o.video ? [{ input: 'video_frame', path: o.video, at: o['video-at'] }] : [])];
    // the paid call: a refusal, or one that never left, costs nothing; a lost answer may still have been billed
    const buy = async (route, init) => {
      cost = usd;
      try { return await request(api, route, { method: 'POST', headers, ...init }); }
      catch (e) {
        if (!maybeBought(e)) { cost = 0; throw e; }
        throw new Error(`${e.message}; OpenRouter may have taken it, so $${usd} is booked: check openrouter.ai/activity before running it again`);
      }
    };
    if (o.kind === 'image') {
      const content = [{ type: 'text', text: o.prompt }, ...imgs.map((f) => ({ type: 'image_url', image_url: { url: dataUrl(f) } }))];
      const j = await buy('/chat/completions', { timeoutMs: 300_000, json: { model,
        modalities: ['image', 'text'], image_config: { aspect_ratio: o.aspect }, usage: { include: true },
        messages: [{ role: 'user', content }] } });
      const url = j.choices?.[0]?.message?.images?.[0]?.image_url?.url;
      cost = j.usage?.cost ?? usd;
      if (!url) throw new Error(`no image returned: ${JSON.stringify(j.choices?.[0]?.message?.content ?? j).slice(0, 300)}`);
      const dest = uniquePath(path.resolve(root, o.out ?? path.join('generated', 'quick')), `${stamp()}-${slugify(o.slug ?? 'image')}`,
        extOf(url.slice(5, url.indexOf(';')), 'png'));
      fs.writeFileSync(dest, Buffer.from(url.split(',')[1], 'base64'));
      writeSidecar(dest, { tool: 'openrouter', model, prompt: o.prompt, cost_if_known: cost, engine_record: o.record ?? null, inputs: inputsUsed,
        source_ids: { openrouter_id: j.id ?? null, aspect: o.aspect } });
      print({ file: path.relative(root, dest), engine: name, model, cost });
    } else {
      if (imgs.length > 1) warnings.push(`Kling on OpenRouter takes one start frame; ${imgs.length - 1} extra image input(s) were not sent`);
      const frames = [...(imgs[0] ? [{ type: 'image_url', image_url: { url: dataUrl(imgs[0]) }, frame_type: 'first_frame' }] : []),
        ...(o['last-image'] ? [{ type: 'image_url', image_url: { url: dataUrl(path.resolve(root, o['last-image'])) }, frame_type: 'last_frame' }] : [])];
      const job = await buy('/videos', { json: { model, prompt: o.prompt, duration,
        resolution: '720p', aspect_ratio: o.aspect, generate_audio: false, ...(frames.length && { frame_images: frames }) } });
      // submitted: billed unless the job fails, and on record until its clip lands
      if (!job.id) throw new Error(`OpenRouter gave no video id, so $${usd} is booked: check openrouter.ai/activity before running it again`);
      const dir = path.join(root, 'generated');
      const record = savePending(dir, { id: job.id, tool: 'openrouter-video', reservation: id, ledger, usd, model, prompt: o.prompt,
        request: { aspect: o.aspect, duration, slug: o.slug, out: o.out, record: o.record, inputs: inputsUsed } });
      const made = await collectVideo(root, record, dir, or).catch((e) => { cost = e.cost; throw e; });
      cost = made.cost;
      print({ ...made, ...(warnings.length && { warnings }) });
    }
  } finally {
    settle({ ledger, id, usd: cost });
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}, 'OpenRouter', 'Check the network, or OE_OPENROUTER_URL.');
