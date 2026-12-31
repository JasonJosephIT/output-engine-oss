import { test } from "node:test";
import assert from "node:assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createServer } from "../server.js";
import { renderGap } from "../brandkit.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FAKE = path.join(HERE, "fake-claude.js");
const FAKE_BLENDER = path.join(HERE, "fake-blender.js");
const LOCKED = "---\nstatus: locked\n---\n";

// A temp engine with org acme, campaign spring and an empty brand kit; claude and Blender are the
// fakes, claude in `mode`.
const start = async (t, { mode = "ok", blender = "ok" } = {}) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "output-brandkit-"));
  const orgRoot = path.join(root, "orgs");
  const kit = path.join(orgRoot, "acme", "brand-kit");
  fs.mkdirSync(path.join(orgRoot, "acme", "spring"), { recursive: true });
  // the shared campaign stages (#44) are not under test here
  fs.writeFileSync(path.join(orgRoot, "acme", "spring", "campaign.json"), JSON.stringify({ stages: "off" }));
  fs.mkdirSync(kit, { recursive: true });
  const server = createServer({ dataDir: path.join(root, "data"), orgRoot,
    tokenFile: path.join(root, "engine-token"), claudeBin: FAKE, claudeArgs: [`--fake=${mode}`],
    blenderBin: FAKE_BLENDER, keysFile: path.join(root, "keys.env") });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => new Promise((r) => server.close(r)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const auth = { authorization: `Bearer ${fs.readFileSync(path.join(root, "engine-token"), "utf8")}` };
  const call = async (method, p, body) => {
    const res = await fetch(base + p, { method, headers: { ...auth, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, body: await res.json() };
  };
  const until = async (id, ok) => {
    const deadline = Date.now() + 60_000; // a review package is ~10 renders, slow on a loaded Mac
    let job;
    while (Date.now() < deadline) {
      job = (await call("GET", `/api/jobs/${id}`)).body;
      if (ok(job)) return job;
      await new Promise((r) => setTimeout(r, 25));
    }
    assert.fail(`job ${id} stayed ${job.state}: ${job.error}`);
  };
  const waitFor = (id, state) => until(id, (j) => j.state === state);
  const report = (id, n = 1) => fs.readFileSync(path.join(orgRoot, "acme",
    id.campaign || "brand-kit", "jobs", id.id || id, "runs", String(n), "report.md"), "utf8");
  return { base, auth, call, waitFor, until, orgRoot, kit, report };
};

const JOB = { campaign: "acme/spring", title: "Hero stills", stages: ["render"], criteria: "Two stills" };
const KIT = { campaign: "acme/brand-kit", title: "DESIGN.md", stages: ["brand"], criteria: "Fill it" };

test("renderGap requires a renderable model file, not just .sculta or preview.png", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "output-gap-"));
  const product = path.join(root, "products", "soda");
  fs.mkdirSync(path.join(product, "model"), { recursive: true });
  fs.mkdirSync(path.join(product, "label"), { recursive: true });
  fs.writeFileSync(path.join(product, "product.md"), "---\nstatus: locked\ndimensions: 66x66x122 mm\n---\n");
  fs.writeFileSync(path.join(product, "label", "front.png"), "art");
  fs.writeFileSync(path.join(product, "model", "soda.sculta"), "units(\"mm\")\n");
  fs.writeFileSync(path.join(product, "model", "preview.png"), "png");
  assert.deepStrictEqual(renderGap(root, { product: "soda" }), {
    target: "product:soda",
    missing: ["model/ has no model file"],
  });
  fs.writeFileSync(path.join(product, "model", "soda.glb"), "glb");
  assert.strictEqual(renderGap(root, { product: "soda" }), null);
});

