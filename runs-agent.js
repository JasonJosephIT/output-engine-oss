// Agent runs: one run of a job is claude -p in runs/<n>/ on the Mac, or the job's cloud room
// (runs-cloud.js). A render job's run that is not a scoped run is the engine's own render: runs-mac.js
// on the Mac, room/render-job.mjs in a cloud campaign's room.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { targetOf } from "./brandkit.js";
import { fail } from "./errors.js";
import { homeOf, land, read } from "./job-files.js";
import { MODEL, presets } from "./render.js";
import { fenceFor, PROCESSES, SYSTEM_RULES } from "./processes.js";
import { scrub } from "./plugins/output-engine/lib/common.mjs";
import { isPackage } from "./runs-mac.js";

// the spend gate as the Mac has it, and as a cloud room has it (room/Dockerfile copies the plugin to /opt/oe)
const GATE = path.join(path.dirname(fileURLToPath(import.meta.url)), "plugins", "output-engine",
  "scripts", "oe-spend.mjs");
const ROOM_GATE = "/opt/oe/plugins/output-engine/scripts/oe-spend.mjs";
const COMFY = path.join(path.dirname(GATE), "..", "skills", "comfy-bridge", "scripts", "comfy.mjs");

// What the agent is told. redo: the items to redo; prev: the previous run's folder.
// cwd is <campaign or brand-kit>/jobs/<id>/runs/<n>.
// ask: { message, source } for a scoped run from the assets layer (#40).
// gate: the spend gate's command (a cloud room's names its run, see startRun)
// brief: a stage job's campaign brief.md; mac: a Mac run, which generates media through Comfy Cloud
const prompt = (job, cwd, redo, prev, ask, gate = `node "${GATE}"`, brief, mac = false) => [
  `You are running the Output Engine job "${job.title}".`,
  `Stages: ${job.stages.join(", ")}.`,
  `Acceptance criteria:\n${job.criteria}`,
  ...job.kind === "stage" ? [
    `This is the campaign's shared ${job.stage} stage: every other job of the campaign starts from ` +
      `what it makes once approved. Its process prompt:\n${SYSTEM_RULES}\n\n${PROCESSES[job.stage].role_prompt}`,
    `The campaign brief (brief.md):\n${fenceFor(brief)}\n${brief}\n${fenceFor(brief)}`,
  ] : [],
  ...job.kind === "brand-kit" ? [
    `This is a brand kit job. Edit its target in place: ${targetOf(path.resolve(cwd, "../../../.."),
      job.target).edit}. Your items are what the user reviews.`,
    "Never invent colours, logos or packaging: write `NONE UPLOADED — BLOCKER` for anything missing.",
    ...job.target.startsWith("product:") ? [
      "When model/ has no .glb/.gltf/.obj/.fbx/.blend, build the 3D model with Sculta using the " +
        "`product-model` skill (`model.mjs build`) from the dimensions in product.md and the dieline " +
        "in label/ (never hand-model in Blender; no image-to-3D). Keep the parametric .sculta source " +
        "beside the .glb in model/ and use reserved material names (label_wrap, label_front, glass, " +
        "liquid) so Blender handles lighting, shadow capture, refraction and label binding. Put the " +
        "label art in label/.",
      "After your run the engine renders the review package itself in Blender (front, three-quarter, " +
        "back and top-down stills, a turntable, one scatter per ingredient). Its file names start with " +
        "view-, which is reserved: name none of your items view-*. A reference photo for a view is " +
        "refs/<angle>.* (front, three-quarter, back, top-down).",
    ] : job.target.startsWith("ingredients:") ? [
      "Each ingredient is ingredients/<slug>/: procedural settings in ingredient.json " +
        '({ "shape": "flake" | "chunk" | "sphere" | "liquid", "size_mm": [min, max], "color": [r, g, b], ' +
        '"roughness", "count" }) and a reference photo.',
    ] : [],
    ...job.target !== "design" ? ["2D inputs (textures, ingredient references, label cleanup) are the " +
      "only AI generation. It is paid, so ask first: unless the criteria or the user's message approve it, " +
      "reserve nothing; write in report.md what you would generate and its estimate in USD for the user " +
      "to approve, or write a reference request refs/request-<slug>.md in the product entry (what is " +
      "needed, ready-made prompts, which source photos to attach); note it in report.md and stop. " +
      "What the user drops into refs/ counts as an upload."] : [],
  ] : [`The brand kit is the snapshot at ${path.resolve(cwd, "../../../..", "brand-kit-snapshot")}` +
    `${path.sep}; read it, never edit it.`],
  `Write the return package into the current directory (${cwd}): items/ (each deliverable as ` +
    "one file), sources/ (what you used), report.md (what you did and how each item meets the " +
    "criteria) and handoff.md (what a later run needs to carry on).",
  "An Open Design project you used goes in sources/ as a folder holding open-design.json " +
    '{ "project": "<project id>", "file": "<the design file>" }, so the app can re-export it.',
  "Before you finish, review the items once against the acceptance criteria; fix and recheck " +
    "at most 2 times.",
  ...ask ? [
    `This is a scoped run on one source: ${ask.source}. Do only what this asks:\n${ask.message}`,
    "Write each deliverable you change or make into items/: a file named like an existing item " +
      "becomes its next version. Write any source you change into sources/.",
  ] : redo.length ? [
    "This is a redo run. Redo only these items, keeping their file names:\n" +
      redo.map((i) => `- ${i.file}: ${i.feedback ?? ""}`).join("\n"),
    `Start from the previous run's handoff ${path.join(prev, "handoff.md")} and sources ` +
      `${path.join(prev, "sources")}${path.sep}.`,
  ] : [],
  `Every paid call goes through the spend gate: run \`${gate} reserve <worst-case usd> ` +
    `<provider> [note]\` before it and \`${gate} settle <id> <actual usd>\` after it. ` +
    "If reserve exits non-zero for any reason, do not make the call: write handoff.md and stop.",
  ...mac ? [`Generate images and video only with the comfy-bridge skill (\`node "${COMFY}"\`; OpenRouter is ` +
    "for text only). Here the engine runs each workflow inside this run's spend ledger, so do not reserve " +
    "for it; its exit 4 is a refusal: stop as above."] : [],
  ...job.runs.at(-2)?.paused ? ["The spend gate paused the previous run; the spend is approved " +
    `now. Carry on from its handoff ${path.resolve(cwd, "..", String(job.runs.at(-2).n),
      "handoff.md")}.`] : [],
].join("\n\n");

