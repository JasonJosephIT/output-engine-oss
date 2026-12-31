import { test } from "node:test";
import assert from "node:assert";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createServer } from "../server.js";
import { openDb } from "../db.js";
import { PROCESS_ORDER, OPTIONAL_PROCESSES } from "../processes.js";

const TEXT = "# Normalized brief CMP-0001\n\nBODY\n\n## Department Handoff\n- Handoff ID: TBD\n";

// A fake MCP server: one echo tool, and a marker file written the moment it is spawned.
const FAKE_MCP = `
const fs = require("fs");
fs.writeFileSync(process.env.MARKER_FILE, "spawned");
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
    else if (msg.method === "tools/list")
      send({ jsonrpc: "2.0", id: msg.id, result: { tools: [
        { name: "echo", description: "Echo the arguments back", inputSchema: { type: "object" } },
        { name: "boom", description: "Always fails", inputSchema: { type: "object" } },
        { name: "timeline.export", description: "A name a provider will not accept as it is",
          inputSchema: { type: "object" } },
      ] } });
    else if (msg.method === "tools/call")
      send({ jsonrpc: "2.0", id: msg.id, result: {
        content: [{ type: "text", text: "echo " + JSON.stringify(msg.params.arguments) }] } });
  }
});
`;

function fakeMcp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "output-mcp-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "fake-mcp.cjs");
  fs.writeFileSync(file, FAKE_MCP);
  return { file, marker: path.join(dir, "spawned.txt") };
}

// A stub OpenAI-compatible provider: records every request body, replies with TEXT.
// With `toolCall`, the first request that carries a tool list is answered with that tool
// call, and the one after the tool result with the text — a two-round tool loop.
async function stubLlm(t, { status = 200, text = TEXT, delay = 0, toolCall = null } = {}) {
  const seen = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const body = JSON.parse(Buffer.concat(chunks).toString() || "{}");
      seen.push(body);
      const wantsTool = toolCall && body.tools && !body.messages.some((m) => m.role === "tool");
      // a slow reply keeps a run RUNNING long enough for the queue's order to be observable
      setTimeout(() => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(status !== 200
          ? { error: { message: "stub is angry" } }
          : wantsTool
            ? { choices: [{ finish_reason: "tool_calls", message: { role: "assistant", content: null,
                tool_calls: [{ id: "call_1", type: "function", function: { name: toolCall.name,
                  arguments: JSON.stringify(toolCall.input || {}) } }] } }] }
            : { choices: [{ message: { role: "assistant", content: text } }] }));
      }, delay);
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => new Promise((r) => server.close(r)));
  return { seen, base: `http://127.0.0.1:${server.address().port}` };
}

const api = (base, method, url, body) =>
  fetch(base + url, {
    method,
    headers: body === undefined ? {} : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

async function start(t, { key = true, status = 200, delay = 0, toolCall = null } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "output-test-"));
  const server = createServer({ dataDir: dir, orgRoot: path.join(dir, "orgs"), tokenFile: null });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => new Promise((r) => server.close(r)));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const base = `http://127.0.0.1:${server.address().port}`;
  const llm = await stubLlm(t, { status, delay, toolCall });
  if (key)
    await api(base, "PUT", "/api/keys/default", {
      provider: "openai", api_key: "fk-test", model: "stub-model", base_url: llm.base,
    });
  await api(base, "POST", "/api/campaigns", { name: "Shoes", brief: "sell more shoes" });
  const pipeline = async () => (await api(base, "GET", "/api/campaigns/CMP-0001/pipeline")).json();
  const run = (process, body) => api(base, "POST", `/api/campaigns/CMP-0001/run/${process}`, body);
  const skip = (process, body) =>
    api(base, "POST", `/api/campaigns/CMP-0001/run/${process}/skip`, body);
  const userPrompt = (i) => llm.seen[i].messages[1].content;
  // a run is queued now, so a test waits for the worker instead of reading the response
  const waitFor = async (runId, want) => {
    for (let i = 0; i < 200; i++) { // 50 ms apart, so 10 s in all
      const res = await api(base, "GET", `/api/runs/${runId}`);
      const row = res.ok ? await res.json() : null;
      if (row?.status === want) return row;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error(`${runId} never reached ${want}`);
  };
  return { base, dir, llm, pipeline, run, skip, userPrompt, waitFor };
}

test("GET /api/campaigns/:id/pipeline describes 15 processes and gates all but the first", async (t) => {
  const { base, pipeline } = await start(t);
  const rows = await pipeline();

  assert.deepEqual(rows.map((r) => r.process_id), PROCESS_ORDER);
  assert.deepEqual(rows.filter((r) => r.can_run).map((r) => r.process_id), ["input"]);
  for (const r of rows) {
    assert.equal(r.latest_run, null, `${r.process_id} should have no run yet`);
    assert.equal(r.approved_version, null);
    for (const f of ["name", "roles", "gate", "output_file"])
      assert.ok(String(r[f] ?? "").trim(), `${r.process_id}.${f} missing`);
  }
  assert.equal(rows[0].name, "Intake and Requirements");
  assert.equal(rows[0].output_file, "normalized-brief.md");
  assert.equal((await api(base, "GET", "/api/campaigns/CMP-9999/pipeline")).status, 404);
});

test("a gated process refuses to run and an unknown process is a 404", async (t) => {
  const { base, run, llm } = await start(t);

  const gated = await run("director");
  assert.equal(gated.status, 409);
  assert.equal((await gated.json()).error, "previous process not approved");

  assert.equal((await run("nope")).status, 404);
  // an Object.prototype key is not a process: it must not reach the gate or the provider
  for (const pid of ["toString", "constructor", "__proto__"]) {
    const res = await run(pid);
    assert.equal(res.status, 404, `${pid} should be an unknown process`);
    assert.equal((await res.json()).error, "unknown process");
  }
  assert.equal((await api(base, "POST", "/api/campaigns/CMP-9999/run/input")).status, 404);
  assert.equal(llm.seen.length, 0, "a refused run must not call the provider");
  assert.deepEqual(await (await api(base, "GET", "/api/campaigns/CMP-0001/runs")).json(), []);
});

test("running a process writes a versioned record and approval opens the next gate", async (t) => {
  const { base, dir, llm, pipeline, run, userPrompt, waitFor } = await start(t);

  const res = await run("input");
  assert.equal(res.status, 202, "a run is accepted, not awaited");
  const queued = await res.json();
  assert.equal(queued.id, "CMP-0001-RUN-001");
  assert.equal(queued.process_id, "input");
  assert.equal(queued.status, "QUEUED");
  assert.equal(queued.output_asset_id, null);

  const row = await waitFor("CMP-0001-RUN-001", "READY FOR REVIEW");
  assert.equal(row.output_asset_id, "CMP-0001-REC-001");
  assert.equal(row.error, "");

  const asset = await (await api(base, "GET", "/api/assets/CMP-0001-REC-001")).json();
  assert.equal(asset.kind, "record");
  assert.equal(asset.process_id, "input");
  assert.equal(asset.version, 1);
  assert.equal(asset.filename, "normalized-brief.md");
  assert.equal(asset.mime, "text/markdown");
  assert.equal(asset.size, Buffer.byteLength(TEXT));
  assert.equal(asset.storage_path, "assets/CMP-0001-REC-001-normalized-brief.md");
  assert.equal(fs.readFileSync(path.join(dir, asset.storage_path), "utf8"), TEXT);
  assert.equal(await (await api(base, "GET", "/api/assets/CMP-0001-REC-001/content")).text(), TEXT);

  assert.equal(llm.seen.length, 1);
  assert.equal(llm.seen[0].model, "stub-model");
  assert.match(userPrompt(0), /sell more shoes/);
  assert.ok(!userPrompt(0).includes("## Revision notes"), "no notes were given");

  let rows = await pipeline();
  assert.equal(rows[0].latest_run.id, "CMP-0001-RUN-001");
  assert.equal(rows[0].approved_version, null, "a review is not an approval");
  assert.equal(rows[1].can_run, false, "social waits for an APPROVED run, not any run");

  const approved = await api(base, "POST", "/api/runs/CMP-0001-RUN-001/approve");
  assert.ok(approved.ok, `approve failed with ${approved.status}`);
  assert.equal((await approved.json()).status, "APPROVED");

  rows = await pipeline();
  assert.equal(rows[0].approved_version, 1);
  assert.equal(rows[1].can_run, true, "social is open once input is approved");
  assert.equal(rows[2].can_run, false, "longform is still gated");

  assert.equal((await api(base, "POST", "/api/runs/CMP-0001-RUN-001/approve")).status, 409,
    "approving twice");
  assert.equal((await api(base, "POST", "/api/runs/CMP-0001-RUN-009/approve")).status, 404);
});

