import { test } from "node:test";
import assert from "node:assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createServer } from "../server.js";
import { McpClient } from "../mcp.js";

const FAKE = path.join(path.dirname(fileURLToPath(import.meta.url)), "fake-claude.js");

// A temp engine with one org/campaign whose claude is the fake in the given mode.
const start = async (t, mode = "ok", extra = {}) => {
  const { root = fs.mkdtempSync(path.join(os.tmpdir(), "output-jobs-")), ...config } = extra;
  const orgRoot = path.join(root, "orgs");
  fs.mkdirSync(path.join(orgRoot, "acme", "spring"), { recursive: true });
  // the shared campaign stages (#44) are not under test here
  fs.writeFileSync(path.join(orgRoot, "acme", "spring", "campaign.json"), JSON.stringify({ stages: "off" }));
  // campaign jobs only run once the org's DESIGN.md is locked
  fs.mkdirSync(path.join(orgRoot, "acme", "brand-kit"), { recursive: true });
  fs.writeFileSync(path.join(orgRoot, "acme", "brand-kit", "DESIGN.md"), "---\nstatus: locked\n---\n");
  const server = createServer({ dataDir: path.join(root, "data"), orgRoot,
    tokenFile: path.join(root, "engine-token"), claudeBin: FAKE, claudeArgs: [`--fake=${mode}`],
    keysFile: path.join(root, "keys.env"), ...config });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => new Promise((r) => server.close(r)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const auth = { authorization: `Bearer ${fs.readFileSync(path.join(root, "engine-token"), "utf8")}` };
  const call = async (method, p, body) => {
    const res = await fetch(base + p, { method, headers: { ...auth, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, body: await res.json() };
  };
  const jobDir = (id) => path.join(orgRoot, "acme", "spring", "jobs", id);
  // polls GET /api/jobs/:id until the job reaches the state (15 s at most)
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
  return { base, auth, call, jobDir, waitFor, orgRoot, root, server };
};

const NEW = { campaign: "acme/spring", title: "Hero stills", stages: ["concept", "render"],
  criteria: "Two stills, bowl centred" };

test("create_job makes a draft job.json in the campaign that get and list read back", async (t) => {
  const { call, jobDir } = await start(t);
  const created = await call("POST", "/api/jobs", NEW);
  assert.strictEqual(created.status, 201);
  const job = created.body;
  assert.match(job.id, /^job-[0-9a-f]{8}$/);
  assert.deepStrictEqual(job, { id: job.id, org: "acme", campaign: "spring", title: "Hero stills",
    stages: ["concept", "render"], criteria: "Two stills, bowl centred", state: "draft", runs: [],
    items: [], sources: [], handoff: null, cost: 0, error: null, archived: false });
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(jobDir(job.id), "job.json"))), job);
  // GET says where its runs go too (#47)
  assert.deepStrictEqual((await call("GET", `/api/jobs/${job.id}`)).body, { ...job, inCloud: false });
  assert.deepStrictEqual((await call("GET", "/api/jobs?campaign=acme/spring")).body, [job]);
  assert.deepStrictEqual((await call("GET", "/api/jobs?campaign=acme/spring&state=queued")).body, []);
  assert.strictEqual((await call("GET", "/api/jobs/job-00000000")).status, 404);
  assert.strictEqual((await call("POST", "/api/jobs", { ...NEW, campaign: "acme/nope" })).status, 404);
  assert.strictEqual((await call("POST", "/api/jobs", { ...NEW, stages: "render" })).status, 400);
});

test("an archived job is hidden from list_jobs", async (t) => {
  const { call, jobDir } = await start(t);
  const { body: job } = await call("POST", "/api/jobs", NEW);
  const file = path.join(jobDir(job.id), "job.json");
  fs.writeFileSync(file, JSON.stringify({ ...job, archived: true }));
  assert.deepStrictEqual((await call("GET", "/api/jobs?campaign=acme/spring")).body, []);
});

test("run_job moves queued → starting → running → ready for review and reads the return package",
  async (t) => {
    const { call, jobDir, waitFor } = await start(t, "gate");
    const { body: { id } } = await call("POST", "/api/jobs", NEW);
    const queued = await call("POST", `/api/jobs/${id}/run`);
    assert.strictEqual(queued.body.state, "queued");
    const run = path.join(jobDir(id), "runs", "1");
    const starting = await waitFor(id, "starting");
    assert.strictEqual(starting.runs.length, 1);
    fs.writeFileSync(path.join(run, "go-start"), "");
    await waitFor(id, "running");
    fs.writeFileSync(path.join(run, "go-end"), "");
    const job = await waitFor(id, "ready for review");
    assert.deepStrictEqual(job.items, [
      { file: "a.png", version: 1, run: 1, review: null, feedback: null },
      { file: "b.png", version: 1, run: 1, review: null, feedback: null }]);
    assert.deepStrictEqual(job.sources, ["runs/1/sources/x.json"]);
    assert.strictEqual(job.handoff, "runs/1/handoff.md");
    assert.strictEqual(job.cost, 0.01);
    assert.strictEqual(job.error, null);
    const [r] = job.runs;
    assert.deepStrictEqual({ ...r, started: typeof r.started, ended: typeof r.ended },
      { n: 1, room: "mac", agent: { harness: "claude-code", model: "fake-model" }, started: "string",
        ended: "string", cost: 0.01, report: "runs/1/report.md", exit: 0, pid: r.pid, retryOf: null });
    assert.strictEqual(typeof r.pid, "number");
    // the prompt carries the job and the return-package layout
    const report = fs.readFileSync(path.join(run, "report.md"), "utf8");
    for (const s of ["Hero stills", "concept, render", "Two stills, bowl centred", "handoff.md",
      "at most 2"]) assert.ok(report.includes(s), s);
    // the raw stream was kept
    const lines = fs.readFileSync(path.join(run, "stream.jsonl"), "utf8").trim().split("\n");
    assert.strictEqual(JSON.parse(lines.at(-1)).type, "result");
    // a job that is not draft cannot be run again
    assert.strictEqual((await call("POST", `/api/jobs/${id}/run`)).status, 409);
  });

