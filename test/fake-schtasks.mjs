// A fake schtasks.exe for win-service tests (OE_SCHTASKS=<this file>): logs each call's args as one
// JSON line to FAKE_SCHTASKS_LOG and keeps the one task's existence as a file in FAKE_SCHTASKS_STATE.
// FAKE_SCHTASKS_DENY=1 makes /Create fail as a non-elevated create can. It never touches Task Scheduler.
import fs from "node:fs";
import path from "node:path";
const args = process.argv.slice(2);
fs.appendFileSync(process.env.FAKE_SCHTASKS_LOG, JSON.stringify(args) + "\n");
const tn = args[args.indexOf("/TN") + 1];
const state = path.join(process.env.FAKE_SCHTASKS_STATE, `${tn}.json`);
const gone = () => { process.stderr.write(`ERROR: The system cannot find the file specified.\n`); process.exit(1); };
switch (args[0]) {
  case "/Create":
    if (process.env.FAKE_SCHTASKS_DENY === "other") { process.stderr.write("ERROR: Invalid syntax.\n"); process.exit(1); }
    if (process.env.FAKE_SCHTASKS_DENY === "1") { process.stderr.write("ERROR: Access is denied.\n"); process.exit(1); }
    fs.writeFileSync(state, JSON.stringify({ tr: args[args.indexOf("/TR") + 1] }));
    console.log(`SUCCESS: The scheduled task "${tn}" has successfully been created.`);
    break;
  case "/Run": if (!fs.existsSync(state)) gone(); console.log("SUCCESS: Attempted to run."); break;
  case "/End": if (!fs.existsSync(state)) gone(); console.log("SUCCESS: terminated."); break;
  case "/Delete": if (!fs.existsSync(state)) gone(); fs.rmSync(state); console.log("SUCCESS: deleted."); break;
  case "/Query": {
    if (!fs.existsSync(state)) gone();
    const { tr } = JSON.parse(fs.readFileSync(state, "utf8"));
    console.log(`\r\nFolder: \\\r\nHostName:                             DESKTOP\r\nTaskName:                             \\${tn}\r\n` +
      `Next Run Time:                        N/A\r\nStatus:                               Ready\r\n` +
      `Last Run Time:                        12/11/2026 9:00:00 AM\r\nLast Result:                          0\r\nTask To Run:                          ${tr}\r\n`);
    break;
  }
  default: process.stderr.write(`fake schtasks: unknown ${args[0]}\n`); process.exit(9);
}
