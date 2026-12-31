import { test } from "node:test";
import assert from "node:assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createServer } from "../server.js";
import { checkInputs, loadTemplates, parseFrontMatter, renderTemplate } from "../templates.js";

const put = (root, rel, text = "x") => {
  const f = path.join(root, rel);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, text);
};
const LOCKED = "---\nstatus: locked\n---\n# Sheet\n";
const start = async (t, root, config = {}) => {
  const server = createServer({ dataDir: path.join(root, "data"), orgRoot: path.join(root, "orgs"),
    tokenFile: path.join(root, "config", "engine-token"), claudeBin: "no-such-claude", ...config });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => new Promise((r) => server.close(r)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const token = fs.readFileSync(path.join(root, "config", "engine-token"), "utf8").trim();
  const call = async (method, p, body) => {
    const r = await fetch(base + p, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: body && JSON.stringify(body) });
    return { status: r.status, body: await r.json() };
  };
  return { call };
};
// a registered org (Example Brand) with a locked DESIGN.md, a locked and an unlocked character, and one project
const exampleBrand = async (root, call) => {
  const brandco = path.join(root, "projects", "brandco");
  fs.mkdirSync(brandco, { recursive: true });
  await call("POST", "/api/workspaces", { path: brandco });
  const oe = path.join(brandco, "output-engine");
  put(oe, "workspace.json", JSON.stringify({ name: "Example Brand", slug: "brandco", brand_sources: ["brand/logo.svg"] }));
  put(oe, "brand-kit/DESIGN.md", LOCKED);
  put(oe, "cast/characters/captain-lou/character.md", LOCKED);
  put(oe, "cast/characters/captain-lou/front.png");
  put(oe, "cast/characters/mira/character.md", "# Mira\n");
  put(oe, "projects/spring-ads/project.json", JSON.stringify({ kind: "ad-campaign" }));
  return oe;
};

test("the YAML subset: scalars, flow lists and maps, and a block list of maps", () => {
  const { meta, body } = parseFrontMatter(`---\ntab: generate\nest_cost: 1.5\nok: true\nuses: [brand, cast]\n` +
    `inputs:\n  - { name: a, label: "A, with comma", type: select, options: ["1:1", 9] }\n  - b\n---\nHello {{a}}\n`);
  assert.deepStrictEqual(meta, { tab: "generate", est_cost: 1.5, ok: true, uses: ["brand", "cast"],
    inputs: [{ name: "a", label: "A, with comma", type: "select", options: ["1:1", 9] }, "b"] });
  assert.strictEqual(body, "Hello {{a}}\n");
  assert.throws(() => parseFrontMatter("no front matter"), /no front matter/);
  assert.strictEqual(renderTemplate("{{a}} {{ b }} {{c}}", { a: "x", b: "" }), "x (none) {{c}}");
});

test("the shipped templates: one or more per tab, every one valid, every generate one with an engine", () => {
  const all = loadTemplates();
  const ids = all.map((t) => `${t.tab}/${t.slug}`);
  for (const id of ["research/competitor-teardown", "brand/brand-from-sources", "cast/character-sheet", "generate/quick-still",
    "generate/quick-clip", "generate/full-video-ad", "design/social-card-set", "ship/utm-links"])
    assert.ok(ids.includes(id), id);
  for (const tab of ["research", "brand", "cast", "generate", "design", "ship"]) assert.ok(all.some((t) => t.tab === tab), tab);
  // every generate template offers an engine, and Comfy Cloud is among the quick ones
  for (const t of all.filter((x) => x.tab === "generate")) assert.ok(t.engines?.length, t.slug);
  assert.ok(all.find((x) => x.slug === "quick-still").engines.includes("comfy_cloud"));
});