test("a failing claude leaves the job failed with its stderr; no report.md fails it too", async (t) => {
  for (const [mode, error] of [["fail", "fake claude blew up\n"], ["noreport", "no report.md"]]) {
    const { call, waitFor } = await start(t, mode);
    const { body: { id } } = await call("POST", "/api/jobs", NEW);
    await call("POST", `/api/jobs/${id}/run`);
    const job = await waitFor(id, "failed");
    assert.strictEqual(job.error, error, mode);
    assert.deepStrictEqual(job.items, []);
    assert.strictEqual(job.runs[0].exit, mode === "fail" ? 1 : 0);
  }
});

test("a claude binary that cannot be spawned fails the job", async (t) => {
  const { call, waitFor } = await start(t, "ok", { claudeBin: "/nonexistent/claude" });
  const { body: { id } } = await call("POST", "/api/jobs", NEW);
  await call("POST", `/api/jobs/${id}/run`);
  assert.match((await waitFor(id, "failed")).error, /ENOENT/);
});

test("over MCP: a redo round-trip replaces only the redo item, then finalize keeps the passed items",
  async (t) => {
    const { base, auth, jobDir } = await start(t);
    const client = await new McpClient({ name: "engine", url: `${base}/mcp`, headers: auth }).connect();
    t.after(() => client.close());
    const tool = async (name, args) => {
      const out = await client.callTool(name, args);
      return out.isError ? { error: out.text } : JSON.parse(out.text);
    };
    const until = async (id, state) => {
      const deadline = Date.now() + 15_000;
      let job;
      while (Date.now() < deadline && (job = await tool("get_job", { id })).state !== state)
        await new Promise((r) => setTimeout(r, 25));
      assert.strictEqual(job.state, state, job.error);
      return job;
    };
    const names = (await client.listTools()).map((x) => x.name);
    for (const n of ["create_job", "run_job", "tell_job", "stop_job", "list_jobs", "get_job",
      "review_items", "finalize_job"])
      assert.ok(names.includes(n), n);

    const { id } = await tool("create_job", NEW);
    assert.deepStrictEqual((await tool("list_jobs", { campaign: "acme/spring" })).map((j) => j.id), [id]);
    // review and finalize need a job that is ready for review
    assert.match((await tool("review_items", { id, items: [] })).error, /draft/);
    await tool("run_job", { id });
    await until(id, "ready for review");

    assert.match((await tool("review_items", { id,
      items: [{ item: "zzz.png", verdict: "pass" }] })).error, /zzz\.png/);
    const reviewed = await tool("review_items", { id, items: [
      { item: "a.png", verdict: "pass", feedback: "" },
      { item: "b.png", verdict: "redo", feedback: "bowl is off-centre" }] });
    assert.strictEqual(reviewed.state, "queued");
    const job = await until(id, "ready for review");
    assert.strictEqual(job.runs.length, 2);
    assert.deepStrictEqual(job.items, [
      { file: "a.png", version: 1, run: 1, review: "pass", feedback: "" },
      { file: "b.png", version: 2, run: 2, review: null, feedback: null }]);
    assert.strictEqual(job.cost, 0.02);
    // the redo run was told what to redo and where to start from
    const report = fs.readFileSync(path.join(jobDir(id), "runs", "2", "report.md"), "utf8");
    assert.ok(report.includes("b.png: bowl is off-centre"));
    assert.ok(!report.includes("a.png:"));
    assert.ok(report.includes(path.join(jobDir(id), "runs", "1", "handoff.md")));
    assert.ok(report.includes(path.join(jobDir(id), "runs", "1", "sources")));

    // all pass keeps it ready for review; finalize with no list takes the passed items
    await tool("review_items", { id, items: [{ item: "b.png", verdict: "pass", feedback: "ok" }] });
    assert.strictEqual((await tool("get_job", { id })).state, "ready for review");
    assert.match((await tool("finalize_job", { id, items: ["nope.png"] })).error, /nope\.png/);
    const done = await tool("finalize_job", { id });
    assert.strictEqual(done.state, "finalized");
    assert.deepStrictEqual(done.items.map((i) => [i.file, !!i.dropped]), [["a.png", false], ["b.png", false]]);
  });

