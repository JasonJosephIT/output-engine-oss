// Shared campaign stages: input and strategy run once per campaign, as stage jobs, and every other
// job of the campaign waits until both are approved (or skipped).
import { test } from "node:test";
import assert from "node:assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "../server.js";

const FAKE = path.join(path.dirname(fileURLToPath(import.meta.url)), "fake-claude.js");

const start = async (t, campaignJson, mode = "ok") => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "output-stages-"));
  const orgRoot = path.join(root, "orgs"), spring = path.join(orgRoot, "acme", "spring");
  fs.mkdirSync(spring, { recursive: true });
  fs.writeFileSync(path.join(spring, "brief.md"), "Launch Oat Crunch to students in March.");
  if (campaignJson) fs.writeFileSync(path.join(spring, "campaign.json"), JSON.stringify(campaignJson));
  fs.mkdirSync(path.join(orgRoot, "acme", "autumn"));
  fs.writeFileSync(path.join(orgRoot, "acme", "autumn", "campaign.json"), JSON.stringify({ archived: true }));
  fs.mkdirSync(path.join(orgRoot, "acme", "brand-kit"), { recursive: true });
  fs.writeFileSync(path.join(orgRoot, "acme", "brand-kit", "DESIGN.md"), "---\nstatus: locked\n---\n");
  const server = createServer({ dataDir: path.join(root, "data"), orgRoot,
    tokenFile: path.join(root, "engine-token"), claudeBin: FAKE, claudeArgs: [`--fake=${mode}`],
    keysFile: path.join(root, "keys.env") });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => new Promise((r) => server.close(r)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const auth = { authorization: `Bearer ${fs.readFileSync(path.join(root, "engine-token"), "utf8")}` };
  const call = async (method, p, body) => {
    const res = await fetch(base + p, { method, headers: { ...auth, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body) });
    const type = res.headers.get("content-type") || "";
    return { status: res.status, body: type.includes("json") ? await res.json() : await res.text() };
  };
  const waitFor = async (id, state) => {
    const deadline = Date.now() + 15_000;
    let job;
    while (Date.now() < deadline) {
      job = (await call("GET", `/api/jobs/${id}`)).body;
      if (job.state === state) return job;
      await new Promise((r) => setTimeout(r, 25));
    }
    assert.fail(`job stayed ${job.state}, wanted ${state}: ${job.error}`);
  };
  return { call, waitFor, spring, base, auth };
};

const NEW = { campaign: "acme/spring", title: "Hero stills", stages: ["render"], criteria: "Two stills" };

test("a stage run that made nothing cannot be approved, so the next stage stays blocked; it can be skipped", async (t) => {
  const { call, waitFor } = await start(t, undefined, "noitems");
  const [input, strategy] = (await call("POST", "/api/campaigns/acme/spring/stages")).body;
  await call("POST", `/api/jobs/${input.id}/run`);
  assert.deepStrictEqual((await waitFor(input.id, "ready for review")).items, []);
  const no = await call("POST", `/api/jobs/${input.id}/finalize`, { items: [] });
  assert.deepStrictEqual([no.status, no.body.error], [409, "the run made no items: run it again"]);
  assert.strictEqual((await call("POST", `/api/jobs/${strategy.id}/run`)).status, 409);
  assert.strictEqual((await call("POST", `/api/jobs/${input.id}/skip`)).body.skipped, true);
});

test("POST stages makes one input and one strategy draft per campaign, and again returns the same two",
  async (t) => {
  const { call } = await start(t);
  const made = await call("POST", "/api/campaigns/acme/spring/stages");
  assert.strictEqual(made.status, 200);
  assert.deepStrictEqual(made.body.map((j) => [j.kind, j.stage, j.state, j.org, j.campaign]),
    [["stage", "input", "draft", "acme", "spring"], ["stage", "strategy", "draft", "acme", "spring"]]);
  const again = await call("POST", "/api/campaigns/acme/spring/stages");
  assert.deepStrictEqual(again.body.map((j) => j.id), made.body.map((j) => j.id));
  assert.strictEqual((await call("GET", "/api/jobs?campaign=acme/spring")).body.length, 2);
  assert.strictEqual((await call("POST", "/api/campaigns/acme/nope/stages")).status, 404);
  assert.strictEqual((await call("POST", "/api/campaigns/acme/brand-kit/stages")).status, 404);
});

test("the stage routes refuse a browser Origin, and an archived campaign makes no stages", async (t) => {
  const { call, base, auth } = await start(t);
  const [input] = (await call("POST", "/api/campaigns/acme/spring/stages")).body;
  for (const p of ["/api/campaigns/acme/spring/stages", `/api/jobs/${input.id}/skip`])
    assert.strictEqual((await fetch(base + p, { method: "POST", headers: { ...auth, origin: "http://localhost:4317" } })).status, 403, p);
  const refused = await call("POST", "/api/campaigns/acme/autumn/stages");
  assert.deepStrictEqual([refused.status, refused.body.error], [409, "the campaign is archived"]);
});

