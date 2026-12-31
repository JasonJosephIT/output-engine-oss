// Brand kit files: <org>/brand-kit/DESIGN.md and products/<slug>/product.md carry a front matter
// block (---\nkey: value\n---) whose `status: locked` says the human signed them off.
import fs from "node:fs";
import path from "node:path";

export const SLUG = /^[\w-]+$/;
// Renderable 3D model files; parametric sources (.sculta) and previews (.png) alone do not satisfy model/.
const MODEL_FILE = /\.(glb|gltf|obj|fbx|blend)$/i;

// ponytail: flat `key: value` lines only, no YAML; that is all the lock marker needs
const split = (file) => {
  let raw;
  try { raw = fs.readFileSync(file, "utf8"); } catch { return null; }
  const m = /^---\r?\n(?:([\s\S]*?)\r?\n)?---\r?\n/.exec(raw);
  const keys = {};
  for (const line of (m?.[1] ?? "").split(/\r?\n/)) {
    const i = line.indexOf(":");
    if (i > 0) keys[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return { keys, body: m ? raw.slice(m[0].length) : raw };
};
export const frontMatter = (file) => split(file)?.keys ?? {};

// sets the keys in the file's front matter, keeping the rest; false when the file is missing
export const lock = (file, set) => {
  const f = split(file);
  if (!f) return false;
  const keys = { ...f.keys, ...set };
  fs.writeFileSync(file, `---\n${Object.entries(keys).map(([k, v]) => `${k}: ${v}`).join("\n")}\n---\n${f.body}`);
  return true;
};

// the file a brand kit job's target is locked in, and the path its agent edits
export const targetOf = (kit, target) => {
  const [kind, slug] = target.split(":");
  const product = slug && path.join(kit, "products", slug);
  return kind === "design" ? { file: path.join(kit, "DESIGN.md"), edit: path.join(kit, "DESIGN.md"),
    set: { status: "locked" } }
    : { file: path.join(product, "product.md"),
      edit: kind === "ingredients" ? path.join(product, "ingredients") + path.sep : product + path.sep,
      set: kind === "ingredients" ? { ingredients: "locked" } : { status: "locked" } };
};

const entries = (dir, isFile) => {
  try {
    return fs.readdirSync(dir, { withFileTypes: true })
      .filter((d) => !d.name.startsWith(".") && (!isFile || d.isFile()));
  } catch { return []; }
};

// What a render job still lacks: { target, missing: [...] } for the first brand kit job it needs,
// or null when the product entry is complete. Product first; ingredients once that is locked.
export const renderGap = (kit, { product, ingredients }) => {
  const dir = path.join(kit, "products", product), keys = frontMatter(path.join(dir, "product.md"));
  const missing = [
    keys.status !== "locked" && "product.md is not locked",
    !keys.dimensions && "dimensions: missing in product.md",
    !entries(path.join(dir, "model"), true).some((d) => MODEL_FILE.test(d.name)) && "model/ has no model file",
    !entries(path.join(dir, "label"), true).length && "label/ has no file",
  ].filter(Boolean);
  if (missing.length) return { target: `product:${product}`, missing };
  if (!ingredients) return null;
  const ing = [
    keys.ingredients !== "locked" && "ingredients are not locked in product.md",
    !entries(path.join(dir, "ingredients")).length && "ingredients/ is empty",
  ].filter(Boolean);
  return ing.length ? { target: `ingredients:${product}`, missing: ing } : null;
};

// copies from over to via a temp folder beside it, so readers never see a half-made copy
export const copyOver = (from, to, filter) => {
  const tmp = `${to}.tmp-${process.pid}-${Date.now()}`;
  fs.cpSync(from, tmp, { recursive: true, filter });
  fs.rmSync(to, { recursive: true, force: true });
  fs.renameSync(tmp, to);
};
// copies the live brand kit (without its jobs, spend ledger and org media library) over a campaign's snapshot
export const snapshot = (kit, snap) => copyOver(kit, snap, (src) =>
  !["jobs", "photos", "visuals", "destinations"].some((d) => src === path.join(kit, d)) &&
  !(path.dirname(src) === kit && path.basename(src).startsWith("spend.")));

// the Library's view of a brand kit: locked | unlocked | missing for DESIGN.md and each product
const lockState = (file) => !fs.existsSync(file) ? "missing"
  : frontMatter(file).status === "locked" ? "locked" : "unlocked";
export const kitStatus = (kit) => ({
  design: lockState(path.join(kit, "DESIGN.md")),
  products: entries(path.join(kit, "products")).filter((d) => d.isDirectory()).map((d) => d.name).sort()
    .map((slug) => ({ slug, status: lockState(path.join(kit, "products", slug, "product.md")) })),
});
