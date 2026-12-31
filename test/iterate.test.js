// The assets layer (#40): a job's sources by kind, and iterating on them from the app.
import { test } from "node:test";
import assert from "node:assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "../server.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FAKE_BRIDGE = path.join(HERE, "fake-bridge.js");
const FAKE_CLAUDE = path.join(HERE, "fake-claude.js");
const FAKE_BLENDER = path.join(HERE, "fake-blender.js");
const SET = { product: "flakes", ingredients: false, kind: "lighting-set", detail: "draft", angle: "front",
  aspect: "1:1", presets: ["soft-box"] };
const LOCKED = "---\nstatus: locked\n---\n";
const DESIGN = `${LOCKED}# Acme\n\n## Colours\n\n- Oat #F2E6D0\n- Ink #1a1a2e\n- not a colour #12345\n`;
const WORKFLOW = { id: "wf-1", name: "Hero still", estimate: 0.4, graph: { nodes: [
  { id: "n1", type: "nodetool.input.StringInput", data: { name: "prompt", value: "a bowl" } },
  { id: "n2", type: "fal.FluxDev", data: { steps: 20, guidance: 3.5 } },
] } };

// A temp engine with org acme (locked DESIGN.md) and campaign spring, whose job job-00000001 came
// back from run 1 with one item and four sources: an Open Design folder, a NodeTool workflow,
// a .blend and a text file. opened records the `open` argv of each "Open in". render makes it a
// render job of the snapshot's product "flakes" (the fake Blender renders it); fake is the fake
// claude's flags, kit the brand kit's DESIGN.md, job overrides job.json fields, config the engine's.
const start = async (t, { room = "mac", state = "ready for review", render, fake = "ok,odsource", kit = DESIGN,
  job: extra = {}, config = {} } = {}) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "output-iterate-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const orgRoot = path.join(root, "orgs");
  const campaign = path.join(orgRoot, "acme", "spring");
  fs.mkdirSync(path.join(orgRoot, "acme", "brand-kit"), { recursive: true });
  fs.writeFileSync(path.join(orgRoot, "acme", "brand-kit", "DESIGN.md"), kit);
  fs.mkdirSync(path.join(campaign, "brand-kit-snapshot"), { recursive: true });
  // the shared campaign stages (#44) are not under test here
  fs.writeFileSync(path.join(campaign, "campaign.json"), JSON.stringify({ stages: "off" }));
  fs.writeFileSync(path.join(campaign, "brand-kit-snapshot", "DESIGN.md"), DESIGN);
  const product = path.join(campaign, "brand-kit-snapshot", "products", "flakes");
  fs.mkdirSync(path.join(product, "model"), { recursive: true });
  fs.writeFileSync(path.join(product, "model", "box.glb"), "ok");
  const job = path.join(campaign, "jobs", "job-00000001");
  const run1 = path.join(job, "runs", "1");
  fs.mkdirSync(path.join(run1, "items"), { recursive: true });
  fs.mkdirSync(path.join(run1, "sources", "card"), { recursive: true });
  fs.writeFileSync(path.join(run1, "items", "card-1080x1080.png"), "v1");
  fs.writeFileSync(path.join(run1, "sources", "card", "open-design.json"),
    JSON.stringify({ project: "p1", file: "index.html" }));
  fs.writeFileSync(path.join(run1, "sources", "flow.nodetool.json"), JSON.stringify(WORKFLOW));
  fs.writeFileSync(path.join(run1, "sources", "scene.blend"), "blend");
  fs.writeFileSync(path.join(run1, "sources", "notes.txt"), "notes v1");
  fs.writeFileSync(path.join(run1, "report.md"), "# Report");
  const src = (f) => path.join("runs", "1", "sources", f);
  fs.writeFileSync(path.join(job, "job.json"), JSON.stringify({ id: "job-00000001", org: "acme",
    campaign: "spring", title: "Social cards", stages: ["design"], criteria: "On brand", state,
    runs: [{ n: 1, room, agent: { harness: "claude-code", model: null }, report: "runs/1/report.md",
      exit: 0, cost: 0, started: "2026-10-15T00:00:00.000Z", ended: "2026-10-15T00:01:00.000Z" }],
    items: [{ file: "card-1080x1080.png", version: 1, run: 1, review: "pass", feedback: null }],
    sources: [src("card"), src("flow.nodetool.json"), src("notes.txt"), src("scene.blend")],
    handoff: null, cost: 0, error: null, archived: false, ...render && { render, renderReview: false },
    ...extra }, null, 2));
  const opened = [];
  const server = createServer({ dataDir: path.join(root, "data"), orgRoot,
    tokenFile: path.join(root, "engine-token"), claudeBin: FAKE_CLAUDE, claudeArgs: [`--fake=${fake}`], blenderBin: FAKE_BLENDER,
    keysFile: path.join(root, "keys.env"), bridges: { opendesign: FAKE_BRIDGE, nodetool: FAKE_BRIDGE },
    openApp: async (args) => { opened.push(args); }, ...config });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => new Promise((r) => server.close(r)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const auth = { authorization: `Bearer ${fs.readFileSync(path.join(root, "engine-token"), "utf8")}` };
  const call = async (method, p, body) => {
    const res = await fetch(base + p, { method, headers: { ...auth, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, body: await res.json() };
  };
  const waitFor = async (state) => {
    const deadline = Date.now() + 30_000;
    let j;
    while (Date.now() < deadline) {
      j = (await call("GET", "/api/jobs/job-00000001")).body;
      if (j.state === state) return j;
      await new Promise((r) => setTimeout(r, 30));
    }
    assert.fail(`job stayed ${j.state}, wanted ${state}: ${j.error}`);
  };
  const bytes = async (file) => (await fetch(`${base}/api/jobs/job-00000001/items/${file}`, { headers: auth })).text();
  const calls = (n) => fs.readFileSync(path.join(job, "runs", String(n), "bridge-calls.jsonl"), "utf8")
    .trim().split("\n").map((l) => JSON.parse(l));
  return { call, waitFor, bytes, calls, job, campaign, opened, base, auth };
};

const OD = "runs/1/sources/card";
const NT = "runs/1/sources/flow.nodetool.json";

test("a job's assets: each source with its kind and what the app can edit", async (t) => {
  const { call, base, auth } = await start(t);
  const { status, body } = await call("GET", "/api/jobs/job-00000001/assets");
  assert.strictEqual(status, 200);
  assert.deepStrictEqual(body.map((a) => [a.source, a.kind]), [[OD, "open-design"], [NT, "nodetool"],
    ["runs/1/sources/notes.txt", "generic"], ["runs/1/sources/scene.blend", "blender"]]);
  const [od, nt, generic, blend] = body;
  assert.deepStrictEqual(od.editable.texts, ["headline", "subline", "button"]);
  assert.deepStrictEqual(od.editable.colours, ["#f2e6d0", "#1a1a2e"]);
  assert.ok(od.editable.sizes.length && od.editable.sizes.every(([w, h]) => w > 0 && h > 0));
  assert.deepStrictEqual(nt.editable, { workflow: "wf-1", nodes: [
    { id: "n1", type: "nodetool.input.StringInput", settings: { name: "prompt", value: "a bowl" } },
    { id: "n2", type: "fal.FluxDev", settings: { steps: 20, guidance: 3.5 } }] });
  assert.deepStrictEqual(generic.editable, {});
  // not a render job: its .blend has no engine re-render, only the agent and Open in
  assert.deepStrictEqual(blend.editable, {});

  const all = await call("GET", "/api/campaigns/acme/spring/assets");
  assert.strictEqual(all.status, 200);
  assert.deepStrictEqual(all.body.map((a) => [a.job, a.source]), body.map((a) => ["job-00000001", a.source]));
  assert.strictEqual((await call("GET", "/api/campaigns/acme/nope/assets")).status, 404);
  assert.strictEqual((await call("GET", "/api/jobs/job-nope/assets")).status, 404);
  // engine routes: no browser
  for (const p of ["/api/campaigns/acme/spring/assets", "/api/jobs/job-00000001/assets"])
    assert.strictEqual((await fetch(base + p, { headers: { ...auth, origin: "http://localhost:4317" } })).status, 403, p);
});

test("od-reexport: new texts and a DESIGN.md colour come back as new item versions, $0, even from finalized",
  async (t) => {
    const { call, waitFor, bytes, calls, job: dir } = await start(t, { state: "finalized" });
    fs.writeFileSync(path.join(dir, "summary.md"), "the first summary");
    const it = await call("POST", "/api/jobs/job-00000001/assets/iterate", { source: OD, action: "od-reexport",
      params: { texts: { headline: "Oats, finally", button: "Shop" }, background: "#1A1A2E",
        sizes: [[1080, 1080], [1080, 1350]] } });
    assert.strictEqual(it.status, 202, JSON.stringify(it.body));
    const job = await waitFor("ready for review");
    assert.deepStrictEqual(job.items.map(({ file, version, run, review }) => [file, version, run, review]),
      [["card-1080x1080.png", 2, 2, null], ["card-1080x1350.png", 1, 2, null]]);
    assert.strictEqual(await bytes("card-1080x1350.png"), "png 1080x1350");
    assert.deepStrictEqual(job.runs.at(-1).agent, { harness: "open-design", model: null });
    assert.strictEqual(job.runs.at(-1).cost, 0);
    assert.strictEqual(job.runs.at(-1).exit, 0);
    const [edit, ...exports] = calls(2);
    assert.strictEqual(edit.cmd, "run");
    assert.strictEqual(edit.project, "p1");
    for (const want of ["Oats, finally", "Shop", "#1a1a2e"]) assert.ok(edit.message.includes(want), edit.message);
    assert.ok(!edit.message.includes("subline"), "only the texts given change");
    assert.deepStrictEqual(exports.map((c) => [c.cmd, c.project, c.file, c.format, c.width, c.height]),
      [["export", "p1", "index.html", "image", "1080", "1080"], ["export", "p1", "index.html", "image", "1080", "1350"]]);

    // sizes only: no edit run, just the exports
    await call("POST", "/api/jobs/job-00000001/assets/iterate", { source: OD, action: "od-reexport",
      params: { sizes: [[1920, 1080]] } });
    const again = await waitFor("ready for review");
    assert.strictEqual(again.runs.length, 3);
    assert.deepStrictEqual(calls(3).map((c) => c.cmd), ["export"]);
    assert.deepStrictEqual(again.items.map((i) => [i.file, i.version]),
      [["card-1080x1080.png", 2], ["card-1080x1350.png", 1], ["card-1920x1080.png", 1]]);

    // finalized again: a kept item is no longer dropped, and the first finalize's summary stays
    const one = await call("POST", "/api/jobs/job-00000001/finalize", { items: ["card-1080x1350.png"] });
    assert.strictEqual(one.status, 200);
    await call("POST", "/api/jobs/job-00000001/assets/iterate", { source: OD, action: "od-reexport",
      params: { sizes: [[1920, 1080]] } });
    await waitFor("ready for review");
    const all = await call("POST", "/api/jobs/job-00000001/finalize", { items: again.items.map((i) => i.file) });
    assert.deepStrictEqual(all.body.items.filter((i) => i.dropped), []);
    assert.strictEqual(fs.readFileSync(path.join(dir, "summary.md"), "utf8"), "the first summary");
  });

test("od-reexport refuses what it cannot do", async (t) => {
  const { call } = await start(t);
  const go = (source, params, action = "od-reexport") =>
    call("POST", "/api/jobs/job-00000001/assets/iterate", { source, action, params });
  const ok = { sizes: [[1080, 1080]] };
  for (const [source, params] of [[OD, { ...ok, background: "#ff0000" }], [OD, { ...ok, background: "red" }],
    [OD, { ...ok, texts: { title: "x" } }], [OD, { ...ok, texts: { headline: 3 } }], [OD, { sizes: [] }],
    [OD, { sizes: [[0, 10]] }], [OD, { sizes: [[1080]] }], [OD, {}], [OD, null], [NT, ok],
    ["runs/1/sources/nope", ok], ["../../../x", ok]])
    assert.strictEqual((await go(source, params)).status, 400, JSON.stringify([source, params]));
  assert.strictEqual((await go(OD, ok, "paint")).status, 400);
  assert.strictEqual((await call("POST", "/api/jobs/job-nope/assets/iterate", { source: OD, action: "od-reexport",
    params: ok })).status, 404);
});

test("od-reexport is Mac only, and waits for a job that is running", async (t) => {
  const cloud = await start(t, { room: "runpod" });
  const body = { source: OD, action: "od-reexport", params: { sizes: [[1080, 1080]] } };
  assert.strictEqual((await cloud.call("POST", "/api/jobs/job-00000001/assets/iterate", body)).status, 409);
  const busy = await start(t);
  assert.strictEqual((await busy.call("POST", "/api/jobs/job-00000001/assets/iterate", body)).status, 202);
  const second = await busy.call("POST", "/api/jobs/job-00000001/assets/iterate", body);
  assert.deepStrictEqual(second, { status: 409, body: { error: "job is running" } });
  await busy.waitFor("ready for review");
});

test("a bridge that fails leaves the job as it was, with the error", async (t) => {
  const { call, waitFor, job } = await start(t);
  const file = path.join(job, "runs", "1", "sources", "card", "open-design.json");
  fs.writeFileSync(file, JSON.stringify({ project: "fail", file: "index.html" }));
  assert.strictEqual((await call("POST", "/api/jobs/job-00000001/assets/iterate", { source: OD,
    action: "od-reexport", params: { sizes: [[1080, 1080]] } })).status, 202);
  const deadline = Date.now() + 10_000;
  let j;
  do j = (await call("GET", "/api/jobs/job-00000001")).body; while (!j.error && Date.now() < deadline);
  assert.strictEqual(j.state, "ready for review");
  assert.match(j.error, /bridge blew up/);
  assert.strictEqual(j.runs.at(-1).exit, 1);
  assert.ok(j.runs.at(-1).ended);
  assert.deepStrictEqual(j.items.map((i) => [i.file, i.version]), [["card-1080x1080.png", 1]]);
});

test("nodetool-rerun: a dry run gives the estimate; the run reserves it, runs the edited graph and settles the actual",
  async (t) => {
    const { call, waitFor, bytes, calls, campaign } = await start(t);
    const body = { source: NT, action: "nodetool-rerun", params: { node: "n1", settings: { value: "a red bowl" } } };
    const dry = await call("POST", "/api/jobs/job-00000001/assets/iterate",
      { ...body, params: { ...body.params, dryRun: true } });
    assert.deepStrictEqual(dry, { status: 200, body: { estimate: 0.4 } });
    assert.strictEqual((await call("GET", "/api/jobs/job-00000001")).body.runs.length, 1, "a dry run runs nothing");

    assert.strictEqual((await call("POST", "/api/jobs/job-00000001/assets/iterate", body)).status, 202);
    const job = await waitFor("ready for review");
    assert.deepStrictEqual(job.items.map((i) => [i.file, i.version, i.run]),
      [["card-1080x1080.png", 1, 1], ["flow.png", 1, 2]]);
    assert.strictEqual(await bytes("flow.png"), "nodetool png");
    assert.strictEqual(job.runs.at(-1).cost, 0.25);
    assert.strictEqual(job.cost, 0.25);
    const [run] = calls(2);
    assert.strictEqual(run.id, "wf-1");
    assert.deepStrictEqual(run.params, { prompt: "a red bowl" });
    assert.strictEqual(run.graph, undefined, "the saved graph runs: only input values change");
    const ledger = fs.readFileSync(path.join(campaign, "spend.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    assert.deepStrictEqual(ledger.map((e) => [e.kind, e.usd, e.provider, e.job, e.run]),
      [["reserve", 0.4, "nodetool", "job-00000001", 2], ["actual", 0.25, "nodetool", "job-00000001", 2],
        ["release", 0.4, "nodetool", "job-00000001", 2]]);
  });

test("nodetool-rerun refuses a bad node, a cloud job, and an estimate over what is left", async (t) => {
  const { call, campaign } = await start(t);
  const go = (params) => call("POST", "/api/jobs/job-00000001/assets/iterate", { source: NT, action: "nodetool-rerun", params });
  for (const params of [{ node: "n9", settings: {} }, { node: "n1", settings: [] }, { node: "n1" }, null])
    assert.strictEqual((await go(params)).status, 400, JSON.stringify(params));
  // until graph runs are verified against live NodeTool, only input nodes change
  assert.deepStrictEqual(await go({ node: "n2", settings: { steps: 30 } }),
    { status: 409, body: { error: "only input-node settings can change for now" } });
  fs.writeFileSync(path.join(campaign, "spend.json"), JSON.stringify({ cap: 0.3 }));
  const refused = await go({ node: "n1", settings: { value: "x" } });
  assert.strictEqual(refused.status, 402);
  assert.match(refused.body.error, /\$0\.4.*\$0\.3/);
  assert.strictEqual((await call("GET", "/api/jobs/job-00000001")).body.runs.length, 1);
  const cloud = await start(t, { room: "runpod" });
  assert.strictEqual((await cloud.call("POST", "/api/jobs/job-00000001/assets/iterate", { source: NT,
    action: "nodetool-rerun", params: { node: "n1", settings: {}, dryRun: true } })).status, 409);
});

test("blender-rerender: a render job's scene renders again with the new preset and angle", async (t) => {
  const { call, waitFor, job } = await start(t, { render: SET });
  const blend = "runs/1/sources/scene.blend";
  const listed = (await call("GET", "/api/jobs/job-00000001/assets")).body.find((a) => a.source === blend);
  assert.deepStrictEqual(listed.editable.angles, ["front", "three-quarter", "back", "top-down", "low-hero", "macro"]);
  assert.ok(listed.editable.presets.includes("low-key"));
  assert.deepStrictEqual([listed.editable.preset, listed.editable.angle], ["soft-box", "front"]);

  for (const params of [{ preset: "nope" }, { angle: "sideways" }])
    assert.strictEqual((await call("POST", "/api/jobs/job-00000001/assets/iterate", { source: blend,
      action: "blender-rerender", params })).status, 400, JSON.stringify(params));
  assert.strictEqual((await call("POST", "/api/jobs/job-00000001/assets/iterate", { source: blend,
    action: "blender-rerender", params: { preset: "low-key", angle: "top-down" } })).status, 202);
  const done = await waitFor("ready for review");
  assert.deepStrictEqual(done.items.map((i) => [i.file, i.version, i.run]),
    [["card-1080x1080.png", 1, 1], ["low-key.png", 1, 2]]);
  assert.deepStrictEqual(done.runs.at(-1).agent, { harness: "blender", model: null });
  // nothing metered: only the vision check's subscription cost, as the fake claude reports it
  assert.strictEqual(done.runs.at(-1).cost, 0.002);
  // the new look is the job's render spec now: the listing and a later redo follow it
  assert.deepStrictEqual([done.render.presets, done.render.angle], [["low-key"], "top-down"]);
  const again = (await call("GET", "/api/jobs/job-00000001/assets")).body.find((a) => a.source === blend);
  assert.deepStrictEqual([again.editable.preset, again.editable.angle], ["low-key", "top-down"]);
  const request = JSON.parse(fs.readFileSync(path.join(job, "runs", "2", "renders", "1", "request.json"), "utf8"));
  assert.strictEqual(request.angle, "top-down");
  assert.ok(fs.existsSync(path.join(job, "runs", "2", "report.md")));
});

test("blender-rerender is for render jobs only", async (t) => {
  const { call } = await start(t);
  const r = await call("POST", "/api/jobs/job-00000001/assets/iterate", { source: "runs/1/sources/scene.blend",
    action: "blender-rerender", params: {} });
  assert.strictEqual(r.status, 409);
});

test("ask-agent: a scoped run of the job, prompted with the message and the source; what it makes comes back as versions",
  async (t) => {
    const { call, waitFor, job } = await start(t, { state: "finalized" });
    const body = { source: "runs/1/sources/notes.txt", action: "ask-agent", params: { message: "Make the notes shorter" } };
    for (const params of [{}, { message: 3 }, { message: "a\u0000b" }])
      assert.strictEqual((await call("POST", "/api/jobs/job-00000001/assets/iterate", { ...body, params })).status, 400);
    const r = await call("POST", "/api/jobs/job-00000001/assets/iterate", body);
    assert.strictEqual(r.status, 202);
    assert.strictEqual(r.body.state, "queued");
    const done = await waitFor("ready for review");
    assert.deepStrictEqual(done.items.map((i) => [i.file, i.version, i.run]),
      [["card-1080x1080.png", 1, 1], ["a.png", 1, 2], ["b.png", 1, 2]]);
    // the sources it did not touch stay listed beside the ones it wrote
    assert.deepStrictEqual(done.sources, ["runs/1/sources/card", "runs/1/sources/flow.nodetool.json",
      "runs/1/sources/notes.txt", "runs/1/sources/scene.blend", "runs/2/sources/poster", "runs/2/sources/x.json"]);
    const poster = (await call("GET", "/api/jobs/job-00000001/assets")).body.find((a) => a.source === "runs/2/sources/poster");
    assert.strictEqual(poster.kind, "open-design");
    const report = fs.readFileSync(path.join(job, "runs", "2", "report.md"), "utf8");
    assert.match(report, /Make the notes shorter/);
    assert.ok(report.includes(path.join(job, "runs", "1", "sources", "notes.txt")), report);
    assert.ok(!report.includes("This is a redo run"));
    assert.strictEqual(done.ask, undefined);
  });

test("Open in: the source opens in its app on the Mac; Bring back makes its saved file a new item version",
  async (t) => {
    const { call, waitFor, bytes, job, opened } = await start(t, { state: "finalized" });
    const abs = (s) => fs.realpathSync(path.join(job, s));
    for (const s of [OD, NT, "runs/1/sources/scene.blend", "runs/1/sources/notes.txt"])
      assert.deepStrictEqual(await call("POST", "/api/jobs/job-00000001/assets/open", { source: s }),
        { status: 200, body: { opened: s } });
    // a generic file is revealed in Finder, never run
    assert.deepStrictEqual(opened, [["-a", "Open Design", abs(OD)], ["-a", "Nodetool", abs(NT)],
      ["-a", "Blender", abs("runs/1/sources/scene.blend")], ["-R", abs("runs/1/sources/notes.txt")]]);
    assert.strictEqual((await call("POST", "/api/jobs/job-00000001/assets/open", { source: "../x" })).status, 400);

    // saved in its app, then brought back twice: each time a new version
    fs.writeFileSync(path.join(job, "runs", "1", "sources", "notes.txt"), "notes v2");
    const back = await call("POST", "/api/jobs/job-00000001/assets/import", { source: "runs/1/sources/notes.txt" });
    assert.strictEqual(back.status, 202);
    let j = await waitFor("ready for review");
    assert.deepStrictEqual(j.items.at(-1), { file: "notes.txt", version: 1, run: 2, review: null, feedback: null });
    assert.deepStrictEqual(j.runs.at(-1).agent, { harness: "import", model: null });
    assert.strictEqual(await bytes("notes.txt"), "notes v2");
    fs.writeFileSync(path.join(job, "runs", "1", "sources", "notes.txt"), "notes v3");
    await call("POST", "/api/jobs/job-00000001/assets/import", { source: "runs/1/sources/notes.txt" });
    j = await waitFor("ready for review");
    assert.strictEqual(j.runs.length, 3);
    assert.deepStrictEqual(j.items.at(-1), { file: "notes.txt", version: 2, run: 3, review: null, feedback: null });
    assert.strictEqual(await bytes("notes.txt"), "notes v3");
    // a folder is not an item
    assert.strictEqual((await call("POST", "/api/jobs/job-00000001/assets/import", { source: OD })).status, 409);
  });

test("an iteration holds a live slot: Stop kills it, and a full Mac refuses another", async (t) => {
  const { call, waitFor, job } = await start(t, { config: { maxLocalRuns: 1 } });
  fs.writeFileSync(path.join(job, "runs", "1", "sources", "card", "open-design.json"),
    JSON.stringify({ project: "hang", file: "index.html" }));
  const body = { source: OD, action: "od-reexport", params: { sizes: [[1080, 1080]] } };
  assert.strictEqual((await call("POST", "/api/jobs/job-00000001/assets/iterate", body)).status, 202);
  assert.deepStrictEqual((await call("GET", "/api/queue")).body.running, ["job-00000001"]);
  assert.deepStrictEqual(await call("POST", "/api/jobs/job-00000001/assets/iterate", body),
    { status: 409, body: { error: "the Mac is busy (1 runs)" } });
  // the bridge is hanging until stopped
  const pidFile = path.join(job, "runs", "2", "bridge.pid");
  for (const end = Date.now() + 20_000; !fs.existsSync(pidFile) && Date.now() < end;)
    await new Promise((r) => setTimeout(r, 20));
  assert.ok(fs.existsSync(pidFile), "the bridge started");
  assert.strictEqual((await call("POST", "/api/jobs/job-00000001/stop")).status, 200);
  const j = await waitFor("ready for review");
  assert.strictEqual(j.error, "stopped by user");
  assert.strictEqual(j.runs.at(-1).exit, null);
  assert.ok(j.runs.at(-1).ended);
  assert.deepStrictEqual(j.items.map((i) => [i.file, i.version]), [["card-1080x1080.png", 1]]);
  // the kill is sent before the job is updated; the bridge may take a moment to exit
  const alive = () => { try { return process.kill(Number(fs.readFileSync(pidFile, "utf8")), 0); } catch { return false; } };
  for (const end = Date.now() + 10_000; alive() && Date.now() < end;) await new Promise((r) => setTimeout(r, 20));
  assert.ok(!alive(), "the bridge is gone");
  assert.deepStrictEqual((await call("GET", "/api/queue")).body.running, []);
});

test("a failed NodeTool re-run costs what the ledger books for it", async (t) => {
  const { call, waitFor, job, campaign } = await start(t);
  fs.writeFileSync(path.join(job, "runs", "1", "sources", "flow.nodetool.json"),
    JSON.stringify({ ...WORKFLOW, id: "fail" }));
  await call("POST", "/api/jobs/job-00000001/assets/iterate", { source: NT, action: "nodetool-rerun",
    params: { node: "n1", settings: { value: "x" } } });
  let j;
  for (let i = 0; i < 300 && !(j = (await call("GET", "/api/jobs/job-00000001")).body).error; i++)
    await new Promise((r) => setTimeout(r, 20));
  assert.match(j.error, /bridge blew up/);
  assert.strictEqual(j.runs.at(-1).cost, 0.4);
  const ledger = fs.readFileSync(path.join(campaign, "spend.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.deepStrictEqual(ledger.filter((e) => e.kind === "actual").map((e) => e.usd), [0.4]);
});

test("ids an agent wrote are checked before they reach a bridge's argv", async (t) => {
  const { call, job } = await start(t);
  fs.writeFileSync(path.join(job, "runs", "1", "sources", "card", "open-design.json"),
    JSON.stringify({ project: "--out=/tmp/x", file: "index.html" }));
  fs.writeFileSync(path.join(job, "runs", "1", "sources", "flow.nodetool.json"),
    JSON.stringify({ ...WORKFLOW, id: "-x" }));
  assert.strictEqual((await call("POST", "/api/jobs/job-00000001/assets/iterate", { source: OD,
    action: "od-reexport", params: { sizes: [[1080, 1080]] } })).status, 409);
  assert.strictEqual((await call("POST", "/api/jobs/job-00000001/assets/iterate", { source: NT,
    action: "nodetool-rerun", params: { node: "n1", settings: {}, dryRun: true } })).status, 409);
});

test("ask-agent keeps its scope through a spend-gate pause and merges, never replaces", async (t) => {
  const { call, waitFor } = await start(t, { fake: "ok,spend,spendat2" });
  await call("POST", "/api/jobs/job-00000001/assets/iterate", { source: "runs/1/sources/notes.txt",
    action: "ask-agent", params: { message: "Shorter notes" } });
  const paused = await waitFor("queued");
  for (let i = 0; i < 300 && !(await call("GET", "/api/jobs/job-00000001")).body.needsApproval; i++)
    await new Promise((r) => setTimeout(r, 20));
  assert.strictEqual((await call("POST", "/api/jobs/job-00000001/approve-spend", {})).status, 200);
  const done = await waitFor("ready for review");
  assert.strictEqual(done.runs.length, 3);
  assert.deepStrictEqual(done.runs[2].ask?.message, "Shorter notes");
  assert.deepStrictEqual(done.items.map((i) => [i.file, i.version, i.run]),
    [["card-1080x1080.png", 1, 1], ["a.png", 1, 3], ["b.png", 1, 3]]);
  assert.ok(paused);
});

test("ask-agent on a render job is an agent run, not a re-render", async (t) => {
  const { call, waitFor, job } = await start(t, { render: SET });
  await call("POST", "/api/jobs/job-00000001/assets/iterate", { source: "runs/1/sources/scene.blend",
    action: "ask-agent", params: { message: "Tilt the box" } });
  const done = await waitFor("ready for review");
  assert.deepStrictEqual(done.runs.at(-1).agent.harness, "claude-code");
  assert.deepStrictEqual(done.items.map((i) => [i.file, i.version]),
    [["card-1080x1080.png", 1], ["a.png", 1], ["b.png", 1]]);
  assert.strictEqual(done.ask, undefined);
  assert.match(fs.readFileSync(path.join(job, "runs", "2", "report.md"), "utf8"), /Tilt the box/);
});

test("ask-agent goes through run_job's checks: a locked DESIGN.md, and the plan-first spend check",
  async (t) => {
    const unlocked = await start(t, { kit: "---\nstatus: draft\n---\n" });
    const body = { source: "runs/1/sources/notes.txt", action: "ask-agent", params: { message: "x" } };
    assert.deepStrictEqual(await unlocked.call("POST", "/api/jobs/job-00000001/assets/iterate", body),
      { status: 409, body: { error: "DESIGN.md is not locked for acme" } });
    const broke = await start(t);
    fs.writeFileSync(path.join(broke.campaign, "spend.json"), JSON.stringify({ cap: 0 }));
    const r = await broke.call("POST", "/api/jobs/job-00000001/assets/iterate", body);
    assert.strictEqual(r.status, 202);
    assert.deepStrictEqual([r.body.state, r.body.needsApproval], ["queued", { usd: 0, remaining: 0 }]);
  });

test("a restart during an iteration puts the job back as it was", async (t) => {
  const { call } = await start(t, { job: { state: "running", runs: [
    { n: 1, room: "mac", agent: { harness: "claude-code", model: null }, report: "runs/1/report.md", exit: 0, cost: 0 },
    { n: 2, room: "mac", agent: { harness: "open-design", model: null }, ended: null, cost: 0, exit: null,
      pid: null, iteration: true, before: "finalized" }] } });
  const j = (await call("GET", "/api/jobs/job-00000001")).body;
  assert.strictEqual(j.state, "finalized");
  assert.strictEqual(j.error, "engine restarted");
  assert.ok(j.runs[1].ended);
});