test("finalize_job with a list drops the rest and compresses the session", async (t) => {
  const { call, waitFor, jobDir } = await start(t);
  const { body: { id } } = await call("POST", "/api/jobs", NEW);
  await call("POST", `/api/jobs/${id}/run`);
  await waitFor(id, "ready for review");
  await call("POST", `/api/jobs/${id}/review`, { items: [
    { item: "a.png", verdict: "pass", feedback: "" }] });
  const { status, body: job } = await call("POST", `/api/jobs/${id}/finalize`, { items: ["a.png"] });
  assert.strictEqual(status, 200);
  assert.strictEqual(job.state, "finalized");
  assert.deepStrictEqual(job.items, [
    { file: "a.png", version: 1, run: 1, review: "pass", feedback: "" },
    { file: "b.png", version: 1, run: 1, review: null, feedback: null, dropped: true }]);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(jobDir(id), "job.json"))), job);
  const dir = jobDir(id);
  assert.strictEqual(fs.readFileSync(path.join(dir, "summary.md"), "utf8"), "made a.png and b.png");
  assert.ok(!fs.existsSync(path.join(dir, "runs", "1", "stream.jsonl")));
  const raw = zlib.gunzipSync(fs.readFileSync(path.join(dir, "runs", "1", "stream.jsonl.gz"))).toString();
  assert.strictEqual(JSON.parse(raw.trim().split("\n").at(-1)).type, "result");
  assert.strictEqual((await call("POST", `/api/jobs/${id}/finalize`)).status, 409);
});

test("the job routes refuse any Origin", async (t) => {
  const { base, auth } = await start(t);
  for (const p of ["/api/jobs?campaign=acme/spring", "/api/jobs/job-00000000"]) {
    const res = await fetch(base + p, { headers: { ...auth, origin: "http://localhost:4317" } });
    assert.strictEqual(res.status, 403, p);
  }
});

test("NUL bytes, non-string feedback, bad refs and bad entries are 400/404, not crashes", async (t) => {
  const { call, waitFor } = await start(t);
  for (const bad of [{ title: "a\u0000b" }, { stages: ["ok", "x\u0000"] }, { criteria: "\u0000" }])
    assert.strictEqual((await call("POST", "/api/jobs", { ...NEW, ...bad })).status, 400);
  for (const campaign of ["acme", "..", undefined])
    assert.strictEqual((await call("POST", "/api/jobs", { ...NEW, campaign })).status, 404);
  assert.strictEqual((await call("GET", "/api/jobs")).status, 404);
  const { body: { id } } = await call("POST", "/api/jobs", NEW);
  await call("POST", `/api/jobs/${id}/run`);
  await waitFor(id, "ready for review");
  for (const items of [[{ item: "b.png", verdict: "redo", feedback: "x\u0000" }],
    [{ item: "b.png", verdict: "redo", feedback: { no: 1 } }], [null], ["a.png"]])
    assert.strictEqual((await call("POST", `/api/jobs/${id}/review`, { items })).status, 400);
  assert.strictEqual((await call("GET", `/api/jobs/${id}`)).body.state, "ready for review");
});

test("a spawn that throws marks the job failed and the engine keeps answering", async (t) => {
  const { call, waitFor } = await start(t, "ok", { claudeArgs: ["bad\u0000arg"] });
  const { body: { id } } = await call("POST", "/api/jobs", NEW);
  await call("POST", `/api/jobs/${id}/run`);
  const failed = await waitFor(id, "failed");
  assert.match(failed.error, /null bytes|\\0|NUL/i);
  assert.strictEqual(typeof failed.runs[0].ended, "string");
  assert.strictEqual((await call("GET", "/api/jobs?campaign=acme/spring")).status, 200);
});

test("a throw that fails a job never writes a key value into job.json", async (t) => {
  const KEY = "fk-or-v1-planted0123456789";
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "output-jobs-"));
  fs.writeFileSync(path.join(root, "keys.env"), `OPENROUTER_API_KEY=${KEY}\n`);
  // spawn's own error quotes the bad argument
  const { call, waitFor } = await start(t, "ok", { root, claudeArgs: [`${KEY}\u0000`] });
  const { body: { id } } = await call("POST", "/api/jobs", NEW);
  await call("POST", `/api/jobs/${id}/run`);
  const failed = await waitFor(id, "failed");
  assert.ok(!failed.error.includes(KEY) && failed.error.includes("[redacted]"), failed.error);
});

test("a restart stops jobs that were queued, starting or running, kills their agents, and they can run again",
  async (t) => {
    const a = await start(t);
    // an agent that outlived the old engine (its own process group, with a tool subprocess),
    // and an unrelated process whose pid a stale run record names
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "output-agent-"));
    const agent = spawn(process.execPath, [FAKE, "--fake=gate,stubborn"],
      { cwd, detached: true, stdio: ["pipe", "ignore", "ignore"] });
    const other = spawn("sleep", ["30"], { stdio: "ignore" });
    t.after(() => { for (const p of [agent, other]) try { process.kill(p.pid, "SIGKILL"); } catch {} });
    await until(() => fs.existsSync(path.join(cwd, "grandchild.pid")), "agent start");
    const tool = Number(fs.readFileSync(path.join(cwd, "grandchild.pid"), "utf8"));
    t.after(() => { try { process.kill(tool, "SIGKILL"); } catch {} });
    const pids = { starting: other.pid, running: agent.pid };
    const ids = [];
    for (const state of ["queued", "starting", "running", "draft"]) {
      const { body: job } = await a.call("POST", "/api/jobs", NEW);
      const runs = pids[state] ? [{ n: 1, started: "x", ended: null, exit: null, pid: pids[state] }] : [];
      fs.writeFileSync(path.join(a.jobDir(job.id), "job.json"), JSON.stringify({ ...job, state, runs }));
      ids.push(job.id);
    }
    await new Promise((r) => a.server.close(r));
    const b = await start(t, "ok", { root: a.root });
    const states = [];
    for (const id of ids) {
      const { body } = await b.call("GET", `/api/jobs/${id}`);
      states.push([body.state, body.error]);
      if (body.runs.length) assert.strictEqual(typeof body.runs[0].ended, "string");
    }
    assert.deepStrictEqual(states, [["stopped", "engine restarted"], ["stopped", "engine restarted"],
      ["stopped", "engine restarted"], ["draft", null]]);
    const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
    await until(() => !alive(agent.pid) && !alive(tool), "the old agent and its tool to die");
    assert.ok(alive(other.pid), "a reused pid that is not our agent is left alone");
    assert.strictEqual((await b.call("POST", `/api/jobs/${ids[0]}/run`)).status, 200);
    await b.waitFor(ids[0], "ready for review");
  });

