// Jobs: <org>/<campaign>/jobs/<id>/job.json plus one folder per run. job.json is the truth; the org
// index only maps an id to its folder. This file holds jobs, their queue and the API; each kind of run
// is its own file (runs-agent.js, runs-mac.js, runs-cloud.js), and every run ends through endRun here.
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { SLUG, copyOver, frontMatter, lock, renderGap, snapshot, targetOf } from "./brandkit.js";
import { fail } from "./errors.js";
import { campaignState, homeOf, ledgerOf, left, LIVE, read, RUNNING, scrubPackage, text, total, usd, write }
  from "./job-files.js";
import { closeRun, dropPending, ledgerLines, listPending, parseKeys, raiseCap, round, scrub, spent, SpendRefused }
  from "./plugins/output-engine/lib/common.mjs";
import { PROCESSES } from "./processes.js";
import { comfyFloor, loadWorkflow, resumeComfy, runComfy } from "./comfy.js";
import { renderSpec } from "./render.js";
import { openAgentRuns } from "./runs-agent.js";
import { openCloudRuns } from "./runs-cloud.js";
import { openMacRuns } from "./runs-mac.js";

// an archived campaign (campaign.json archived: true) runs nothing
const refuseArchived = (jobDir) => {
  if (campaignState(homeOf(jobDir)).archived === true) throw fail(409, "the campaign is archived");
};
// keys a run never gets, even when allowlisted: they stay on the Mac (or override the subscription)
const NEVER = /^(ANTHROPIC_(API_KEY|AUTH_TOKEN)|OPENROUTER_MANAGEMENT_KEY|RUNPOD_\w*|\w*S3\w*)$/;
// the shared campaign stages, in order: one stage job each per campaign (campaign.json stages: "off" opts out)
const STAGES = ["input", "strategy"];

