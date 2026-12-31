import http from "node:http";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { openDb, KEY_SLOTS } from "./db.js";
import { complete, resolveKey } from "./llm.js";
import { ask, parseHandoff, questionsFor, recommend } from "./judge.js";
import { detect, summarize } from "./hive.js";
import { extractText } from "./extract.js";
import { McpClient } from "./mcp.js";
import { answerMcp, engineTools } from "./mcp-server.js";
import { openOrgIndex } from "./orgs.js";
import { frontMatter, kitStatus } from "./brandkit.js";
import { loadTemplates, listing, runTemplate, TABS } from "./templates.js";
import { readiness } from "./readiness.js";
import { orgOverview } from "./overview.js";
import { fail } from "./errors.js";
import { campaignState, LIVE } from "./job-files.js";
import { openJobs } from "./jobs.js";
import { openAssets } from "./assets.js";
import { openCloud } from "./cloud.js";
import { openPuller } from "./pull.js";
import { openGpu, podsMarker } from "./gpu.js";
import { openRooms } from "./rooms.js";
import { presets, renderSpec, savePreset } from "./render.js";
import { PROCESS_ORDER, PROCESSES, OPTIONAL_PROCESSES, TOOL_PROCESSES, buildMessages, fenceFor,
  detectionEvidence } from "./processes.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PROVIDERS = ["anthropic", "openai", "typesafe", "hive"];
const KEY_FIELDS = ["provider", "api_key", "model", "base_url"];
const MAX_BODY = 200 * 1024 * 1024;

// A provider only accepts tool names made of these characters.
const clean = (s) => String(s).replace(/[^A-Za-z0-9_-]/g, "_");

// Routing hints: three more questions on the input run's judgment, about which of the three
// optional branches this campaign looks like it needs. They are advice on a card — the Skip button
// stays the human's.
const HINT_QUESTIONS = {
  has_social_deliverable: { type: "noul",
    instructions: "Does this campaign need social deliverables?",
    criteria: { true: "paid or organic social posts, social ads, or short video made for social \
feeds are asked for or clearly implied",
      false: "nothing in the brief or the uploads is meant for a social feed" } },
  has_longform_deliverable: { type: "noul",
    instructions: "Does this campaign need long-form deliverables?",
    criteria: { true: "episodes, explainers, long-form YouTube or another piece watched in one \
sitting are asked for or clearly implied",
      false: "nothing in the brief or the uploads is long-form" } },
  has_generative_deliverable: { type: "noul",
    instructions: "Does this campaign need generated media?",
    criteria: { true: "the brief or the uploads ask for media that is generated, animated or \
otherwise created rather than filmed, or rule out a live-action shoot",
      false: "the campaign expects filmed or already-existing footage and nothing asks for \
generated media" } },
};

// Tool narrowing: this question is asked once per exposed tool, keyed by the tool's name, over
// the record the run is about to carry out and the list of tools with their descriptions.
const NARROW_QUESTION = { type: "noul",
  instructions: "Is this tool needed to carry out the actions this record plans?",
  criteria: { true: "the record plans an action this tool performs, or needs something it reads",
    false: "nothing in the record needs this tool" } };
// ponytail: a judgment per tool is already 40 questions — one request, no pagination
const MAX_NARROWED = 40;
// Open Design's CLI inside the macOS app bundle. It is run with node because /usr/bin/od (octal
// dump) shadows the app's own `od` on macOS.
const OPEN_DESIGN_CLI = "/Applications/Open Design.app/Contents/Resources/app/prebundled/daemon/daemon-cli.mjs";

// The uploads Hive can score: its image and video formats by extension, and any audio.
const HIVE_MEDIA = (u) => /^audio\//.test(u.mime) || (/^(image|video)\//.test(u.mime) &&
  /\.(gif|jpe?g|png|webp|mp4|webm|avi|mkv|wmv|mov)$/i.test(u.filename));
// ponytail: the file rides as base64 in JSON; raise this when Hive's real limit is known
const HIVE_MAX_BYTES = 40 * 1024 * 1024;
const HIVE_DEMO_IMAGE = "https://d24edro6ichpbm.thehive.ai/demo_static_media/brands/brands_6.jpg";

// Trust boundary: an uploaded filename never escapes ${DATA_DIR}/assets.
const safeName = (name) => path.basename(name).replace(/[^\w.\-]/g, "_");

// A folder is a label, not a path on disk: the bytes always live flat in ${DATA_DIR}/assets.
const safeFolder = (folder) => String(folder ?? "").split("/")
  .filter((seg) => seg && seg !== "." && seg !== "..").slice(0, 8).map(safeName).join("/");

// Only types that cannot script in our origin render inline; everything else downloads.
// SVG can carry script, so it downloads even though it is an image.
const inlineOk = (mime = "") =>
  !mime.startsWith("image/svg+xml") &&
  (mime.startsWith("image/") || mime.startsWith("text/plain") ||
    mime.startsWith("text/markdown") || mime === "application/pdf");

// what a review item is served as, by extension; anything else is application/octet-stream
const ITEM_TYPES = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp",
  gif: "image/gif", mp4: "video/mp4", mov: "video/quicktime", pdf: "application/pdf",
  txt: "text/plain; charset=utf-8", md: "text/plain; charset=utf-8" };

const sse = (res) => res.writeHead(200, { "content-type": "text/event-stream",
  "cache-control": "no-cache" }).flushHeaders();

export function json(res, status, obj) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(obj));
}

// Never expose api_key: only whether one is set and its last 4 characters.
const mask = (r) => ({
  slot: r.slot, provider: r.provider, model: r.model, base_url: r.base_url,
  has_key: !!r.api_key, key_hint: r.api_key ? r.api_key.slice(-4) : "",
});

// An MCP server row as the UI wants it: args and env parsed, enabled as a boolean.
const mcpRow = (r) => ({ ...r, args: JSON.parse(r.args), env: JSON.parse(r.env), enabled: !!r.enabled });

// How a stored row is handed to the client: a url server is reached over HTTP, and its env
// is the headers that ride along — there is no child process to give an environment to.
const mcpSpec = (r) => r.url
  ? { name: r.name, url: r.url, headers: JSON.parse(r.env) }
  : { name: r.name, command: r.command, args: JSON.parse(r.args), env: JSON.parse(r.env) };

