import { test } from "node:test";
import assert from "node:assert";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createServer, engineConfig } from "../server.js";
import { fileURLToPath } from "node:url";
import { openCloud } from "../cloud.js";
import { fakeS3, S3_ACCESS, S3_SECRET } from "./fake-s3.js";

const FAKE_CLAUDE = path.join(path.dirname(fileURLToPath(import.meta.url)), "fake-claude.js");

const RUNPOD = "rp-mac-key-0123456789", MGMT = "or-mgmt-key-0123456789";
const OR_KEY = "fk-or-v1-campaign-0123456789";

// One fake for Runpod REST (/v1), Runpod GraphQL (/graphql) and OpenRouter (/api/v1). It records
// every call and answers 401 unless the right bearer and our User-Agent come with it.
// `now` holds the balance and key usage it answers with; a test may change them.
const fakeCloud = async (t, { balance = 20, usage = 0, volumes = [] } = {}) => {
  // billed: the Runpod pod billing records GET /v1/billing/pods answers with
  const calls = [], secrets = [], now = { balance, usage, refuseCreate: false, billed: [], refuseKey: false };
  let n = 0;
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks)) : undefined;
      calls.push({ method: req.method, url: req.url, body });
      const send = (status, obj) => res.writeHead(status, { "content-type": "application/json" })
        .end(JSON.stringify(obj));
      const want = req.url.startsWith("/api/v1") ? MGMT : RUNPOD;
      if (req.headers.authorization !== `Bearer ${want}` || req.headers["user-agent"] !== "output-engine/0.1")
        return send(401, { error: "bad auth" });
      if (req.method === "GET" && req.url === "/v1/networkvolumes") return send(200, volumes);
      if (req.method === "GET" && req.url.startsWith("/v1/billing/pods?")) return send(200, now.billed);
      if (req.method === "POST" && req.url === "/v1/networkvolumes") {
        const v = { id: `vol${++n}`, name: body.name, size: body.size, dataCenterId: body.dataCenterId };
        volumes.push(v);
        return send(200, v);
      }
      if (req.method === "DELETE" && req.url.startsWith("/v1/networkvolumes/")) {
        const i = volumes.findIndex((v) => v.id === req.url.split("/").pop());
        if (i < 0) return send(404, { error: "no such volume" });
        volumes.splice(i, 1);
        return send(200, {});
      }
      if (req.method === "GET" && req.url === "/v1/pods") return send(200, []);
      if (req.method === "POST" && req.url === "/v1/pods") return send(200, { id: "pod1", ...body });
      if (req.method === "POST" && req.url === "/api/v1/keys" && now.refuseKey) return send(500, { error: "down" });
      if (req.method === "POST" && req.url === "/api/v1/keys")
        return send(201, { data: { hash: `hash${++n}`, name: body.name, limit: body.limit }, key: OR_KEY });
      if (/^\/api\/v1\/keys\/[^/]+$/.test(req.url) && ["PATCH", "DELETE"].includes(req.method))
        return send(200, { data: {} });
      if (req.method === "GET" && /^\/api\/v1\/keys\/[^/]+$/.test(req.url))
        return send(200, { data: { usage: now.usage } });
      if (req.method === "POST" && req.url === "/graphql") {
        const q = body.query, v = body.variables || {};
        if (q.includes("clientBalance"))
          return send(200, { data: { myself: { clientBalance: now.balance, currentSpendPerHr: 0.5, spendLimit: 80 } } });
        if (q.includes("secrets")) return send(200, { data: { myself: { secrets } } });
        if (q.includes("secretDelete")) {
          const id = /secretDelete\(id: "([^"]+)"\)/.exec(q)[1];
          secrets.splice(secrets.findIndex((s) => s.id === id), 1);
          return send(200, { data: { secretDelete: null } });
        }
        // a validation error that echoes what it was sent, as GraphQL servers do
        if (q.includes("secretCreate") && now.refuseCreate && v.name.startsWith(now.refuseCreate))
          return send(400, { errors: [{ message: `bad value ${JSON.stringify(v)}` }] });
        if (q.includes("secretCreate")) {
          const s = { id: `sec${++n}`, name: v.name, value: v.value };
          secrets.push(s);
          return send(200, { data: { secretCreate: { id: s.id, name: s.name } } });
        }
      }
      send(404, { error: "no such fake route" });
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => new Promise((r) => server.close(r)));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { calls, secrets, now, urls: { runpodUrl: `${base}/v1`, runpodGraphqlUrl: `${base}/graphql`,
    openrouterUrl: `${base}/api/v1` } };
};

