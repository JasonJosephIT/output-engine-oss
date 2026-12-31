// The assets layer (#40): a job's sources by kind, and iterating on them from the app. Every
// iteration's output comes back as new item versions through jobs.iterate (jobs.js).
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { fail } from "./errors.js";
import { gpuWorst, PODS } from "./gpu.js";
import { homeOf, readJson, text } from "./job-files.js";
import { ANGLES, INFRA, presets, QUALITY, renderRun, renderSpec } from "./render.js";
import { parseKeys, remaining, reserve, round, settle, spent } from "./plugins/output-engine/lib/common.mjs";

const SKILLS = path.join(path.dirname(fileURLToPath(import.meta.url)), "plugins", "output-engine", "skills");
const BRIDGES = { opendesign: path.join(SKILLS, "open-design-bridge", "scripts", "opendesign.mjs"),
  nodetool: path.join(SKILLS, "nodetool-bridge", "scripts", "nodetool.mjs") };

// the Mac app each kind opens in; a generic source is only revealed in Finder (`open -R`): an
// agent-written .command or .app must never run on a click
const APPS = { "open-design": "Open Design", nodetool: "Nodetool", blender: "Blender", generic: null };
// its rejection's message carries open's stderr
const openApp = (args) => promisify(execFile)("open", args);
// an id an agent wrote, before it reaches a bridge's argv (never an option)
const ID = /^\w[\w-]*$/;

const OD_TEXTS = ["headline", "subline", "button"];
// ponytail: the common social sizes (CSS px; Open Design exports images at 2x)
const OD_SIZES = [[1080, 1080], [1080, 1350], [1080, 1920], [1920, 1080]];

const plain = (v) => v?.constructor === Object;
const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };

// A source's kind, by its name: an Open Design project (*.od.zip, or a folder holding
// open-design.json), a NodeTool workflow (*.nodetool.json), a .blend, or anything else.
const kindOf = (abs) => abs.endsWith(".od.zip") || isDir(abs) && fs.existsSync(path.join(abs, "open-design.json"))
  ? "open-design" : abs.endsWith(".nodetool.json") ? "nodetool" : abs.endsWith(".blend") ? "blender" : "generic";

