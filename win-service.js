// Run the engine at logon on Windows as a Task Scheduler task: `node server.js --install` /
// `--uninstall` / `--status [--json]`. The Windows twin of launchd.js; returns the process exit code.
//
// The task runs wscript.exe on start-engine.vbs, which starts start-engine.cmd with no window; the
// .cmd sets the non-secret settings and runs node server.js, appending to engine.log. Keys stay in
// keys.env and never reach either file.
//
// Without admin rights schtasks /Create is refused ("Access is denied"); --install then falls back to
// OutputEngine.vbs in the per-user Startup folder, which runs start-engine.cmd hidden at logon.
// OE_WIN_STARTUP_DIR moves that folder (default %APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup).
// OE_WIN_SERVICE_DIR moves the wrapper files and the log (default ~/.config/output-engine).
// OE_SCHTASKS replaces schtasks.exe; a .mjs/.js path runs under this Node (the tests' fake).
import { execFileSync, spawn } from "node:child_process";
import { writeFileSync, rmSync, mkdirSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { portOpen, printStatus } from "./service-status.js";

export const TASK = "OutputEngine";
export const STARTUP_FILE = "OutputEngine.vbs";
const serverJs = join(dirname(fileURLToPath(import.meta.url)), "server.js");

// A value inside `set "K=V"` or a quoted path in a .cmd: % would expand, and " cannot be quoted at all.
const cmdQuote = (s) => {
  if (/["\r\n]/.test(s)) throw new Error(`cannot put ${JSON.stringify(s)} in a .cmd file`);
  return String(s).replace(/%/g, "%%");
};

export function wrapperFiles(env, dir) {
  const log = join(dir, "engine.log");
  const cmdPath = join(dir, "start-engine.cmd"), vbsPath = join(dir, "start-engine.vbs");
  // Only non-secret settings; DATA_DIR is resolved against the installing shell's cwd.
  const vars = Object.entries({ OE_PORT: env.OE_PORT, DATA_DIR: env.DATA_DIR && resolve(env.DATA_DIR) }).filter(([, v]) => v);
  const cmd = [
    "@echo off",
    "rem Output Engine at logon (written by node server.js --install). No keys here: they stay in keys.env.",
    "setlocal",
    ...vars.map(([k, v]) => `set "${k}=${cmdQuote(v)}"`),
    `cd /d "${cmdQuote(dirname(serverJs))}"`,
    `"${cmdQuote(process.execPath)}" --no-warnings=ExperimentalWarning "${cmdQuote(serverJs)}" >> "${cmdQuote(log)}" 2>&1`,
    "",
  ].join("\r\n");
  // window style 0: hidden; False: wscript returns at once and the engine keeps running
  const vbs = [
    "' Starts start-engine.cmd with no console window (written by node server.js --install).",
    'Set sh = CreateObject("WScript.Shell")',
    `sh.Run """${cmdPath.replace(/"/g, '""')}""", 0, False`,
    "",
  ].join("\r\n");
  return { cmdPath, vbsPath, log, cmd, vbs };
}

// the Startup-folder launcher: runs start-engine.cmd with no window, no wrapper vbs in between
export const startupVbs = (cmdPath) => [
  "' Starts the Output Engine at logon with no console window (written by node server.js --install).",
  'Set sh = CreateObject("WScript.Shell")',
  `sh.Run """${cmdPath.replace(/"/g, '""')}""", 0, False`,
  "",
].join("\r\n");
const startupDir = (env) => env.OE_WIN_STARTUP_DIR ||
  join(env.APPDATA || join(homedir(), "AppData", "Roaming"), "Microsoft", "Windows", "Start Menu", "Programs", "Startup");

const runner = (env) => {
  const bin = env.OE_SCHTASKS || "schtasks.exe";
  return /\.(mjs|js)$/i.test(bin)
    ? (args) => execFileSync(process.execPath, [bin, ...args], { encoding: "utf8", env, stdio: ["ignore", "pipe", "pipe"] })
    : (args) => execFileSync(bin, args, { encoding: "utf8", env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
};
const errText = (e) => String(e.stderr || e.stdout || e.message).trim();

// "Key:   value" lines from schtasks /Query /FO LIST /V
const parseList = (out) => Object.fromEntries(out.split(/\r?\n/)
  .map((l) => /^([^:]+?):\s+(.*)$/.exec(l)).filter(Boolean).map((m) => [m[1].trim(), m[2].trim()]));

export async function winService(flag, env = process.env, { json = false } = {}) {
  const dir = env.OE_WIN_SERVICE_DIR || join(homedir(), ".config", "output-engine");
  const files = wrapperFiles(env, dir);
  const schtasks = runner(env);
  const startupPath = join(startupDir(env), STARTUP_FILE);
  const user = env.USERNAME ? (env.USERDOMAIN ? `${env.USERDOMAIN}\\${env.USERNAME}` : env.USERNAME) : null;

  if (flag === "--status") {
    let info = null;
    try { info = parseList(schtasks(["/Query", "/TN", TASK, "/FO", "LIST", "/V"])); } catch {} // no such task
    const port = Number(env.OE_PORT || 4317);
    const viaStartup = !info && existsSync(startupPath);
    return printStatus({ service: "Task Scheduler", installed: !!info || viaStartup, task: TASK,
      state: info?.Status || null, lastRun: info?.["Last Run Time"] || null, lastResult: info?.["Last Result"] || null,
      wrapper: existsSync(files.cmdPath) ? files.cmdPath : null, log: files.log, port, listening: await portOpen(port),
      installed_via: info ? "Task Scheduler" : viaStartup ? "Startup folder" : null,
      startup_file: viaStartup ? startupPath : null }, json);
  }

  if (flag === "--install") {
    mkdirSync(dir, { recursive: true });
    writeFileSync(files.cmdPath, files.cmd);
    writeFileSync(files.vbsPath, files.vbs);
    // schtasks wants the inner quotes as \" — Node's Windows argument quoting writes exactly that
    const tr = `wscript.exe //B //Nologo "${files.vbsPath}"`;
    const args = ["/Create", "/TN", TASK, "/TR", tr, "/SC", "ONLOGON", "/RL", "LIMITED", "/F"];
    // /IT with the signed-in user: runs in their session at their logon, no stored password
    if (user) args.push("/RU", user, "/IT");
    try { schtasks(args); } catch (e) {
      if (!/denied/i.test(errText(e))) { console.error(`schtasks /Create failed: ${errText(e)}`); return 1; }
      // standard user: log on through the per-user Startup folder instead
      try {
        mkdirSync(dirname(startupPath), { recursive: true });
        writeFileSync(startupPath, startupVbs(files.cmdPath));
      } catch (e2) { console.error(`schtasks /Create was denied and the Startup folder is not writable: ${errText(e2)}`); return 1; }
      console.log(`Task Scheduler refused (Access is denied); installed in the Startup folder instead: ${startupPath}`);
      // start it now unless an engine is already up (and never from a test's OE_WIN_STARTUP_DIR)
      if (!env.OE_WIN_STARTUP_DIR && !(await portOpen(Number(env.OE_PORT || 4317)))) {
        try { spawn("wscript.exe", ["//B", "//Nologo", startupPath], { detached: true, stdio: "ignore", windowsHide: true }).unref(); }
        catch (e3) { console.error(`installed, but could not start it now: ${errText(e3)}`); }
      }
      console.log(`Installed ${STARTUP_FILE} (at logon) -> ${files.cmdPath}; log: ${files.log}`);
      return 0;
    }
    rmSync(startupPath, { force: true }); // the task now does it; avoid a second start
    // start it now as well, as launchd's RunAtLoad does; a failure here only delays it to the next logon
    try { schtasks(["/Run", "/TN", TASK]); } catch (e) { console.error(`installed, but could not start it now: ${errText(e)}`); }
    console.log(`Installed task ${TASK} (at logon) -> ${files.vbsPath}; log: ${files.log}`);
    return 0;
  }

  // --uninstall: end and delete the task (either may already be gone), then the wrapper files
  try { schtasks(["/End", "/TN", TASK]); } catch {}
  try { schtasks(["/Delete", "/TN", TASK, "/F"]); } catch {}
  rmSync(startupPath, { force: true });
  rmSync(files.cmdPath, { force: true });
  rmSync(files.vbsPath, { force: true });
  console.log(`Removed task ${TASK}, ${startupPath} and the wrapper in ${dir}`);
  if (await portOpen(Number(env.OE_PORT || 4317)))
    console.log("An engine is still listening; it stops at sign-out, or end node.exe in Task Manager.");
  return 0;
}