const S3_KEYS = `RUNPOD_S3_ACCESS_KEY=${S3_ACCESS}\nRUNPOD_S3_SECRET=${S3_SECRET}\n`;
const start = async (t, fake, keys = `RUNPOD_API_KEY=${RUNPOD}\nOPENROUTER_MANAGEMENT_KEY=${MGMT}\n${S3_KEYS}`) => {
  const s3 = await fakeS3(t);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "output-cloud-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const orgRoot = path.join(root, "orgs");
  fs.mkdirSync(path.join(orgRoot, "acme", "spring"), { recursive: true });
  // the shared campaign stages (#44) are not under test here
  fs.writeFileSync(path.join(orgRoot, "acme", "spring", "campaign.json"), JSON.stringify({ stages: "off" }));
  fs.mkdirSync(path.join(orgRoot, "acme", "brand-kit"), { recursive: true });
  fs.writeFileSync(path.join(orgRoot, "acme", "brand-kit", "DESIGN.md"), "---\nstatus: locked\n---\n");
  fs.writeFileSync(path.join(root, "keys.env"), keys);
  const config = { dataDir: path.join(root, "data"), orgRoot, tokenFile: path.join(root, "engine-token"),
    keysFile: path.join(root, "keys.env"), claudeBin: FAKE_CLAUDE, claudeArgs: ["--fake=ok"], s3Url: s3.url,
    ...fake.urls };
  const server = createServer(config);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => new Promise((r) => server.close(r)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const auth = { authorization: `Bearer ${fs.readFileSync(config.tokenFile, "utf8")}` };
  const call = async (method, p, body) => {
    const res = await fetch(base + p, { method, headers: { ...auth, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, body: await res.json() };
  };
  return { call, base, auth, root, orgRoot, config, s3, campaignDir: path.join(orgRoot, "acme", "spring") };
};

test("making a campaign cloud creates one EU-RO-1 volume and one capped OpenRouter key, " +
  "keeps the key value out of the org folder, and a second call changes nothing", async (t) => {
  const fake = await fakeCloud(t);
  const { call, root, campaignDir, base, auth } = await start(t, fake);
  fs.writeFileSync(path.join(campaignDir, "spend.json"), JSON.stringify({ cap: 12 }));

  const made = await call("POST", "/api/campaigns/acme/spring/cloud");
  assert.strictEqual(made.status, 200);
  const { since } = made.body.openrouterKey;
  assert.ok(Date.now() - Date.parse(since) < 5000, since);
  const state = { stages: "off", cloud: true, volume: { id: "vol1", dataCenter: "EU-RO-1", sizeGb: 20 },
    openrouterKey: { hash: "hash2", since, secret: true } };
  assert.deepStrictEqual(made.body, state);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(campaignDir, "campaign.json"))), state);
  // the campaign's key is a Runpod secret too, for its rooms
  assert.deepStrictEqual(fake.secrets.map((s) => [s.name, s.value]), [["oe_OPENROUTER_61636d652f737072696e67", OR_KEY]]);
  const calls = fake.calls.length;
  assert.deepStrictEqual(fake.calls.filter((c) => c.url !== "/graphql").map((c) => [c.method, c.url, c.body]), [
    ["GET", "/v1/networkvolumes", undefined],
    ["POST", "/v1/networkvolumes", { name: "oe-v-9467f1c934ec5f77", size: 20, dataCenterId: "EU-RO-1" }],
    ["POST", "/api/v1/keys", { name: "oe-acme-spring", limit: 12 }]]);

  const keyFile = path.join(root, "data", "campaign-keys", "acme__spring.env");
  assert.strictEqual(fs.readFileSync(keyFile, "utf8"), `OPENROUTER_API_KEY=${OR_KEY}\n`);
  assert.strictEqual(fs.statSync(keyFile).mode & 0o777, 0o600);
  const orgFiles = fs.readdirSync(root, { recursive: true }).filter((f) => !f.startsWith("data"))
    .map((f) => path.join(root, f)).filter((f) => fs.statSync(f).isFile());
  for (const f of orgFiles) assert.ok(!fs.readFileSync(f, "utf8").includes(OR_KEY), f);

  const again = await call("POST", "/api/campaigns/acme/spring/cloud");
  assert.deepStrictEqual(again.body, state);
  assert.strictEqual(fake.calls.length, calls);
  assert.strictEqual((await call("POST", "/api/campaigns/acme/nope/cloud")).status, 404);
  // engine routes: a browser page may not call them
  for (const p of ["/api/campaigns/acme/spring/cloud", "/api/cloud/sync-secrets"])
    assert.strictEqual((await fetch(base + p, { method: "POST",
      headers: { ...auth, origin: "http://localhost:4317" } })).status, 403);
});

