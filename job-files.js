// What every part of the jobs layer shares: job.json on disk, a run's return package, and the ledger a
// job spends from. A job folder is <home>/jobs/<id>, where home is its campaign (or the org's brand kit).
import fs from "node:fs";
import path from "node:path";
import { remaining, scrub, writeJson } from "./plugins/output-engine/lib/common.mjs";

// the states a job is live in: waiting for a slot (queued), or holding one (RUNNING)
export const RUNNING = ["starting", "running"];
export const LIVE = ["queued", ...RUNNING];
// text that ends up in claude's argv or stdin: spawn throws on a NUL byte
export const text = (v) => typeof v === "string" && !v.includes("\0");
export const usd = (v) => typeof v === "number" && Number.isFinite(v) && v >= 0;

export const read = (dir) => JSON.parse(fs.readFileSync(path.join(dir, "job.json"), "utf8"));
// a JSON file someone else wrote (an agent, a room, a bridge), or null when it is missing or bad
export const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; } };
export const write = (dir, job) => writeJson(path.join(dir, "job.json"), job);
export const homeOf = (jobDir) => path.resolve(jobDir, "..", "..");
// a campaign's campaign.json ({} when it has none or it can't be read)
export const campaignState = (dir) => readJson(path.join(dir, "campaign.json")) ?? {};

// Spend: a job's ledger is spend.jsonl in its home, with spend.json { cap } beside it; the agent calls
// the same gate through oe-spend.
export const ledgerOf = (jobDir) => path.join(homeOf(jobDir), "spend.jsonl");
export const left = (jobDir) => remaining(ledgerOf(jobDir));
// a job costs what its runs cost
export const total = (j) => { j.cost = j.runs.reduce((sum, r) => sum + r.cost, 0); };

// a folder's entries that pass ok, without dot-entries (.DS_Store or a scratch folder is never an item)
const ls = (dir, ok) => {
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).filter((d) => ok(d) && !d.name.startsWith("."))
      .map((d) => d.name).sort();
  } catch { return []; }
};
export const files = (dir) => ls(dir, (d) => d.isFile());
// a run's sources: its files and folders (an Open Design project is a folder)
const sourcesIn = (dir) => ls(dir, (d) => d.isFile() || d.isDirectory());

// a made file is the next version of the item of that name, or a new item; the rest stay
export const merge = (items, made, n) => [
  ...items.map((i) => made.includes(i.file)
    ? { file: i.file, version: i.version + 1, run: n, review: null, feedback: null } : i),
  ...made.filter((f) => !items.some((i) => i.file === f))
    .map((file) => ({ file, version: 1, run: n, review: null, feedback: null }))];

// Every regular text file of a run's return package, scrubbed in place. A file whose first 8 KB hold a
// NUL byte is binary and left alone; symlinks are never followed.
export const scrubPackage = (cwd, secrets) => {
  const tree = (d) => {
    try {
      return fs.readdirSync(path.join(cwd, d), { withFileTypes: true, recursive: true })
        .filter((e) => e.isFile()).map((e) => path.join(e.parentPath, e.name));
    } catch { return []; }
  };
  for (const file of [path.join(cwd, "report.md"), path.join(cwd, "handoff.md"),
    ...tree("items"), ...tree("sources")]) {
    try { if (!fs.lstatSync(file).isFile()) continue; } catch { continue; }
    const head = Buffer.alloc(8192), fd = fs.openSync(file, "r");
    const got = fs.readSync(fd, head, 0, head.length, 0);
    fs.closeSync(fd);
    if (head.subarray(0, got).includes(0)) continue;
    const before = fs.readFileSync(file, "utf8"), after = scrub(before, secrets);
    if (after !== before) fs.writeFileSync(file, after);
  }
};

// An agent run's package in runs/<n>/ came back: its items, sources and handoff, ready for review.
// ask: the scoped run (#40) it was, if any.
export const land = (j, n, cwd, ask) => {
  const rel = (...p) => path.join("runs", String(n), ...p);
  const made = files(path.join(cwd, "items"));
  const sources = sourcesIn(path.join(cwd, "sources")).map((f) => rel("sources", f));
  const handoff = fs.existsSync(path.join(cwd, "handoff.md")) ? rel("handoff.md") : null;
  j.state = "ready for review";
  if (ask) {
    // a scoped run adds versions and keeps every source it did not write again
    j.items = merge(j.items, made, n);
    j.sources = [...j.sources.filter((s) => !sources.some((x) => path.basename(x) === path.basename(s))),
      ...sources];
    j.handoff = handoff ?? j.handoff;
    return;
  }
  const redo = j.items.filter((i) => i.review === "redo");
  j.items = redo.length
    // a redo run replaces only the redo items it made again; everything else stays
    ? merge(j.items, made.filter((f) => redo.some((i) => i.file === f)), n)
    : made.map((file) => ({ file, version: 1, run: n, review: null, feedback: null }));
  j.sources = sources;
  j.handoff = handoff;
};
