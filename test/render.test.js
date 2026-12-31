import { test } from "node:test";
import assert from "node:assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";
import { createServer } from "../server.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FAKE_CLAUDE = path.join(HERE, "fake-claude.js");
const FAKE_BLENDER = path.join(HERE, "fake-blender.js");
const LOCKED = "---\nstatus: locked\n---\n";

// A temp engine: org acme with a locked DESIGN.md and a complete, locked product entry "flakes"
// whose model file holds the fake Blender's mode; campaign spring. claude is the fake in `mode`.
// root reuses an earlier engine's folders (a restart); config overrides engine settings.
const start = async (t, { mode = "ok", blender = "ok", campaignJson, root: reuse, config = {} } = {}) => {
  const root = reuse ?? fs.mkdtempSync(path.join(os.tmpdir(), "output-render-"));
  const orgRoot = path.join(root, "orgs");
  const kit = path.join(orgRoot, "acme", "brand-kit");
  const campaign = path.join(orgRoot, "acme", "spring");
  const product = path.join(kit, "products", "flakes");
  fs.mkdirSync(campaign, { recursive: true });
  // the shared campaign stages (#44) are not under test here
  fs.writeFileSync(path.join(campaign, "campaign.json"), JSON.stringify({ stages: "off", ...campaignJson }));
  for (const d of ["model", "label"]) fs.mkdirSync(path.join(product, d), { recursive: true });
  fs.writeFileSync(path.join(kit, "DESIGN.md"), LOCKED);
  fs.writeFileSync(path.join(product, "product.md"), "---\nstatus: locked\ndimensions: 20x30x7 cm\n---\n");
  fs.writeFileSync(path.join(product, "model", "box.glb"), blender);
  fs.writeFileSync(path.join(product, "label", "front.png"), "label art");
  const server = createServer({ dataDir: path.join(root, "data"), orgRoot,
    tokenFile: path.join(root, "engine-token"), claudeBin: FAKE_CLAUDE, claudeArgs: [`--fake=${mode}`],
    blenderBin: FAKE_BLENDER, keysFile: path.join(root, "keys.env"), ...config });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => new Promise((r) => server.close(r)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const auth = { authorization: `Bearer ${fs.readFileSync(path.join(root, "engine-token"), "utf8")}` };
  const call = async (method, p, body) => {
    const res = await fetch(base + p, { method, headers: { ...auth, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, body: await res.json() };
  };
  // polls the job until it reaches the state (20 s at most: real ffmpeg runs in these)
  const waitFor = async (id, state) => {
    const deadline = Date.now() + 20_000;
    let job;
    while (Date.now() < deadline) {
      job = (await call("GET", `/api/jobs/${id}`)).body;
      if (job.state === state) return job;
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.fail(`job stayed ${job.state}, wanted ${state}: ${job.error}`);
  };
  const run = (id, n = 1) => path.join(campaign, "jobs", id, "runs", String(n));
  return { base, auth, call, waitFor, run, orgRoot, campaign, product, root, server };
};

const JOB = { campaign: "acme/spring", title: "Flakes turntable", stages: ["render"], criteria: "Label readable" };
const TURNTABLE = { product: "flakes", kind: "turntable", detail: "draft", angle: "three-quarter",
  aspect: "1:1", seconds: 3, preset: "soft-box" };

test("lighting presets: six built-ins, custom ones saved under the org root, bad input refused",
  async (t) => {
    const { call, base, auth, orgRoot } = await start(t);
    const { status, body: builtins } = await call("GET", "/api/presets");
    assert.strictEqual(status, 200);
    assert.deepStrictEqual(builtins.map((p) => p.name),
      ["soft-box", "high-key", "low-key", "rim-drama", "golden-hour", "studio-hdri"]);
    for (const p of builtins) {
      assert.ok(p.display && p.spec.world && p.spec.lights.length, p.name);
      assert.strictEqual(p.builtin, true);
    }

    const custom = { name: "cool-blue", display: "Cool blue", hdri: "/Library/hdri/blue.exr",
      spec: { world: { color: [0.2, 0.3, 0.8], strength: 0.4 },
        lights: [{ type: "AREA", position: [2, -3, 3], energy: 100, size: 2, color: [0.8, 0.9, 1] }] } };
    const saved = await call("POST", "/api/presets", custom);
    assert.strictEqual(saved.status, 201);
    assert.deepStrictEqual(saved.body, { ...custom, builtin: false });
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(orgRoot, ".lighting-presets", "cool-blue.json"))),
      custom);
    assert.deepStrictEqual((await call("GET", "/api/presets")).body.at(-1), { ...custom, builtin: false });
    // the dot-folder is not an org
    assert.deepStrictEqual((await call("GET", "/api/orgs")).body.map((o) => o.name), ["acme"]);

    const spec = custom.spec;
    for (const bad of [{ name: "../x" }, { name: "a b" }, { name: "x\u0000" }, { display: "\u0000" },
      { display: 3 }, { hdri: "relative.exr" }, { hdri: "/a\u0000" }, { spec: null },
      { spec: { ...spec, world: { color: [1, 1], strength: 1 } } },
      { spec: { ...spec, world: { color: [1, 1, 1], strength: -1 } } },
      { spec: { ...spec, world: { ...spec.world, hdri: "../x" } } },
      { spec: { ...spec, lights: "none" } },
      { spec: { ...spec, lights: [{ position: [0, 0], energy: 1, size: 1 }] } },
      { spec: { ...spec, lights: [{ type: "LASER", position: [0, 0, 1], energy: 1, size: 1 }] } }])
      assert.strictEqual((await call("POST", "/api/presets", { ...custom, ...bad })).status, 400,
        JSON.stringify(bad));
    assert.strictEqual((await call("POST", "/api/presets", { ...custom, name: "soft-box" })).status, 409);
    for (const [method, p] of [["GET", "/api/presets"], ["POST", "/api/presets"]]) {
      const res = await fetch(base + p, { method, headers: { ...auth, origin: "http://localhost:4317" } });
      assert.strictEqual(res.status, 403, `${method} ${p}`);
    }
  });

test("create_job validates the render spec and refuses what the Mac does not render", async (t) => {
  const { call } = await start(t);
  const created = await call("POST", "/api/jobs", { ...JOB, render: TURNTABLE });
  assert.strictEqual(created.status, 201);
  assert.deepStrictEqual(created.body.render, { ...TURNTABLE, ingredients: false });
  assert.strictEqual(created.body.renderReview, false);
  const custom = { camera: { location: [1, -2, 0.5], rotation: [80, 0, 20], lens: 35 } };
  const set = { product: "flakes", kind: "lighting-set", detail: "product-real", angle: custom,
    aspect: "4:5", presets: ["soft-box", "low-key"] };
  const still = await call("POST", "/api/jobs", { ...JOB, render: set, renderReview: true });
  assert.strictEqual(still.status, 201);
  assert.deepStrictEqual(still.body.render, { ...set, ingredients: false });
  assert.strictEqual(still.body.renderReview, true);

  for (const bad of [{ kind: "spin" }, { detail: "ultra" }, { angle: "side" }, { angle: { camera: {} } },
    { angle: { camera: { ...custom.camera, lens: 0 } } }, { angle: { camera: { ...custom.camera,
      location: [1, 2] } } }, { aspect: "3:2" }, { seconds: 2 }, { seconds: 16 }, { seconds: "5" },
    { seconds: undefined }, { preset: "nope" }, { preset: undefined }, { presets: ["soft-box"] }])
    assert.strictEqual((await call("POST", "/api/jobs", { ...JOB, render: { ...TURNTABLE, ...bad } })).status,
      400, JSON.stringify(bad));
  for (const bad of [{ presets: [] }, { presets: ["soft-box", "soft-box"] }, { presets: ["nope"] },
    { presets: "soft-box" }, { seconds: 5 }, { preset: "soft-box" }])
    assert.strictEqual((await call("POST", "/api/jobs", { ...JOB, render: { ...set, ...bad } })).status,
      400, JSON.stringify(bad));
  assert.strictEqual((await call("POST", "/api/jobs", { ...JOB, render: TURNTABLE, renderReview: "no" })).status,
    400);
  // renderReview belongs to render jobs
  assert.strictEqual((await call("POST", "/api/jobs", { ...JOB, renderReview: true })).status, 400);

  const refused = async (render, error) => assert.deepStrictEqual(await call("POST", "/api/jobs",
    { ...JOB, render }), { status: 409, body: { error } });
  await refused({ ...TURNTABLE, kind: "pour", ingredients: true, detail: "product-real" },
    "product-real motion needs a cloud campaign (Runpod renders, #38)");
  await refused({ ...TURNTABLE, detail: "product-real" },
    "product-real motion needs a cloud campaign (Runpod renders, #38)");
  await refused({ ...set, detail: "hero-macro" }, "hero-macro needs a cloud campaign (Runpod renders, #38)");
});

test("renderReview defaults from the campaign's campaign.json", async (t) => {
  const { call } = await start(t, { campaignJson: { renderReview: true } });
  assert.strictEqual((await call("POST", "/api/jobs", { ...JOB, render: TURNTABLE })).body.renderReview, true);
  assert.strictEqual((await call("POST", "/api/jobs", { ...JOB, render: TURNTABLE, renderReview: false }))
    .body.renderReview, false);
});

test("a draft turntable renders on the Mac, passes its checks and finalizes on its own", async (t) => {
  const { call, waitFor, run } = await start(t);
  const { body: { id } } = await call("POST", "/api/jobs", { ...JOB, render: TURNTABLE });
  assert.strictEqual((await call("POST", `/api/jobs/${id}/run`)).body.state, "queued");
  const job = await waitFor(id, "finalized");
  const dir = run(id), r1 = path.join(dir, "renders", "1");

  // Blender, not the agent: request.json at half 2K for a draft, 16 samples, 3 s × 24 fps
  const req = JSON.parse(fs.readFileSync(path.join(r1, "request.json"), "utf8"));
  assert.deepStrictEqual({ ...req, model: path.basename(req.model), lights: req.lights.length },
    { blend: "scene.blend", kind: "turntable", model: "box.glb", angle: "three-quarter",
      resolution: [1024, 1024], samples: 16, frames: [1, 72], fps: 24, lights: 1, timeout_s: 3600 });
  assert.ok(req.model.includes("brand-kit-snapshot"));
  assert.deepStrictEqual(req.lights[0], (await call("GET", "/api/presets")).body[0].spec);
  // the masters stay in renders/1; result.json carries the manifest and the log tail
  assert.strictEqual(fs.readdirSync(path.join(r1, "frames")).length, 72);
  assert.strictEqual(fs.readdirSync(path.join(r1, "shadow")).length, 72);
  const result = JSON.parse(fs.readFileSync(path.join(r1, "result.json"), "utf8"));
  assert.strictEqual(result.status, "ok");
  assert.ok(result.files.some((f) => f.name === "blender.log"));
  assert.ok(result.files.some((f) => f.name === "shadow/frame_0072.png"));
  assert.ok(result.log_tail.some((l) => l.includes("render.py")));
  assert.match(fs.readFileSync(path.join(r1, "build.log"), "utf8"), /build_scene\.py/);
  assert.match(fs.readFileSync(path.join(r1, "blender.log"), "utf8"), /render\.py/);
  // the vision check saw frames and the product's label art
  const asked = fs.readFileSync(path.join(r1, "vision-prompt.txt"), "utf8");
  assert.ok(asked.includes(path.join(r1, "frames", "frame_0001.png")), asked);
  assert.ok(asked.includes(path.join("products", "flakes", "label", "front.png")), asked);
  assert.ok(asked.includes("three-quarter"));

  // one MP4 preview item, the scene and request as sources, a report; then finalized directly
  assert.deepStrictEqual(job.items, [{ file: "turntable.mp4", version: 1, run: 1, review: null, feedback: null }]);
  const mp4 = fs.readFileSync(path.join(dir, "items", "turntable.mp4"));
  assert.strictEqual(mp4.subarray(4, 8).toString(), "ftyp");
  assert.deepStrictEqual(job.sources, ["runs/1/sources/request.json", "runs/1/sources/scene.blend"]);
  assert.match(fs.readFileSync(path.join(dir, "report.md"), "utf8"), /render 1: passed/);
  const r0 = job.runs[0];
  assert.deepStrictEqual({ ...r0, started: typeof r0.started, ended: typeof r0.ended, pid: typeof r0.pid },
    { n: 1, room: "mac", agent: { harness: "blender", model: null }, started: "string", ended: "string",
      cost: 0.002, report: "runs/1/report.md", exit: 0, pid: "number" });
  assert.strictEqual(job.cost, 0.002);
});

// a 1x1 8-bit RGB PNG of one colour
const pngOf = ([r, g, b]) => {
  const chunk = (type, data) => {
    const out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length, 0);
    out.write(type, 4, "ascii");
    data.copy(out, 8);
    return out; // the engine does not check CRCs
  };
  const ihdr = Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0]);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(Buffer.from([0, r, g, b]))), chunk("IEND", Buffer.alloc(0))]);
};