test("DESIGN.md gates campaign runs; a brand kit job edits it in place and finalize locks it",
  async (t) => {
    const { call, waitFor, kit, orgRoot, report, base, auth } = await start(t);
    const { body: job } = await call("POST", "/api/jobs", JOB);
    const refused = await call("POST", `/api/jobs/${job.id}/run`);
    assert.deepStrictEqual(refused, { status: 409, body: { error: "DESIGN.md is not locked for acme" } });
    assert.strictEqual((await call("GET", `/api/jobs/${job.id}`)).body.state, "draft");

    // brand kit jobs need exactly one valid target; campaign jobs take none
    for (const target of [undefined, "logo", "product:", "product:../x", "product:a/b"])
      assert.strictEqual((await call("POST", "/api/jobs", { ...KIT, target })).status, 400, target);
    assert.strictEqual((await call("POST", "/api/jobs", { ...JOB, target: "design" })).status, 400);
    const created = await call("POST", "/api/jobs", { ...KIT, target: "design" });
    assert.strictEqual(created.status, 201);
    const bk = created.body;
    assert.strictEqual(bk.kind, "brand-kit");
    assert.strictEqual(bk.target, "design");
    assert.strictEqual(bk.campaign, "brand-kit");
    assert.ok(fs.existsSync(path.join(kit, "jobs", bk.id, "job.json")));
    assert.deepStrictEqual((await call("GET", "/api/jobs?campaign=acme/brand-kit")).body.map((j) => j.id),
      [bk.id]);

    // not gated by DESIGN.md; the agent is pointed at the target and told not to invent
    await call("POST", `/api/jobs/${bk.id}/run`);
    await waitFor(bk.id, "ready for review");
    const said = report(bk.id);
    assert.ok(said.includes(path.join(kit, "DESIGN.md")), said);
    assert.ok(said.includes("NONE UPLOADED — BLOCKER"));

    // finalize locks the target, and needs it to exist
    const missing = await call("POST", `/api/jobs/${bk.id}/finalize`);
    assert.strictEqual(missing.status, 409);
    assert.match(missing.body.error, /DESIGN\.md/);
    fs.writeFileSync(path.join(kit, "DESIGN.md"), "# Acme\n\nVoice: warm\n");
    assert.strictEqual((await call("POST", `/api/jobs/${bk.id}/finalize`)).body.state, "finalized");
    assert.strictEqual(fs.readFileSync(path.join(kit, "DESIGN.md"), "utf8"),
      LOCKED + "# Acme\n\nVoice: warm\n");

    // now the campaign job runs, and its first run snapshots the brand kit without its jobs
    assert.strictEqual((await call("POST", `/api/jobs/${job.id}/run`)).status, 200);
    await waitFor(job.id, "ready for review");
    const snap = path.join(orgRoot, "acme", "spring", "brand-kit-snapshot");
    assert.deepStrictEqual(fs.readdirSync(snap), ["DESIGN.md"]);
    assert.ok(report({ campaign: "spring", id: job.id }).includes(snap));

    // later runs keep the snapshot; refresh-brand-kit replaces it
    fs.writeFileSync(path.join(kit, "DESIGN.md"), LOCKED + "# Acme v2\n");
    const { body: second } = await call("POST", "/api/jobs", JOB);
    await call("POST", `/api/jobs/${second.id}/run`);
    await waitFor(second.id, "ready for review");
    assert.strictEqual(fs.readFileSync(path.join(snap, "DESIGN.md"), "utf8"), LOCKED + "# Acme\n\nVoice: warm\n");
    assert.strictEqual((await call("POST", "/api/campaigns/acme/spring/refresh-brand-kit")).status, 200);
    assert.strictEqual(fs.readFileSync(path.join(snap, "DESIGN.md"), "utf8"), LOCKED + "# Acme v2\n");
    assert.strictEqual((await call("POST", "/api/campaigns/acme/nope/refresh-brand-kit")).status, 404);
    const res = await fetch(base + "/api/campaigns/acme/spring/refresh-brand-kit",
      { method: "POST", headers: { ...auth, origin: "http://localhost:4317" } });
    assert.strictEqual(res.status, 403);
  });

