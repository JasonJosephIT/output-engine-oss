// The Windows login service, driven through `node server.js --install|--uninstall|--status` against a
// fake schtasks (test/fake-schtasks.mjs): no test here ever reaches the real Task Scheduler.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const serverJs = path.join(root, "server.js");
const FAKE = path.join(root, "test", "fake-schtasks.mjs");

// a port nothing listens on, so --status/--uninstall see no engine
const deadPort = () => new Promise((r) => {
  const s = net.createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); });
});

async function setup() {
  // a space in the path, as in C:\Program Files\Output Engine
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "oe win svc "));
  const svc = path.join(dir, "config dir"), state = path.join(dir, "tasks");
  fs.mkdirSync(state);
  const log = path.join(dir, "schtasks.log");
  const env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, USERNAME: "alex", USERDOMAIN: "DESKTOP",
    OE_SERVICE_PLATFORM: "win32", OE_SCHTASKS: FAKE, OE_WIN_SERVICE_DIR: svc, OE_WIN_STARTUP_DIR: path.join(dir, "Start Menu", "Startup"), OE_PORT: String(await deadPort()),
    FAKE_SCHTASKS_LOG: log, FAKE_SCHTASKS_STATE: state };
  const run = (...args) => {
    const opts = typeof args.at(-1) === "object" ? args.pop() : {};
    const r = spawnSync(process.execPath, [serverJs, ...args], { encoding: "utf8", timeout: 15000, ...opts,
      env: { ...env, ...opts.env } });
    return r;
  };
  const calls = () => fs.existsSync(log) ? fs.readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l)) : [];
  return { dir, svc, env, run, calls, startup: path.join(dir, "Start Menu", "Startup", "OutputEngine.vbs"), cmd: path.join(svc, "start-engine.cmd"), vbs: path.join(svc, "start-engine.vbs") };
}

test("--install writes a hidden launcher with no keys and creates an at-logon task for the current user", async () => {
  const { dir, svc, run, calls, cmd, vbs } = await setup();
  const r = run("--install", { cwd: dir, env: { DATA_DIR: "data 100%", OPENROUTER_API_KEY: "fk-or-secret", RUNPOD_API_KEY: "rp-secret" } });
  assert.equal(r.status, 0, r.stderr);
  const c = fs.readFileSync(cmd, "utf8"), v = fs.readFileSync(vbs, "utf8");
  assert.doesNotMatch(c + v, /secret|API_KEY/);
  assert.match(c, /^@echo off\r\n/);
  assert.ok(c.includes(`set "DATA_DIR=${path.join(fs.realpathSync(dir), "data 100%%")}"`) ||
    c.includes(`set "DATA_DIR=${path.join(dir, "data 100%%")}"`), "DATA_DIR resolved, quoted, % doubled");
  assert.match(c, /set "OE_PORT=\d+"/);
  assert.ok(c.includes(`cd /d "${root}"`));
  assert.ok(c.includes(`"${process.execPath}" --no-warnings=ExperimentalWarning "${serverJs}" >> "${path.join(svc, "engine.log")}" 2>&1`));
  assert.ok(v.includes(`sh.Run """${cmd}""", 0, False`), "hidden window, does not wait");
  const create = calls()[0];
  assert.deepEqual(create, ["/Create", "/TN", "OutputEngine", "/TR", `wscript.exe //B //Nologo "${vbs}"`,
    "/SC", "ONLOGON", "/RL", "LIMITED", "/F", "/RU", "DESKTOP\\alex", "/IT"]);
  assert.deepEqual(calls()[1], ["/Run", "/TN", "OutputEngine"]);
  assert.match(r.stdout, /Installed task OutputEngine/);
});

test("--install twice is safe (/F replaces the task) and a bare install carries no settings", async () => {
  const { run, calls, cmd } = await setup();
  assert.equal(run("--install", { env: { OE_PORT: "" } }).status, 0);
  assert.equal(run("--install", { env: { OE_PORT: "" } }).status, 0);
  assert.doesNotMatch(fs.readFileSync(cmd, "utf8"), /OE_PORT|DATA_DIR/);
  assert.equal(calls().filter((c) => c[0] === "/Create").length, 2);
  assert.ok(calls().every((c) => c[0] !== "/Create" || c.includes("/F")));
});

