#!/usr/bin/env node
// MiroFish client for a self-hosted backend (engine.json mirofish_url, default http://127.0.0.1:5001).
// `run` walks the whole chain from seed.md + requirement.txt to the report, saving every id to
// <dir>/mirofish-run.json as it goes; running it again with the same --dir resumes where it stopped.
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { main, fail, print, request, findEngine, poll, pollEvery, writeSidecar, Unreachable } from '../../../lib/common.mjs';

const USAGE = 'usage: mirofish.mjs health | run --dir <stress-test-dir> [--platform parallel|twitter|reddit] [--max-rounds 14] [--lang en] [--step-timeout <s>] | '
  + 'report --dir <dir> | interview --dir <dir> --agent <id> --prompt <text>';

let args;
try {
  const s = { type: 'string' };
  args = parseArgs({
    allowPositionals: true,
    options: { dir: s, platform: s, 'max-rounds': s, 'step-timeout': s, agent: s, prompt: s, lang: s },
  });
} catch (e) { fail(`${e.message}. ${USAGE}`); }
const { values: o, positionals: [cmd] } = args;

const eng = findEngine();
const base = (eng.cfg.mirofish_url || 'http://127.0.0.1:5001').replace(/\/+$/, '');

// MiroFish picks its output language from Accept-Language (a locale file name such as en or zh;
// anything else means zh). A run keeps the language it started with.
let lang = o.lang || 'en';
if (!/^[A-Za-z-]{2,10}$/.test(lang)) fail(`--lang must be a locale code such as en or zh. ${USAGE}`);
const useLang = (st) => { lang = st.lang ||= lang; };

// MiroFish wraps answers as {success, data, error}; a stop still finishing answers {success: false, pending: true}.
async function mf(route, opts = {}) {
  const r = await request(base, route, { timeoutMs: 120_000, ...opts, headers: { 'Accept-Language': lang } });
  if (r && r.success === false && !r.pending) throw new Error(`MiroFish ${route}: ${r.error || 'failed'}`);
  return r?.data ?? r;
}
const post = (route, json, opts) => mf(route, { method: 'POST', json, ...opts });

// Default wait per step (seconds); --step-timeout overrides all of them.
const STEP_S = { ontology: 600, graph: 1800, prepare: 1800, simulation: 3600, stop: 900, report: 1800 };
const stepMs = (step) => (Number(o['step-timeout']) || STEP_S[step]) * 1000;
const every = pollEvery(5000);

const dirOf = () => {
  if (!o.dir) fail(`--dir is required. ${USAGE}`);
  return path.resolve(o.dir);
};
const runFileOf = (dir) => path.join(dir, 'mirofish-run.json');
function loadState(dir, required = true) {
  const f = runFileOf(dir);
  if (!fs.existsSync(f)) {
    if (required) fail(`no ${f}; run \`mirofish.mjs run --dir ${dir}\` first`);
    return null;
  }
  return JSON.parse(fs.readFileSync(f, 'utf8'));
}
function saveState(dir, st) {
  st.updated = new Date().toISOString();
  fs.writeFileSync(runFileOf(dir), JSON.stringify(st, null, 2) + '\n');
}

// Poll a MiroFish task until it completes; failed tasks throw with MiroFish's message.
async function waitTask(step, check) {
  let last = {};
  try {
    return await poll(async () => {
      last = await check();
      if (last.status === 'failed') {
        const err = new Error(`${step} failed in MiroFish: ${last.error || last.message || 'no reason given'}`);
        err.taskFailed = true;
        throw err;
      }
      return last.done ? last : null;
    }, { every, timeoutMs: stepMs(step), what: step });
  } catch (e) {
    // A 404 while polling means MiroFish no longer knows the task (backend restarted): start it again.
    if (e.status === 404) Object.assign(e, { taskFailed: true, message: `${step}: MiroFish no longer knows this task (${e.message})` });
    if (e.taskFailed || !/no result after/.test(e.message)) throw e;
    const where = [last.status, last.progress != null ? `${last.progress}%` : null].filter(Boolean).join(', ');
    throw new Error(`${step}: still running after ${Math.round(stepMs(step) / 1000)} s${where ? ` (${where})` : ''}`);
  }
}