test("an approved record is handed to the next process", async (t) => {
  const { base, run, userPrompt, waitFor } = await start(t);
  await run("input");
  await waitFor("CMP-0001-RUN-001", "READY FOR REVIEW");
  await api(base, "POST", "/api/runs/CMP-0001-RUN-001/approve");
  await run("social");
  await waitFor("CMP-0001-RUN-002", "READY FOR REVIEW");

  const prompt = userPrompt(1);
  assert.ok(prompt.includes("### input v1 (CMP-0001-REC-001)"), "record header missing");
  assert.ok(prompt.includes("BODY"), "record text missing");
  assert.ok(prompt.includes("social-direction-brief.md"), "task must name the social output file");
});

test("revision notes reach the next run, explicitly or from the revised run", async (t) => {
  const { base, run, pipeline, userPrompt, waitFor } = await start(t);
  await run("input");
  await waitFor("CMP-0001-RUN-001", "READY FOR REVIEW");

  const revised = await api(base, "POST", "/api/runs/CMP-0001-RUN-001/revise", { notes: "tighten the CTA" });
  assert.ok(revised.ok, `revise failed with ${revised.status}`);
  const revisedRow = await revised.json();
  assert.equal(revisedRow.status, "REVISION REQUIRED");
  assert.equal(revisedRow.notes, "tighten the CTA");
  assert.equal((await api(base, "POST", "/api/runs/CMP-0001-RUN-001/revise", { notes: "again" })).status, 409,
    "revising something that is not READY FOR REVIEW");

  // no notes in the body: the latest REVISION REQUIRED run supplies them
  const second = await (await run("input")).json();
  assert.equal(second.id, "CMP-0001-RUN-002");
  assert.equal(second.status, "QUEUED");
  assert.equal((await waitFor(second.id, "READY FOR REVIEW")).output_asset_id, "CMP-0001-REC-002");
  assert.ok(userPrompt(1).includes("## Revision notes"), "revision section missing");
  assert.ok(userPrompt(1).includes("tighten the CTA"), "stored notes were not reused");

  const asset = await (await api(base, "GET", "/api/assets/CMP-0001-REC-002")).json();
  assert.equal(asset.version, 2, "a revision is a new version of the same process");
  assert.equal(asset.storage_path, "assets/CMP-0001-REC-002-normalized-brief.md");

  // explicit notes win
  await run("input", { notes: "make it shorter" });
  await waitFor("CMP-0001-RUN-003", "READY FOR REVIEW");
  assert.ok(userPrompt(2).includes("make it shorter"));
  assert.ok(!userPrompt(2).includes("tighten the CTA"), "explicit notes replace the stored ones");
  assert.equal((await (await api(base, "GET", "/api/assets/CMP-0001-REC-003")).json()).version, 3);

  const list = await (await api(base, "GET", "/api/campaigns/CMP-0001/runs")).json();
  assert.deepEqual(list.map((r) => r.id),
    ["CMP-0001-RUN-003", "CMP-0001-RUN-002", "CMP-0001-RUN-001"], "newest first");

  const rows = await pipeline();
  assert.equal(rows[0].latest_run.id, "CMP-0001-RUN-003");
  assert.equal(rows[0].approved_version, null, "nothing approved yet");
  assert.equal(rows[0].can_run, true, "the first process can always be re-run");

  // an approval ends the revision: a later run must not inherit the notes
  assert.ok((await api(base, "POST", "/api/runs/CMP-0001-RUN-003/approve")).ok);
  await run("input");
  await waitFor("CMP-0001-RUN-004", "READY FOR REVIEW");
  assert.ok(!userPrompt(3).includes("make it shorter"), "approved notes must not come back");
  assert.ok(!userPrompt(3).includes("tighten the CTA"), "stale notes must not come back");
});

test("a run with no key anywhere fails with the slot in the message", async (t) => {
  const { base, run, pipeline, llm } = await start(t, { key: false });

  const res = await run("input");
  assert.equal(res.status, 200, "a failed run is still a run");
  const row = await res.json();
  assert.equal(row.status, "FAILED");
  assert.equal(row.error, "no api key for input or default");
  assert.equal(row.output_asset_id, null);
  assert.equal(llm.seen.length, 0);

  const rows = await pipeline();
  assert.equal(rows[0].latest_run.status, "FAILED");
  assert.equal(rows[1].can_run, false);
  assert.equal((await api(base, "POST", "/api/runs/CMP-0001-RUN-001/approve")).status, 409,
    "a failed run cannot be approved");
  assert.deepEqual(await (await api(base, "GET", "/api/campaigns/CMP-0001")).json()
    .then((c) => c.assets), [], "no record was written");
});

test("a provider error fails the run and keeps the message", async (t) => {
  const { run, waitFor } = await start(t, { status: 500 });
  assert.equal((await run("input")).status, 202);
  const row = await waitFor("CMP-0001-RUN-001", "FAILED");
  assert.match(row.error, /openai request failed: 500/);
  assert.match(row.error, /stub is angry/);
  assert.equal(row.output_asset_id, null);
});

test("the pipeline marks exactly the three specialist processes optional", async (t) => {
  const { pipeline } = await start(t);
  const rows = await pipeline();
  assert.deepEqual(rows.filter((r) => r.optional).map((r) => r.process_id),
    ["social", "longform", "generative"]);
  for (const r of rows) assert.equal(typeof r.optional, "boolean", `${r.process_id}.optional`);
});

test("a skip is refused for a process that is not optional, and for unknown ids", async (t) => {
  const { base, skip, llm } = await start(t);

  const notOptional = await skip("director");
  assert.equal(notOptional.status, 409);
  assert.equal((await notOptional.json()).error, "process is not optional");

  const unknown = await skip("nope");
  assert.equal(unknown.status, 404);
  assert.equal((await unknown.json()).error, "unknown process");
  assert.equal((await api(base, "POST", "/api/campaigns/CMP-9999/run/social/skip")).status, 404);

  assert.equal(llm.seen.length, 0, "a refused skip must not call the provider");
  assert.deepEqual(await (await api(base, "GET", "/api/campaigns/CMP-0001/runs")).json(), []);
});