test("approving spend on a cloud campaign raises its OpenRouter key limit to the new cap", async (t) => {
  const fake = await fakeCloud(t);
  const { call } = await start(t, fake);
  await call("POST", "/api/campaigns/acme/spring/cloud");
  const { body: { id } } = await call("POST", "/api/jobs", { campaign: "acme/spring", title: "Stills",
    stages: ["render"], criteria: "two", estimate: 15 });
  assert.deepStrictEqual((await call("POST", `/api/jobs/${id}/run`)).body.needsApproval,
    { usd: 15, remaining: 10 });
  assert.strictEqual((await call("POST", `/api/jobs/${id}/approve-spend`)).status, 200);
  const deadline = Date.now() + 15_000;
  while (!fake.calls.some((c) => c.method === "PATCH") && Date.now() < deadline)
    await new Promise((r) => setTimeout(r, 20));
  assert.deepStrictEqual(fake.calls.filter((c) => c.method === "PATCH").map((c) => [c.url, c.body]),
    [["/api/v1/keys/hash2", { limit: 15 }]]);
  while ((await call("GET", `/api/jobs/${id}`)).body.state !== "ready for review" && Date.now() < deadline + 3000)
    await new Promise((r) => setTimeout(r, 20));
});

test("sync-secrets pushes only the room keys and each campaign's OpenRouter key to Runpod secrets, " +
  "replacing old ones, and never the Mac's keys", async (t) => {
  const fake = await fakeCloud(t);
  const { call } = await start(t, fake, [`RUNPOD_API_KEY=${RUNPOD}`, `OPENROUTER_MANAGEMENT_KEY=${MGMT}`,
    `RUNPOD_S3_ACCESS_KEY=${S3_ACCESS}`, `RUNPOD_S3_SECRET=${S3_SECRET}`,
    "OPENROUTER_API_KEY=fk-or-mac-0123456789", "KLING_API_KEY=kling-0123456789",
    "HIVE_API_KEY=hive-0123456789", "CLAUDE_CODE_OAUTH_TOKEN=fk-ant-oat-0123456789"].join("\n"));
  // a campaign goes cloud only once the room keys are secrets
  assert.strictEqual((await call("POST", "/api/campaigns/acme/spring/cloud")).status, 409);
  await call("POST", "/api/cloud/sync-secrets");
  await call("POST", "/api/campaigns/acme/spring/cloud");

  const first = await call("POST", "/api/cloud/sync-secrets");
  assert.strictEqual(first.status, 200);
  const synced = ["oe_CLAUDE_CODE_OAUTH_TOKEN", "oe_KLING_API_KEY", "oe_HIVE_API_KEY",
    "oe_OPENROUTER_61636d652f737072696e67"];
  assert.deepStrictEqual(first.body, { synced,
    missing: ["OE_RUNPOD_API_KEY", "TYPESAFE_API_KEY", "ELEVENLABS_API_KEY"] });
  assert.deepStrictEqual(fake.secrets.map((s) => [s.name, s.value]), [
    ["oe_CLAUDE_CODE_OAUTH_TOKEN", "fk-ant-oat-0123456789"], ["oe_KLING_API_KEY", "kling-0123456789"],
    ["oe_HIVE_API_KEY", "hive-0123456789"], ["oe_OPENROUTER_61636d652f737072696e67", OR_KEY]]);

  const ids = fake.secrets.map((s) => s.id);
  assert.deepStrictEqual((await call("POST", "/api/cloud/sync-secrets")).body.synced, synced);
  assert.deepStrictEqual(fake.secrets.map((s) => s.name), synced);
  assert.ok(fake.secrets.every((s) => !ids.includes(s.id)), "old secrets were replaced");
  const sent = JSON.stringify(fake.calls);
  for (const v of [RUNPOD, MGMT, "s3-access-0123456789", "s3-secret-0123456789", "fk-or-mac-0123456789"])
    assert.ok(!sent.includes(v), `${v} was sent`);
});

