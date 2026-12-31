// An org's overview for the app's six tabs (Research, Brand, Cast, Generate, Design, Ship): a
// read-only inventory of what is on disk. Paths are relative to the org folder, with "/".
import fs from "node:fs";
import path from "node:path";
import { kitStatus } from "./brandkit.js";

const MEDIA = /\.(png|jpe?g|webp|gif|avif|svg|mp4|mov|webm|m4a|mp3|wav)$/i;
const IMAGE = /\.(png|jpe?g|webp|gif|avif|svg)$/i;
const RECENT = 12;
const ls = (dir) => { try { return fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; } };
const dirs = (dir) => ls(dir).filter((d) => d.isDirectory() && !d.name.startsWith(".")).map((d) => d.name).sort();
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return null; } };
// every file under dir (no dot-folders), as absolute paths
const walk = (dir) => ls(dir).flatMap((e) => e.name.startsWith(".") ? []
  : e.isDirectory() ? walk(path.join(dir, e.name)) : e.isFile() ? [path.join(dir, e.name)] : []);
// a sheet's lock state from its front matter, like the brand kit's
const sheetState = (dir) => {
  const md = ls(dir).find((e) => e.isFile() && e.name.endsWith(".md"));
  if (!md) return "missing";
  const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(fs.readFileSync(path.join(dir, md.name), "utf8"))?.[1] || "";
  return /^status:\s*["']?locked["']?\s*$/m.test(fm) ? "locked" : "unlocked";
};

// org: the index row (decorated); campaigns: index.campaigns(org); meta: workspace.json or null
export function orgOverview(org, campaigns, meta) {
  const rel = (p) => path.relative(org.path, p).split(path.sep).join("/");
  const projects = campaigns.map((c) => ({ id: c.id, ref: c.ref, kind: readJson(path.join(c.path, "project.json"))?.kind ?? null }));

  const castOf = (base, scope, kinds) => Object.entries(kinds).flatMap(([folder, kind]) =>
    dirs(path.join(base, folder)).map((slug) => {
      const dir = path.join(base, folder, slug);
      // images beside the sheet, plus refs/ where the plugin's cast skills save them
      const images = [dir, path.join(dir, "refs")].reduce((n, d) => n + ls(d).filter((e) => e.isFile() && IMAGE.test(e.name)).length, 0);
      return { kind, slug, scope, path: rel(dir), images,
        sheet: sheetState(dir) };
    }));
  const cast = [
    ...castOf(path.join(org.path, "cast"), "org", { characters: "characters", props: "props", settings: "settings" }),
    // the plugin's per-project sheets (character-creation, asset-and-setting-creation)
    ...campaigns.flatMap((c) => castOf(c.path, c.id, { characters: "characters", assets: "props", settings: "settings" })),
  ];

  const research = campaigns.flatMap((c) => dirs(path.join(c.path, "research")).map((run) => {
    const dir = path.join(c.path, "research", run);
    const files = walk(dir);
    const has = (name) => files.some((f) => path.basename(f) === name);
    return { project: c.id, run, path: rel(dir), files: files.length, teardown: has("teardown.md"), brief: has("ad-brief.md") };
  }));

  const generate = campaigns.map((c) => {
    const media = walk(path.join(c.path, "generated")).filter((f) => MEDIA.test(f))
      .map((f) => [f, fs.statSync(f).mtimeMs]).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    return { project: c.id, files: media.length, recent: media.slice(0, RECENT).map(([f]) => rel(f)) };
  }).filter((g) => g.files);

  const design = campaigns.map((c) => {
    const ads = dirs(path.join(c.path, "ads"));
    const finals = ads.flatMap((a) => walk(path.join(c.path, "ads", a, "final")).filter((f) => MEDIA.test(f))).length;
    return { project: c.id, ads, finals };
  }).filter((d) => d.ads.length);

  const ship = campaigns.map((c) => {
    const plan = readJson(path.join(c.path, "links", "links.json"));
    const delivery = walk(path.join(c.path, "records")).filter((f) => /delivery-package.*\.md$/.test(path.basename(f)))
      .map((f) => path.relative(c.path, f).split(path.sep).join("/")).sort();
    return { project: c.id, links: Array.isArray(plan?.links) ? plan.links.length : null, delivery };
  }).filter((s) => s.links !== null || s.delivery.length);

  const sources = Array.isArray(meta?.brand_sources) ? meta.brand_sources : [];
  return { org, projects, research, brand: { ...kitStatus(path.join(org.path, "brand-kit")), sources }, cast, generate, design, ship };
}
