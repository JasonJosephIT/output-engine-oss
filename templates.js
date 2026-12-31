// Templates: plugins/output-engine/templates/<tab>/<slug>.md, a known recipe per org tab. Front matter
// (a small YAML subset, parsed here with no dependency) says what the template needs; the body is the
// prompt the job agent gets, with {{name}} placeholders for the inputs and the resolved context.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { fail } from "./errors.js";

export const TEMPLATE_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "plugins", "output-engine", "templates");
export const TABS = ["research", "brand", "cast", "generate", "design", "ship"];
export const ENGINES = ["openrouter", "higgsfield", "comfy_cloud", "nodetool", "gflow"];
const INPUT_TYPES = ["text", "textarea", "url", "number", "select"];
const SLUG = /^[a-z0-9][a-z0-9-]*$/;

// ---- the YAML subset: `key: scalar | [flow list] | {flow map}`, or a block list of `- item` lines ----
const scalar = (s) => {
  s = s.trim();
  if (/^(["']).*\1$/.test(s)) return s.slice(1, -1);
  if (s === "true" || s === "false") return s === "true";
  if (s === "null" || s === "~" || s === "") return null;
  if (/^-?\d+(\.\d+)?$/.test(s)) return Number(s);
  return s;
};
// one flow value ([...], {...}, a quoted string or a bare scalar) from s at i; returns [value, next i]
const flow = (s, i = 0) => {
  const ws = () => { while (/\s/.test(s[i] ?? "")) i++; };
  ws();
  if (s[i] === "[" || s[i] === "{") {
    const list = s[i] === "[", close = list ? "]" : "}", out = list ? [] : {};
    i++;
    for (ws(); s[i] !== close; ws()) {
      if (i >= s.length) throw new Error(`unclosed ${list ? "[" : "{"}`);
      if (list) { const [v, j] = flow(s, i); out.push(v); i = j; }
      else {
        const m = /^\s*([A-Za-z_][\w-]*)\s*:/.exec(s.slice(i));
        if (!m) throw new Error(`bad map key near "${s.slice(i, i + 20)}"`);
        const [v, j] = flow(s, i + m[0].length);
        out[m[1]] = v;
        i = j;
      }
      ws();
      if (s[i] === ",") i++;
    }
    return [out, i + 1];
  }
  if (s[i] === '"' || s[i] === "'") {
    const end = s.indexOf(s[i], i + 1);
    if (end < 0) throw new Error("unclosed quote");
    return [s.slice(i + 1, end), end + 1];
  }
  let j = i;
  while (j < s.length && !",]}".includes(s[j])) j++;
  return [scalar(s.slice(i, j)), j];
};
const value = (s) => /^\s*[[{]/.test(s) ? flow(s)[0] : scalar(s);

export function parseFrontMatter(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  if (!m) throw new Error("no front matter");
  const meta = {};
  let list = null;
  for (const line of m[1].split(/\r?\n/)) {
    if (!line.trim() || /^\s*#/.test(line)) continue;
    const item = /^\s+-\s+(.*)$/.exec(line);
    if (item && list) { list.push(value(item[1])); continue; }
    const kv = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(line);
    if (!kv) throw new Error(`cannot read line: ${line}`);
    if (kv[2].trim() === "") { meta[kv[1]] = list = []; continue; }
    list = null;
    meta[kv[1]] = value(kv[2]);
  }
  return { meta, body: m[2] };
}

// a template's front matter, checked; throws with the file's name on anything wrong
const check = (meta, tab, slug) => {
  const bad = (why) => { throw new Error(`template ${tab}/${slug}: ${why}`); };
  if (meta.tab !== tab) bad(`tab must be "${tab}"`);
  for (const k of ["title", "summary", "skill", "output"]) if (typeof meta[k] !== "string" || !meta[k].trim()) bad(`${k} is required`);
  meta.uses ??= [];
  if (!Array.isArray(meta.uses) || meta.uses.some((u) => !["brand", "cast"].includes(u))) bad("uses must list brand and/or cast");
  meta.inputs ??= [];
  if (!Array.isArray(meta.inputs)) bad("inputs must be a list");
  for (const i of meta.inputs) {
    if (i?.constructor !== Object || !/^[a-z_][a-z0-9_]*$/.test(i.name ?? "")) bad("each input needs a name (a-z, 0-9, _)");
    i.type ??= "text";
    i.label ??= i.name;
    i.required = i.required === true;
    if (!INPUT_TYPES.includes(i.type)) bad(`input ${i.name}: type must be one of ${INPUT_TYPES.join(", ")}`);
    if (i.type === "select" && (!Array.isArray(i.options) || !i.options.length)) bad(`input ${i.name}: a select needs options`);
  }
  if (meta.est_cost === undefined || typeof meta.est_cost !== "number" || meta.est_cost < 0) bad("est_cost must be a number of USD >= 0");
  if (meta.engines !== undefined) {
    if (!Array.isArray(meta.engines) || !meta.engines.length || meta.engines.some((e) => !ENGINES.includes(e)))
      bad(`engines must list some of ${ENGINES.join(", ")}`);
    meta.default_engine ??= meta.engines[0];
    if (!meta.engines.includes(meta.default_engine)) bad("default_engine must be one of its engines");
  } else if (meta.default_engine !== undefined) bad("default_engine needs engines");
  // scope brand-kit: the job is the org's brand kit job (target design), not a project's
  if (![undefined, "project", "brand-kit"].includes(meta.scope)) bad('scope must be "project" or "brand-kit"');
  meta.scope ??= "project";
  return meta;
};

// every template, in tab order then by slug: { tab, slug, ...front matter, body }
export function loadTemplates(dir = TEMPLATE_DIR) {
  return TABS.flatMap((tab) => {
    let files = [];
    try { files = fs.readdirSync(path.join(dir, tab)).filter((f) => f.endsWith(".md")).sort(); } catch {}
    return files.map((f) => {
      const slug = f.slice(0, -3);
      if (!SLUG.test(slug)) throw new Error(`template ${tab}/${f}: the file name must be a slug`);
      const { meta, body } = parseFrontMatter(fs.readFileSync(path.join(dir, tab, f), "utf8"));
      return { ...check(meta, tab, slug), tab, slug, body };
    });
  });
}

// the inputs, checked against the template's declared ones: { name: string }; a 400 on anything wrong
export function checkInputs(t, given = {}) {
  if (given?.constructor !== Object) throw fail(400, "inputs must be an object");
  const out = {};
  for (const i of t.inputs) {
    let v = given[i.name] ?? i.default ?? "";
    if (typeof v === "number" || typeof v === "boolean") v = String(v);
    if (typeof v !== "string" || v.includes("\0")) throw fail(400, `${i.name} must be a string without NUL bytes`);
    v = v.trim();
    if (!v) { if (i.required) throw fail(400, `${i.label} is required`); out[i.name] = ""; continue; }
    if (i.type === "url" && !/^https?:\/\/\S+$/i.test(v)) throw fail(400, `${i.label} must be an http(s) URL`);
    if (i.type === "number" && !Number.isFinite(Number(v))) throw fail(400, `${i.label} must be a number`);
    if (i.type === "select" && !i.options.map(String).includes(v)) throw fail(400, `${i.label} must be one of ${i.options.join(", ")}`);
    if (v.length > 8000) throw fail(400, `${i.label} is too long`);
    out[i.name] = v;
  }
  const unknown = Object.keys(given).filter((k) => !t.inputs.some((i) => i.name === k));
  if (unknown.length) throw fail(400, `unknown input: ${unknown.join(", ")}`);
  return out;
}

// the body with {{name}} filled from vars; an unknown placeholder is left as it is
export const renderTemplate = (body, vars) =>
  body.replace(/\{\{\s*([a-z_][a-z0-9_]*)\s*\}\}/g, (all, k) => Object.hasOwn(vars, k) ? String(vars[k] || "(none)") : all);

// what the app lists: everything but the prompt body
export const listing = (t) => { const { body, ...rest } = t; return rest; };

const ENGINE_NAMES = { openrouter: "OpenRouter", higgsfield: "Higgsfield", comfy_cloud: "Comfy Cloud",
  nodetool: "NodeTool", gflow: "Google Flow (gflow)" };
// a project's folder name from what the user typed
const slugify = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60);
// folders an org already uses for something other than a project
const RESERVED = ["brand-kit", "cast", "projects", "jobs", "generated"];
const IMAGE = /\.(png|jpe?g|webp|gif|avif)$/i;
const KINDS = ["ad-campaign", "website-assets", "social-set", "one-off"];

// POST /api/orgs/:org/templates/:tab/:slug/run. body: { inputs, project | newProject (+ kind), cast: [overview
// cast paths], engine }. Checks everything, resolves the org's DESIGN.md and the picked locked cast, then makes a
// draft job through jobs.create: its estimate is the template's est_cost, so running it goes through the spend
// gate like any job (run_job → plan → approve_spend). deps: { index, jobs, templates, overview(row) }.
export function runTemplate({ index, jobs, templates, overview, frontMatter }, orgId, tab, slug, body = {}) {
  if (body?.constructor !== Object) throw fail(400, "body must be a JSON object");
  index.rescan();
  const row = index.orgs().find((o) => o.id === orgId);
  if (!row) throw fail(404, `unknown org: ${orgId}`);
  if (row.missing) throw fail(409, "this org's project folder is gone");
  const t = templates.find((x) => x.tab === tab && x.slug === slug);
  if (!t) throw fail(404, `unknown template: ${tab}/${slug}`);
  const inputs = checkInputs(t, body.inputs ?? {});

  let engine = null;
  if (t.engines) {
    engine = body.engine ?? t.default_engine;
    if (!t.engines.includes(engine)) throw fail(400, `engine must be one of ${t.engines.join(", ")}`);
  } else if (body.engine !== undefined) throw fail(400, "this template takes no engine");

  // the project (campaign) the job lands in, made when it is new
  let project = null, ref = `${orgId}/brand-kit`;
  if (t.scope === "project") {
    if (body.newProject !== undefined) {
      if (typeof body.newProject !== "string" || !slugify(body.newProject)) throw fail(400, "newProject must be a name");
      if (body.kind !== undefined && !KINDS.includes(body.kind)) throw fail(400, `kind must be one of ${KINDS.join(", ")}`);
      project = slugify(body.newProject);
      if (RESERVED.includes(project)) throw fail(400, `"${project}" is a reserved folder name`);
      if (!index.campaign(orgId, project)) {
        const dir = row.workspace ? path.join(row.path, "projects", project) : path.join(row.path, project);
        fs.mkdirSync(dir, { recursive: true });
        const pj = path.join(dir, "project.json");
        if (!fs.existsSync(pj)) fs.writeFileSync(pj, JSON.stringify({ name: body.newProject.trim(), kind: body.kind ?? "one-off",
          created: new Date().toISOString() }, null, 2) + "\n");
        index.rescan();
      }
    } else {
      if (typeof body.project !== "string" || !body.project) throw fail(400, "pick a project or name a new one");
      project = body.project;
    }
    if (!index.campaign(orgId, project)) throw fail(404, `unknown project: ${orgId}/${project}`);
    ref = `${orgId}/${project}`;
  } else if (body.project !== undefined || body.newProject !== undefined)
    throw fail(400, "this template works on the org's brand kit, not a project");

  // the org's DESIGN.md, which a run needs locked anyway (jobs.js plan)
  const design = path.join(row.path, "brand-kit", "DESIGN.md");
  let brand = "(this template does not use the brand)";
  if (t.uses.includes("brand")) {
    if (!fs.existsSync(design)) throw fail(409, `${row.name} has no brand-kit/DESIGN.md yet: run "Brand from my files" first`);
    brand = `${design} (status: ${frontMatter(design).status === "locked" ? "locked" : "unlocked"})`;
  }

  // the picked cast: locked sheets of the whole org, or of this project
  const picked = body.cast ?? [];
  if (!Array.isArray(picked) || picked.some((c) => typeof c !== "string")) throw fail(400, "cast must be a list of cast paths");
  if (picked.length && !t.uses.includes("cast")) throw fail(400, "this template does not use the cast");
  const all = picked.length ? overview(row).cast : [];
  const cast = [...new Set(picked)].map((p) => {
    const c = all.find((x) => x.path === p && (x.scope === "org" || x.scope === project));
    if (!c) throw fail(400, `unknown cast member: ${p}`);
    if (c.sheet !== "locked") throw fail(400, `${c.slug} is not locked: lock its sheet first`);
    const dir = path.join(row.path, ...c.path.split("/"));
    const list = (d) => { try { return fs.readdirSync(d).filter((f) => IMAGE.test(f)).sort(); } catch { return []; } };
    // images beside the sheet, then refs/ (where the plugin's cast skills save them)
    const images = [...list(dir), ...list(path.join(dir, "refs")).map((f) => `refs/${f}`)];
    return { kind: c.kind, slug: c.slug, path: c.path, dir, images };
  });

  let sources = [];
  if (row.workspace) {
    try { sources = JSON.parse(fs.readFileSync(path.join(row.path, "workspace.json"), "utf8")).brand_sources ?? []; } catch {}
  }
  const vars = { ...inputs, org: row.name, project: project ?? "(the org's brand kit)", brand,
    engine: engine ? ENGINE_NAMES[engine] : "(no engine)",
    cast: cast.map((c) => `- ${c.kind}/${c.slug}: ${c.dir} (${c.images.join(", ") || "no images"})`).join("\n") || "(no cast picked)",
    sources: sources.map((s) => `- ${path.isAbsolute(s) ? s : path.join(row.project ?? row.path, s)}`).join("\n") || "(none recorded)" };
  const criteria = `${renderTemplate(t.body, vars).trim()}\n\n---\nFrom the template "${t.title}" (${tab}/${slug}), skill \`${t.skill}\`.` +
    `\nExpected output: ${t.output}\nEstimate: $${t.est_cost.toFixed(2)}${engine ? `\nEngine: ${engine}` : ""}`;
  const first = t.inputs.map((i) => inputs[i.name]).find(Boolean);
  const title = first ? `${t.title}: ${first.length > 60 ? `${first.slice(0, 57)}…` : first}` : t.title;
  return jobs.create({ campaign: ref, title, stages: [t.skill], criteria, estimate: t.est_cost,
    ...t.scope === "brand-kit" && { target: "design" } },
  { template: { tab, slug, skill: t.skill, ...engine && { engine }, inputs,
    cast: cast.map((c) => c.path), ...t.uses.includes("brand") && { brand: "brand-kit/DESIGN.md" } } });
}