test("createPod and startPod check the Runpod balance first and refuse with 402 when it can't cover the run; " +
  "createPod refuses a spec that carries a key",
  async (t) => {
    const keysFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "output-cloud-")), "keys.env");
    fs.writeFileSync(keysFile, `RUNPOD_API_KEY=${RUNPOD}\n`);
    const poor = await fakeCloud(t, { balance: 1 });
    const cloudOf = (fake) => openCloud(engineConfig({ keysFile, ...fake.urls }), null);
    await assert.rejects(cloudOf(poor).startPod("pod9", { usdPerHour: 0.89, hours: 2 }),
      { status: 402, message: "Runpod balance $1 can't cover ~$1.78" });
    await assert.rejects(cloudOf(poor).createPod({ name: "render" }, { usdPerHour: 0.89, hours: 2 }),
      { status: 402, message: "Runpod balance $1 can't cover ~$1.78" });
    assert.ok(!poor.calls.some((c) => c.url.startsWith("/v1/pods")));
    await assert.rejects(cloudOf(poor).createPod({ name: "render" }),
      { status: 400, message: "a pod needs { usdPerHour, hours }" });
    await assert.rejects(cloudOf(poor).createPod({ name: "render", env: { K: RUNPOD } }, { usdPerHour: 0.89, hours: 2 }),
      { status: 500, message: "a pod spec may not carry a key from keys.env" });

    const rich = await fakeCloud(t, { balance: 20 });
    const pod = await cloudOf(rich).createPod({ name: "render" }, { usdPerHour: 0.89, hours: 2 });
    assert.strictEqual(pod.id, "pod1");
    assert.deepStrictEqual(rich.calls.map((c) => [c.method, c.url]), [["POST", "/graphql"], ["POST", "/v1/pods"]]);
    assert.deepStrictEqual(rich.calls[1].body, { name: "render" });
  });

test("GET /api/spend adds each cloud campaign's OpenRouter usage, flags drift from the ledger over " +
  "$0.05, and reports the Runpod account once with today's pod billing against the ledger", async (t) => {
  const fake = await fakeCloud(t, { usage: 2.5 });
  const { call, campaignDir } = await start(t, fake);
  await call("POST", "/api/campaigns/acme/spring/cloud");
  const actual = (provider, usd, ts = new Date().toISOString()) => JSON.stringify({ ts, id: "sp-1",
    job: "job-1", run: 1, provider, kind: "actual", usd, note: null });
  // the $4 before the campaign went cloud was paid with the Mac's key, not the campaign's; yesterday's
  // Runpod $2 is not today's
  fs.writeFileSync(path.join(campaignDir, "spend.jsonl"), [actual("openrouter", 4, "2026-10-01T00:00:00Z"),
    actual("openrouter", 1.5), actual("openrouter", 0.5), actual("kling", 1), actual("runpod", 0.3),
    actual("runpod", 2, "2026-10-01T00:00:00Z")].join("\n") + "\n");
  fake.now.billed = [{ amount: 0.25, time: "x" }, { amount: 0.15, time: "y" }];

  const spring = { ref: "acme/spring", cap: 10, spent: 9.3, reserved: 0, waiting: [] };
  const kit = { ref: "acme/brand-kit", cap: 10, spent: 0, reserved: 0, waiting: [] };
  assert.deepStrictEqual((await call("GET", "/api/spend")).body,
    { campaigns: [kit, { ...spring, openrouterUsage: 2.5, drift: 0.5 }],
      runpod: { balance: 20, spendPerHr: 0.5, billedToday: 0.4, ledgerToday: 0.3, drift: 0.1 } });
  const billing = fake.calls.findLast((c) => c.url.startsWith("/v1/billing/"));
  const q = new URL(billing.url, "http://x").searchParams;
  assert.strictEqual(q.get("bucketSize"), "day");
  assert.strictEqual(q.get("startTime"), new Date().toISOString().slice(0, 10) + "T00:00:00.000Z");
  fake.now.usage = 2.04;
  fake.now.billed = [{ amount: 0.32, time: "x" }];
  assert.deepStrictEqual((await call("GET", "/api/spend")).body,
    { campaigns: [kit, { ...spring, openrouterUsage: 2.04 }],
      runpod: { balance: 20, spendPerHr: 0.5, billedToday: 0.32, ledgerToday: 0.3 } });
  assert.ok(fake.calls.filter((c) => c.method === "GET" && c.url.startsWith("/api/")).every((c) => c.url === "/api/v1/keys/hash2"));
  // a campaign archived today still has today's Runpod spend
  const file = path.join(campaignDir, "campaign.json");
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, "utf8")), archived: true }));
  assert.strictEqual((await call("GET", "/api/spend")).body.runpod.ledgerToday, 0.3);
});

