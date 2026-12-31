import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, realpathSync, writeFileSync, readFileSync, existsSync, chmodSync } from "node:fs";
import { tmpdir, homedir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const serverJs = join(root, "server.js");
const plistName = "com.outputengine.engine.plist";

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "oe-launchd-"));
  const agents = join(dir, "LaunchAgents");
  const log = join(dir, "launchctl.log");
  const fake = join(dir, "launchctl");
  // Records each call's args as one line; bootout fails like launchctl does when the job isn't loaded.
  // FAIL_BOOTSTRAP=n makes the first n bootstraps fail with a message on stderr.
  writeFileSync(fake, `#!/bin/sh
echo "$*" >> "${log}"
[ "$1" = bootout ] && [ ! -f "${dir}/loaded" ] && exit 3
if [ "$1" = bootstrap ]; then
  n=$(cat "${dir}/fails" 2>/dev/null || echo 0)
  if [ "$n" -lt "\${FAIL_BOOTSTRAP:-0}" ]; then echo $((n+1)) > "${dir}/fails"; echo "Bootstrap failed: 5: Input/output error" >&2; exit 5; fi
  touch "${dir}/loaded"
fi
exit 0
`);
  chmodSync(fake, 0o755);
  const env = { PATH: process.env.PATH, HOME: process.env.HOME, OE_LAUNCH_AGENTS_DIR: agents, OE_LAUNCHCTL: fake,
    OE_SERVICE_PLATFORM: "darwin" };
  const run = (flag, extra = {}, opts = {}) => execFileSync(process.execPath, [serverJs, flag], {
    ...opts,
    env: { ...env, ...extra },
    timeout: 10000,
  });
  const calls = () => readFileSync(log, "utf8").trim().split("\n");
  return { dir, env, agents, plist: join(agents, plistName), run, calls };
}

const uid = process.getuid();

test("--install writes a KeepAlive plist with no keys and boots it out then in", () => {
  const { plist, run, calls } = setup();
  run("--install", { OE_PORT: "4999", DATA_DIR: "/tmp/a&b", OPENROUTER_API_KEY: "fk-or-secret", RUNPOD_API_KEY: "rp-secret" });
  const xml = readFileSync(plist, "utf8");
  assert.match(xml, /<key>Label<\/key>\s*<string>com\.outputengine\.engine<\/string>/);
  assert.match(xml, new RegExp(`<key>ProgramArguments</key>\\s*<array>\\s*<string>${process.execPath}</string>\\s*<string>${serverJs}</string>\\s*</array>`));
  assert.match(xml, /<key>RunAtLoad<\/key>\s*<true\/>/);
  assert.match(xml, /<key>KeepAlive<\/key>\s*<true\/>/);
  assert.match(xml, new RegExp(`<key>WorkingDirectory</key>\\s*<string>${root}</string>`));
  const logPath = join(homedir(), "Library/Logs/output-engine.log");
  assert.match(xml, new RegExp(`<key>StandardOutPath</key>\\s*<string>${logPath}</string>`));
  assert.match(xml, new RegExp(`<key>StandardErrorPath</key>\\s*<string>${logPath}</string>`));
  assert.match(xml, /<key>OE_PORT<\/key>\s*<string>4999<\/string>/);
  assert.match(xml, /<key>DATA_DIR<\/key>\s*<string>\/tmp\/a&amp;b<\/string>/);
  assert.doesNotMatch(xml, /secret|API_KEY/);
  assert.ok(xml.includes(`<key>PATH</key><string>${process.env.PATH}</string>`), "PATH carried so claude resolves");
  assert.deepEqual(calls(), [
    `bootout gui/${uid}/com.outputengine.engine`,
    `bootstrap gui/${uid} ${plist}`,
  ]);
});

test("--install twice is safe and leaves one loaded plist", () => {
  const { plist, run, calls } = setup();
  run("--install");
  run("--install");
  assert.ok(existsSync(plist));
  assert.doesNotMatch(readFileSync(plist, "utf8"), /OE_PORT|DATA_DIR/);
  assert.deepEqual(calls(), [
    `bootout gui/${uid}/com.outputengine.engine`,
    `bootstrap gui/${uid} ${plist}`,
    `bootout gui/${uid}/com.outputengine.engine`,
    `bootstrap gui/${uid} ${plist}`,
  ]);
});

test("--uninstall boots the job out and removes the plist, even when not loaded", () => {
  const { plist, run, calls } = setup();
  run("--install");
  run("--uninstall");
  assert.ok(!existsSync(plist));
  assert.equal(calls().at(-1), `bootout gui/${uid}/com.outputengine.engine`);
  run("--uninstall");
});

test("a relative DATA_DIR is resolved against the installing shell's cwd", () => {
  const { dir, plist, run } = setup();
  run("--install", { DATA_DIR: "data" }, { cwd: dir });
  assert.match(readFileSync(plist, "utf8"), new RegExp(`<key>DATA_DIR</key>\\s*<string>${join(realpathSync(dir), "data")}</string>`));
});

test("a failed bootstrap is retried once", () => {
  const { plist, run, calls } = setup();
  run("--install", { FAIL_BOOTSTRAP: "1" });
  assert.deepEqual(calls().filter((c) => c.startsWith("bootstrap")), [`bootstrap gui/${uid} ${plist}`, `bootstrap gui/${uid} ${plist}`]);
});

test("a bootstrap that keeps failing prints launchctl's error and exits non-zero", () => {
  const { env } = setup();
  const r = spawnSync(process.execPath, [serverJs, "--install"], { env: { ...env, FAIL_BOOTSTRAP: "2" }, encoding: "utf8" });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /Bootstrap failed: 5: Input\/output error/);
  assert.doesNotMatch(r.stderr, /at .*\.js:\d+/);
});