test("a broken template is refused with its name; inputs are checked against the declared ones", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "oe-tpl-"));
  put(dir, "ship/bad.md", "---\ntab: ship\ntitle: Bad\nsummary: s\nskill: x\noutput: o\n---\nbody");
  assert.throws(() => loadTemplates(dir), /template ship\/bad: est_cost/);
  const t = loadTemplates().find((x) => x.slug === "competitor-teardown");
  assert.throws(() => checkInputs(t, {}), /Competitor URL is required/);
  assert.throws(() => checkInputs(t, { competitor: "not a url" }), /http\(s\) URL/);
  assert.throws(() => checkInputs(t, { competitor: "https://a.b", extra: "x" }), /unknown input: extra/);
  assert.deepStrictEqual(checkInputs(t, { competitor: " https://example.com " }), { competitor: "https://example.com", focus: "" });
  const s = loadTemplates().find((x) => x.slug === "quick-still");
  assert.throws(() => checkInputs(s, { prompt: "p", aspect: "3:7" }), /Aspect must be one of/);
  assert.strictEqual(checkInputs(s, { prompt: "p" }).aspect, "1:1");
});

test("GET /api/templates lists every template by tab, without prompt bodies", async (t) => {
  const { call } = await start(t, fs.mkdtempSync(path.join(os.tmpdir(), "oe-tpl-")));
  const r = await call("GET", "/api/templates");
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.deepStrictEqual(Object.keys(r.body.tabs), ["research", "brand", "cast", "generate", "design", "ship"]);
  for (const [tab, list] of Object.entries(r.body.tabs)) assert.ok(list.length && list.every((x) => x.tab === tab), tab);
  const still = r.body.templates.find((x) => x.slug === "quick-still");
  assert.deepStrictEqual([still.title, still.est_cost, still.uses, still.default_engine], ["Quick still", 0.2, ["brand", "cast"], "openrouter"]);
  assert.strictEqual(still.body, undefined);
});

test("New from template makes a draft job with the brand, the picked locked cast, the engine and the estimate", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "oe-tpl-"));
  const { call } = await start(t, root);
  const oe = await exampleBrand(root, call);
  const r = await call("POST", "/api/orgs/brandco/templates/generate/quick-still/run", { project: "spring-ads", engine: "comfy_cloud",
    inputs: { prompt: "Captain Lou at the bow at dawn", aspect: "4:5" }, cast: ["cast/characters/captain-lou"] });
  assert.strictEqual(r.status, 201, JSON.stringify(r.body));
  const j = r.body;
  assert.deepStrictEqual([j.state, j.org, j.campaign, j.estimate, j.stages], ["draft", "brandco", "spring-ads", 0.2, ["quick-generate"]]);
  assert.strictEqual(j.title, "Quick still: Captain Lou at the bow at dawn");
  assert.deepStrictEqual(j.template, { tab: "generate", slug: "quick-still", skill: "quick-generate", engine: "comfy_cloud",
    inputs: { prompt: "Captain Lou at the bow at dawn", aspect: "4:5" }, cast: ["cast/characters/captain-lou"],
    brand: "brand-kit/DESIGN.md" });
  assert.ok(j.criteria.includes(`${path.join(oe, "brand-kit", "DESIGN.md")} (status: locked)`), j.criteria);
  assert.ok(j.criteria.includes(`- characters/captain-lou: ${path.join(oe, "cast", "characters", "captain-lou")} (front.png)`));
  assert.ok(j.criteria.includes("with Comfy Cloud") && j.criteria.includes("Aspect: 4:5") && j.criteria.includes("Engine: comfy_cloud"));
  assert.ok(!/\{\{\w+\}\}/.test(j.criteria), "every placeholder is filled");
  // on disk, in the project's jobs folder, listed on its board
  assert.ok(fs.existsSync(path.join(oe, "projects", "spring-ads", "jobs", j.id, "job.json")));
  assert.deepStrictEqual((await call("GET", "/api/jobs?campaign=brandco%2Fspring-ads")).body.map((x) => x.id), [j.id]);
});

