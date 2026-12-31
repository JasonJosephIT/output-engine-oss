// A minimal headless-browser driver over the DevTools protocol (Node 22 built-ins only). It finds
// Edge / Chrome / Chromium, launches it headless with a throwaway profile, loads pages, and always
// kills the browser and deletes the profile. No login, no saved cookies.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const win = process.platform === 'win32';
const CANDIDATES = {
  win32: ['Microsoft/Edge/Application/msedge.exe', 'Google/Chrome/Application/chrome.exe', 'Chromium/Application/chrome.exe']
    .flatMap((p) => [process.env['ProgramFiles(x86)'], process.env.ProgramFiles, process.env.LOCALAPPDATA]
      .filter(Boolean).map((root) => path.join(root, p))),
  darwin: ['/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Chromium.app/Contents/MacOS/Chromium'],
  linux: ['/usr/bin/microsoft-edge', '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'],
}[process.platform] ?? [];
const NAMES = ['msedge', 'microsoft-edge', 'google-chrome', 'chrome', 'chromium', 'chromium-browser'];

// OE_BROWSER wins and must exist; else the usual install paths; else a PATH name. null = none found.
export function findBrowser() {
  const given = process.env.OE_BROWSER;
  if (given) {
    if (!fs.existsSync(given)) throw new Error(`OE_BROWSER does not exist: ${given}`);
    return given;
  }
  const hit = CANDIDATES.find((p) => fs.existsSync(p));
  if (hit) return hit;
  for (const dir of (process.env.PATH || '').split(path.delimiter).filter(Boolean)) {
    for (const n of NAMES) {
      const p = path.join(dir, win ? `${n}.exe` : n);
      if (fs.existsSync(p)) return p;
    }
  }
  return null;
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// -> { goto(url, readyExpr, timeoutMs) -> outerHTML, close() }. readyExpr is a JS expression run in the
// page; goto returns the HTML once it is truthy, or after timeoutMs with whatever loaded.
export async function openBrowser(exe = findBrowser()) {
  if (!exe) throw new Error('no Edge, Chrome or Chromium found; set OE_BROWSER to its path');
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'oe-cdp-'));
  const child = spawn(exe, [
    '--headless=new', `--user-data-dir=${profile}`, '--remote-debugging-port=0', '--no-first-run',
    '--no-default-browser-check', '--window-size=1400,1000', '--disable-blink-features=AutomationControlled', 'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe'] });
  let ws;
  const close = async () => {
    try { ws?.close(); } catch {}
    // On Windows kill() ends only the main process; its helpers keep the profile locked.
    if (win && child.pid) spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    child.kill();
    await wait(500);
    try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); } catch {}
  };
  try {
    const wsUrl = await new Promise((resolve, reject) => {
      let log = '';
      const t = setTimeout(() => reject(new Error('the browser did not report a DevTools address')), 20_000);
      child.on('error', (e) => { clearTimeout(t); reject(e); });
      child.on('exit', () => { clearTimeout(t); reject(new Error('the browser exited before it was ready')); });
      child.stderr.on('data', (d) => {
        log += d;
        const m = log.match(/DevTools listening on (ws:\/\/\S+)/);
        if (m) { clearTimeout(t); resolve(m[1]); }
      });
    });
    const targets = await (await fetch(`http://127.0.0.1:${new URL(wsUrl).port}/json`)).json();
    ws = new WebSocket(targets.find((t) => t.type === 'page').webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = () => reject(new Error('DevTools connection failed')); });
    let id = 0;
    const pending = new Map();
    ws.onmessage = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id) { pending.get(m.id)?.resolve(m.result ?? m.error); pending.delete(m.id); }
    };
    // A crashed browser or a stuck call must fail, not hang: the caller's finally then cleans up.
    ws.onclose = () => { for (const p of pending.values()) p.reject(new Error('the browser closed the DevTools connection')); pending.clear(); };
    const send = (method, params = {}) => new Promise((resolve, reject) => {
      const n = ++id;
      const t = setTimeout(() => { pending.delete(n); reject(new Error(`the browser did not answer ${method} within 30 s`)); }, 30_000);
      pending.set(n, { resolve: (v) => { clearTimeout(t); resolve(v); }, reject: (e) => { clearTimeout(t); reject(e); } });
      ws.send(JSON.stringify({ id: n, method, params }));
    });
    const evalIn = async (expression) => (await send('Runtime.evaluate', { expression, returnByValue: true }))?.result?.value;
    return {
      exe,
      close,
      async goto(url, readyExpr, timeoutMs = 45_000) {
        await send('Page.navigate', { url: 'about:blank' }); // so the last page cannot look ready
        await send('Page.navigate', { url });
        for (const end = Date.now() + timeoutMs; Date.now() < end;) {
          await wait(1000);
          if (await evalIn(`(() => { try { return Boolean(${readyExpr}); } catch { return false; } })()`)) break;
        }
        return String(await evalIn('document.documentElement.outerHTML') ?? '');
      },
    };
  } catch (e) {
    await close();
    throw e;
  }
}