// a campaign's brief.md, its first 64 KB at most
const BRIEF_MAX = 64 * 1024;
const readBrief = (file) => {
  let fd;
  try {
    fd = fs.openSync(file, "r");
    const buf = Buffer.alloc(BRIEF_MAX + 1), n = fs.readSync(fd, buf, 0, buf.length, 0);
    const brief = buf.subarray(0, Math.min(n, BRIEF_MAX)).toString("utf8");
    return n > BRIEF_MAX ? `${brief}\n\n(brief.md is cut at 64 KB)` : brief;
  } catch { return "TBD — the campaign has no brief.md."; }
  finally { if (fd !== undefined) fs.closeSync(fd); }
};

export function openAgentRuns({ config, events, live, dirOf, update, guard, runEnv, endRun, streamed }, { cloud, mac }) {
  return (id) => {
    // a scoped run (#40), or the resumption of one the spend gate paused: an agent run even on a
    // render job, kept on its run record
    const prior = read(dirOf(id)), paused = prior.runs.at(-1)?.paused && prior.runs.at(-1);
    const ask = prior.ask ?? (paused ? paused.ask : undefined);
    // a product brand kit job whose redo is only review package items, or whose package run was stopped
    // or interrupted, renders the package again without an agent run
    const kitJob = prior.kind === "brand-kit" && prior.target !== "design" && !ask;
    const product = kitJob && prior.target.startsWith("product:");
    const redoing = prior.items.filter((i) => i.review === "redo"), last = prior.runs.at(-1);
    if (product && (redoing.length && redoing.every((i) => isPackage(prior, i)) || last?.package && last.exit === null))
      return mac.startPackage(id);
    const cloudState = cloud.cloudFor(prior);
    if (prior.render?.kind && !ask && !cloudState) return mac.startRender(id);
    if (prior.comfy && !ask && !cloudState) return mac.startComfy(id);
    // a cloud render job's render (or re-render, ask.render) runs room/render-job.mjs in its room
    const renders = cloudState && prior.render?.kind && (!ask || ask.render);
    let n, cwd, redo = [], prev, prevN;
    update(id, (job, dir) => {
      n = job.runs.length + 1;
      cwd = path.join(dir, "runs", String(n));
      delete job.ask;
      // package items in a redo are the engine's to render again, after the agent
      redo = ask ? [] : job.items.filter((i) => i.review === "redo" && !isPackage(job, i));
      // a redo starts from the last run that came back, not from a failed retry
      prevN = job.runs.findLast((r) => r.exit === 0 && r.report && !r.package)?.n;
      prev = path.join(dir, "runs", String(prevN));
      fs.mkdirSync(cwd, { recursive: true });
      // a run after one that failed or was stopped is a retry of it
      const last = job.runs.at(-1);
      const retryOf = last && !last.iteration && (last.exit !== 0 || !last.report) ? last.n : null;
      job.state = "starting";
      job.error = null;
      job.runs.push({ n, room: cloudState ? "cloud" : "mac", agent: { harness: "claude-code", model: null },
        started: new Date().toISOString(), ended: null, cost: 0, report: null, exit: null,
        pid: null, retryOf, ...cloudState && { pod: null }, ...ask && { ask } });
    });
    const job = read(dirOf(id));
    if (renders) {
      const spec = ask?.render ?? job.render, names = spec.presets ?? [spec.preset];
      const request = { render: spec, redo: redo.map(({ file, feedback }) => ({ file, feedback })),
        presets: presets(config).filter((p) => !p.builtin && names.includes(p.name)).map(({ builtin, ...p }) => p),
        renderTimeoutMs: config.renderTimeoutMs, podBootMs: config.podBootMs };
      const ms = config.roomTimeoutMs;
      return cloud.start(id, n, cloudState, "This is a render job's run in its cloud room. Run this one command " +
        `with the Bash tool and a timeout of ${ms} ms (it can take that long; never in the background, never ` +
        `twice), then reply with its last line of output and stop:\n\nnode /opt/oe/room/render-job.mjs ` +
        `/workspace/jobs/${id} ${n}\n\nDo nothing else: the command writes the return package and run.json itself.`,
      { request, product: path.join(homeOf(dirOf(id)), "brand-kit-snapshot", "products", spec.product) });
    }
    let brief;
    if (job.kind === "stage") brief = readBrief(path.join(homeOf(dirOf(id)), "brief.md"));
    if (cloudState) {
      const at = `/workspace/jobs/${id}/runs`, here = `${at}/${n}`;
      return cloud.start(id, n, cloudState, prompt(job, here, redo, `${at}/${prevN}`, ask,
        `OE_RUN=${n} node "${ROOM_GATE}"`, brief) + "\n\n" +
        `This run is in a cloud room: work in ${here}. When the return package is complete, write ` +
        `run.json last in ${here}: { "status": "done" (or "failed" with an "error"), "files": [{ "name": ` +
        `<path relative to ${here}>, "bytes": <size> }] } listing every file you wrote there.`);
    }
    const { env, secrets, keysFile } = runEnv(id, n);
    let child;
    try {
      child = spawn(config.claudeBin, ["-p", "--input-format", "stream-json",
        "--output-format", "stream-json", "--verbose", "--permission-mode", "bypassPermissions",
        ...config.claudeArgs], { cwd, env, stdio: ["pipe", "pipe", "pipe"], detached: true });
    } catch (e) { fs.rmSync(keysFile, { force: true }); throw e; }
    // its own process group, so a stop also reaches claude's tool subprocesses
    const kill = (sig) => { try { process.kill(-child.pid, sig); } catch {} };
    // Each user line gets one result; stdin closes once none is unanswered, so claude exits.
    // A busy CLI may answer several queued lines with one result: after a result, tellIdleMs
    // without output closes stdin anyway.
    let unanswered = 0, stopped = false, killer, idle;
    const say = (content) => {
      unanswered++;
      child.stdin.write(JSON.stringify({ type: "user", message: { role: "user", content } }) + "\n");
    };
    child.stdin.on("error", () => {}); // EPIPE when claude dies first; close reports that
    const handle = {
      child,
      tell: (message) => {
        if (child.stdin.writableEnded) throw fail(409, "job is finishing");
        say(message);
      },
      stop: () => {
        stopped = true;
        kill("SIGTERM");
        killer = setTimeout(() => kill("SIGKILL"), 5000);
      },
    };
    live.set(id, handle);
    say(prompt(job, cwd, redo, prev, ask, undefined, brief, true));
    if (child.pid) update(id, (j) => { j.runs.at(-1).pid = child.pid; });
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    let rest = "", stderr = "", cost = 0;
    // a result answers a told line; after a stop, its cost is not the run's
    const event = (line) => {
      let e;
      try { e = JSON.parse(line); } catch { return; }
      if (e.type === "result") {
        if (--unanswered <= 0) child.stdin.end();
        else {
          clearTimeout(idle);
          idle = setTimeout(() => child.stdin.end(), config.tellIdleMs);
        }
        if (stopped) return;
        if (typeof e.total_cost_usd === "number") cost = e.total_cost_usd;
      }
      streamed(id, e);
    };
    let running = false;
    // whole lines only reach stream.jsonl, so a key split across two chunks is scrubbed too
    const log = (line, end = "\n") => fs.appendFileSync(path.join(cwd, "stream.jsonl"), line + end);
    child.stdout.on("data", guard(id, (chunk) => {
      clearTimeout(idle);
      if (!running && !stopped) {
        running = true;
        update(id, (j) => { j.state = "running"; });
      }
      const lines = (rest + chunk).split("\n");
      rest = lines.pop();
      for (const raw of lines) {
        const line = scrub(raw, secrets);
        log(line);
        events.emit("line", id, line);
        event(line);
      }
    }));
    child.stderr.on("data", (chunk) => { stderr = (stderr + chunk).slice(-2048); });
    let done = false;
    const finish = guard(id, (exit, error) => {
      if (done) return;
      done = true;
      clearTimeout(killer);
      clearTimeout(idle);
      rest = scrub(rest, secrets);
      if (rest) {
        log(rest, "");
        if (!stopped) {
          events.emit("line", id, rest);
          event(rest);
        }
      }
      // a stopped run is only stopped; a refused paid call can pause any other (endRun)
      let pkg = false;
      endRun(id, n, { handle, keysFile, secrets, cost, exit: stopped ? null : exit, agent: !stopped }, (j, r) => {
        if (stopped) { j.state = "stopped"; j.error = "stopped by user"; return; }
        if (exit !== 0 || !r.report) {
          j.state = "failed";
          j.error = scrub(error || (exit === 0 ? "no report.md" : stderr || `exit ${exit}`), secrets);
          return;
        }
        land(j, n, cwd, ask);
        if (!kitJob) return;
        // what this run asked the user for, and for a product the engine's review package once there is a model
        const entry = path.join(homeOf(dirOf(id)), "products", j.target.split(":")[1]), refs = path.join(entry, "refs");
        let asked = [];
        try {
          asked = fs.readdirSync(refs).filter((f) => /^request-.*\.md$/.test(f) &&
            fs.statSync(path.join(refs, f)).mtimeMs >= Date.parse(r.started)).sort().map((f) => `refs/${f}`);
        } catch {}
        if (asked.length) j.requests = asked;
        else delete j.requests;
        if (!product) return;
        let models = [];
        try { models = fs.readdirSync(path.join(entry, "model")).filter((f) => MODEL.test(f)); } catch {}
        if (models.length) { j.state = "running"; pkg = true; }
        else fs.appendFileSync(path.join(cwd, "report.md"), "\n\nReview package: not rendered, model/ has no model file.\n");
      });
      if (pkg) mac.startPackage(id);
    });
    child.on("error", (e) => finish(null, e.message));
    child.on("close", (code) => finish(code));
  };
}