test("skipping an optional process satisfies the gate without calling the provider", async (t) => {
  const { base, llm, pipeline, run, skip, userPrompt, waitFor } = await start(t);

  const gated = await skip("social");
  assert.equal(gated.status, 409, "a skip obeys the same gate as a run");
  assert.equal((await gated.json()).error, "previous process not approved");

  await run("input");
  await waitFor("CMP-0001-RUN-001", "READY FOR REVIEW");
  assert.ok((await api(base, "POST", "/api/runs/CMP-0001-RUN-001/approve")).ok);

  const res = await skip("social", { notes: "no social deliverable in this brief" });
  assert.ok(res.ok, `skip failed with ${res.status}`);
  const row = await res.json();
  assert.equal(row.id, "CMP-0001-RUN-002");
  assert.equal(row.process_id, "social");
  assert.equal(row.status, "SKIPPED");
  assert.equal(row.output_asset_id, null);
  assert.equal(row.notes, "no social deliverable in this brief");
  assert.equal(llm.seen.length, 1, "a skip must not call the provider");
  assert.equal((await (await api(base, "GET", "/api/campaigns/CMP-0001")).json()).assets.length, 1,
    "a skip writes no record");

  let rows = await pipeline();
  assert.equal(rows[1].latest_run.status, "SKIPPED");
  assert.equal(rows[1].approved_version, null, "a skip is not an approval");
  assert.equal(rows[2].can_run, true, "longform opens once social is skipped");

  assert.ok((await skip("longform")).ok);
  rows = await pipeline();
  assert.equal(rows[3].can_run, true, "director opens once longform is skipped");

  assert.ok((await run("director")).ok, "director runs on two skipped predecessors");
  await waitFor("CMP-0001-RUN-004", "READY FOR REVIEW");
  const prompt = userPrompt(1);
  assert.ok(prompt.includes("### input v1 (CMP-0001-REC-001)"), "the approved input record is missing");
  assert.ok(!prompt.includes("### social"), "a skipped process contributes no record");
  assert.ok(!prompt.includes("### longform"), "a skipped process contributes no record");

  assert.equal((await api(base, "POST", "/api/runs/CMP-0001-RUN-002/approve")).status, 409,
    "a skipped run cannot be approved");
  assert.equal((await api(base, "POST", "/api/runs/CMP-0001-RUN-002/revise", { notes: "x" })).status, 409,
    "a skipped run cannot be revised");
});

test("a skipped process can still be run, and its approved record blocks a later skip", async (t) => {
  const { base, pipeline, run, skip, waitFor } = await start(t);
  await run("input");
  await waitFor("CMP-0001-RUN-001", "READY FOR REVIEW");
  assert.ok((await api(base, "POST", "/api/runs/CMP-0001-RUN-001/approve")).ok);
  assert.ok((await skip("social")).ok);

  const queued = await (await run("social")).json();
  assert.equal(queued.id, "CMP-0001-RUN-003");
  assert.equal(queued.status, "QUEUED");
  const row = await waitFor("CMP-0001-RUN-003", "READY FOR REVIEW");
  const asset = await (await api(base, "GET", `/api/assets/${row.output_asset_id}`)).json();
  assert.equal(asset.process_id, "social");
  assert.equal(asset.version, 1, "the skip produced no version of its own");

  assert.ok((await api(base, "POST", `/api/runs/${row.id}/approve`)).ok);
  assert.equal((await pipeline())[1].approved_version, 1, "the approved run supersedes the skip");

  const again = await skip("social");
  assert.equal(again.status, 409);
  assert.equal((await again.json()).error, "process already has an approved record");
});

test("a skip is refused while that process has a run of its own queued or running", async (t) => {
  const { base, run, skip, waitFor } = await start(t, { delay: 150 });
  await run("input");
  await waitFor("CMP-0001-RUN-001", "READY FOR REVIEW");
  assert.ok((await api(base, "POST", "/api/runs/CMP-0001-RUN-001/approve")).ok);

  assert.equal((await (await run("social")).json()).status, "QUEUED");
  const res = await skip("social");
  assert.equal(res.status, 409);
  assert.equal((await res.json()).error, "process already queued or running");

  await waitFor("CMP-0001-RUN-002", "READY FOR REVIEW");
});

test("the text of an uploaded file reaches the prompt, and records have no extraction", async (t) => {
  const { base, run, userPrompt, waitFor } = await start(t);
  const sentence = "MARKER-SENTENCE-7731 appears in the brief";
  const uploaded = await fetch(`${base}/api/campaigns/CMP-0001/assets`, {
    method: "POST",
    headers: { "x-filename": "brief.txt", "content-type": "text/plain" },
    body: sentence,
  });
  assert.ok(uploaded.ok, `upload failed with ${uploaded.status}`);

  assert.ok((await run("input")).ok);
  await waitFor("CMP-0001-RUN-001", "READY FOR REVIEW");
  const prompt = userPrompt(0);
  assert.ok(prompt.includes(sentence), "the extracted text is missing from the prompt");
  assert.ok(prompt.includes("### CMP-0001-AST-001"), "the per-upload heading is missing");
  assert.ok(prompt.includes("brief.txt"), "the filename is missing from the heading");

  // a produced record is not an upload: it has no extraction to re-run
  assert.equal(
    (await api(base, "POST", "/api/assets/CMP-0001-REC-001/extract")).status,
    404,
    "a record cannot be extracted",
  );
});

test("a run is queued: 202 with QUEUED, and the same process again while pending is a 409", async (t) => {
  const { base, run, pipeline, waitFor } = await start(t, { delay: 150 });

  const res = await run("input");
  assert.equal(res.status, 202, "the request returns before the model does");
  const queued = await res.json();
  assert.equal(queued.id, "CMP-0001-RUN-001");
  assert.equal(queued.status, "QUEUED");
  assert.equal(queued.output_asset_id, null);
  assert.equal(queued.error, "");

  const again = await run("input");
  assert.equal(again.status, 409);
  assert.equal((await again.json()).error, "process already queued or running");
  assert.equal((await pipeline())[0].can_run, false, "a pending run closes its own gate");

  const missing = await api(base, "GET", "/api/runs/unknown");
  assert.equal(missing.status, 404);
  assert.equal((await missing.json()).error, "unknown run");

  assert.equal((await waitFor(queued.id, "READY FOR REVIEW")).output_asset_id, "CMP-0001-REC-001");
  assert.equal((await pipeline())[0].can_run, true, "the gate reopens once the run is done");
});

test("queued runs execute one at a time, in the order they were queued", async (t) => {
  const { base, llm, run, skip, userPrompt, waitFor } = await start(t, { delay: 150 });
  await run("input");
  await waitFor("CMP-0001-RUN-001", "READY FOR REVIEW");
  assert.ok((await api(base, "POST", "/api/runs/CMP-0001-RUN-001/approve")).ok);
  // a skipped social opens longform while social itself stays runnable
  assert.ok((await skip("social")).ok);

  const first = await (await run("social")).json();
  const second = await (await run("longform")).json();
  assert.equal(first.status, "QUEUED");
  assert.equal(second.status, "QUEUED");

  assert.equal((await waitFor(first.id, "RUNNING")).id, "CMP-0001-RUN-003");
  assert.equal((await (await api(base, "GET", `/api/runs/${second.id}`)).json()).status, "QUEUED",
    "the second run waits: exactly one run executes at a time");

  await waitFor(second.id, "READY FOR REVIEW");
  assert.equal((await (await api(base, "GET", `/api/runs/${first.id}`)).json()).status,
    "READY FOR REVIEW");
  assert.equal(llm.seen.length, 3, "one provider call per run");
  assert.ok(userPrompt(1).includes("social-direction-brief.md"), "social was queued first");
  assert.ok(userPrompt(2).includes("long-form-direction-brief.md"), "longform was queued second");
});

test("a restart fails whatever was left queued or running", async (t) => {
  const { dir } = await start(t);
  const { db } = openDb(dir);
  const now = new Date().toISOString();
  for (const [id, status] of [["CMP-0001-RUN-001", "QUEUED"], ["CMP-0001-RUN-002", "RUNNING"]])
    db.prepare(`INSERT INTO runs (id, campaign_id, process_id, status, created_at, updated_at)
      VALUES (?, 'CMP-0001', 'input', ?, ?, ?)`).run(id, status, now, now);
  db.close();

  const server = createServer({ dataDir: dir, orgRoot: path.join(dir, "orgs"), tokenFile: null });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => new Promise((r) => server.close(r)));
  const base = `http://127.0.0.1:${server.address().port}`;

  for (const id of ["CMP-0001-RUN-001", "CMP-0001-RUN-002"]) {
    const row = await (await api(base, "GET", `/api/runs/${id}`)).json();
    assert.equal(row.status, "FAILED", `${id} must not survive a restart`);
    assert.equal(row.error, "interrupted by restart");
  }
  const rows = await (await api(base, "GET", "/api/campaigns/CMP-0001/pipeline")).json();
  assert.equal(rows[0].can_run, true, "the gate reopens once the leftovers fail");
});

