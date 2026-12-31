// Readiness of the five Generate engines, for the app's status strip (GET /api/readiness). Nothing here
// spends: a key is only checked for presence in keys.env (its value never leaves this file, ADR 0003),
// NodeTool gets one local request with a short timeout, and gflow and higgsfield are asked about
// themselves (`gflow doctor --json`, `higgsfield --version`), never to generate. Flow cookies stay
// gflow's: the engine never reads, copies or stores them.
import { execFile } from "node:child_process";
import { parseKeys } from "./plugins/output-engine/lib/common.mjs";

const LABELS = { openrouter: "OpenRouter", higgsfield: "Higgsfield", comfy_cloud: "Comfy Cloud", nodetool: "NodeTool",
  gflow: "Google Flow" };

// a CLI's output, or { missing: true } when it is not installed; a .mjs/.js bin (a test shim) runs under
// this Node, as Windows has no shebangs. PYTHONUTF8=1: gflow is Python and prints emoji, which crashes
// under the Windows cp1252 console encoding without it.
const ask = (bin, args, timeout) => new Promise((resolve) => {
  const js = /\.(mjs|js)$/i.test(bin);
  execFile(js ? process.execPath : bin, [...js ? [bin] : [], ...args],
    { encoding: "utf8", timeout, windowsHide: true, maxBuffer: 1 << 22, env: { ...process.env, PYTHONUTF8: "1" } },
    (err, stdout = "", stderr = "") => resolve(err?.code === "ENOENT" ? { missing: true }
      : { code: err ? (typeof err.code === "number" ? err.code : 1) : 0, timedOut: !!err?.killed, stdout, stderr }));
});

const keyed = (keys, names, add) => names.every((k) => Object.hasOwn(keys, k))
  ? { status: "ready", ready: true, detail: "key set" }
  : { status: "no_key", ready: false, detail: `no ${names.join(" / ")} in keys.env`, hint: `add ${names.join(" and ")} to keys.env${add || ""}` };

export const gflowBin = (config = {}) => config.gflowBin || process.env.OE_GFLOW_BIN || process.env.GFLOW_BIN || "gflow";

// gflow: ready (signed in, Mode B) | signed_out | not_installed; both of the last two fall back to Mode A
export async function gflowReadiness(config = {}) {
  const bin = gflowBin(config);
  const r = await ask(bin, ["doctor", "--json"], config.gflowTimeoutMs ?? 6000);
  const manual = { ready: false, fallback: "mode-a", label: "Flow: manual mode" };
  if (r.missing) return { status: "not_installed", ...manual, detail: `${bin} is not installed`,
    hint: "install gflow-cli for Mode B; Mode A (pack, upload by hand, mark-synced, ingest) works without it" };
  let doc = null;
  // the JSON document is the last {...} on stdout (a gflow that also prints a banner still parses)
  try { doc = JSON.parse(r.stdout.slice(r.stdout.indexOf("{"))); } catch {}
  const auth = doc?.auth ?? {};
  if (auth.files_present === true && auth.wire_read === true)
    return { status: "ready", ready: true, label: "Google Flow: ready", detail: "signed in (gflow doctor)", mode: "mode-b" };
  return { status: "signed_out", ...manual, hint: "run gflow auth login",
    detail: r.timedOut ? "gflow doctor timed out" : !doc ? "gflow doctor gave no JSON"
      : auth.files_present !== true ? "no saved gflow session" : "the saved gflow session does not read" };
}

// NodeTool: one GET to its local server; stopped when nothing answers in time
async function nodetoolReadiness(config) {
  const url = config.nodetoolUrl || "http://127.0.0.1:7777";
  try {
    await fetch(url, { signal: AbortSignal.timeout(config.nodetoolTimeoutMs ?? 1000) });
    return { status: "ready", ready: true, detail: `running at ${url}` };
  } catch {
    return { status: "stopped", ready: false, detail: `nothing answers at ${url}`, hint: "start NodeTool" };
  }
}

// Higgsfield: its API key pair in keys.env, or the logged-in CLI the plugin's bridges use
async function higgsfieldReadiness(config, keys) {
  if (Object.hasOwn(keys, "HIGGSFIELD_KEY_ID") && Object.hasOwn(keys, "HIGGSFIELD_KEY_SECRET"))
    return { status: "ready", ready: true, detail: "key set" };
  const bin = config.higgsfieldBin || process.env.HIGGSFIELD_BIN || "higgsfield";
  const r = await ask(bin, ["--version"], config.higgsfieldTimeoutMs ?? 3000);
  if (r.missing) return { status: "not_installed", ready: false, detail: "no Higgsfield key and no higgsfield CLI",
    hint: "add HIGGSFIELD_KEY_ID and HIGGSFIELD_KEY_SECRET to keys.env, or install the higgsfield CLI" };
  return r.code === 0 ? { status: "ready", ready: true, detail: "higgsfield CLI installed (log-in checked on first use)" }
    : { status: "signed_out", ready: false, detail: "higgsfield CLI did not answer", hint: "run higgsfield login" };
}

// { engines: [{ id, name, label, status, ready, detail, hint?, fallback?, mode? }], checked }
export async function readiness(config) {
  const { keys } = parseKeys(config.keysFile);
  const [higgsfield, nodetool, gflow] = await Promise.all([higgsfieldReadiness(config, keys),
    nodetoolReadiness(config), gflowReadiness(config)]);
  const all = {
    openrouter: keyed(keys, ["OPENROUTER_API_KEY"]),
    higgsfield,
    // the engine alone holds this key: a job's comfy-bridge asks the engine (ADR 0003)
    comfy_cloud: keyed(keys, ["COMFY_CLOUD_API_KEY"], " (the engine holds it; jobs never see it)"),
    nodetool,
    gflow,
  };
  // name: the engine; label: what the strip says about it
  return { engines: Object.entries(all).map(([id, r]) => ({ id, name: LABELS[id], ...r,
    label: r.label ?? `${LABELS[id]}: ${r.ready ? "ready" : r.status.replace("_", " ")}` })),
    checked: new Date().toISOString() };
}
