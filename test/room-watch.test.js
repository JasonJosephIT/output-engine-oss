// The room's own stop (room/watch.mjs, started by room/entrypoint.sh): it stops its pod once a session's turn has ended and
// a run.json newer than its boot is on the volume, or after an idle spell, retrying runpodctl.
import { test } from "node:test";
import assert from "node:assert";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "room", "watch.mjs");
const TOKEN = "t".repeat(64);

// a job folder, a fake Core answering GET /v1/sessions with `sessions` (a test may change it), and a
// fake runpodctl that fails its first `fails` calls (every stop, with stopBroken). state.down: Core answers 500.
const room = async (t, { fails = 0, stopBroken = false } = {}) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "output-room-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const state = { sessions: [{ session_id: "cr_a", state: "running", queued: 0 }], asks: 0 };
  const server = http.createServer((req, res) => {
    if (req.headers.authorization !== `Bearer ${TOKEN}` || req.url !== "/v1/sessions") return res.writeHead(401).end();
    if (state.down) return res.writeHead(500).end();
    state.asks++;
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ total: 1, sessions: state.sessions }));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => new Promise((r) => server.close(r)));
  const bin = path.join(root, "bin"), log = path.join(root, "runpodctl.args");
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, "runpodctl"), `#!/bin/sh\necho "$@" >> "${log}"\n` +
    `${stopBroken ? '[ "$1" = stop ] && exit 1\n' : ""}[ "$(wc -l < "${log}")" -gt ${fails} ]\n`, { mode: 0o755 });
  const job = path.join(root, "workspace", "jobs", "job-1");
  fs.mkdirSync(path.join(job, "runs", "1"), { recursive: true });
  const watch = (env = {}) => {
    const child = spawn(process.execPath, [SCRIPT], { env: { PATH: `${bin}:${process.env.PATH}`, CLOUDROOM_TOKEN: TOKEN,
      RUNPOD_POD_ID: "pod-9", OE_JOB_DIR: job, OE_CORE: `http://127.0.0.1:${server.address().port}`,
      OE_WATCH_S: "0.05", OE_STOP_RETRY_S: "0.05", OE_IDLE_S: "60", OE_ROOM_TIMEOUT_S: "60", ...env } });
    let err = "";
    child.stderr.on("data", (d) => { err += d; });
    t.after(() => child.kill());
    return new Promise((resolve) => child.on("close", (code) => resolve({ code, err })));
  };
  const calls = () => fs.existsSync(log) ? fs.readFileSync(log, "utf8").trim().split("\n") : [];
  return { state, job, watch, calls };
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test("the room stops itself once the turn has ended and a fresh run.json is there, not before; " +
  "a failing stop is retried", async (t) => {
  const { state, job, watch, calls } = await room(t, { fails: 2 });
  // an earlier run's run.json is older than this boot: it doesn't count
  fs.writeFileSync(path.join(job, "runs", "1", "run.json"), "{}");
  const past = new Date(Date.now() - 60_000);
  fs.utimesSync(path.join(job, "runs", "1", "run.json"), past, past);
  const done = watch();
  await sleep(400);
  assert.deepStrictEqual(calls(), [], "stopped with no fresh run.json");
  fs.mkdirSync(path.join(job, "runs", "2"));
  fs.writeFileSync(path.join(job, "runs", "2", "run.json"), "{}");
  await sleep(400);
  // a loaded machine starts node slowly: wait for the asks rather than for a fixed time
  for (let i = 0; i < 200 && state.asks <= 2; i++) await sleep(25);
  assert.deepStrictEqual(calls(), [], "stopped while the turn still runs");
  assert.ok(state.asks > 2, "it asks Core");
  state.sessions = [{ session_id: "cr_a", state: "idle", queued: 0 }];
  const { code, err } = await done;
  assert.strictEqual(code, 0, err);
  assert.deepStrictEqual(calls(), ["stop pod pod-9", "stop pod pod-9", "stop pod pod-9"]);
});

test("an idle room stops after OE_IDLE_S, and any room after OE_ROOM_TIMEOUT_S", async (t) => {
  const idle = await room(t);
  idle.state.sessions = [];
  const a = await idle.watch({ OE_IDLE_S: "0.3" });
  assert.strictEqual(a.code, 0, a.err);
  assert.deepStrictEqual(idle.calls(), ["stop pod pod-9"]);

  const busy = await room(t);
  const t0 = Date.now();
  const b = await busy.watch({ OE_ROOM_TIMEOUT_S: "1" });
  assert.strictEqual(b.code, 0, b.err);
  assert.ok(Date.now() - t0 >= 900);
  assert.deepStrictEqual(busy.calls(), ["stop pod pod-9"]);
});

test("a stop that never works falls back to removing the pod", async (t) => {
  const r = await room(t, { stopBroken: true });
  r.state.sessions = [];
  const { code, err } = await r.watch({ OE_IDLE_S: "0.1", OE_STOP_GIVE_UP_S: "0.2" });
  assert.strictEqual(code, 0, err);
  const calls = r.calls();
  assert.ok(calls.length >= 2 && calls.slice(0, -1).every((c) => c === "stop pod pod-9"), calls.join(", "));
  assert.strictEqual(calls.at(-1), "remove pod pod-9");
});

test("a reused room's last run.json (there at boot) doesn't stop it; a turn too short for watch to see " +
  "still does once its run.json lands", async (t) => {
  const { state, job, watch, calls } = await room(t);
  fs.writeFileSync(path.join(job, "runs", "1", "run.json"), "{}"); // run 1's, from before this boot
  state.sessions = [{ session_id: "cr_a", state: "idle", queued: 0 }];
  const done = watch();
  await sleep(400);
  assert.deepStrictEqual(calls(), [], "stopped on the old run.json");
  // run 2 started and ended between two polls: busy was never seen
  fs.mkdirSync(path.join(job, "runs", "2"));
  const t0 = Date.now();
  fs.writeFileSync(path.join(job, "runs", "2", "run.json"), "{}");
  assert.strictEqual((await done).code, 0);
  assert.ok(Date.now() - t0 < 5000, "it waited for the idle timeout instead");
  assert.deepStrictEqual(calls(), ["stop pod pod-9"]);
});

test("a Core that never answers counts as idle once OE_BOOT_GRACE_S is over", async (t) => {
  const r = await room(t);
  r.state.down = true;
  const t0 = Date.now();
  const { code, err } = await r.watch({ OE_BOOT_GRACE_S: "0.2", OE_IDLE_S: "0.3" });
  assert.strictEqual(code, 0, err);
  assert.ok(Date.now() - t0 < 5000);
  assert.deepStrictEqual(r.calls(), ["stop pod pod-9"]);
});
