// Brings cloud runs back to the Mac over Runpod's S3 API. The volume mirrors the Mac's run folder
// at jobs/<job>/runs/<n>/ (items/, sources/, report.md, handoff.md, renders/<rid>/...), and the room
// writes run.json { status: "done" | "failed", error?, files: [{ name, bytes }] } there LAST.
// A live cloud run (job starting or running, last run's room "cloud") is polled for run.json; its
// files come down without the masters (16-bit frames, shadow pass, .blend), run.json last, then
// jobs.landCloud finishes it. Finalizing sets mastersPending: the kept items' masters follow, from
// run.json and each render's result.json manifest. Both are read from job.json, so a restart goes on.
import fs from "node:fs";
import path from "node:path";
import { campaignState, homeOf, readJson, RUNNING } from "./job-files.js";
import { openS3, pool } from "./s3.js";

// the masters: each render's 16-bit frames and shadow pass, and any .blend (or Blender's .blend1 backup)
const MASTER = /^renders\/[^/]+\/(frames|shadow)\/|\.blend\d*$/;

export function openPuller(config, index, jobs) {
  const s3 = openS3(config);
  const volumeOf = (jobDir) => campaignState(homeOf(jobDir)).volume;
  // what is wrong with a file list from the room, or null: each entry { name, bytes }, each name a
  // plain relative path (no empty, . or .. segment) that stays inside the run folder
  const wrong = (files) => {
    if (!Array.isArray(files)) return "run.json files must be an array";
    for (const e of files) {
      if (typeof e?.name !== "string" || !Number.isInteger(e.bytes) || e.bytes < 0)
        return `bad entry in run.json: ${JSON.stringify(e)}`;
      if (/[\0\\]/.test(e.name) || e.name.split("/").some((s) => ["", ".", ".."].includes(s)))
        return `bad file name from the room: ${e.name}`;
    }
    return null;
  };
  const fetchAll = (vol, prefix, cwd, list) =>
    pool(list, 8, ({ name, bytes }) => s3.get(vol, prefix + name, path.join(cwd, name), bytes));
  const prefixOf = (id, n) => `jobs/${id}/runs/${n}/`;
  // one entry per name; run.json is never one of them, it comes down last
  const unique = (files) => [...new Map(files.filter((f) => f.name !== "run.json")
    .map((f) => [f.name, f])).values()];

  const pull = async (id, dir, vol, n) => {
    const raw = await s3.read(vol, prefixOf(id, n) + "run.json");
    if (!raw) return;
    let marker;
    try { marker = JSON.parse(raw); } catch {}
    const bad = marker?.constructor !== Object ? "run.json is not a JSON object" : wrong(marker.files);
    if (bad) return jobs.landCloud(id, n, { status: "failed", error: bad });
    const cwd = path.resolve(dir, "runs", String(n));
    jobs.landing(id, n); // a slow package must not look like a room that stopped without one
    await fetchAll(vol, prefixOf(id, n), cwd, unique(marker.files).filter((f) => !MASTER.test(f.name)));
    // the room's own spend ledger (its gate's lines), for landCloud to bring into the campaign's
    const spend = await s3.read(vol, `jobs/${id}/spend.jsonl`);
    if (spend) fs.writeFileSync(path.join(dir, "room-spend.jsonl"), spend);
    fs.writeFileSync(path.join(cwd, "run.json"), raw);
    jobs.landCloud(id, n, marker);
  };
  const masters = async (job, dir, vol) => {
    const runs = new Set(job.items.filter((i) => !i.dropped).map((i) => i.run));
    for (const n of runs) {
      if (job.runs.find((r) => r.n === n)?.room !== "cloud") continue;
      const cwd = path.resolve(dir, "runs", String(n)), files = readJson(path.join(cwd, "run.json"))?.files ?? [];
      // a render's manifest names its files relative to renders/<rid>/; a bad entry there is skipped
      const renders = files.filter((f) => /^renders\/[^/]+\/result\.json$/.test(f.name))
        .flatMap(({ name }) => (readJson(path.join(cwd, name))?.files ?? [])
          .filter((f) => typeof f?.name === "string")
          .map((f) => ({ ...f, name: `${path.posix.dirname(name)}/${f.name}` })))
        .filter((f) => {
          const why = wrong([f]);
          if (why) console.error(`job ${job.id}: master skipped: ${why}`);
          return !why;
        });
      await fetchAll(vol, prefixOf(job.id, n), cwd,
        unique([...files, ...renders]).filter((f) => MASTER.test(f.name)));
    }
    jobs.mastersDone(job.id);
  };

  // ponytail: one poll walks every job; fine for dozens, an index of cloud jobs if it ever isn't
  let busy = false, want = true, lastPoll = 0;
  const tick = async () => {
    if (busy) return;
    busy = true;
    want = false;
    lastPoll = Date.now();
    try {
      for (const row of index.allJobs()) {
        const job = readJson(path.join(row.path, "job.json")), r = job?.runs?.at(-1);
        const running = RUNNING.includes(job?.state) && r?.room === "cloud";
        if (!running && !job?.mastersPending) continue;
        want = true;
        try {
          const vol = volumeOf(row.path);
          if (!vol) throw new Error("its campaign has no volume");
          await (running ? pull(job.id, row.path, vol, r.n) : masters(job, row.path, vol));
        } catch (e) {
          // a 404 won't change by asking again: the run fails (or the masters stop) with it
          try {
            if (!e.permanent) console.error(`job ${job.id}: pull:`, e.message);
            else if (running) jobs.landCloud(job.id, r.n, { status: "failed", error: e.message });
            else jobs.mastersDone(job.id, e.message);
          } catch (e2) { console.error(`job ${job.id}: pull:`, e2.message); }
        }
      }
    } catch (e) { console.error("pull:", e.message); } finally { busy = false; }
  };
  jobs.events.on("job", (j) => {
    if (j.mastersPending) { want = true; setImmediate(tick); }
    else if (RUNNING.includes(j.state) && j.runs.at(-1)?.room === "cloud") want = true;
  });
  // Timers don't count the time the Mac sleeps but the wall clock does: lastPoll is wall-clock, so
  // the first beat after a wake (within 5 s) finds the poll overdue and polls at once.
  const beat = setInterval(() => {
    if (want && Date.now() - lastPoll >= config.pullEveryMs) tick();
  }, Math.min(5000, config.pullEveryMs)).unref();
  setImmediate(tick);
  return { close: () => clearInterval(beat) };
}