export function openJobs(config, index) {
  const dirOf = (id) => {
    const row = index.job(String(id));
    if (!row) throw fail(404, `unknown job: ${id}`);
    return row.path;
  };
  // [org, campaign, folder]; "<org>/brand-kit" is the org's brand kit, where brand kit jobs live
  const campaignOf = (ref) => {
    const [org, campaign, extra] = String(ref).split("/");
    const dir = extra === undefined && org && campaign && (campaign === "brand-kit"
      ? index.org(org) && path.join(index.org(org).path, "brand-kit")
      : index.campaign(org, campaign)?.path);
    if (!dir) throw fail(404, `unknown campaign: ${ref}`);
    return [org, campaign, dir];
  };
  const kitOf = (org) => {
    const row = index.org(org);
    if (!row) throw fail(404, `unknown org: ${org}`);
    return path.join(row.path, "brand-kit");
  };

  // "job" (job) after every job.json write, "line" (id, line) for each stream line of a run
  const events = new EventEmitter().setMaxListeners(0);
  const update = (id, change) => {
    const dir = dirOf(id), job = read(dir);
    change(job, dir);
    write(dir, job);
    // a listener's throw is its own problem, never the updater's
    try { events.emit("job", job); } catch (e) { console.error(`job ${id}: listener:`, e); }
    return job;
  };
  // a run record left open by a failure or a restart gets its end time
  const close = (job) => {
    const r = job.runs.at(-1);
    if (r && !r.ended) r.ended = new Date().toISOString();
  };
  const keyValues = () => Object.values(parseKeys(config.keysFile).keys);

  // Runs f, and on a throw marks the job failed so it never sticks in starting or running.
  // ponytail: a job folder deleted mid-run (ENOENT) has nothing left to mark; it is just lost.
  const guard = (id, f) => (...a) => {
    try { f(...a); } catch (e) {
      try {
        update(id, (j) => { j.state = "failed"; j.error = scrub(e.message, keyValues()); close(j); });
      } catch (e2) {
        if (e2.code !== "ENOENT" && e2.status !== 404) console.error(`job ${id}:`, e, e2);
      }
    }
  };

  // A run's env: ours minus every keys.env name, plus the allowlisted keys (keys.env is read
  // fresh each run) and the spend gate's. Plugin scripts load keys from OE_KEYS_FILE: a per-run
  // copy holding only the allowlist, outside the run folder, removed when the run ends.
  // Not a sandbox: see docs/adr/0001-agent-key-isolation.md. secrets: the values to scrub from what
  // the run writes.
  const runKeysDir = path.resolve(config.dataDir, "run-keys");
  // Comfy Cloud for a Mac run's agent (oe-comfy.mjs): run token → { id, n, abort, calls }. The engine runs
  // each call with its own key, which no agent gets (it has no provider-side cap, see ADR 0001), inside
  // the run's ledger. A run's token goes when the run ends, and its calls still going are stopped.
  const comfyRuns = new Map();
  // a comfy spec's shape and its workflow (comfy.js); a 400 on anything wrong
  const checkComfy = (c) => {
    const obj = (v) => v === undefined || v?.constructor === Object;
    if (c?.constructor !== Object || !obj(c.inputs) || !obj(c.images) || !Object.values(c.images ?? {}).every(text) ||
      (c.estimate !== undefined && !usd(c.estimate)))
      throw fail(400, "comfy must be { workflow: <slug>, inputs?: {}, images?: { <input>: <campaign path> } }");
    try { loadWorkflow(config, c); comfyFloor(config, c); } catch (e) { throw fail(400, e.message); }
  };
  // the Comfy jobs a job's runs paid for and never collected (lib/comfy.mjs savePending), oldest first: { dir, record }
  const comfyPendingOf = (id) => {
    const runs = path.join(dirOf(id), "runs"), out = [];
    const look = (dir) => { for (const record of listPending(dir)) out.push({ dir, record }); };
    for (const n of names(runs)) {
      look(path.join(runs, n));
      for (const k of names(path.join(runs, n, "comfy"))) look(path.join(runs, n, "comfy", k));
    }
    return out.sort((a, b) => a.record.submitted.localeCompare(b.record.submitted));
  };
  const names = (dir) => { try { return fs.readdirSync(dir); } catch { return []; } };
  fs.rmSync(runKeysDir, { recursive: true, force: true }); // left by a crash
  const runEnv = (id, n) => {
    const { keys } = parseKeys(config.keysFile);
    const env = Object.fromEntries(Object.entries(process.env)
      .filter(([k]) => !Object.hasOwn(keys, k) && !NEVER.test(k)));
    for (const k of config.runKeys) if (Object.hasOwn(keys, k) && !NEVER.test(k)) env[k] = keys[k];
    const keysFile = path.join(runKeysDir, `${id}-${n}.env`);
    fs.mkdirSync(runKeysDir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(keysFile, config.runKeys.filter((k) => env[k] !== undefined && Object.hasOwn(keys, k))
      .map((k) => `${k}=${env[k]}\n`).join(""), { mode: 0o600 });
    // the run's own token for oe-comfy.mjs (comfyRuns below)
    const token = crypto.randomBytes(24).toString("hex");
    comfyRuns.set(token, { id, n, abort: new AbortController(), calls: [] });
    Object.assign(env, { OE_KEYS_FILE: keysFile, OE_SPEND_LEDGER: ledgerOf(dirOf(id)), OE_JOB: id,
      OE_RUN: String(n), OE_RUN_TOKEN: token, ...config.engineUrl && { OE_ENGINE_URL: config.engineUrl() } });
    return { env, secrets: Object.values(keys), keysFile };
  };

  // id → { tell(message), stop(), cloud? } for the runs this process holds
  const live = new Map();
  // a run's slot frees (handle: its live entry, if it still is) and the queue moves
  const free = (id, handle) => {
    if (!handle || live.get(id) !== handle) return;
    live.delete(id);
    setImmediate(pump);
  };
  const macBusy = () => [...live.values()].filter((l) => !l.cloud).length;
  // one parsed stream line of an agent run (Mac or room): the model it runs, and its cost so far
  const streamed = (id, e) => {
    if (e.type === "system" && e.subtype === "init" && e.model)
      update(id, (j) => { j.runs.at(-1).agent.model = e.model; });
    if (e.type === "result" && typeof e.total_cost_usd === "number")
      update(id, (j) => { j.runs.at(-1).cost = e.total_cost_usd; total(j); });
  };

  // Every end of a run, of any kind. Its slot frees (o.handle), its keys file goes (o.keysFile), its
  // package is scrubbed of o.secrets, and what it reserved and never settled is closed at its worst case
  // (o.closeLedger; closeRun by default). A ledger in trouble never changes the outcome: the gate refuses
  // the next reserve anyway. Then job.json gets the end of run n, unless it is no longer the job's last
  // run or the job left o.only's states meanwhile: ended, report, exit and cost (each unless undefined)
  // and the job's total. For an agent run (o.agent) a paid call the gate refused pauses the job until
  // approve_spend, unless the run still came back with a report (it got by without that call): then the
  // refusal is only noted. Otherwise then(j, r) settles the job's state. Returns the job.
  // The one end not routed here is a cloud run the user stops: stop() below writes job.json (state and
  // close) and the room's handle frees its slot and closes its ledger (runs-cloud.js endRoom). A change
  // to what an end writes must reach that path too.
  const endRun = (id, n, o, then = () => {}) => {
    free(id, o.handle);
    if (o.keysFile) fs.rmSync(o.keysFile, { force: true });
    for (const [token, r] of comfyRuns) if (r.id === id && r.n === n) { r.abort.abort(); comfyRuns.delete(token); }
    const cwd = path.join(dirOf(id), "runs", String(n)), ledger = ledgerOf(dirOf(id));
    if (o.secrets) scrubPackage(cwd, o.secrets);
    let refused;
    try {
      (o.closeLedger ?? (() => closeRun({ ledger, job: id, run: n })))();
      if (o.agent) refused = ledgerLines(ledger).findLast((e) => e.kind === "refused" && e.job === id && e.run === n);
    } catch (e) { console.error(`job ${id}: spend ledger:`, e.message); }
    return update(id, (j, dir) => {
      const r = j.runs.at(-1);
      if (r?.n !== n || (o.only && !o.only.includes(j.state))) return;
      const rel = (f) => path.join("runs", String(n), f);
      const report = fs.existsSync(path.join(cwd, "report.md"));
      Object.assign(r, { ended: r.ended ?? new Date().toISOString(), report: report ? rel("report.md") : null,
        ...o.exit !== undefined && { exit: o.exit }, ...o.cost !== undefined && { cost: o.cost } });
      total(j);
      if (refused && report && o.exit === 0) r.refused = { usd: refused.usd, provider: refused.provider };
      else if (refused) {
        r.paused = true;
        if (fs.existsSync(path.join(cwd, "handoff.md"))) j.handoff = rel("handoff.md");
        j.state = "queued";
        j.needsApproval = { usd: refused.usd, remaining: left(dir) };
        return;
      }
      then(j, r);
    });
  };

  const runs = { config, events, live, dirOf, update, guard, close, keyValues, runEnv, endRun, streamed, free,
    macBusy, comfyPendingOf, finalize: (id, keep) => finalize(id, keep) };
  const cloud = openCloudRuns(runs), mac = openMacRuns(runs);
  const startRun = openAgentRuns(runs, { cloud, mac });

  // stage: { kind: "stage", stage } for a stage job (never from a request body)
  const create = ({ campaign: ref, title, stages, criteria, target, render, renderReview,
    estimate, comfy }, stage) => {
    const [org, campaign, home] = campaignOf(ref);
    const kit = campaign === "brand-kit";
    if (!text(title) || !title.trim()) throw fail(400, "title must be a string without NUL bytes");
    if (!Array.isArray(stages) || !stages.every(text))
      throw fail(400, "stages must be an array of strings without NUL bytes");
    if (!text(criteria)) throw fail(400, "criteria must be a string without NUL bytes");
    if (kit && !(target === "design" || text(target) &&
      /^(product|ingredients):/.test(target) && SLUG.test(target.replace(/^\w+:/, ""))))
      throw fail(400, 'target must be "design", "product:<slug>" or "ingredients:<slug>"');
    if (!kit && target !== undefined) throw fail(400, "only brand kit jobs take a target");
    if (render !== undefined && (kit || typeof render?.product !== "string" ||
      !SLUG.test(render.product) || ![undefined, true, false].includes(render.ingredients)))
      throw fail(400, "render must be { product: <slug>, ingredients: true|false, kind?, ... } on a campaign job");
    // a render kind makes the engine render it (render.js); without one the agent does the work
    const spec = render?.kind !== undefined ? renderSpec(config, render, config.rooms?.cloudOf(ref)?.state.cloud === true) : render &&
      { product: render.product, ingredients: render.ingredients === true };
    if (renderReview !== undefined && (!spec?.kind || typeof renderReview !== "boolean"))
      throw fail(400, "renderReview must be true or false, on a job with a render kind");
    const campaignReview = campaignState(home).renderReview === true;
    if (estimate !== undefined && !usd(estimate)) throw fail(400, "estimate must be a number of USD >= 0");
    // a comfy spec makes the engine run that Comfy Cloud workflow (comfy.js) instead of an agent
    if (comfy !== undefined) {
      if (kit || render !== undefined) throw fail(400, "comfy is for a campaign job without a render");
      checkComfy(comfy);
      if (config.rooms?.cloudOf(ref)?.state.cloud === true) throw fail(409, "comfy jobs run on the Mac for now");
      // never under the workflow's own price, so run_job's spend check can't be talked past
      estimate = Math.max(estimate ?? config.comfyEstimate, comfyFloor(config, comfy));
    }
    const id = "job-" + crypto.randomBytes(4).toString("hex");
    const dir = path.join(home, "jobs", id);
    fs.mkdirSync(dir, { recursive: true });
    const job = write(dir, { id, org, campaign, title, stages, criteria, state: "draft", runs: [],
      items: [], sources: [], handoff: null, cost: 0, error: null, archived: false,
      ...kit && { kind: "brand-kit", target }, ...stage, ...estimate !== undefined && { estimate },
      ...spec && { render: spec }, ...comfy && { comfy: { workflow: comfy.workflow, inputs: comfy.inputs ?? {},
        images: comfy.images ?? {} } }, ...spec?.kind && { renderReview: renderReview ?? campaignReview } });
    index.rescan();
    return job;
  };

  // The brand kit job a render job waits on: an open one for the same target, else a new one.
  const blockers = (j) => {
    const gap = renderGap(kitOf(j.org), j.render);
    if (!gap) return [];
    const open = index.jobs(j.org, "brand-kit").map((row) => read(row.path))
      .find((b) => b.target === gap.target && b.state !== "finalized" && !b.archived);
    return [(open ?? create({ campaign: `${j.org}/brand-kit`, title: `Brand kit: ${gap.target}`,
      stages: ["brand kit"], criteria: gap.missing.map((m) => `- ${m}`).join("\n"),
      target: gap.target })).id];
  };
  // Starts a job that passed its gates. A campaign job's first start snapshots the brand kit;
  // the snapshot stays frozen (only refresh-brand-kit replaces it), except that a render job adds
  // its product when the snapshot has none yet.
  const launch = (job) => guard(job.id, () => {
    if (job.kind !== "brand-kit") {
      const kit = kitOf(job.org);
      const snap = path.join(homeOf(dirOf(job.id)), "brand-kit-snapshot");
      if (!fs.existsSync(snap)) snapshot(kit, snap);
      const to = job.render && path.join(snap, "products", job.render.product);
      if (to && !fs.existsSync(to)) copyOver(path.join(kit, "products", job.render.product), to);
    }
    enqueue(job.id);
  })();
  // a queued job that passed the spend check: it waits on its blockers, or starts
  const admit = (job) => {
    // a scoped run on a render job is an agent run: it waits on no brand kit job
    if (job.render && !job.ask) job = update(job.id, (j) => { j.blockedBy = blockers(j); });
    if (job.blockedBy?.length) return job;
    launch(job);
    return read(dirOf(job.id)); // failed if launch() could not start it
  };
  // after any brand kit job finalizes, every blocked job of its org is checked again
  const unblock = (done) => {
    for (const row of index.allJobs()) {
      if (row.org !== done.org) continue;
      try {
        const j = read(row.path);
        if (j.state !== "queued" || !j.blockedBy?.length) continue;
        const job = update(row.id, (x) => { x.blockedBy = blockers(x); });
        if (!job.blockedBy.length) launch(job);
      } catch (e) { console.error(`job ${row.id}: re-check after ${done.id} failed:`, e.message); }
    }
  };

  // ponytail: in-memory queue and pause; a restart stops what it held (below).
  // The one place queued jobs start, at most config.maxLocalRuns at a time.
  const queue = [];
  let paused = false;
  const pump = () => {
    // cloud runs take no Mac slot
    for (let i = 0; i < queue.length && !paused;) {
      const id = queue[i];
      let cloudy = false;
      try { cloudy = !!cloud.cloudFor(read(dirOf(id))); } catch {}
      if (!cloudy && macBusy() >= config.maxLocalRuns) { i++; continue; }
      queue.splice(i, 1);
      guard(id, startRun)(id);
    }
  };
  const enqueue = (id) => {
    queue.push(id);
    setImmediate(pump);
  };

  // An agent in its own process group outlives an engine crash: kill it, but only if its pid
  // still runs our agent (pids are reused, e.g. after a reboot).
  // A render run's pid is its Blender, checked the same way.
  const killStale = (pid, name) => {
    try {
      const command = execFileSync("ps", ["-o", "command=", "-p", String(pid)],
        { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
      if (command.toLowerCase().includes(name.toLowerCase())) process.kill(-pid, "SIGKILL");
    } catch {} // gone already, or not ours
  };
  // nothing survives a restart in flight: those jobs stop, and run_job can start them again
  for (const { id, path: dir } of index.allJobs()) {
    try {
      const j = read(dir);
      // a cloud run goes on without the Mac: pull.js brings it back
      const inRoom = j.state !== "queued" && j.runs.at(-1)?.room === "cloud";
      // a cloud room is never killed: a running one is re-attached, one still starting may never have
      // been prompted, so the job fails (its room stops itself) and can be run again
      if (inRoom && j.state === "running" && config.rooms) cloud.attach(id, j.runs.at(-1).n);
      if (inRoom && j.state === "starting") cloud.resume(id, j.runs.at(-1).n);
      if (LIVE.includes(j.state) && !j.blockedBy?.length && !j.needsApproval && !inRoom) {
        const pid = j.runs.at(-1)?.pid;
        if (pid && j.state !== "queued")
          killStale(pid, j.runs.at(-1).agent?.harness === "blender" ? "blender" : path.basename(config.claudeBin));
        if (j.runs.length && j.state !== "queued") {
          try { closeRun({ ledger: ledgerOf(dir), job: id, run: j.runs.at(-1).n }); }
          catch (e) { console.error(`job ${id}: spend ledger:`, e.message); }
        }
        close(j);
        // an interrupted iteration (#40) puts the job back as it was before it
        const last = j.runs.at(-1);
        write(dir, { ...j, state: last?.iteration && last.before ? last.before : "stopped",
          error: "engine restarted" });
      }
    } catch (e) { console.error(`job ${id}: cannot read job.json:`, e.message); }
  }

  // Keeps the listed items (default: the passed ones), drops the rest, compresses the session.
  // A brand kit job also locks its target, and unblocks the jobs waiting on it.
  // skip: a stage job left out (from draft, failed, stopped or ready for review), see skip below
  const finalize = (id, keep, skip = false) => {
    let target;
    const job = update(id, (j, dir) => {
      if (skip && j.kind !== "stage") throw fail(409, "only a campaign stage can be skipped");
      if (skip ? !["draft", "failed", "stopped", "ready for review"].includes(j.state) || live.has(id)
        : j.state !== "ready for review") throw fail(409, `job is ${j.state}`);
      if (skip) {
        j.skipped = true;
        delete j.needsApproval;
        delete j.blockedBy;
      }
      if (j.kind === "brand-kit") {
        target = targetOf(kitOf(j.org), j.target);
        if (!fs.existsSync(target.file))
          throw fail(409, `cannot lock ${target.file}: it does not exist`);
      }
      keep ??= j.items.filter((i) => i.review === "pass").map((i) => i.file);
      if (!Array.isArray(keep)) throw fail(400, "items must be an array");
      for (const f of keep)
        if (!j.items.some((i) => i.file === f)) throw fail(400, `unknown item: ${f}`);
      // approving nothing would unblock the jobs waiting on this one; a brand kit job's result is the file it locks
      if (!skip && j.kind !== "brand-kit" && !j.items.length) throw fail(409, "the run made no items: run it again");
      // a job finalized again (after an iteration, #40) may keep what it dropped before
      for (const i of j.items) if (!keep.includes(i.file)) i.dropped = true; else delete i.dropped;
      j.state = "finalized";
      // the kept items' 16-bit frames and .blend are still on the volume: pull.js fetches them
      if (j.items.some((i) => !i.dropped && j.runs.find((r) => r.n === i.run)?.room === "cloud"))
        Object.assign(j, { mastersPending: true, mastersError: undefined });
      let summary = "";
      for (const r of j.runs) {
        const log = path.join(dir, "runs", String(r.n), "stream.jsonl");
        if (!fs.existsSync(log)) continue;
        const raw = fs.readFileSync(log);
        for (const line of raw.toString().split("\n")) {
          try {
            const e = JSON.parse(line);
            if (e.type === "result" && typeof e.result === "string") summary = e.result;
          } catch {}
        }
        fs.writeFileSync(log + ".gz", zlib.gzipSync(raw));
        fs.rmSync(log);
      }
      // the logs are gone after a first finalize: a second one keeps its summary
      if (summary || !fs.existsSync(path.join(dir, "summary.md"))) fs.writeFileSync(path.join(dir, "summary.md"),
        scrub(summary, keyValues()));
      if (target) lock(target.file, target.set);
    });
    if (target) unblock(job);
    return job;
  };

  // run_job's checks, shared with a scoped run: a locked DESIGN.md, then plan first (an estimate
  // over what is left, or nothing left, waits for approve_spend)
  const plan = (j, dir) => {
    refuseArchived(dir);
    if (j.kind !== "brand-kit" && frontMatter(path.join(kitOf(j.org), "DESIGN.md")).status !== "locked")
      throw fail(409, `DESIGN.md is not locked for ${j.org}`);
    // a campaign job waits on both stages, a stage job on the ones before it; skipped counts as approved
    // A campaign missing a stage job gets its draft here, so the user can run it.
    if (j.kind !== "brand-kit" && campaignState(homeOf(dir)).stages !== "off") {
      const had = stageJobs(j.org, j.campaign).length;
      const done = stages(j.org, j.campaign).filter((s) => s.state === "finalized").map((s) => s.stage);
      const open = STAGES.slice(0, j.kind === "stage" ? Math.max(0, STAGES.indexOf(j.stage)) : undefined)
        .filter((s) => !done.includes(s));
      if (open.length) throw fail(409, `campaign stages not approved: ${open.join(", ")}` +
        (had < STAGES.length ? " (their drafts are in the campaign now)" : ""));
    }
    j.state = "queued";
    const remaining = left(dir);
    if ((j.estimate ?? 0) > remaining || remaining <= 0) j.needsApproval = { usd: j.estimate ?? 0, remaining };
  };

  const stageJobs = (org, campaign) => index.jobs(org, campaign).map((row) => read(row.path))
    .filter((j) => j.kind === "stage");
  // the campaign's stage jobs, made as drafts the first time
  const stages = (org, campaign) => {
    const [o, c, dir] = campaignOf(`${org}/${campaign}`);
    if (c === "brand-kit") throw fail(404, `unknown campaign: ${org}/${campaign}`);
    if (campaignState(dir).archived === true) throw fail(409, "the campaign is archived");
    const have = stageJobs(o, c);
    return STAGES.map((stage) => have.find((j) => j.stage === stage) ?? create({ campaign: `${o}/${c}`,
      title: `${PROCESSES[stage].name} (campaign stage)`, stages: [stage],
      criteria: `- ${PROCESSES[stage].output_file}: the stage's record, ending with the Department Handoff block` },
    { kind: "stage", stage }));
  };

  const queueState = () => ({ paused, running: [...live.keys()], queued: [...queue] });

  return {
    // POST /api/run-comfy from the run holding token: starts one Comfy Cloud run into runs/<n>/comfy/<k>/
    // and answers { call: k } at once; GET /api/run-comfy/<k> answers { state: running | done | failed |
    // refused, items (absolute paths), cost, error }. { resume: <job id> } instead of a spec collects a paid job
    // an earlier call of this job never handed over (comfyPending lists them), and its answer carries that job's spec.
    comfyStart: (token, spec) => {
      const r = comfyRuns.get(token);
      if (!r) throw fail(401, "no live run holds this token");
      const lost = spec?.resume !== undefined && comfyPendingOf(r.id).find((p) => p.record.id === spec.resume);
      if (spec?.resume === undefined) checkComfy(spec);
      else if (!lost) throw fail(404, `no pending comfy job ${spec.resume} in this job`);
      const dir = dirOf(r.id), k = r.calls.length + 1, cwd = path.join(dir, "runs", String(r.n), "comfy", String(k));
      fs.mkdirSync(path.join(cwd, "items"), { recursive: true });
      const c = { state: "running" };
      r.calls.push(c);
      const ctl = { ledger: ledgerOf(dir), job: r.id, run: r.n, signal: r.abort.signal, keep: true };
      (lost ? resumeComfy(config, lost.record, cwd, { ...ctl, pending: lost.dir })
        : runComfy(config, { ...spec, estimate: spec.estimate ?? config.comfyEstimate }, cwd, homeOf(dir), ctl)).then(
        ({ items, ...made }) => Object.assign(c, { state: "done", items: items.map((f) => path.join(cwd, "items", f)), ...made,
          ...lost && { spec: lost.record.spec } }),
        (e) => Object.assign(c, { state: e instanceof SpendRefused ? "refused" : "failed", error: e.pending
          ? `${e.message}. It is paid for: collect it with comfy.mjs resume ${e.pending}, don't run it again` : e.message }));
      return { call: k };
    },
    comfyPending: (token) => {
      const r = comfyRuns.get(token);
      if (!r) throw fail(401, "no live run holds this token");
      return comfyPendingOf(r.id).map((p) => p.record);
    },
    comfyCall: (token, k) => {
      const r = comfyRuns.get(token);
      if (!r) throw fail(401, "no live run holds this token");
      const c = r.calls[k - 1];
      if (!c) throw fail(404, `no comfy call ${k}`);
      // on record until the run hears of it: its shell may have been killed while the engine went on
      if (c.job) for (const p of comfyPendingOf(r.id)) if (p.record.id === c.job) dropPending(p.dir, c.job);
      return c;
    },
    events,
    queue: queueState,
    pause: () => { paused = true; return queueState(); },
    resume: () => { paused = false; setImmediate(pump); return queueState(); },
    run: (id) => {
      const job = update(id, (j, dir) => {
        if (!["draft", "failed", "stopped"].includes(j.state)) throw fail(409, `job is ${j.state}`);
        if (live.has(id)) throw fail(409, "job is still stopping");
        delete j.ask; // left by a scoped run that never started
        plan(j, dir);
      });
      return job.needsApproval ? job : admit(job);
    },
    // Raises the cap by what the waiting job needs beyond what is left, then lets it go on.
    // amount (optional): approve more than the job asked for; that much must fit afterwards.
    approveSpend: (id, amount) => {
      if (amount !== undefined && !usd(amount)) throw fail(400, "usd must be a number of USD >= 0");
      let ref, cap;
      const job = update(id, (j, dir) => {
        if (j.state !== "queued" || !j.needsApproval)
          throw fail(409, `job is ${j.state} and not waiting for a spend approval`);
        cap = raiseCap({ ledger: ledgerOf(dir), need: Math.max(j.needsApproval.usd, amount ?? 0),
          job: id });
        ref = `${j.org}/${j.campaign}`;
        delete j.needsApproval;
      });
      try { config.onCapRaised(ref, cap); } catch (e) { console.error(`onCapRaised ${ref}:`, e); }
      return admit(job);
    },
    // per campaign and per brand kit: { ref, cap, spent, reserved, waiting: [job ids] }
    spend: () => index.orgs().flatMap((o) => [`${o.id}/brand-kit`, ...index.campaigns(o.id)
      .map((c) => c.ref)]).map((ref) => {
      const [org, campaign, dir] = campaignOf(ref);
      const s = spent(path.join(dir, "spend.jsonl"));
      const waiting = index.jobs(org, campaign).filter((row) => {
        try { return read(row.path).needsApproval; } catch { return false; }
      }).map((row) => row.id);
      return { ref, cap: s.cap, spent: round(s.spent), reserved: round(s.reserved), waiting };
    }),
    tell: (id, message) => {
      if (!text(message)) throw fail(400, "message must be a string without NUL bytes");
      const job = read(dirOf(id));
      if (!RUNNING.includes(job.state) || !live.has(id))
        throw fail(409, `job is ${job.state}`);
      const told = live.get(id).tell(message);
      return told instanceof Promise ? told.then(() => job) : job;
    },
    // whether the job's runs go to its cloud room
    cloudFor: (id) => !!cloud.cloudFor(read(dirOf(id))),
    // marks one job of a local campaign to run in a room (its campaign's volume and key made already)
    toCloud: (id) => update(id, (j) => {
      if (!["draft", "failed", "stopped"].includes(j.state)) throw fail(409, `job is ${j.state}`);
      if (live.has(id)) throw fail(409, "job is still stopping");
      j.cloud = true;
    }),
    // ids of the cloud runs this engine holds, for the room reaper
    liveRooms: () => new Set([...live].filter(([, l]) => l.cloud).map(([id]) => id)),
    stop: (id) => update(id, (j) => {
      if (j.state === "queued" && queue.includes(id)) queue.splice(queue.indexOf(id), 1);
      // these wait outside the queue
      else if (j.state === "queued" && (j.blockedBy?.length || j.needsApproval)) {}
      else if (RUNNING.includes(j.state) && live.has(id)) {
        if (live.get(id).cloud) close(j);
        live.get(id).stop();
      }
      else throw fail(409, `job is ${j.state}`);
      delete j.needsApproval;
      j.state = "stopped";
      j.error = "stopped by user";
    }),
    edit: (id, patch) => update(id, (j) => {
      if (patch?.constructor !== Object) throw fail(400, "body must be a JSON object");
      const { title, criteria, estimate } = patch;
      if (j.state !== "draft") throw fail(409, `job is ${j.state}`);
      if (title !== undefined && (!text(title) || !title.trim()))
        throw fail(400, "title must be a string without NUL bytes");
      if (criteria !== undefined && !text(criteria))
        throw fail(400, "criteria must be a string without NUL bytes");
      if (estimate !== undefined && !usd(estimate))
        throw fail(400, "estimate must be a number of USD >= 0");
      if (estimate !== undefined) j.estimate = j.comfy ? Math.max(estimate, comfyFloor(config, j.comfy)) : estimate;
      if (title !== undefined) j.title = title;
      if (criteria !== undefined) j.criteria = criteria;
    }),
    archive: (id, archived) => update(id, (j) => {
      if (typeof archived !== "boolean") throw fail(400, "archived must be true or false");
      j.archived = archived;
    }),
    review: (id, entries) => {
      if (!Array.isArray(entries)) throw fail(400, "items must be an array");
      const job = update(id, (j) => {
        if (j.state !== "ready for review") throw fail(409, `job is ${j.state}`);
        for (const entry of entries) {
          if (!entry || typeof entry !== "object") throw fail(400, "each item must be an object");
          const { item, verdict, feedback = null } = entry;
          if (feedback !== null && !text(feedback))
            throw fail(400, "feedback must be a string without NUL bytes");
          const it = j.items.find((i) => i.file === item);
          if (!it) throw fail(400, `unknown item: ${item}`);
          if (!["pass", "redo"].includes(verdict)) throw fail(400, "verdict must be pass or redo");
          Object.assign(it, { review: verdict, feedback });
        }
        if (entries.some((e) => e.verdict === "redo")) { refuseArchived(dirOf(id)); j.state = "queued"; }
      });
      if (job.state === "queued") enqueue(id);
      return job;
    },
    finalize,
    landing: cloud.landing,
    landCloud: cloud.landCloud,
    // error: why the masters could not all come down (they stay on the volume)
    mastersDone: (id, error) => update(id, (j) => {
      delete j.mastersPending;
      if (error) j.mastersError = error;
    }),
    iterate: mac.iterate,
    // a scoped agent run on one source (source: its absolute path), from any state but a live one;
    // render: a cloud render job's re-render, its new render spec (runs-agent.js)
    ask: (id, message, source, render) => {
      if (!text(message) || !message.trim()) throw fail(400, "message must be a string without NUL bytes");
      const job = update(id, (j, dir) => {
        if (LIVE.includes(j.state) || live.has(id)) throw fail(409, `job is ${j.state}`);
        // a re-render that fails puts the job back in this state, as a Mac iteration does
        const before = j.state;
        plan(j, dir);
        j.ask = { message, source, ...render && { render, before } };
        j.error = null;
      });
      return job.needsApproval ? job : admit(job);
    },
    refreshBrandKit(org, campaign) {
      const [o, c, dir] = campaignOf(`${org}/${campaign}`);
      if (c === "brand-kit") throw fail(404, `unknown campaign: ${org}/${campaign}`);
      if (!fs.existsSync(kitOf(o))) throw fail(409, `no brand kit for ${o}`);
      snapshot(kitOf(o), path.join(dir, "brand-kit-snapshot"));
      return { snapshot: path.join(dir, "brand-kit-snapshot") };
    },
    create,
    stages,
    // a stage job left out: it counts as approved, and keeps none of what a run made
    skip: (id) => finalize(id, [], true),
    get: (id) => read(dirOf(id)),
    list(ref, state, includeArchived = false) {
      const [org, campaign] = campaignOf(ref);
      return index.jobs(org, campaign).map((row) => read(row.path))
        .filter((job) => (includeArchived || !job.archived) && (!state || job.state === state));
    },
  };
}