test("a render job is blocked on brand kit jobs until its product entry is complete", async (t) => {
  const { call, waitFor, until, kit, orgRoot } = await start(t);
  fs.writeFileSync(path.join(kit, "DESIGN.md"), LOCKED);
  const product = path.join(kit, "products", "flakes");
  fs.mkdirSync(path.join(product, "model"), { recursive: true });
  fs.mkdirSync(path.join(product, "label"));
  fs.writeFileSync(path.join(product, "model", "box.glb"), "");
  fs.writeFileSync(path.join(product, "product.md"), "# Flakes\n");

  for (const render of [{ product: "../x" }, { product: "flakes", ingredients: "yes" }, "flakes"])
    assert.strictEqual((await call("POST", "/api/jobs", { ...JOB, render })).status, 400);
  const render = { product: "flakes", ingredients: true };
  const { body: a } = await call("POST", "/api/jobs", { ...JOB, render });
  const { body: b } = await call("POST", "/api/jobs", { ...JOB, render });
  assert.deepStrictEqual(a.render, render);

  // blocked: queued, not started, pointing at one brand kit job that lists what is missing
  const ran = (await call("POST", `/api/jobs/${a.id}/run`)).body;
  assert.strictEqual(ran.state, "queued");
  assert.strictEqual(ran.blockedBy.length, 1);
  const [blocker] = ran.blockedBy;
  const bk = (await call("GET", `/api/jobs/${blocker}`)).body;
  assert.deepStrictEqual([bk.kind, bk.target, bk.title, bk.state],
    ["brand-kit", "product:flakes", "Brand kit: product:flakes", "draft"]);
  for (const s of ["product.md is not locked", "dimensions", "label/"]) assert.ok(bk.criteria.includes(s), s);
  assert.ok(!bk.criteria.includes("model/"));
  // a second job on the same product reuses the open blocker
  assert.deepStrictEqual((await call("POST", `/api/jobs/${b.id}/run`)).body.blockedBy, [blocker]);
  assert.strictEqual((await call("GET", `/api/jobs/${a.id}`)).body.runs.length, 0);

  // the product job finishes, but ingredients are still missing: a new blocker for those
  await call("POST", `/api/jobs/${blocker}/run`);
  await waitFor(blocker, "ready for review");
  fs.writeFileSync(path.join(product, "product.md"), "---\ndimensions: 20x30x7 cm\n---\n# Flakes\n");
  fs.writeFileSync(path.join(product, "label", "front.png"), "");
  await call("POST", `/api/jobs/${blocker}/finalize`);
  assert.strictEqual(fs.readFileSync(path.join(product, "product.md"), "utf8"),
    "---\ndimensions: 20x30x7 cm\nstatus: locked\n---\n# Flakes\n");
  const next = (await call("GET", `/api/jobs/${a.id}`)).body.blockedBy;
  assert.strictEqual(next.length, 1);
  assert.notStrictEqual(next[0], blocker);
  assert.deepStrictEqual((await call("GET", `/api/jobs/${b.id}`)).body.blockedBy, next);
  const ing = (await call("GET", `/api/jobs/${next[0]}`)).body;
  assert.strictEqual(ing.target, "ingredients:flakes");
  assert.ok(ing.criteria.includes("ingredients"));

  // the ingredients job finalizes: both render jobs unblock and run on the snapshot
  await call("POST", `/api/jobs/${ing.id}/run`);
  await waitFor(ing.id, "ready for review");
  fs.mkdirSync(path.join(product, "ingredients", "flake"), { recursive: true });
  fs.writeFileSync(path.join(product, "ingredients", "flake", "flake.png"), "");
  await call("POST", `/api/jobs/${ing.id}/finalize`);
  assert.match(fs.readFileSync(path.join(product, "product.md"), "utf8"), /^---\n(.*\n)*ingredients: locked\n/);
  for (const id of [a.id, b.id]) {
    const job = await until(id, (j) => j.state === "ready for review");
    assert.deepStrictEqual(job.blockedBy, []);
  }
  const snapProduct = path.join(orgRoot, "acme", "spring", "brand-kit-snapshot", "products", "flakes");
  assert.ok(fs.existsSync(path.join(snapProduct, "ingredients", "flake", "flake.png")));

  // the snapshot stays frozen: a later render job does not recopy the product it already holds
  fs.writeFileSync(path.join(product, "model", "box-v2.glb"), "");
  const { body: c } = await call("POST", "/api/jobs", { ...JOB, render });
  await call("POST", `/api/jobs/${c.id}/run`);
  await waitFor(c.id, "ready for review");
  assert.deepStrictEqual(fs.readdirSync(path.join(snapProduct, "model")), ["box.glb"]);
});

