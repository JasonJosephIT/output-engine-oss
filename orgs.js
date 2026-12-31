// The org index. Orgs come from two places:
// - <orgRoot>/<org>/: its subfolders other than brand-kit and dot-folders are its campaigns;
// - registered workspaces: each path in workspaces.json is a project folder whose output-engine/
//   is the org (id from its workspace.json slug), with campaigns ("projects") under projects/.
// <campaign>/jobs/<id>/job.json and brand-kit/jobs/<id>/job.json are jobs. The folders are the
// truth; index.db is only a rebuildable copy, filled by a full scan at startup and again on every
// change fs.watch reports.
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";

const subdirs = (dir) => fs.readdirSync(dir, { withFileTypes: true })
  .filter((d) => d.isDirectory() && !d.name.startsWith(".")).map((d) => d.name).sort();
const slugify = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "workspace";
const fail = (status, message) => Object.assign(new Error(message), { status });
const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; } };

// <project>/output-engine/ and what workspace.json says about it
const workspaceOf = (project) => {
  const dir = path.join(project, "output-engine");
  const meta = readJson(path.join(dir, "workspace.json")) || {};
  const name = typeof meta.name === "string" && meta.name ? meta.name : path.basename(project);
  const id = typeof meta.slug === "string" && /^[a-z0-9][a-z0-9-]*$/.test(meta.slug) ? meta.slug : slugify(name);
  return { id, name, dir };
};