test("a campaign job refuses to run until both stages are approved; strategy waits on input", async (t) => {
  const { call, waitFor } = await start(t);
  const { body: job } = await call("POST", "/api/jobs", NEW);
  // the first refusal makes the campaign's two stage drafts
  const refused = await call("POST", `/api/jobs/${job.id}/run`);
  assert.deepStrictEqual([refused.status, refused.body.error],
    [409, "campaign stages not approved: input, strategy (their drafts are in the campaign now)"]);
  const drafts = (await call("GET", "/api/jobs?campaign=acme/spring")).body.filter((j) => j.kind === "stage");
  const [input, strategy] = (await call("POST", "/api/campaigns/acme/spring/stages")).body;
  assert.deepStrictEqual(drafts.map((j) => j.id).sort(), [input.id, strategy.id].sort());
  assert.strictEqual((await call("POST", `/api/jobs/${job.id}/run`)).body.error,
    "campaign stages not approved: input, strategy");
  const early = await call("POST", `/api/jobs/${strategy.id}/run`);
  assert.deepStrictEqual([early.status, early.body.error], [409, "campaign stages not approved: input"]);

  // the input stage runs as an agent job told its process prompt and the campaign brief
  assert.strictEqual((await call("POST", `/api/jobs/${input.id}/run`)).status, 200);
  const ready = await waitFor(input.id, "ready for review");
  const report = (await call("GET", `/api/jobs/${input.id}/report/${ready.runs[0].n}`)).body;
  assert.match(report, /You run Gate 0 intake for this campaign/);
  assert.match(report, /Launch Oat Crunch to students in March\./);
  assert.strictEqual((await call("POST", `/api/jobs/${job.id}/run`)).body.error,
    "campaign stages not approved: input, strategy");
  assert.strictEqual((await call("POST", `/api/jobs/${input.id}/finalize`, {})).body.state, "finalized");

  assert.strictEqual((await call("POST", `/api/jobs/${job.id}/run`)).body.error,
    "campaign stages not approved: strategy");
  // a skip stands in for an approval
  const skipped = await call("POST", `/api/jobs/${strategy.id}/skip`);
  assert.deepStrictEqual([skipped.status, skipped.body.state, skipped.body.skipped], [200, "finalized", true]);
  assert.strictEqual((await call("POST", `/api/jobs/${job.id}/run`)).status, 200);
  await waitFor(job.id, "ready for review");
  // only a stage job skips, and a finalized one only once
  assert.strictEqual((await call("POST", `/api/jobs/${job.id}/skip`)).status, 409);
  assert.strictEqual((await call("POST", `/api/jobs/${strategy.id}/skip`)).status, 409);
});

test("a skip is refused while the stage is queued, and drops what a run made", async (t) => {
  const { call, waitFor, spring } = await start(t);
  const [input, strategy] = (await call("POST", "/api/campaigns/acme/spring/stages")).body;
  // strategy skipped first: the campaign still waits on input alone
  assert.strictEqual((await call("POST", `/api/jobs/${strategy.id}/skip`)).status, 200);
  const { body: job } = await call("POST", "/api/jobs", NEW);
  assert.strictEqual((await call("POST", `/api/jobs/${job.id}/run`)).body.error, "campaign stages not approved: input");

  await call("POST", "/api/queue/pause");
  assert.strictEqual((await call("POST", `/api/jobs/${input.id}/run`)).body.state, "queued");
  assert.deepStrictEqual((await call("POST", `/api/jobs/${input.id}/skip`)).body.error, "job is queued");
  await call("POST", "/api/queue/resume");
  const ready = await waitFor(input.id, "ready for review");
  assert.strictEqual(ready.items.length, 2);
  const skipped = (await call("POST", `/api/jobs/${input.id}/skip`)).body;
  assert.deepStrictEqual([skipped.state, skipped.skipped, skipped.items.map((i) => !!i.dropped)],
    ["finalized", true, [true, true]]);
  // finalize's cleanup: the run's log is compressed
  assert.ok(fs.existsSync(path.join(spring, "jobs", input.id, "runs", "1", "stream.jsonl.gz")));
});

test("a brief.md over 64 KB reaches the stage cut at 64 KB", async (t) => {
  const { call, waitFor, spring } = await start(t);
  fs.writeFileSync(path.join(spring, "brief.md"), "a".repeat(64 * 1024) + "TAIL-NEVER-SENT");
  const [input] = (await call("POST", "/api/campaigns/acme/spring/stages")).body;
  await call("POST", `/api/jobs/${input.id}/run`);
  await waitFor(input.id, "ready for review");
  const report = (await call("GET", `/api/jobs/${input.id}/report/1`)).body;
  assert.match(report, /a{65536}/);
  assert.doesNotMatch(report, /TAIL-NEVER-SENT/);
  assert.match(report, /brief\.md is cut at 64 KB/);
});

test("the inbox lists a stage waiting for approval under stages, not review", async (t) => {
  const { call, waitFor } = await start(t);
  const [input] = (await call("POST", "/api/campaigns/acme/spring/stages")).body;
  await call("POST", `/api/jobs/${input.id}/run`);
  await waitFor(input.id, "ready for review");
  const inbox = (await call("GET", "/api/inbox")).body;
  assert.deepStrictEqual([inbox.stages.map((j) => j.id), inbox.review], [[input.id], []]);
});

test('a campaign with campaign.json stages: "off" runs its jobs without stages', async (t) => {
  const { call, waitFor } = await start(t, { stages: "off" });
  const { body: job } = await call("POST", "/api/jobs", NEW);
  assert.strictEqual((await call("POST", `/api/jobs/${job.id}/run`)).status, 200);
  await waitFor(job.id, "ready for review");
});
