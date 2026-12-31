import { test } from "node:test";
import assert from "node:assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createServer } from "../server.js";

const tempRoot = () => fs.mkdtempSync(path.join(os.tmpdir(), "oe-ov-"));
const put = (root, rel, text = "x") => {
  const f = path.join(root, rel);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, text);
};
const start = async (t, root) => {
  const server = createServer({ dataDir: path.join(root, "data"), orgRoot: path.join(root, "orgs"),
    tokenFile: path.join(root, "config", "engine-token") });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => new Promise((r) => server.close(r)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const token = fs.readFileSync(path.join(root, "config", "engine-token"), "utf8").trim();
  const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };
  const call = async (method, p, body) => {
    const r = await fetch(base + p, { method, headers, body: body && JSON.stringify(body) });
    return { status: r.status, body: await r.json() };
  };
  return { call };
};
const LOCKED = "---\nstatus: locked\n---\n# Sheet\n";

test("the overview of a registered org fills each tab from what is on disk", async (t) => {
  const root = tempRoot();
  const brandco = path.join(root, "projects", "brandco");
  fs.mkdirSync(brandco, { recursive: true });
  const { call } = await start(t, root);
  await call("POST", "/api/workspaces", { path: brandco });
  const oe = path.join(brandco, "output-engine");
  put(oe, "workspace.json", JSON.stringify({ name: "Example Brand", slug: "brandco", brand_sources: ["DESIGN.md"] }));
  put(oe, "brand-kit/DESIGN.md", LOCKED);
  put(oe, "cast/characters/captain-lou/character.md", LOCKED);
  put(oe, "cast/characters/captain-lou/front.png");
  put(oe, "cast/characters/captain-lou/side.png");
  put(oe, "cast/characters/captain-lou/refs/face-lock.png");
  put(oe, "cast/settings/harbour-bar/wide.jpg");
  const spring = path.join(oe, "projects", "spring-ads");
  put(spring, "project.json", JSON.stringify({ kind: "ad-campaign" }));
  put(spring, "research/example.com-2026-12-01/teardown.md");
  put(spring, "research/example.com-2026-12-01/ad-brief.md");
  put(spring, "research/example.com-2026-12-01/evidence.json");
  put(spring, "characters/mira/character.md", "# Mira, draft\n");
  put(spring, "characters/mira/ref.png");
  put(spring, "generated/quick/a.png");
  put(spring, "generated/quick/a.png.json", "{}");
  put(spring, "generated/flow/clip.mp4");
  put(spring, "ads/hook-yacht-916/ad.md");
  put(spring, "ads/hook-yacht-916/final/cut.mp4");
  put(spring, "links/links.json", JSON.stringify({ links: [{ id: "a" }, { id: "b" }] }));
  put(spring, "records/output/v1-delivery-package.md");
  fs.mkdirSync(path.join(oe, "projects", "website-hero"), { recursive: true });

  const r = await call("GET", "/api/orgs/brandco/overview");
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  const o = r.body;
  assert.deepStrictEqual(o.org, { id: "brandco", name: "Example Brand", path: oe, workspace: true, project: brandco });
  assert.deepStrictEqual(o.projects, [
    { id: "spring-ads", ref: "brandco/spring-ads", kind: "ad-campaign" },
    { id: "website-hero", ref: "brandco/website-hero", kind: null },
  ]);
  assert.deepStrictEqual(o.research, [{ project: "spring-ads", run: "example.com-2026-12-01",
    path: "projects/spring-ads/research/example.com-2026-12-01", files: 3, teardown: true, brief: true }]);
  assert.deepStrictEqual(o.brand, { design: "locked", products: [], sources: ["DESIGN.md"] });
  assert.deepStrictEqual(o.cast, [
    { kind: "characters", slug: "captain-lou", scope: "org", path: "cast/characters/captain-lou", images: 3, sheet: "locked" },
    { kind: "settings", slug: "harbour-bar", scope: "org", path: "cast/settings/harbour-bar", images: 1, sheet: "missing" },
    { kind: "characters", slug: "mira", scope: "spring-ads", path: "projects/spring-ads/characters/mira", images: 1, sheet: "unlocked" },
  ]);
  assert.deepStrictEqual(o.generate, [{ project: "spring-ads", files: 2,
    recent: ["projects/spring-ads/generated/flow/clip.mp4", "projects/spring-ads/generated/quick/a.png"] }]);
  assert.deepStrictEqual(o.design, [{ project: "spring-ads", ads: ["hook-yacht-916"], finals: 1 }]);
  assert.deepStrictEqual(o.ship, [{ project: "spring-ads", links: 2, delivery: ["records/output/v1-delivery-package.md"] }]);
});

test("an org-root org gets the same overview; campaigns are its projects", async (t) => {
  const root = tempRoot();
  put(root, "orgs/acme/brand-kit/DESIGN.md", "# draft");
  put(root, "orgs/acme/spring/generated/quick/x.webp");
  const { call } = await start(t, root);
  const o = (await call("GET", "/api/orgs/acme/overview")).body;
  assert.deepStrictEqual(o.org, { id: "acme", name: "acme", path: path.join(root, "orgs", "acme") });
  assert.deepStrictEqual(o.projects, [{ id: "spring", ref: "acme/spring", kind: null }]);
  assert.deepStrictEqual(o.brand, { design: "unlocked", products: [], sources: [] });
  assert.deepStrictEqual(o.generate.map((g) => [g.project, g.files]), [["spring", 1]]);
  for (const k of ["research", "cast", "design", "ship"]) assert.deepStrictEqual(o[k], [], k);
});

test("unknown and missing orgs", async (t) => {
  const root = tempRoot();
  const gone = path.join(root, "gone");
  put(root, "config/workspaces.json", JSON.stringify([{ path: gone }]));
  const { call } = await start(t, root);
  assert.strictEqual((await call("GET", "/api/orgs/nobody/overview")).status, 404);
  const o = (await call("GET", "/api/orgs/gone/overview")).body;
  assert.strictEqual(o.org.missing, true);
  assert.deepStrictEqual([o.projects, o.cast, o.generate], [[], [], []]);
  assert.strictEqual(o.brand.design, "missing");
});