test("pour and scatter: ingredients reach Blender capped, a scatter still and a pour motion become items",
  async (t) => {
    const { call, waitFor, run, product } = await start(t);
    fs.writeFileSync(path.join(product, "product.md"),
      "---\nstatus: locked\ndimensions: 20x30x7 cm\ningredients: locked\n---\n");
    const ing = (slug, files) => {
      fs.mkdirSync(path.join(product, "ingredients", slug), { recursive: true });
      for (const [f, body] of Object.entries(files)) fs.writeFileSync(path.join(product, "ingredients", slug, f), body);
    };
    ing("flake", { "ingredient.json": JSON.stringify({ shape: "flake", size_mm: [8, 14], color: [0.9, 0.7, 0.3],
      roughness: 0.6, count: 10_000 }), "flake.png": pngOf([200, 150, 50]) });
    ing("milk", { "ingredient.json": JSON.stringify({ shape: "liquid", color: [1, 1, 0.95] }) });
    // no settings: defaults, its colour the photo's; a bad field falls back too
    ing("raisin", { "raisin.png": pngOf([51, 102, 0]) });
    ing("nut", { "ingredient.json": JSON.stringify({ shape: "cube", count: -3 }), "nut.glb": "model" });
    // count 0 means the default; a tiny ingredient keeps at least one piece under the cap
    ing("seed", { "ingredient.json": JSON.stringify({ shape: "sphere", count: 1 }) });
    ing("oat", { "ingredient.json": JSON.stringify({ shape: "chunk", count: 0 }) });
    // a broken link in ingredients/ is skipped
    fs.symlinkSync(path.join(product, "nowhere"), path.join(product, "ingredients", "ghost"));

    const SCATTER = { product: "flakes", ingredients: true, kind: "scatter", detail: "draft", angle: "front",
      aspect: "1:1", preset: "soft-box" };
    const created = await call("POST", "/api/jobs", { ...JOB, render: SCATTER });
    assert.strictEqual(created.status, 201, JSON.stringify(created.body));
    assert.deepStrictEqual(created.body.render, SCATTER);
    await call("POST", `/api/jobs/${created.body.id}/run`);
    const still = await waitFor(created.body.id, "finalized");
    assert.deepStrictEqual(still.items.map((i) => i.file), ["scatter.png"]);
    const r1 = path.join(run(still.id), "renders", "1");
    const req = JSON.parse(fs.readFileSync(path.join(r1, "request.json"), "utf8"));
    assert.deepStrictEqual([req.kind, req.frames, req.sim_frames], ["scatter", [1, 1], 48]);
    // solids share the draft cap of 120 pieces, each keeping one; a supplied model replaces the
    // procedural pieces; a photo's colour is made linear (sRGB 0.2, 0.4 → 0.033, 0.133)
    const nut = req.ingredients.find((i) => i.slug === "nut");
    assert.ok(nut.model.endsWith(path.join("ingredients", "nut", "nut.glb")), nut.model);
    assert.deepStrictEqual(req.ingredients.map(({ model, ...i }) => i), [
      { slug: "flake", shape: "flake", size_mm: [8, 14], color: [0.9, 0.7, 0.3], roughness: 0.6, count: 116 },
      { slug: "milk", shape: "liquid", size_mm: [8, 14], color: [1, 1, 0.95], roughness: 0.5, count: 0 },
      { slug: "nut", shape: "flake", size_mm: [8, 14], color: [0.8, 0.8, 0.8], roughness: 0.5, count: 1 },
      { slug: "oat", shape: "chunk", size_mm: [8, 14], color: [0.8, 0.8, 0.8], roughness: 0.5, count: 1 },
      { slug: "raisin", shape: "flake", size_mm: [8, 14], color: [0.033, 0.133, 0], roughness: 0.5, count: 1 },
      { slug: "seed", shape: "sphere", size_mm: [8, 14], color: [0.8, 0.8, 0.8], roughness: 0.5, count: 1 }]);
    // the sim is seeded by the render attempt
    assert.strictEqual(req.seed, 1);
    // a bad field falls back, and the report says so
    const report = fs.readFileSync(path.join(run(still.id), "report.md"), "utf8");
    assert.match(report, /nut: shape "cube" is invalid, used "flake"/);
    assert.match(report, /nut: count -3 is invalid, used 60/);
    assert.ok(!/flake:|oat:|seed:/.test(report.split("## Ingredient settings")[1].split("##")[0]), report);
    assert.match(fs.readFileSync(path.join(r1, "vision-prompt.txt"), "utf8"),
      /no pieces poking through the product or label/);
    const png = fs.readFileSync(path.join(run(still.id), "items", "scatter.png"));
    assert.deepStrictEqual([png[24], png[25]], [8, 6]);

    const POUR = { ...SCATTER, kind: "pour", seconds: 3 };
    const { body: { id } } = await call("POST", "/api/jobs", { ...JOB, render: POUR });
    await call("POST", `/api/jobs/${id}/run`);
    const motion = await waitFor(id, "finalized");
    assert.deepStrictEqual(motion.items.map((i) => i.file), ["pour.mp4"]);
    const preq = JSON.parse(fs.readFileSync(path.join(run(id), "renders", "1", "request.json"), "utf8"));
    assert.deepStrictEqual([preq.kind, preq.frames, preq.sim_frames], ["pour", [1, 72], 72]);

    // a dense pour still lengthens its sim so at most 8 pieces wait per release frame (399 → 53 frames)
    const dense = { ...SCATTER, kind: "pour", detail: "product-real" };
    const { body: { id: still2 } } = await call("POST", "/api/jobs", { ...JOB, render: dense });
    await call("POST", `/api/jobs/${still2}/run`);
    await waitFor(still2, "finalized");
    const dreq = JSON.parse(fs.readFileSync(path.join(run(still2), "renders", "1", "request.json"), "utf8"));
    assert.deepStrictEqual([dreq.frames, dreq.ingredients.reduce((a, i) => a + i.count, 0), dreq.sim_frames],
      [[1, 1], 399, 53]);

    // pour and scatter need the ingredients and one preset
    for (const bad of [{ ingredients: false }, { ingredients: undefined }, { preset: undefined,
      presets: ["soft-box"] }, { seconds: 2 }])
      assert.strictEqual((await call("POST", "/api/jobs", { ...JOB, render: { ...POUR, ...bad } })).status, 400,
        JSON.stringify(bad));
  });