// Validate the writable fields of an MCP server; "" means fine. A partial patch may leave
// name out, but may not blank it, and its caller merges it with the stored row first, so
// command and url are judged over the whole server.
const mcpError = (patch, partial) => {
  if (!(partial && patch.name === undefined) && (typeof patch.name !== "string" || !patch.name.trim()))
    return "name is required";
  for (const f of ["command", "url"])
    if (patch[f] !== undefined && typeof patch[f] !== "string") return `${f} must be a string`;
  const command = (patch.command || "").trim(), url = (patch.url || "").trim();
  if (!command && !url) return "command or url is required";
  if (command && url) return "set command or url, not both";
  if (url && !/^https?:\/\//.test(url)) return "url must start with http:// or https://";
  // a server may be bound to one tool process; "" means all of them
  if (patch.process_id !== undefined && !["", ...TOOL_PROCESSES].includes(patch.process_id))
    return `process_id must be one of: ${TOOL_PROCESSES.join(", ")}`;
  if (patch.args !== undefined &&
    (!Array.isArray(patch.args) || patch.args.some((a) => typeof a !== "string")))
    return "args must be an array of strings";
  if (patch.env !== undefined && (patch.env === null || typeof patch.env !== "object" ||
    Array.isArray(patch.env) || Object.values(patch.env).some((v) => typeof v !== "string")))
    return "env must be an object of strings";
  if (patch.enabled !== undefined && typeof patch.enabled !== "boolean")
    return "enabled must be a boolean";
  return "";
};

// ponytail: one defaults function, no config file; later tickets inject fakes through these fields
export const engineConfig = (overrides = {}) => ({
  orgRoot: path.join(os.homedir(), "Output Engine Orgs"),
  dataDir: "./data",
  port: 4317,
  claudeBin: "claude",
  blenderBin: "/Applications/Blender.app/Contents/MacOS/Blender",
  // Sculta CLI for product/prop 3D model creation (override via SCULTA env or config)
  scultaBin: process.env.SCULTA || (process.platform === "win32" ? "sculta.cmd" : "sculta"),
  // on PATH, as claude is: launchd.js puts the shell's PATH in the plist
  ffmpegBin: "ffmpeg",
  renderTimeoutMs: 3_600_000,
  visionTimeoutMs: 300_000,
  claudeArgs: ["--plugin-dir", path.join(HERE, "plugins", "output-engine")],
  runpodUrl: "https://rest.runpod.io/v1",
  s3Url: "https://s3api-eu-ro-1.runpod.io",
  // how often a live cloud run's volume is checked for its run.json (pull.js)
  pullEveryMs: 30_000,
  openrouterUrl: "https://openrouter.ai/api/v1",
  maxLocalRuns: 2,
  tellIdleMs: 30000,
  // keys.env is the only key source; a run gets only these names from it
  keysFile: path.join(os.homedir(), ".config", "output-engine", "keys.env"),
  // never COMFY_CLOUD_API_KEY: it has no provider-side cap, so a run's comfy-bridge asks the engine (ADR 0003)
  runKeys: ["OPENROUTER_API_KEY", "ELEVENLABS_API_KEY", "HIVE_API_KEY", "TYPESAFE_API_KEY",
    "KLING_API_KEY"],
  // approve_spend raised a cap ("<org>/<campaign>", usd); the engine also sets a cloud campaign's
  // OpenRouter key limit (cloud.js)
  onCapRaised: () => {},
  // Comfy Cloud (comfy.js): its API, the workflows (API-format JSON plus <slug>.map.json), how often a
  // job is polled and how long it may take, queue included (Cloud caps the run at 30 min, 1 h on Pro), the USD a run reserves
  // when its job has no estimate, and the GPU rate it settles at ($4.54/h)
  comfyUrl: "https://cloud.comfy.org",
  comfyWorkflows: path.join(HERE, "plugins", "output-engine", "comfy", "workflows"),
  comfyPollMs: 2000,
  comfyTimeoutMs: 3_600_000,
  comfyEstimate: 1,
  comfyUsdPerGpuSecond: 0.00126,
  runpodGraphqlUrl: "https://api.runpod.io/graphql",
  // GPU render pods (gpu.js): the image (render/Dockerfile; push your own, OE_RENDER_IMAGE), how often a pod's result.json is read,
  // and the pull + boot time a pod gets on top of its request's timeout_s
  renderImage: process.env.OE_RENDER_IMAGE || "ghcr.io/example-org/oe-render:latest",
  podPollMs: 5000,
  podBootMs: 600_000,
  // cloud job rooms (rooms.js): the image (room/Dockerfile; push your own, OE_ROOM_IMAGE), Core behind Runpod's proxy ({pod} is the
  // pod id), a run's timeout (its reservation; the room stops itself by then), how long Core may take
  // to answer after a start, and how often it is asked again
  roomImage: process.env.OE_ROOM_IMAGE || "ghcr.io/example-org/oe-room:latest",
  roomUrl: "https://{pod}-9840.proxy.runpod.net",
  roomTimeoutMs: 3 * 3_600_000,
  roomBootMs: 600_000,
  roomPollMs: 5000,
  // a room found stopped with no run.json is given one pull interval plus this before its run fails
  roomGoneGraceMs: 60_000,
  // how often leftover render pods and rooms are reaped (while any campaign is a cloud one)
  reapEveryMs: 600_000,
  tokenFile: path.join(os.homedir(), ".config", "output-engine", "engine-token"),
  // templates (templates.js): plugins/output-engine/templates/<tab>/<slug>.md
  templateDir: path.join(HERE, "plugins", "output-engine", "templates"),
  // readiness (readiness.js): NodeTool's local server; gflowBin overrides OE_GFLOW_BIN / GFLOW_BIN / gflow
  nodetoolUrl: "http://127.0.0.1:7777",
  ...overrides,
});

// The bearer token every /api and /mcp request needs: made once, 0600, reused after that.
// An empty or garbled file is replaced: an empty token would match an empty header.
// "127.0.0.1:<port>" or "localhost:<port>", port 1-65535 with no leading zero: what a local or
// SSH-tunnelled client sends. A DNS-rebound page sends its own domain and fails this.
export const loopbackHost = (host) => {
  const m = /^(?:127\.0\.0\.1|localhost):([1-9]\d{0,4})$/.exec(host || "");
  return !!m && Number(m[1]) <= 65535;
};

const loadToken = (file) => {
  let old = "";
  try { old = fs.readFileSync(file, "utf8").trim(); } catch (e) { if (e.code !== "ENOENT") throw e; }
  if (/^[0-9a-f]{64}$/.test(old)) return old;
  fs.rmSync(file, { force: true });
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const token = crypto.randomBytes(32).toString("hex");
  // wx: when two engines start at once, the second one reads the first one's token
  try { fs.writeFileSync(file, token, { mode: 0o600, flag: "wx" }); } catch (e) {
    if (e.code !== "EEXIST") throw e;
    return loadToken(file);
  }
  return token;
};

// tokenFile: null runs without auth (the legacy UI's tests)
export function createServer(options) {
  const config = engineConfig(options);
  const { dataDir } = config;
  const { db, nextId } = openDb(dataDir);
  const token = config.tokenFile ? Buffer.from(loadToken(config.tokenFile)) : null;
  const runToken = (req) => /^Bearer (.+)$/i.exec(req.headers.authorization || "")?.[1];
  const authorized = (req) => {
    const m = /^Bearer (.+)$/i.exec(req.headers.authorization || "");
    const given = Buffer.from(m ? m[1] : "");
    return m && given.length === token.length && crypto.timingSafeEqual(given, token);
  };
  // workspaces.json sits beside the token file (~/.config/output-engine/), so a test engine never
  // reads the user's registry
  const index = openOrgIndex(config.orgRoot, dataDir,
    config.tokenFile ? path.join(path.dirname(config.tokenFile), "workspaces.json") : null);
  const cloud = openCloud(config, index);
  const rooms = openRooms(config, cloud);
  // the URL a Mac run's oe-comfy.mjs reaches the engine at, once it listens
  const jobs = openJobs({ ...config, rooms, engineUrl: () => `http://127.0.0.1:${server.address()?.port}`, onCapRaised: (ref, cap) => {
    config.onCapRaised(ref, cap);
    cloud.capRaised(ref, cap).catch((e) => console.error(`OpenRouter key limit for ${ref}:`, e.message));
  } }, index);
  const puller = openPuller(config, index, jobs);
  const tools = engineTools(index, jobs);
  // leftover render pods are reaped at startup and every 10 min while any campaign is a cloud one,
  // or once this engine has made a render pod (an orphan can outlive the last cloud campaign)
  const gpu = openGpu(config, cloud);
  // rooms too: a RUNNING oe-room- pod no run here holds is stopped (rooms.reap); one listing for both
  const reap = () => {
    if (!fs.existsSync(podsMarker(config)) &&
      !index.orgs().some((o) => index.campaigns(o.id).some((c) => cloud.cloudOf(c.ref)))) return;
    Promise.resolve().then(() => cloud.listPods()).then((pods) => Promise.all([
      gpu.reapPods(pods).catch((e) => console.error("render pod reaper:", e.message)),
      rooms.reap(pods, jobs.liveRooms()).catch((e) => console.error("room reaper:", e.message))]),
    (e) => console.error("render pod reaper:", e.message));
  };
  reap();
  const reaper = setInterval(reap, config.reapEveryMs).unref();
  const assets = openAssets(config, index, jobs);
  // An engine call answers with its result (sync or async), or with the status its error carries.
  // status null: f answers [status, body] itself (assets.iterate).
  const reply = (res, f, status = 200) => (async () => f())().then((v) => json(res, ...status ? [status, v] : v),
    (e) => json(res, e.status || 500, { error: e.message }));
  // The queue is in memory, so a restart loses it: nothing can still be queued or running.
  db.prepare(`UPDATE runs SET status = 'FAILED', error = 'interrupted by restart', updated_at = ?
    WHERE status IN ('QUEUED', 'RUNNING')`).run(new Date().toISOString());
  const getSlot = (slot) => db.prepare("SELECT * FROM keys WHERE slot = ?").get(slot);
  const getCampaign = (id) => db.prepare("SELECT * FROM campaigns WHERE id = ?").get(id);
  const getAsset = (id) => db.prepare("SELECT * FROM assets WHERE id = ?").get(id);
  const getRun = (id) => db.prepare("SELECT * FROM runs WHERE id = ?").get(id);
  const getMcp = (id) => db.prepare("SELECT * FROM mcp_servers WHERE id = ?").get(Number(id) || 0);
  const getMcpByName = (name) => db.prepare("SELECT * FROM mcp_servers WHERE name = ?").get(name);
  // the extracted text of an asset lives beside its bytes, under the same name plus .txt
  const sidecar = (row) => path.join(dataDir, `${row.storage_path}.txt`);
  const extract = (row) => {
    const { text, method } = extractText(path.join(dataDir, row.storage_path), row.filename);
    if (text === null) fs.rmSync(sidecar(row), { force: true });
    else fs.writeFileSync(sidecar(row), text);
    db.prepare("UPDATE assets SET text_chars = ?, text_method = ? WHERE id = ?")
      .run(text === null ? 0 : text.length, method, row.id);
    return getAsset(row.id);
  };
  // every upload of a campaign, each with its extracted text, or null when there is none
  const uploadsOf = (campaignId) => db.prepare(
    "SELECT * FROM assets WHERE campaign_id = ? AND kind = 'upload' ORDER BY id").all(campaignId)
    .map((u) => ({ ...u, text: u.text_chars ? fs.readFileSync(sidecar(u), "utf8") : null }));
  // ids are zero-padded and sequential, so id order is chronological order
  const runsOf = (campaignId) =>
    db.prepare("SELECT * FROM runs WHERE campaign_id = ? ORDER BY id").all(campaignId);
  const lastRun = (runs, processId, status) =>
    runs.filter((r) => r.process_id === processId && r.status === status).at(-1);

  const setRun = (id, patch) => {
    const fields = { ...patch, updated_at: new Date().toISOString() };
    // ponytail: column names come from this file only, so interpolation is safe
    db.prepare(`UPDATE runs SET ${Object.keys(fields).map((f) => `${f} = ?`).join(", ")} WHERE id = ?`)
      .run(...Object.values(fields), id);
    return getRun(id);
  };

  const pending = (runs, pid) =>
    runs.some((r) => r.process_id === pid && (r.status === "QUEUED" || r.status === "RUNNING"));

  // Gate rule, in one place: a process may run once the process before it has an APPROVED or
  // SKIPPED run, and never while a run of its own is still queued or running. Both the pipeline
  // view and the run and skip routes ask this.
  const canRun = (runs, pid) => {
    const i = PROCESS_ORDER.indexOf(pid);
    return !pending(runs, pid) && (i === 0 ||
      runs.some((r) => r.process_id === PROCESS_ORDER[i - 1] &&
        (r.status === "APPROVED" || r.status === "SKIPPED")));
  };

  const enabledServers = () =>
    db.prepare("SELECT * FROM mcp_servers WHERE enabled = 1 ORDER BY id").all();

  const pipeline = (campaignId) => {
    const runs = runsOf(campaignId);
    const servers = enabledServers();
    // the routing hints, if the input run has been judged: advice on the three optional cards
    let hints = null;
    try { hints = JSON.parse(getCampaign(campaignId).hints || "null"); } catch {}
    return PROCESS_ORDER.map((pid) => {
      const { name, roles, gate, output_file } = PROCESSES[pid];
      const mine = runs.filter((r) => r.process_id === pid);
      const versions = mine
        .filter((r) => r.status === "APPROVED" && r.output_asset_id)
        .map((r) => getAsset(r.output_asset_id).version);
      return {
        process_id: pid, name, roles, gate, output_file,
        optional: OPTIONAL_PROCESSES.includes(pid),
        ...(OPTIONAL_PROCESSES.includes(pid)
          ? { hint: hints?.[`has_${pid}_deliverable`] ?? null } : {}),
        tools_available: TOOL_PROCESSES.includes(pid) &&
          servers.some((r) => !r.process_id || r.process_id === pid),
        can_run: canRun(runs, pid),
        latest_run: mine.at(-1) || null,
        approved_version: versions.length ? Math.max(...versions) : null,
      };
    });
  };

  // The prompt is built here, when the run starts, not when it was queued: an approval made
  // while the run waited belongs in its context.
  // Tool use is per-run human authorisation: only a run that asked for it, and only for a
  // process that may have tools, connects to anything. Tool names are prefixed with the
  // server they came from, so two servers may expose the same tool name.
  const openTools = async (runId, pid) => {
    const clients = [];
    const byName = new Map();
    try {
      // a server bound to a process is only for that one; an unbound server serves them all
      for (const row of enabledServers().filter((r) => !r.process_id || r.process_id === pid)) {
        const client = new McpClient(mcpSpec(row));
        clients.push(client);
        await client.connect();
        for (const tool of await client.listTools()) {
          // both halves are sanitised, so a collision is possible: suffix rather than overwrite
          const base = `${clean(row.name)}__${clean(tool.name)}`;
          let name = base;
          for (let n = 2; byName.has(name); n++) name = `${base}_${n}`;
          byName.set(name, { client, server: row.name, tool: tool.name,
            description: tool.description, schema: tool.inputSchema });
        }
      }
    } catch (e) {
      for (const c of clients) c.close();
      throw e;
    }

    const log = [];
    const callTool = async (name, input) => {
      const entry = byName.get(name);
      if (!entry) return { text: `no such tool: ${name}`, isError: true };
      let out;
      try { out = await entry.client.callTool(entry.tool, input); }
      catch (e) { out = { text: e.message, isError: true }; }
      // a chatty tool must not grow the run row without end: the log keeps the first 2000 chars
      log.push({ server: entry.server, tool: entry.tool, input, output: String(out.text).slice(0, 2000),
        isError: out.isError, at: new Date().toISOString() });
      // write as we go, so a run that fails later still shows what it did
      try { db.prepare("UPDATE runs SET tool_log = ? WHERE id = ?").run(JSON.stringify(log), runId); } catch {}
      return out;
    };

    return {
      log,
      tools: [...byName].map(([name, e]) => ({
        name, description: `[${e.server}] ${e.description || ""}`.trim(), input_schema: e.schema,
      })),
      callTool,
      close: () => { for (const c of clients) c.close(); },
    };
  };

  // The decision relayer: once a record is ready, the orchestrator judges it for the human. The
  // judgment is advisory — it never changes the run's status and never fails the run, so every
  // failure is stored as {error} instead of thrown. A human still opens the gate.
  const judge = async (runId) => {
    const row = getRun(runId);
    try {
      const key = getSlot("orchestrator"); // no default fallback: explicit or nothing
      if (!row || !key.api_key) return row;
      const rec = row.output_asset_id && getAsset(row.output_asset_id);
      const record = rec ? fs.readFileSync(path.join(dataDir, rec.storage_path), "utf8") : "";
      // the routing hints ride on the input run's request: they are judged over the same inputs
      const routing = row.process_id === "input";
      const answers = await ask({
        apiKey: key.api_key, baseUrl: key.base_url, model: key.model,
        // ponytail: the caps are plain slices — a record this long is already unreviewable
        state: {
          process_id: row.process_id, name: PROCESSES[row.process_id].name,
          gate: PROCESSES[row.process_id].gate,
          brief: (getCampaign(row.campaign_id)?.brief || "").slice(0, 8_000),
          ...(routing ? { uploads: uploadsOf(row.campaign_id)
            .map((u) => ({ filename: u.filename, text: (u.text || "").slice(0, 8_000) })) } : {}),
          record: record.slice(0, 24_000), handoff: parseHandoff(record),
          revision_notes: row.notes,
        },
        questions: { ...questionsFor(row.process_id), ...(routing ? HINT_QUESTIONS : {}) },
      });
      const result = setRun(runId, { judgment: JSON.stringify({ answers, recommendation: recommend(answers),
        model: key.model || "jev-latest", at: new Date().toISOString() }) });
      // hint storage is best-effort and happens after the judgment is safely stored: a failure
      // here must never be caught below and mistaken for a failed judgment, discarding it
      if (routing) {
        try {
          const hints = Object.fromEntries(Object.keys(HINT_QUESTIONS).map((id) => [id, answers[id]?.noul]));
          // a judgment that did not answer all three hint questions leaves the campaign's hints as they were
          if (Object.values(hints).every((n) => typeof n === "number"))
            db.prepare("UPDATE campaigns SET hints = ? WHERE id = ?")
              .run(JSON.stringify({ ...hints, at: new Date().toISOString() }), row.campaign_id);
        } catch { /* the judgment above already succeeded and must stand */ }
      }
      return result;
    } catch (e) {
      // ask() has already redacted the key from the provider's body
      try { return setRun(runId, { judgment: JSON.stringify({ error: e.message }) }); }
      catch { return row; }
    }
  };

  // Media detection for review: every media upload is scored by Hive once, and its summary is
  // kept on the asset — the bytes of an upload never change. Advisory, like the orchestrator: a
  // failure is reported for that asset, not cached, and never fails the run.
  const detections = async (uploads) => {
    const key = getSlot("detection"); // no default fallback: explicit or nothing
    if (!key.api_key) return [];
    const out = [];
    for (const u of uploads.filter(HIVE_MEDIA)) {
      let summary = null;
      try { summary = u.detection ? JSON.parse(u.detection) : null; }
      catch { /* a corrupted cache is not a summary: the asset is checked again */ }
      if (!summary && u.size > HIVE_MAX_BYTES) summary = { skipped: "over 40 MB" };
      if (!summary) {
        try {
          summary = summarize(await detect({ apiKey: key.api_key, baseUrl: key.base_url,
            input: { media_base64: fs.readFileSync(path.join(dataDir, u.storage_path)).toString("base64") } }));
          // ponytail: a reply with no frames (an async answer, say) is an error, so it is not cached
          if (!summary.frames) throw new Error("hive returned no frames");
          db.prepare("UPDATE assets SET detection = ? WHERE id = ?").run(JSON.stringify(summary), u.id);
        } catch (e) {
          // detect() has already redacted the key from Hive's body
          summary = { error: e.message };
        }
      }
      out.push({ id: u.id, filename: u.filename, ...summary });
    }
    return out;
  };

  const execute = async (runId, useTools = false) => {
    const { campaign_id: id, process_id: pid, notes } = setRun(runId, { status: "RUNNING" });
    const proc = PROCESSES[pid];
    const key = resolveKey(db, pid);
    if (!key) throw new Error(`no api key for ${pid} or default`);

    // the latest approved record of every earlier process, with its text
    const runs = runsOf(id);
    const approvedRecord = (p) => {
      const approved = lastRun(runs, p, "APPROVED");
      const rec = approved?.output_asset_id && getAsset(approved.output_asset_id);
      return rec && { ...rec, text: fs.readFileSync(path.join(dataDir, rec.storage_path), "utf8") };
    };
    const priorRecords = PROCESS_ORDER.slice(0, PROCESS_ORDER.indexOf(pid))
      .map(approvedRecord).filter(Boolean);
    // Plan first, then act: a tools run carries out the latest approved version of its own
    // record, so a human must have approved one written without tools before anything is called.
    const approvedPlan = useTools ? approvedRecord(pid) : null;
    if (useTools && !approvedPlan) throw new Error(`approve a ${pid} plan without tools first`);
    const uploads = uploadsOf(id);
    // review is the one process that judges evidence, so only its runs look at the media itself
    const detected = pid === "review" ? await detections(uploads) : [];
    const { system, user } = buildMessages(proc, {
      campaign: getCampaign(id),
      uploads,
      priorRecords,
      approvedPlan,
      revisionNotes: notes,
      detections: detected,
    });
    const mcp = useTools ? await openTools(runId, pid) : null;

    // Tool narrowing: the orchestrator says which of the offered tools this record plans to use,
    // and the rest are not shown to the model for this run. Advisory and best effort — an
    // unconfigured or failing orchestrator narrows nothing, and never fails the run.
    // ponytail: Choice-per-argument later if mis-fills show up
    let tools = mcp?.tools;
    const orchestrator = mcp?.tools.length ? getSlot("orchestrator") : null;
    if (orchestrator?.api_key) {
      try {
        // what the tools are for: the approved plan this run carries out, and nothing newer
        const record = approvedPlan.text;
        const answers = await ask({
          apiKey: orchestrator.api_key, baseUrl: orchestrator.base_url, model: orchestrator.model,
          state: { record: record.slice(0, 24_000),
            tools: mcp.tools.map(({ name, description }) => ({ name, description })) },
          // tools past the cap are simply offered unchanged: no answer means kept
          questions: Object.fromEntries(
            mcp.tools.slice(0, MAX_NARROWED).map((t) => [t.name, NARROW_QUESTION])),
        });
        const withheld = mcp.tools.filter((t) => (answers[t.name]?.noul ?? 1) < 0.3).map((t) => t.name);
        tools = mcp.tools.filter((t) => !withheld.includes(t.name));
        // the log says what the run was allowed to reach, even when nothing was withheld
        mcp.log.push({ server: "orchestrator", tool: "narrowing", input: { offered: mcp.tools.length },
          output: withheld.join(", ") || "(none withheld)", isError: false, at: new Date().toISOString() });
        try { db.prepare("UPDATE runs SET tool_log = ? WHERE id = ?").run(JSON.stringify(mcp.log), runId); } catch {}
      } catch { /* no judgment, no narrowing: every tool stays on the table */ }
    }

    let text;
    try {
      text = await complete({ ...key, system, user, tools, callTool: mcp?.callTool });
    } finally {
      mcp?.close();
    }
    // the tool activity is part of the record: what was called, with what, and what came back
    if (mcp?.log.length)
      // fenced, not indented: a hostile tool output cannot inject headings into the record
      text += `\n\n## Tool activity\n\n${mcp.log.map((c) => {
        const out = String(c.output).slice(0, 500);
        // the names are the server's, so they are quoted too: a newline in one cannot start a heading
        return `- **${JSON.stringify(`${c.server}__${c.tool}`)}**${c.isError ? " (error)" : ""} ` +
          `${JSON.stringify(c.input)}\n\n` +
          `${fenceFor(out)}\n${out}\n${fenceFor(out)}`;
      }).join("\n\n")}\n`;
    // the record shows what the reviewer was given, fenced for the same reason as the tool activity
    if (detected.length) {
      const evidence = detectionEvidence(detected);
      text += `\n\n## Media detection (Hive)\n\n${fenceFor(evidence)}\n${evidence}\n${fenceFor(evidence)}\n`;
    }

    const recId = nextId("REC", id);
    const storage = `assets/${recId}-${proc.output_file}`;
    fs.writeFileSync(path.join(dataDir, storage), text);
    const version = db.prepare(`SELECT COUNT(*) n FROM assets WHERE campaign_id = ?
      AND kind = 'record' AND process_id = ?`).get(id, pid).n + 1;
    db.prepare(`INSERT INTO assets (id, campaign_id, kind, process_id, version, filename, mime,
      size, sha256, storage_path, created_at, folder)
      VALUES (?,?,'record',?,?,?,'text/markdown',?,?,?,?,?)`)
      .run(recId, id, pid, version, proc.output_file, Buffer.byteLength(text),
        crypto.createHash("sha256").update(text).digest("hex"), storage, new Date().toISOString(),
        `records/${pid}`);
    setRun(runId, { status: "READY FOR REVIEW", output_asset_id: recId });
    await judge(runId);
  };

  // ponytail: one worker, FIFO, in memory — a table-backed queue if runs must survive restarts
  const queue = [];
  let busy = false;
  const pump = async () => {
    if (busy || !queue.length) return;
    busy = true;
    const { id: runId, tools } = queue.shift();
    try { await execute(runId, tools); }
    // a failing db write must not stop the queue, so the failure record is best effort
    catch (e) { try { setRun(runId, { status: "FAILED", error: e.message }); } catch {} }
    finally { busy = false; }
    pump();
  };

  // the real path of rel inside the job's folder, or null when it is missing or resolves outside it
  const inJob = (id, rel) => {
    try {
      const root = fs.realpathSync(index.job(id).path), real = fs.realpathSync(path.join(root, rel));
      return real.startsWith(root + path.sep) ? real : null;
    } catch { return null; }
  };

  const routes = [
    // the legacy UI gets the token in a meta tag; only a localhost Host reaches this route
    ["GET", /^\/$/, (req, res) => {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(fs.readFileSync(path.join(HERE, "public/index.html"), "utf8")
        .replace('<meta name="oe-token" content="">',
          `<meta name="oe-token" content="${token ? token.toString() : ""}">`));
    }],

    ["POST", /^\/mcp$/, (req, res, params, body) => answerMcp(body, tools).then(({ status, reply }) => {
      if (!reply) return res.writeHead(status).end();
      json(res, status, reply);
    }).catch((e) => json(res, 500, { error: e.message }))],
    ["GET", /^\/mcp$/, (req, res) => json(res, 405, { error: "POST only" })],

    ["POST", /^\/api\/jobs$/, (req, res, p, body) => reply(res, () => jobs.create(body || {}), 201)],
    ["GET", /^\/api\/jobs$/, (req, res) => reply(res, () => {
      const q = new URL(req.url, "http://x").searchParams;
      return jobs.list(q.get("campaign"), q.get("state"), q.get("archived") === "1");
    })],
    // inCloud: where its runs go, "campaign" (a cloud campaign), "job" (sent on its own) or false (the Mac)
    ["GET", /^\/api\/jobs\/([^/]+)$/, (req, res, [id]) => reply(res, () => {
      const j = jobs.get(id);
      return { ...j, inCloud: jobs.cloudFor(id)
        && (cloud.cloudOf(`${j.org}/${j.campaign}`).state.cloud === true ? "campaign" : "job") };
    })],
    ["PATCH", /^\/api\/jobs\/([^/]+)$/, (req, res, [id], body) =>
      reply(res, () => jobs.edit(id, body || {}))],
    // a Mac run's oe-comfy.mjs, by its run token (OE_RUN_TOKEN), not the engine's
    ["POST", /^\/api\/run-comfy$/, (req, res, _, body) => reply(res, () => jobs.comfyStart(runToken(req), body))],
    ["GET", /^\/api\/run-comfy$/, (req, res) => reply(res, () => jobs.comfyPending(runToken(req)))],
    ["GET", /^\/api\/run-comfy\/(\d+)$/, (req, res, [k]) => reply(res, () => jobs.comfyCall(runToken(req), Number(k)))],
    ["POST", /^\/api\/jobs\/([^/]+)\/run$/, (req, res, [id]) => reply(res, () => jobs.run(id))],
    ["POST", /^\/api\/jobs\/([^/]+)\/tell$/, (req, res, [id], body) =>
      reply(res, () => jobs.tell(id, (body || {}).message))],
    ["POST", /^\/api\/jobs\/([^/]+)\/stop$/, (req, res, [id]) => reply(res, () => jobs.stop(id))],
    ["POST", /^\/api\/jobs\/([^/]+)\/approve-spend$/, (req, res, [id], body) =>
      reply(res, () => jobs.approveSpend(id, (body || {}).usd))],
    ["GET", /^\/api\/spend$/, (req, res) => reply(res, () => cloud.reconcile(jobs.spend(), jobs.liveRooms().size > 0))],
    ["POST", /^\/api\/jobs\/([^/]+)\/archive$/, (req, res, [id], body) =>
      reply(res, () => jobs.archive(id, (body || {}).archived))],
    // The current run's stream.jsonl as events, then its new lines and state changes, until it ends.
    ["GET", /^\/api\/jobs\/([^/]+)\/stream$/, (req, res, [id]) => {
      let job;
      try { job = jobs.get(id); } catch (e) { return json(res, e.status || 500, { error: e.message }); }
      // a queued job's current run is the one about to start: the last one is not replayed
      const run = job.state !== "queued" && job.runs.at(-1);
      const log = run && path.join(index.job(id).path, "runs", String(run.n), "stream.jsonl");
      sse(res);
      const send = (s) => { if (!res.writableEnded && !res.destroyed) res.write(s); };
      const end = () => {
        jobs.events.off("line", onLine).off("job", onJob);
        res.end();
      };
      // read and subscribe in one tick, so no line falls between them; a partial last line
      // arrives whole as a "line" event
      const old = log && fs.existsSync(log) ? fs.readFileSync(log, "utf8").split("\n").slice(0, -1) : [];
      for (const line of old) send(`data: ${line}\n\n`);
      let last = "";
      const state = (j) => {
        const now = JSON.stringify({ state: j.state, cost: j.cost });
        if (now !== last) send(`event: state\ndata: ${(last = now)}\n\n`);
        if (!LIVE.includes(j.state)) end();
      };
      const onLine = (jid, line) => { if (jid === id) send(`data: ${line}\n\n`); };
      const onJob = (j) => { if (j.id === id) state(j); };
      jobs.events.on("line", onLine).on("job", onJob);
      res.on("close", end);
      state(job);
    }],
    // the latest run's latest Mac render as { done, total, attempt }, or null before one starts
    ["GET", /^\/api\/jobs\/([^/]+)\/progress$/, (req, res, [id]) => reply(res, () => {
      const run = jobs.get(id).runs.at(-1);
      const dir = run && inJob(id, path.join("runs", String(run.n), "renders"));
      const attempt = dir ? Math.max(0, ...fs.readdirSync(dir).map(Number).filter(Number.isInteger)) : 0;
      try {
        const p = JSON.parse(fs.readFileSync(path.join(dir, String(attempt), "progress.json"), "utf8"));
        return { done: p.frame ?? 0, total: p.of ?? 0, attempt };
      } catch { return null; }
    })],
    // one event per job change, for the desktop board
    ["GET", /^\/api\/events$/, (req, res) => {
      sse(res);
      const onJob = (j) => {
        if (!res.writableEnded && !res.destroyed)
          res.write(`data: ${JSON.stringify({ id: j.id, state: j.state, cost: j.cost })}\n\n`);
      };
      jobs.events.on("job", onJob);
      res.on("close", () => jobs.events.off("job", onJob));
    }],
    ["GET", /^\/api\/queue$/, (req, res) => json(res, 200, jobs.queue())],
    ["POST", /^\/api\/queue\/pause$/, (req, res) => json(res, 200, jobs.pause())],
    ["POST", /^\/api\/queue\/resume$/, (req, res) => json(res, 200, jobs.resume())],
    ["POST", /^\/api\/jobs\/([^/]+)\/review$/, (req, res, [id], body) =>
      reply(res, () => jobs.review(id, (body || {}).items))],
    ["POST", /^\/api\/jobs\/([^/]+)\/finalize$/, (req, res, [id], body) =>
      reply(res, () => jobs.finalize(id, (body || {}).items))],
    // An item's current bytes, for the desktop review; a Range answers 206 so video can scrub.
    ["GET", /^\/api\/jobs\/([^/]+)\/items\/([^/]+)$/, (req, res, [id, name]) => {
      let job;
      try { job = jobs.get(id); } catch (e) { return json(res, e.status || 404, { error: e.message }); }
      // only a file the job lists, and only if its real path stays in its run's items folder,
      // inside the job folder
      const it = job.items.find((i) => i.file === name);
      const real = Number.isInteger(it?.run) &&
        inJob(id, path.join("runs", String(it.run), "items", it.file));
      if (!real || path.dirname(real) !== path.join(inJob(id, "runs"), String(it.run), "items") ||
        !fs.statSync(real).isFile()) return json(res, 404, { error: "unknown item" });
      const size = fs.statSync(real).size;
      const headers = { "content-type": ITEM_TYPES[path.extname(name).slice(1).toLowerCase()] ||
        "application/octet-stream", "accept-ranges": "bytes", "x-content-type-options": "nosniff" };
      const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || "");
      let start = 0, end = size - 1, status = 200;
      if (m && (m[1] || m[2])) {
        // "bytes=-N" is the last N bytes
        [start, end] = m[1] ? [Number(m[1]), m[2] ? Math.min(Number(m[2]), size - 1) : size - 1]
          : [Math.max(0, size - Number(m[2])), size - 1];
        if (start > end) {
          res.writeHead(416, { "content-range": `bytes */${size}` });
          return res.end();
        }
        status = 206;
        headers["content-range"] = `bytes ${start}-${end}/${size}`;
      }
      res.writeHead(status, { ...headers, "content-length": end - start + 1 });
      if (size === 0) return res.end();
      fs.createReadStream(real, { start, end }).on("error", () => res.destroy()).pipe(res);
    }],
    // a run's report.md, as untrusted plain text
    ["GET", /^\/api\/jobs\/([^/]+)\/report\/(\d+)$/, (req, res, [id, n]) => {
      let job;
      try { job = jobs.get(id); } catch (e) { return json(res, e.status || 500, { error: e.message }); }
      const run = job.runs.find((r) => r.n === Number(n));
      const real = run?.report && inJob(id, path.join("runs", String(run.n), "report.md"));
      if (!real || !fs.statSync(real).isFile()) return json(res, 404, { error: "no report" });
      res.writeHead(200, { "content-type": "text/plain; charset=utf-8", "x-content-type-options": "nosniff" });
      fs.createReadStream(real).on("error", () => res.destroy()).pipe(res);
    }],
    // What waits on the user, across every campaign and brand kit. A campaign stage waiting for its
    // approval is under stages, not review.
    ["GET", /^\/api\/inbox$/, (req, res) => {
      const all = index.allJobs().sort((a, b) => a.id.localeCompare(b.id)).flatMap((row) => {
        try { return [jobs.get(row.id)]; } catch { return []; }
      }).filter((j) => !j.archived);
      json(res, 200, {
        spend: all.filter((j) => j.needsApproval),
        stages: all.filter((j) => j.state === "ready for review" && j.kind === "stage"),
        review: all.filter((j) => j.state === "ready for review" && j.kind !== "stage"),
        failed: all.filter((j) => ["failed", "stopped"].includes(j.state)),
        // a stopped job keeps its blockedBy; only a queued one is still waiting
        blocked: all.filter((j) => j.state === "queued" && j.blockedBy?.length),
        queue: jobs.queue(),
      });
    }],
    // the assets layer (#40)
    ["GET", /^\/api\/jobs\/([^/]+)\/assets$/, (req, res, [id]) => reply(res, () => assets.list(id))],
    ["POST", /^\/api\/jobs\/([^/]+)\/assets\/iterate$/, (req, res, [id], body) =>
      reply(res, () => assets.iterate(id, body || {}), null)],
    ["POST", /^\/api\/jobs\/([^/]+)\/assets\/open$/, (req, res, [id], body) =>
      reply(res, () => assets.open(id, body || {}))],
    ["POST", /^\/api\/jobs\/([^/]+)\/assets\/import$/, (req, res, [id], body) =>
      reply(res, () => assets.copy(id, body || {}), 202)],
    ["GET", /^\/api\/campaigns\/([^/]+)\/([^/]+)\/assets$/, (req, res, [org, campaign]) =>
      reply(res, () => assets.campaign(org, campaign))],
    ["POST", /^\/api\/campaigns\/([^/]+)\/([^/]+)\/refresh-brand-kit$/,(req, res, [org, campaign]) =>
      reply(res, async () => {
        const out = jobs.refreshBrandKit(org, campaign);
        await cloud.snapshotRefreshed(org, campaign);
        return out;
      })],

    ["POST", /^\/api\/campaigns\/([^/]+)\/([^/]+)\/stages$/, (req, res, [org, campaign]) =>
      reply(res, () => jobs.stages(org, campaign))],
    ["POST", /^\/api\/jobs\/([^/]+)\/skip$/, (req, res, [id]) => reply(res, () => jobs.skip(id))],
    // one draft, failed or stopped job of a local campaign runs in a room from now on; the campaign's
    // volume and key are made on first use, its other jobs stay on the Mac
    ["POST", /^\/api\/jobs\/([^/]+)\/cloud$/, (req, res, [id]) => reply(res, async () => {
      const j = jobs.get(id), ref = `${j.org}/${j.campaign}`;
      if (j.kind === "brand-kit") throw fail(409, "a brand kit job runs on the Mac");
      if (!["draft", "failed", "stopped"].includes(j.state)) throw fail(409, `job is ${j.state}`);
      if (cloud.cloudOf(ref)?.state.cloud === true) throw fail(409, `${ref} already runs in the cloud`);
      if (j.render?.kind) renderSpec(config, j.render, true); // a Mac-only HDRI is refused here
      await cloud.makeCloud(j.org, j.campaign, id);
      return jobs.toCloud(id);
    })],
    ["POST", /^\/api\/campaigns\/([^/]+)\/([^/]+)\/cloud$/, (req, res, names) =>
      reply(res, () => cloud.makeCloud(...names))],

    // body { deleteVolume?: true }: see cloud.archive
    ["POST", /^\/api\/campaigns\/([^/]+)\/([^/]+)\/archive$/, (req, res, names, body) => reply(res, async () => {
      const all = jobs.list(names.join("/"), undefined, true);
      if (all.some((j) => j.mastersPending)) throw fail(409, "masters are still coming down");
      // a queued one could still start a room
      if (all.some((j) => LIVE.includes(j.state))) throw fail(409, "a job is still queued or running");
      const out = await cloud.archive(...names, all.map((j) => j.id), body?.deleteVolume);
      if (out.deleted) rooms.forget(all.map((j) => j.id));
      return out;
    })],

    ["POST", /^\/api\/cloud\/sync-secrets$/, (req, res) => reply(res, () => cloud.syncSecrets())],

    ["GET", /^\/api\/presets$/, (req, res) => reply(res, () => presets(config))],
    ["POST", /^\/api\/presets$/, (req, res, p, body) => reply(res, () => savePreset(config, body || {}), 201)],

    ["GET", /^\/api\/orgs$/, (req, res) => json(res, 200, index.orgs())],
    // workspaces = orgs, with registered project folders marked workspace: true (missing: true when gone)
    ["GET", /^\/api\/workspaces$/, (req, res) => json(res, 200, index.workspaces())],
    ["POST", /^\/api\/workspaces$/, (req, res, p, body) => reply(res, () => index.addWorkspace(body?.path), 201)],
    ["GET", /^\/api\/orgs\/([^/]+)\/campaigns$/, (req, res, [org]) => {
      const campaigns = index.campaigns(org);
      if (!campaigns) return json(res, 404, { error: "unknown org" });
      // archived: true; cloudVolume: true while an archived cloud campaign still has a volume or key to delete
      json(res, 200, campaigns.map((c) => {
        const st = campaignState(c.path);
        return st.archived === true ? { ...c, archived: true,
          ...(st.volume || st.openrouterKey) && { cloudVolume: true } } : c;
      }));
    }],
    // the app's six org tabs, read-only; rescans first so folders made a moment ago show
    ["GET", /^\/api\/orgs\/([^/]+)\/overview$/, (req, res, [org]) => {
      index.rescan();
      const row = index.orgs().find((o) => o.id === org);
      if (!row) return json(res, 404, { error: "unknown org" });
      const meta = row.workspace ? (() => { try { return JSON.parse(fs.readFileSync(path.join(row.path, "workspace.json"), "utf8")); }
        catch { return null; } })() : null;
      json(res, 200, orgOverview(row, row.missing ? [] : index.campaigns(org), meta));
    }],
    // the templates of every tab (front matter only); a broken template file is a 500 that names it
    ["GET", /^\/api\/templates$/, (req, res) => reply(res, () => {
      const templates = loadTemplates(config.templateDir).map(listing);
      return { tabs: Object.fromEntries(TABS.map((t) => [t, templates.filter((x) => x.tab === t)])), templates };
    })],
    // New from template: a draft job in the picked project (or the org's brand kit), estimate = est_cost
    ["POST", /^\/api\/orgs\/([^/]+)\/templates\/([^/]+)\/([^/]+)\/run$/, (req, res, [org, tab, slug], body) =>
      reply(res, () => runTemplate({ index, jobs, frontMatter, templates: loadTemplates(config.templateDir),
        overview: (row) => orgOverview(row, index.campaigns(row.id), null) }, org, tab, slug, body || {}), 201)],
    // the five Generate engines' readiness; no paid call, no secret in the reply
    ["GET", /^\/api\/readiness$/, (req, res) => reply(res, () => readiness(config))],
    ["GET", /^\/api\/orgs\/([^/]+)\/brand-kit$/, (req, res, [org]) => {
      const row = index.org(org);
      if (!row) return json(res, 404, { error: "unknown org" });
      json(res, 200, kitStatus(path.join(row.path, "brand-kit")));
    }],

    ["GET", /^\/api\/keys$/, (req, res) =>
      json(res, 200, KEY_SLOTS.map((s) => mask(getSlot(s))))],

    ["PUT", /^\/api\/keys\/([^/]+)$/, (req, res, [slot], body) => {
      if (!getSlot(slot)) return json(res, 404, { error: "unknown slot" });
      const patch = body || {};
      if (patch.provider !== undefined && !PROVIDERS.includes(patch.provider))
        return json(res, 400, { error: "provider must be anthropic, openai, typesafe or hive" });
      // Hive scores media, it does not write: it and the detection slot belong only to each other
      if (patch.provider === "hive" && slot !== "detection")
        return json(res, 400, { error: "hive is only valid for the detection slot" });
      if (slot === "detection" && patch.provider !== undefined && patch.provider !== "hive")
        return json(res, 400, { error: "the detection slot only accepts provider hive" });
      // typesafe answers judgments, not records: only the orchestrator may be pointed at it
      if (patch.provider === "typesafe" && slot !== "orchestrator")
        return json(res, 400, { error: "typesafe is only valid for the orchestrator slot" });
      // ponytail: column name comes from a fixed list, so interpolation is safe
      for (const f of KEY_FIELDS)
        if (patch[f] !== undefined)
          db.prepare(`UPDATE keys SET ${f} = ? WHERE slot = ?`).run(String(patch[f]), slot);
      json(res, 200, mask(getSlot(slot)));
    }],

    // ponytail: always 200 — ok:false carries the failure, so the UI has one shape to read
    ["POST", /^\/api\/keys\/([^/]+)\/test$/, async (req, res, [slot]) => {
      // the route dispatcher cannot catch an async rejection, so this handler catches its own
      try {
        if (!getSlot(slot)) return json(res, 404, { error: "unknown slot" });
        // the orchestrator is a judgment model with no fallback: one trivial noul tests it
        if (slot === "orchestrator") {
          const row = getSlot(slot);
          if (!row.api_key) return json(res, 200, { ok: false, error: "no api key" });
          const answers = await ask({
            apiKey: row.api_key, baseUrl: row.base_url, model: row.model,
            state: { text: "This sentence is written in English." },
            questions: { english: { type: "noul", instructions: "Is this text in English?" } },
          });
          return json(res, 200, { ok: true, reply: String(answers.english?.noul ?? "") });
        }
        // detection has no fallback either: Hive scores its own demo image, fetched by url
        if (slot === "detection") {
          const row = getSlot(slot);
          if (!row.api_key) return json(res, 200, { ok: false, error: "no api key" });
          const summary = summarize(await detect({ apiKey: row.api_key, baseUrl: row.base_url,
            input: { media_url: HIVE_DEMO_IMAGE } }));
          // the same rule as review: a reply with no frames is an error, not a score
          if (!summary.frames) return json(res, 200, { ok: false, error: "hive returned no frames" });
          return json(res, 200, { ok: true, reply: String(summary.ai_generated) });
        }
        const key = resolveKey(db, slot);
        if (!key) return json(res, 200, { ok: false, error: "no api key" });
        const reply = await complete({ ...key, system: "Reply with the single word OK.", user: "ping" });
        json(res, 200, { ok: true, resolved_slot: key.slot, reply });
      } catch (e) {
        json(res, 200, { ok: false, error: e.message });
      }
    }],

    // MCP servers: the human's list of local tool servers. A row is config only — nothing is
    // spawned until a run asks for tools, or the human presses Test.
    ["GET", /^\/api\/mcp$/, (req, res) =>
      json(res, 200, db.prepare("SELECT * FROM mcp_servers ORDER BY id").all().map(mcpRow))],

    // One-click servers: the absolute path of the Resolve server that ships with this app, and
    // the three editors. OpenChatCut writes its port and token to ~/.openchatcut when it starts,
    // so they are read here, per request, and a file that is not there just leaves its value out.
    ["GET", /^\/api\/mcp\/presets$/, (req, res) => {
      const home = (f) => {
        try { return fs.readFileSync(path.join(os.homedir(), ".openchatcut", f), "utf8").trim(); }
        catch { return ""; }
      };
      const token = home("mcp-token"); // never logged
      const port = home("mcp-port");
      json(res, 200, {
        resolve: { command: "uv", args: ["run", "--with", "mcp", path.join(HERE, "resolve-mcp/server.py")] },
        nodetool: { url: "http://127.0.0.1:7777/mcp", process_id: "generative" },
        openchatcut: {
          url: `http://localhost:${/^\d+$/.test(port) ? port : "5199"}/api/external-mcp/mcp`,
          process_id: "post",
          env: { "x-openchatcut-tool-exposure": "progressive",
            ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        },
        opendesign: { command: process.execPath,
          args: [OPEN_DESIGN_CLI, "mcp", "--daemon-url", "http://127.0.0.1:7456"], process_id: "post" },
      });
    }],

    ["POST", /^\/api\/mcp$/, (req, res, _p, body) => {
      const patch = body || {};
      const err = mcpError(patch, false);
      if (err) return json(res, 400, { error: err });
      const name = patch.name.trim();
      if (getMcpByName(name)) return json(res, 409, { error: "a server with that name exists" });
      const info = db.prepare(`INSERT INTO mcp_servers (name, command, url, process_id, args, env, enabled)
        VALUES (?,?,?,?,?,?,?)`).run(name, (patch.command || "").trim(), (patch.url || "").trim(),
          patch.process_id ?? "", JSON.stringify(patch.args ?? []),
          JSON.stringify(patch.env ?? {}), patch.enabled === false ? 0 : 1);
      json(res, 201, mcpRow(getMcp(Number(info.lastInsertRowid))));
    }],

    ["PUT", /^\/api\/mcp\/([^/]+)$/, (req, res, [id], body) => {
      const row = getMcp(id);
      if (!row) return json(res, 404, { error: "unknown mcp server" });
      const patch = body || {};
      // command and url are one choice between them, so the patch is judged over the merged row
      // only undefined falls back to the row, so a null still meets the "must be a string" check
      const err = mcpError({ ...patch,
        command: patch.command === undefined ? row.command : patch.command,
        url: patch.url === undefined ? row.url : patch.url }, true);
      if (err) return json(res, 400, { error: err });
      const named = patch.name !== undefined && getMcpByName(patch.name.trim());
      if (named && named.id !== row.id) return json(res, 409, { error: "a server with that name exists" });
      // ponytail: column name comes from a fixed list, so interpolation is safe
      const value = { name: () => patch.name.trim(), command: () => patch.command.trim(),
        url: () => patch.url.trim(), process_id: () => patch.process_id,
        args: () => JSON.stringify(patch.args), env: () => JSON.stringify(patch.env),
        enabled: () => (patch.enabled ? 1 : 0) };
      for (const f of ["name", "command", "url", "process_id", "args", "env", "enabled"])
        if (patch[f] !== undefined)
          db.prepare(`UPDATE mcp_servers SET ${f} = ? WHERE id = ?`).run(value[f](), row.id);
      json(res, 200, mcpRow(getMcp(row.id)));
    }],

    ["DELETE", /^\/api\/mcp\/([^/]+)$/, (req, res, [id]) => {
      const row = getMcp(id);
      if (!row) return json(res, 404, { error: "unknown mcp server" });
      db.prepare("DELETE FROM mcp_servers WHERE id = ?").run(row.id);
      json(res, 200, { ok: true });
    }],

    // ponytail: always 200 — ok:false carries the failure, like the key test route
    ["POST", /^\/api\/mcp\/([^/]+)\/tools$/, async (req, res, [id]) => {
      const row = getMcp(id);
      if (!row) return json(res, 404, { error: "unknown mcp server" });
      const client = new McpClient(mcpSpec(row));
      // the route dispatcher cannot catch an async rejection, so this handler catches its own
      try {
        await client.connect();
        json(res, 200, { ok: true, tools: (await client.listTools())
          .map((t) => ({ name: t.name, description: t.description })) });
      } catch (e) {
        json(res, 200, { ok: false, error: e.message });
      } finally {
        client.close();
      }
    }],

    ["POST", /^\/api\/campaigns$/, (req, res, _p, body) => {
      const patch = body || {};
      const name = String(patch.name ?? "").trim();
      if (!name) return json(res, 400, { error: "name is required" });
      const id = nextId("CMP");
      db.prepare("INSERT INTO campaigns (id, name, brief, created_at) VALUES (?,?,?,?)")
        .run(id, name, String(patch.brief ?? ""), new Date().toISOString());
      json(res, 201, getCampaign(id));
    }],

    // ponytail: ids are sequential, so id DESC is newest first
    ["GET", /^\/api\/campaigns$/, (req, res) =>
      json(res, 200, db.prepare("SELECT * FROM campaigns ORDER BY id DESC").all())],

    ["GET", /^\/api\/campaigns\/([^/]+)$/, (req, res, [id]) => {
      const row = getCampaign(id);
      if (!row) return json(res, 404, { error: "unknown campaign" });
      row.assets = db.prepare("SELECT * FROM assets WHERE campaign_id = ? ORDER BY id").all(id);
      json(res, 200, row);
    }],

    ["PUT", /^\/api\/campaigns\/([^/]+)$/, (req, res, [id], body) => {
      if (!getCampaign(id)) return json(res, 404, { error: "unknown campaign" });
      const patch = body || {};
      // validate every field before writing any, so a rejected patch changes nothing
      const updates = [];
      for (const f of ["name", "brief"]) {
        if (patch[f] === undefined) continue;
        if (typeof patch[f] !== "string") return json(res, 400, { error: `${f} must be a string` });
        const value = f === "name" ? patch[f].trim() : patch[f];
        if (f === "name" && !value) return json(res, 400, { error: "name is required" });
        updates.push([f, value]);
      }
      // ponytail: column name comes from a fixed list, so interpolation is safe
      for (const [f, value] of updates)
        db.prepare(`UPDATE campaigns SET ${f} = ? WHERE id = ?`).run(value, id);
      json(res, 200, getCampaign(id));
    }],

    // ponytail: raw bytes in the request body, filename in a header — no multipart parser
    ["POST", /^\/api\/campaigns\/([^/]+)\/assets$/, (req, res, [id], body, raw) => {
      if (!getCampaign(id)) return json(res, 404, { error: "unknown campaign" });
      const filename = safeName(String(req.headers["x-filename"] || ""));
      if (!filename) return json(res, 400, { error: "x-filename header is required" });
      if (!raw.length) return json(res, 400, { error: "empty body" });
      const assetId = nextId("AST", id);
      const storage = `assets/${assetId}-${filename}`;
      fs.writeFileSync(path.join(dataDir, storage), raw);
      db.prepare(`INSERT INTO assets (id, campaign_id, kind, filename, mime, size, sha256,
        storage_path, created_at, folder) VALUES (?,?,'upload',?,?,?,?,?,?,?)`)
        .run(assetId, id, filename, req.headers["content-type"] || "application/octet-stream",
          raw.length, crypto.createHash("sha256").update(raw).digest("hex"),
          storage, new Date().toISOString(), safeFolder(req.headers["x-folder"]));
      json(res, 201, extract(getAsset(assetId)));
    }],

    ["GET", /^\/api\/assets\/([^/]+)$/, (req, res, [id]) => {
      const row = getAsset(id);
      if (!row) return json(res, 404, { error: "unknown asset" });
      json(res, 200, row);
    }],

    // A move is metadata only: the bytes and the sidecar never leave ${DATA_DIR}/assets.
    ["PUT", /^\/api\/assets\/([^/]+)$/, (req, res, [id], body) => {
      const row = getAsset(id);
      if (!row) return json(res, 404, { error: "unknown asset" });
      if (row.kind === "record") return json(res, 409, { error: "records cannot be moved" });
      const { folder } = body || {};
      if (typeof folder !== "string") return json(res, 400, { error: "folder must be a string" });
      db.prepare("UPDATE assets SET folder = ? WHERE id = ?").run(safeFolder(folder), id);
      json(res, 200, getAsset(id));
    }],

    ["GET", /^\/api\/assets\/([^/]+)\/content$/, (req, res, [id]) => {
      const row = getAsset(id);
      if (!row) return json(res, 404, { error: "unknown asset" });
      // filename is sanitized on upload, so it is safe inside the header quotes
      res.writeHead(200, {
        "content-type": row.mime,
        "content-disposition": `${inlineOk(row.mime) ? "inline" : "attachment"}; filename="${row.filename}"`,
        "x-content-type-options": "nosniff",
      });
      // a missing backing file must not take the process down with an uncaught stream error
      fs.createReadStream(path.join(dataDir, row.storage_path))
        .on("error", () => res.destroy()).pipe(res);
    }],

    // The extracted text is served as plain text only: it is untrusted file content.
    ["GET", /^\/api\/assets\/([^/]+)\/text$/, (req, res, [id]) => {
      const row = getAsset(id);
      if (!row || !row.text_chars) return json(res, 404, { error: "no extracted text" });
      res.writeHead(200, {
        "content-type": "text/plain; charset=utf-8",
        "content-disposition": `inline; filename="${row.filename}.txt"`,
        "x-content-type-options": "nosniff",
      });
      fs.createReadStream(sidecar(row)).on("error", () => res.destroy()).pipe(res);
    }],

    // Re-run extraction, for files uploaded before extraction existed.
    ["POST", /^\/api\/assets\/([^/]+)\/extract$/, (req, res, [id]) => {
      const row = getAsset(id);
      if (!row || row.kind !== "upload") return json(res, 404, { error: "unknown upload" });
      json(res, 200, extract(row));
    }],

    ["GET", /^\/api\/campaigns\/([^/]+)\/pipeline$/, (req, res, [id]) => {
      if (!getCampaign(id)) return json(res, 404, { error: "unknown campaign" });
      json(res, 200, pipeline(id));
    }],

    ["GET", /^\/api\/campaigns\/([^/]+)\/runs$/, (req, res, [id]) => {
      if (!getCampaign(id)) return json(res, 404, { error: "unknown campaign" });
      json(res, 200, runsOf(id).reverse());
    }],

    // The request only queues the run: the worker makes the call, so nothing blocks here.
    ["POST", /^\/api\/campaigns\/([^/]+)\/run\/([^/]+)$/, (req, res, [id, pid], body) => {
      if (!getCampaign(id)) return json(res, 404, { error: "unknown campaign" });
      // PROCESSES is a plain object, so only the order list can say a pid is real
      if (!PROCESS_ORDER.includes(pid)) return json(res, 404, { error: "unknown process" });
      const runs = runsOf(id);
      if (pending(runs, pid)) return json(res, 409, { error: "process already queued or running" });
      if (!canRun(runs, pid)) return json(res, 409, { error: "previous process not approved" });

      // no notes in the request: reuse them only while the latest run still asks for a revision
      const latest = runs.filter((r) => r.process_id === pid).at(-1);
      const notes = String((body || {}).notes ?? "").trim() ||
        (latest?.status === "REVISION REQUIRED" ? latest.notes : "");
      // a run with no key anywhere cannot be worked on at all: fail it now, as before
      const error = resolveKey(db, pid) ? "" : `no api key for ${pid} or default`;
      const runId = nextId("RUN", id);
      const now = new Date().toISOString();
      db.prepare(`INSERT INTO runs (id, campaign_id, process_id, status, error, notes, created_at,
        updated_at) VALUES (?,?,?,?,?,?,?,?)`)
        .run(runId, id, pid, error ? "FAILED" : "QUEUED", error, notes, now, now);
      if (error) return json(res, 200, getRun(runId));
      // the human ticked the box for this run: only a tool process is ever given tools
      queue.push({ id: runId, tools: (body || {}).tools === true && TOOL_PROCESSES.includes(pid) });
      setImmediate(pump);
      json(res, 202, getRun(runId));
    }],

    // A skip is a human decision that an optional process is not needed: a run row and nothing else.
    ["POST", /^\/api\/campaigns\/([^/]+)\/run\/([^/]+)\/skip$/, (req, res, [id, pid], body) => {
      if (!getCampaign(id)) return json(res, 404, { error: "unknown campaign" });
      // PROCESSES is a plain object, so only the order list can say a pid is real
      if (!PROCESS_ORDER.includes(pid)) return json(res, 404, { error: "unknown process" });
      if (!OPTIONAL_PROCESSES.includes(pid)) return json(res, 409, { error: "process is not optional" });
      const runs = runsOf(id);
      if (pending(runs, pid)) return json(res, 409, { error: "process already queued or running" });
      if (!canRun(runs, pid)) return json(res, 409, { error: "previous process not approved" });
      // an APPROVED run always carries a record, so it is exactly a non-null approved_version
      if (lastRun(runs, pid, "APPROVED"))
        return json(res, 409, { error: "process already has an approved record" });
      const runId = nextId("RUN", id);
      const now = new Date().toISOString();
      db.prepare(`INSERT INTO runs (id, campaign_id, process_id, status, notes, created_at,
        updated_at) VALUES (?,?,?,'SKIPPED',?,?,?)`)
        .run(runId, id, pid, String((body || {}).notes ?? ""), now, now);
      json(res, 200, getRun(runId));
    }],

    ["GET", /^\/api\/runs\/([^/]+)$/, (req, res, [id]) => {
      const row = getRun(id);
      if (!row) return json(res, 404, { error: "unknown run" });
      json(res, 200, row);
    }],

    // Records are immutable: a human only moves the run that produced one.
    ["POST", /^\/api\/runs\/([^/]+)\/(approve|revise)$/, (req, res, [id, action], body) => {
      const row = getRun(id);
      if (!row) return json(res, 404, { error: "unknown run" });
      if (row.status !== "READY FOR REVIEW")
        return json(res, 409, { error: "run is not READY FOR REVIEW" });
      json(res, 200, action === "approve"
        ? setRun(id, { status: "APPROVED" })
        : setRun(id, { status: "REVISION REQUIRED", notes: String((body || {}).notes ?? "") }));
    }],

    // Ask the orchestrator again — after a key was added, or to see a second opinion.
    ["POST", /^\/api\/runs\/([^/]+)\/judge$/, async (req, res, [id]) => {
      // the route dispatcher cannot catch an async rejection, so this handler catches its own
      try {
        const row = getRun(id);
        if (!row) return json(res, 404, { error: "unknown run" });
        if (row.status !== "READY FOR REVIEW")
          return json(res, 409, { error: "run is not READY FOR REVIEW" });
        if (!getSlot("orchestrator").api_key)
          return json(res, 200, { error: "no orchestrator api key" });
        json(res, 200, await judge(id));
      } catch (e) {
        json(res, 200, { error: e.message });
      }
    }],
  ];

  const server = http.createServer((req, res) => {
    const url = req.url.split("?")[0];
    const chunks = [];
    let size = 0, tooBig = false;
    req.on("data", (c) => {
      size += c.length;
      // ponytail: drain the rest of the stream instead of aborting mid-upload
      if (size > MAX_BODY) { tooBig = true; chunks.length = 0; return; }
      chunks.push(c);
    });
    req.on("end", () => {
      if (tooBig) return json(res, 413, { error: "body too large" });
      const raw = Buffer.concat(chunks);
      let body = null;
      if ((req.headers["content-type"] || "").includes("application/json")) {
        if (raw.length) {
          try { body = JSON.parse(raw); } catch { return json(res, 400, { error: "invalid JSON body" }); }
        }
      } else if (raw.length) body = raw;

      // Only a local page may drive the API; a browser sends no Origin for a plain navigation.
      // /mcp and the engine routes take no browser at all: any Origin is refused there.
      const origin = req.headers.origin;
      const api = url.startsWith("/api/"), mcp = url === "/mcp";
      // (the legacy /api/campaigns routes still take the legacy UI's localhost Origin)
      const engine = mcp ||
        /^\/api\/((orgs|workspaces|jobs|queue|events|presets|inbox|spend|run-comfy|templates|readiness)(\/|$)|cloud\/|campaigns\/[^/]+\/[^/]+\/(refresh-brand-kit|cloud|assets|archive|stages)$)/.test(url);
      if (origin && (engine || (api &&
        !/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(origin))))
        return json(res, 403, { error: "cross-origin request refused" });
      // A same-origin GET carries no Origin, so a DNS-rebound page would pass the check above:
      // the Host it sends names the attacker's domain, and only our own names are served.
      // GET / is pinned to our own port because it carries the token. /api and /mcp take any
      // loopback port too, so an SSH tunnel (-L 127.0.0.1:4318:127.0.0.1:4317) can reach us; they
      // still need the bearer token, and no other host name or address is ever served.
      const port = req.socket.localPort;
      if (url === "/" ? ![`127.0.0.1:${port}`, `localhost:${port}`].includes(req.headers.host)
        : (api || mcp) && !loopbackHost(req.headers.host))
        return json(res, 403, { error: "forbidden host" });
      // a run's oe-comfy.mjs carries its run token instead: jobs.comfyStart checks it
      if (token && (api || mcp) && !/^\/api\/run-comfy(\/|$)/.test(url) && !authorized(req))
        return json(res, 401, { error: "missing or wrong bearer token" });

      for (const [method, re, handler] of routes) {
        const m = method === req.method && re.exec(url);
        if (m) {
          // route params arrive decoded, once, here
          let params;
          try { params = m.slice(1).map(decodeURIComponent); } catch { return json(res, 400, { error: "bad name" }); }
          try { return handler(req, res, params, body, raw); }
          catch (e) { return json(res, 500, { error: e.message }); }
        }
      }
      json(res, 404, { error: "not found" });
    });
  });
  server.once("close", () => { puller.close(); rooms.close(); clearInterval(reaper); index.close(); });
  // an open SSE stream (Live, the board) would hold close() forever: every connection ends with it
  const close = server.close.bind(server);
  server.close = (cb) => { close(cb); server.closeAllConnections(); return server; };
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const flag = process.argv[2];
  if (["--install", "--uninstall", "--status"].includes(flag)) {
    // OE_SERVICE_PLATFORM lets the tests drive either service on any machine
    const platform = process.env.OE_SERVICE_PLATFORM || process.platform;
    const json = process.argv.includes("--json");
    if (platform === "win32") process.exit(await (await import("./win-service.js")).winService(flag, process.env, { json }));
    if (platform === "darwin") process.exit(await (await import("./launchd.js")).launchd(flag, process.env, { json }));
    console.error(`${flag} runs the engine at login on macOS (launchd) and Windows (Task Scheduler) only; ` +
      `on ${platform}, start it with your own service manager: node --no-warnings=ExperimentalWarning ${path.join(HERE, "server.js")}`);
    process.exit(2);
  }
  const { OE_PORT, PORT, DATA_DIR } = process.env;
  const config = engineConfig({
    ...(OE_PORT || PORT ? { port: Number(OE_PORT || PORT) } : {}),
    ...(DATA_DIR ? { dataDir: DATA_DIR } : {}),
  });
  createServer(config)
    .listen(config.port, "127.0.0.1", () => console.log(`OutPut on http://127.0.0.1:${config.port}`));
}
