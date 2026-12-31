import { test } from "node:test";
import assert from "node:assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createServer } from "../server.js";
import { McpClient } from "../mcp.js";

// A temp engine whose config folder (token + workspaces.json) is <root>/config, never the user's.
const tempRoot = () => fs.mkdtempSync(path.join(os.tmpdir(), "oe-ws-"));
const start = async (t, root) => {
  const server = createServer({ dataDir: path.join(root, "data"), orgRoot: path.join(root, "orgs"),
    tokenFile: path.join(root, "config", "engine-token") });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => new Promise((r) => server.close(r)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const token = fs.readFileSync(path.join(root, "config", "engine-token"), "utf8").trim();
  const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };
  const call = async (method, p, body) => {
    const r = await fetch(base + p, { method, headers, body: body && JSON.stringify(body) });
    return { status: r.status, body: await r.json() };
  };
  return { base, token, call };
};
const project = (root, name) => {
  const p = path.join(root, "projects", name);
  fs.mkdirSync(p, { recursive: true });
  return p;
};
const until = async (fn) => {
  const deadline = Date.now() + 15_000;
  for (;;) {
    const v = await fn();
    if (v || Date.now() > deadline) return v;
    await new Promise((r) => setTimeout(r, 50));
  }
};

test("adding a project scaffolds output-engine/, registers it and lists it as a workspace", async (t) => {
  const root = tempRoot();
  fs.mkdirSync(path.join(root, "orgs", "acme"), { recursive: true });
  const brandco = project(root, "Example Brand");
  const { call } = await start(t, root);

  const added = await call("POST", "/api/workspaces", { path: brandco });
  assert.strictEqual(added.status, 201);
  const dir = path.join(brandco, "output-engine");
  assert.deepStrictEqual(added.body, { id: "example-brand", name: "Example Brand", path: dir, workspace: true, project: brandco });
  for (const d of ["brand-kit", "cast", "projects"]) assert.ok(fs.statSync(path.join(dir, d)).isDirectory(), d);
  const ws = JSON.parse(fs.readFileSync(path.join(dir, "workspace.json"), "utf8"));
  assert.strictEqual(ws.slug, "example-brand");
  assert.strictEqual(ws.name, "Example Brand");
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(root, "config", "workspaces.json"), "utf8")),
    [{ path: brandco }]);

  // org-root orgs keep their old shape; registered workspaces come after them
  assert.deepStrictEqual((await call("GET", "/api/workspaces")).body.map((w) => w.id), ["acme", "example-brand"]);
  assert.deepStrictEqual((await call("GET", "/api/orgs")).body[0], { id: "acme", name: "acme", path: path.join(root, "orgs", "acme") });
});

test("a workspace's projects are the folders under projects/, and jobs land there", async (t) => {
  const root = tempRoot();
  const brandco = project(root, "brandco");
  const { call } = await start(t, root);
  await call("POST", "/api/workspaces", { path: brandco });
  fs.mkdirSync(path.join(brandco, "output-engine", "projects", "spring-ads"));
  const campaigns = await until(async () => {
    const r = (await call("GET", "/api/orgs/brandco/campaigns")).body;
    return r.length && r;
  });
  assert.deepStrictEqual(campaigns.map((c) => [c.ref, c.path]),
    [["brandco/spring-ads", path.join(brandco, "output-engine", "projects", "spring-ads")]]);
  const job = await call("POST", "/api/jobs", { campaign: "brandco/spring-ads", title: "Hero still", stages: [], criteria: "" });
  assert.strictEqual(job.status, 201, JSON.stringify(job.body));
  assert.ok(fs.existsSync(path.join(brandco, "output-engine", "projects", "spring-ads", "jobs", job.body.id, "job.json")));
});

test("adding is idempotent and never overwrites an existing workspace.json", async (t) => {
  const root = tempRoot();
  const p = project(root, "site");
  fs.mkdirSync(path.join(p, "output-engine"));
  fs.writeFileSync(path.join(p, "output-engine", "workspace.json"), JSON.stringify({ name: "My Site", slug: "my-site" }));
  const { call } = await start(t, root);
  const a = await call("POST", "/api/workspaces", { path: p });
  const b = await call("POST", "/api/workspaces", { path: p });
  assert.strictEqual(a.body.id, "my-site");
  assert.deepStrictEqual(b.body, a.body);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(p, "output-engine", "workspace.json"), "utf8")),
    { name: "My Site", slug: "my-site" });
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(root, "config", "workspaces.json"), "utf8")).length, 1);
});

test("bad paths and id clashes are refused", async (t) => {
  const root = tempRoot();
  fs.mkdirSync(path.join(root, "orgs", "acme"), { recursive: true });
  const { call } = await start(t, root);
  assert.strictEqual((await call("POST", "/api/workspaces", {})).status, 400);
  assert.strictEqual((await call("POST", "/api/workspaces", { path: "relative/dir" })).status, 400);
  assert.strictEqual((await call("POST", "/api/workspaces", { path: path.join(root, "nope") })).status, 400);
  const clash = await call("POST", "/api/workspaces", { path: project(root, "acme") });
  assert.strictEqual(clash.status, 409);
  assert.match(clash.body.error, /acme/);
});

test("a registered project that disappears is listed as missing, not dropped", async (t) => {
  const root = tempRoot();
  const p = project(root, "gone");
  fs.mkdirSync(path.join(root, "config"), { recursive: true });
  fs.writeFileSync(path.join(root, "config", "workspaces.json"), JSON.stringify([{ path: p }]));
  fs.rmSync(p, { recursive: true });
  const { call } = await start(t, root);
  assert.deepStrictEqual((await call("GET", "/api/workspaces")).body,
    [{ id: "gone", name: "gone", path: path.join(p, "output-engine"), workspace: true, project: p, missing: true }]);
  assert.deepStrictEqual((await call("GET", "/api/orgs/gone/campaigns")).body, []);
});

test("a garbage workspaces.json is treated as empty", async (t) => {
  const root = tempRoot();
  fs.mkdirSync(path.join(root, "config"), { recursive: true });
  fs.writeFileSync(path.join(root, "config", "workspaces.json"), "{not json");
  const { call } = await start(t, root);
  assert.deepStrictEqual((await call("GET", "/api/workspaces")).body, []);
});

test("MCP add_workspace and list_workspaces", async (t) => {
  const root = tempRoot();
  const p = project(root, "cal");
  const { base, token } = await start(t, root);
  const client = await new McpClient({ name: "engine", url: `${base}/mcp`,
    headers: { authorization: `Bearer ${token}` } }).connect();
  t.after(() => client.close());
  const names = (await client.listTools()).map((tool) => tool.name);
  assert.ok(names.includes("add_workspace") && names.includes("list_workspaces"));
  const added = await client.callTool("add_workspace", { path: p });
  assert.strictEqual(JSON.parse(added.text).id, "cal");
  const list = await client.callTool("list_workspaces", {});
  assert.deepStrictEqual(JSON.parse(list.text).map((w) => w.id), ["cal"]);
});