test("pour and scatter: a broken ingredient.json or nothing to draw fails the run; a retry reseeds the sim",
  async (t) => {
    const setup = async (blender, files) => {
      const s = await start(t, { blender });
      fs.writeFileSync(path.join(s.product, "product.md"),
        "---\nstatus: locked\ndimensions: 20x30x7 cm\ningredients: locked\n---\n");
      for (const [f, body] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(s.product, "ingredients", f)), { recursive: true });
        fs.writeFileSync(path.join(s.product, "ingredients", f), body);
      }
      return s;
    };
    const SCATTER = { product: "flakes", ingredients: true, kind: "scatter", detail: "draft", angle: "front",
      aspect: "1:1", preset: "soft-box" };
    const go = async (s, render) => {
      const { body: { id } } = await s.call("POST", "/api/jobs", { ...JOB, render });
      await s.call("POST", `/api/jobs/${id}/run`);
      return id;
    };

    const broken = await setup("ok", { "flake/ingredient.json": "{ shape: flake" });
    assert.match((await broken.waitFor(await go(broken, SCATTER), "failed")).error,
      /unreadable ingredients\/flake\/ingredient\.json/);

    const wet = await setup("ok", { "milk/ingredient.json": JSON.stringify({ shape: "liquid" }) });
    assert.match((await wet.waitFor(await go(wet, SCATTER), "failed")).error,
      /a scatter needs a solid ingredient; flakes has only liquids/);
    // a pour of only a liquid is the ribbon
    await wet.waitFor(await go(wet, { ...SCATTER, kind: "pour" }), "finalized");

    const retry = await setup("black-once", { "flake/ingredient.json": "{}" });
    const id = await go(retry, SCATTER);
    await retry.waitFor(id, "finalized");
    assert.deepStrictEqual(["1", "2"].map((r) => JSON.parse(fs.readFileSync(path.join(retry.run(id), "renders", r,
      "request.json"))).seed), [1, 2]);
  });