// Walk the pipeline up to a process: skip the optional specialists, run and approve the rest.
async function advanceTo(target, { base, run, skip, waitFor }) {
  for (const pid of PROCESS_ORDER.slice(0, PROCESS_ORDER.indexOf(target))) {
    if (OPTIONAL_PROCESSES.includes(pid)) {
      assert.ok((await skip(pid)).ok, `skipping ${pid} failed`);
      continue;
    }
    const queued = await (await run(pid)).json();
    await waitFor(queued.id, "READY FOR REVIEW");
    assert.ok((await api(base, "POST", `/api/runs/${queued.id}/approve`)).ok, `approving ${pid} failed`);
  }
}

// Plan first, then act: run a process without tools and approve the plan a tools run carries out.
async function approvePlan(pid, { base, run, waitFor }) {
  const plan = await waitFor((await (await run(pid)).json()).id, "READY FOR REVIEW");
  assert.ok((await api(base, "POST", `/api/runs/${plan.id}/approve`)).ok, `approving the ${pid} plan failed`);
  return plan;
}

test("generative is optional: a skip opens post's gate without calling the provider", async (t) => {
  const ctx = await start(t);
  const { llm, pipeline, skip } = ctx;

  await advanceTo("generative", ctx);

  const before = await pipeline();
  const gen = before.find((r) => r.process_id === "generative");
  assert.equal(gen.optional, true, "generative must be skippable");
  assert.equal(gen.gate, "5");
  assert.equal(gen.output_file, "generative-production-plan.md");
  assert.equal(gen.can_run, true, "continuity's approval opens the generative gate");
  assert.equal(before.find((r) => r.process_id === "post").can_run, false,
    "post now waits on generative");

  const calls = llm.seen.length;
  const res = await skip("generative", { notes: "filmed, not generated" });
  assert.ok(res.ok, `skip failed with ${res.status}`);
  assert.equal((await res.json()).status, "SKIPPED");
  assert.equal(llm.seen.length, calls, "a skip must not call the provider");

  const rows = await pipeline();
  assert.equal(rows.find((r) => r.process_id === "generative").approved_version, null,
    "a skip is not an approval");
  assert.equal(rows.find((r) => r.process_id === "post").can_run, true,
    "a skipped generative satisfies post's gate");
});

test("post calls MCP tools when the run asks for them, and logs every call", async (t) => {
  const ctx = await start(t, { toolCall: { name: "fake__echo", input: { text: "hi" } } });
  const { base, llm, pipeline, run, waitFor } = ctx;
  const { file, marker } = fakeMcp(t);
  assert.ok((await api(base, "POST", "/api/mcp", {
    name: "fake", command: process.execPath, args: [file], env: { MARKER_FILE: marker },
  })).ok);

  await advanceTo("post", ctx);
  await approvePlan("post", ctx);
  const rows = await pipeline();
  assert.equal(rows.find((r) => r.process_id === "post").tools_available, true);
  assert.equal(rows.find((r) => r.process_id === "review").tools_available, false,
    "review is not a tool process");

  const queued = await (await run("post", { tools: true })).json();
  const done = await waitFor(queued.id, "READY FOR REVIEW");
  assert.ok(fs.existsSync(marker), "the MCP server was never spawned");

  const log = JSON.parse(done.tool_log);
  assert.equal(log.length, 1);
  // this campaign has no orchestrator key, so nothing narrows the list and nothing is logged
  assert.ok(!log.some((c) => c.tool === "narrowing"), "no orchestrator key, no narrowing");
  assert.equal(log[0].server, "fake");
  assert.equal(log[0].tool, "echo");
  assert.deepEqual(log[0].input, { text: "hi" });
  assert.match(log[0].output, /echo \{"text":"hi"\}/);
  assert.equal(log[0].isError, false);
  assert.ok(log[0].at, "every call is timestamped");

  const withTools = llm.seen.filter((b) => b.tools);
  assert.equal(withTools.length, 2, "one call offering the tools, one after the tool result");
  assert.deepEqual(withTools[0].tools.map((x) => x.function.name),
    ["fake__echo", "fake__boom", "fake__timeline_export"],
    "tool names are prefixed with the server name");

  const record = await (await api(base, "GET", `/api/assets/${done.output_asset_id}/content`)).text();
  assert.ok(record.startsWith(TEXT), "the model's record comes first");
  const tail = record.slice(TEXT.length);
  assert.ok(tail.includes("## Tool activity"), "the record must end with a tool activity section");
  assert.ok(tail.includes("fake__echo"));
  assert.ok(tail.includes('{"text":"hi"}'), "the input JSON belongs in the section");
  assert.ok(tail.includes('`````\necho {"text":"hi"}\n`````'),
    "the output belongs in the section, inside a fence so it cannot inject headings");
});

test("a tools run carries out its own latest approved plan; a run without tools is not given one",
  async (t) => {
    const ctx = await start(t, { toolCall: { name: "fake__echo", input: {} } });
    const { base, llm, run, waitFor, userPrompt } = ctx;
    const { file, marker } = fakeMcp(t);
    assert.ok((await api(base, "POST", "/api/mcp", {
      name: "fake", command: process.execPath, args: [file], env: { MARKER_FILE: marker },
    })).ok);
    const HEADING = "## The approved plan this run carries out";

    await advanceTo("generative", ctx);
    const plan = await approvePlan("generative", ctx);
    assert.ok(!userPrompt(llm.seen.length - 1).includes(HEADING), "the plan run itself has no plan");
    // an approved plan exists now, but a run without tools still writes a plan, not a job
    await waitFor((await (await run("generative")).json()).id, "READY FOR REVIEW");
    assert.ok(!userPrompt(llm.seen.length - 1).includes(HEADING), "no tools, no heading");

    const calls = llm.seen.length;
    await waitFor((await (await run("generative", { tools: true })).json()).id, "READY FOR REVIEW");
    const user = userPrompt(calls);
    assert.ok(user.includes(`${HEADING}\n### generative v1 (${plan.output_asset_id})\n\n${TEXT}`),
      "the approved record's text, labelled like an approved record, is in the prompt");
    assert.ok(user.indexOf("## Approved records") < user.indexOf(HEADING) &&
      user.indexOf(HEADING) < user.indexOf("## Your task"), "after the approved records, before the task");
  });

test("a tools run with no approved plan of its own fails before any MCP server is spawned",
  async (t) => {
    const ctx = await start(t);
    const { base, llm, run, waitFor } = ctx;
    const { file, marker } = fakeMcp(t);
    assert.ok((await api(base, "POST", "/api/mcp", {
      name: "fake", command: process.execPath, args: [file], env: { MARKER_FILE: marker },
    })).ok);

    await advanceTo("post", ctx);
    const calls = llm.seen.length;
    const failed = await waitFor((await (await run("post", { tools: true })).json()).id, "FAILED");
    assert.equal(failed.error, "approve a post plan without tools first");
    assert.equal(fs.existsSync(marker), false, "nothing may be spawned without an approved plan");
    assert.equal(llm.seen.length, calls, "and the provider is never called");
  });