// polls until f() returns something truthy (20 s at most: a SIGKILL waits 5 s)
const until = async (f, what) => {
  const deadline = Date.now() + 20_000;
  for (let v; Date.now() < deadline; await new Promise((r) => setTimeout(r, 25)))
    if ((v = await f())) return v;
  assert.fail(`timed out waiting for ${what}`);
};
// the events of a text/event-stream body: [{ event, data }]
const events = (body) => body.split("\n\n").filter(Boolean).map((block) => {
  const event = /^event: (.*)$/m.exec(block)?.[1] ?? "message";
  return { event, data: JSON.parse(/^data: (.*)$/m.exec(block)[1]) };
});

test("maxLocalRuns caps live runs; the next queued job starts when one ends", async (t) => {
  const { call, jobDir, waitFor } = await start(t, "gate", { maxLocalRuns: 1 });
  const { body: { id: a } } = await call("POST", "/api/jobs", NEW);
  const { body: { id: b } } = await call("POST", "/api/jobs", NEW);
  await call("POST", `/api/jobs/${a}/run`);
  await call("POST", `/api/jobs/${b}/run`);
  await waitFor(a, "starting");
  await new Promise((r) => setTimeout(r, 100));
  assert.strictEqual((await call("GET", `/api/jobs/${b}`)).body.state, "queued");
  assert.deepStrictEqual((await call("GET", "/api/queue")).body,
    { paused: false, running: [a], queued: [b] });
  for (const f of ["go-start", "go-end"]) fs.writeFileSync(path.join(jobDir(a), "runs", "1", f), "");
  await waitFor(a, "ready for review");
  await waitFor(b, "starting");
  for (const f of ["go-start", "go-end"]) fs.writeFileSync(path.join(jobDir(b), "runs", "1", f), "");
  await waitFor(b, "ready for review");
});

test("a paused queue holds queued jobs until it is resumed", async (t) => {
  const { call, waitFor } = await start(t);
  assert.deepStrictEqual((await call("POST", "/api/queue/pause")).body,
    { paused: true, running: [], queued: [] });
  const { body: { id } } = await call("POST", "/api/jobs", NEW);
  await call("POST", `/api/jobs/${id}/run`);
  await new Promise((r) => setTimeout(r, 100));
  assert.deepStrictEqual((await call("GET", "/api/queue")).body,
    { paused: true, running: [], queued: [id] });
  assert.strictEqual((await call("POST", "/api/queue/resume")).body.paused, false);
  await waitFor(id, "ready for review");
});

test("tell_job sends a running job another message; the run ends once every tell is answered",
  async (t) => {
    const { call, jobDir, waitFor } = await start(t, "gate,hold");
    const { body: { id } } = await call("POST", "/api/jobs", NEW);
    assert.strictEqual((await call("POST", `/api/jobs/${id}/tell`, { message: "hi" })).status, 409);
    await call("POST", `/api/jobs/${id}/run`);
    const run = path.join(jobDir(id), "runs", "1");
    await waitFor(id, "starting");
    fs.writeFileSync(path.join(run, "go-start"), "");
    await waitFor(id, "running");
    assert.strictEqual((await call("POST", `/api/jobs/${id}/tell`, { message: "a\u0000" })).status, 400);
    assert.strictEqual((await call("POST", `/api/jobs/${id}/tell`, { message: "make it bluer" })).status,
      200);
    fs.writeFileSync(path.join(run, "go-end"), "");
    // the first result answers the prompt only: one tell is still unanswered, so stdin stays open
    await until(() => fs.readFileSync(path.join(run, "stream.jsonl"), "utf8").includes('"result"'),
      "first result");
    assert.strictEqual((await call("POST", `/api/jobs/${id}/tell`, { message: "and bigger" })).status, 200);
    fs.writeFileSync(path.join(run, "go-tell"), "");
    const job = await waitFor(id, "ready for review");
    assert.strictEqual(fs.readFileSync(path.join(run, "told.txt"), "utf8"), "make it bluer\nand bigger\n");
    assert.strictEqual(job.cost, 0.03);
    const results = fs.readFileSync(path.join(run, "stream.jsonl"), "utf8").trim().split("\n")
      .map((l) => JSON.parse(l)).filter((e) => e.type === "result");
    assert.deepStrictEqual(results.map((e) => e.result),
      ["made a.png and b.png", "heard: make it bluer", "heard: and bigger"]);
  });

test("when one result answers two tells, stdin closes after tellIdleMs without output", async (t) => {
  const { call, jobDir, waitFor } = await start(t, "gate,merge", { tellIdleMs: 200 });
  const { body: { id } } = await call("POST", "/api/jobs", NEW);
  await call("POST", `/api/jobs/${id}/run`);
  const run = path.join(jobDir(id), "runs", "1");
  await waitFor(id, "starting");
  fs.writeFileSync(path.join(run, "go-start"), "");
  await waitFor(id, "running");
  for (const message of ["one", "two"])
    assert.strictEqual((await call("POST", `/api/jobs/${id}/tell`, { message })).status, 200);
  fs.writeFileSync(path.join(run, "go-end"), "");
  await waitFor(id, "ready for review");
  assert.strictEqual(fs.readFileSync(path.join(run, "told.txt"), "utf8"), "one\ntwo\n");
  });

