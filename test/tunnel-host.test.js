// An SSH tunnel from the Mac (-L 127.0.0.1:4318:127.0.0.1:4317) arrives with Host 127.0.0.1:4318:
// /api and /mcp take any loopback port, still behind the bearer token and the Origin refusal.
// Every other host name or address is still refused, and GET / (which carries the token) stays
// pinned to the engine's own port.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createServer, loopbackHost } from "../server.js";

const start = async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "oe-tunnel-"));
  const server = createServer({ dataDir: path.join(root, "data"), orgRoot: path.join(root, "orgs"),
    tokenFile: path.join(root, "config", "engine-token"), keysFile: path.join(root, "keys.env"),
    gflowBin: path.join(root, "no-gflow"), higgsfieldBin: path.join(root, "no-higgsfield"), nodetoolUrl: "http://127.0.0.1:9" });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => new Promise((r) => server.close(r)));
  const port = server.address().port;
  const token = fs.readFileSync(path.join(root, "config", "engine-token"), "utf8").trim();
  // node:http lets the test set Host and Origin by hand, as a tunnel or an attacker would
  const get = (p, headers = {}) => new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, path: p, method: "GET", headers }, (res) => {
      let raw = "";
      res.setEncoding("utf8").on("data", (c) => { raw += c; }).on("end", () => resolve({ status: res.statusCode, raw }));
    });
    req.on("error", reject).end();
  });
  return { port, get, auth: { authorization: `Bearer ${token}` } };
};

test("loopbackHost takes 127.0.0.1 and localhost on ports 1-65535 and nothing else", () => {
  for (const h of ["127.0.0.1:4318", "localhost:4318", "127.0.0.1:1", "localhost:65535"]) assert.ok(loopbackHost(h), h);
  for (const h of [undefined, "", "127.0.0.1", "localhost", "127.0.0.1:0", "127.0.0.1:04318", "127.0.0.1:65536",
    "127.0.0.1:99999", "evil.example:4317", "127.0.0.1.evil.com:4318", "localhost.evil.com:4318", "203.0.113.5:4317",
    "[::1]:4317", "0.0.0.0:4317", "127.0.0.2:4317", "LOCALHOST:4318 ", "127.0.0.1:4318@evil.com"]) assert.ok(!loopbackHost(h), String(h));
});

test("/api/orgs and /api/readiness answer a tunnelled Host with a valid token and no Origin", async (t) => {
  const { get, auth } = await start(t);
  for (const host of ["127.0.0.1:4318", "localhost:4318"])
    for (const p of ["/api/orgs", "/api/readiness"]) {
      const r = await get(p, { ...auth, host });
      assert.equal(r.status, 200, `${p} via ${host}: ${r.raw}`);
    }
});

test("DNS-rebinding and non-loopback Host headers are still refused with 403", async (t) => {
  const { get, auth } = await start(t);
  for (const host of ["evil.example:4317", "127.0.0.1.evil.com:4318", "203.0.113.5:4317", "127.0.0.1:99999", "localhost"])
    for (const p of ["/api/orgs", "/api/readiness", "/mcp"]) {
      const r = await get(p, { ...auth, host });
      assert.equal(r.status, 403, `${p} via ${host}`);
      assert.match(r.raw, /forbidden host/);
    }
});

test("a cross-origin Origin on engine routes is still refused with 403, tunnelled or not", async (t) => {
  const { port, get, auth } = await start(t);
  for (const host of [`127.0.0.1:${port}`, "127.0.0.1:4318"])
    for (const origin of ["https://evil.example", "http://127.0.0.1:4318", "null"]) {
      const r = await get("/api/orgs", { ...auth, host, origin });
      assert.equal(r.status, 403, `${origin} via ${host}`);
      assert.match(r.raw, /cross-origin/);
    }
});

test("/api/workspaces refuses a browser localhost Origin on GET and POST", async (t) => {
  const { get, port, auth } = await start(t);
  const r = await get("/api/workspaces", { ...auth, host: `127.0.0.1:${port}`, origin: "http://localhost:3000" });
  assert.equal(r.status, 403);
  assert.match(r.raw, /cross-origin/);
  const post = await new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, path: "/api/workspaces", method: "POST",
      headers: { ...auth, origin: "http://127.0.0.1:4317", "content-type": "application/json" } },
      (res) => { res.resume().on("end", () => resolve(res.statusCode)); });
    req.on("error", reject).end("{}");
  });
  assert.equal(post, 403);
});

test("a missing or wrong bearer token is still refused with 401 through the tunnel", async (t) => {
  const { get } = await start(t);
  assert.equal((await get("/api/orgs", { host: "127.0.0.1:4318" })).status, 401);
  assert.equal((await get("/api/readiness", { host: "localhost:4318", authorization: `Bearer ${"0".repeat(64)}` })).status, 401);
});

test("GET / stays pinned to the engine's own port", async (t) => {
  const { port, get } = await start(t);
  for (const host of ["127.0.0.1:4318", "localhost:4318", "evil.example:4317"])
    assert.equal((await get("/", { host })).status, 403, host);
  assert.notEqual((await get("/", { host: `127.0.0.1:${port}` })).status, 403);
});
