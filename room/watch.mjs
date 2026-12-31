// The room stops itself (#39): started by entrypoint.sh at boot, it asks Core every OE_WATCH_S (15 s)
// and stops this pod once no session is busy and a run.json newer than the last turn's start is in the
// job folder (so a reused room's last run.json never counts for the next run; the newest one there at
// boot seeds it), or once no session has
// been busy for OE_IDLE_S (30 min), or OE_ROOM_TIMEOUT_S after boot (the run timeout the engine
// reserved for). A Core that can't answer counts as busy for OE_BOOT_GRACE_S (5 min), then as idle.
// Stop, not remove: all the room keeps is on the volume. runpodctl stop is retried every
// OE_STOP_RETRY_S (30 s) for up to OE_STOP_GIVE_UP_S (30 min), as render.py does; then the pod is
// removed (the engine makes it again for the next run). The engine's room reaper is the backstop.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const env = process.env, s = (name, dflt) => Number(env[name] ?? dflt) * 1000;
const boot = Date.now(), runs = path.join(env.OE_JOB_DIR, "runs");
const core = env.OE_CORE ?? "http://127.0.0.1:9840";
// what a session is when it is not working (cloudroom docs/api.md, session states)
const IDLE = ["idle", "sleeping", "suspended", "closed", "failed", "process_lost", "saved_history_only"];

// true or false, or null when Core can't say (it is still starting, or restarting after a crash)
const busy = async () => {
  try {
    const res = await fetch(`${core}/v1/sessions`, { signal: AbortSignal.timeout(10_000),
      headers: { authorization: `Bearer ${env.CLOUDROOM_TOKEN}` } });
    if (!res.ok) return null;
    return (await res.json()).sessions.some((x) => !IDLE.includes(x.state) ||
      (Array.isArray(x.queued) ? x.queued.length : x.queued) > 0);
  } catch { return null; }
};
// the newest run.json's mtime in the job's runs, or -Infinity
const newest = () => {
  try {
    return Math.max(-Infinity, ...fs.readdirSync(runs).map((n) => {
      try { return fs.statSync(path.join(runs, n, "run.json")).mtimeMs; } catch { return -Infinity; }
    }));
  } catch { return -Infinity; }
};
const fresh = (since) => newest() > since;

// turn starts at the newest run.json there at boot (a reused room's last run), so a turn too short for
// a poll to see still counts once its run.json lands
let lastBusy = boot, turn = newest(), was = false;
for (;;) {
  const b = await busy(), now = Date.now();
  if (b === true && !was) turn = now; // a turn started: only a run.json written after this counts
  if (b !== null) was = b;
  if (b === true || (b === null && now - boot < s("OE_BOOT_GRACE_S", 300))) lastBusy = now;
  if (b === false && fresh(turn)) break;
  if (now - lastBusy >= s("OE_IDLE_S", 1800) || now - boot >= s("OE_ROOM_TIMEOUT_S", 10800)) break;
  await sleep(s("OE_WATCH_S", 15));
}
const ctl = (verb) => {
  const r = spawnSync("runpodctl", [verb, "pod", env.RUNPOD_POD_ID], { stdio: "inherit", timeout: 120_000 });
  if (r.status !== 0) console.error(`runpodctl ${verb} pod ${env.RUNPOD_POD_ID}: ${r.error?.message ?? `exit ${r.status}`}`);
  return r.status === 0;
};
for (const end = Date.now() + s("OE_STOP_GIVE_UP_S", 1800); ; await sleep(s("OE_STOP_RETRY_S", 30))) {
  if (ctl("stop")) process.exit(0);
  if (Date.now() >= end) process.exit(ctl("remove") ? 0 : 1);
}