const SET = { product: "flakes", kind: "lighting-set", detail: "product-real", angle: "front", aspect: "4:5",
  presets: ["soft-box", "cool-blue"] };

test("a product-real lighting set with render review on waits for review, one 8-bit still per preset",
  async (t) => {
    const { call, waitFor, run } = await start(t);
    const custom = { name: "cool-blue", display: "Cool blue", hdri: "/hdri/blue.exr",
      spec: { world: { color: [0.2, 0.3, 0.8], strength: 0.4 }, lights: [] } };
    await call("POST", "/api/presets", custom);
    const { body: { id } } = await call("POST", "/api/jobs", { ...JOB, render: SET, renderReview: true });
    await call("POST", `/api/jobs/${id}/run`);
    const job = await waitFor(id, "ready for review");
    assert.deepStrictEqual(job.items.map((i) => [i.file, i.flagged]),
      [["soft-box.png", undefined], ["cool-blue.png", undefined]]);
    const req = JSON.parse(fs.readFileSync(path.join(run(id), "renders", "1", "request.json"), "utf8"));
    assert.deepStrictEqual([req.kind, req.resolution, req.samples, req.frames, req.angle],
      ["lighting-set", [1638, 2048], 256, [1, 2], "front"]);
    // a custom preset's HDRI path reaches build_scene as the world's hdri
    assert.deepStrictEqual(req.lights[1], { ...custom.spec, world: { ...custom.spec.world, hdri: "/hdri/blue.exr" } });
    const still = fs.readFileSync(path.join(run(id), "items", "soft-box.png"));
    assert.deepStrictEqual([still[24], still[25]], [8, 6]); // bit depth 8, RGBA
    // review works as for any job; finalize keeps the passed still
    await call("POST", `/api/jobs/${id}/review`, { items: [{ item: "soft-box.png", verdict: "pass" }] });
    assert.strictEqual((await call("POST", `/api/jobs/${id}/finalize`)).body.state, "finalized");
  });

test("a crash gets one infra retry and bad frames a quality retry at more samples; both can still pass",
  async (t) => {
    for (const [blender, mode, line] of [["crash-once", "ok", /render 1: Blender failed \(exit 1\); infra retry/],
      ["black-once", "ok", /render 1: checks failed: frame 1: all black.*quality retry at 32 samples/],
      ["ok", "visionflaky", /render 1: checks failed: vision: label does not match the label art; quality retry/]]) {
      const { call, waitFor, run } = await start(t, { blender, mode });
      const { body: { id } } = await call("POST", "/api/jobs", { ...JOB, render: TURNTABLE });
      await call("POST", `/api/jobs/${id}/run`);
      const job = await waitFor(id, "finalized");
      assert.deepStrictEqual(fs.readdirSync(path.join(run(id), "renders")).sort(), ["1", "2"], blender);
      const report = fs.readFileSync(path.join(run(id), "report.md"), "utf8");
      assert.match(report, line);
      assert.match(report, /render 2: passed/);
      assert.ok(!job.items[0].flagged);
      if (blender === "crash-once")
        assert.strictEqual(JSON.parse(fs.readFileSync(path.join(run(id), "renders", "1", "result.json"))).status,
          "failed");
    }
  });

test("a render job's progress is its latest render's frames, null before it renders", async (t) => {
  const { call, waitFor } = await start(t, { blender: "black-once" });
  const { body: { id } } = await call("POST", "/api/jobs", { ...JOB, render: TURNTABLE });
  assert.deepStrictEqual(await call("GET", `/api/jobs/${id}/progress`), { status: 200, body: null });
  await call("POST", `/api/jobs/${id}/run`);
  await waitFor(id, "finalized");
  // the quality retry rendered all 72 frames again as render 2
  assert.deepStrictEqual(await call("GET", `/api/jobs/${id}/progress`),
    { status: 200, body: { done: 72, total: 72, attempt: 2 } });
  assert.strictEqual((await call("GET", "/api/jobs/job-nope/progress")).status, 404);
});

test("a render still failing after two quality retries goes to review flagged, even with review off",
  async (t) => {
    for (const [blender, mode, reason] of [["black", "ok", "frame 1: all black"],
      ["clear", "ok", "frame 1: empty (fully transparent)"], ["rgb", "ok", "frame 1: no alpha"],
      ["ok", "visionfail", "vision: label does not match the label art"]]) {
      const { call, waitFor, run } = await start(t, { blender, mode });
      const { body: { id } } = await call("POST", "/api/jobs", { ...JOB, render: TURNTABLE });
      await call("POST", `/api/jobs/${id}/run`);
      const job = await waitFor(id, "ready for review");
      assert.strictEqual(job.renderReview, false);
      assert.deepStrictEqual(job.items, [{ file: "turntable.mp4", version: 1, run: 1, review: null,
        feedback: null, flagged: "failed" }]);
      assert.deepStrictEqual(fs.readdirSync(path.join(run(id), "renders")).sort(), ["1", "2", "3"]);
      const samples = ["1", "2", "3"].map((r) =>
        JSON.parse(fs.readFileSync(path.join(run(id), "renders", r, "request.json"))).samples);
      assert.deepStrictEqual(samples, [16, 32, 64]);
      const report = fs.readFileSync(path.join(run(id), "report.md"), "utf8");
      assert.ok(report.includes(`turntable.mp4: FAILED its checks: ${reason}`), report);
    }
  });

