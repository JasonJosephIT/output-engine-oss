// Run the engine at login as a launchd user agent: `node server.js --install` / `--uninstall` /
// `--status [--json]`. Returns the process exit code.
import { execFileSync } from "node:child_process";
import { writeFileSync, rmSync, mkdirSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { sleepSync } from "./plugins/output-engine/lib/common.mjs";
import { portOpen, printStatus } from "./service-status.js";

const LABEL = "com.outputengine.engine";
const serverJs = join(dirname(fileURLToPath(import.meta.url)), "server.js");
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const str = (s) => `<string>${esc(s)}</string>`;

function plistXml(env) {
  const log = join(homedir(), "Library/Logs/output-engine.log");
  // Only non-secret settings; keys stay in keys.env and never reach the plist.
  // PATH is carried so `claude` resolves under launchd; DATA_DIR is resolved against the installing shell's cwd.
  const vars = Object.entries({ PATH: env.PATH, OE_PORT: env.OE_PORT, DATA_DIR: env.DATA_DIR && resolve(env.DATA_DIR) })
    .filter(([, v]) => v);
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>${str(LABEL)}
  <key>ProgramArguments</key>
  <array>${str(process.execPath)}${str(serverJs)}</array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>WorkingDirectory</key>${str(dirname(serverJs))}
  <key>StandardOutPath</key>${str(log)}
  <key>StandardErrorPath</key>${str(log)}
${vars.length ? `  <key>EnvironmentVariables</key>
  <dict>${vars.map(([k, v]) => `<key>${k}</key>${str(v)}`).join("")}</dict>
` : ""}</dict>
</plist>
`;
}

export async function launchd(flag, env = process.env, { json = false } = {}) {
  const dir = env.OE_LAUNCH_AGENTS_DIR || join(homedir(), "Library/LaunchAgents");
  const plist = join(dir, `${LABEL}.plist`);
  const launchctl = (...args) => execFileSync(env.OE_LAUNCHCTL || "/bin/launchctl", args, { stdio: ["ignore", "ignore", "pipe"] });
  const domain = `gui/${process.getuid()}`;
  if (flag === "--status") {
    // read-only: launchctl print only describes the job
    let out = "";
    try { out = execFileSync(env.OE_LAUNCHCTL || "/bin/launchctl", ["print", `${domain}/${LABEL}`],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }); } catch {} // not loaded
    const port = Number(env.OE_PORT || 4317);
    return printStatus({ service: "launchd", installed: existsSync(plist), loaded: !!out,
      state: /^\s*state = (.+)$/m.exec(out)?.[1]?.trim() || null, pid: Number(/^\s*pid = (\d+)/m.exec(out)?.[1]) || null,
      plist, port, listening: await portOpen(port) }, json);
  }
  const bootout = () => { try { launchctl("bootout", `${domain}/${LABEL}`); } catch {} }; // not loaded
  if (flag === "--install") {
    mkdirSync(dir, { recursive: true });
    writeFileSync(plist, plistXml(env));
    bootout();
    // A just-booted-out job can still be tearing down, so bootstrap gets one retry.
    try { launchctl("bootstrap", domain, plist); }
    catch {
      sleepSync(500);
      try { launchctl("bootstrap", domain, plist); }
      catch (e) {
        console.error(`launchctl bootstrap failed: ${String(e.stderr || e.message).trim()}`);
        return 1;
      }
    }
    console.log(`Installed ${plist}`);
  } else {
    bootout();
    rmSync(plist, { force: true });
    console.log(`Removed ${plist}`);
  }
  return 0;
}