test("stop_job stops a running job (SIGTERM) and a queued one; run_job retries as run n+1",
  async (t) => {
    const { call, jobDir, waitFor } = await start(t, "gate");
    const { body: { id } } = await call("POST", "/api/jobs", NEW);
    assert.strictEqual((await call("POST", `/api/jobs/${id}/stop`)).status, 409);
    await call("POST", `/api/jobs/${id}/run`);
    await waitFor(id, "starting");
    fs.writeFileSync(path.join(jobDir(id), "runs", "1", "go-start"), "");
    const running = await waitFor(id, "running");
    assert.strictEqual(typeof running.runs[0].pid, "number");
    const stopped = await call("POST", `/api/jobs/${id}/stop`);
    assert.deepStrictEqual([stopped.status, stopped.body.state, stopped.body.error],
      [200, "stopped", "stopped by user"]);
    const job = await until(async () => {
      const j = (await call("GET", `/api/jobs/${id}`)).body;
      return j.runs[0].ended && j;
    }, "run 1 to end");
    assert.deepStrictEqual([job.state, job.error, job.runs[0].exit], ["stopped", "stopped by user", null]);
    await until(async () => (await call("GET", "/api/queue")).body.running.length === 0, "child exit");

    await call("POST", `/api/jobs/${id}/run`);
    const retry = await waitFor(id, "starting");
    assert.deepStrictEqual(retry.runs.map((r) => r.retryOf), [null, 1]);
    for (const f of ["go-start", "go-end"]) fs.writeFileSync(path.join(jobDir(id), "runs", "2", f), "");
    await waitFor(id, "ready for review");

    // a queued job just leaves the queue
    await call("POST", "/api/queue/pause");
    const { body: { id: q } } = await call("POST", "/api/jobs", NEW);
    await call("POST", `/api/jobs/${q}/run`);
    const out = (await call("POST", `/api/jobs/${q}/stop`)).body;
    assert.deepStrictEqual([out.state, out.error], ["stopped", "stopped by user"]);
    assert.deepStrictEqual((await call("GET", "/api/queue")).body.queued, []);
  });

test("stop_job SIGKILLs a run that ignores SIGTERM after 5 s", async (t) => {
  const { call, jobDir, waitFor } = await start(t, "gate,stubborn");
  const { body: { id } } = await call("POST", "/api/jobs", NEW);
  await call("POST", `/api/jobs/${id}/run`);
  await waitFor(id, "starting");
  fs.writeFileSync(path.join(jobDir(id), "runs", "1", "go-start"), "");
  await waitFor(id, "running");
  await call("POST", `/api/jobs/${id}/stop`);
  const job = await until(async () => {
    const j = (await call("GET", `/api/jobs/${id}`)).body;
    return j.runs[0].ended && j;
  }, "SIGKILL");
  assert.deepStrictEqual([job.state, job.runs[0].exit], ["stopped", null]);
  // the whole process group goes, not just claude: its tool subprocesses too
  const pid = Number(fs.readFileSync(path.join(jobDir(id), "runs", "1", "grandchild.pid"), "utf8"));
  t.after(() => { try { process.kill(pid, "SIGKILL"); } catch {} });
  await until(() => { try { process.kill(pid, 0); return false; } catch { return true; } }, "grandchild");
});

test("stopping a job while its stream is open ends the stream and the engine keeps running",
  async (t) => {
    const { base, auth, call, jobDir, waitFor } = await start(t, "gate,chatty");
    const { body: { id } } = await call("POST", "/api/jobs", NEW);
    await call("POST", `/api/jobs/${id}/run`);
    const run = path.join(jobDir(id), "runs", "1");
    await waitFor(id, "starting");
    fs.writeFileSync(path.join(run, "go-start"), "");
    await waitFor(id, "running");
    // a big unread replay keeps the response unflushed after it ends, so a late write would land
    // on an ended response
    const big = JSON.stringify({ type: "assistant", pad: "x".repeat(1000) }) + "\n";
    fs.appendFileSync(path.join(run, "stream.jsonl"), big.repeat(50000));
    const abort = new AbortController();
    const res = await fetch(`${base}/api/jobs/${id}/stream`, { headers: auth, signal: abort.signal });
    try {
      await call("POST", `/api/jobs/${id}/stop`);
      await until(async () => (await call("GET", `/api/jobs/${id}`)).body.runs[0].ended, "run end");
      await new Promise((r) => setTimeout(r, 100));
      assert.strictEqual((await call("GET", `/api/jobs/${id}`)).body.state, "stopped");
    } finally { abort.abort(); }
    res.body?.cancel().catch(() => {});
  });