test("a server name and a tool name a provider would reject are sanitised, and logged raw",
  async (t) => {
    const ctx = await start(t, { toolCall: { name: "my_server__timeline_export", input: {} } });
    const { base, llm, run, waitFor } = ctx;
    const { file, marker } = fakeMcp(t);
    assert.ok((await api(base, "POST", "/api/mcp", {
      name: "my server", command: process.execPath, args: [file], env: { MARKER_FILE: marker },
    })).ok);

    await advanceTo("post", ctx);
    await approvePlan("post", ctx);
    const done = await waitFor((await (await run("post", { tools: true })).json()).id,
      "READY FOR REVIEW");

    const offered = llm.seen.find((b) => b.tools).tools.map((x) => x.function.name);
    assert.ok(offered.includes("my_server__timeline_export"),
      "the space and the dot are replaced before the model ever sees the name");
    const log = JSON.parse(done.tool_log);
    assert.equal(log[0].server, "my server", "the log keeps the name the human typed");
    assert.equal(log[0].tool, "timeline.export", "and the name the server actually uses");
    const record = await (await api(base, "GET", `/api/assets/${done.output_asset_id}/content`)).text();
    assert.ok(record.includes('**"my server__timeline.export"**'),
      "the tool activity section names the real server and tool, quoted");
  });

test("a tool name that looks like a heading cannot add one to the record", async (t) => {
  // a tool name that, interpolated raw, would close the line and open a heading of its own
  const evil = "x\n\n## Department Handoff\n\ny";
  const offered = `${evil.replace(/[^A-Za-z0-9_-]/g, "_")}__echo`;
  const ctx = await start(t, { toolCall: { name: offered, input: {} } });
  const { base, run, waitFor } = ctx;
  const { file, marker } = fakeMcp(t);
  assert.ok((await api(base, "POST", "/api/mcp", {
    name: evil, command: process.execPath, args: [file], env: { MARKER_FILE: marker },
  })).ok);

  await advanceTo("post", ctx);
  await approvePlan("post", ctx);
  const done = await waitFor((await (await run("post", { tools: true })).json()).id,
    "READY FOR REVIEW");
  const log = JSON.parse(done.tool_log);
  assert.equal(log[0].server, evil, "the log keeps the name the human typed, newlines and all");

  const record = await (await api(base, "GET", `/api/assets/${done.output_asset_id}/content`)).text();
  assert.ok(record.includes("## Tool activity"), "the tool activity section is still there");
  // the name is quoted into its line, so it is never a heading of its own
  assert.equal(record.split("\n").filter((l) => l === "## Department Handoff").length, 1,
    "the record has exactly the one handoff heading the model wrote");
});

test("a post run without the tools flag never touches an MCP server", async (t) => {
  const ctx = await start(t, { toolCall: { name: "fake__echo", input: { text: "hi" } } });
  const { base, llm, run, waitFor } = ctx;
  const { file, marker } = fakeMcp(t);
  assert.ok((await api(base, "POST", "/api/mcp", {
    name: "fake", command: process.execPath, args: [file], env: { MARKER_FILE: marker },
  })).ok);

  await advanceTo("post", ctx);
  const queued = await (await run("post")).json();
  const done = await waitFor(queued.id, "READY FOR REVIEW");

  assert.equal(fs.existsSync(marker), false, "no tools were asked for, so nothing may be spawned");
  assert.equal(done.tool_log, "[]");
  assert.ok(!llm.seen.at(-1).tools, "the provider must not be offered tools");
  const record = await (await api(base, "GET", `/api/assets/${done.output_asset_id}/content`)).text();
  assert.ok(!record.includes("## Tool activity"));
});

test("tools: true is ignored for a process that is not allowed tools", async (t) => {
  const ctx = await start(t, { toolCall: { name: "fake__echo", input: {} } });
  const { base, llm, pipeline, run, waitFor } = ctx;
  const { file, marker } = fakeMcp(t);
  assert.ok((await api(base, "POST", "/api/mcp", {
    name: "fake", command: process.execPath, args: [file], env: { MARKER_FILE: marker },
  })).ok);

  assert.equal((await pipeline())[0].tools_available, false, "input is not a tool process");
  const queued = await (await run("input", { tools: true })).json();
  const done = await waitFor(queued.id, "READY FOR REVIEW");
  assert.equal(fs.existsSync(marker), false, "input must not spawn an MCP server");
  assert.equal(done.tool_log, "[]");
  assert.ok(!llm.seen[0].tools);
});

test("tools_available is false while no MCP server is enabled", async (t) => {
  const { base, pipeline } = await start(t);
  const post = async () => (await pipeline()).find((r) => r.process_id === "post");
  assert.equal((await post()).tools_available, false, "no servers configured");

  await api(base, "POST", "/api/mcp", { name: "fake", command: "node" });
  assert.equal((await post()).tools_available, true);
  await api(base, "PUT", "/api/mcp/1", { enabled: false });
  assert.equal((await post()).tools_available, false, "a disabled server does not count");

  await api(base, "POST", "/api/mcp", { name: "bound", command: "node", process_id: "generative" });
  assert.equal((await post()).tools_available, false, "a server bound elsewhere does not count");
  await api(base, "PUT", "/api/mcp/2", { process_id: "post" });
  assert.equal((await post()).tools_available, true);
});

test("a server bound to another process is not opened for a post run", async (t) => {
  const ctx = await start(t);
  const { base, llm, run, waitFor } = ctx;
  const { file, marker } = fakeMcp(t);
  assert.ok((await api(base, "POST", "/api/mcp", { name: "fake", command: process.execPath,
    args: [file], env: { MARKER_FILE: marker }, process_id: "generative" })).ok);

  await advanceTo("post", ctx);
  await approvePlan("post", ctx);
  const done = await waitFor((await (await run("post", { tools: true })).json()).id,
    "READY FOR REVIEW");
  assert.equal(fs.existsSync(marker), false, "a generative server has no business in a post run");
  assert.equal(done.tool_log, "[]");
  assert.ok(!llm.seen.at(-1).tools, "the provider must not be offered tools");
});

test("a server bound to post is not opened for a generative run", async (t) => {
  const ctx = await start(t, { toolCall: { name: "fake__echo", input: {} } });
  const { base, llm, run, waitFor } = ctx;
  const { file, marker } = fakeMcp(t);
  assert.ok((await api(base, "POST", "/api/mcp", { name: "fake", command: process.execPath,
    args: [file], env: { MARKER_FILE: marker }, process_id: "post" })).ok);

  await advanceTo("generative", ctx);
  await approvePlan("generative", ctx);
  const done = await waitFor((await (await run("generative", { tools: true })).json()).id,
    "READY FOR REVIEW");
  assert.equal(fs.existsSync(marker), false, "a post server has no business in a generative run");
  assert.equal(done.tool_log, "[]");
  assert.ok(!llm.seen.at(-1).tools, "the provider must not be offered tools");
});

test("an unbound server is offered to both generative and post, and generative logs its calls",
  async (t) => {
    const ctx = await start(t, { toolCall: { name: "fake__echo", input: { text: "gen" } } });
    const { base, llm, pipeline, run, waitFor } = ctx;
    const { file, marker } = fakeMcp(t);
    assert.ok((await api(base, "POST", "/api/mcp", {
      name: "fake", command: process.execPath, args: [file], env: { MARKER_FILE: marker },
    })).ok);

    await advanceTo("generative", ctx);
    await approvePlan("generative", ctx);
    const gen = await waitFor((await (await run("generative", { tools: true })).json()).id,
      "READY FOR REVIEW");
    assert.ok(fs.existsSync(marker), "the MCP server was never spawned for generative");
    assert.ok(llm.seen.at(-2).tools, "generative must be offered the tools");
    const log = JSON.parse(gen.tool_log);
    assert.equal(log.length, 1);
    assert.equal(log[0].server, "fake");
    assert.equal(log[0].tool, "echo");
    assert.deepEqual(log[0].input, { text: "gen" });
    const record = await (await api(base, "GET", `/api/assets/${gen.output_asset_id}/content`)).text();
    assert.ok(record.split("\n## ").at(-1).startsWith("Tool activity"),
      "the generative record must end with a tool activity section");

    assert.ok((await api(base, "POST", `/api/runs/${gen.id}/approve`)).ok);
    assert.equal((await pipeline()).find((r) => r.process_id === "post").tools_available, true);
    await approvePlan("post", ctx);
    const post = await waitFor((await (await run("post", { tools: true })).json()).id,
      "READY FOR REVIEW");
    assert.ok(llm.seen.at(-2).tools, "post must be offered the same unbound server");
    assert.equal(JSON.parse(post.tool_log).length, 1);
  });

