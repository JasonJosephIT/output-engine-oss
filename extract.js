import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

// A prompt is not a file dump: one long upload must not crowd out the brief and the records.
export const MAX_TEXT_CHARS = 100_000;

const UTF8_EXT = [".txt", ".md", ".markdown", ".csv", ".tsv", ".json", ".yaml", ".yml", ".xml",
  ".srt", ".vtt", ".log"];
const TEXTUTIL_EXT = [".docx", ".doc", ".rtf", ".odt", ".html", ".htm", ".webarchive"];

// PDFKit via JXA: the path travels as argv[0], so a filename can never become a command.
const PDF_SCRIPT = `function run(argv){ ObjC.import('Quartz'); const d = $.PDFDocument.alloc.initWithURL($.NSURL.fileURLWithPath(argv[0])); return d.isNil() ? '' : d.string.js }`;

const NONE = { text: null, method: "none" };

// Trust boundary: an argument array, never a shell string. A hung or enormous converter is
// cut off rather than allowed to take the server with it.
const run = (cmd, args) => {
  const r = spawnSync(cmd, args, { encoding: "utf8", timeout: 30_000, maxBuffer: 50 * 1024 * 1024 });
  return r.error || r.status !== 0 ? "" : r.stdout || "";
};

export function extractText(absPath, filename) {
  const ext = path.extname(filename).toLowerCase();
  let text, method;
  if (UTF8_EXT.includes(ext)) {
    const buf = fs.readFileSync(absPath);
    // ponytail: a NUL in the first 8 KB is binary enough — no charset detection
    if (buf.subarray(0, 8192).includes(0)) return NONE;
    [text, method] = [buf.toString("utf8"), "utf8"];
  } else if (ext === ".pdf") {
    [text, method] = process.platform === "darwin"
      ? [run("osascript", ["-l", "JavaScript", "-e", PDF_SCRIPT, absPath]), "pdfkit"]
      : [run("pdftotext", ["-layout", absPath, "-"]), "pdftotext"];
  } else if (TEXTUTIL_EXT.includes(ext) && process.platform === "darwin") {
    [text, method] = [run("textutil", ["-convert", "txt", "-stdout", absPath]), "textutil"];
  } else return NONE;

  text = text.trim();
  if (!text) return NONE;
  const chars = text.length;
  if (chars > MAX_TEXT_CHARS)
    text = text.slice(0, MAX_TEXT_CHARS) + `\n[truncated: kept ${MAX_TEXT_CHARS} of ${chars} chars]`;
  return { text, method };
}