test("--status reports installed or not, as JSON and as text, without changing anything", async () => {
  const { run, calls, cmd } = await setup();
  let r = run("--status", "--json");
  assert.equal(r.status, 3);
  let s = JSON.parse(r.stdout);
  assert.deepEqual([s.service, s.installed, s.listening, s.task], ["Task Scheduler", false, false, "OutputEngine"]);
  run("--install");
  const before = calls().length;
  r = run("--status", "--json");
  assert.equal(r.status, 0, r.stderr);
  s = JSON.parse(r.stdout);
  assert.deepEqual([s.installed, s.state, s.lastResult, s.wrapper], [true, "Ready", "0", cmd]);
  assert.deepEqual(calls().slice(before).map((c) => c[0]), ["/Query"], "status only queries");
  r = run("--status");
  assert.match(r.stdout, /Output Engine \(Task Scheduler\): installed\n {2}task: OutputEngine\n {2}state: Ready/);
});

test("--uninstall ends and deletes the task and removes the wrapper, even when not installed", async () => {
  const { run, calls, cmd, vbs } = await setup();
  run("--install");
  const r = run("--uninstall");
  assert.equal(r.status, 0, r.stderr);
  assert.ok(!fs.existsSync(cmd) && !fs.existsSync(vbs));
  assert.deepEqual(calls().slice(-2), [["/End", "/TN", "OutputEngine"], ["/Delete", "/TN", "OutputEngine", "/F"]]);
  assert.equal(run("--uninstall").status, 0);
  assert.equal(run("--status").status, 3);
});

test("a refused /Create falls back to a hidden launcher in the Startup folder, which --status sees and --uninstall removes", async () => {
  const { run, startup, cmd, svc } = await setup();
  const r = run("--install", { env: { FAKE_SCHTASKS_DENY: "1" } });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Startup folder/);
  const v = fs.readFileSync(startup, "utf8");
  assert.ok(v.includes(`sh.Run """${cmd}""", 0, False`), "quoted path with spaces, hidden, no wait");
  assert.match(v, /CreateObject\("WScript.Shell"\)/);
  assert.ok(fs.existsSync(cmd) && fs.existsSync(path.join(svc, "start-engine.cmd")));
  const st = JSON.parse(run("--status", "--json").stdout);
  assert.equal(st.installed, true);
  assert.equal(st.installed_via, "Startup folder");
  assert.equal(st.listening, false);
  assert.match(run("--status").stdout, /installed_via: Startup folder/);
  assert.equal(run("--status").status, 0);
  const u = run("--uninstall");
  assert.equal(u.status, 0, u.stderr);
  assert.ok(!fs.existsSync(startup) && !fs.existsSync(cmd));
  assert.equal(run("--status").status, 3);
});

test("a non-denied /Create failure still exits 1 with schtasks' error and no fallback", async () => {
  const { run, startup } = await setup();
  const r = run("--install", { env: { FAKE_SCHTASKS_DENY: "other" } });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /schtasks \/Create failed/);
  assert.ok(!fs.existsSync(startup));
});

test("a successful task install removes a stale Startup launcher and --status names Task Scheduler", async () => {
  const { run, startup } = await setup();
  assert.equal(run("--install", { env: { FAKE_SCHTASKS_DENY: "1" } }).status, 0);
  assert.ok(fs.existsSync(startup));
  assert.equal(run("--install").status, 0);
  assert.ok(!fs.existsSync(startup));
  assert.equal(JSON.parse(run("--status", "--json").stdout).installed_via, "Task Scheduler");
});

test("other platforms get a clear message, not a service", async () => {
  const { run, calls } = await setup();
  const r = run("--install", { env: { OE_SERVICE_PLATFORM: "linux" } });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /macOS \(launchd\) and Windows \(Task Scheduler\) only/);
  assert.deepEqual(calls(), []);
});