test("New from template: a new project is made, the default engine recorded, est_cost becomes the spend gate's estimate", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "oe-tpl-"));
  const { call } = await start(t, root);
  const oe = await exampleBrand(root, call);
  const r = await call("POST", "/api/orgs/brandco/templates/generate/quick-clip/run", { newProject: "Summer Launch!", kind: "social-set",
    inputs: { prompt: "A yacht at sunset" } });
  assert.strictEqual(r.status, 201, JSON.stringify(r.body));
  assert.deepStrictEqual([r.body.campaign, r.body.estimate, r.body.template.engine], ["summer-launch", 1.5, "comfy_cloud"]);
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(oe, "projects", "summer-launch", "project.json"), "utf8")).kind, "social-set");
  // the job goes through the usual gates when run: here the campaign stages come first, nothing starts
  const run = await call("POST", `/api/jobs/${r.body.id}/run`);
  assert.strictEqual(run.status, 409);
  assert.match(run.body.error, /campaign stages not approved/);
  // a brand kit template lands in the org's brand kit with target design, its sources resolved
  const b = await call("POST", "/api/orgs/brandco/templates/brand/brand-from-sources/run", { inputs: { notes: "keep navy" } });
  assert.strictEqual(b.status, 201, JSON.stringify(b.body));
  assert.deepStrictEqual([b.body.campaign, b.body.kind, b.body.target], ["brand-kit", "brand-kit", "design"]);
  assert.ok(b.body.criteria.includes(path.join(root, "projects", "brandco", "brand", "logo.svg")));
});

test("New from template refuses what it cannot honour, and makes nothing", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "oe-tpl-"));
  const { call } = await start(t, root);
  const oe = await exampleBrand(root, call);
  const run = (tab, slug, body) => call("POST", `/api/orgs/brandco/templates/${tab}/${slug}/run`, body);
  const base = { project: "spring-ads", inputs: { prompt: "p" } };
  const cases = [
    [run("generate", "nope", base), 404, /unknown template/],
    [call("POST", "/api/orgs/nobody/templates/generate/quick-still/run", base), 404, /unknown org/],
    [run("generate", "quick-still", { ...base, inputs: {} }), 400, /required/],
    [run("generate", "quick-still", { ...base, engine: "nodetool" }), 400, /engine must be one of/],
    [run("ship", "utm-links", { project: "spring-ads", inputs: { url: "https://x.y" }, engine: "gflow" }), 400, /takes no engine/],
    [run("generate", "quick-still", { ...base, cast: ["cast/characters/mira"] }), 400, /mira is not locked/],
    [run("generate", "quick-still", { ...base, cast: ["projects/elsewhere"] }), 400, /unknown cast member/],
    [run("ship", "utm-links", { project: "spring-ads", inputs: { url: "https://x.y" }, cast: ["cast/characters/captain-lou"] }), 400,
      /does not use the cast/],
    [run("generate", "quick-still", { inputs: { prompt: "p" } }), 400, /pick a project/],
    [run("generate", "quick-still", { ...base, project: "nope" }), 404, /unknown project/],
    [run("generate", "quick-still", { newProject: "brand kit", inputs: { prompt: "p" } }), 400, /reserved/],
    [run("brand", "brand-from-sources", { project: "spring-ads" }), 400, /brand kit, not a project/],
  ];
  for (const [p, status, re] of cases) {
    const r = await p;
    assert.strictEqual(r.status, status, JSON.stringify(r.body));
    assert.match(r.body.error, re);
  }
  // no DESIGN.md: a template that uses the brand cannot run yet
  fs.rmSync(path.join(oe, "brand-kit", "DESIGN.md"));
  const r = await run("generate", "quick-still", base);
  assert.deepStrictEqual([r.status, /Brand from my files/.test(r.body.error)], [409, true]);
  assert.deepStrictEqual((await call("GET", "/api/jobs?campaign=brandco%2Fspring-ads")).body, []);
  assert.ok(!fs.existsSync(path.join(oe, "projects", "brand-kit")));
});

