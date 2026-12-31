// What `node server.js --status` prints for either login service (launchd.js, win-service.js).
import net from "node:net";

// true when something accepts a TCP connection on 127.0.0.1:<port> within a second
export const portOpen = (port) => new Promise((resolve) => {
  const s = net.connect({ host: "127.0.0.1", port: Number(port) });
  const done = (up) => { s.destroy(); resolve(up); };
  s.once("connect", () => done(true)).once("error", () => done(false)).setTimeout(1000, () => done(false));
});

// status: { service, installed, running, listening, port, ...details }; exit code 0 installed, 3 not
export function printStatus(status, json) {
  if (json) console.log(JSON.stringify(status, null, 2));
  else {
    console.log(`Output Engine (${status.service}): ${status.installed ? "installed" : "not installed"}`);
    for (const [k, v] of Object.entries(status))
      if (!["service", "installed"].includes(k) && v !== undefined && v !== null && v !== "") console.log(`  ${k}: ${v}`);
  }
  return status.installed ? 0 : 3;
}
