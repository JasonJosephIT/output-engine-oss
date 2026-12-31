#!/usr/bin/env node
// A stand-in for `claude -p --input-format stream-json` in tests: reads user lines on stdin and
// answers each with one result; exits when stdin closes. Every later user line (a tell) is
// appended to told.txt. Flags, passed comma-separated as --fake=<flags> (default ok):
//   fail      stderr + exit 1          noreport  exit 0, no report.md
//   noitems   report.md but no items
//   gate      waits for a "go-start" file in its cwd before printing, and "go-end" before
//             finishing the first turn
//   hold      after the first result, waits for a "go-tell" file before reading on
//   merge     answers the first two tells with one result, as a busy CLI may
//   stubborn  ignores SIGTERM and starts a grandchild (pid in grandchild.pid)
//   chatty    prints one more stream line on SIGTERM, then exits
//   leak      writes its env names to env.json, the names a plugin script's loadKeys() sees to
//             loadkeys.json, and $OPENROUTER_API_KEY to stderr, stdout, the return package and a
//             spend gate note
//   spend     in run 1: reserves $1 at the spend gate, settles $0.50, then reserves $50; when
//             that is refused it writes "paused at the spend gate" into handoff.md, no report.md
//   recover   with spend: writes report.md even after the refusal
//   spendat2  with spend: does it in run 2 instead
//   nosettle  reserves $2 at the spend gate and never settles it
//   odsource  also writes an Open Design project folder, sources/poster/open-design.json
//   refrequest  writes a reference request refs/request-label.md into the brand kit job's target and
//             notes it in report.md
//   comfy     runs the comfy-bridge script on the tiny workflow (the campaign's refs/pack.png, estimate $0.4): its stdout
//             to comfy.json, its exit code and stderr to comfy-exit.txt, its env's OE_* names and values plus
//             any Comfy key to env-comfy.json; exit 4 pauses as a refused gate does
//   comfyresume  with comfy: then runs the script's resume, resume <the first id listed> and resume, into comfy-resume.json
//   tail      says a few stream lines (one holding HTML), then echoes every tell into told.txt and
//             as a "heard: ..." line, and never answers, so it runs until stopped
// The render vision check (-p <prompt> --output-format json, stdin ignored) is answered first,
// with the visionfail / visionflaky / visionhang / visionenv flags below.
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import { loadKeys } from "../plugins/output-engine/lib/common.mjs";

const argv = process.argv.slice(2);
const flags = new Set((argv.find((a) => a.startsWith("--fake=")) || "--fake=ok").slice(7).split(","));
const until = (file) => new Promise((r) => {
  const t = setInterval(() => fs.existsSync(file) && (clearInterval(t), r()), 20);
});
const say = (o) => process.stdout.write(JSON.stringify(o) + "\n");

// The render vision check: a verdict in a code fence. visionfail always fails it, visionflaky
// fails only the run's first render (cwd renders/1), visionhang never answers.
const visionPrompt = argv[argv.indexOf("-p") + 1];
if (visionPrompt?.startsWith("Render check")) {
  fs.writeFileSync("vision-prompt.txt", visionPrompt);
  // visionenv: its env names to vision-env.json, and a $1 spend gate reservation it never settles
  if (flags.has("visionenv")) {
    fs.writeFileSync("vision-env.json", JSON.stringify(Object.keys(process.env)));
    spawnSync(process.execPath, [path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "plugins",
      "output-engine", "scripts", "oe-spend.mjs"), "reserve", "1", "openrouter"]);
  }
  if (flags.has("visionhang")) await new Promise(() => setInterval(() => {}, 1000));
  const bad = flags.has("visionfail") || flags.has("visionflaky") && process.cwd().endsWith(`renders${"/"}1`);
  say({ type: "result", total_cost_usd: 0.002, result: "Checked.\n```json\n" +
    JSON.stringify(bad ? { ok: false, reasons: ["label does not match the label art"] } : { ok: true, reasons: [] }) +
    "\n```" });
  process.exit(0);
}

if (flags.has("stubborn")) {
  process.on("SIGTERM", () => {});
  fs.writeFileSync("grandchild.pid", String(spawn("sleep", ["30"], { stdio: "ignore" }).pid));
}
if (flags.has("chatty")) process.on("SIGTERM", () => {
  say({ type: "assistant", message: { content: [{ type: "text", text: "interrupted" }] } });
  process.exit(143);
});

