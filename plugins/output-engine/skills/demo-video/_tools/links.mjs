#!/usr/bin/env node
// links.mjs — checks that every relative Markdown link in the workspace resolves.
// Node 22+ built-ins only. Prints JSON; exit 1 when a link is broken.
//
//   node _tools/links.mjs [root]     (default: the skill folder, one level above _tools)
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(process.argv[2] || path.join(import.meta.dirname, ".."));
const mdFiles = [];
(function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules" || e.name.startsWith(".")) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p);
    else if (e.name.toLowerCase().endsWith(".md")) mdFiles.push(p);
  }
})(root);

const broken = [];
let total = 0;
for (const file of mdFiles) {
  const text = fs.readFileSync(file, "utf8");
  // skip fenced code blocks so example markup is not treated as real links
  const prose = text.replace(/```[\s\S]*?```/g, (m) => m.replace(/[^\n]/g, " "));
  const re = /\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
  let m;
  while ((m = re.exec(prose))) {
    const target = m[1].trim();
    if (!target || /^(https?:|mailto:|tel:|#)/i.test(target) || target.startsWith("<")) continue;
    total++;
    const clean = decodeURIComponent(target.split("#")[0]);
    if (!clean) continue;
    const dest = path.resolve(path.dirname(file), clean);
    if (!fs.existsSync(dest)) broken.push({ file: path.relative(root, file), link: target });
  }
}
const out = { ok: broken.length === 0, root, files: mdFiles.length, links: total, broken };
console.log(JSON.stringify(out, null, 2));
if (!out.ok) { console.error(`links.mjs: ${broken.length} broken link(s); first: ${broken[0].file} -> ${broken[0].link}`); process.exit(1); }
