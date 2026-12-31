#!/usr/bin/env node
// frames.mjs — capture an HTML page's frames to images with headless Edge/Chrome over the DevTools
// protocol (Node 22+ built-ins only; no npm dependencies). Serves --root on 127.0.0.1 so the page
// and any iframe it loads are same-origin. The page must expose window.__ready (truthy or a
// Promise) and, to be driven by time, window.renderAt(tSeconds) (pure: same t, same frame).
//
//   node _tools/frames.mjs --root <dir> --html <page.html> --out <frameDir> --width 1080 --height 1920 \
//        --fps 30 --duration 20.8 [--start 0] [--format jpeg|png] [--quality 92] [--browser <exe>]
//
// Omit --duration to capture one still at --start (0). Prints JSON; exit 1 on any error, 2 when no
// browser is found. Override the browser with --browser or OE_BROWSER.
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const HELP = `frames.mjs — capture HTML frames with headless Edge/Chrome (DevTools protocol, no npm deps)

  node _tools/frames.mjs --root <dir> --html <page.html> --out <frameDir> --width <px> --height <px>
       [--fps 30] [--duration <s>] [--start 0] [--format jpeg|png] [--quality 92] [--browser <exe>]

  --root      folder served at http://127.0.0.1:<port>/ (paths inside the page are relative to it)
  --html      page file relative to --root
  --out       frame folder (frame_00000.jpg ...); created if missing
  --duration  seconds to capture at --fps; omit for one still at --start
  The page exposes window.__ready (truthy or Promise) and window.renderAt(t) for timed frames.
  Prints JSON. Exit 1 on error, 2 when no browser is found.`;

const MIME = {
  ".html": "text/html; charset=utf-8", ".htm": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json",
  ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp",
  ".gif": "image/gif", ".woff": "font/woff", ".woff2": "font/woff2", ".ttf": "font/ttf", ".otf": "font/otf",
  ".mp4": "video/mp4", ".webm": "video/webm", ".mp3": "audio/mpeg", ".wav": "audio/wav", ".ico": "image/x-icon",
};

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--help" || a === "-h") out.help = true;
    else if (a.startsWith("--")) {
      const k = a.slice(2);
      const v = argv[i + 1] !== undefined && !argv[i + 1].startsWith("--") ? argv[++i] : "true";
      out[k] = v;
    } else out._.push(a);
  }
  return out;
}

function fail(msg, code = 1) {
  console.error(`frames.mjs: ${msg}`);
  process.exit(code);
}

function findBrowser(given) {
  const win = process.platform === "win32";
  const want = given || process.env.OE_BROWSER;
  if (want) {
    if (!fs.existsSync(want)) fail(`browser not found: ${want}`, 2);
    return want;
  }
  const candidates = win
    ? ["Microsoft/Edge/Application/msedge.exe", "Google/Chrome/Application/chrome.exe", "Chromium/Application/chrome.exe"]
        .flatMap((p) => [process.env["ProgramFiles(x86)"], process.env.ProgramFiles, process.env.LOCALAPPDATA].filter(Boolean).map((r) => path.join(r, p)))
    : process.platform === "darwin"
      ? ["/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Chromium.app/Contents/MacOS/Chromium"]
      : ["/usr/bin/microsoft-edge", "/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"];
  const hit = candidates.find((p) => fs.existsSync(p));
  if (hit) return hit;
  const names = win ? ["msedge.exe", "chrome.exe", "chromium.exe"] : ["msedge", "microsoft-edge", "google-chrome", "chrome", "chromium"];
  for (const dir of (process.env.PATH || "").split(path.delimiter).filter(Boolean)) {
    for (const n of names) {
      const p = path.join(dir, n);
      if (fs.existsSync(p)) return p;
    }
  }
  return null;
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function serve(root) {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      try {
        const urlPath = decodeURIComponent(new URL(req.url, "http://127.0.0.1").pathname);
        const file = path.resolve(root, "." + urlPath);
        const rel = path.relative(root, file);
        if (rel.startsWith("..") || path.isAbsolute(rel)) { res.writeHead(403); return res.end("forbidden"); }
        fs.readFile(file, (err, data) => {
          if (err) { res.writeHead(404); return res.end("not found"); }
          res.writeHead(200, { "content-type": MIME[path.extname(file).toLowerCase()] || "application/octet-stream", "cache-control": "no-store" });
          res.end(data);
        });
      } catch (e) { res.writeHead(500); res.end(String(e)); }
    });
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => resolve({ server, port: server.address().port }));
  });
}

