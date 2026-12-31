// The renderer's only door to the engine: main makes the calls (see main.js).
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("engine", {
  get: (path) => ipcRenderer.invoke("engine", "GET", path),
  post: (path, body) => ipcRenderer.invoke("engine", "POST", path, body),
  patch: (path, body) => ipcRenderer.invoke("engine", "PATCH", path, body),
  // { id, state, cost } per job change
  onEvents: (cb) => ipcRenderer.on("event", (_e, data) => cb(data)),
  // true when the engine's event stream (re)connects, false when it drops
  onEngine: (cb) => ipcRenderer.on("engine", (_e, up) => cb(up)),
  // { paused, running, queued } after a pause or resume from the tray or the window
  onQueue: (cb) => ipcRenderer.on("queue", (_e, q) => cb(q)),
  // the open job's agent stream: tail(id) starts it, tail(null) ends it
  tail: (id) => ipcRenderer.send("tail", id),
  onTail: (cb) => ipcRenderer.on("tail", (_e, id, event, data) => cb(id, event, data)),
  // Live's cards: watch(ids) keeps one stream open per id, onLive hears them all
  watch: (ids) => ipcRenderer.send("watch", ids),
  onLive: (cb) => ipcRenderer.on("live", (_e, id, event, data) => cb(id, event, data)),
  // the window was shown again after a close hid it
  onShow: (cb) => ipcRenderer.on("shown", () => cb()),
});
