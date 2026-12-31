import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";

// One slot per process, `default` as their fallback, `orchestrator` for the judgment model and
// `detection` for Hive's media detection in review — neither has a fallback: each is configured
// explicitly or it does not run.
export const KEY_SLOTS = ["default", "input", "social", "longform", "director", "producer",
  "strategy", "art", "safety", "camera", "continuity", "generative", "post", "review", "assets",
  "output", "orchestrator", "detection"];

const SCHEMA = `
CREATE TABLE IF NOT EXISTS keys (
  slot TEXT PRIMARY KEY,
  provider TEXT NOT NULL DEFAULT 'anthropic',
  api_key TEXT NOT NULL DEFAULT '',
  model TEXT NOT NULL DEFAULT '',
  base_url TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS campaigns (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  brief TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  hints TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS assets (
  id TEXT PRIMARY KEY,
  campaign_id TEXT NOT NULL REFERENCES campaigns(id),
  kind TEXT NOT NULL,
  process_id TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  filename TEXT NOT NULL,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  storage_path TEXT NOT NULL,
  created_at TEXT NOT NULL,
  text_chars INTEGER NOT NULL DEFAULT 0,
  text_method TEXT NOT NULL DEFAULT 'none',
  folder TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS mcp_servers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  command TEXT NOT NULL,
  url TEXT NOT NULL DEFAULT '',
  process_id TEXT NOT NULL DEFAULT '',
  args TEXT NOT NULL DEFAULT '[]',
  env TEXT NOT NULL DEFAULT '{}',
  enabled INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS runs (
  id TEXT PRIMARY KEY,
  campaign_id TEXT NOT NULL REFERENCES campaigns(id),
  process_id TEXT NOT NULL,
  status TEXT NOT NULL,
  output_asset_id TEXT,
  notes TEXT NOT NULL DEFAULT '',
  error TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  tool_log TEXT NOT NULL DEFAULT '[]',
  judgment TEXT NOT NULL DEFAULT ''
);
`;

export function openDb(dataDir) {
  fs.mkdirSync(path.join(dataDir, "assets"), { recursive: true });
  const db = new DatabaseSync(path.join(dataDir, "output.db"));
  db.exec(SCHEMA);
  // ponytail: idempotent ALTER instead of a migrations table
  for (const col of ["text_chars INTEGER NOT NULL DEFAULT 0", "text_method TEXT NOT NULL DEFAULT 'none'",
    "folder TEXT NOT NULL DEFAULT ''", "detection TEXT NOT NULL DEFAULT ''"])
    try { db.exec(`ALTER TABLE assets ADD COLUMN ${col}`); } catch { /* the column is already there */ }
  for (const col of ["tool_log TEXT NOT NULL DEFAULT '[]'", "judgment TEXT NOT NULL DEFAULT ''"])
    try { db.exec(`ALTER TABLE runs ADD COLUMN ${col}`); } catch { /* the column is already there */ }
  for (const col of ["hints TEXT NOT NULL DEFAULT ''"])
    try { db.exec(`ALTER TABLE campaigns ADD COLUMN ${col}`); } catch { /* the column is already there */ }
  for (const col of ["url TEXT NOT NULL DEFAULT ''", "process_id TEXT NOT NULL DEFAULT ''"])
    try { db.exec(`ALTER TABLE mcp_servers ADD COLUMN ${col}`); } catch { /* the column is already there */ }
  // the detection slot speaks one provider only, so its row starts out as that provider
  for (const slot of KEY_SLOTS) db.prepare("INSERT OR IGNORE INTO keys (slot, provider) VALUES (?, ?)")
    .run(slot, slot === "detection" ? "hive" : "anthropic");

  const count = (sql, ...args) => db.prepare(sql).get(...args).n;
  const pad = (n, width) => String(n).padStart(width, "0");

  // ponytail: count-based, single local process, no concurrency
  function nextId(prefix, campaignId) {
    if (prefix === "CMP") return "CMP-" + pad(count("SELECT COUNT(*) n FROM campaigns") + 1, 4);
    const n = prefix === "RUN"
      ? count("SELECT COUNT(*) n FROM runs WHERE campaign_id = ?", campaignId)
      : count("SELECT COUNT(*) n FROM assets WHERE campaign_id = ? AND kind = ?",
          campaignId, prefix === "AST" ? "upload" : "record");
    return `${campaignId}-${prefix}-` + pad(n + 1, 3);
  }

  return { db, nextId };
}
