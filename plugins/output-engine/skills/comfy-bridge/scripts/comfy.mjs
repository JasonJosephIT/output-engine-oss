#!/usr/bin/env node
// Runs the plugin's Comfy Cloud workflows (../../../comfy/workflows) from a project folder or an engine job.
//   comfy.mjs workflows                     each slug: its inputs, its least price, whether it calls a Partner Node, its notes
//   comfy.mjs run <slug> --inputs <json> [--images <json>] --estimate <usd> [--slug <name>] [--out <dir>] [--record <path>]
//   comfy.mjs resume [<job id>] [--slug <name>] [--out <dir>] [--record <path>]   collects a paid job whose run failed or
//                                           was killed before its file landed; without an id, lists such jobs
// --images maps an input to a path inside the project. The estimate, or the workflow's own price for these inputs when
// that is more (lib/comfy.mjs comfyFloor), is reserved on the spend gate first:
// the job's ledger (OE_SPEND_LEDGER) inside an engine job, else the project's spend.jsonl (cap in spend.json).
// Outputs land in <out> (default generated/comfy) as <stamp>-<slug>.<ext>, each with a provenance sidecar.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { dropPending, findEngine, listPending, main, pollEvery, print, readPending, request, retrying, sleep, SpendRefused, stamp, uniquePath,
  writeSidecar } from '../../../lib/common.mjs';
import { PARTNER, comfyFloor, loadWorkflow, resumeComfy, runComfy } from '../../../lib/comfy.mjs';

const WORKFLOWS = process.env.OE_COMFY_WORKFLOWS || path.join(import.meta.dirname, '..', '..', '..', 'comfy', 'workflows');

// a workflow's .md, cut to what an agent needs to pick it: the opening paragraph and the Cost section
const notesOf = (slug) => {
  let md;
  try { md = fs.readFileSync(path.join(WORKFLOWS, `${slug}.md`), 'utf8'); } catch { return null; }
  const about = md.split(/\n\n/).find((p) => p.trim() && !p.startsWith('#'))?.trim() ?? '';
  const cost = md.split(/^## Cost.*$/m)[1]?.trim().split(/\n\n/)[0] ?? '';
  return [about, cost && `Cost: ${cost}`].filter(Boolean).join('\n\n');
};

main(async () => {
  const [cmd, slug, ...rest] = process.argv.slice(2);
  if (cmd === 'workflows') {
    return print(fs.readdirSync(WORKFLOWS).filter((f) => f.endsWith('.map.json')).sort().map((f) => {
      const s = f.slice(0, -'.map.json'.length), { workflow, map } = loadWorkflow({ comfyWorkflows: WORKFLOWS }, { workflow: s });
      return { slug: s, inputs: Object.keys(map), partner: Object.values(workflow).some((n) => PARTNER.test(n?.class_type ?? '')),
        min_usd: comfyFloor({ comfyWorkflows: WORKFLOWS }, { workflow: s }),
        notes: notesOf(s) };
    }));
  }
  const { OE_ENGINE_URL: engine, OE_RUN_TOKEN: token } = process.env;
  if (cmd === 'resume' && !slug) return print(engine && token
    ? await request(engine, '/api/run-comfy', { headers: { authorization: `Bearer ${token}` } })
    : listPending(path.join(findEngine().root, 'generated')).filter((r) => r.tool === 'comfy-cloud'));
  if ((cmd !== 'run' && cmd !== 'resume') || !slug) throw new Error('usage: comfy.mjs workflows | run <slug> --inputs <json> [--images <json>] --estimate <usd> [--slug <name>] [--out <dir>] [--record <path>] | resume [<job id>] [--slug <name>] [--out <dir>] [--record <path>]');
  const { values: o } = parseArgs({ args: rest, options: { inputs: { type: 'string' }, images: { type: 'string' },
    estimate: { type: 'string' }, slug: { type: 'string' }, out: { type: 'string' }, record: { type: 'string' } } });
  const estimate = Number(o.estimate), resume = cmd === 'resume';
  if (!resume && (o.estimate === undefined || !(estimate >= 0))) throw new Error('--estimate <usd> is required: take it from the workflow notes');
  const inputs = JSON.parse(o.inputs ?? '{}'), images = JSON.parse(o.images ?? '{}');
  const eng = findEngine(), root = eng.root;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'oe-comfy-'));
  try {
    // { items: absolute paths, cost }: inside a Mac engine run the engine runs it with its own key in the
    // run's ledger (no agent holds the Comfy key: ADR 0003); elsewhere this script does, with keys.env
    const made = engine && token ? await viaEngine(engine, token, resume ? { resume: slug } : { workflow: slug, inputs, estimate,
      images: Object.fromEntries(Object.entries(images).map(([k, p]) => [k, path.resolve(root, p)])) })
      : await locally(eng, resume ? { resume: slug } : { workflow: slug, inputs, images, estimate }, tmp);
    // what was asked for: this run's arguments, or a resumed job's own
    const asked = made.spec ?? { workflow: slug, inputs, images };
    const out = path.resolve(root, o.out ?? path.join('generated', 'comfy'));
    fs.mkdirSync(out, { recursive: true });
    const name = `${stamp()}-${o.slug ?? asked.workflow}`, files = [];
    for (const item of made.items) {
      const dest = uniquePath(out, name, path.extname(item).slice(1) || 'bin');
      fs.copyFileSync(item, dest); // not a rename: the temp folder may be on another drive
      fs.rmSync(item);
      writeSidecar(dest, { tool: 'comfy-cloud', model: asked.workflow, prompt: asked.inputs.prompt ?? null,
        inputs: Object.entries(asked.images).map(([k, p]) => ({ input: k, path: p })), cost_if_known: made.booked ?? made.cost,
        engine_record: o.record ?? null, ...resume && { source_ids: { comfy_job: slug } } });
      files.push(path.relative(root, dest));
    }
    if (made.job) dropPending(path.join(root, 'generated'), made.job); // filed: nothing left to collect
    print({ files, cost: made.cost, ...made.booked !== undefined && { booked: made.booked } });
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}, 'Comfy Cloud');