test("New from template in an org under the org root makes its project as a sibling folder", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "oe-tpl-"));
  put(path.join(root, "orgs"), "acme/brand-kit/DESIGN.md", LOCKED);
  fs.mkdirSync(path.join(root, "orgs", "acme", "spring"), { recursive: true });
  const { call } = await start(t, root);
  const r = await call("POST", "/api/orgs/acme/templates/ship/utm-links/run", { newProject: "Fall", inputs: { url: "https://acme.test" } });
  assert.strictEqual(r.status, 201, JSON.stringify(r.body));
  assert.deepStrictEqual([r.body.campaign, r.body.estimate], ["fall", 0]);
  assert.ok(fs.existsSync(path.join(root, "orgs", "acme", "fall", "jobs", r.body.id, "job.json")));
});

// ---- slice 4b: the Google Flow templates (flow-bridge Mode B, Mode A fallback) ----

test("the Flow templates: gflow only, on flow-bridge, wired to Mode B with the Mode A fallback", () => {
  const all = loadTemplates();
  for (const slug of ["flow-still", "flow-clip"]) {
    const t = all.find((x) => x.tab === "generate" && x.slug === slug);
    assert.ok(t, slug);
    assert.deepStrictEqual([t.skill, t.uses, t.engines, t.default_engine], ["flow-bridge", ["brand", "cast"], ["gflow"], "gflow"]);
    for (const must of ["init --create", "sync", "--dry-run", "gflow-cli", "pack", "mark-synced", "ingest", "omni_flash",
      "veo_3_1_fast", "veo_3_1_quality", "Never a logo", "run gflow auth login"]) assert.ok(t.body.includes(must), `${slug}: ${must}`);
  }
  assert.match(all.find((x) => x.slug === "flow-still").body, /Nano Banana 2 \/ 2\.1.*Nano Banana Pro/s);
  assert.match(all.find((x) => x.slug === "flow-clip").body, /Veo Lite.*Omni 1\.2/s);
  assert.deepStrictEqual(all.find((x) => x.slug === "flow-clip").inputs.find((i) => i.name === "model").options, ["veo-lite", "omni-1.2"]);
});

test("a Flow still job records gflow with the locked cast; Flow templates take no other engine", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "oe-tpl-"));
  const { call } = await start(t, root);
  await exampleBrand(root, call);
  const r = await call("POST", "/api/orgs/brandco/templates/generate/flow-still/run", { project: "spring-ads",
    inputs: { prompt: "Captain Lou at the bow at dawn", model: "nano-pro" }, cast: ["cast/characters/captain-lou"] });
  assert.strictEqual(r.status, 201, JSON.stringify(r.body));
  assert.deepStrictEqual([r.body.estimate, r.body.stages, r.body.template.engine, r.body.template.cast],
    [0, ["flow-bridge"], "gflow", ["cast/characters/captain-lou"]]);
  assert.ok(r.body.criteria.includes("Model: nano-pro") && r.body.criteria.includes("Engine: gflow"));
  assert.ok(!/\{\{\w+\}\}/.test(r.body.criteria));
  const bad = await call("POST", "/api/orgs/brandco/templates/generate/flow-clip/run", { project: "spring-ads", engine: "comfy_cloud",
    inputs: { prompt: "p" } });
  assert.deepStrictEqual([bad.status, /engine must be one of gflow/.test(bad.body.error)], [400, true]);
  const retired = await call("POST", "/api/orgs/brandco/templates/generate/flow-clip/run", { project: "spring-ads",
    inputs: { prompt: "p", model: "veo_3_1_fast" } });
  assert.deepStrictEqual([retired.status, /Model must be one of veo-lite, omni-1.2/.test(retired.body.error)], [400, true]);
});