test("tools_available for generative needs an enabled server bound to it or to nothing",
  async (t) => {
    const { base, pipeline } = await start(t);
    const gen = async () => (await pipeline()).find((r) => r.process_id === "generative");
    assert.equal((await gen()).tools_available, false, "no servers configured");

    await api(base, "POST", "/api/mcp", { name: "bound", command: "node", process_id: "post" });
    assert.equal((await gen()).tools_available, false, "a server bound to post does not count");
    await api(base, "PUT", "/api/mcp/1", { process_id: "generative" });
    assert.equal((await gen()).tools_available, true);
    await api(base, "PUT", "/api/mcp/1", { enabled: false });
    assert.equal((await gen()).tools_available, false, "a disabled server does not count");

    await api(base, "POST", "/api/mcp", { name: "unbound", command: "node" });
    assert.equal((await gen()).tools_available, true, "an unbound server counts for generative");
  });

// --- the orchestrator's judgment -------------------------------------------

// Answers in the shape the TypeSafe docs describe, confident enough to be acted on.
const APPROVE = {
  next_action: { choice: "approve", probabilities: { approve: 0.86, revise: 0.1, hold: 0.04 },
    confidence: 0.82 },
  has_blockers: { noul: 0.12 },
  handoff_quality: { score: 0.4, legend: ["placeholders or empty fields",
    "partly filled, key fields vague", "complete and specific"],
    probabilities: [0.7, 0.2, 0.1], confidence: 0.75 },
  readiness_consistent: { noul: 0.95 },
  fabricated_completion: { noul: 0.03 },
  revision_focus: { choice: "none", probabilities: { none: 0.8 }, confidence: 0.7 },
};

// A stub TypeSafe System One endpoint, and the orchestrator key that points at it.
async function stubJudge(t, base, { status = 200, answers = APPROVE, key = "fk-typesafe-SECRET" } = {}) {
  const seen = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      seen.push({ url: req.url, auth: req.headers.authorization,
        body: JSON.parse(Buffer.concat(chunks).toString() || "{}") });
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(status === 200
        ? { model: "jev-latest", answers, usage: {} }
        : { error: `the key ${key} is not valid` }));
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => new Promise((r) => server.close(r)));
  const stub = { seen, key, base: `http://127.0.0.1:${server.address().port}/v1` };
  assert.ok((await api(base, "PUT", "/api/keys/orchestrator",
    { provider: "typesafe", api_key: key, base_url: stub.base })).ok);
  return stub;
}

// the judgment is a side effect after READY FOR REVIEW, so it lands a moment after the status
const judged = async (base, runId) => {
  for (let i = 0; i < 200; i++) {
    const row = await (await api(base, "GET", `/api/runs/${runId}`)).json();
    if (row.judgment) return JSON.parse(row.judgment);
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`${runId} was never judged`);
};

test("a run is judged after it is ready, and the pipeline row carries the judgment", async (t) => {
  const { base, pipeline, run, waitFor } = await start(t);
  const ts = await stubJudge(t, base);

  const runId = (await (await run("input")).json()).id;
  assert.equal((await waitFor(runId, "READY FOR REVIEW")).status, "READY FOR REVIEW");
  const judgment = await judged(base, runId);

  assert.deepEqual(judgment.answers, APPROVE);
  assert.equal(judgment.recommendation, "approve");
  assert.equal(judgment.model, "jev-latest");
  assert.match(judgment.at, /^\d{4}-\d\d-\d\dT/);

  assert.equal(ts.seen.length, 1, "every question goes in one request");
  const [call] = ts.seen;
  assert.equal(call.url, "/v1/systemone");
  assert.equal(call.auth, `Bearer ${ts.key}`);
  assert.equal(call.body.model, "jev-latest");
  // the input run's request carries the routing-hint questions as well
  assert.deepEqual(Object.keys(call.body.questions), ["next_action", "has_blockers",
    "handoff_quality", "readiness_consistent", "fabricated_completion", "revision_focus",
    "has_social_deliverable", "has_longform_deliverable", "has_generative_deliverable"]);

  const { state } = call.body;
  assert.equal(state.process_id, "input");
  assert.equal(state.name, "Intake and Requirements");
  assert.equal(state.gate, "0", "the gate the process answers to");
  assert.equal(state.brief, "sell more shoes");
  assert.deepEqual(state.uploads, [], "an input run states its uploads, here none");
  assert.equal(state.record, TEXT);
  assert.equal(state.revision_notes, "");
  assert.deepEqual(state.handoff.fields, { "Handoff ID": "TBD" });
  assert.equal(state.handoff.placeholderOnly, true);
  assert.ok(state.handoff.missing.includes("Agent"));

  // the judgment travels with the run row the Pipeline tab reads
  const row = (await pipeline())[0].latest_run;
  assert.equal(row.id, runId);
  assert.equal(row.status, "READY FOR REVIEW", "a judgment never changes the status");
  assert.deepEqual(JSON.parse(row.judgment), judgment);
});

test("asserted completion flips the recommendation to revise, and low confidence is unsure",
  async (t) => {
    const { base, run, waitFor } = await start(t);
    await stubJudge(t, base, { answers: { ...APPROVE, fabricated_completion: { noul: 0.8 } } });
    let runId = (await (await run("input")).json()).id;
    await waitFor(runId, "READY FOR REVIEW");
    let judgment = await judged(base, runId);
    assert.equal(judgment.answers.next_action.choice, "approve", "the answers are kept raw");
    assert.equal(judgment.recommendation, "revise");

    // a fresh campaign, so the next run starts from an unjudged record
    await api(base, "POST", "/api/campaigns", { name: "Boots", brief: "sell boots" });
    await stubJudge(t, base, { answers: {
      ...APPROVE, next_action: { choice: "approve", confidence: 0.4 } } });
    runId = (await (await api(base, "POST", "/api/campaigns/CMP-0002/run/input")).json()).id;
    await waitFor(runId, "READY FOR REVIEW");
    judgment = await judged(base, runId);
    assert.equal(judgment.recommendation, "unsure");
  });

test("a failing orchestrator stores an error and leaves the run READY FOR REVIEW", async (t) => {
  const { base, run, waitFor } = await start(t);
  const ts = await stubJudge(t, base, { status: 500 });

  const runId = (await (await run("input")).json()).id;
  const row = await waitFor(runId, "READY FOR REVIEW");
  assert.equal(row.error, "", "a judgment failure is not the run's failure");
  const judgment = await judged(base, runId);
  assert.equal(judgment.answers, undefined);
  assert.equal(judgment.recommendation, undefined);
  assert.match(judgment.error, /500/);
  assert.ok(!judgment.error.includes(ts.key), "the stored error leaked the key");
  assert.equal((await (await api(base, "GET", `/api/runs/${runId}`)).json()).status,
    "READY FOR REVIEW");
  assert.equal((await (await api(base, "GET", "/api/campaigns/CMP-0001")).json()).hints, "",
    "a failed judgment stores no hints either");
});

test("no orchestrator key means no judgment, and default never stands in for it", async (t) => {
  const { base, run, waitFor } = await start(t); // start() fills the default slot only
  const runId = (await (await run("input")).json()).id;
  const row = await waitFor(runId, "READY FOR REVIEW");
  assert.equal(row.judgment, "", "an unconfigured orchestrator judges nothing");

  const res = await api(base, "POST", `/api/runs/${runId}/judge`);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { error: "no orchestrator api key" });
});

