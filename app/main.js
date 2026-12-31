// The desktop app's main process: one window, a tray, and every engine call. The engine refuses
// any request with an Origin header, so the renderer never talks to it directly: it asks here
// over IPC and main calls the engine with node:http (which sends no Origin).
import { app, BrowserWindow, ipcMain, Menu, nativeImage, protocol, Tray } from "electron";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath, pathToFileURL } from "node:url";
import { allowed } from "./allow.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
// OE_PORT/OE_TOKEN_FILE point the app at another engine, e.g. a PC's through an SSH tunnel
// (scripts/connect-from-mac.sh): OE_PORT=4318 OE_TOKEN_FILE=~/.config/output-engine/remote-engine-pc-token
const PORT = Number(process.env.OE_PORT || 4317);
if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) {
  console.error(`Output Engine: OE_PORT must be a port number 1-65535, got ${JSON.stringify(process.env.OE_PORT)}`);
  process.exit(2);
}
const TOKEN_FILE = process.env.OE_TOKEN_FILE ||
  path.join(os.homedir(), ".config", "output-engine", "engine-token");
const REMOTE = !!(process.env.OE_PORT || process.env.OE_TOKEN_FILE);

// One line on the terminal each time the engine's state changes, so a dead tunnel or a stale token
// shows up in the log instead of the window just saying "off".
let lastProblem = null;
const diagnose = (problem) => {
  if (problem === lastProblem) return;
  lastProblem = problem;
  if (!problem) return console.log(`Output Engine: engine reachable at 127.0.0.1:${PORT}`);
  const hint = {
    unreachable: REMOTE
      ? `is the SSH tunnel up? Check: lsof -iTCP:${PORT} -sTCP:LISTEN, or rerun scripts/connect-from-mac.sh`
      : "start it with node server.js (or node server.js --install to run it at login)",
    token: `the token in ${TOKEN_FILE} is missing or not this engine's` +
      (REMOTE ? "; rerun scripts/connect-from-mac.sh to fetch it again" : ""),
  }[problem.kind];
  console.error(`Output Engine: engine at 127.0.0.1:${PORT} ${problem.detail}; ${hint}`);
};
const SMOKE = process.env.OE_SMOKE === "1";
const INDEX = path.join(HERE, "renderer", "index.html");
// IPC from anything but our own page (a dropped file, say) is ignored
const fromApp = (e) => e.senderFrame?.url === pathToFileURL(INDEX).href;

// read on every call: the engine may write the token after the app started
const token = () => { try { return fs.readFileSync(TOKEN_FILE, "utf8").trim(); } catch { return ""; } };
const options = (method, p) => ({ host: "127.0.0.1", port: PORT, path: p, method,
  headers: { authorization: `Bearer ${token()}`, "content-type": "application/json" } });

// { status, body }; status 0 when the engine cannot be reached or takes over 10 s
const call = (method, p, body) => new Promise((resolve) => {
  if (!allowed(method, p)) return resolve({ status: 403, body: { error: "not an app route" } });
  const req = http.request(options(method, p), (res) => {
    let raw = "";
    res.setEncoding("utf8").on("data", (c) => { raw += c; }).on("end", () => {
      let parsed = null;
      try { parsed = JSON.parse(raw); } catch {}
      diagnose(res.statusCode === 401 ? { kind: "token", detail: "refused the token (401)" } : null);
      resolve({ status: res.statusCode, body: parsed });
    });
  });
  req.on("error", (e) => {
    diagnose({ kind: "unreachable", detail: `cannot be reached (${e.code || e.message})` });
    resolve({ status: 0, body: null });
  });
  req.setTimeout(10000, () => req.destroy());
  req.end(body === undefined ? undefined : JSON.stringify(body));
});

// Reads an SSE stream; onOpen() once connected, onEvent(event, data) per message, onEnd() when it
// closes or fails.
const sse = (p, onEvent, onEnd, onOpen) => {
  let buf = "";
  const req = http.request(options("GET", p), (res) => {
    if (res.statusCode !== 200) {
      if (res.statusCode === 401) diagnose({ kind: "token", detail: "refused the token (401)" });
      res.resume();
      return;
    }
    onOpen?.();
    res.setEncoding("utf8").on("data", (c) => {
      buf += c;
      let i;
      while ((i = buf.indexOf("\n\n")) >= 0) {
        const msg = buf.slice(0, i);
        buf = buf.slice(i + 2);
        const event = /^event: (.*)$/m.exec(msg)?.[1] || "message";
        const data = msg.split("\n").filter((l) => l.startsWith("data: ")).map((l) => l.slice(6)).join("\n");
        if (data) onEvent(event, data);
      }
    });
  });
  req.on("close", onEnd).on("error", () => {});
  req.end();
  return req;
};