test("any finalized brand kit job for the target unblocks the jobs waiting on it", async (t) => {
  const { call, waitFor, kit } = await start(t);
  // CRLF front matter counts as locked too
  fs.writeFileSync(path.join(kit, "DESIGN.md"), "---\r\nstatus: locked\r\n---\r\n# Acme\r\n");
  const product = path.join(kit, "products", "flakes");
  fs.mkdirSync(path.join(product, "model"), { recursive: true });
  fs.mkdirSync(path.join(product, "label"), { recursive: true });
  fs.writeFileSync(path.join(product, "model", "x.glb"), "");
  fs.writeFileSync(path.join(product, "label", "x.png"), "");
  fs.writeFileSync(path.join(product, "product.md"), "---\ndimensions: 1 cm\n---\n");
  const { body: job } = await call("POST", "/api/jobs", { ...JOB, render: { product: "flakes" } });
  const { body: blocked } = await call("POST", `/api/jobs/${job.id}/run`);
  assert.strictEqual(blocked.blockedBy.length, 1);
  // a second, hand-made brand kit job for the same target finalizes first
  const { body: other } = await call("POST", "/api/jobs",
    { ...KIT, title: "Flakes", target: "product:flakes" });
  await call("POST", `/api/jobs/${other.id}/run`);
  await waitFor(other.id, "ready for review");
  await call("POST", `/api/jobs/${other.id}/finalize`);
  assert.deepStrictEqual((await waitFor(job.id, "ready for review")).blockedBy, []);
});

test("stop_job stops a render job that waits on brand kit jobs", async (t) => {
  const { call, kit } = await start(t);
  fs.writeFileSync(path.join(kit, "DESIGN.md"), LOCKED + "# Acme\n");
  const { body: job } = await call("POST", "/api/jobs", { ...JOB, render: { product: "flakes" } });
  assert.strictEqual((await call("POST", `/api/jobs/${job.id}/run`)).body.blockedBy.length, 1);
  const { status, body } = await call("POST", `/api/jobs/${job.id}/stop`);
  assert.deepStrictEqual([status, body.state, body.error], [200, "stopped", "stopped by user"]);
});

test("GET /api/orgs/:org/brand-kit reports DESIGN.md and each product entry's lock status", async (t) => {
  const { call, kit } = await start(t);
  assert.deepStrictEqual(await call("GET", "/api/orgs/acme/brand-kit"),
    { status: 200, body: { design: "missing", products: [] } });
  fs.writeFileSync(path.join(kit, "DESIGN.md"), "# Acme\n");
  fs.mkdirSync(path.join(kit, "products", "oat-crunch"), { recursive: true });
  fs.writeFileSync(path.join(kit, "products", "oat-crunch", "product.md"), LOCKED);
  fs.mkdirSync(path.join(kit, "products", "bran"), { recursive: true });
  assert.deepStrictEqual(await call("GET", "/api/orgs/acme/brand-kit"), { status: 200, body: {
    design: "unlocked",
    products: [{ slug: "bran", status: "missing" }, { slug: "oat-crunch", status: "locked" }] } });
  fs.writeFileSync(path.join(kit, "DESIGN.md"), LOCKED);
  assert.strictEqual((await call("GET", "/api/orgs/acme/brand-kit")).body.design, "locked");
  assert.strictEqual((await call("GET", "/api/orgs/nobody/brand-kit")).status, 404);
  assert.strictEqual((await call("GET", "/api/orgs/%E0%A4/brand-kit")).status, 400);
});

// a product entry "flakes" the fake Blender renders: model, label, reference photos for front and
// three-quarter (none for back or top-down), a solid and a liquid ingredient with ingredient.json and
// one without
const productEntry = (kit, blender = "ok") => {
  const product = path.join(kit, "products", "flakes");
  for (const d of ["model", "label", "refs", "ingredients/flake", "ingredients/milk", "ingredients/crumb"])
    fs.mkdirSync(path.join(product, d), { recursive: true });
  fs.writeFileSync(path.join(product, "product.md"), "---\ndimensions: 20x30x7 cm\n---\n# Flakes\n");
  fs.writeFileSync(path.join(product, "model", "box.glb"), blender);
  fs.writeFileSync(path.join(product, "label", "front.png"), "label art");
  for (const f of ["front.png", "three-quarter.jpg"]) {
    const r = spawnSync("ffmpeg", ["-loglevel", "error", "-y", "-f", "lavfi", "-i", "color=c=red:s=8x6",
      "-frames:v", "1", path.join(product, "refs", f)]);
    assert.strictEqual(r.status, 0, String(r.stderr));
  }
  fs.writeFileSync(path.join(product, "ingredients", "flake", "ingredient.json"), JSON.stringify({ count: 5 }));
  fs.writeFileSync(path.join(product, "ingredients", "milk", "ingredient.json"), JSON.stringify({ shape: "liquid" }));
  fs.writeFileSync(path.join(product, "ingredients", "crumb", "crumb.png"), "");
  return product;
};
// a PNG's [width, height]
const size = (file) => { const b = fs.readFileSync(file); return [b.readUInt32BE(16), b.readUInt32BE(20)]; };
const PACKAGE = ["view-back.png", "view-front-vs-ref.png", "view-front.png", "view-scatter-flake.png",
  "view-three-quarter-vs-ref.png", "view-three-quarter.png", "view-top-down.png", "view-turntable.mp4"];