// the engine's /api/run-comfy, by the run's token; a refusal is the spend gate's (exit 4)
async function viaEngine(base, token, spec) {
  const headers = { authorization: `Bearer ${token}` };
  const { call } = await request(base, '/api/run-comfy', { method: 'POST', json: spec, headers });
  for (;;) {
    const r = await retrying(() => request(base, `/api/run-comfy/${call}`, { headers }));
    if (r.state === 'done') return r;
    if (r.state === 'refused') throw new SpendRefused(r.error);
    if (r.state === 'failed') throw new Error(r.error);
    await sleep(pollEvery(1000));
  }
}

// the run (or the resume) here, with the keys file's key, on the project's ledger (or the job's, OE_SPEND_LEDGER)
async function locally(eng, spec, tmp) {
  const config = { comfyUrl: process.env.OE_COMFY_URL || eng.cfg.comfy_url || 'https://cloud.comfy.org',
    comfyWorkflows: WORKFLOWS, comfyPollMs: Number(process.env.OE_POLL_MS) || 2000, comfyTimeoutMs: 3_600_000,
    comfyEstimate: spec.estimate, comfyUsdPerGpuSecond: 0.00126,
    keysFile: (process.env.OE_KEYS_FILE || eng.cfg.keys_file || '~/.config/output-engine/keys.env').replace(/^~(?=\/|$)/, os.homedir()) };
  fs.mkdirSync(path.join(tmp, 'items'));
  const ctl = { ledger: process.env.OE_SPEND_LEDGER || path.join(eng.root, 'spend.jsonl'), job: process.env.OE_JOB ?? null,
    run: process.env.OE_RUN ? Number(process.env.OE_RUN) : null, signal: new AbortController().signal,
    pending: path.join(eng.root, 'generated'), keep: true };
  const record = spec.resume && readPending(ctl.pending, spec.resume);
  const made = await (record ? resumeComfy(config, record, tmp, ctl) : runComfy(config, spec, tmp, eng.root, ctl)).catch((e) => {
    throw e.pending ? new Error(`${e.message}. It is paid for: collect it with comfy.mjs resume ${e.pending}, don't run it again`) : e;
  });
  return { ...made, items: made.items.map((f) => path.join(tmp, 'items', f)), ...record && { spec: record.spec } };
}