// shut: the user closed the window (it only hides). Its renderer still hears job events, so a hidden
// window's watch and tail are ignored until it shows again and asks again (onShow).
let win, tray, quitting = false, shut = false;
const send = (channel, ...args) => win && !win.isDestroyed() && win.webContents.send(channel, ...args);

const openWindow = () => {
  if (win && !win.isDestroyed()) return win.show();
  win = new BrowserWindow({ width: 1280, height: 820, title: "Output Engine", show: !SMOKE,
    webPreferences: { preload: path.join(HERE, "preload.cjs"), contextIsolation: true,
      nodeIntegration: false, sandbox: true } });
  win.loadFile(INDEX);
  win.webContents.on("did-finish-load", () => { if (engineUp !== null) send("engine", engineUp); });
  // the window only ever shows our page: no navigation, no new windows
  win.webContents.on("will-navigate", (e) => e.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  // closing hides: the tray keeps the app (and its counts) alive, but no Live stream stays open
  win.on("close", (e) => {
    if (quitting) return;
    e.preventDefault();
    shut = true;
    win.hide();
    watch([]);
    tail?.destroy();
    tail = null;
  });
  win.on("show", () => { shut = false; send("shown"); });
};

// a 16pt filled circle with a hole, drawn into a BGRA bitmap: a template icon without an asset file
const trayIcon = () => {
  const size = 32, buf = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const d = Math.hypot(x - 15.5, y - 15.5);
    if (d < 13 && d > 6) buf[(y * size + x) * 4 + 3] = 255;
  }
  const img = nativeImage.createFromBitmap(buf, { width: size, height: size, scaleFactor: 2 });
  img.setTemplateImage(true);
  return img;
};

const updateTray = async () => {
  const inbox = await call("GET", "/api/inbox");
  if (!tray || tray.isDestroyed()) return;
  const up = inbox.status === 200, q = up ? inbox.body.queue : {};
  const review = up ? inbox.body.review.length : 0;
  const running = up ? q.running.length : 0;
  tray.setTitle(up ? `${running ? `▶${running} ` : ""}${review ? `●${review}` : ""}`.trim() : "off");
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: up ? `${running} running` : "Engine not running", enabled: false },
    { label: `${review} ready for review`, enabled: false },
    { type: "separator" },
    { label: q.paused ? "Resume queue" : "Pause queue", enabled: up,
      click: () => setQueue(q.paused ? "resume" : "pause") },
    { label: "Open window", click: openWindow },
    { type: "separator" },
    { label: "Quit app (engine keeps running)", click: () => app.quit() },
  ]));
};

// pause/resume from the tray or the rail: both show the new state at once
const setQueue = async (action) => {
  const r = await call("POST", `/api/queue/${action}`);
  if (r.status === 200) send("queue", r.body);
  updateTray();
  return r;
};

// oe://item/<job>/<file> and oe://report/<job>/<n>: the review's <img>, <video> and report load
// item bytes through here, so the token never reaches the page. A Range header rides along.
protocol.registerSchemesAsPrivileged([{ scheme: "oe",
  privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } }]);
const ROUTES = { item: "items", report: "report" };
const serveOe = (request) => new Promise((resolve) => {
  // our page is a file:// origin (sent as "null"); img and video send none. Anything else is refused.
  const origin = request.headers.get("origin");
  if (origin && origin !== "null" && origin !== "file://") return resolve(new Response("forbidden", { status: 403 }));
  const u = new URL(request.url);
  const [job, name] = u.pathname.slice(1).split("/").map(decodeURIComponent);
  if (!ROUTES[u.host] || !job || !name) return resolve(new Response("not found", { status: 404 }));
  const o = options("GET", `/api/jobs/${encodeURIComponent(job)}/${ROUTES[u.host]}/${encodeURIComponent(name)}`);
  const range = request.headers.get("range");
  if (range) o.headers.range = range;
  const req = http.request(o, (res) => {
    const headers = Object.fromEntries(["content-type", "content-length", "content-range", "accept-ranges"]
      .filter((k) => res.headers[k]).map((k) => [k, res.headers[k]]));
    const empty = [204, 304].includes(res.statusCode) || res.statusCode < 200;
    // the page fetches reports and text items, so its own origin may read them
    if (origin) headers["access-control-allow-origin"] = origin;
    resolve(new Response(empty ? null : Readable.toWeb(res), { status: res.statusCode, headers }));
  });
  req.on("error", () => resolve(new Response("engine not running", { status: 502 })));
  req.end();
});