test("a queued job's stream stays open, skips the old run and follows the new one", async (t) => {
  const { base, auth, call, jobDir, waitFor } = await start(t);
  const { body: { id } } = await call("POST", "/api/jobs", NEW);
  await call("POST", `/api/jobs/${id}/run`);
  await waitFor(id, "ready for review");
  await call("POST", "/api/queue/pause");
  await call("POST", `/api/jobs/${id}/review`, { items: [{ item: "a.png", verdict: "redo" }] });
  const res = await fetch(`${base}/api/jobs/${id}/stream`, { headers: auth });
  await call("POST", "/api/queue/resume");
  const got = events(await res.text());
  const lines = fs.readFileSync(path.join(jobDir(id), "runs", "2", "stream.jsonl"), "utf8")
    .trim().split("\n");
  assert.deepStrictEqual(got.filter((e) => e.event === "message").map((e) => e.data),
    lines.map((l) => JSON.parse(l)));
  const states = got.filter((e) => e.event === "state").map((e) => e.data.state);
  assert.deepStrictEqual([states[0], states.at(-1)], ["queued", "ready for review"]);
});

test("a draft's title and criteria can be edited; archive hides a job from list", async (t) => {
  const { base, auth, call, waitFor } = await start(t);
  const { body: { id } } = await call("POST", "/api/jobs", NEW);
  const edited = await call("PATCH", `/api/jobs/${id}`, { title: "Hero shots", criteria: "One still" });
  assert.deepStrictEqual([edited.status, edited.body.title, edited.body.criteria, edited.body.stages],
    [200, "Hero shots", "One still", NEW.stages]);
  for (const bad of [{ title: "x\u0000" }, { title: " " }, { criteria: 3 }, ["title"], "title"])
    assert.strictEqual((await call("PATCH", `/api/jobs/${id}`, bad)).status, 400);
  const raw = await fetch(`${base}/api/jobs/${id}`, { method: "PATCH",
    headers: { ...auth, "content-type": "text/plain" }, body: "title=x" });
  assert.strictEqual(raw.status, 400);

  assert.strictEqual((await call("POST", `/api/jobs/${id}/archive`, { archived: "yes" })).status, 400);
  assert.strictEqual((await call("POST", `/api/jobs/${id}/archive`, { archived: true })).body.archived, true);
  assert.deepStrictEqual((await call("GET", "/api/jobs?campaign=acme/spring")).body, []);
  assert.deepStrictEqual((await call("GET", "/api/jobs?campaign=acme/spring&archived=1")).body
    .map((j) => j.id), [id]);
  await call("POST", `/api/jobs/${id}/archive`, { archived: false });
  assert.strictEqual((await call("GET", "/api/jobs?campaign=acme/spring")).body.length, 1);

  await call("POST", `/api/jobs/${id}/run`);
  await waitFor(id, "ready for review");
  assert.strictEqual((await call("PATCH", `/api/jobs/${id}`, { title: "late" })).status, 409);
});

test("the job stream replays the run's lines, follows new ones and state, and ends with the run",
  async (t) => {
    const { base, auth, call, jobDir, waitFor } = await start(t, "gate");
    const { body: { id } } = await call("POST", "/api/jobs", NEW);
    assert.strictEqual((await fetch(`${base}/api/jobs/job-00000000/stream`, { headers: auth })).status, 404);
    await call("POST", `/api/jobs/${id}/run`);
    const run = path.join(jobDir(id), "runs", "1");
    await waitFor(id, "starting");
    fs.writeFileSync(path.join(run, "go-start"), "");
    await waitFor(id, "running");
    const res = await fetch(`${base}/api/jobs/${id}/stream`, { headers: auth });
    assert.strictEqual(res.headers.get("content-type"), "text/event-stream");
    fs.writeFileSync(path.join(run, "go-end"), "");
    const got = events(await res.text());
    const lines = fs.readFileSync(path.join(run, "stream.jsonl"), "utf8").trim().split("\n");
    assert.deepStrictEqual(got.filter((e) => e.event === "message").map((e) => e.data),
      lines.map((l) => JSON.parse(l)));
    const states = got.filter((e) => e.event === "state").map((e) => e.data);
    assert.deepStrictEqual(states[0], { state: "running", cost: 0 });
    assert.deepStrictEqual(states.at(-1), { state: "ready for review", cost: 0.01 });
  });

test("/api/events sends one line per job change", async (t) => {
  const { base, auth, call } = await start(t);
  // aborted in the test itself: server.close (an after hook) waits for this connection to end
  const abort = new AbortController();
  const res = await fetch(`${base}/api/events`, { headers: auth, signal: abort.signal });
  assert.strictEqual(res.headers.get("content-type"), "text/event-stream");
  const { body: { id } } = await call("POST", "/api/jobs", NEW);
  await call("POST", `/api/jobs/${id}/run`);
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let body = "";
  try {
    while (!body.includes("ready for review")) body += (await reader.read()).value;
  } finally { abort.abort(); }
  const states = events(body.slice(0, body.lastIndexOf("\n\n") + 2)).map((e) => e.data)
    .filter((d) => d.id === id).map((d) => d.state);
  assert.deepStrictEqual([...new Set(states)], ["queued", "starting", "running", "ready for review"]);
  assert.deepStrictEqual(Object.keys(events(body).at(-1).data), ["id", "state", "cost"]);
});

test("the queue and events routes refuse any Origin", async (t) => {
  const { base, auth } = await start(t);
  for (const p of ["/api/queue", "/api/events"]) {
    const res = await fetch(base + p, { headers: { ...auth, origin: "http://localhost:4317" } });
    assert.strictEqual(res.status, 403, p);
  }
});

// --- spend gate and keys (#30) ---

const ledgerOf = (orgRoot) => path.join(orgRoot, "acme", "spring", "spend.jsonl");
const ledger = (orgRoot) => fs.readFileSync(ledgerOf(orgRoot), "utf8").trim().split("\n")
  .map((l) => JSON.parse(l));

