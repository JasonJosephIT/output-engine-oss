import { test } from "node:test";
import assert from "node:assert";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createServer } from "../server.js";
import { openDb } from "../db.js";

const SLOTS = ["default", "input", "social", "longform", "director", "producer", "strategy",
  "art", "safety", "camera", "continuity", "generative", "post", "review", "assets", "output",
  "orchestrator", "detection"];

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "output-test-"));

async function start(t) {
  const dir = tmp();
  const server = createServer({ dataDir: dir, orgRoot: path.join(dir, "orgs"), tokenFile: null });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => new Promise((r) => server.close(r)));
  return `http://127.0.0.1:${server.address().port}`;
}

const put = (base, slot, obj) =>
  fetch(`${base}/api/keys/${slot}`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(obj),
  });

test("GET /api/keys returns the 18 slots in order, all empty", async (t) => {
  const base = await start(t);
  const res = await fetch(`${base}/api/keys`);
  assert.equal(res.status, 200);
  const rows = await res.json();
  assert.deepEqual(rows.map((r) => r.slot), SLOTS);
  for (const r of rows) {
    assert.equal(r.has_key, false);
    assert.equal(r.key_hint, "");
    assert.equal(r.provider, r.slot === "detection" ? "hive" : "anthropic");
    assert.equal(r.api_key, undefined);
  }
});

test("PUT stores a key but never returns it; api_key '' clears it", async (t) => {
  const base = await start(t);
  const KEY = "fk-secret-value-WXYZ";

  const res = await put(base, "art", { provider: "openai", api_key: KEY, model: "gpt-4o" });
  assert.equal(res.status, 200);
  const text = await res.text();
  assert.ok(!text.includes(KEY), "PUT response leaked the key");
  const saved = JSON.parse(text);
  assert.deepEqual(saved, {
    slot: "art", provider: "openai", model: "gpt-4o", base_url: "",
    has_key: true, key_hint: "WXYZ",
  });

  const getText = await (await fetch(`${base}/api/keys`)).text();
  assert.ok(!getText.includes(KEY), "GET response leaked the key");
  const art = JSON.parse(getText).find((r) => r.slot === "art");
  assert.deepEqual(art, saved);

  // other fields survive a partial update
  await put(base, "art", { model: "gpt-4o-mini" });
  let now = (await (await fetch(`${base}/api/keys`)).json()).find((r) => r.slot === "art");
  assert.equal(now.model, "gpt-4o-mini");
  assert.equal(now.has_key, true);

  await put(base, "art", { api_key: "" });
  now = (await (await fetch(`${base}/api/keys`)).json()).find((r) => r.slot === "art");
  assert.equal(now.has_key, false);
  assert.equal(now.key_hint, "");
});

test("PUT rejects an unknown provider and an unknown slot", async (t) => {
  const base = await start(t);
  assert.equal((await put(base, "art", { provider: "gemini" })).status, 400);
  assert.equal((await put(base, "nope", { model: "x" })).status, 404);
  const art = (await (await fetch(`${base}/api/keys`)).json()).find((r) => r.slot === "art");
  assert.equal(art.provider, "anthropic");
});

// The test endpoint makes a real call, so point the slots at a local OpenAI-shaped stub.
async function llmStub(t) {
  const server = http.createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ choices: [{ message: { content: "OK" } }] }));
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => new Promise((r) => server.close(r)));
  return `http://127.0.0.1:${server.address().port}/v1`;
}

test("POST /api/keys/:slot/test resolves the slot, falling back to default", async (t) => {
  const base = await start(t);
  const stub = await llmStub(t);
  const call = async (slot) =>
    (await fetch(`${base}/api/keys/${slot}/test`, { method: "POST" })).json();

  assert.deepEqual(await call("camera"), { ok: false, error: "no api key" });

  await put(base, "default", { provider: "openai", api_key: "fk-default-0001", base_url: stub });
  assert.deepEqual(await call("camera"), { ok: true, resolved_slot: "default", reply: "OK" });

  await put(base, "camera", { provider: "openai", api_key: "fk-camera-0002", base_url: stub });
  assert.deepEqual(await call("camera"), { ok: true, resolved_slot: "camera", reply: "OK" });

  assert.equal((await fetch(`${base}/api/keys/nope/test`, { method: "POST" })).status, 404);
});

test("POST /api/keys/:slot/test reports a provider failure without leaking the key", async (t) => {
  const base = await start(t);
  const KEY = "fk-secret-value-WXYZ";
  const server = http.createServer((req, res) => {
    req.resume();
    res.writeHead(401, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: { message: "invalid api key" } }));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => new Promise((r) => server.close(r)));

  await put(base, "default", {
    provider: "openai", api_key: KEY, base_url: `http://127.0.0.1:${server.address().port}/v1`,
  });
  const res = await fetch(`${base}/api/keys/art/test`, { method: "POST" });
  assert.equal(res.status, 200, "failures still return 200 with ok:false");
  const text = await res.text();
  assert.ok(!text.includes(KEY), "the test endpoint leaked the key");
  const out = JSON.parse(text);
  assert.equal(out.ok, false);
  assert.match(out.error, /401/);
});

