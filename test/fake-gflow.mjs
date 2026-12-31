// A fake `gflow` for readiness tests (OE_GFLOW_BIN=<this file>): answers `doctor --json` by FAKE_GFLOW_DOCTOR
// (ready | signed_out | no_files), refuses to answer when PYTHONUTF8 is not 1 (as the real one crashes on
// Windows cp1252), and refuses every other verb: a readiness check must never generate.
const args = process.argv.slice(2);
if (process.env.PYTHONUTF8 !== "1") { process.stderr.write("UnicodeEncodeError: 'charmap' codec can't encode\n"); process.exit(1); }
if (args[0] !== "doctor" || !args.includes("--json")) { process.stderr.write(`Error: fake gflow refuses ${args.join(" ")}\n`); process.exit(9); }
const mode = process.env.FAKE_GFLOW_DOCTOR || "ready";
const auth = { ready: { files_present: true, wire_read: true }, signed_out: { files_present: true, wire_read: false },
  no_files: { files_present: false, wire_read: false } }[mode];
process.stdout.write(JSON.stringify({ status: mode === "ready" ? "ok" : "warn", version: "0.112.0", auth }) + "\n");
process.exit(mode === "ready" ? 0 : 1);
