#!/usr/bin/env node
// Hook extractor: transcribes footage with ElevenLabs Scribe (word timestamps), snaps cut points to
// word boundaries, and cuts clips with ffmpeg (optionally centre-cropped to 9:16).
// Everything lands in generated/hooks/<source-slug>/. Prints JSON on stdout; one-line error on stderr.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import {
  main, fail, print, request, findEngine, loadKeys, stamp, slugify, uniquePath, writeSidecar,
} from '../../../lib/common.mjs';

const USAGE = 'usage: hooks.mjs transcribe --video <file> [--model scribe_v1] [--language <code>] | '
  + 'snap --words <words.json> --start <s> --end <s> [--pad 0.08] | '
  + 'cut --video <file> --start <s> --end <s> [--words <words.json>] [--pad 0.08] [--vertical] [--name <slug>] [--record <path>]';

const ENDS = /[.!?]["'”’)\]]*$/;
const r3 = (n) => Math.round(n * 1000) / 1000;

// Widen [start, end] to whole words; the cut sits in the silence between words, never inside one.
export function snap(words, start, end, pad = 0.08) {
  const i = words.findIndex((w) => w.end > start);
  const j = words.findLastIndex((w) => w.start < end);
  if (i < 0 || j < 0 || i > j) throw new Error(`no words between ${start} and ${end}`);
  const first = words[i];
  const last = words[j];
  const prev = words[i - 1];
  const next = words[j + 1];
  const s = r3(Math.max(prev ? prev.end : 0, first.start - pad));
  const e = r3(Math.min(next ? next.start : last.end + pad, last.end + pad));
  return {
    start: s, end: e, duration: r3(e - s),
    text: words.slice(i, j + 1).map((w) => w.text).join(' '),
    first_word: first.start, last_word: last.end,
    complete_sentence: ENDS.test(last.text) && (!prev || ENDS.test(prev.text)),
  };
}

// Runs ffmpeg with an argument array; a non-zero exit becomes ffmpeg's last stderr line.
function ffmpeg(args) {
  const r = spawnSync('ffmpeg', ['-nostdin', '-y', ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.error?.code === 'ENOENT') throw new Error('ffmpeg not found; install it (brew install ffmpeg)');
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(`ffmpeg failed: ${String(r.stderr).trim().split(/\r?\n|\r/).pop()}`);
}

function cli() {
  let args;
  try {
    args = parseArgs({
      allowPositionals: true,
      options: {
        video: { type: 'string' }, model: { type: 'string' }, language: { type: 'string' },
        words: { type: 'string' }, start: { type: 'string' }, end: { type: 'string' }, pad: { type: 'string' },
        vertical: { type: 'boolean' }, name: { type: 'string' }, record: { type: 'string' },
      },
    });
  } catch (e) { fail(`${e.message}. ${USAGE}`); }
  const { values: o, positionals: [cmd] } = args;

  const eng = findEngine();
  const num = (k, dflt) => {
    if (o[k] === undefined && dflt !== undefined) return dflt;
    const n = Number(o[k]);
    if (o[k] === undefined || o[k] === '' || !Number.isFinite(n)) fail(`--${k} must be a number. ${USAGE}`);
    return n;
  };
  const video = () => {
    if (!o.video) fail(USAGE);
    const v = path.resolve(o.video);
    if (!fs.existsSync(v)) fail(`video not found: ${v}`);
    return v;
  };
  const outDir = (v) => path.join(eng.root, 'generated', 'hooks', slugify(path.basename(v, path.extname(v))));
  const readWords = (file) => {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')).words || []; }
    catch (e) { fail(`cannot read words JSON ${file}: ${e.message}`); }
  };

  const commands = {
    async transcribe() {
      const v = video();
      const { file: keysFile, keys } = loadKeys(eng.cfg);
      const key = keys.ELEVENLABS_API_KEY;
      if (!key) fail(`ELEVENLABS_API_KEY is not set in ${keysFile}`);
      const model = o.model || 'scribe_v1';
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'oe-hooks-'));
      let res;
      try {
        const mp3 = path.join(tmp, 'audio.mp3');
        ffmpeg(['-i', v, '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'libmp3lame', '-b:a', '64k', mp3]);
        const form = new FormData();
        form.append('model_id', model);
        form.append('timestamps_granularity', 'word');
        form.append('tag_audio_events', 'false');
        if (o.language) form.append('language_code', o.language);
        form.append('file', new Blob([fs.readFileSync(mp3)], { type: 'audio/mpeg' }), 'audio.mp3');
        res = await request(process.env.OE_ELEVENLABS_URL || 'https://api.elevenlabs.io', '/v1/speech-to-text', {
          method: 'POST', headers: { 'xi-api-key': key }, body: form, timeoutMs: 600_000,
        });
      } finally { fs.rmSync(tmp, { recursive: true, force: true }); }

      const words = (res.words || []).filter((w) => !w.type || w.type === 'word')
        .map((w) => ({ text: w.text, start: Number(w.start), end: Number(w.end) }));
      const dir = outDir(v);
      fs.mkdirSync(dir, { recursive: true });
      const language = res.language_code ?? null;
      const wordsFile = path.join(dir, 'words.json');
      fs.writeFileSync(wordsFile, JSON.stringify({ source: v, model, language, created: new Date().toISOString(), words }, null, 2) + '\n');

      const lines = [];
      let from = 0;
      words.forEach((w, k) => {
        const nxt = words[k + 1];
        if (nxt && !ENDS.test(w.text) && r3(nxt.start - w.end) < 0.8) return;
        const part = words.slice(from, k + 1);
        lines.push(`- [${part[0].start.toFixed(2)}–${w.end.toFixed(2)}] ${part.map((x) => x.text).join(' ')}`);
        from = k + 1;
      });
      const transcriptFile = path.join(dir, 'transcript.md');
      fs.writeFileSync(transcriptFile, `# Transcript: ${path.basename(v)}\n\n${lines.join('\n')}\n`);
      print({ words_file: wordsFile, transcript_file: transcriptFile, words: words.length, duration: words.at(-1)?.end ?? 0, language });
    },

    async snap() {
      if (!o.words) fail(USAGE);
      print(snap(readWords(o.words), num('start'), num('end'), num('pad', 0.08)));
    },

    async cut() {
      const v = video();
      let start = num('start');
      let end = num('end');
      if (end <= start || start < 0) fail(`--end must be after --start and --start must be >= 0. ${USAGE}`);
      let text = null;
      if (o.words) ({ start, end, text } = snap(readWords(o.words), start, end, num('pad', 0.08)));
      const duration = r3(end - start);
      const file = uniquePath(outDir(v), `${stamp()}-${o.name ? slugify(o.name) : 'hook'}`, 'mp4');
      const vf = o.vertical ? ['-vf', "crop='min(iw,ih*9/16)':'min(ih,iw*16/9)',scale=1080:1920,setsar=1"] : [];
      try {
        ffmpeg(['-ss', String(start), '-i', v, '-t', String(duration), ...vf, '-c:v', 'libx264', '-preset', 'veryfast',
          '-crf', '18', '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart', file]);
      } catch (e) { fs.rmSync(file, { force: true }); throw e; }
      const sidecar = writeSidecar(file, {
        tool: 'ffmpeg', inputs: [v], prompt: null,
        source_ids: { start, end, text, vertical: !!o.vertical }, engine_record: o.record ?? null,
      });
      print({ file, sidecar, start, end, duration, text, vertical: !!o.vertical });
    },
  };

  if (!commands[cmd]) fail(USAGE);
  main(commands[cmd], 'ElevenLabs', 'Check the network connection and retry.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) cli();
