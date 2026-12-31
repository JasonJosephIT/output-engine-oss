// Preloaded by `npm test` (--import). Lets the suite run on Windows; does nothing anywhere else.
// 1. Windows cannot start a script by its #! line (spawn EFTYPE): the fakes in test/ are started with node.
// 2. Windows cannot delete a folder that holds an open file (EPERM): a test's clean-up first closes the
//    databases and watchers it left open under that folder.
import childProcess from "node:child_process";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";

if (process.platform === "win32") {
  const TESTS = path.dirname(fileURLToPath(import.meta.url)) + path.sep;
  const isFake = (cmd) => typeof cmd === "string" && /\.m?js$/.test(cmd) && path.resolve(cmd).startsWith(TESTS);
  for (const name of ["spawn", "spawnSync", "execFile", "execFileSync"]) {
    const real = childProcess[name];
    childProcess[name] = (cmd, args, ...rest) => !isFake(cmd) ? real(cmd, args, ...rest)
      : Array.isArray(args) ? real(process.execPath, [cmd, ...args], ...rest) : real(process.execPath, [cmd], args, ...rest);
  }

  const open = new Set(); // { at, close }
  const under = (at, dir) => (path.resolve(at) + path.sep).startsWith(path.resolve(dir) + path.sep);
  // node:sqlite's named import cannot be swapped, so a database is noted at its first exec (the schema)
  const { exec } = DatabaseSync.prototype, noted = new WeakSet();
  DatabaseSync.prototype.exec = function (sql) {
    if (!noted.has(this) && this.location()) {
      noted.add(this);
      open.add({ at: this.location(), close: () => this.close() });
    }
    return exec.call(this, sql);
  };
  const watch = fs.watch;
  fs.watch = (at, ...rest) => {
    const w = watch(at, ...rest);
    open.add({ at: String(at), close: () => w.close() });
    return w;
  };
  const rmSync = fs.rmSync;
  fs.rmSync = (at, opts) => {
    try { return rmSync(at, opts); } catch (e) {
      if (!opts?.recursive || !["EPERM", "EBUSY", "ENOTEMPTY"].includes(e.code)) throw e;
      for (const o of open) if (under(o.at, at)) { open.delete(o); try { o.close(); } catch {} }
      return rmSync(at, { maxRetries: 10, retryDelay: 50, ...opts });
    }
  };
  syncBuiltinESMExports();
}