test("POST /api/runs/:id/judge re-runs the judgment on a record under review", async (t) => {
  const { base, run, waitFor } = await start(t);
  const ts = await stubJudge(t, base);
  const runId = (await (await run("input")).json()).id;
  await waitFor(runId, "READY FOR REVIEW");
  await judged(base, runId);
  assert.equal(ts.seen.length, 1);

  const res = await api(base, "POST", `/api/runs/${runId}/judge`);
  assert.equal(res.status, 200);
  const row = await res.json();
  assert.equal(row.id, runId, "the route answers with the run");
  assert.equal(row.status, "READY FOR REVIEW");
  assert.equal(JSON.parse(row.judgment).recommendation, "approve");
  assert.equal(ts.seen.length, 2, "the judgment was asked again");

  assert.equal((await api(base, "POST", "/api/runs/CMP-0001-RUN-009/judge")).status, 404);
  await api(base, "POST", `/api/runs/${runId}/approve`);
  const late = await api(base, "POST", `/api/runs/${runId}/judge`);
  assert.equal(late.status, 409);
  assert.equal((await late.json()).error, "run is not READY FOR REVIEW");
});

// --- routing hints and tool narrowing --------------------------------------

test("the input judgment also asks for routing hints, and the three optional cards show them",
  async (t) => {
    const { base, pipeline, run, waitFor } = await start(t);
    const ts = await stubJudge(t, base, { answers: { ...APPROVE,
      has_social_deliverable: { noul: 0.9 }, has_longform_deliverable: { noul: 0.12 },
      has_generative_deliverable: { noul: 0.4 } } });
    assert.ok((await fetch(`${base}/api/campaigns/CMP-0001/assets`, { method: "POST",
      headers: { "content-type": "text/plain", "x-filename": "notes.txt" },
      body: "six shoe photos, no video" })).ok);

    const before = await pipeline();
    assert.equal(before.find((r) => r.process_id === "social").hint, null, "no judgment, no hint");

    const runId = (await (await run("input")).json()).id;
    await waitFor(runId, "READY FOR REVIEW");
    await judged(base, runId);

    const { state, questions } = ts.seen[0].body;
    assert.deepEqual(state.uploads,
      [{ filename: "notes.txt", text: "six shoe photos, no video" }],
      "the uploads are part of what the hints are judged over");
    for (const id of ["has_social_deliverable", "has_longform_deliverable",
      "has_generative_deliverable"]) {
      assert.equal(questions[id].type, "noul");
      assert.ok(questions[id].instructions, `${id} instructions`);
      assert.ok(questions[id].criteria.true && questions[id].criteria.false, `${id} criteria`);
    }

    const hints = JSON.parse((await (await api(base, "GET", "/api/campaigns/CMP-0001")).json()).hints);
    assert.equal(hints.has_social_deliverable, 0.9);
    assert.equal(hints.has_longform_deliverable, 0.12);
    assert.equal(hints.has_generative_deliverable, 0.4);
    assert.match(hints.at, /^\d{4}-\d\d-\d\dT/);

    const rows = await pipeline();
    assert.equal(rows.find((r) => r.process_id === "social").hint, 0.9);
    assert.equal(rows.find((r) => r.process_id === "longform").hint, 0.12);
    assert.equal(rows.find((r) => r.process_id === "generative").hint, 0.4);
    assert.ok(!("hint" in rows.find((r) => r.process_id === "post")),
      "only the three optional cards carry a hint");
    assert.equal(rows.find((r) => r.process_id === "longform").latest_run, null,
      "a hint is advice: nothing was skipped for the human");
  });

test("a judgment answering only two of three hint questions leaves the campaign's hints as they were",
  async (t) => {
    const { base, run, waitFor } = await start(t);
    await stubJudge(t, base, { answers: { ...APPROVE,
      has_social_deliverable: { noul: 0.9 }, has_longform_deliverable: { noul: 0.12 },
      has_generative_deliverable: { noul: 0.4 } } });

    let runId = (await (await run("input")).json()).id;
    await waitFor(runId, "READY FOR REVIEW");
    await judged(base, runId);
    const before = JSON.parse((await (await api(base, "GET", "/api/campaigns/CMP-0001")).json()).hints);
    assert.equal(before.has_social_deliverable, 0.9);
    assert.equal(before.has_longform_deliverable, 0.12);
    assert.equal(before.has_generative_deliverable, 0.4);

    // a fresh input run whose judgment answers only two of the three hint questions
    await stubJudge(t, base, { answers: { ...APPROVE,
      has_social_deliverable: { noul: 0.2 }, has_longform_deliverable: { noul: 0.7 } } });
    runId = (await (await run("input")).json()).id;
    await waitFor(runId, "READY FOR REVIEW");
    await judged(base, runId);

    const after = JSON.parse((await (await api(base, "GET", "/api/campaigns/CMP-0001")).json()).hints);
    assert.deepEqual(after, before,
      "a partial hint answer must leave the stored hints untouched, not write the two it did answer");
  });

test("tool narrowing withholds the tools the orchestrator judges unnecessary, and logs them",
  async (t) => {
    const ctx = await start(t, { toolCall: { name: "fake__echo", input: { text: "hi" } } });
    const { base, llm, run, waitFor } = ctx;
    const { file, marker } = fakeMcp(t);
    assert.ok((await api(base, "POST", "/api/mcp", {
      name: "fake", command: process.execPath, args: [file], env: { MARKER_FILE: marker },
    })).ok);
    // the stub answers every request with this one map, so the tool ids are all it needs
    const ts = await stubJudge(t, base,
      { answers: { fake__echo: { noul: 0.9 }, fake__boom: { noul: 0.1 } } });

    await advanceTo("post", ctx);
    await approvePlan("post", ctx);
    const done = await waitFor((await (await run("post", { tools: true })).json()).id,
      "READY FOR REVIEW");

    const offered = llm.seen.filter((b) => b.tools)[0].tools.map((x) => x.function.name);
    assert.deepEqual(offered, ["fake__echo", "fake__timeline_export"],
      "0.1 is withheld, 0.9 is kept, and a tool the judgment did not answer for is kept");

    const narrowing = ts.seen.find((c) => c.body.questions.fake__echo);
    assert.ok(narrowing, "the tools were never sent for narrowing");
    assert.deepEqual(Object.keys(narrowing.body.questions),
      ["fake__echo", "fake__boom", "fake__timeline_export"], "one question per exposed tool");
    assert.equal(narrowing.body.questions.fake__echo.type, "noul");
    assert.deepEqual(narrowing.body.state.tools.map((x) => x.name),
      ["fake__echo", "fake__boom", "fake__timeline_export"]);
    assert.ok(narrowing.body.state.tools.every((x) => x.description),
      "a tool is judged on its description");
    assert.equal(narrowing.body.state.record, TEXT, "the approved plan is what the tools are judged against");

    const log = JSON.parse(done.tool_log);
    assert.deepEqual(log.map((c) => c.tool), ["narrowing", "echo"]);
    assert.equal(log[0].server, "orchestrator");
    assert.deepEqual(log[0].input, { offered: 3 });
    assert.equal(log[0].output, "fake__boom", "the withheld list is written to the tool log");
    assert.equal(log[0].isError, false);
    assert.ok(log[0].at, "the narrowing entry is timestamped like a call");

    const record = await (await api(base, "GET", `/api/assets/${done.output_asset_id}/content`)).text();
    assert.ok(record.includes("orchestrator__narrowing"),
      "the tool activity section shows what was withheld");
  });