test("GET /api/spend makes no cloud calls without a cloud campaign, and shows a cloud error on its row",
  async (t) => {
    const fake = await fakeCloud(t);
    const { call, campaignDir } = await start(t, fake, "");
    assert.deepStrictEqual((await call("GET", "/api/spend")).body.runpod, null);
    assert.strictEqual(fake.calls.length, 0);
    fs.writeFileSync(path.join(campaignDir, "campaign.json"), JSON.stringify({ cloud: true,
      volume: { id: "vol9", dataCenter: "EU-RO-1", sizeGb: 20 }, openrouterKey: { hash: "h9" } }));
    const res = await call("GET", "/api/spend");
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.body.campaigns[1].error, "OPENROUTER_MANAGEMENT_KEY is missing from keys.env");
    assert.deepStrictEqual(res.body.runpod, { error: "RUNPOD_API_KEY is missing from keys.env" });
  });

test("deleteCampaignKey deletes the campaign's OpenRouter key and its local key file", async (t) => {
  const fake = await fakeCloud(t);
  const { call, root, campaignDir, config } = await start(t, fake);
  await call("POST", "/api/campaigns/acme/spring/cloud");
  const cloud = openCloud(engineConfig(config), { campaign: () => ({ path: campaignDir }) });
  await cloud.deleteCampaignKey("acme", "spring");
  assert.deepStrictEqual(fake.calls.at(-1), { method: "DELETE", url: "/api/v1/keys/hash2", body: undefined });
  assert.ok(!fs.existsSync(path.join(root, "data", "campaign-keys", "acme__spring.env")));
  const state = JSON.parse(fs.readFileSync(path.join(campaignDir, "campaign.json")));
  assert.strictEqual(state.openrouterKey, undefined);
  await cloud.deleteCampaignKey("acme", "spring");
  assert.strictEqual(fake.calls.filter((c) => c.method === "DELETE").length, 1);
});

test("a saved key hash whose key file never got written is replaced: the old key goes, a new one is made",
  async (t) => {
    const fake = await fakeCloud(t);
    const { call, root, campaignDir } = await start(t, fake);
    fs.writeFileSync(path.join(campaignDir, "campaign.json"), JSON.stringify({
      volume: { id: "vol9", dataCenter: "EU-RO-1", sizeGb: 20 }, openrouterKey: { hash: "lost", since: "x" } }));
    const made = (await call("POST", "/api/campaigns/acme/spring/cloud")).body;
    assert.strictEqual(made.openrouterKey.hash, "hash1");
    assert.deepStrictEqual(fake.calls.filter((c) => c.url.startsWith("/api/v1/keys")).map((c) => [c.method, c.url]),
      [["DELETE", "/api/v1/keys/lost"], ["POST", "/api/v1/keys"]]);
    assert.strictEqual(fs.readFileSync(path.join(root, "data", "campaign-keys", "acme__spring.env"), "utf8"),
      `OPENROUTER_API_KEY=${OR_KEY}\n`);
  });

