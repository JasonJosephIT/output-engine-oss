import { test } from "node:test";
import assert from "node:assert";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { McpClient } from "../mcp.js";
import { createServer } from "../server.js";

// A fake MCP server, written to the temp dir as a script and spawned like a real one.
// It answers initialize, tools/list and tools/call, logs to stderr, and emits noise the
// client must ignore: a server notification and a reply to an id nobody asked for.
const FAKE = `
const fs = require("fs");
if (process.env.MARKER_FILE) fs.writeFileSync(process.env.MARKER_FILE, "spawned");
process.stderr.write("fake mcp server starting\\n");
let buf = "";
const send = (msg) => process.stdout.write(JSON.stringify(msg) + "\\n");
process.stdin.on("data", (chunk) => {
  buf += chunk;
  const lines = buf.split("\\n");
  buf = lines.pop();
  for (const line of lines) {
    if (!line.trim()) continue;
    const msg = JSON.parse(line);
    if (msg.method === "initialize") {
      send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "2025-06-18",
        capabilities: { tools: {} }, serverInfo: { name: "fake", version: "0" } } });
      send({ jsonrpc: "2.0", method: "notifications/message", params: { level: "info", data: "hi" } });
      send({ jsonrpc: "2.0", id: 4242, result: { nobody: "asked" } });
    } else if (msg.method === "notifications/initialized") {
      if (process.env.MARKER_FILE) fs.appendFileSync(process.env.MARKER_FILE, " initialized");
      process.stderr.write("initialized\\n");
    } else if (msg.method === "tools/list") {
      send({ jsonrpc: "2.0", id: msg.id, result: { tools: [
        { name: "echo", description: "Echo the arguments back",
          inputSchema: { type: "object", properties: { text: { type: "string" } } } },
        { name: "boom", description: "Always fails", inputSchema: { type: "object" } },
      ] } });
    } else if (msg.method === "tools/call") {
      const name = msg.params.name, args = msg.params.arguments;
      if (name === "missing")
        send({ jsonrpc: "2.0", id: msg.id, error: { code: -32602, message: "unknown tool: missing" } });
      else if (name === "boom")
        send({ jsonrpc: "2.0", id: msg.id,
          result: { content: [{ type: "text", text: "it blew up" }], isError: true } });
      else if (name === "picture")
        send({ jsonrpc: "2.0", id: msg.id,
          result: { content: [{ type: "image", data: "no text at all" }] } });
      else if (name === "hang") {} // a job that outlives the deadline: no answer, ever
      else if (name === "env")
        send({ jsonrpc: "2.0", id: msg.id,
          result: { content: [{ type: "text", text: String(process.env.FAKE_GREETING) }] } });
      else
        send({ jsonrpc: "2.0", id: msg.id, result: { content: [
          { type: "text", text: "echo " + JSON.stringify(args) },
          { type: "image", data: "not text, ignored" },
        ] } });
    } else {
      send({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "no such method" } });
    }
  }
});
`;

// A server that reads its stdin and never answers anything.
const SILENT = `process.stdin.on("data", () => {}); process.stderr.write("silent and rude\\n");`;

// A server that answers initialize and then dies the moment a tool is called.
const DIES = `
let buf = "";
const send = (m) => process.stdout.write(JSON.stringify(m) + "\\n");
process.stdin.on("data", (chunk) => {
  buf += chunk;
  const lines = buf.split("\\n");
  buf = lines.pop();
  for (const line of lines) {
    if (!line.trim()) continue;
    const msg = JSON.parse(line);
    if (msg.method === "initialize")
      send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "2025-06-18", capabilities: {} } });
    else if (msg.method === "tools/call") process.exit(3);
  }
});
`;

export function fakeServer(t, source = FAKE) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "output-mcp-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "fake-mcp.cjs");
  fs.writeFileSync(file, source);
  return { dir, file, marker: path.join(dir, "spawned.txt") };
}

