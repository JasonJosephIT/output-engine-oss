import { test } from "node:test";
import assert from "node:assert";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { extractText, MAX_TEXT_CHARS } from "../extract.js";

const SENTENCE = "Hello extraction world, MARKER-7731 is in this sentence.";

// every fixture lives in one temp dir that goes away with the test
function fixtures(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "output-extract-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return [(name, bytes) => {
    const p = path.join(dir, name);
    fs.writeFileSync(p, bytes);
    return p;
  }, dir];
}

test("a text extension is read as UTF-8", (t) => {
  const [write] = fixtures(t);
  assert.deepEqual(
    extractText(write("notes.md", "# Title\n\nbody text"), "notes.md"),
    { text: "# Title\n\nbody text", method: "utf8" },
  );
  assert.deepEqual(
    extractText(write("data.json", '{"a":1,"b":"two"}'), "data.json"),
    { text: '{"a":1,"b":"two"}', method: "utf8" },
  );
});

test("a NUL byte means the bytes are not text, whatever the extension says", (t) => {
  const [write] = fixtures(t);
  const p = write("trap.txt", Buffer.from([0x68, 0x69, 0x00, 0x74, 0x68, 0x65, 0x72, 0x65]));
  assert.deepEqual(extractText(p, "trap.txt"), { text: null, method: "none" });
});

test("an unknown extension is not extracted", (t) => {
  const [write] = fixtures(t);
  assert.deepEqual(
    extractText(write("blob.bin", Buffer.from("plain enough, but .bin")), "blob.bin"),
    { text: null, method: "none" },
  );
});

test("text longer than the cap is truncated with a marker", (t) => {
  const [write] = fixtures(t);
  const original = "x".repeat(MAX_TEXT_CHARS + 500);
  const { text, method } = extractText(write("big.txt", original), "big.txt");
  assert.equal(method, "utf8");
  assert.ok(text.includes("[truncated:"), "truncation marker missing");
  assert.equal(text.slice(0, MAX_TEXT_CHARS), original.slice(0, MAX_TEXT_CHARS));
  assert.ok(text.includes(String(MAX_TEXT_CHARS + 500)), "the original length must be reported");
  assert.ok(text.length <= MAX_TEXT_CHARS + 80, `kept ${text.length} chars`);
});

test("textutil extracts a .docx on macOS", (t) => {
  if (process.platform !== "darwin") return t.skip("textutil is macOS only");
  const [write, dir] = fixtures(t);
  const txt = write("source.txt", SENTENCE);
  const docx = path.join(dir, "source.docx");
  const made = spawnSync("textutil", ["-convert", "docx", txt, "-output", docx], { encoding: "utf8" });
  if (made.error || made.status !== 0 || !fs.existsSync(docx)) return t.skip("textutil could not build the fixture");

  const { text, method } = extractText(docx, "source.docx");
  assert.equal(method, "textutil");
  assert.ok(text.includes(SENTENCE), `docx text was ${JSON.stringify(text)}`);
});

test("PDFKit extracts a .pdf on macOS", (t) => {
  if (process.platform !== "darwin") return t.skip("the PDFKit path is macOS only");
  const [write, dir] = fixtures(t);
  const txt = write("source.txt", SENTENCE + "\n");
  const pdf = path.join(dir, "source.pdf");
  const made = spawnSync("cupsfilter", [txt], { encoding: "buffer", maxBuffer: 50 * 1024 * 1024 });
  if (made.error || made.status !== 0 || !made.stdout?.length) return t.skip("cupsfilter is unavailable");
  fs.writeFileSync(pdf, made.stdout);

  const { text, method } = extractText(pdf, "source.pdf");
  assert.equal(method, "pdfkit");
  assert.ok(text.includes(SENTENCE), `pdf text was ${JSON.stringify(text)}`);
});

test("a pdf that cannot be read is not text", (t) => {
  const [write] = fixtures(t);
  assert.deepEqual(
    extractText(write("broken.pdf", "not really a pdf"), "broken.pdf"),
    { text: null, method: "none" },
  );
});