test("Blender failing twice fails the job; a redo of a render job renders it again", async (t) => {
  const { call, waitFor, run } = await start(t, { blender: "build-crash" });
  const { body: { id } } = await call("POST", "/api/jobs", { ...JOB, render: TURNTABLE });
  await call("POST", `/api/jobs/${id}/run`);
  const job = await waitFor(id, "failed");
  assert.match(job.error, /Blender failed twice: exit 1/);
  assert.strictEqual(job.runs[0].exit, 1);
  assert.match(fs.readFileSync(path.join(run(id), "renders", "2", "build.log"), "utf8"), /build blew up/);
  // a crash by signal is named, not called a timeout
  const sig = await start(t, { blender: "signal" });
  const { body: { id: segv } } = await sig.call("POST", "/api/jobs", { ...JOB, render: TURNTABLE });
  await sig.call("POST", `/api/jobs/${segv}/run`);
  assert.match((await sig.waitFor(segv, "failed")).error, /killed by SIGSEGV/);
  const result = JSON.parse(fs.readFileSync(path.join(sig.run(segv), "renders", "1", "result.json"), "utf8"));
  assert.deepStrictEqual([result.status, result.error], ["failed", "killed by SIGSEGV"]);

  const ok = await start(t, { campaignJson: { renderReview: true } });
  const { body: { id: other } } = await ok.call("POST", "/api/jobs", { ...JOB, render: TURNTABLE });
  await ok.call("POST", `/api/jobs/${other}/run`);
  await ok.waitFor(other, "ready for review");
  await ok.call("POST", `/api/jobs/${other}/review`, { items: [{ item: "turntable.mp4", verdict: "redo",
    feedback: "slower" }] });
  const again = await ok.waitFor(other, "ready for review");
  assert.deepStrictEqual(again.items, [{ file: "turntable.mp4", version: 2, run: 2, review: null, feedback: null }]);
  assert.ok(fs.existsSync(path.join(ok.run(other, 2), "items", "turntable.mp4")));
  // the redo is told what the reviewer asked for, and starts at raised samples
  assert.match(fs.readFileSync(path.join(ok.run(other, 2), "report.md"), "utf8"), /turntable\.mp4: slower/);
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(ok.run(other, 2), "renders", "1", "request.json")))
    .samples, 32);
});

// the engine runs in this process: its longest event-loop stall, sampled every 10 ms until stop()
const stalls = () => {
  let worst = 0, last = Date.now();
  const timer = setInterval(() => {
    worst = Math.max(worst, Date.now() - last - 10);
    last = Date.now();
  }, 10);
  return () => { clearInterval(timer); return worst; };
};

test("the engine keeps answering while it checks the frames", async (t) => {
  const { call, waitFor } = await start(t, { blender: "big" });
  const { body: { id } } = await call("POST", "/api/jobs", { ...JOB, render: TURNTABLE });
  const stop = stalls();
  await call("POST", `/api/jobs/${id}/run`);
  await waitFor(id, "finalized");
  const worst = stop();
  // checking every frame in one go stalls ~1.5 s; yielding per frame ~50 ms, a few hundred under a
  // loaded test run
  assert.ok(worst < 800, `the event loop stalled for ${worst} ms`);
});

test("a hung vision check times out, is asked once more, then the render goes to review unrendered again",
  async (t) => {
    const { call, waitFor, run } = await start(t, { mode: "visionhang", config: { visionTimeoutMs: 300 } });
    const { body: { id } } = await call("POST", "/api/jobs", { ...JOB, render: TURNTABLE });
    await call("POST", `/api/jobs/${id}/run`);
    const job = await waitFor(id, "ready for review");
    assert.strictEqual(job.items[0].flagged, "failed");
    assert.deepStrictEqual(fs.readdirSync(path.join(run(id), "renders")), ["1"]);
    const report = fs.readFileSync(path.join(run(id), "report.md"), "utf8");
    assert.match(report, /vision check gave no verdict \(timed out\).*asked again/);
    assert.match(report, /turntable\.mp4: FAILED its checks: vision: vision check gave no verdict \(timed out\)/);
  });

