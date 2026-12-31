#!/usr/bin/env node
// A stand-in for Blender in tests, called the way the engine calls the real one:
//   blender -b --factory-startup --python-exit-code 1 [scene.blend] --python <script> -- <render_dir> [tmp]
// build_scene.py writes scene.blend; render.py writes the request's frames as small 16-bit RGBA PNGs
// (rows cycle through all five PNG filters) plus a shadow pass, progress.json and result.json. The
// product's model file holds the mode: ok, crash-once / black-once (only the run's first render,
// renders/1), crash-later (every render after the first), crash, crash-back (every back-angle render), black, clear (fully transparent),
// rgb (no alpha), big (512x512 frames), signal (killed by SIGSEGV), build-crash, or gate (writes
// blender.pid, then waits for a "go" file in the render folder).
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

const argv = process.argv.slice(2);
const script = path.basename(argv[argv.indexOf("--python") + 1]);
const dir = argv[argv.indexOf("--") + 1];
const req = JSON.parse(fs.readFileSync(path.join(dir, "request.json"), "utf8"));
const mode = fs.readFileSync(req.model, "utf8");
const first = path.basename(dir) === "1";
const crash = (msg) => { console.error(msg); process.exit(1); };

console.log(`fake blender: ${script} in ${dir}`);
fs.writeFileSync(path.join(dir, "blender-env.json"), JSON.stringify(Object.keys(process.env)));
if (script === "build_scene.py") {
  if (mode === "build-crash") crash("build blew up");
  fs.writeFileSync(path.join(dir, req.blend), "fake blend");
  process.exit(0);
}
if (mode === "crash" || mode === "crash-once" && first) crash("render blew up");
if (mode === "crash-back" && req.angle === "back") crash("back render blew up");
if (mode === "crash-later" && !first) crash("render blew up again");
if (mode === "signal") process.kill(process.pid, "SIGSEGV");
if (mode === "gate") {
  fs.writeFileSync(path.join(dir, "blender.pid"), String(process.pid));
  while (!fs.existsSync(path.join(dir, "go"))) await new Promise((r) => setTimeout(r, 20));
}

const crc = (buf) => {
  let c = ~0;
  for (const b of buf) { c ^= b; for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1; }
  return ~c >>> 0;
};
const chunk = (type, data) => {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, "ascii");
  data.copy(out, 8);
  out.writeUInt32BE(crc(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
};
// a size x size PNG, 16 bits a channel, with a diagonal ramp so the filters have work to do
const png = (size, value, channels, alpha = 65535) => {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 16;
  ihdr[9] = channels === 4 ? 6 : 2;
  const bpp = channels * 2, stride = size * bpp, raw = Buffer.alloc(stride * size);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) for (let c = 0; c < channels; c++)
    raw.writeUInt16BE(c === 3 ? alpha : value && Math.min(65535, value + (x + y) * 37 % 4096),
      (y * size + x) * bpp + c * 2);
  const rows = [];
  for (let y = 0; y < size; y++) {
    const f = y % 5, row = Buffer.alloc(stride + 1);
    row[0] = f;
    for (let x = 0; x < stride; x++) {
      const at = (yy, xx) => (yy < 0 || xx < 0 ? 0 : raw[yy * stride + xx]);
      const a = at(y, x - bpp), b = at(y - 1, x), c = at(y - 1, x - bpp);
      const q = a + b - c, pa = Math.abs(q - a), pb = Math.abs(q - b), pc = Math.abs(q - c);
      const p = [0, a, b, (a + b) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? b : c][f];
      row[x + 1] = (raw[y * stride + x] - p) & 255;
    }
    rows.push(row);
  }
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(Buffer.concat(rows))), chunk("IEND", Buffer.alloc(0))]);
};
const black = mode === "black" || mode === "black-once" && first;
const size = mode === "big" ? 512 : 4;
const frame = png(size, black ? 0 : 30000, mode === "rgb" ? 3 : 4, mode === "clear" ? 0 : 65535);
const shadow = png(size, 60000, 3);
const [from, to] = req.frames;
const files = [];
for (const d of ["frames", "shadow"]) fs.mkdirSync(path.join(dir, d), { recursive: true });
for (let f = from; f <= to; f++) {
  const name = `frame_${String(f).padStart(4, "0")}.png`;
  fs.writeFileSync(path.join(dir, "frames", name), frame);
  fs.writeFileSync(path.join(dir, "shadow", name), shadow);
  files.push(`frames/${name}`, `shadow/${name}`);
}
const n = to - from + 1;
fs.writeFileSync(path.join(dir, "progress.json"), JSON.stringify({ state: "rendering", frame: n, of: n }));
fs.writeFileSync(path.join(dir, "result.json"), JSON.stringify({ status: "ok", frames_written: n,
  frames_expected: n, device: "FAKE", files: files.sort().map((name) => ({ name,
    bytes: fs.statSync(path.join(dir, name)).size })) }));
