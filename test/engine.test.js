import { test } from "node:test";
import assert from "node:assert";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createServer } from "../server.js";
import { McpClient } from "../mcp.js";

// A temp engine: org root, data dir and token file all under one temp folder.
const tempRoot = () => fs.mkdtempSync(path.join(os.tmpdir(), "output-engine-"));
const start = async (t, root) => {
  const server = createServer({ dataDir: path.join(root, "data"), orgRoot: path.join(root, "orgs"),
    tokenFile: path.join(root, "config", "engine-token") });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => new Promise((r) => server.close(r)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const token = fs.readFileSync(path.join(root, "config", "engine-token"), "utf8").trim();
  const auth = { authorization: `Bearer ${token}` };
  return { server, base, token, auth, get: (p, h = auth) => fetch(base + p, { headers: h }) };
};

// fetch cannot set Host, so the bad-Host case goes through http.request
const raw = (method, base, p, headers, body) => new Promise((resolve, reject) => {
  http.request(base + p, { method, headers }, (res) => { res.resume(); resolve(res.statusCode); })
    .on("error", reject).end(body);
});
const rawGet = (base, p, headers) => raw("GET", base, p, headers);

test("first start writes a 0600 token file and a restart reuses it", async (t) => {
  const root = tempRoot();
  const a = await start(t, root);
  assert.match(a.token, /^[0-9a-f]{64}$/);
  assert.strictEqual(fs.statSync(path.join(root, "config", "engine-token")).mode & 0o777, 0o600);
  const b = await start(t, root);
  assert.strictEqual(b.token, a.token);
});

test("/api and /mcp refuse a request without the bearer token", async (t) => {
  const { get, base, auth } = await start(t, tempRoot());
  assert.strictEqual((await get("/api/campaigns", {})).status, 401);
  assert.strictEqual((await get("/api/campaigns", { authorization: "Bearer nope" })).status, 401);
  assert.strictEqual((await get("/api/campaigns")).status, 200);
  const rpc = { jsonrpc: "2.0", id: 1, method: "tools/list" };
  const post = (h) => fetch(`${base}/mcp`, { method: "POST",
    headers: { "content-type": "application/json", ...h }, body: JSON.stringify(rpc) });
  assert.strictEqual((await post({})).status, 401);
  assert.strictEqual((await post(auth)).status, 200);
});

test("/mcp and the org routes refuse any Origin and a non-localhost Host", async (t) => {
  const { get, base, auth } = await start(t, tempRoot());
  for (const p of ["/api/orgs", "/api/orgs/acme/campaigns", "/mcp"]) {
    assert.strictEqual((await get(p, { ...auth, origin: "http://127.0.0.1:4317" })).status, 403, p);
    assert.strictEqual(await rawGet(base, p, { ...auth, host: "evil.example:4317" }), 403, p);
  }
  // the MCP call itself, a POST
  const rpc = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" });
  const json = { ...auth, "content-type": "application/json" };
  assert.strictEqual(await raw("POST", base, "/mcp", { ...json, origin: "http://127.0.0.1:4317" }, rpc), 403);
  assert.strictEqual(await raw("POST", base, "/mcp", { ...json, host: "evil.example:4317" }, rpc), 403);
  assert.strictEqual(await raw("POST", base, "/mcp", json, rpc), 200);
  // the legacy routes still take the legacy UI's localhost Origin
  assert.strictEqual((await get("/api/campaigns", { ...auth, origin: "http://localhost:1" })).status, 200);
  assert.strictEqual((await get("/mcp")).status, 405);
});

// a hand-made org root: two orgs, one with a brand kit and a dot-folder that are not campaigns
const seed = (root) => {
  for (const d of ["acme/brand-kit", "acme/.cache", "acme/spring-launch", "acme/summer", "globex"])
    fs.mkdirSync(path.join(root, "orgs", d), { recursive: true });
};
const ORGS = (root) => ["acme", "globex"].map((id) =>
  ({ id, name: id, path: path.join(root, "orgs", id) }));
const ACME = (root) => ["spring-launch", "summer"].map((id) =>
  ({ id, name: id, path: path.join(root, "orgs", "acme", id), org: "acme", ref: `acme/${id}` }));

test("GET /api/orgs and /api/orgs/:org/campaigns read the org root", async (t) => {
  const root = tempRoot();
  seed(root);
  const { get } = await start(t, root);
  assert.deepStrictEqual(await (await get("/api/orgs")).json(), ORGS(root));
  assert.deepStrictEqual(await (await get("/api/orgs/acme/campaigns")).json(), ACME(root));
  assert.deepStrictEqual(await (await get("/api/orgs/globex/campaigns")).json(), []);
  assert.strictEqual((await get("/api/orgs/nobody/campaigns")).status, 404);
});

test("an MCP client lists the tools and calls list_orgs and list_campaigns", async (t) => {
  const root = tempRoot();
  seed(root);
  const { base, auth } = await start(t, root);
  const client = await new McpClient({ name: "engine", url: `${base}/mcp`, headers: auth }).connect();
  t.after(() => client.close());
  assert.deepStrictEqual((await client.listTools()).map((x) => x.name), ["list_orgs",
    "list_workspaces", "add_workspace", "list_campaigns", "list_jobs", "get_job", "create_job", "run_job", "tell_job", "stop_job",
    "review_items", "finalize_job", "approve_spend"]);
  const orgs = await client.callTool("list_orgs", {});
  assert.deepStrictEqual(JSON.parse(orgs.text), ORGS(root));
  const acme = await client.callTool("list_campaigns", { org: "acme" });
  assert.deepStrictEqual(JSON.parse(acme.text), ACME(root));
  const nobody = await client.callTool("list_campaigns", { org: "nobody" });
  assert.strictEqual(nobody.isError, true);
});

test("an unknown JSON-RPC method gets error -32601", async (t) => {
  const { base, auth } = await start(t, tempRoot());
  const res = await fetch(`${base}/mcp`, { method: "POST",
    headers: { "content-type": "application/json", ...auth },
    body: JSON.stringify({ jsonrpc: "2.0", id: 7, method: "resources/list" }) });
  const reply = await res.json();
  assert.strictEqual(reply.id, 7);
  assert.strictEqual(reply.error.code, -32601);
});

test("deleting index.db and restarting gives the same answers", async (t) => {
  const root = tempRoot();
  seed(root);
  const a = await start(t, root);
  await new Promise((r) => a.server.close(r));
  fs.rmSync(path.join(root, "data", "index.db"));
  const b = await start(t, root);
  assert.deepStrictEqual(await (await b.get("/api/orgs")).json(), ORGS(root));
  assert.deepStrictEqual(await (await b.get("/api/orgs/acme/campaigns")).json(), ACME(root));
});

test("a folder added by hand shows up without a restart", async (t) => {
  const root = tempRoot();
  seed(root);
  const { get } = await start(t, root);
  fs.mkdirSync(path.join(root, "orgs", "globex", "autumn"));
  // fs.watch can be slow under load: poll for it, generously
  const deadline = Date.now() + 15_000;
  let campaigns;
  while (Date.now() < deadline) {
    campaigns = await (await get("/api/orgs/globex/campaigns")).json();
    if (campaigns.length) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.deepStrictEqual(campaigns.map((c) => c.id), ["autumn"]);
});

test("the legacy UI page carries the token so its fetches can authenticate", async (t) => {
  const { base, token } = await start(t, tempRoot());
  const html = await (await fetch(`${base}/`)).text();
  assert.ok(html.includes(`<meta name="oe-token" content="${token}">`));
  assert.strictEqual(await rawGet(base, "/", { host: "evil.example:4317" }), 403);
});

test("an empty or garbage token file is replaced, never served as an empty token", async (t) => {
  for (const junk of ["", "  \n", "not-a-token"]) {
    const root = tempRoot();
    fs.mkdirSync(path.join(root, "config"));
    fs.writeFileSync(path.join(root, "config", "engine-token"), junk);
    const { get, token } = await start(t, root);
    assert.match(token, /^[0-9a-f]{64}$/);
    assert.strictEqual((await get("/api/keys", {})).status, 401, JSON.stringify(junk));
    assert.strictEqual((await get("/api/keys", { authorization: "Bearer " })).status, 401);
  }
});

test("the scheme must be Bearer, in any case, with the token after it", async (t) => {
  const { get, token } = await start(t, tempRoot());
  assert.strictEqual((await get("/api/keys", { authorization: token })).status, 401);
  assert.strictEqual((await get("/api/keys", { authorization: `bearer ${token}` })).status, 200);
});

test("tools/call names only real tools, not Object prototype members", async (t) => {
  const { base, auth } = await start(t, tempRoot());
  const client = await new McpClient({ name: "engine", url: `${base}/mcp`, headers: auth }).connect();
  t.after(() => client.close());
  const out = await client.callTool("constructor", {});
  assert.deepStrictEqual(out, { text: "unknown tool: constructor", isError: true });
});

test("a malformed escape in the org name is a 400", async (t) => {
  const { get } = await start(t, tempRoot());
  assert.strictEqual((await get("/api/orgs/%E0/campaigns")).status, 400);
});

test("closing the server ends open event streams, so a restart can't hang on them", async (t) => {
  const { server, base, auth } = await start(t, tempRoot());
  const res = await fetch(`${base}/api/events`, { headers: auth });
  assert.strictEqual(res.status, 200);
  const closed = new Promise((r) => server.close(r));
  const timeout = new Promise((r) => setTimeout(() => r("hung"), 5000).unref());
  assert.notStrictEqual(await Promise.race([closed, timeout]), "hung");
  await res.body.cancel().catch(() => {});
});