test("render runs share the local run cap; tell is refused, stop kills Blender and frees the slot",
  async (t) => {
    const { call, waitFor, run } = await start(t, { blender: "gate", config: { maxLocalRuns: 1 } });
    const { body: a } = await call("POST", "/api/jobs", { ...JOB, render: TURNTABLE });
    const { body: b } = await call("POST", "/api/jobs", { ...JOB, render: TURNTABLE });
    await call("POST", `/api/jobs/${a.id}/run`);
    await call("POST", `/api/jobs/${b.id}/run`);
    const pidFile = path.join(run(a.id), "renders", "1", "blender.pid");
    const deadline = Date.now() + 15_000;
    while (!fs.existsSync(pidFile) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
    const pid = Number(fs.readFileSync(pidFile, "utf8"));
    assert.strictEqual((await call("GET", `/api/jobs/${a.id}`)).body.state, "running");
    assert.strictEqual((await call("GET", `/api/jobs/${b.id}`)).body.state, "queued");
    assert.deepStrictEqual((await call("GET", "/api/queue")).body.running, [a.id]);

    const told = await call("POST", `/api/jobs/${a.id}/tell`, { message: "warmer" });
    assert.deepStrictEqual(told, { status: 409, body: { error: "a render job takes no messages" } });
    assert.strictEqual((await call("POST", `/api/jobs/${a.id}/stop`)).body.state, "stopped");
    const stopped = await waitFor(b.id, "running").then(() => call("GET", `/api/jobs/${a.id}`));
    assert.deepStrictEqual([stopped.body.state, stopped.body.error], ["stopped", "stopped by user"]);
    assert.ok(stopped.body.runs[0].ended);
    assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
    // no retry ran after the stop
    assert.deepStrictEqual(fs.readdirSync(path.join(run(a.id), "renders")), ["1"]);

    fs.writeFileSync(path.join(run(b.id), "renders", "1", "go"), "");
    await waitFor(b.id, "finalized");
  });

test("an engine restart kills a render's Blender and stops the job", async (t) => {
  const a = await start(t, { blender: "gate" });
  const { body: { id } } = await a.call("POST", "/api/jobs", { ...JOB, render: TURNTABLE });
  await a.call("POST", `/api/jobs/${id}/run`);
  const pidFile = path.join(a.run(id), "renders", "1", "blender.pid");
  const deadline = Date.now() + 15_000;
  while (!fs.existsSync(pidFile) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
  const pid = Number(fs.readFileSync(pidFile, "utf8"));
  assert.strictEqual((await a.call("GET", `/api/jobs/${id}`)).body.runs[0].pid, pid);
  await new Promise((r) => a.server.close(r));
  const b = await start(t, { root: a.root });
  const job = (await b.call("GET", `/api/jobs/${id}`)).body;
  assert.deepStrictEqual([job.state, job.error], ["stopped", "engine restarted"]);
  await new Promise((r) => setTimeout(r, 100));
  assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
});

test("vision spend stays on the job when Blender then fails", async (t) => {
  const { call, waitFor } = await start(t, { blender: "crash-later", mode: "visionfail" });
  const { body: { id } } = await call("POST", "/api/jobs", { ...JOB, render: TURNTABLE });
  await call("POST", `/api/jobs/${id}/run`);
  const job = await waitFor(id, "failed");
  assert.match(job.error, /Blender failed twice/);
  assert.strictEqual(job.runs[0].cost, 0.002);
  assert.strictEqual(job.cost, 0.002);
});

test("an ffmpeg failure fails the job with ffmpeg's own error", async (t) => {
  const { call, waitFor } = await start(t, { config: { ffmpegBin: "/bin/sh" } });
  const { body: { id } } = await call("POST", "/api/jobs", { ...JOB, render: TURNTABLE });
  await call("POST", `/api/jobs/${id}/run`);
  assert.match((await waitFor(id, "failed")).error, /ffmpeg failed: .*invalid option/);
});

test("the vision check gets the front label, and no label line when the snapshot has none",
  async (t) => {
    const { call, waitFor, run, product, campaign } = await start(t);
    fs.writeFileSync(path.join(product, "label", "dieline.pdf"), "dieline");
    const { body: { id } } = await call("POST", "/api/jobs", { ...JOB, render: TURNTABLE });
    await call("POST", `/api/jobs/${id}/run`);
    await waitFor(id, "finalized");
    const asked = fs.readFileSync(path.join(run(id), "renders", "1", "vision-prompt.txt"), "utf8");
    assert.match(asked, /Label art \(the product's real label\): .*front\.png/);

    // a frozen snapshot whose label/ is empty: the check runs without label art
    const snapLabel = path.join(campaign, "brand-kit-snapshot", "products", "flakes", "label");
    for (const f of fs.readdirSync(snapLabel)) fs.rmSync(path.join(snapLabel, f));
    const { body: { id: next } } = await call("POST", "/api/jobs", { ...JOB, render: TURNTABLE });
    await call("POST", `/api/jobs/${next}/run`);
    await waitFor(next, "finalized");
    const bare = fs.readFileSync(path.join(run(next), "renders", "1", "vision-prompt.txt"), "utf8");
    assert.ok(!bare.includes("Label art"), bare);
  });

test("hand-placed custom presets are listed only when valid and not named like a built-in",
  async (t) => {
    const { call, orgRoot } = await start(t);
    const dir = path.join(orgRoot, ".lighting-presets");
    fs.mkdirSync(dir, { recursive: true });
    const spec = { world: { color: [1, 1, 1], strength: 1 }, lights: [] };
    for (const [file, preset] of [["ok.json", { name: "ok", display: "Ok", spec }],
      ["evil.json", { name: "../x", display: "Evil", spec }],
      ["broken.json", { name: "broken", display: "Broken", spec: { world: {} } }],
      ["clash.json", { name: "soft-box", display: "Clash", spec }],
      ["nodisplay.json", { name: "nodisplay", spec }]])
      fs.writeFileSync(path.join(dir, file), JSON.stringify(preset));
    fs.writeFileSync(path.join(dir, "garbled.json"), "{");
    const names = (await call("GET", "/api/presets")).body.map((p) => p.name);
    assert.deepStrictEqual(names.slice(6), ["ok"]);
    assert.strictEqual(names.filter((n) => n === "soft-box").length, 1);
  });

test("a campaign named renders is still indexed by the watcher", async (t) => {
  const { call, orgRoot } = await start(t);
  fs.mkdirSync(path.join(orgRoot, "acme", "renders"));
  const until = async (p) => {
    const deadline = Date.now() + 15_000;
    let status;
    while ((status = (await call("GET", p)).status) !== 200 && Date.now() < deadline)
      await new Promise((r) => setTimeout(r, 50));
    return status;
  };
  assert.strictEqual(await until("/api/jobs?campaign=acme/renders"), 200);
  const dir = path.join(orgRoot, "acme", "renders", "jobs", "job-0000beef");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "job.json"), JSON.stringify({ id: "job-0000beef", org: "acme",
    campaign: "renders", title: "x", stages: [], criteria: "", state: "draft", runs: [], items: [] }));
  assert.strictEqual(await until("/api/jobs/job-0000beef"), 200);
});

// Real Blender, against the request/result contract directly: a 2 cm cube "product", three tiny frames.
// OE_SKIP_BLENDER=1 skips it without starting Blender.
const BLENDER = "/Applications/Blender.app/Contents/MacOS/Blender";
const hasBlender = !process.env.OE_SKIP_BLENDER && fs.existsSync(BLENDER);
const SKIP = { skip: !hasBlender && "no Blender, or OE_SKIP_BLENDER set", timeout: 300_000 };
const blender = (...args) => {
  const r = spawnSync(BLENDER, ["-b", "--factory-startup", "--python-exit-code", "1", ...args],
    { encoding: "utf8", timeout: 240_000 });
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  return r.stdout;
};
// a render folder with request.json for a 2 cm cube; returns the folder
const cubeRequest = (request) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "output-blender-"));
  const dir = path.join(root, "renders", "1");
  fs.mkdirSync(dir, { recursive: true });
  const cube = path.join(root, "cube.obj");
  fs.writeFileSync(cube, ["v 0 0 0", "v .02 0 0", "v .02 .02 0", "v 0 .02 0", "v 0 0 .02", "v .02 0 .02",
    "v .02 .02 .02", "v 0 .02 .02", "f 1 4 3 2", "f 5 6 7 8", "f 1 2 6 5", "f 2 3 7 6", "f 3 4 8 7",
    "f 4 1 5 8"].join("\n"));
  const presets = JSON.parse(fs.readFileSync(path.join(HERE, "..", "render", "presets.json"), "utf8"));
  fs.writeFileSync(path.join(dir, "request.json"), JSON.stringify({ blend: "scene.blend", model: cube,
    angle: "three-quarter", resolution: [32, 24], samples: 2, fps: 24,
    lights: [presets.find((p) => p.name === "studio-hdri").spec], timeout_s: 300, ...request }));
  return dir;
};
const build = (dir) => blender("--python", path.join(HERE, "..", "render", "build_scene.py"), "--", dir);
const renderFrames = (dir) => blender(path.join(dir, "scene.blend"), "--python",
  path.join(HERE, "..", "render", "render.py"), "--", dir, path.join(dir, "..", "..", "tmp"));