test("a job whose estimate is over what the campaign has left waits for approve_spend, " +
  "which raises the cap by what it needs and starts it", async (t) => {
  const raised = [];
  const { base, auth, call, orgRoot, waitFor } = await start(t, "ok",
    { onCapRaised: (ref, cap) => raised.push([ref, cap]) });
  fs.writeFileSync(ledgerOf(orgRoot), JSON.stringify({ ts: "2026-10-15T00:00:00Z", job: "job-old",
    run: 1, provider: "openrouter", kind: "actual", usd: 4, note: null }) + "\n");
  assert.strictEqual((await call("POST", "/api/jobs", { ...NEW, estimate: -1 })).status, 400);
  const { body: { id } } = await call("POST", "/api/jobs", { ...NEW, estimate: 8 });
  const queued = (await call("POST", `/api/jobs/${id}/run`)).body;
  assert.strictEqual(queued.state, "queued");
  assert.deepStrictEqual(queued.needsApproval, { usd: 8, remaining: 6 });
  await new Promise((r) => setTimeout(r, 100));
  assert.deepStrictEqual((await call("GET", `/api/jobs/${id}`)).body.runs, []);
  const spend = (await call("GET", "/api/spend")).body;
  assert.deepStrictEqual(spend, { campaigns: [
    { ref: "acme/brand-kit", cap: 10, spent: 0, reserved: 0, waiting: [] },
    { ref: "acme/spring", cap: 10, spent: 4, reserved: 0, waiting: [id] }], runpod: null });

  const client = await new McpClient({ name: "engine", url: `${base}/mcp`, headers: auth }).connect();
  t.after(() => client.close());
  const approved = JSON.parse((await client.callTool("approve_spend", { run: id })).text);
  assert.strictEqual(approved.needsApproval, undefined);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(orgRoot, "acme", "spring",
    "spend.json"))), { cap: 12 });
  assert.deepStrictEqual(raised, [["acme/spring", 12]]);
  await waitFor(id, "ready for review");
  assert.ok((await client.callTool("approve_spend", { run: id })).isError);
  assert.strictEqual((await call("POST", `/api/jobs/${id}/approve-spend`)).status, 409);
  const res = await fetch(`${base}/api/spend`, { headers: { ...auth, origin: "http://localhost:4317" } });
  assert.strictEqual(res.status, 403);
});

test("a paid call over the cap is refused mid-run: the run pauses with its handoff, " +
  "and approve-spend continues it", async (t) => {
  const { call, jobDir, orgRoot, waitFor } = await start(t, "spend");
  const { body: { id } } = await call("POST", "/api/jobs", NEW);
  await call("POST", `/api/jobs/${id}/run`);
  const paused = await waitFor(id, "queued");
  assert.deepStrictEqual(paused.needsApproval, { usd: 50, remaining: 9.5 });
  assert.strictEqual(paused.runs[0].paused, true);
  assert.strictEqual(paused.handoff, "runs/1/handoff.md");
  assert.strictEqual(fs.readFileSync(path.join(jobDir(id), "runs", "1", "handoff.md"), "utf8"),
    "paused at the spend gate");
  const lines = ledger(orgRoot);
  assert.deepStrictEqual(lines.map((l) => [l.kind, l.usd, l.provider, l.job, l.run]), [
    ["reserve", 1, "openrouter", id, 1], ["actual", 0.5, "openrouter", id, 1],
    ["release", 1, "openrouter", id, 1], ["refused", 50, "kling", id, 1]]);
  assert.deepStrictEqual((await call("GET", "/api/spend")).body.campaigns[1].waiting, [id]);

  assert.strictEqual((await call("POST", `/api/jobs/${id}/approve-spend`, { usd: -1 })).status, 400);
  // an approval may ask for more than the refused call: $60 must fit now
  const approved = await call("POST", `/api/jobs/${id}/approve-spend`, { usd: 60 });
  assert.strictEqual(approved.status, 200);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(orgRoot, "acme", "spring",
    "spend.json"))), { cap: 60.5 });
  const cap = ledger(orgRoot).at(-1);
  assert.deepStrictEqual([cap.kind, cap.usd, cap.cap, cap.job], ["cap", 50.5, 60.5, id]);
  const job = await waitFor(id, "ready for review");
  assert.strictEqual(job.runs.length, 2);
  const report = fs.readFileSync(path.join(jobDir(id), "runs", "2", "report.md"), "utf8");
  assert.ok(report.includes(path.join(jobDir(id), "runs", "1", "handoff.md")), report);
  assert.ok(report.includes("spend gate"), report);
});

test("a run that was refused once but still finished with a report goes to review, " +
  "the refusal noted", async (t) => {
  const { call, waitFor } = await start(t, "spend,recover");
  const { body: { id } } = await call("POST", "/api/jobs", NEW);
  await call("POST", `/api/jobs/${id}/run`);
  const job = await waitFor(id, "ready for review");
  assert.strictEqual(job.needsApproval, undefined);
  assert.deepStrictEqual(job.runs[0].refused, { usd: 50, provider: "kling" });
  assert.strictEqual(job.runs[0].paused, undefined);
});

test("a reservation the run never settled is closed at its worst case when the run ends",
  async (t) => {
    const { call, orgRoot, waitFor } = await start(t, "nosettle");
    const { body: { id } } = await call("POST", "/api/jobs", NEW);
    await call("POST", `/api/jobs/${id}/run`);
    await waitFor(id, "ready for review");
    assert.deepStrictEqual(ledger(orgRoot).map((l) => [l.kind, l.usd, l.job, l.run]), [
      ["reserve", 2, id, 1], ["actual", 2, id, 1], ["release", 2, id, 1]]);
    const row = (await call("GET", "/api/spend")).body.campaigns[1];
    assert.deepStrictEqual([row.spent, row.reserved], [2, 0]);
  });

