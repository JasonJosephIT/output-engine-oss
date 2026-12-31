import { test } from "node:test";
import assert from "node:assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "../server.js";
import { gflowReadiness } from "../readiness.js";

const FAKE = path.join(path.dirname(fileURLToPath(import.meta.url)), "fake-gflow.mjs");
// every case runs the fake under this Node; a dead local port stands in for a stopped NodeTool
const DEAD = "http://127.0.0.1:9";

test("gflow readiness: ready, signed out and not installed, through a fake gflow doctor", async (t) => {
  const was = process.env.FAKE_GFLOW_DOCTOR;
  t.after(() => { if (was === undefined) delete process.env.FAKE_GFLOW_DOCTOR; else process.env.FAKE_GFLOW_DOCTOR = was; });
  process.env.FAKE_GFLOW_DOCTOR = "ready";
  assert.deepStrictEqual(await gflowReadiness({ gflowBin: FAKE }),
    { status: "ready", ready: true, label: "Google Flow: ready", detail: "signed in (gflow doctor)", mode: "mode-b" });
  process.env.FAKE_GFLOW_DOCTOR = "signed_out";
  const out = await gflowReadiness({ gflowBin: FAKE });
  assert.deepStrictEqual([out.status, out.ready, out.fallback, out.label, out.hint],
    ["signed_out", false, "mode-a", "Flow: manual mode", "run gflow auth login"]);
  assert.match(out.detail, /does not read/);
  process.env.FAKE_GFLOW_DOCTOR = "no_files";
  assert.match((await gflowReadiness({ gflowBin: FAKE })).detail, /no saved gflow session/);
  const gone = await gflowReadiness({ gflowBin: path.join(os.tmpdir(), "no-such-gflow-binary-xyz") });
  assert.deepStrictEqual([gone.status, gone.ready, gone.fallback, gone.label], ["not_installed", false, "mode-a", "Flow: manual mode"]);
});

test("the OE_GFLOW_BIN override is read at call time, and PYTHONUTF8=1 reaches gflow", async (t) => {
  const was = process.env.OE_GFLOW_BIN;
  t.after(() => { if (was === undefined) delete process.env.OE_GFLOW_BIN; else process.env.OE_GFLOW_BIN = was; });
  process.env.OE_GFLOW_BIN = FAKE;
  // the fake fails without PYTHONUTF8=1, so ready proves it was set
  assert.strictEqual((await gflowReadiness()).status, "ready");
});

test("GET /api/readiness: five engines, keys by presence only, no secret in the reply", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "oe-ready-"));
  const keysFile = path.join(root, "keys.env");
  const SECRET = "test-placeholder-openrouter-value-123456";
  fs.writeFileSync(keysFile, `OPENROUTER_API_KEY=${SECRET}\n`);
  const server = createServer({ dataDir: path.join(root, "data"), orgRoot: path.join(root, "orgs"),
    tokenFile: path.join(root, "config", "engine-token"), keysFile, gflowBin: FAKE, nodetoolUrl: DEAD,
    higgsfieldBin: path.join(root, "no-higgsfield") });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => new Promise((r) => server.close(r)));
  const token = fs.readFileSync(path.join(root, "config", "engine-token"), "utf8").trim();
  const started = Date.now();
  const r = await fetch(`http://127.0.0.1:${server.address().port}/api/readiness`, { headers: { authorization: `Bearer ${token}` } });
  const text = await r.text();
  assert.strictEqual(r.status, 200, text);
  assert.ok(Date.now() - started < 8000, "readiness must not hang");
  assert.ok(!text.includes(SECRET), "a key's value never leaves the engine");
  const by = Object.fromEntries(JSON.parse(text).engines.map((e) => [e.id, e]));
  assert.deepStrictEqual(Object.keys(by), ["openrouter", "higgsfield", "comfy_cloud", "nodetool", "gflow"]);
  assert.deepStrictEqual([by.openrouter.status, by.openrouter.label], ["ready", "OpenRouter: ready"]);
  assert.deepStrictEqual([by.comfy_cloud.status, by.comfy_cloud.ready], ["no_key", false]);
  assert.match(by.comfy_cloud.hint, /COMFY_CLOUD_API_KEY/);
  assert.strictEqual(by.higgsfield.status, "not_installed");
  assert.deepStrictEqual([by.nodetool.status, by.nodetool.ready], ["stopped", false]);
  assert.deepStrictEqual([by.gflow.status, by.gflow.label], ["ready", "Google Flow: ready"]);
  // the readiness route is an engine route: a browser Origin is refused
  const x = await fetch(`http://127.0.0.1:${server.address().port}/api/readiness`,
    { headers: { authorization: `Bearer ${token}`, origin: "http://127.0.0.1:1" } });
  assert.strictEqual(x.status, 403);
});