// what the saved scene holds, read back by Blender itself
const inspect = (dir, expr) => JSON.parse(blender(path.join(dir, "scene.blend"), "--python-expr",
  `import bpy, json\ns = bpy.context.scene\nprint("INSPECT" + json.dumps(${expr}))`)
  .split("\n").find((l) => l.startsWith("INSPECT")).slice(7));

test("build_scene.py and render.py make a 16-bit RGBA turntable with a shadow pass and a manifest",
  SKIP, () => {
    const dir = cubeRequest({ kind: "turntable", frames: [1, 3] });
    build(dir);
    // the spin is constant: equal turns between frames, a full turn at the frame after the last
    const spin = inspect(dir, `[(s.frame_set(f), round(s.objects["spin"].rotation_euler.z, 5))[1] for f in (1, 2, 3, 4)]`);
    assert.deepStrictEqual(spin.slice(1).map((z, i) => Math.round((z - spin[i]) * 1e4) / 1e4),
      Array(3).fill(Math.round(2 * Math.PI / 3 * 1e4) / 1e4), JSON.stringify(spin));
    renderFrames(dir);
    const header = (f) => { const b = fs.readFileSync(path.join(dir, f)); return [b.readUInt32BE(16), b.readUInt32BE(20), b[24], b[25]]; };
    const names = ["frame_0001.png", "frame_0002.png", "frame_0003.png"];
    assert.deepStrictEqual(fs.readdirSync(path.join(dir, "frames")).sort(), names);
    assert.deepStrictEqual(fs.readdirSync(path.join(dir, "shadow")).sort(), names);
    for (const n of names) {
      assert.deepStrictEqual(header(`frames/${n}`), [32, 24, 16, 6], n); // 16-bit RGBA
      assert.deepStrictEqual(header(`shadow/${n}`), [32, 24, 16, 2], n); // 16-bit RGB shadow pass
    }
    const result = JSON.parse(fs.readFileSync(path.join(dir, "result.json"), "utf8"));
    assert.deepStrictEqual([result.status, result.frames_written, result.frames_expected], ["ok", 3, 3]);
    assert.deepStrictEqual(result.files.map((f) => f.name),
      [...names.map((n) => `frames/${n}`), ...names.map((n) => `shadow/${n}`)]);
    assert.ok(result.files.every((f) => f.bytes > 0));
    assert.strictEqual(JSON.parse(fs.readFileSync(path.join(dir, "progress.json"), "utf8")).frame, 3);
    // the turntable turns: the three frames differ
    assert.strictEqual(new Set(names.map((n) => fs.readFileSync(path.join(dir, "frames", n)).toString("base64"))).size, 3);
  });

test("the review package's four angles frame a cube from the front, three-quarter, back and top",
  SKIP, () => {
    const cams = {};
    for (const angle of ["front", "three-quarter", "back", "top-down"]) {
      const dir = cubeRequest({ kind: "lighting-set", angle, frames: [1, 1] });
      build(dir);
      cams[angle] = inspect(dir, "[round(v, 3) for v in s.camera.location]");
      renderFrames(dir);
      assert.deepStrictEqual(fs.readdirSync(path.join(dir, "frames")), ["frame_0001.png"], angle);
      assert.strictEqual(JSON.parse(fs.readFileSync(path.join(dir, "result.json"), "utf8")).status, "ok", angle);
    }
    // the cube's centre is (0.01, 0.01, 0.01): front looks from -y, back from +y, top-down from above
    assert.ok(cams.front[1] < 0.01 && cams.back[1] > 0.01, JSON.stringify(cams));
    assert.ok(cams["three-quarter"][0] > 0.01 && cams["three-quarter"][1] < 0.01, JSON.stringify(cams));
    assert.ok(Object.values(cams).every((c) => c[2] <= cams["top-down"][2]), JSON.stringify(cams));
  });

let lastDir;
const dir0 = () => (lastDir = fs.mkdtempSync(path.join(os.tmpdir(), "output-ingredient-")));
const PIECES = { size_mm: [3, 5], color: [0.9, 0.6, 0.2], roughness: 0.5 };

// a glTF ingredient model: an empty "root" 5 m up holding a 2 x 1 x 1 tetrahedron whose corner is at
// the root, so the mesh sits far from the origin and off-centre
const gltfModel = (file) => {
  const pos = new Float32Array([0, 0, 0, 2, 0, 0, 0, 1, 0, 0, 0, 1]);
  const idx = new Uint16Array([0, 1, 2, 0, 1, 3, 0, 2, 3, 1, 2, 3]);
  const buf = Buffer.concat([Buffer.from(pos.buffer), Buffer.from(idx.buffer)]);
  fs.writeFileSync(file, JSON.stringify({ asset: { version: "2.0" }, scene: 0, scenes: [{ nodes: [0] }],
    nodes: [{ name: "root", translation: [0, 5, 0], children: [1] }, { name: "nutmesh", mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
    buffers: [{ byteLength: buf.length, uri: `data:application/octet-stream;base64,${buf.toString("base64")}` }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 48, target: 34962 },
      { buffer: 0, byteOffset: 48, byteLength: 24, target: 34963 }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 4, type: "VEC3", min: [0, 0, 0], max: [2, 1, 1] },
      { bufferView: 1, componentType: 5123, count: 12, type: "SCALAR" }] }));
  return file;
};

test("a scatter bakes its rigid-body fall into scene.blend and renders the frames", SKIP, () => {
  const dir = cubeRequest({ kind: "scatter", frames: [1, 12], sim_frames: 12, seed: 1, ingredients: [
    { slug: "flake", shape: "flake", ...PIECES, count: 10 }, { slug: "chunk", shape: "chunk", ...PIECES, count: 5 },
    { slug: "ball", shape: "sphere", ...PIECES, count: 3 },
    { slug: "nut", shape: "flake", ...PIECES, count: 2, model: gltfModel(path.join(dir0(), "nut.gltf")) }] });
  build(dir);
  const scene = inspect(dir, `{ "baked": s.rigidbody_world.point_cache.is_baked,
    "pieces": [o.name for o in s.objects if o.rigid_body and o.rigid_body.type == "ACTIVE"],
    "empties": sorted(o.name for o in s.objects if o.type == "EMPTY"),
    "nut": [[round(f(v.co[i] for v in s.objects["nut.000"].data.vertices), 4) for i in range(3)] for f in (min, max)],
    "z": [(s.frame_set(f), [round(o.matrix_world.translation.z, 4) for o in s.objects
      if o.rigid_body and o.rigid_body.type == "ACTIVE"])[1] for f in (1, 12)] }`);
  assert.strictEqual(scene.baked, true);
  assert.strictEqual(scene.pieces.length, 20);
  // the supplied model is centred on its piece and unit-sized; its importer's empties are gone
  const [lo, hi] = scene.nut;
  assert.deepStrictEqual(lo.map((v, i) => Math.round((v + hi[i]) * 1000) / 1000), [0, 0, 0], JSON.stringify(scene.nut));
  assert.strictEqual(Math.max(...hi.map((v, i) => v - lo[i])), 1);
  assert.deepStrictEqual(scene.empties, ["spin", "target", "turntable"]);
  // the pieces fall
  assert.ok(scene.z[1].every((z, i) => z < scene.z[0][i]), JSON.stringify(scene.z));
  renderFrames(dir);
  const result = JSON.parse(fs.readFileSync(path.join(dir, "result.json"), "utf8"));
  assert.deepStrictEqual([result.status, result.frames_written, result.frames_expected], ["ok", 12, 12]);
  assert.strictEqual(fs.readdirSync(path.join(dir, "shadow")).length, 12);
});