const key = process.env.OPENROUTER_API_KEY;
if (flags.has("leak")) {
  fs.writeFileSync("env.json", JSON.stringify(Object.keys(process.env)));
  fs.writeFileSync("loadkeys.json", JSON.stringify(Object.keys(loadKeys().keys)));
  process.stderr.write(`key ${key}\n`);
}
const gate = (...args) => spawnSync(process.execPath, [path.join(path.dirname(
  fileURLToPath(import.meta.url)), "..", "plugins", "output-engine", "scripts", "oe-spend.mjs"),
...args], { encoding: "utf8" });
let paused = false;
if (flags.has("spend") && process.env.OE_RUN === (flags.has("spendat2") ? "2" : "1")) {
  const { id } = JSON.parse(gate("reserve", "1", "openrouter").stdout);
  gate("settle", id, "0.5");
  paused = gate("reserve", "50", "kling", "a 10 s video").status === 4;
}
if (flags.has("comfy")) {
  const comfy = (...args) => spawnSync(process.execPath, [path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "plugins",
    "output-engine", "skills", "comfy-bridge", "scripts", "comfy.mjs"), ...args], { encoding: "utf8" });
  const r = comfy("run", "tiny", "--inputs", '{"prompt":"a box"}',
    "--images", JSON.stringify({ image: path.resolve("../../../../refs/pack.png") }), "--estimate", "0.4");
  fs.writeFileSync("comfy.json", r.stdout);
  fs.writeFileSync("comfy-exit.txt", `${r.status}\n${r.stderr}`);
  fs.writeFileSync("env-comfy.json", JSON.stringify({ ...Object.fromEntries(Object.entries(process.env)
    .filter(([k]) => k.startsWith("OE_"))), comfy: process.env.COMFY_CLOUD_API_KEY ?? loadKeys().keys.COMFY_CLOUD_API_KEY }));
  paused = r.status === 4;
  if (flags.has("comfyresume")) {
    const list = JSON.parse(comfy("resume").stdout), got = comfy("resume", list[0]?.id ?? "none");
    fs.writeFileSync("comfy-resume.json", JSON.stringify({ list, made: got.stdout ? JSON.parse(got.stdout) : got.stderr,
      left: JSON.parse(comfy("resume").stdout) }));
  }
}
if (flags.has("nosettle")) gate("reserve", "2", "openrouter");
if (flags.has("leak")) gate("reserve", "0.1", "openrouter", `with ${key}`);

if (flags.has("tail")) {
  say({ type: "system", subtype: "init", model: "fake-model" });
  say({ type: "assistant", message: { content: [{ type: "text", text: "reading <b>the brief</b>" },
    { type: "tool_use", name: "Read", input: {} }] } });
  let first = true;
  for await (const line of readline.createInterface({ input: process.stdin })) {
    if (first) { first = false; continue; }
    const told = JSON.parse(line).message.content;
    fs.appendFileSync("told.txt", told + "\n");
    say({ type: "assistant", message: { content: [{ type: "text", text: `heard: ${told}` }] } });
  }
  process.exit(0);
}

let turn = 0;
for await (const line of readline.createInterface({ input: process.stdin })) {
  const prompt = JSON.parse(line).message.content;
  if (turn++) {
    fs.appendFileSync("told.txt", prompt + "\n");
    if (flags.has("merge") && turn === 2) continue;
    say({ type: "result", result: `heard: ${prompt}`, total_cost_usd: 0.01 * turn });
    continue;
  }
  if (flags.has("gate")) await until("go-start");
  say({ type: "system", subtype: "init", model: "fake-model" });
  if (flags.has("gate")) await until("go-end");
  if (flags.has("fail")) {
    process.stderr.write("fake claude blew up\n");
    process.exit(1);
  }
  fs.mkdirSync("items/scratch", { recursive: true });
  fs.writeFileSync("items/.DS_Store", "");
  fs.mkdirSync("sources", { recursive: true });
  if (!flags.has("noitems")) for (const f of ["a.png", "b.png"]) fs.writeFileSync(`items/${f}`, `${f} from ${process.cwd()}`);
  fs.writeFileSync("sources/x.json", "{}");
  if (flags.has("odsource")) {
    fs.mkdirSync("sources/poster", { recursive: true });
    fs.writeFileSync("sources/poster/open-design.json", JSON.stringify({ project: "p2", file: "poster.html" }));
  }
  fs.writeFileSync("handoff.md", paused ? "paused at the spend gate" : "next run: keep going");
  if (!flags.has("noreport") && (!paused || flags.has("recover"))) fs.writeFileSync("report.md", `# Report\n\nPrompt was:\n\n${prompt}\n`);
  if (flags.has("refrequest")) {
    // the product entry: the target, or the folder above an ingredients target
    const target = /in place: (.*?)\. Your items/.exec(prompt)[1].replace(/ingredients\/?$/, "");
    const refs = path.join(target, "refs");
    fs.mkdirSync(refs, { recursive: true });
    fs.writeFileSync(path.join(refs, "request-label.md"), "# Needed: a clean label scan\n");
    fs.appendFileSync("report.md", "Wrote a reference request: refs/request-label.md\n");
  }
  if (flags.has("leak")) {
    fs.appendFileSync("report.md", `used ${key}\n`);
    fs.writeFileSync("items/notes.md", `key: ${key}`);
    fs.writeFileSync("sources/log.txt", `key=${key}`);
    fs.mkdirSync("items/deep", { recursive: true });
    fs.writeFileSync("items/deep/page.html", `<p>${key}</p>`);
  }
  say({ type: "assistant", message: { content: [{ type: "text", text: flags.has("leak") ? key : "working" }] } });
  say({ type: "result", result: flags.has("leak") ? `made it with ${key}` : "made a.png and b.png",
    total_cost_usd: 0.01 });
  if (flags.has("hold")) await until("go-tell");
}