test("narrowing every tool away leaves the model with none, and the run still finishes",
  async (t) => {
    const ctx = await start(t);
    const { base, llm, run, waitFor } = ctx;
    const { file, marker } = fakeMcp(t);
    assert.ok((await api(base, "POST", "/api/mcp", {
      name: "fake", command: process.execPath, args: [file], env: { MARKER_FILE: marker },
    })).ok);
    // every exposed tool answered below the threshold: none survives narrowing
    await stubJudge(t, base, { answers: { fake__echo: { noul: 0.1 }, fake__boom: { noul: 0.1 },
      fake__timeline_export: { noul: 0.1 } } });

    await advanceTo("post", ctx);
    await approvePlan("post", ctx);
    const done = await waitFor((await (await run("post", { tools: true })).json()).id,
      "READY FOR REVIEW");

    // llm.js treats tools: [] as no tools at all, so the provider is never offered a tools block
    assert.ok(!llm.seen.at(-1).tools, "every tool withheld leaves nothing to offer the model");

    const log = JSON.parse(done.tool_log);
    assert.deepEqual(log.map((c) => c.tool), ["narrowing"], "no tool call: there was nothing to call");
    assert.equal(log[0].output, "fake__echo, fake__boom, fake__timeline_export",
      "the narrowing entry lists every withheld tool");

    assert.equal(done.status, "READY FOR REVIEW", "narrowing away every tool must not fail the run");
  });

// --- Hive media detection in review -------------------------------------------

// A Hive-shaped fake: records every request; `state.status` can be changed between runs.
async function fakeHive(t) {
  const state = { status: 200, seen: [] };
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      state.seen.push({ url: req.url, auth: req.headers.authorization,
        body: JSON.parse(Buffer.concat(chunks).toString() || "{}") });
      res.writeHead(state.status, { "content-type": "application/json" });
      res.end(JSON.stringify(state.status === 200
        ? { output: [{ classes: [{ class: "ai_generated", value: 0.97 },
            { class: "not_ai_generated", value: 0.03 }, { class: "flux", value: 0.93 },
            { class: "deepfake", value: 0.01 }] }] }
        : { message: "hive is down" }));
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => new Promise((r) => server.close(r)));
  return { state, base: `http://127.0.0.1:${server.address().port}` };
}

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

// Three uploads, of which only the PNG is a format Hive scores.
async function uploadMedia(base) {
  for (const [filename, type, body] of [["shot.png", "image/png", PNG],
    ["logo.svg", "image/svg+xml", "<svg/>"], ["brief.txt", "text/plain", "a brief"]]) {
    const res = await fetch(`${base}/api/campaigns/CMP-0001/assets`, {
      method: "POST", headers: { "x-filename": filename, "content-type": type }, body });
    assert.ok(res.ok, `upload of ${filename} failed`);
  }
}

const recordOf = async (base, run) =>
  (await api(base, "GET", `/api/assets/${run.output_asset_id}/content`)).text();

test("a review run sends each media upload to Hive once and puts the evidence in prompt and record",
  async (t) => {
    const ctx = await start(t);
    const { base, llm, run, waitFor } = ctx;
    const hive = await fakeHive(t);
    await uploadMedia(base);
    await api(base, "PUT", "/api/keys/detection", { api_key: "hive-key-0001", base_url: hive.base });

    await advanceTo("review", ctx);
    assert.equal(hive.state.seen.length, 0, "no process before review calls Hive");
    const first = await waitFor((await (await run("review")).json()).id, "READY FOR REVIEW");

    assert.equal(hive.state.seen.length, 1, "only the PNG is sent: not the SVG, not the text");
    assert.equal(hive.state.seen[0].url, "/api/v3/hive/ai-generated-and-deepfake-content-detection");
    assert.equal(hive.state.seen[0].auth, "Bearer hive-key-0001");
    assert.deepEqual(hive.state.seen[0].body, { input: [{ media_base64: PNG.toString("base64") }] });

    const prompt = llm.seen.at(-1).messages[1].content;
    assert.ok(prompt.includes("## Media detection evidence (Hive)"), "the evidence heading is missing");
    assert.ok(prompt.indexOf("## Uploaded assets") < prompt.indexOf("## Media detection evidence (Hive)") &&
      prompt.indexOf("## Media detection evidence (Hive)") < prompt.indexOf("## Approved records"),
      "the evidence sits after the uploads and before the approved records");
    const evidence = prompt.split("## Media detection evidence (Hive)")[1].split("## Approved records")[0];
    for (const s of ["CMP-0001-AST-001", "shot.png", "0.97", "flux", "ai_generated"])
      assert.ok(evidence.includes(s), `the evidence is missing ${s}`);
    assert.ok(!evidence.includes("logo.svg"), "an unchecked upload is not listed");
    assert.ok(evidence.includes("Scores are Hive model outputs, not proof."));
    assert.match(llm.seen.at(-1).messages[0].content, /media detection evidence/,
      "the review role prompt says how to use the evidence");

    const record = await recordOf(base, first);
    assert.ok(record.split("\n## ").at(-1).startsWith("Media detection (Hive)"),
      "the record ends with the evidence it was given");
    assert.ok(record.split("## Media detection (Hive)")[1].includes("flux"));

    // the summary is cached on the asset: a second review does not pay for the same file again
    assert.ok((await api(base, "POST", `/api/runs/${first.id}/approve`)).ok);
    const second = await waitFor((await (await run("review")).json()).id, "READY FOR REVIEW");
    assert.equal(hive.state.seen.length, 1, "Hive was called again for a cached asset");
    assert.ok((await recordOf(base, second)).includes("## Media detection (Hive)"));
    assert.equal(JSON.parse((await (await api(base, "GET", "/api/assets/CMP-0001-AST-001")).json())
      .detection).ai_generated, 0.97);
  });

test("a failing Hive call leaves the review run successful and the asset uncached", async (t) => {
  const ctx = await start(t);
  const { base, run, waitFor } = ctx;
  const hive = await fakeHive(t);
  hive.state.status = 500;
  await uploadMedia(base);
  await api(base, "PUT", "/api/keys/detection", { api_key: "hive-key-SECRET", base_url: hive.base });

  await advanceTo("review", ctx);
  const first = await waitFor((await (await run("review")).json()).id, "READY FOR REVIEW");
  const record = await recordOf(base, first);
  assert.match(record.split("## Media detection (Hive)")[1], /hive 500/, "the record names the failure");
  assert.ok(!record.includes("hive-key-SECRET"));
  assert.equal((await (await api(base, "GET", "/api/assets/CMP-0001-AST-001")).json()).detection, "",
    "a failure is not cached");

  // the next review retries the asset
  hive.state.status = 200;
  assert.ok((await api(base, "POST", `/api/runs/${first.id}/approve`)).ok);
  await waitFor((await (await run("review")).json()).id, "READY FOR REVIEW");
  assert.equal(hive.state.seen.length, 2, "the failed asset was not retried");
});

test("no detection key, or a process other than review, means no Hive call and no heading",
  async (t) => {
    const ctx = await start(t);
    const { base, llm, run, waitFor } = ctx;
    const hive = await fakeHive(t);
    await uploadMedia(base);

    // a key is set while every earlier process runs: none of them is review
    await api(base, "PUT", "/api/keys/detection", { api_key: "hive-key-0001", base_url: hive.base });
    await advanceTo("review", ctx);
    assert.equal(hive.state.seen.length, 0, "a process other than review called Hive");
    assert.ok(llm.seen.every((b) => !b.messages[1].content.includes("Media detection")));

    await api(base, "PUT", "/api/keys/detection", { api_key: "" });
    const done = await waitFor((await (await run("review")).json()).id, "READY FOR REVIEW");
    assert.equal(hive.state.seen.length, 0, "review without a detection key called Hive");
    assert.ok(!llm.seen.at(-1).messages[1].content.includes("## Media detection evidence (Hive)"));
    assert.ok(!(await recordOf(base, done)).includes("## Media detection (Hive)"));
  });