test("McpClient connects, lists tools, calls one, and closes", async (t) => {
  const { file, marker } = fakeServer(t);
  const client = new McpClient({
    name: "fake", command: process.execPath, args: [file],
    env: { MARKER_FILE: marker, FAKE_GREETING: "hello from env" },
  });
  t.after(() => client.close());

  await client.connect();
  assert.ok(fs.existsSync(marker), "the server was never spawned");

  const tools = await client.listTools();
  assert.equal(fs.readFileSync(marker, "utf8"), "spawned initialized",
    "connect() must send the initialized notification after initialize");
  assert.deepEqual(tools.map((x) => x.name), ["echo", "boom"]);
  assert.equal(tools[0].description, "Echo the arguments back");
  assert.deepEqual(tools[0].inputSchema, { type: "object", properties: { text: { type: "string" } } });

  const ok = await client.callTool("echo", { text: "hi" });
  assert.equal(ok.text, 'echo {"text":"hi"}', "only text content joins into the result");
  assert.equal(ok.isError, false);

  const bad = await client.callTool("boom", {});
  assert.equal(bad.text, "it blew up");
  assert.equal(bad.isError, true);

  // a result with no text block at all still has to say something
  assert.equal((await client.callTool("picture", {})).text, "(1 non-text content blocks)");

  // env reaches the child process
  assert.equal((await client.callTool("env", {})).text, "hello from env");

  client.close();
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(client.child.killed, true, "close() must kill the child");
});

test("McpClient times out when the server never answers", async (t) => {
  const { file } = fakeServer(t, SILENT);
  const client = new McpClient({
    name: "silent", command: process.execPath, args: [file], timeout: 200,
  });
  t.after(() => client.close());

  const err = await client.connect().then(() => null, (e) => e);
  assert.ok(err instanceof Error, "connect() should reject");
  assert.match(err.message, /mcp timeout: initialize/);
});

test("a dying server's stderr is quoted back in the error", async (t) => {
  const { file } = fakeServer(t, SILENT);
  const client = new McpClient({ name: "silent", command: process.execPath, args: [file] });
  t.after(() => client.close());

  const connecting = client.connect().then(() => null, (e) => e);
  // wait for the server to have said its piece, then kill it: the pending call must report both
  while (!client.stderr.includes("silent and rude")) await new Promise((r) => setTimeout(r, 10));
  client.close();

  const err = await connecting;
  assert.ok(err instanceof Error, "connect() should reject when the server dies");
  assert.match(err.message, /exited/);
  assert.match(err.message, /silent and rude/, "the child's stderr belongs in the error");
});

test("a dead server fails the next call at once instead of wedging on the timeout", async (t) => {
  const { file } = fakeServer(t, DIES);
  // the timeout is long on purpose: the rejection must come from the dead child, not from it
  const client = new McpClient({ name: "dies", command: process.execPath, args: [file],
    timeout: 60_000 });
  t.after(() => client.close());
  await client.connect();

  await assert.rejects(() => client.callTool("echo", {}), /exited/, "the dying call rejects");
  const started = Date.now();
  await assert.rejects(() => client.callTool("echo", {}), /exited/,
    "and so does every call after it");
  assert.ok(Date.now() - started < 1000,
    `a call to a dead server must not wait for the timeout (waited ${Date.now() - started} ms)`);
});

test("McpClient rejects when the command does not exist", async (t) => {
  const client = new McpClient({ name: "nope", command: "output-no-such-command-7731", args: [] });
  t.after(() => client.close());
  await assert.rejects(() => client.connect());
});

test("McpClient surfaces a JSON-RPC error reply as a rejection", async (t) => {
  const { file } = fakeServer(t);
  const client = new McpClient({ name: "fake", command: process.execPath, args: [file] });
  t.after(() => client.close());
  await client.connect();
  await assert.rejects(() => client.callTool("missing", {}), /unknown tool: missing/);
  // the client is still usable: an error reply must not poison the connection
  assert.equal((await client.callTool("echo", {})).text, "echo {}");
});

// ---- the same client over streamable HTTP --------------------------------