test("a volume a lost reply already made is found by name, not made twice; a campaign marked " +
  "not cloud becomes cloud again; a name with __ is refused", async (t) => {
  const fake = await fakeCloud(t, { volumes: [{ id: "volX", name: "oe-v-9467f1c934ec5f77", size: 20,
    dataCenterId: "EU-RO-1" }] });
  const { call, orgRoot, campaignDir } = await start(t, fake);
  fs.writeFileSync(path.join(campaignDir, "campaign.json"), JSON.stringify({ cloud: false }));
  const made = (await call("POST", "/api/campaigns/acme/spring/cloud")).body;
  assert.strictEqual(made.cloud, true);
  assert.deepStrictEqual(made.volume, { id: "volX", dataCenter: "EU-RO-1", sizeGb: 20 });
  assert.ok(!fake.calls.some((c) => c.method === "POST" && c.url === "/v1/networkvolumes"));

  fs.mkdirSync(path.join(orgRoot, "acme", "a__b"), { recursive: true });
  // the org index picks the folder up
  for (const end = Date.now() + 15_000; (await call("POST", "/api/campaigns/acme/a__b/cloud")).status === 404 &&
    Date.now() < end;) await new Promise((r) => setTimeout(r, 25));
  const refused = await call("POST", "/api/campaigns/acme/a__b/cloud");
  assert.strictEqual(refused.status, 400);
});

test("a Runpod error that echoes a secret it was sent never puts the value in the reply", async (t) => {
  const fake = await fakeCloud(t);
  const { call } = await start(t, fake, `RUNPOD_API_KEY=${RUNPOD}\nOPENROUTER_MANAGEMENT_KEY=${MGMT}\n` +
    "KLING_API_KEY=kling-0123456789\n" + S3_KEYS);
  await call("POST", "/api/cloud/sync-secrets");
  await call("POST", "/api/campaigns/acme/spring/cloud");
  fake.now.refuseCreate = "oe_OPENROUTER_"; // the campaign key: its value is not in keys.env
  const res = await call("POST", "/api/cloud/sync-secrets");
  assert.strictEqual(res.status, 502);
  assert.match(res.body.error, /HTTP 400/);
  for (const v of ["kling-0123456789", OR_KEY]) assert.ok(!JSON.stringify(res.body).includes(v), v);
});

test("making a campaign cloud snapshots the brand kit and uploads the snapshot to the volume, " +
  "and no Runpod call sees the S3 keys", async (t) => {
  const fake = await fakeCloud(t);
  const { call, s3, orgRoot, campaignDir } = await start(t, fake);
  fs.mkdirSync(path.join(orgRoot, "acme", "brand-kit", "products", "flakes"), { recursive: true });
  fs.writeFileSync(path.join(orgRoot, "acme", "brand-kit", "products", "flakes", "product.md"), "# flakes\n");
  assert.strictEqual((await call("POST", "/api/campaigns/acme/spring/cloud")).status, 200);
  for (const f of ["DESIGN.md", "products/flakes/product.md"]) {
    const local = fs.readFileSync(path.join(campaignDir, "brand-kit-snapshot", f), "utf8");
    assert.strictEqual(fs.readFileSync(path.join(s3.dir, "vol1", "brand-kit-snapshot", f), "utf8"), local, f);
  }
  assert.deepStrictEqual(s3.calls.map((c) => c.method), ["PUT", "PUT"]);
  assert.ok(!JSON.stringify(fake.calls).includes(S3_SECRET));
});

test("refreshing a cloud campaign's brand kit uploads the new snapshot to its volume", async (t) => {
  const fake = await fakeCloud(t);
  const { call, s3, orgRoot } = await start(t, fake);
  await call("POST", "/api/campaigns/acme/spring/cloud");
  fs.writeFileSync(path.join(orgRoot, "acme", "brand-kit", "DESIGN.md"), "---\nstatus: locked\n---\nnew\n");
  const res = await call("POST", "/api/campaigns/acme/spring/refresh-brand-kit");
  assert.strictEqual(res.status, 200, JSON.stringify(res.body));
  assert.strictEqual(fs.readFileSync(path.join(s3.dir, "vol1", "brand-kit-snapshot", "DESIGN.md"), "utf8"),
    "---\nstatus: locked\n---\nnew\n");
});

test("a missing management key refuses the make with 503 before any volume is made", async (t) => {
  const fake = await fakeCloud(t);
  const { call } = await start(t, fake, `RUNPOD_API_KEY=${RUNPOD}\n${S3_KEYS}`);
  assert.deepStrictEqual(await call("POST", "/api/campaigns/acme/spring/cloud"),
    { status: 503, body: { error: "OPENROUTER_MANAGEMENT_KEY is missing from keys.env" } });
  assert.ok(!fake.calls.some((c) => c.url.startsWith("/v1/networkvolumes")));
});

