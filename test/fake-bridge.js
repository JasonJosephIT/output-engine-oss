#!/usr/bin/env node
// A stand-in for the Open Design and NodeTool bridges (opendesign.mjs, nodetool.mjs), called the
// way the engine calls them. Each call is appended to bridge-calls.jsonl in its cwd (the run
// folder). Open Design: `run` takes the message, `export` writes a small PNG (bytes "png WxH") and
// the bridge's sidecar. NodeTool: `run` writes one PNG output and its sidecar (cost_if_known 0.25).
// A project or workflow named "fail" exits 1; a project named "hang" never ends.
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";

const s = { type: "string" };
const { values: o, positionals: [cmd, id] } = parseArgs({ allowPositionals: true, strict: false,
  options: { project: s, "message-file": s, file: s, format: s, width: s, height: s, out: s, params: s, graph: s } });
const call = { cmd, id, ...o };
if (o["message-file"]) call.message = fs.readFileSync(o["message-file"], "utf8");
if (o.params) call.params = JSON.parse(fs.readFileSync(o.params, "utf8"));
if (o.graph) call.graph = JSON.parse(fs.readFileSync(o.graph, "utf8"));
fs.appendFileSync(path.join(process.cwd(), "bridge-calls.jsonl"), JSON.stringify(call) + "\n");
if (o.project === "fail" || id === "fail") { console.error("bridge blew up"); process.exit(1); }
// "hang": writes bridge.pid, then waits to be killed
if (o.project === "hang") {
  fs.writeFileSync(path.join(process.cwd(), "bridge.pid"), String(process.pid));
  setInterval(() => {}, 1000);
  await new Promise(() => {});
}

const print = (v) => console.log(JSON.stringify(v, null, 2));
if (cmd === "run" && o.project) print({ runId: "r1", status: "succeeded" });
else if (cmd === "export") {
  fs.mkdirSync(path.dirname(o.out), { recursive: true });
  fs.writeFileSync(o.out, `png ${o.width}x${o.height}`);
  fs.writeFileSync(o.out + ".json", "{}");
  print({ path: o.out, sidecar: o.out + ".json" });
} else if (cmd === "run") {
  fs.mkdirSync(o.out, { recursive: true });
  const file = path.join(o.out, "20261015-000000-wf.png");
  fs.writeFileSync(file, "nodetool png");
  fs.writeFileSync(file + ".json", JSON.stringify({ cost_if_known: 0.25 }));
  print({ job_id: "j1", workflow_id: id, status: "completed", files: [{ node: "out", path: file, sidecar: file + ".json" }], values: {} });
} else { console.error(`fake bridge: unknown command ${cmd}`); process.exit(2); }