// A fake streamable-HTTP MCP server: every JSON-RPC message is its own POST, the initialize
// reply hands out the session id, and DELETE releases it. What the client sent is recorded.
async function httpServer(t, { sse = false, status = 0, silent = false, notified = 202,
  html = false } = {}) {
  const seen = { requests: [], deleted: null, deletes: 0 };
  const server = http.createServer((req, res) => {
    if (req.method === "DELETE") {
      seen.deleted = req.headers["mcp-session-id"] || "(none)";
      seen.deletes++;
      return void res.writeHead(200).end();
    }
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => {
      if (silent) return; // the rude server: it reads the request and never answers
      const msg = JSON.parse(body);
      seen.requests.push({ method: msg.method, headers: req.headers });
      if (msg.params?.name === "hang") return; // a job that outlives the deadline
      if (status) return void res.writeHead(status).end("the server is unwell");
      if (msg.method === "notifications/initialized") return void res.writeHead(notified).end();
      // the proxy in front of a real server answers 200 with a page, not with JSON
      if (html)
        return void res.writeHead(200, { "content-type": "application/json" })
          .end("<html>502 Bad Gateway</html>");

      let result;
      if (msg.method === "initialize")
        result = { protocolVersion: "2025-06-18", capabilities: { tools: {} } };
      else if (msg.method === "tools/list")
        result = { tools: [{ name: "echo", description: "Echo the text back",
          inputSchema: { type: "object", properties: { text: { type: "string" } } } }] };
      else if (msg.method === "tools/call" && msg.params.name !== "missing")
        result = { content: [{ type: "text", text: "echo " + msg.params.arguments.text }] };
      const reply = JSON.stringify(result
        ? { jsonrpc: "2.0", id: msg.id, result }
        : { jsonrpc: "2.0", id: msg.id,
            error: { code: -32601, message: "no such thing: " + (msg.params?.name || msg.method) } });
      // the session id is handed out once, by initialize
      const head = msg.method === "initialize" ? { "mcp-session-id": "s1" } : {};
      if (sse && msg.method === "tools/call")
        // noise comes first: a heartbeat, a line that is not JSON, and a message for somebody
        // else — the reply is found by id, not by position, and nothing before it may throw
        res.writeHead(200, { ...head, "content-type": "text/event-stream" })
          .end("data:\n\n" + "data: keep-alive\n\n" +
            'event: message\ndata: {"jsonrpc":"2.0","id":4242,"result":{}}\n\n' +
            `event: message\ndata: ${reply}\n\n`);
      else res.writeHead(200, { ...head, "content-type": "application/json" }).end(reply);
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => { server.closeAllConnections(); return new Promise((r) => server.close(r)); });
  return { url: `http://127.0.0.1:${server.address().port}/mcp`, seen };
}

test("McpClient speaks MCP over HTTP and releases the session on close", async (t) => {
  const { url, seen } = await httpServer(t);
  const client = new McpClient({ name: "http", url });
  t.after(() => client.close());

  await client.connect();
  assert.deepEqual(seen.requests.map((r) => r.method), ["initialize", "notifications/initialized"]);
  assert.match(seen.requests[0].headers.accept, /application\/json, text\/event-stream/);
  assert.equal(seen.requests[0].headers["mcp-session-id"], undefined,
    "there is no session before initialize answers");
  assert.equal(seen.requests[1].headers["mcp-session-id"], "s1",
    "every later request carries the session id initialize handed out");

  const tools = await client.listTools();
  assert.deepEqual(tools.map((x) => x.name), ["echo"]);
  assert.equal(tools[0].description, "Echo the text back");

  const ok = await client.callTool("echo", { text: "hi" });
  assert.equal(ok.text, "echo hi");
  assert.equal(ok.isError, false);

  await assert.rejects(() => client.callTool("missing", {}), /mcp error: no such thing: missing/);
  // the client is still usable: an error reply must not poison the session
  assert.equal((await client.callTool("echo", { text: "again" })).text, "echo again");

  client.close();
  for (let i = 0; i < 100 && !seen.deleted; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(seen.deleted, "s1", "close() releases the session with a DELETE");

  // the session is gone now: closing twice must not release it twice
  client.close();
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(seen.deletes, 1, "close() must clear the session it released");
});

test("an HTTP reply may arrive as an event stream", async (t) => {
  const { url } = await httpServer(t, { sse: true });
  const client = new McpClient({ name: "http", url });
  t.after(() => client.close());
  await client.connect();
  assert.equal((await client.callTool("echo", { text: "sse" })).text, "echo sse");
});

test("custom headers ride along on every HTTP request", async (t) => {
  const { url, seen } = await httpServer(t);
  const client = new McpClient({ name: "http", url, headers: { authorization: "Bearer t0k" } });
  t.after(() => client.close());
  await client.connect();
  await client.listTools();
  assert.equal(seen.requests.length, 3);
  for (const r of seen.requests)
    assert.equal(r.headers.authorization, "Bearer t0k", `${r.method} lost the custom header`);
  assert.equal(seen.requests[0].headers["mcp-protocol-version"], undefined,
    "initialize is what negotiates the version");
  for (const r of seen.requests.slice(1))
    assert.equal(r.headers["mcp-protocol-version"], "2025-06-18", `${r.method} lost the version`);
});

test("a tool call has its own, longer deadline, and its timeout says the job may still run",
  async (t) => {
    const want = /mcp timeout: tools\/call hang after 0\.2s — the job may still be running in the editor; check its status before repeating it/;
    const { url } = await httpServer(t);
    const { file } = fakeServer(t);
    for (const spec of [{ url }, { command: process.execPath, args: [file] }]) {
      // the handshake keeps the short deadline's default; only tools/call gets callTimeout
      const client = new McpClient({ name: "slow", ...spec, callTimeout: 200 });
      t.after(() => client.close());
      await client.connect();
      assert.equal((await client.callTool("echo", { text: "hi" })).isError, false);
      await assert.rejects(() => client.callTool("hang", {}), want);
    }
  });

test("an editor that is not running is named in the error, not a bare fetch failed", async (t) => {
  // a port that was just open and is now closed: nothing listens there
  const probe = http.createServer();
  await new Promise((r) => probe.listen(0, "127.0.0.1", r));
  const { port } = probe.address();
  await new Promise((r) => probe.close(r));
  const client = new McpClient({ name: "gone", url: `http://127.0.0.1:${port}/mcp` });
  await assert.rejects(() => client.connect(), /mcp http:\/\/127\.0\.0\.1:\d+\/.*: ECONNREFUSED/);
});

test("a non-2xx HTTP reply is an error quoting the body", async (t) => {
  const { url } = await httpServer(t, { status: 500 });
  const client = new McpClient({ name: "http", url });
  t.after(() => client.close());
  await assert.rejects(() => client.connect(), /mcp http 500: the server is unwell/);
});

test("a 200 that is not JSON is an mcp error, not a raw SyntaxError", async (t) => {
  const { url } = await httpServer(t, { html: true });
  const client = new McpClient({ name: "http", url });
  t.after(() => client.close());
  await assert.rejects(() => client.connect(), /mcp error: .*502 Bad Gateway/);
});

test("the initialized notification's answer is ignored, whatever it is", async (t) => {
  const { url } = await httpServer(t, { notified: 405 });
  const client = new McpClient({ name: "http", url });
  t.after(() => client.close());
  await client.connect();
  assert.equal((await client.callTool("echo", { text: "hi" })).text, "echo hi");
});

test("an HTTP server that never answers times out", async (t) => {
  const { url } = await httpServer(t, { silent: true });
  const client = new McpClient({ name: "http", url, timeout: 200 });
  t.after(() => client.close());
  await assert.rejects(() => client.connect(), /mcp timeout: initialize/);
});

// ---- the MCP servers API -------------------------------------------------

const api = (base, method, url, body) =>
  fetch(base + url, {
    method,
    headers: body === undefined ? {} : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

async function start(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "output-test-"));
  const server = createServer({ dataDir: dir, orgRoot: path.join(dir, "orgs"), tokenFile: null });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => new Promise((r) => server.close(r)));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return { base: `http://127.0.0.1:${server.address().port}`, dir };
}

test("MCP servers are created, listed, updated and deleted", async (t) => {
  const { base } = await start(t);
  assert.deepEqual(await (await api(base, "GET", "/api/mcp")).json(), []);

  const created = await api(base, "POST", "/api/mcp", {
    name: "fake", command: "node", args: ["server.js"], env: { TOKEN_PATH: "/tmp/x" },
  });
  assert.equal(created.status, 201);
  const row = await created.json();
  assert.equal(row.id, 1);
  assert.equal(row.name, "fake");
  assert.deepEqual(row.args, ["server.js"], "args come back parsed");
  assert.deepEqual(row.env, { TOKEN_PATH: "/tmp/x" }, "env comes back parsed");
  assert.equal(row.enabled, true);

  // defaults: no args, no env, enabled
  const bare = await (await api(base, "POST", "/api/mcp", { name: "bare", command: "uv" })).json();
  assert.deepEqual(bare.args, []);
  assert.deepEqual(bare.env, {});
  assert.equal(bare.enabled, true);

  assert.equal((await api(base, "POST", "/api/mcp", { name: "fake", command: "node" })).status, 409,
    "a duplicate name is refused");

  const updated = await api(base, "PUT", "/api/mcp/1", { enabled: false, args: ["a", "b"] });
  assert.equal(updated.status, 200);
  const after = await updated.json();
  assert.equal(after.enabled, false);
  assert.deepEqual(after.args, ["a", "b"]);
  assert.equal(after.command, "node", "a partial update leaves the other fields alone");

  assert.equal((await api(base, "PUT", "/api/mcp/1", { name: "bare" })).status, 409,
    "renaming onto another server's name is refused");
  assert.equal((await api(base, "PUT", "/api/mcp/99", { command: "x" })).status, 404);
  assert.equal((await api(base, "DELETE", "/api/mcp/99")).status, 404);

  assert.equal((await (await api(base, "GET", "/api/mcp")).json()).length, 2);
  assert.equal((await api(base, "DELETE", "/api/mcp/2")).status, 200);
  const list = await (await api(base, "GET", "/api/mcp")).json();
  assert.deepEqual(list.map((r) => r.name), ["fake"]);
});

test("an invalid MCP server is a 400 and writes nothing", async (t) => {
  const { base } = await start(t);
  const bad = [
    [{ command: "node" }, /name/],
    [{ name: "  ", command: "node" }, /name/],
    [{ name: "x" }, /command/],
    [{ name: "x", command: "" }, /command/],
    [{ name: "x", command: 5 }, /must be a string/],
    [{ name: "x", command: "node", args: "server.js" }, /args/],
    [{ name: "x", command: "node", args: [1, 2] }, /args/],
    [{ name: "x", command: "node", env: "TOKEN=1" }, /env/],
    [{ name: "x", command: "node", env: { A: 1 } }, /env/],
    [{ name: "x", command: "node", env: ["A"] }, /env/],
    [{ name: "x", command: "node", enabled: "yes" }, /enabled/],
    [{ name: "x", command: "node", url: "http://a/mcp" }, /not both/],
    [{ name: "x", url: "ftp://x" }, /url must start with http:\/\/ or https:\/\//],
    [{ name: "x", url: "http://a/mcp", process_id: "review" },
      /process_id must be one of: generative, post/],
  ];
  for (const [body, re] of bad) {
    const res = await api(base, "POST", "/api/mcp", body);
    assert.equal(res.status, 400, `${JSON.stringify(body)} should be a 400`);
    assert.match((await res.json()).error, re);
  }
  assert.deepEqual(await (await api(base, "GET", "/api/mcp")).json(), []);

  await api(base, "POST", "/api/mcp", { name: "x", command: "node" });
  const patch = await api(base, "PUT", "/api/mcp/1", { args: [{}] });
  assert.equal(patch.status, 400);
  assert.deepEqual((await (await api(base, "GET", "/api/mcp")).json())[0].args, []);

  // a null command or url is refused before the name in the same patch is written
  for (const f of ["command", "url"]) {
    const res = await api(base, "PUT", "/api/mcp/1", { name: "renamed", [f]: null });
    assert.equal(res.status, 400, `${f}: null should be a 400`);
    assert.match((await res.json()).error, /must be a string/);
  }
  assert.equal((await (await api(base, "GET", "/api/mcp")).json())[0].name, "x");
});

test("a URL server round-trips, bound to one process", async (t) => {
  const { base } = await start(t);
  const created = await api(base, "POST", "/api/mcp", {
    name: "openchatcut", url: "http://localhost:5199/api/external-mcp/mcp",
    process_id: "post", env: { Authorization: "Bearer t" },
  });
  assert.equal(created.status, 201);
  const row = await created.json();
  assert.equal(row.url, "http://localhost:5199/api/external-mcp/mcp");
  assert.equal(row.command, "", "a URL server has no command");
  assert.equal(row.process_id, "post");

  const bare = await (await api(base, "POST", "/api/mcp", { name: "bare", command: "uv" })).json();
  assert.equal(bare.url, "");
  assert.equal(bare.process_id, "", "a server is bound to every tool process by default");

  // a partial update is judged against the stored row, so it may not add a url to a command server
  assert.equal((await api(base, "PUT", "/api/mcp/2", { url: "http://x/mcp" })).status, 400);
  const swapped = await api(base, "PUT", "/api/mcp/2", { command: "", url: "http://x/mcp" });
  assert.equal(swapped.status, 200);
  assert.equal((await swapped.json()).url, "http://x/mcp");
  const bound = await api(base, "PUT", "/api/mcp/1", { process_id: "generative" });
  assert.equal((await bound.json()).process_id, "generative");
});

test("POST /api/mcp/:id/tools lists the server's tools, and reports a failure as ok:false", async (t) => {
  const { base } = await start(t);
  const { file } = fakeServer(t);

  await api(base, "POST", "/api/mcp", { name: "fake", command: process.execPath, args: [file] });
  const good = await api(base, "POST", "/api/mcp/1/tools");
  assert.equal(good.status, 200);
  assert.deepEqual(await good.json(), {
    ok: true,
    tools: [{ name: "echo", description: "Echo the arguments back" },
      { name: "boom", description: "Always fails" }],
  });

  await api(base, "POST", "/api/mcp", { name: "broken", command: "output-no-such-command-7731" });
  const bad = await api(base, "POST", "/api/mcp/2/tools");
  assert.equal(bad.status, 200, "a broken server is still a 200 with ok:false");
  const out = await bad.json();
  assert.equal(out.ok, false);
  assert.ok(out.error, "the failure needs a message");

  assert.equal((await api(base, "POST", "/api/mcp/99/tools")).status, 404);
});

test("a URL row is tested end to end: its headers reach the server and its tools come back",
  async (t) => {
    const { base } = await start(t);
    const { url, seen } = await httpServer(t);
    const created = await api(base, "POST", "/api/mcp", { name: "remote", url, env: { "x-probe": "1" } });
    assert.equal(created.status, 201);
    const res = await api(base, "POST", `/api/mcp/${(await created.json()).id}/tools`);
    assert.deepEqual(await res.json(), { ok: true, tools: [{ name: "echo", description: "Echo the text back" }] });
    assert.ok(seen.requests.length && seen.requests.every((r) => r.headers["x-probe"] === "1"),
      "a URL row's env is sent as headers on every request");
  });

test("GET /api/mcp/presets offers the Resolve server with an absolute path", async (t) => {
  const { base } = await start(t);
  const presets = await (await api(base, "GET", "/api/mcp/presets")).json();
  assert.equal(presets.resolve.command, "uv");
  assert.deepEqual(presets.resolve.args.slice(0, 3), ["run", "--with", "mcp"]);
  const script = presets.resolve.args[3];
  assert.ok(path.isAbsolute(script), "the server script path must be absolute");
  assert.ok(script.endsWith("resolve-mcp/server.py"), `unexpected script path ${script}`);
});

test("GET /api/mcp/presets offers the three editors, ready to POST", async (t) => {
  const { base } = await start(t);
  // os.homedir() reads $HOME per call, so a temp home stands in for the real ~/.openchatcut
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "output-home-"));
  const realHome = process.env.HOME;
  process.env.HOME = home;
  t.after(() => { process.env.HOME = realHome; fs.rmSync(home, { recursive: true, force: true }); });
  const occ = path.join(home, ".openchatcut");
  const openchatcut = async () => (await (await api(base, "GET", "/api/mcp/presets")).json()).openchatcut;
  const url = (port) => `http://localhost:${port}/api/external-mcp/mcp`;

  let preset = await openchatcut();
  assert.equal(preset.url, url(5199), "no port file means the default port");
  assert.deepEqual(preset.env, { "x-openchatcut-tool-exposure": "progressive" }, "no token file, no Authorization");

  fs.mkdirSync(occ);
  fs.writeFileSync(path.join(occ, "mcp-port"), "6123\n");
  fs.writeFileSync(path.join(occ, "mcp-token"), "tok\n");
  preset = await openchatcut();
  assert.equal(preset.url, url(6123));
  assert.deepEqual(preset.env, { "x-openchatcut-tool-exposure": "progressive", Authorization: "Bearer tok" });

  fs.writeFileSync(path.join(occ, "mcp-port"), "abc");
  assert.equal((await openchatcut()).url, url(5199), "a port file that is not a number falls back");

  const presets = await (await api(base, "GET", "/api/mcp/presets")).json();
  assert.deepEqual(presets.nodetool, { url: "http://127.0.0.1:7777/mcp", process_id: "generative" });
  assert.equal(presets.openchatcut.process_id, "post");
  assert.equal(presets.opendesign.process_id, "post");
  assert.equal(presets.opendesign.command, process.execPath, "Open Design's CLI runs under node, not od");
  assert.deepEqual(presets.opendesign.args.slice(1), ["mcp", "--daemon-url", "http://127.0.0.1:7456"]);
  for (const [name, preset] of [["nodetool", presets.nodetool], ["openchatcut", presets.openchatcut],
    ["open-design", presets.opendesign]])
    assert.equal((await api(base, "POST", "/api/mcp", { name, ...preset })).status, 201,
      `the ${name} preset must be a valid server`);
});