// --- the orchestrator slot --------------------------------------------------

test("provider typesafe is accepted for the orchestrator slot only", async (t) => {
  const base = await start(t);
  for (const slot of ["default", "art", "post"]) {
    const res = await put(base, slot, { provider: "typesafe", api_key: "fk-typesafe-0001" });
    assert.equal(res.status, 400, `${slot} accepted typesafe`);
    assert.equal((await res.json()).error, "typesafe is only valid for the orchestrator slot");
  }
  // a rejected patch changes nothing, not even the key it came with
  const rows = await (await fetch(`${base}/api/keys`)).json();
  for (const slot of ["default", "art", "post"]) {
    const row = rows.find((r) => r.slot === slot);
    assert.equal(row.provider, "anthropic");
    assert.equal(row.has_key, false);
  }

  const ok = await put(base, "orchestrator", { provider: "typesafe", api_key: "fk-typesafe-WXYZ" });
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), {
    slot: "orchestrator", provider: "typesafe", model: "", base_url: "",
    has_key: true, key_hint: "WXYZ",
  });
  const text = await (await fetch(`${base}/api/keys`)).text();
  assert.ok(!text.includes("fk-typesafe-WXYZ"), "GET leaked the orchestrator key");
});

// One trivial noul question, answered by a local TypeSafe-shaped stub.
async function typeSafeStub(t) {
  const seen = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      seen.push({ url: req.url, auth: req.headers.authorization,
        body: JSON.parse(Buffer.concat(chunks).toString() || "{}") });
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ model: "jev-latest", answers: { english: { noul: 0.97 } } }));
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => new Promise((r) => server.close(r)));
  return { seen, base: `http://127.0.0.1:${server.address().port}/v1` };
}

test("POST /api/keys/orchestrator/test asks TypeSafe one noul, with no default fallback", async (t) => {
  const base = await start(t);
  const stub = await typeSafeStub(t);
  const call = async () =>
    (await fetch(`${base}/api/keys/orchestrator/test`, { method: "POST" })).json();

  assert.deepEqual(await call(), { ok: false, error: "no api key" });

  // the orchestrator must be configured explicitly: a default key is not its key
  await put(base, "default", { provider: "openai", api_key: "fk-default-0001" });
  assert.deepEqual(await call(), { ok: false, error: "no api key" });

  await put(base, "orchestrator", {
    provider: "typesafe", api_key: "fk-typesafe-0002", base_url: stub.base,
  });
  const out = await call();
  assert.equal(out.ok, true);
  assert.ok(String(out.reply).length, "the reply carries the answer");

  assert.equal(stub.seen.length, 1);
  assert.equal(stub.seen[0].url, "/v1/systemone");
  assert.equal(stub.seen[0].auth, "Bearer fk-typesafe-0002");
  assert.equal(stub.seen[0].body.model, "jev-latest");
  const [[id, question]] = Object.entries(stub.seen[0].body.questions);
  assert.equal(Object.keys(stub.seen[0].body.questions).length, 1, "one trivial question");
  assert.equal(question.type, "noul");
  assert.match(question.instructions, /English/);
  assert.ok(id.length);
});

test("the orchestrator test route reports a TypeSafe failure without leaking the key", async (t) => {
  const base = await start(t);
  const KEY = "fk-typesafe-SECRET";
  const server = http.createServer((req, res) => {
    req.resume();
    res.writeHead(401, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: `the key ${KEY} is not valid` }));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => new Promise((r) => server.close(r)));

  await put(base, "orchestrator", {
    provider: "typesafe", api_key: KEY, base_url: `http://127.0.0.1:${server.address().port}/v1`,
  });
  const res = await fetch(`${base}/api/keys/orchestrator/test`, { method: "POST" });
  assert.equal(res.status, 200, "failures still return 200 with ok:false");
  const text = await res.text();
  assert.ok(!text.includes(KEY), "the orchestrator test leaked the key");
  const out = JSON.parse(text);
  assert.equal(out.ok, false);
  assert.match(out.error, /401/);
});

// --- the detection slot -----------------------------------------------------