async function openBrowser(exe, width, height) {
  const win = process.platform === "win32";
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "oe-frames-"));
  const child = spawn(exe, [
    "--headless=new", `--user-data-dir=${profile}`, "--remote-debugging-port=0", "--no-first-run",
    "--no-default-browser-check", `--window-size=${width},${height}`, "--hide-scrollbars",
    "--force-device-scale-factor=1", "--disable-background-timer-throttling",
    "--disable-renderer-backgrounding", "--autoplay-policy=no-user-gesture-required", "about:blank",
  ], { stdio: ["ignore", "ignore", "pipe"] });
  let ws;
  const close = async () => {
    try { ws && ws.close(); } catch {}
    if (win && child.pid) spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" });
    try { child.kill(); } catch {}
    await wait(400);
    try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); } catch {}
  };
  try {
    const wsUrl = await new Promise((resolve, reject) => {
      let log = "";
      const t = setTimeout(() => reject(new Error("the browser did not report a DevTools address")), 20000);
      child.on("error", (e) => { clearTimeout(t); reject(e); });
      child.on("exit", () => { clearTimeout(t); reject(new Error("the browser exited before it was ready")); });
      child.stderr.on("data", (d) => {
        log += d;
        const m = log.match(/DevTools listening on (ws:\/\/\S+)/);
        if (m) { clearTimeout(t); resolve(m[1]); }
      });
    });
    const port = new URL(wsUrl).port;
    const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
    const page = targets.find((t) => t.type === "page");
    if (!page) throw new Error("no page target in the browser");
    ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = () => reject(new Error("DevTools connection failed")); });
    let id = 0;
    const pending = new Map();
    ws.onmessage = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id) { const p = pending.get(m.id); if (p) { pending.delete(m.id); m.error ? p.reject(new Error(`${m.error.message || "DevTools error"}`)) : p.resolve(m.result ?? m.error); } }
    };
    ws.onclose = () => { for (const p of pending.values()) p.reject(new Error("the browser closed the DevTools connection")); pending.clear(); };
    const send = (method, params = {}, timeoutMs = 120000) => new Promise((resolve, reject) => {
      const n = ++id;
      const t = setTimeout(() => { pending.delete(n); reject(new Error(`the browser did not answer ${method} within ${Math.round(timeoutMs / 1000)} s`)); }, timeoutMs);
      pending.set(n, { resolve: (v) => { clearTimeout(t); resolve(v); }, reject: (e) => { clearTimeout(t); reject(e); } });
      ws.send(JSON.stringify({ id: n, method, params }));
    });
    const evaluate = async (expression) => {
      const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
      if (r && r.exceptionDetails) {
        const ex = r.exceptionDetails;
        throw new Error(`page error: ${ex.exception?.description || ex.text || "evaluation failed"}`);
      }
      return r?.result?.value;
    };
    return { send, evaluate, close };
  } catch (e) {
    await close();
    throw e;
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) { console.log(HELP); return; }
  const root = path.resolve(args.root || (args.html ? path.dirname(path.resolve(args.html)) : ""));
  if (!args.html || !fs.existsSync(path.join(root, args.html))) fail("--html <page.html> is required and must exist under --root");
  if (!args.out) fail("--out <frameDir> is required");
  const width = Number(args.width || 1080), height = Number(args.height || 1920), fps = Number(args.fps || 30);
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 16 || height < 16) fail("--width and --height must be integers >= 16");
  if (!(fps > 0) || fps > 120) fail("--fps must be > 0 and <= 120");
  const start = Number(args.start || 0);
  const timed = args.duration !== undefined;
  const duration = Number(args.duration || 0);
  if (timed && !(duration > 0)) fail("--duration must be > 0");
  const n = timed ? Math.max(1, Math.round(duration * fps)) : 1;
  const format = args.format === "png" ? "png" : "jpeg";
  const ext = format === "png" ? "png" : "jpg";
  const outDir = path.resolve(args.out);
  fs.mkdirSync(outDir, { recursive: true });
  const exe = findBrowser(args.browser);
  if (!exe) fail("no Edge, Chrome or Chromium found; pass --browser <exe> or set OE_BROWSER", 2);

  const { server, port } = await serve(root);
  let browser;
  try {
    browser = await openBrowser(exe, width, height);
    await browser.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
    await browser.send("Page.navigate", { url: `http://127.0.0.1:${port}/${args.html.split(path.sep).join("/")}` });
    // wait for the page's own readiness signal (fonts, images, iframe)
    const ready = await browser.evaluate(`(async () => {
      const end = Date.now() + 90000;
      while (!("__ready" in window) && Date.now() < end) await new Promise(r => setTimeout(r, 100));
      if (!("__ready" in window)) return "no __ready";
      await window.__ready;
      return "ok";
    })()`);
    if (ready !== "ok") throw new Error('the page must expose window.__ready (returned "' + ready + '")');
    const screenshot = async (file) => {
      const r = await browser.send("Page.captureScreenshot", {
        format, ...(format === "jpeg" ? { quality: Number(args.quality || 92) } : {}),
        clip: { x: 0, y: 0, width, height, scale: 1 }, captureBeyondViewport: false, fromSurface: true,
      });
      fs.writeFileSync(file, Buffer.from(r.data, "base64"));
    };
    for (let i = 0; i < n; i++) {
      const t = timed ? start + i / fps : start;
      // renderAt is optional for a single still; timed frames call it for every frame
      await browser.evaluate(`(async () => {
        if (typeof window.renderAt === "function") await window.renderAt(${t});
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r())));
        return true;
      })()`);
      await screenshot(path.join(outDir, `frame_${String(i).padStart(5, "0")}.${ext}`));
      if (i % 30 === 29 || i === n - 1) console.error(`frames.mjs: ${i + 1}/${n}`);
    }
    console.log(JSON.stringify({ ok: true, tool: "frames.mjs", html: args.html, root, out: outDir, frames: n, width, height, fps, duration_s: timed ? n / fps : null, format, start }));
  } finally {
    try { browser && await browser.close(); } catch {}
    try { server.close(); server.closeAllConnections && server.closeAllConnections(); } catch {}
  }
}

main().catch((e) => fail(e && e.message ? e.message : String(e)));