// The board's live feed: one /api/events stream, reopened when the engine comes back. The window
// hears "engine" true/false as the stream opens and drops, so it can refetch or say it is down.
let engineUp = null; // re-sent to a reloaded page, which missed the stream opening
const watchEvents = () => {
  let timer;
  sse("/api/events", (_e, data) => {
    try { send("event", JSON.parse(data)); } catch {}
    clearTimeout(timer);
    timer = setTimeout(updateTray, 300);
  }, () => {
    send("engine", (engineUp = false));
    if (!quitting) setTimeout(watchEvents, 3000);
  }, () => { send("engine", (engineUp = true)); updateTray(); });
};

// One agent tail at a time: the job panel that is open.
let tail = null;
ipcMain.handle("engine", (e, method, p, body) => {
  if (!fromApp(e)) return { status: 403, body: { error: "not the app window" } };
  const queue = method === "POST" && /^\/api\/queue\/(pause|resume)$/.exec(p);
  return queue ? setQueue(queue[1]) : call(method, p, body);
});
ipcMain.on("tail", (e, id) => {
  if (!fromApp(e) || (id && shut)) return;
  tail?.destroy();
  tail = id ? sse(`/api/jobs/${encodeURIComponent(id)}/stream`, (event, data) => send("tail", id, event, data),
    () => {}) : null;
});

// Live's cards: one stream per running job shown, closed when its card goes (watch([]) on leaving)
const live = new Map();
const watch = (ids) => {
  for (const [id, req] of live) if (!ids.includes(id)) { req.destroy(); live.delete(id); }
  for (const id of ids) if (typeof id === "string" && !live.has(id)) {
    const req = sse(`/api/jobs/${encodeURIComponent(id)}/stream`, (event, data) => send("live", id, event, data),
      () => { if (live.get(id) === req) live.delete(id); });
    live.set(id, req);
  }
};
ipcMain.on("watch", (e, ids) => { if (fromApp(e) && Array.isArray(ids) && !(ids.length && shut)) watch(ids); });

// a second launch only shows the first one's window
if (!SMOKE && !app.requestSingleInstanceLock()) {
  process.stderr.write("Output Engine app is already running; quit the local window before connecting to a remote engine.\n");
  app.quit();
}
else {
  app.on("second-instance", openWindow);
  app.on("before-quit", () => { quitting = true; });
  app.on("window-all-closed", () => {});
  app.on("activate", openWindow);

  app.whenReady().then(() => {
    // first launch of the packaged app only: start at login, and leave the user's later choice
    // alone (a dev `npm start` would register the bare Electron binary)
    const marker = path.join(app.getPath("userData"), "login-item-set");
    if (app.isPackaged && !SMOKE && !fs.existsSync(marker)) {
      app.setLoginItemSettings({ openAtLogin: true });
      fs.writeFileSync(marker, "");
    }
    protocol.handle("oe", serveOe);
    tray = new Tray(trayIcon());
    tray.setToolTip("Output Engine");
    updateTray();
    setInterval(updateTray, 30000);
    openWindow();
    watchEvents();
    if (SMOKE) smoke();
  });
}

// runs the test's script (OE_SMOKE_SCRIPT) in the window, prints SMOKE <its result>, and quits
const smoke = async () => {
  if (win.webContents.isLoading()) await new Promise((r) => win.webContents.once("did-finish-load", r));
  const result = await Promise.race([
    win.webContents.executeJavaScript(fs.readFileSync(process.env.OE_SMOKE_SCRIPT, "utf8")),
    new Promise((r) => setTimeout(r, 30000, "FAIL timed out")),
  ]).catch((e) => `FAIL ${e.message}`);
  console.log(`SMOKE ${result}`);
  quitting = true;
  app.exit(String(result).startsWith("OK") ? 0 : 1);
};