test("a make whose key step fails keeps the volume in campaign.json, and archive deletes it", async (t) => {
  const fake = await fakeCloud(t, { volumes: [] });
  const { call, campaignDir } = await start(t, fake);
  fake.now.refuseKey = true;
  assert.strictEqual((await call("POST", "/api/campaigns/acme/spring/cloud")).status, 502);
  const file = path.join(campaignDir, "campaign.json");
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(file)).volume, { id: "vol1", dataCenter: "EU-RO-1", sizeGb: 20 });
  // the first archive asks before the volume goes
  assert.deepStrictEqual((await call("POST", "/api/campaigns/acme/spring/archive", {})).body,
    { archived: true, confirm: "delete volume vol1?" });
  assert.deepStrictEqual((await call("POST", "/api/campaigns/acme/spring/archive", { deleteVolume: true })).body,
    { archived: true, deleted: true });
  assert.ok(fake.calls.some((c) => c.method === "DELETE" && c.url === "/v1/networkvolumes/vol1"));
  assert.strictEqual(JSON.parse(fs.readFileSync(file)).volume, undefined);
});

test("archive deletes a volume that exists only by its name oe-v-<sha256 of org/campaign>", async (t) => {
  const fake = await fakeCloud(t, { volumes: [{ id: "volZ", name: "oe-v-9467f1c934ec5f77", size: 20, dataCenterId: "EU-RO-1" },
    { id: "volO", name: "oe-acme-spring", size: 20, dataCenterId: "EU-RO-1" }] });
  const { call } = await start(t, fake);
  assert.deepStrictEqual((await call("POST", "/api/campaigns/acme/spring/archive", { deleteVolume: true })).body,
    { archived: true, deleted: true });
  assert.deepStrictEqual(fake.calls.filter((c) => c.method === "DELETE").map((c) => c.url), ["/v1/networkvolumes/volZ"]);
});

test("acme/spring and ac/me-spring get different volume names: neither archive nor make touches the other's",
  async (t) => {
    // ac/me-spring's volume: the old "oe-<org>-<campaign>" form named both oe-acme-spring
    const fake = await fakeCloud(t, { volumes: [{ id: "volAc", name: "oe-v-20a1bbe518df715f", size: 20,
      dataCenterId: "EU-RO-1" }] });
    const { call, campaignDir } = await start(t, fake);
    assert.deepStrictEqual((await call("POST", "/api/campaigns/acme/spring/archive", { deleteVolume: true })).body,
      { archived: true });
    fs.writeFileSync(path.join(campaignDir, "campaign.json"), JSON.stringify({ stages: "off" }));
    const made = (await call("POST", "/api/campaigns/acme/spring/cloud")).body;
    assert.strictEqual(made.volume.id, "vol1");
    assert.ok(!fake.calls.some((c) => c.method === "DELETE"));
  });

test("a make the balance can't cover (a volume month and a room hour) is refused with 402 before anything is made",
  async (t) => {
    const fake = await fakeCloud(t, { balance: 1.47 });
    const { call } = await start(t, fake);
    const res = await call("POST", "/api/campaigns/acme/spring/cloud");
    assert.strictEqual(res.status, 402);
    assert.match(res.body.error, /can't cover ~\$1\.48/);
    assert.ok(!fake.calls.some((c) => c.url.startsWith("/v1/networkvolumes") || c.url.startsWith("/api/v1/keys")));
  });

test("a make that failed at the key step succeeds on retry on the same volume", async (t) => {
  const fake = await fakeCloud(t);
  const { call } = await start(t, fake);
  fake.now.refuseKey = true;
  assert.strictEqual((await call("POST", "/api/campaigns/acme/spring/cloud")).status, 502);
  fake.now.refuseKey = false;
  const made = await call("POST", "/api/campaigns/acme/spring/cloud");
  assert.strictEqual(made.status, 200);
  assert.strictEqual(made.body.volume.id, "vol1");
  assert.strictEqual(fake.calls.filter((c) => c.method === "POST" && c.url === "/v1/networkvolumes").length, 1);
});