test("a product brand kit job's run comes back with the engine's review package beside the agent's items",
  async (t) => {
    const { call, waitFor, kit, report } = await start(t);
    productEntry(kit);
    const { body: bk } = await call("POST", "/api/jobs", { ...KIT, title: "Flakes", target: "product:flakes" });
    await call("POST", `/api/jobs/${bk.id}/run`);
    const job = await waitFor(bk.id, "ready for review");

    // the agent was told how to build the product entry with Sculta (not Blender)
    const said = report(bk.id);
    for (const s of ["build the 3D model with Sculta", "product-model", "no image-to-3D", "label/",
      "Never invent", "refs/request-<slug>.md", "estimate", "view-"]) assert.ok(said.includes(s), s);

    // run 2 is the engine's own render on the Mac: four product-real stills at the neutral preset,
    // each beside its reference photo where there is one, a draft turntable, one scatter per solid
    // ingredient with an ingredient.json
    assert.deepStrictEqual(job.runs.map((r) => [r.n, r.agent.harness]), [[1, "claude-code"], [2, "blender"]]);
    assert.deepStrictEqual(job.items.map((i) => i.file).sort(), ["a.png", "b.png", ...PACKAGE]);
    assert.ok(job.items.every((i) => i.version === 1 && i.review === null && !i.flagged), JSON.stringify(job.items));
    const run2 = path.join(kit, "jobs", bk.id, "runs", "2");
    for (const f of PACKAGE) assert.ok(fs.statSync(path.join(run2, "items", f)).size > 0, f);
    // the pair is the still and the photo at one height, side by side
    const [w, h] = size(path.join(run2, "items", "view-front-vs-ref.png"));
    assert.deepStrictEqual([h, w > h], [1024, true]);
    const requests = fs.readdirSync(path.join(run2, "package"), { recursive: true })
      .filter((f) => f.endsWith("request.json"))
      .map((f) => [f.split(path.sep)[0], JSON.parse(fs.readFileSync(path.join(run2, "package", f), "utf8"))]);
    const soft = (await call("GET", "/api/presets")).body.find((p) => p.name === "soft-box").spec;
    for (const angle of ["front", "three-quarter", "back", "top-down"]) {
      const [, req] = requests.find(([d]) => d === angle);
      assert.deepStrictEqual([req.angle, req.kind, req.resolution, req.lights], [angle, "lighting-set",
        [2048, 2048], [soft]]);
    }
    assert.deepStrictEqual(requests.find(([d]) => d === "turntable")[1].kind, "turntable");
    assert.deepStrictEqual(requests.find(([d]) => d === "scatter-flake")[1].ingredients.map((i) => i.slug),
      ["flake"]);
    const said2 = report(bk.id, 2);
    for (const s of ["no refs/back.* photo", "no refs/top-down.* photo", "milk", "liquid"])
      assert.ok(said2.includes(s), s);

    // a redo of the back view rerenders only that view, with no agent run
    await call("POST", `/api/jobs/${bk.id}/review`, { items: [{ item: "view-back.png", verdict: "redo",
      feedback: "too dark" }, { item: "a.png", verdict: "pass" }] });
    const redone = await waitFor(bk.id, "ready for review");
    assert.deepStrictEqual(redone.runs.map((r) => r.agent.harness), ["claude-code", "blender", "blender"]);
    assert.deepStrictEqual(fs.readdirSync(path.join(kit, "jobs", bk.id, "runs", "3", "package")), ["back"]);
    assert.deepStrictEqual(redone.items.filter((i) => i.version === 2).map((i) => [i.file, i.run]),
      [["view-back.png", 3]]);
    assert.strictEqual(redone.items.find((i) => i.file === "a.png").review, "pass");
    assert.ok(report(bk.id, 3).includes("too dark"));
  });