test("provider hive is accepted for the detection slot only, and detection accepts nothing else",
  async (t) => {
    const base = await start(t);
    for (const slot of ["default", "review", "orchestrator"]) {
      const res = await put(base, slot, { provider: "hive", api_key: "hive-key-0001" });
      assert.equal(res.status, 400, `${slot} accepted hive`);
      assert.equal((await res.json()).error, "hive is only valid for the detection slot");
    }
    for (const provider of ["anthropic", "openai", "typesafe"]) {
      const res = await put(base, "detection", { provider, api_key: "fk-0001" });
      assert.equal(res.status, 400, `detection accepted ${provider}`);
      assert.equal((await res.json()).error, "the detection slot only accepts provider hive");
    }
    const rows = await (await fetch(`${base}/api/keys`)).json();
    assert.equal(rows.find((r) => r.slot === "review").has_key, false, "a rejected patch changes nothing");
    assert.equal(rows.find((r) => r.slot === "detection").has_key, false);

    const ok = await put(base, "detection", { provider: "hive", api_key: "hive-key-WXYZ" });
    assert.equal(ok.status, 200);
    assert.deepEqual(await ok.json(), {
      slot: "detection", provider: "hive", model: "", base_url: "", has_key: true, key_hint: "WXYZ",
    });
  });

test("a database made before the detection slot gains it with provider hive", () => {
  const dir = tmp();
  const { db } = openDb(dir);
  db.prepare("DELETE FROM keys WHERE slot = 'detection'").run();
  db.close();
  const again = openDb(dir).db;
  assert.equal(again.prepare("SELECT provider FROM keys WHERE slot = 'detection'").get().provider, "hive");
  again.close();
});

test("POST /api/keys/detection/test sends Hive's demo image by url, with no default fallback",
  async (t) => {
    const base = await start(t);
    const seen = [];
    let output = [{ classes: [{ class: "ai_generated", value: 0.0006 }] }];
    const server = http.createServer((req, res) => {
      const chunks = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        seen.push({ url: req.url, auth: req.headers.authorization, body: JSON.parse(Buffer.concat(chunks)) });
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ output }));
      });
    });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    t.after(() => new Promise((r) => server.close(r)));
    const call = async () => (await fetch(`${base}/api/keys/detection/test`, { method: "POST" })).json();

    await put(base, "default", { provider: "openai", api_key: "fk-default-0001" });
    assert.deepEqual(await call(), { ok: false, error: "no api key" }, "default never stands in");

    await put(base, "detection", { api_key: "hive-key-0002", base_url: `http://127.0.0.1:${server.address().port}` });
    assert.deepEqual(await call(), { ok: true, reply: "0.0006" });
    assert.equal(seen.length, 1);
    assert.equal(seen[0].url, "/api/v3/hive/ai-generated-and-deepfake-content-detection");
    assert.equal(seen[0].auth, "Bearer hive-key-0002");
    assert.deepEqual(seen[0].body, { input: [{
      media_url: "https://d24edro6ichpbm.thehive.ai/demo_static_media/brands/brands_6.jpg" }] });

    output = []; // an answer with no frames is not a passing test
    assert.deepEqual(await call(), { ok: false, error: "hive returned no frames" });
  });

test("unknown API routes return 404 JSON", async (t) => {
  const base = await start(t);
  const res = await fetch(`${base}/api/nope`);
  assert.equal(res.status, 404);
  assert.equal(res.headers.get("content-type"), "application/json");
  assert.ok((await res.json()).error);
});

test("GET / serves the key management page", async (t) => {
  const base = await start(t);
  const res = await fetch(`${base}/`);
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.ok(html.includes("Pipeline"), "tabs missing");
  assert.ok(html.includes("/api/keys"), "keys UI missing");
});

test("nextId zero-pads campaign, asset, record and run ids", () => {
  const { db, nextId } = openDb(tmp());
  assert.equal(nextId("CMP"), "CMP-0001");
  db.prepare("INSERT INTO campaigns (id, name, created_at) VALUES (?,?,?)")
    .run("CMP-0001", "First", "2026-09-17T00:00:00.000Z");
  assert.equal(nextId("CMP"), "CMP-0002");

  assert.equal(nextId("AST", "CMP-0001"), "CMP-0001-AST-001");
  assert.equal(nextId("REC", "CMP-0001"), "CMP-0001-REC-001");
  assert.equal(nextId("RUN", "CMP-0001"), "CMP-0001-RUN-001");

  const asset = (id, kind) =>
    db.prepare(`INSERT INTO assets (id, campaign_id, kind, filename, mime, size, sha256,
      storage_path, created_at) VALUES (?,?,?,'f','text/plain',1,'x','p','t')`).run(id, "CMP-0001", kind);
  asset("CMP-0001-AST-001", "upload");
  assert.equal(nextId("AST", "CMP-0001"), "CMP-0001-AST-002");
  assert.equal(nextId("REC", "CMP-0001"), "CMP-0001-REC-001", "kinds are counted separately");
  asset("CMP-0001-REC-001", "record");
  assert.equal(nextId("REC", "CMP-0001"), "CMP-0001-REC-002");
  db.close();
});
