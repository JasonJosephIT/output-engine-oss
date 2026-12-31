import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { serve, deadUrl, project, keysFile, run, SKILLS } from './_helpers.mjs';

const SCRIPT = 'hook-extractor/scripts/hooks.mjs';
const { snap } = await import(path.join(SKILLS, SCRIPT));
const KEY = 'xi-live-SECRET-0123456789';
const KEYS = keysFile(`ELEVENLABS_API_KEY=${KEY}\n`);

const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0;
let fixture = null;
if (hasFfmpeg) {
  fixture = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'oe-hooks-fx-')), 'Demo Clip.mp4');
  const r = spawnSync('ffmpeg', ['-nostdin', '-y', '-f', 'lavfi', '-i', 'testsrc=size=640x360:rate=25:duration=4',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=4', '-shortest', '-c:v', 'libx264', '-c:a', 'aac', fixture]);
  assert.equal(r.status, 0, String(r.stderr));
}

const WORDS = [
  { text: 'Hello', start: 0.0, end: 0.4 },
  { text: 'there.', start: 0.5, end: 0.9 },
  { text: 'This', start: 1.5, end: 1.7 },
  { text: 'is', start: 1.75, end: 1.85 },
  { text: 'great.', start: 1.9, end: 2.3 },
  { text: 'And', start: 3.0, end: 3.2 },
  { text: 'more', start: 3.25, end: 3.5 },
];

test('snap moves mid-word times out to word edges, pad clamped by neighbours', () => {
  assert.deepEqual(snap(WORDS, 1.6, 2.0), {
    start: 1.42, end: 2.38, duration: 0.96, text: 'This is great.', first_word: 1.5, last_word: 2.3, complete_sentence: true,
  });
  const tight = snap(WORDS, 1.8, 1.8);
  assert.equal(tight.start, 1.7); // previous word ends at 1.7, so the pad stops there
  assert.equal(tight.end, 1.9); // next word starts at 1.9
  assert.equal(tight.text, 'is');
  assert.equal(snap(WORDS, 0, 0.9).start, 0);
});

test('snap complete_sentence: whole sentence, mid-sentence start, no final punctuation', () => {
  assert.equal(snap(WORDS, 0, 0.9).complete_sentence, true); // first word of the file
  assert.equal(snap(WORDS, 1.6, 2.0).complete_sentence, true);
  assert.equal(snap(WORDS, 1.8, 2.2).complete_sentence, false);
  assert.equal(snap(WORDS, 3.1, 3.4).complete_sentence, false);
  assert.equal(snap([{ text: 'Go!"', start: 0, end: 1 }], 0, 1).complete_sentence, true);
});

test('snap throws when no words are in range', () => {
  assert.throws(() => snap(WORDS, 2.5, 2.9), /no words between 2.5 and 2.9/);
  assert.throws(() => snap(WORDS, 10, 11), /no words between 10 and 11/);
});

test('transcribe sends the audio to ElevenLabs and writes words.json and transcript.md', { skip: !hasFfmpeg }, async () => {
  const s = await serve(({ method, url }) => {
    if (method !== 'POST' || url !== '/v1/speech-to-text') return undefined;
    return {
      language_code: 'eng', language_probability: 0.98, text: 'Hello there. This is great. And more',
      words: [
        { text: 'Hello', start: 0, end: 0.4, type: 'word' },
        { text: ' ', start: 0.4, end: 0.5, type: 'spacing' },
        { text: 'there.', start: 0.5, end: 0.9, type: 'word' },
        { text: '(laughs)', start: 0.9, end: 1.4, type: 'audio_event' },
        { text: 'This', start: 1.5, end: 1.7 },
        { text: 'is', start: 1.75, end: 1.85, type: 'word' },
        { text: 'great', start: 1.9, end: 2.3, type: 'word' },
        { text: 'And', start: 3.1, end: 3.2, type: 'word' },
        { text: 'more', start: 3.25, end: 3.5, type: 'word', speaker_id: 's0', logprob: -0.1 },
      ],
    };
  });
  const dir = project();
  const r = await run(SCRIPT, ['transcribe', '--video', fixture], { cwd: dir, env: { OE_KEYS_FILE: KEYS, OE_ELEVENLABS_URL: s.url } });
  await s.close();
  assert.equal(r.code, 0, r.stderr);

  assert.equal(s.calls.length, 1);
  const req = s.calls[0];
  assert.equal(req.headers['xi-api-key'], KEY);
  assert.match(req.headers['content-type'], /^multipart\/form-data; boundary=/);
  assert.match(req.text, /name="model_id"\r\n\r\nscribe_v1\r\n/);
  assert.match(req.text, /name="timestamps_granularity"\r\n\r\nword\r\n/);
  assert.match(req.text, /name="tag_audio_events"\r\n\r\nfalse\r\n/);
  assert.match(req.text, /name="file"; filename="audio.mp3"\r\nContent-Type: audio\/mpeg/);
  assert.ok(!req.text.includes('name="language_code"'));

  const out = path.join(fs.realpathSync(dir), 'generated', 'hooks', 'demo-clip');
  assert.equal(fs.realpathSync(r.json.words_file), path.join(out, 'words.json'));
  assert.equal(fs.realpathSync(r.json.transcript_file), path.join(out, 'transcript.md'));
  assert.equal(r.json.words, 7);
  assert.equal(r.json.duration, 3.5);
  assert.equal(r.json.language, 'eng');

  const doc = JSON.parse(fs.readFileSync(path.join(out, 'words.json'), 'utf8'));
  assert.equal(doc.source, path.resolve(fixture));
  assert.equal(doc.model, 'scribe_v1');
  assert.equal(doc.language, 'eng');
  assert.ok(!Number.isNaN(Date.parse(doc.created)));
  assert.deepEqual(doc.words.map((w) => w.text), ['Hello', 'there.', 'This', 'is', 'great', 'And', 'more']);
  assert.deepEqual(doc.words[6], { text: 'more', start: 3.25, end: 3.5 });

  const md = fs.readFileSync(path.join(out, 'transcript.md'), 'utf8');
  assert.match(md, /^# Transcript: Demo Clip\.mp4\n/);
  assert.match(md, /^- \[0\.00–0\.90\] Hello there\.$/m);
  assert.match(md, /^- \[1\.50–2\.30\] This is great$/m); // ends before a 0.8 s gap
  assert.match(md, /^- \[3\.10–3\.50\] And more$/m);

  for (const text of [r.stdout, r.stderr, fs.readFileSync(path.join(out, 'words.json'), 'utf8'), md]) {
    assert.ok(!text.includes(KEY));
  }
});

test('transcribe without a key fails and names ELEVENLABS_API_KEY', async () => {
  const dir = project();
  const video = path.join(dir, 'clip.mp4');
  fs.writeFileSync(video, 'not really a video');
  const r = await run(SCRIPT, ['transcribe', '--video', video], { cwd: dir, env: { OE_ELEVENLABS_URL: await deadUrl() } });
  assert.equal(r.code, 1);
  assert.match(r.stderr, /ELEVENLABS_API_KEY is not set in /);
});

test('transcribe with ElevenLabs unreachable exits 2', { skip: !hasFfmpeg }, async () => {
  const r = await run(SCRIPT, ['transcribe', '--video', fixture], { cwd: project(), env: { OE_KEYS_FILE: KEYS, OE_ELEVENLABS_URL: await deadUrl() } });
  assert.equal(r.code, 2);
  assert.equal(r.stderr.trim().split('\n').length, 1);
  assert.match(r.stderr, /^ElevenLabs is not reachable/);
  assert.ok(!r.stderr.includes(KEY));
});

test('cut --vertical --words makes a 1080x1920 clip on word boundaries with a sidecar', { skip: !hasFfmpeg }, async () => {
  const dir = project();
  const wordsFile = path.join(dir, 'words.json');
  const words = [
    { text: 'Hi.', start: 0.5, end: 1.0 },
    { text: 'Look', start: 1.3, end: 1.6 },
    { text: 'here.', start: 1.7, end: 2.2 },
    { text: 'Next', start: 2.8, end: 3.2 },
  ];
  fs.writeFileSync(wordsFile, JSON.stringify({ words }));
  const r = await run(SCRIPT, ['cut', '--video', fixture, '--start', '1.4', '--end', '2.0', '--words', wordsFile, '--vertical', '--name', 'look', '--record', 'records/02-social.v1.md'], { cwd: dir });
  assert.equal(r.code, 0, r.stderr);
  const snapped = snap(words, 1.4, 2.0);
  assert.equal(r.json.start, snapped.start);
  assert.equal(r.json.end, snapped.end);
  assert.equal(r.json.text, 'Look here.');
  assert.equal(r.json.vertical, true);
  assert.equal(path.dirname(fs.realpathSync(r.json.file)), path.join(fs.realpathSync(dir), 'generated', 'hooks', 'demo-clip'));
  assert.match(path.basename(r.json.file), /^\d{8}-\d{6}-look\.mp4$/);

  const probe = spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height:format=duration', '-of', 'json', r.json.file]);
  const info = JSON.parse(String(probe.stdout));
  assert.equal(info.streams[0].width, 1080);
  assert.equal(info.streams[0].height, 1920);
  assert.ok(Math.abs(Number(info.format.duration) - snapped.duration) <= 0.15, info.format.duration);

  const side = JSON.parse(fs.readFileSync(r.json.sidecar, 'utf8'));
  assert.equal(side.tool, 'ffmpeg');
  assert.equal(side.source_ids.vertical, true);
  assert.equal(side.source_ids.text, 'Look here.');
  assert.equal(side.engine_record, 'records/02-social.v1.md');
  assert.deepEqual(side.inputs, [path.resolve(fixture)]);
});

test('cut with --end not after --start fails', async () => {
  const dir = project();
  const r = await run(SCRIPT, ['cut', '--video', fixture || path.join(dir, 'engine.json'), '--start', '2', '--end', '2'], { cwd: dir });
  assert.equal(r.code, 1);
  assert.equal(r.stderr.trim().split('\n').length, 1);
});