test("a reference request lands in refs/ and the job notes it; design and ingredients targets get no package",
  async (t) => {
    const { call, waitFor, kit, report } = await start(t, { mode: "refrequest" });
    const product = productEntry(kit);
    fs.rmSync(path.join(product, "model", "box.glb")); // no model yet: nothing to render
    const { body: bk } = await call("POST", "/api/jobs", { ...KIT, title: "Flakes", target: "product:flakes" });
    await call("POST", `/api/jobs/${bk.id}/run`);
    const job = await waitFor(bk.id, "ready for review");
    assert.strictEqual(fs.readFileSync(path.join(product, "refs", "request-label.md"), "utf8"),
      "# Needed: a clean label scan\n");
    assert.deepStrictEqual(job.requests, ["refs/request-label.md"]);
    assert.strictEqual(job.runs.length, 1);
    assert.match(report(bk.id), /Review package: not rendered, model\/ has no model file/);

    const { body: ing } = await call("POST", "/api/jobs", { ...KIT, title: "Bits", target: "ingredients:flakes" });
    await call("POST", `/api/jobs/${ing.id}/run`);
    const done = await waitFor(ing.id, "ready for review");
    assert.strictEqual(done.runs.length, 1);
    assert.deepStrictEqual(done.requests, ["refs/request-label.md"]);
    assert.ok(report(ing.id).includes("ingredient.json"));
    assert.ok(!report(ing.id).includes("build the model"));
  });

test("a package item that fails is flagged and noted, the rest of the package still comes back", async (t) => {
  const { call, waitFor, kit, report } = await start(t);
  const product = productEntry(kit, "crash-back"); // the fake Blender fails every back render
  fs.writeFileSync(path.join(product, "refs", "three-quarter.jpg"), "not a photo");
  const { body: bk } = await call("POST", "/api/jobs", { ...KIT, title: "Flakes", target: "product:flakes" });
  await call("POST", `/api/jobs/${bk.id}/run`);
  const job = await waitFor(bk.id, "ready for review");
  assert.deepStrictEqual(job.items.filter((i) => i.flagged).map((i) => [i.file, i.flagged, i.run]),
    [["view-back.png", "failed", 2]]);
  assert.deepStrictEqual(job.items.map((i) => i.file).sort(), ["a.png", "b.png",
    ...PACKAGE.filter((f) => f !== "view-three-quarter-vs-ref.png")]);
  const said = report(bk.id, 2);
  assert.match(said, /view-back\.png: not rendered: Blender failed twice/);
  assert.match(said, /view-three-quarter-vs-ref\.png: not made: ffmpeg failed/);

  // a redo of an agent item and a view: the agent redoes only its own item, then only that view renders
  await call("POST", `/api/jobs/${bk.id}/review`, { items: [{ item: "a.png", verdict: "redo", feedback: "warmer" },
    { item: "view-back.png", verdict: "redo", feedback: "again" }] });
  const redone = await waitFor(bk.id, "ready for review");
  assert.deepStrictEqual(redone.runs.map((r) => r.agent.harness), ["claude-code", "blender", "claude-code", "blender"]);
  const told = report(bk.id, 3);
  assert.ok(told.includes("- a.png: warmer") && !told.includes("view-back.png"), told);
  assert.deepStrictEqual(fs.readdirSync(path.join(kit, "jobs", bk.id, "runs", "4", "package")), ["back"]);
});

test("a package run stopped mid-render is stopped; run_job renders the package again without the agent",
  async (t) => {
    const { call, waitFor, until, kit } = await start(t);
    const product = productEntry(kit, "gate"); // the fake Blender waits for a "go" file
    const { body: bk } = await call("POST", "/api/jobs", { ...KIT, title: "Flakes", target: "product:flakes" });
    await call("POST", `/api/jobs/${bk.id}/run`);
    const pid = path.join(kit, "jobs", bk.id, "runs", "2", "package", "front", "renders", "1", "blender.pid");
    await until(bk.id, () => fs.existsSync(pid));
    assert.strictEqual((await call("POST", `/api/jobs/${bk.id}/stop`)).body.state, "stopped");
    // stopped at once; the run itself ends once its Blender is killed
    const stopped = await until(bk.id, (j) => j.state === "stopped" && j.runs[1].ended);
    assert.deepStrictEqual([stopped.runs.length, stopped.runs[1].exit], [2, null]);
    fs.writeFileSync(path.join(product, "model", "box.glb"), "ok");
    assert.strictEqual((await call("POST", `/api/jobs/${bk.id}/run`)).status, 200);
    const job = await waitFor(bk.id, "ready for review");
    assert.deepStrictEqual(job.runs.map((r) => r.agent.harness), ["claude-code", "blender", "blender"]);
    assert.deepStrictEqual(job.items.map((i) => i.file).sort(), ["a.png", "b.png", ...PACKAGE]);
  });