export function openOrgIndex(orgRoot, dataDir, registryFile = null) {
  fs.mkdirSync(orgRoot, { recursive: true });
  fs.mkdirSync(dataDir, { recursive: true });
  const db = new DatabaseSync(path.join(dataDir, "index.db"));
  db.exec(`CREATE TABLE IF NOT EXISTS orgs (id TEXT PRIMARY KEY, path TEXT);
    CREATE TABLE IF NOT EXISTS campaigns (org TEXT, id TEXT, path TEXT, PRIMARY KEY (org, id));
    CREATE TABLE IF NOT EXISTS jobs (id TEXT PRIMARY KEY, org TEXT, campaign TEXT, path TEXT);`);

  // the registry: [{ path }], garbage reads as empty
  const registered = () => {
    const list = registryFile && readJson(registryFile);
    return Array.isArray(list) ? list.filter((w) => typeof w?.path === "string" && path.isAbsolute(w.path)) : [];
  };
  // id -> { project, missing } for registered workspaces, rebuilt by every scan
  let workspaces = new Map();

  // ponytail: rescan everything on any event; the tree is a few dozen folders. Per-org rescans
  // once org roots grow to thousands of folders.
  const scan = () => {
    const orgs = subdirs(orgRoot).map((org) => {
      const dir = path.join(orgRoot, org);
      // a folder can vanish between the listing and the read
      try { return [org, dir, subdirs(dir).filter((c) => c !== "brand-kit").map((c) => [c, path.join(dir, c)])]; }
      catch { return null; }
    }).filter(Boolean);
    const next = new Map();
    for (const { path: project } of registered()) {
      const { id, dir } = workspaceOf(project);
      // an org-root folder or an earlier registration already owns the id
      if (orgs.some(([o]) => o === id) || next.has(id)) continue;
      let campaigns = null;
      try { campaigns = subdirs(path.join(dir, "projects")).map((c) => [c, path.join(dir, "projects", c)]); }
      catch {}
      next.set(id, { project, missing: !fs.existsSync(dir) });
      orgs.push([id, dir, campaigns || []]);
    }
    workspaces = next;
    const jobsOf = (dir) => {
      try {
        return subdirs(path.join(dir, "jobs"))
          .filter((j) => fs.existsSync(path.join(dir, "jobs", j, "job.json")));
      } catch { return []; }
    };
    db.exec("BEGIN; DELETE FROM orgs; DELETE FROM campaigns; DELETE FROM jobs;");
    const addOrg = db.prepare("INSERT INTO orgs VALUES (?, ?)");
    const addCampaign = db.prepare("INSERT INTO campaigns VALUES (?, ?, ?)");
    const addJob = db.prepare("INSERT OR IGNORE INTO jobs VALUES (?, ?, ?, ?)");
    for (const [org, orgDir, campaigns] of orgs) {
      addOrg.run(org, orgDir);
      // brand kit jobs are org-level: campaign "brand-kit", never listed as a campaign
      const kit = path.join(orgDir, "brand-kit");
      for (const j of jobsOf(kit)) addJob.run(j, org, "brand-kit", path.join(kit, "jobs", j));
      for (const [c, dir] of campaigns) {
        addCampaign.run(org, c, dir);
        for (const j of jobsOf(dir)) addJob.run(j, org, c, path.join(dir, "jobs", j));
      }
    }
    db.exec("COMMIT");
    rewatch();
  };

  // a run's log, job.json's tmp file and render frames change all the time and never add or
  // remove a job folder
  const noisy = (file) => /(stream\.jsonl|spend\.jsonl|\.lock|\.tmp)$|[\\/]runs[\\/]\d+[\\/]renders[\\/]/.test(file || "");
  const onChange = (event, file) => {
    if (noisy(file)) return;
    try { scan(); } catch { try { db.exec("ROLLBACK"); } catch {} }
  };
  // the listening server keeps the process alive; the watchers alone must not
  const watch = (dir, fn = onChange, opts = { recursive: true }) => {
    try { return fs.watch(dir, opts, fn).unref().on("error", () => {}); } catch { return null; }
  };
  const rootWatcher = watch(orgRoot);
  // the registry's folder, for edits to workspaces.json made by hand or by the plugin
  const registryWatcher = registryFile && fs.existsSync(path.dirname(registryFile)) &&
    watch(path.dirname(registryFile), (e, file) => { if (file === path.basename(registryFile)) onChange(e, file); }, {});
  // one watcher per registered output-engine/ folder (never the whole repo)
  let wsWatchers = new Map();
  function rewatch() {
    const want = new Set([...workspaces.values()].filter((w) => !w.missing)
      .map((w) => path.join(w.project, "output-engine")));
    for (const [dir, w] of wsWatchers) if (!want.has(dir)) { w?.close(); wsWatchers.delete(dir); }
    for (const dir of want) if (!wsWatchers.has(dir)) wsWatchers.set(dir, watch(dir));
  }

  scan();

  const decorate = (row) => {
    const w = workspaces.get(row.id);
    return w ? { ...row, workspace: true, project: w.project, ...w.missing && { missing: true } } : row;
  };
  const orgs = () => db.prepare("SELECT id, id AS name, path FROM orgs ORDER BY id").all().map(decorate)
    // a workspace's display name is its workspace.json name
    .map((o) => o.workspace ? { ...o, name: workspaceOf(o.project).name } : o);

  // Register a project folder: scaffold <project>/output-engine/ (never overwriting) and add it to
  // workspaces.json. Adding the same project again returns the same workspace.
  const addWorkspace = (project) => {
    if (!registryFile) throw fail(500, "this engine has no workspaces.json");
    if (typeof project !== "string" || !path.isAbsolute(project))
      throw fail(400, "path must be an absolute path to a project folder");
    project = path.resolve(project);
    if (!fs.statSync(project, { throwIfNoEntry: false })?.isDirectory())
      throw fail(400, `not a folder: ${project}`);
    const list = registered();
    const known = list.some((w) => path.resolve(w.path) === project);
    const { id, name, dir } = workspaceOf(project);
    if (!known) {
      if (fs.existsSync(path.join(orgRoot, id)) || workspaces.has(id))
        throw fail(409, `a workspace or org named "${id}" already exists`);
      for (const d of ["brand-kit", "cast", "projects"]) fs.mkdirSync(path.join(dir, d), { recursive: true });
      const meta = path.join(dir, "workspace.json");
      if (!fs.existsSync(meta)) fs.writeFileSync(meta, JSON.stringify({ name, slug: id,
        created: new Date().toISOString(), brand_sources: [] }, null, 2) + "\n");
      fs.mkdirSync(path.dirname(registryFile), { recursive: true });
      const tmp = `${registryFile}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify([...list, { path: project }], null, 2) + "\n");
      fs.renameSync(tmp, registryFile);
    }
    scan();
    return orgs().find((o) => o.id === id);
  };

  return {
    orgs,
    workspaces: orgs,
    addWorkspace,
    // null for an org that does not exist
    campaigns: (org) => db.prepare("SELECT 1 FROM orgs WHERE id = ?").get(org)
      ? db.prepare(`SELECT id, id AS name, path, org, org || '/' || id AS ref FROM campaigns
        WHERE org = ? ORDER BY id`).all(org)
      : null,
    org: (id) => db.prepare("SELECT * FROM orgs WHERE id = ?").get(id),
    campaign: (org, id) => db.prepare("SELECT * FROM campaigns WHERE org = ? AND id = ?").get(org, id),
    job: (id) => db.prepare("SELECT * FROM jobs WHERE id = ?").get(id),
    allJobs: () => db.prepare("SELECT * FROM jobs").all(),
    jobs: (org, campaign) => db.prepare("SELECT * FROM jobs WHERE org = ? AND campaign = ? ORDER BY id")
      .all(org, campaign),
    // the engine's own writes rescan at once instead of waiting for fs.watch
    rescan: scan,
    close: () => {
      rootWatcher?.close(); registryWatcher?.close?.();
      for (const w of wsWatchers.values()) w?.close();
      db.close();
    },
  };
}