// run-status as a task; a platform that logged simulation_end is done even while
// runner_status stays `running` (the environment waits for interviews).
async function runStatus(st, done) {
  const d = await mf(`/api/simulation/${encodeURIComponent(st.simulation_id)}/run-status`);
  return { ...d, status: d.runner_status, done: ['completed', 'stopped'].includes(d.runner_status) || done(d) };
}

// Posts and comments from the platform databases. run-status counts come from actions.jsonl, which only the
// parallel runner writes. Every platform opens with the config's seeded posts, which are not agent actions.
async function countActivity(st, platforms) {
  const id = encodeURIComponent(st.simulation_id);
  const seeded = (await mf(`/api/simulation/${id}/config`)).event_config?.initial_posts?.length ?? 0;
  let posts = 0, comments = 0;
  for (const p of platforms) {
    posts += (await mf(`/api/simulation/${id}/posts?platform=${p}&limit=1`)).total ?? 0;
    comments += (await mf(`/api/simulation/${id}/comments?platform=${p}&limit=1000`)).count ?? 0;
  }
  return { posts, comments, agent_posts: Math.max(0, posts - seeded * platforms.length) };
}

// Agents are cast from the seed's named entities; a seed of brands casts brands.
const PEOPLE = /person|individual|consumer|user|customer|commuter|fan|advocate/i;
function showCast(agents) {
  const people = agents.filter((a) => PEOPLE.test(a.type)).length;
  process.stderr.write(`cast (${agents.length} agents): ${agents.map((a) => `#${a.id} ${a.name} (${a.type})`).join(', ')}\n`);
  if (people * 2 < agents.length) {
    process.stderr.write(`warning: only ${people} of ${agents.length} agents look like people; name the audience as people and groups in seed.md (references/seed-guide.md)\n`);
  }
}

async function saveReport(dir, st) {
  const rep = await mf(`/api/report/${encodeURIComponent(st.report_id)}`);
  const file = path.join(dir, 'mirofish-report.md');
  fs.writeFileSync(file, rep.markdown_content || rep.content || JSON.stringify(rep, null, 2));
  writeSidecar(file, {
    tool: 'mirofish',
    model: null,
    prompt: st.requirement,
    inputs: [path.join(dir, 'seed.md'), path.join(dir, 'requirement.txt')],
    source_ids: { project_id: st.project_id, graph_id: st.graph_id ?? null, simulation_id: st.simulation_id, report_id: st.report_id },
  });
  return file;
}

async function runChain() {
  const dir = dirOf();
  const seed = path.join(dir, 'seed.md');
  const reqFile = path.join(dir, 'requirement.txt');
  for (const f of [seed, reqFile]) if (!fs.existsSync(f)) fail(`missing ${f}; write it first (phase 1)`);

  const rounds = o['max-rounds'];
  if (rounds !== undefined && !(/^\d+$/.test(rounds) && rounds >= 1 && rounds <= 40)) {
    fail(`--max-rounds must be a whole number from 1 to 40 (MiroFish advises staying under 40). ${USAGE}`);
  }
  // The simulated clock starts at 00:00, one hour a round, and agents act only in their active hours (about 7-23).
  if (rounds < 10) process.stderr.write(`warning: ${rounds} rounds end before 10:00 simulated time; rounds before 08:00 are usually empty\n`);
  const saved = loadState(dir, false);
  const st = saved || { url: base, created: new Date().toISOString() };
  useLang(st);
  // Flags apply until the step that uses them has run; after that the saved values win.
  st.platform = (!st.simulation_id && o.platform) || st.platform || 'twitter';
  st.max_rounds = (!st.simulation_started && Number(o['max-rounds'])) || st.max_rounds || 14;
  if (!st.project_id) st.requirement = fs.readFileSync(reqFile, 'utf8').trim();
  if (!['parallel', 'twitter', 'reddit'].includes(st.platform)) fail(`--platform must be parallel, twitter or reddit. ${USAGE}`);
  const save = () => saveState(dir, st);
  let step = 'ontology';

  try {
    if (!st.project_id) {
      const form = new FormData();
      form.append('files', new Blob([fs.readFileSync(seed)], { type: 'text/markdown' }), 'seed.md');
      form.append('simulation_requirement', st.requirement);
      form.append('project_name', path.basename(dir));
      const d = await mf('/api/graph/ontology/generate', { method: 'POST', body: form, timeoutMs: stepMs('ontology') });
      st.project_id = d.project_id;
      save();
    }

    step = 'graph';
    if (!st.graph_done) {
      if (!st.graph_task_id) {
        st.graph_task_id = (await post('/api/graph/build', { project_id: st.project_id })).task_id;
        save();
      }
      const t = await waitTask('graph', async () => {
        const d = await mf(`/api/graph/task/${encodeURIComponent(st.graph_task_id)}`);
        return { ...d, done: d.status === 'completed' };
      });
      st.graph_id = t.result?.graph_id ?? null;
      st.graph_done = true;
      save();
    }

    step = 'simulation-create';
    if (!st.simulation_id) {
      const d = await post('/api/simulation/create', {
        project_id: st.project_id,
        enable_twitter: st.platform !== 'reddit',
        enable_reddit: st.platform !== 'twitter',
      });
      st.simulation_id = d.simulation_id;
      save();
    }

    step = 'prepare';
    if (!st.prepared) {
      if (!st.prepare_task_id) {
        const d = await post('/api/simulation/prepare', { simulation_id: st.simulation_id });
        if (d.already_prepared || d.status === 'ready') st.prepared = true;
        else st.prepare_task_id = d.task_id;
        save();
      }
      if (!st.prepared) {
        await waitTask('prepare', async () => {
          const d = await post('/api/simulation/prepare/status', { task_id: st.prepare_task_id, simulation_id: st.simulation_id });
          return { ...d, done: d.already_prepared || ['completed', 'ready'].includes(d.status) };
        });
        st.prepared = true;
        save();
      }
    }

    step = 'cast';
    if (!st.cast) {
      const cfg = await mf(`/api/simulation/${encodeURIComponent(st.simulation_id)}/config`);
      st.cast = (cfg.agent_configs || []).map((a) => ({ id: a.agent_id, name: a.entity_name, type: a.entity_type }));
      save();
      showCast(st.cast);
    }

    step = 'simulation';
    if (!st.simulation_completed) {
      if (!st.simulation_started) {
        await post('/api/simulation/start', { simulation_id: st.simulation_id, platform: st.platform, max_rounds: st.max_rounds });
        st.simulation_started = true;
        save();
      }
      const platforms = st.platform === 'parallel' ? ['twitter', 'reddit'] : [st.platform];
      // Single-platform runs leave run-status at running, round 0; their environment turns alive only after the round loop.
      const t = await waitTask('simulation', async () => {
        const [d, env] = await Promise.all([
          runStatus(st, (r) => platforms.every((p) => r[`${p}_completed`])),
          post('/api/simulation/env-status', { simulation_id: st.simulation_id }),
        ]);
        return { ...d, done: d.done || env.env_alive === true };
      });
      st.run_status = { runner_status: t.runner_status, ...await countActivity(st, platforms) };
      st.simulation_completed = true;
      save();
    }

    // Reports need a terminal run, so stop the environment that stays alive for interviews.
    step = 'stop';
    if (!st.simulation_stopped) {
      if (!['completed', 'stopped'].includes(st.run_status?.runner_status)) {
        const d = await post('/api/simulation/stop', { simulation_id: st.simulation_id }, { timeoutMs: stepMs('stop') });
        if (d.runner_status !== 'stopped') await waitTask('stop', () => runStatus(st, () => false));
      }
      st.simulation_stopped = true;
      save();
    }

    step = 'report';
    if (st.run_status?.agent_posts === 0 && st.run_status.comments === 0) {
      st.error = { step, message: 'the simulation ran with 0 agent actions' };
      save();
      fail(`The simulation finished with 0 agent actions, so no report was generated: agents wrote no posts or comments. Likely causes: too few rounds (`
        + `the clock starts at 00:00 and agents sleep until about 08:00; use --max-rounds 14 or more) or a seed.md that names `
        + `no people (see references/seed-guide.md). Fix it and run again with a new --dir.`);
    }
    if (!st.report_done) {
      if (!st.report_task_id && !st.report_id) {
        const d = await post('/api/report/generate', { simulation_id: st.simulation_id });
        st.report_id = d.report_id ?? null;
        st.report_task_id = d.task_id ?? null;
        if (d.already_generated || (!d.task_id && d.report_id)) st.report_done = true;
        save();
      }
      if (!st.report_done) {
        const t = await waitTask('report', async () => {
          const d = await post('/api/report/generate/status', { task_id: st.report_task_id, simulation_id: st.simulation_id });
          return { ...d, done: d.status === 'completed' };
        });
        st.report_id = t.report_id || t.result?.report_id || st.report_id;
        st.report_done = true;
        save();
      }
    }

    step = 'fetch-report';
    st.report_file = await saveReport(dir, st);
    delete st.error;
    save();
  } catch (e) {
    // A failed or vanished (404) task is restarted on the next run; a timeout or crash keeps its task id and resumes polling.
    const restart = { graph: ['graph_task_id'], prepare: ['prepare_task_id'], simulation: ['simulation_started'], report: ['report_task_id', 'report_id'] };
    if (e.taskFailed) for (const k of restart[step] || []) delete st[k];
    st.error = { step, message: e.message };
    save();
    if (e instanceof Unreachable) throw e;
    throw new Error(`${e.message} (step ${step}; state saved in ${runFileOf(dir)}; run again with the same --dir to resume)`);
  }

  print({
    dir, resumed: Boolean(saved), platform: st.platform, max_rounds: st.max_rounds, lang: st.lang,
    agents: st.cast.length, posts: st.run_status?.posts ?? null, comments: st.run_status?.comments ?? null,
    agent_posts: st.run_status?.agent_posts ?? null,
    project_id: st.project_id, graph_id: st.graph_id ?? null, simulation_id: st.simulation_id,
    report_id: st.report_id, report: st.report_file, run_file: runFileOf(dir),
  });
}

const commands = {
  async health() {
    const r = await request(base, '/health', { raw: true, timeoutMs: 5000, headers: { 'Accept-Language': lang } });
    print({ url: base, up: true, http: r.status });
  },

  run: runChain,

  async report() {
    const dir = dirOf();
    const st = loadState(dir);
    useLang(st);
    if (!st.report_id) fail(`no report_id in ${runFileOf(dir)} yet; finish \`run\` first`);
    st.report_file = await saveReport(dir, st);
    saveState(dir, st);
    print({ report_id: st.report_id, report: st.report_file });
  },

  async interview() {
    const dir = dirOf();
    if (!o.agent || !o.prompt) fail(`--agent and --prompt are required. ${USAGE}`);
    const st = loadState(dir);
    useLang(st);
    if (!st.simulation_id) fail(`no simulation_id in ${runFileOf(dir)}`);
    const body = { simulation_id: st.simulation_id, agent_id: /^\d+$/.test(o.agent) ? Number(o.agent) : o.agent, prompt: o.prompt };
    if (st.platform !== 'parallel') body.platform = st.platform;
    const d = await post('/api/simulation/interview', body, { timeoutMs: 180_000 });
    (st.interviews ||= []).push({ agent_id: body.agent_id, prompt: o.prompt, result: d.result ?? d, at: new Date().toISOString() });
    saveState(dir, st);
    print(d);
  },
};

if (!commands[cmd]) fail(USAGE);
main(() => commands[cmd](), 'MiroFish',
  'See references/mirofish-setup.md for the one-time local setup, or use the manual fallback: upload seed.md and paste requirement.txt at mirofish.my.');