test("a liquid pour still draws the ribbon and freezes the solids mid-pour as plain transforms", SKIP, () => {
  const dir = cubeRequest({ kind: "pour", frames: [1, 1], sim_frames: 24, seed: 1, ingredients: [
    { slug: "milk", shape: "liquid", ...PIECES, color: [1, 1, 0.95], count: 0 },
    { slug: "flake", shape: "flake", ...PIECES, count: 10 }] });
  build(dir);
  const flakes = `[o for o in s.objects if o.name.startswith("flake.")]`;
  const scene = inspect(dir, `{ "ribbon": s.objects["pour_ribbon"].type, "world": s.rigidbody_world is not None,
    "flakes": len(${flakes}), "animated": any(o.animation_data for o in ${flakes}),
    "x": max(abs(o.matrix_world.translation.x) for o in ${flakes}),
    "z": min(o.matrix_world.translation.z for o in ${flakes}),
    "transmission": round(s.objects["pour_ribbon"].active_material.node_tree.nodes["Principled BSDF"]
      .inputs["Transmission Weight"].default_value, 3) }`);
  const { x, z, ...rest } = scene;
  assert.deepStrictEqual(rest, { ribbon: "CURVE", world: false, flakes: 10, animated: false, transmission: 0.9 });
  // frozen where the pour left them: near the opening, some already down on the 2 cm cube
  assert.ok(x < 0.05 && z < 0.021, JSON.stringify(scene));
  renderFrames(dir);
  const header = (f) => { const b = fs.readFileSync(path.join(dir, f)); return [b.readUInt32BE(16), b.readUInt32BE(20), b[24], b[25]]; };
  assert.deepStrictEqual(header("frames/frame_0001.png"), [32, 24, 16, 6]);
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(dir, "result.json"), "utf8")).status, "ok");
});

test("a render run's vision check gets the run's allowlisted env and spend gate; Blender gets no keys",
  async (t) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "output-render-"));
    fs.writeFileSync(path.join(root, "keys.env"),
      "OPENROUTER_API_KEY=fk-or-v1-planted0123456789\nRUNPOD_API_KEY=rp-planted-0123456789\n");
    const { call, waitFor, run, campaign } = await start(t, { root, mode: "ok,visionenv" });
    const { body: { id } } = await call("POST", "/api/jobs", { ...JOB, render: TURNTABLE });
    await call("POST", `/api/jobs/${id}/run`);
    await waitFor(id, "finalized");
    const r1 = path.join(run(id), "renders", "1");
    const vision = JSON.parse(fs.readFileSync(path.join(r1, "vision-env.json"), "utf8"));
    for (const k of ["OPENROUTER_API_KEY", "OE_KEYS_FILE", "OE_SPEND_LEDGER", "OE_JOB", "OE_RUN"])
      assert.ok(vision.includes(k), k);
    assert.ok(!vision.includes("RUNPOD_API_KEY"));
    const blender = JSON.parse(fs.readFileSync(path.join(r1, "blender-env.json"), "utf8"));
    for (const k of ["OPENROUTER_API_KEY", "OE_KEYS_FILE", "RUNPOD_API_KEY"]) assert.ok(!blender.includes(k), k);
    // the vision check reserved and never settled: the run's end closed it at its worst case
    const ledger = fs.readFileSync(path.join(campaign, "spend.jsonl"), "utf8").trim().split("\n")
      .map((l) => JSON.parse(l));
    assert.deepStrictEqual(ledger.map((l) => [l.kind, l.usd, l.job, l.run]),
      [["reserve", 1, id, 1], ["actual", 1, id, 1], ["release", 1, id, 1]]);
    assert.deepStrictEqual(fs.readdirSync(path.join(root, "data", "run-keys")), []);
  });

test("a multi-second pour streams its pieces onto the product; none falls through", SKIP, () => {
  const dir = cubeRequest({ kind: "pour", frames: [1, 96], sim_frames: 96, seed: 1, ingredients: [
    { slug: "milk", shape: "liquid", ...PIECES, count: 0 }, { slug: "flake", shape: "flake", ...PIECES, count: 20 },
    { slug: "ball", shape: "sphere", ...PIECES, count: 20 }] });
  build(dir);
  const pieces = `[o for o in s.objects if o.rigid_body and o.rigid_body.type == "ACTIVE"]`;
  const scene = inspect(dir, `{ "baked": s.rigidbody_world.point_cache.is_baked,
    "ribbon": [round(p.co[1]) for p in [fc for l in s.objects["pour_ribbon"].data.animation_data.action.layers for st in l.strips
      for cb in st.channelbags for fc in cb.fcurves if fc.data_path == "bevel_factor_end"][0].keyframe_points]
      + [k.interpolation for l in s.objects["pour_ribbon"].data.animation_data.action.layers for st in l.strips
        for cb in st.channelbags for fc in cb.fcurves for k in fc.keyframe_points],
    "in_view": [(s.frame_set(f), len([o for o in ${pieces} if abs(o.matrix_world.translation.x) < 1]))[1]
      for f in (1, 48)],
    "end": (s.frame_set(96), [round(o.matrix_world.translation.z, 4) for o in ${pieces}])[1] }`);
  assert.strictEqual(scene.baked, true);
  // the ribbon grows steadily over the first second
  assert.deepStrictEqual(scene.ribbon, [0, 1, "LINEAR", "LINEAR"]);
  // pieces are released over time, not all at once
  assert.ok(scene.in_view[0] < scene.in_view[1], JSON.stringify(scene.in_view));
  assert.strictEqual(scene.end.length, 40);
  assert.ok(scene.end.every((z) => z > -0.001), JSON.stringify(scene.end));
});
