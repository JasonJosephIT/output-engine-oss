import { test } from "node:test";
import assert from "node:assert";
import http from "node:http";
import { detect, summarize } from "../hive.js";

// One Hive frame: the named classes with their scores, and the extra fields a real frame carries.
const frame = (i, classes) => ({
  extra: [{ name: "frame_index", value: i }, { name: "timestamp", value: i }],
  classes: Object.entries(classes).map(([c, value]) => ({ class: c, value })),
});
const reply = (...frames) => ({ task_id: "t", model: "m", version: "1", output: frames });

test("summarize takes the max over frames and the likely source of the most AI-generated frame", () => {
  const s = summarize(reply(
    frame(0, { ai_generated: 0.3, not_ai_generated: 0.7, midjourney: 0.2, none: 0.7, deepfake: 0.1 }),
    frame(1, { ai_generated: 0.95, not_ai_generated: 0.05, flux: 0.98, sora: 0.01, none: 0.01,
      inconclusive: 0.01, deepfake: 0.2 }),
    frame(2, { ai_generated: 0.6, not_ai_generated: 0.4, sora: 0.99, deepfake: 0 }),
  ));
  assert.equal(s.frames, 3);
  assert.equal(s.ai_generated, 0.95);
  assert.equal(s.deepfake, 0.2);
  assert.equal(s.ai_generated_audio, null, "an absent class is null");
  assert.deepEqual(s.likely_source, { name: "flux", score: 0.98 },
    "the source comes from the frame with the highest ai_generated, not the highest source anywhere");
  assert.deepEqual(s.flags, ["ai_generated"]);
  assert.ok(!Number.isNaN(Date.parse(s.at)));
});

test("summarize reports no likely source below 0.5 and flags nothing below the thresholds", () => {
  const s = summarize(reply(frame(0, { ai_generated: 0.49, not_ai_generated: 0.51, flux: 0.9,
    deepfake: 0.89, ai_generated_audio: 0.89, not_ai_generated_audio: 0.11 })));
  assert.equal(s.likely_source, null);
  assert.equal(s.ai_generated_audio, 0.89);
  assert.deepEqual(s.flags, []);
});

test("summarize flags deepfake at 0.9 on one frame and ai_generated_audio at 0.9", () => {
  const s = summarize(reply(frame(0, { ai_generated: 0.1, deepfake: 0.9, ai_generated_audio: 0.9 })));
  assert.deepEqual(s.flags, ["deepfake", "ai_generated_audio"]);
});

test("summarize flags a video deepfake at 0.5 on two consecutive frames", () => {
  // 100 frames, so two hits are 2%: only the consecutive rule can flag them
  const scores = Array(100).fill(0);
  scores[10] = 0.5; scores[11] = 0.6;
  const video = (s) => summarize(reply(...s.map((d, i) => frame(i, { ai_generated: 0, deepfake: d }))));
  assert.deepEqual(video(scores).flags, ["deepfake"], "two consecutive frames at 0.5");
  const apart = Array(100).fill(0);
  apart[10] = 0.6; apart[20] = 0.6;
  assert.deepEqual(video(apart).flags, [], "two separate frames of a hundred are neither rule");
});

test("summarize flags a video deepfake at 0.5 on at least 5% of frames", () => {
  const video = (s) => summarize(reply(...s.map((d, i) => frame(i, { ai_generated: 0, deepfake: d }))));
  const five = Array(100).fill(0);
  for (const i of [0, 20, 40, 60, 80]) five[i] = 0.7; // none consecutive, 5 of 100
  assert.deepEqual(video(five).flags, ["deepfake"]);
  const four = Array(100).fill(0);
  for (const i of [0, 20, 40, 60]) four[i] = 0.7;
  assert.deepEqual(video(four).flags, [], "4% is under the rule");
});

// A Hive-shaped fake: records every request, replies with `body` and `status`.
async function fakeHive(t, { status = 200, body = reply(frame(0, { ai_generated: 0.2 })) } = {}) {
  const seen = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      seen.push({ method: req.method, url: req.url, auth: req.headers.authorization,
        type: req.headers["content-type"], body: JSON.parse(Buffer.concat(chunks).toString() || "{}") });
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => new Promise((r) => server.close(r)));
  return { seen, base: `http://127.0.0.1:${server.address().port}` };
}

test("detect posts the media as base64 with a Bearer key and returns Hive's reply", async (t) => {
  const hive = await fakeHive(t);
  const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 3]);
  const out = await detect({ apiKey: "hive-key-0001", baseUrl: hive.base,
    input: { media_base64: bytes.toString("base64") } });
  assert.equal(out.output[0].classes[0].value, 0.2);
  assert.equal(hive.seen.length, 1);
  assert.equal(hive.seen[0].method, "POST");
  assert.equal(hive.seen[0].url, "/api/v3/hive/ai-generated-and-deepfake-content-detection");
  assert.equal(hive.seen[0].auth, "Bearer hive-key-0001");
  assert.equal(hive.seen[0].type, "application/json");
  assert.deepEqual(hive.seen[0].body, { input: [{ media_base64: bytes.toString("base64") }] });
});

test("detect throws hive <status> with the key redacted on a 4xx", async (t) => {
  const KEY = "hive-key-SECRET";
  const hive = await fakeHive(t, { status: 403, body: { message: `key ${KEY} is a V2 key` } });
  await assert.rejects(
    () => detect({ apiKey: KEY, baseUrl: hive.base, input: { media_base64: "AA==" } }),
    (e) => {
      assert.match(e.message, /^hive 403: /);
      assert.ok(!e.message.includes(KEY), "the error leaked the key");
      assert.ok(e.message.includes("[redacted]"));
      return true;
    });
});

test("detect redacts the key from an error fetch throws before the request", async () => {
  const KEY = "hive-key-\nSECRET"; // fetch rejects the header and names its value in the message
  await assert.rejects(
    () => detect({ apiKey: KEY, baseUrl: "http://127.0.0.1:1", input: { media_base64: "AA==" } }),
    (e) => {
      assert.ok(!e.message.includes(KEY), "the error leaked the key");
      assert.ok(e.message.includes("[redacted]"));
      return true;
    });
});