// the hex colours (#rrggbb) of the campaign's DESIGN.md snapshot, lower case, each once
const colours = (campaignDir) => {
  let md = "";
  try { md = fs.readFileSync(path.join(campaignDir, "brand-kit-snapshot", "DESIGN.md"), "utf8"); } catch {}
  return [...new Set([...md.matchAll(/#[0-9a-f]{6}(?![0-9a-f])/gi)].map((m) => m[0].toLowerCase()))];
};

// Runs a bridge script with node; resolves to its parsed JSON output, rejects with its stderr.
// signal (the iteration's stop) kills it.
const bridge = (script, args, cwd, env, signal) => new Promise((resolve, reject) => {
  execFile(process.execPath, [script, ...args], { cwd, env, signal, killSignal: "SIGKILL", timeout: 3_600_000,
    maxBuffer: 16 << 20 },
    (err, out, stderr) => {
      if (err) return reject(new Error(`${path.basename(script)} ${args[0]}: ${stderr.trim().split("\n").at(-1) ||
        err.message}`));
      try { resolve(JSON.parse(out)); } catch { resolve({}); }
    });
});

// the item name an output of this source gets: its name without the kind's extension
const baseOf = (source) => path.basename(source).replace(/(\.od\.zip|\.nodetool\.json|\.blend)$/, "");

export function openAssets(config, index, jobs) {
  const bridges = { ...BRIDGES, ...config.bridges };
  const jobDir = (id) => {
    jobs.get(id); // 404 for an unknown job
    return index.job(String(id)).path;
  };

  const describe = (job, dir, source) => {
    const abs = path.join(dir, source), kind = kindOf(abs);
    let editable = {};
    if (kind === "open-design") editable = { texts: OD_TEXTS, colours: colours(homeOf(dir)), sizes: OD_SIZES };
    if (kind === "nodetool") {
      const wf = readJson(abs);
      editable = { workflow: wf?.id ?? null, nodes: (wf?.graph?.nodes ?? [])
        .map((n) => ({ id: n.id, type: n.type, settings: n.data ?? {} })) };
    }
    if (kind === "blender" && job.render?.kind) editable = { presets: presets(config).map((p) => p.name),
      angles: ANGLES, preset: job.render.preset ?? job.render.presets[0], angle: job.render.angle,
      // a cloud job re-renders on GPU pods: what one click may cost if every retry is needed, and per pod
      ...jobs.cloudFor(job.id) && { estimate: round((1 + INFRA + QUALITY) * PODS * gpuWorst(config)),
        perPod: gpuWorst(config) } };
    return { source, kind, editable };
  };
  const list = (id) => {
    const job = jobs.get(id), dir = jobDir(id);
    return job.sources.map((s) => describe(job, dir, s));
  };

  // the job, its folder and one of its sources (by its job-relative path, as job.sources lists it)
  const sourceOf = (id, source) => {
    const job = jobs.get(id), dir = jobDir(id);
    if (!job.sources.includes(source)) throw fail(400, `unknown source: ${source}`);
    let real;
    try { real = fs.realpathSync(path.join(dir, source)); } catch { throw fail(400, `source is gone: ${source}`); }
    if (!real.startsWith(fs.realpathSync(dir) + path.sep)) throw fail(400, `source is outside the job: ${source}`);
    return { job, dir, abs: real, kind: kindOf(real) };
  };
  const macOnly = (job) => {
    if ((job.runs.at(-1)?.room ?? "mac") !== "mac") throw fail(409, "this job runs in the cloud; iterate on it there");
  };

  // Open Design: an edit run for the new texts and background (when there are any), then one image
  // export per size. The project is in open-design.json ({ project, file }) in the folder, or in
  // the bridge's sidecar (<file>.json, source_ids) beside an .od.zip.
  const odReexport = ({ job, dir, abs, source }, p) => {
    if (!plain(p)) throw fail(400, "params must be an object");
    const { texts = {}, background, sizes } = p;
    if (!plain(texts) || !Object.entries(texts).every(([k, v]) => OD_TEXTS.includes(k) && text(v)))
      throw fail(400, `texts must be an object of ${OD_TEXTS.join(", ")} strings`);
    if (background !== undefined && !(text(background) && colours(homeOf(dir)).includes(background.toLowerCase())))
      throw fail(400, "background must be one of the DESIGN.md colours");
    if (!Array.isArray(sizes) || !sizes.length || !sizes.every((s) => Array.isArray(s) && s.length === 2 &&
      s.every((v) => Number.isInteger(v) && v > 0 && v <= 8192)))
      throw fail(400, "sizes must be a list of [width, height] in px (1 to 8192)");
    macOnly(job);
    const ref = readJson(isDir(abs) ? path.join(abs, "open-design.json") : abs + ".json") ?? {};
    const project = ref.project ?? ref.source_ids?.project, file = ref.file ?? ref.source_ids?.path ?? "index.html";
    if (!text(project) || !ID.test(project)) throw fail(409, "no valid Open Design project id for this source");
    if (!text(file) || file.startsWith("-")) throw fail(409, "no valid Open Design file for this source");
    const name = baseOf(source);
    return jobs.iterate(job.id, "open-design", async (cwd, { env, signal }) => {
      const changes = [...Object.entries(texts).map(([k, v]) => `- Set the ${k} text to: ${v}`),
        ...background ? [`- Set the background colour to ${background.toLowerCase()}`] : []];
      if (changes.length) {
        const msg = path.join(cwd, "message.md");
        fs.writeFileSync(msg, `Edit ${file} in place. Change only this, nothing else:\n${changes.join("\n")}\n`);
        await bridge(bridges.opendesign, ["run", `--project=${project}`, `--message-file=${msg}`], cwd, env, signal);
      }
      // the bridge writes a sidecar beside each export: exports/ keeps both, items/ gets the image
      for (const [w, h] of sizes) {
        const out = path.join(cwd, "exports", `${name}-${w}x${h}.png`);
        await bridge(bridges.opendesign, ["export", `--project=${project}`, `--file=${file}`, "--format", "image",
          "--width", String(w), "--height", String(h), `--out=${out}`], cwd, env, signal);
        fs.copyFileSync(out, path.join(cwd, "items", path.basename(out)));
      }
      return { cost: 0 };
    });
  };

  // NodeTool: the saved workflow re-run with one input node's settings changed (its value rides
  // as a param). ponytail: no edited-graph runs until they are checked against live NodeTool; other
  // nodes refuse. The estimate is the workflow JSON's `estimate` (USD), else
  // config.nodetoolEstimate, else $1; the run reserves it and settles what the outputs' sidecars
  // report (the estimate when they report nothing, or when the run fails).
  const isInput = (n) => /(^|\.)input\.|Input$/i.test(n.type ?? "");
  const nodetoolRerun = ({ job, dir, abs, source }, p) => {
    if (!plain(p)) throw fail(400, "params must be an object");
    const { node, settings, dryRun } = p;
    const wf = readJson(abs);
    const nodes = wf?.graph?.nodes;
    if (!Array.isArray(nodes) || !text(wf.id) || !ID.test(wf.id))
      throw fail(409, "this NodeTool source has no valid workflow id or graph");
    const i = nodes.findIndex((n) => n.id === node);
    if (i < 0) throw fail(400, `unknown node: ${node}`);
    if (!plain(settings)) throw fail(400, "settings must be an object");
    if (!isInput(nodes[i])) throw fail(409, "only input-node settings can change for now");
    macOnly(job);
    const estimate = typeof wf.estimate === "number" && wf.estimate >= 0 ? wf.estimate : config.nodetoolEstimate ?? 1;
    if (dryRun === true) return [200, { estimate }];
    const ledger = path.join(homeOf(dir), "spend.jsonl"), left = remaining(ledger);
    if (estimate > left) throw fail(402, `spend gate: the re-run's $${estimate} does not fit; $${left} of the ` +
      `$${spent(ledger).cap} cap is left`);
    const params = Object.fromEntries(nodes.map((n, k) => k === i ? { ...n, data: { ...n.data, ...settings } } : n)
      .filter((n) => isInput(n) && text(n.data?.name)).map((n) => [n.data.name, n.data.value]));
    const name = baseOf(source);
    return jobs.iterate(job.id, "nodetool", async (cwd, ctl) => {
      const id = reserve({ ledger: ctl.ledger, usd: estimate, provider: "nodetool", job: ctl.job, run: ctl.run,
        note: `re-run ${wf.id} from ${node}`, secrets: Object.values(parseKeys(config.keysFile).keys) });
      fs.writeFileSync(path.join(cwd, "params.json"), JSON.stringify(params));
      let out;
      // a failed run costs what closeRun books for its open reservation: the estimate
      try {
        out = await bridge(bridges.nodetool, ["run", wf.id, `--params=${path.join(cwd, "params.json")}`,
          `--out=${path.join(cwd, "exports")}`], cwd, ctl.env, ctl.signal);
      } catch (e) { throw Object.assign(e, { cost: estimate }); }
      const made = Array.isArray(out.files) ? out.files : [];
      made.forEach((f, k) => fs.copyFileSync(f.path, path.join(cwd, "items",
        `${name}${k ? `-${k + 1}` : ""}${path.extname(f.path)}`)));
      const costs = made.map((f) => readJson(f.sidecar)?.cost_if_known).filter((c) => typeof c === "number" && c >= 0);
      let cost = costs.length ? costs.reduce((a, b) => a + b, 0) : estimate;
      // the outputs are paid for: a ledger in trouble keeps them, at the estimate closeRun books
      try { settle({ ledger: ctl.ledger, id, usd: cost }); }
      catch (e) { console.error(`job ${ctl.job}: spend ledger:`, e.message); cost = estimate; }
      return { cost };
    });
  };

  // Blender: a render job's render again (render.js, from the snapshot's product entry) with a new
  // preset (a lighting set's one preset) and/or angle. $0 on the Mac: the vision check runs on the
  // subscription. A cloud job's goes to its room as a scoped render run, on GPU pods.
  const blenderRerender = ({ job, dir, abs }, p = {}) => {
    if (!job.render?.kind) throw fail(409, "only a render job's scene re-renders here; ask the agent or open it in Blender");
    if (!plain(p)) throw fail(400, "params must be an object");
    const { preset, angle } = p;
    const spec = renderSpec(config, { ...job.render, ...angle !== undefined && { angle },
      ...preset !== undefined && (job.render.kind === "lighting-set" ? { presets: [preset] } : { preset }) },
    jobs.cloudFor(job.id));
    if (jobs.cloudFor(job.id)) return jobs.ask(job.id, `Re-render with lighting ${(spec.presets ?? [spec.preset]).join(", ")}` +
      ` and the ${typeof spec.angle === "string" ? spec.angle : "custom"} angle`, abs, spec);
    const product = path.join(homeOf(dir), "brand-kit-snapshot", "products", spec.product);
    return jobs.iterate(job.id, "blender", async (cwd, ctl) => {
      const { items, cost } = await renderRun(config, spec, cwd, product, ctl);
      return { cost, render: spec,
        flagged: Object.fromEntries(items.filter((i) => i.flagged).map((i) => [i.file, i.flagged])) };
    });
  };

  const askAgent = ({ job, abs }, p) => {
    if (!plain(p)) throw fail(400, "params must be an object");
    return jobs.ask(job.id, p.message, abs);
  };

  const ACTIONS = { "ask-agent": [null, askAgent], "blender-rerender": ["blender", blenderRerender],
    "od-reexport": ["open-design", odReexport], "nodetool-rerun": ["nodetool", nodetoolRerun] };

  return {
    list,
    // ponytail: no file watching; Bring back (copy) is the user saying "I saved it"
    open: async (id, { source } = {}) => {
      const { abs, kind } = sourceOf(id, source);
      const args = APPS[kind] ? ["-a", APPS[kind], abs] : ["-R", abs];
      try { await (config.openApp ?? openApp)(args); } catch (e) { throw fail(502, e.message); }
      return { opened: source };
    },
    copy: (id, { source } = {}) => {
      const { job, abs } = sourceOf(id, source);
      if (!fs.statSync(abs).isFile()) throw fail(409, "a folder cannot come back as an item; re-export it instead");
      return jobs.iterate(job.id, "import", async (cwd) => {
        fs.copyFileSync(abs, path.join(cwd, "items", path.basename(abs)));
        return { cost: 0 };
      });
    },
    // [status, body]: 202 and the job when an iteration starts, 200 and { estimate } for a dry run
    iterate: (id, { source, action, params } = {}) => {
      const a = ACTIONS[action];
      if (!a) throw fail(400, `action must be one of ${Object.keys(ACTIONS).join(", ")}`);
      const src = { ...sourceOf(id, source), source };
      if (a[0] && src.kind !== a[0]) throw fail(400, `${action} is for ${a[0]} sources; this one is ${src.kind}`);
      const out = a[1](src, params);
      return Array.isArray(out) ? out : [202, out];
    },
    campaign: (org, campaign) => jobs.list(`${org}/${campaign}`)
      .flatMap((j) => list(j.id).map((a) => ({ job: j.id, ...a }))),
  };
}