test("a run gets only the allowlisted keys from keys.env, and no key value reaches what the " +
  "engine writes", async (t) => {
  const KEY = "fk-or-v1-planted0123456789";
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "output-jobs-"));
  fs.writeFileSync(path.join(root, "keys.env"), [`OPENROUTER_API_KEY=${KEY}`,
    "OPENROUTER_MANAGEMENT_KEY=mgmt-planted-0123456789", "RUNPOD_API_KEY=rp-planted-0123456789",
    "ANTHROPIC_API_KEY=fk-ant-planted-0123456789"].join("\n"));
  const inherited = { RUNPOD_API_KEY: process.env.RUNPOD_API_KEY,
    ANTHROPIC_AUTH_TOKEN: process.env.ANTHROPIC_AUTH_TOKEN };
  process.env.RUNPOD_API_KEY = "rp-inherited-0123456789";
  process.env.ANTHROPIC_AUTH_TOKEN = "auth-inherited-0123456789";
  t.after(() => { for (const [k, v] of Object.entries(inherited))
    if (v === undefined) delete process.env[k]; else process.env[k] = v; });
  const { call, jobDir, orgRoot, waitFor } = await start(t, "leak", { root });
  // the brand kit's own ledger stays out of campaign snapshots
  fs.writeFileSync(path.join(orgRoot, "acme", "brand-kit", "spend.jsonl"), "");
  const { body: { id } } = await call("POST", "/api/jobs", NEW);
  await call("POST", `/api/jobs/${id}/run`);
  await waitFor(id, "ready for review");
  const run = path.join(jobDir(id), "runs", "1");
  const env = JSON.parse(fs.readFileSync(path.join(run, "env.json"), "utf8"));
  for (const k of ["OPENROUTER_API_KEY", "OE_SPEND_LEDGER", "OE_JOB", "OE_RUN"])
    assert.ok(env.includes(k), k);
  for (const k of ["OPENROUTER_MANAGEMENT_KEY", "RUNPOD_API_KEY", "ANTHROPIC_API_KEY",
    "ANTHROPIC_AUTH_TOKEN"]) assert.ok(!env.includes(k), k);
  // plugin scripts load keys through OE_KEYS_FILE: a per-run file with only the allowlist,
  // outside the run folder and gone once the run ends
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(run, "loadkeys.json"), "utf8")),
    ["OPENROUTER_API_KEY"]);
  assert.deepStrictEqual(fs.readdirSync(path.join(root, "data", "run-keys")), []);
  assert.ok(!fs.existsSync(path.join(orgRoot, "acme", "spring", "brand-kit-snapshot", "spend.jsonl")));
  assert.strictEqual(ledger(orgRoot)[0].note, "with [redacted]");
  for (const f of ["stream.jsonl", "report.md", "items/notes.md", "sources/log.txt",
    "items/deep/page.html"]) {
    const s = fs.readFileSync(path.join(run, f), "utf8");
    assert.ok(!s.includes(KEY) && s.includes("[redacted]"), f);
  }
  await call("POST", `/api/jobs/${id}/finalize`, { items: ["a.png"] });
  const summary = fs.readFileSync(path.join(jobDir(id), "summary.md"), "utf8");
  assert.strictEqual(summary, "made it with [redacted]");

  // a failed run's stderr lands in job.json's error, redacted too
  const { call: call2, waitFor: waitFor2 } = await start(t, "leak,fail", { root });
  const { body: { id: id2 } } = await call2("POST", "/api/jobs", NEW);
  await call2("POST", `/api/jobs/${id2}/run`);
  assert.strictEqual((await waitFor2(id2, "failed")).error, "key [redacted]\nfake claude blew up\n");
});

test("a ledger the engine cannot read never skips redaction or fails the run", async (t) => {
  const KEY = "fk-or-v1-planted0123456789";
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "output-jobs-"));
  fs.writeFileSync(path.join(root, "keys.env"), `OPENROUTER_API_KEY=${KEY}\n`);
  const { call, jobDir, orgRoot, waitFor } = await start(t, "leak,gate", { root });
  // the engine logs the ledger trouble; keep it out of the test output
  const error = console.error;
  console.error = () => {};
  t.after(() => { console.error = error; });
  const { body: { id } } = await call("POST", "/api/jobs", NEW);
  await call("POST", `/api/jobs/${id}/run`);
  await waitFor(id, "starting");
  // once the run has reserved, the ledger gets a bad line in the middle
  const file = ledgerOf(orgRoot);
  while (!fs.existsSync(file) || !fs.readFileSync(file, "utf8").includes('"reserve"'))
    await new Promise((r) => setTimeout(r, 20));
  fs.writeFileSync(file, "garbage\n" + fs.readFileSync(file, "utf8"));
  const run = path.join(jobDir(id), "runs", "1");
  fs.writeFileSync(path.join(run, "go-start"), "");
  fs.writeFileSync(path.join(run, "go-end"), "");
  await waitFor(id, "ready for review");
  const report = fs.readFileSync(path.join(jobDir(id), "runs", "1", "report.md"), "utf8");
  assert.ok(!report.includes(KEY) && report.includes("[redacted]"));
});
