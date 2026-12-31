import { test } from "node:test";
import assert from "node:assert";
import { spawnSync } from "node:child_process";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { openCloud } from "../cloud.js";
import { openGpu } from "../gpu.js";
import { openOrgIndex } from "../orgs.js";
import { createServer } from "../server.js";

const RENDER = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "render");

// A render dir as the pod sees it on the volume: a .blend (any bytes for a fake Blender) and request.json.
const renderDir = (t, request = {}) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "output-pod-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, "renders", "r1");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "scene.blend"), "");
  fs.writeFileSync(path.join(dir, "request.json"), JSON.stringify({ blend: "scene.blend", samples: 2,
    resolution: [32, 24], frames: [1, 1], timeout_s: 60, ...request }));
  return { root, dir };
};
// a shell script standing in for a binary
const script = (root, name, body) => {
  const f = path.join(root, name);
  fs.writeFileSync(f, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  return f;
};
const supervise = (dir, env) => spawnSync("python3", [path.join(RENDER, "render.py"), "--supervise",
  ...dir ? [dir] : []], { encoding: "utf8", timeout: 240_000, env: { PATH: process.env.PATH, ...env } });
// a fake runpodctl that logs each call's args and fails its first `fails` calls (all of them for -1)
const runpodctl = (root, fails) => {
  const bin = path.join(root, "bin"), log = path.join(root, "runpodctl.args");
  fs.mkdirSync(bin, { recursive: true });
  script(bin, "runpodctl", `echo "$@" >> ${JSON.stringify(log)}\n` +
    `[ ${fails} -ge 0 ] && [ "$(wc -l < ${JSON.stringify(log)})" -gt ${fails} ] || exit 1`);
  return { PATH: `${bin}:${process.env.PATH}`, calls: () => fs.readFileSync(log, "utf8").trim().split("\n") };
};
const RETRY = { OE_REMOVE_RETRY_S: "0.05", OE_REMOVE_GIVE_UP_S: "1" };
const resultOf = (dir) => JSON.parse(fs.readFileSync(path.join(dir, "result.json"), "utf8"));

test("the supervisor writes a failed result.json with blender.log and its tail when Blender fails", (t) => {
  const { root, dir } = renderDir(t);
  const blender = script(root, "blender", 'echo "Error: scene is broken"; exit 1');
  const r = supervise(dir, { BLENDER: blender });
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  const result = resultOf(dir);
  assert.strictEqual(result.status, "failed");
  assert.ok(result.log_tail.includes("Error: scene is broken"), result.log_tail);
  assert.ok(fs.readFileSync(path.join(dir, "blender.log"), "utf8").includes("scene is broken"));
  assert.deepStrictEqual(result.files.map((f) => f.name), ["blender.log"]);
  assert.ok(typeof result.elapsed === "number" && result.elapsed >= 0, String(result.elapsed));
  assert.strictEqual(result.pod_id, null);
});

test("on a pod the supervisor stops Blender at timeout_s, says timeout, and removes its own pod", (t) => {
  const { root, dir } = renderDir(t, { timeout_s: 1 });
  const blender = script(root, "blender", "echo rendering; exec sleep 30");
  const bin = path.join(root, "bin");
  fs.mkdirSync(bin);
  script(bin, "runpodctl", `echo "$@" > ${JSON.stringify(path.join(root, "runpodctl.args"))}`);
  const t0 = Date.now();
  const r = supervise(dir, { BLENDER: blender, RUNPOD_POD_ID: "pod-abc", PATH: `${bin}:${process.env.PATH}` });
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  assert.ok(Date.now() - t0 < 15_000);
  const result = resultOf(dir);
  assert.deepStrictEqual([result.status, result.pod_id], ["timeout", "pod-abc"]);
  assert.deepStrictEqual(result.log_tail, ["rendering"]);
  assert.strictEqual(fs.readFileSync(path.join(root, "runpodctl.args"), "utf8"), "remove pod pod-abc\n");
});

test("a request the supervisor can't read still ends in a failed result.json and a removed pod", (t) => {
  const { root, dir } = renderDir(t);
  fs.writeFileSync(path.join(dir, "request.json"), "{ not json");
  const bin = path.join(root, "bin");
  fs.mkdirSync(bin);
  script(bin, "runpodctl", `echo "$@" > ${JSON.stringify(path.join(root, "runpodctl.args"))}`);
  supervise(dir, { RUNPOD_POD_ID: "pod-abc", PATH: `${bin}:${process.env.PATH}` });
  assert.deepStrictEqual([resultOf(dir).status, resultOf(dir).pod_id], ["failed", "pod-abc"]);
  assert.strictEqual(fs.readFileSync(path.join(root, "runpodctl.args"), "utf8"), "remove pod pod-abc\n");
});

test("a failing self-delete is retried until runpodctl succeeds", (t) => {
  const { root, dir } = renderDir(t);
  const ctl = runpodctl(root, 2);
  const r = supervise(dir, { BLENDER: script(root, "blender", "exit 1"), RUNPOD_POD_ID: "pod-abc", PATH: ctl.PATH, ...RETRY });
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  assert.deepStrictEqual(ctl.calls(), ["remove pod pod-abc", "remove pod pod-abc", "remove pod pod-abc"]);
});

test("a restarted container whose render is done retries its removal instead of idling, and exits " +
  "non-zero when it never works; a missing runpodctl gives up the same way", (t) => {
  const { root, dir } = renderDir(t);
  fs.writeFileSync(path.join(dir, "result.json"), JSON.stringify({ status: "ok", pod_id: "pod-abc" }));
  const ctl = runpodctl(root, -1);
  const r = supervise(dir, { BLENDER: script(root, "blender", "exit 1"), RUNPOD_POD_ID: "pod-abc", PATH: ctl.PATH, ...RETRY });
  assert.strictEqual(r.status, 1, r.stdout + r.stderr);
  assert.ok(ctl.calls().length >= 2, ctl.calls());
  assert.ok(!fs.existsSync(path.join(dir, "blender.log")), "the render ran again");
  assert.deepStrictEqual(resultOf(dir), { status: "ok", pod_id: "pod-abc" });
  const missing = supervise(dir, { RUNPOD_POD_ID: "pod-abc", PATH: "/usr/bin:/bin", ...RETRY });
  assert.strictEqual(missing.status, 1);
  assert.ok(!missing.stderr.includes("Traceback"), missing.stderr);
});

test("--supervise with no render dir (the image's default command) removes its pod and exits 1", (t) => {
  const { root } = renderDir(t);
  const ctl = runpodctl(root, 0);
  const r = supervise(null, { RUNPOD_POD_ID: "pod-abc", PATH: ctl.PATH, ...RETRY });
  assert.strictEqual(r.status, 1);
  assert.deepStrictEqual(ctl.calls(), ["remove pod pod-abc"]);
});

// Real Blender: a 2 cm cube scene built the Mac's way, then rendered by the supervisor as a pod would.
// OE_SKIP_BLENDER=1 skips it without starting Blender.
const BLENDER = "/Applications/Blender.app/Contents/MacOS/Blender";
test("the supervisor renders a finished .blend through the shared frame loop and lists every file",
  { skip: (process.env.OE_SKIP_BLENDER || !fs.existsSync(BLENDER)) && "no Blender, or OE_SKIP_BLENDER set",
    timeout: 300_000 }, (t) => {
    const { root, dir } = renderDir(t);
    const cube = path.join(root, "cube.obj");
    fs.writeFileSync(cube, ["v 0 0 0", "v .02 0 0", "v .02 .02 0", "v 0 .02 0", "v 0 0 .02", "v .02 0 .02",
      "v .02 .02 .02", "v 0 .02 .02", "f 1 4 3 2", "f 5 6 7 8", "f 1 2 6 5", "f 2 3 7 6", "f 3 4 8 7",
      "f 4 1 5 8"].join("\n"));
    const presets = JSON.parse(fs.readFileSync(path.join(RENDER, "presets.json"), "utf8"));
    fs.writeFileSync(path.join(dir, "request.json"), JSON.stringify({ blend: "scene.blend", kind: "turntable",
      model: cube, angle: "three-quarter", resolution: [32, 24], samples: 2, frames: [1, 2], fps: 24,
      lights: [presets.find((p) => p.name === "studio-hdri").spec], timeout_s: 240 }));
    const built = spawnSync(BLENDER, ["-b", "--factory-startup", "--python-exit-code", "1", "--python",
      path.join(RENDER, "build_scene.py"), "--", dir], { encoding: "utf8", timeout: 240_000 });
    assert.strictEqual(built.status, 0, built.stdout + built.stderr);
    const r = supervise(dir, { BLENDER });
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    const result = resultOf(dir);
    assert.deepStrictEqual([result.status, result.frames_written, result.frames_expected, result.pod_id],
      ["ok", 2, 2, null]);
    assert.deepStrictEqual(result.files.map((f) => f.name), ["frames/frame_0001.png", "frames/frame_0002.png",
      "shadow/frame_0001.png", "shadow/frame_0002.png", "blender.log"]);
    assert.ok(result.files.every((f) => f.bytes > 0));
    assert.ok(result.log_tail.length > 0 && result.elapsed > 0);
  });

const RUNPOD = "rp-mac-key-0123456789", OR_KEY = "fk-or-v1-planted-0123456789";

// A fake Runpod: REST /v1/pods and GraphQL's balance. It records every call. `knobs.full` lists GPU
// types it has no capacity for, `knobs.lose` counts pods it forgets at once (GET answers 404),
// `knobs.drop` counts creates whose reply it cuts off after making the pod, `knobs.stuck` lists pod
// ids whose DELETE fails, `knobs.exited` makes every pod report EXITED, and `pods` is what GET
// /v1/pods lists.
const fakeRunpod = async (t, knobs = {}) => {
  const calls = [], pods = knobs.pods ?? [];
  let n = 0;
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks)) : undefined;
      calls.push({ method: req.method, url: req.url, body });
      const send = (status, obj) => res.writeHead(status, { "content-type": "application/json" })
        .end(JSON.stringify(obj));
      if (req.headers.authorization !== `Bearer ${RUNPOD}`) return send(401, { error: "bad auth" });
      if (req.url === "/graphql")
        return send(200, { data: { myself: { clientBalance: 20, currentSpendPerHr: 0, spendLimit: 80 } } });
      if (req.method === "POST" && req.url === "/v1/pods") {
        if ((knobs.full ?? []).includes(body.gpuTypeIds[0]))
          return send(500, { error: "create pod: There are no instances currently available", status: 500 });
        const pod = { id: `pod${++n}`, name: body.name, desiredStatus: knobs.exited ? "EXITED" : "RUNNING" };
        if (knobs.lose > 0) knobs.lose--; else pods.push(pod);
        if (knobs.drop > 0) { knobs.drop--; return req.socket.destroy(); }
        return send(200, pod);
      }
      if (req.method === "GET" && req.url === "/v1/pods") return send(200, pods);
      const m = /^\/v1\/pods\/([^/]+)$/.exec(req.url);
      const i = m ? pods.findIndex((p) => p.id === m[1]) : -1;
      if (m && i < 0) return send(404, { error: "pod not found" });
      if (m && req.method === "GET") return send(200, pods[i]);
      if (m && req.method === "DELETE" && (knobs.stuck ?? []).includes(m[1])) return send(500, { error: "busy" });
      if (m && req.method === "DELETE") { pods.splice(i, 1); return send(200, {}); }
      send(404, { error: "no such fake route" });
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => new Promise((r) => server.close(r)));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { calls, pods, made: () => n, urls: { runpodUrl: `${base}/v1`, runpodGraphqlUrl: `${base}/graphql` } };
};

// A cloud campaign acme/spring on volume vol9, and the gpu module over the fake.
const openPods = (t, fake, more = {}) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "output-gpu-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const campaign = path.join(root, "orgs", "acme", "spring");
  fs.mkdirSync(campaign, { recursive: true });
  fs.writeFileSync(path.join(campaign, "campaign.json"), JSON.stringify({ cloud: true,
    volume: { id: "vol9", dataCenter: "EU-RO-1", sizeGb: 20 }, openrouterKey: { hash: "h1", since: "x" } }));
  fs.writeFileSync(path.join(root, "keys.env"), `RUNPOD_API_KEY=${RUNPOD}\nOPENROUTER_API_KEY=${OR_KEY}\n`);
  const config = { dataDir: path.join(root, "data"), keysFile: path.join(root, "keys.env"),
    renderImage: "ghcr.io/example-org/oe-render:abc123", podPollMs: 5, podBootMs: 300, ...fake.urls, ...more };
  const index = openOrgIndex(path.join(root, "orgs"), config.dataDir);
  t.after(() => index.close());
  const gpu = openGpu(config, openCloud(config, index));
  const ledger = () => fs.readFileSync(path.join(campaign, "spend.jsonl"), "utf8").trim().split("\n")
    .map((l) => JSON.parse(l));
  return { gpu, ledger };
};
// readJson over the volume: result.json appears for the pods `answer` names, once they exist
const volume = (fake, answer) => async (p) => {
  const n = fake.made();
  return p === "renders/r1/result.json" && answer[n] ? { ...answer[n], pod_id: `pod${n}` } : null;
};
const SPEC = { blend: "scene.blend", frames: [1, 48], timeout_s: 1 };
const created = (fake) => fake.calls.filter((c) => c.method === "POST" && c.url === "/v1/pods").map((c) => c.body);
const deleted = (fake) => fake.calls.filter((c) => c.method === "DELETE").map((c) => c.url);

test("a render pod falls back from a full 4090 to a 5090, carries none of our keys, " +
  "and is removed once its result.json lands", async (t) => {
  const fake = await fakeRunpod(t, { full: ["NVIDIA GeForce RTX 4090"] });
  const { gpu, ledger } = openPods(t, fake);
  const out = await gpu.renderOnPod({ campaign: "acme/spring", rid: "r1", spec: SPEC,
    readJson: volume(fake, { 1: { status: "ok", frames_written: 48 } }) });
  assert.deepStrictEqual(out.result, { status: "ok", frames_written: 48, pod_id: "pod1" });
  assert.strictEqual(out.gpu, "NVIDIA GeForce RTX 5090");
  const bodies = created(fake);
  assert.deepStrictEqual(bodies.map((b) => b.gpuTypeIds), [["NVIDIA GeForce RTX 4090"], ["NVIDIA GeForce RTX 5090"]]);
  const { name, ...rest } = bodies[1];
  assert.match(name, /^oe-render-\d+-1-r1-[0-9a-f]{6}$/);
  assert.deepStrictEqual(rest, { computeType: "GPU", gpuCount: 1, gpuTypeIds: ["NVIDIA GeForce RTX 5090"],
    cloudType: "SECURE", dataCenterIds: ["EU-RO-1"], networkVolumeId: "vol9", volumeMountPath: "/workspace",
    imageName: "ghcr.io/example-org/oe-render:abc123", containerDiskInGb: 10, ports: [],
    dockerStartCmd: ["python3", "/opt/oe/render.py", "--supervise", "/workspace/renders/r1"], env: {} });
  for (const b of bodies) for (const k of [RUNPOD, OR_KEY]) assert.ok(!JSON.stringify(b).includes(k));
  assert.deepStrictEqual(deleted(fake), ["/v1/pods/pod1"]);
  assert.deepStrictEqual(fake.pods, []);
  // the worst case is reserved first (the dearest GPU for timeout + boot), the actual settled after
  const rows = ledger();
  assert.deepStrictEqual(rows.map((r) => [r.kind, r.provider]),
    [["reserve", "runpod"], ["actual", "runpod"], ["release", "runpod"]]);
  assert.strictEqual(rows[0].usd, Math.round(0.99 * 1.3 / 3600 * 1e6) / 1e6);
  assert.ok(rows[1].usd >= 0 && rows[1].usd < rows[0].usd, String(rows[1].usd));
});

test("a render dir elsewhere on the volume (a cloud room's run folder) is where the pod renders and its " +
  "result.json is read; the call says what its pods cost, both attempts summed", async (t) => {
  const fake = await fakeRunpod(t, { lose: 1 });
  const { gpu, ledger } = openPods(t, fake);
  const dir = "jobs/job-1/runs/1/renders/2", asked = new Set();
  const readJson = async (p) => { asked.add(p); return fake.made() === 2 ? { status: "ok", pod_id: "pod2" } : null; };
  const out = await gpu.renderOnPod({ campaign: "acme/spring", rid: "job-1-1-2", dir, spec: SPEC, readJson });
  assert.strictEqual(out.podId, "pod2");
  assert.deepStrictEqual(created(fake).map((b) => b.dockerStartCmd.at(-1)), [`/workspace/${dir}`, `/workspace/${dir}`]);
  assert.deepStrictEqual([...asked], [`${dir}/result.json`]);
  const actual = ledger().filter((r) => r.kind === "actual").reduce((a, r) => a + r.usd, 0);
  assert.strictEqual(out.usd, Math.round(actual * 1e6) / 1e6);
  for (const bad of ["../x", "/abs", "a//b", "a/../b", "a b"])
    await assert.rejects(gpu.renderOnPod({ campaign: "acme/spring", rid: "r1", dir: bad, spec: SPEC, readJson }),
      { status: 400 }, bad);
});

test("a pod lost without a result gets one infra retry on a new pod; an earlier pod's result.json " +
  "doesn't count for the new one", async (t) => {
  const fake = await fakeRunpod(t, { lose: 1 });
  const { gpu, ledger } = openPods(t, fake);
  // the volume still holds pod0's result from some earlier render of r1
  const readJson = async (p) => fake.made() === 2 ? { status: "ok", pod_id: "pod2" } : { status: "ok", pod_id: "pod0" };
  const out = await gpu.renderOnPod({ campaign: "acme/spring", rid: "r1", spec: SPEC, readJson });
  assert.deepStrictEqual([out.podId, out.gpu, out.result.status], ["pod2", "NVIDIA GeForce RTX 4090", "ok"]);
  assert.deepStrictEqual(deleted(fake), ["/v1/pods/pod1", "/v1/pods/pod2"]);
  assert.deepStrictEqual(ledger().map((r) => r.kind), ["reserve", "actual", "release", "reserve", "actual", "release"]);
});

test("a failed render comes back as it is from its one pod (no retry), and a pod that never answers " +
  "is still removed", async (t) => {
  const fake = await fakeRunpod(t);
  const { gpu } = openPods(t, fake);
  const failed = await gpu.renderOnPod({ campaign: "acme/spring", rid: "r1", spec: SPEC,
    readJson: volume(fake, { 1: { status: "failed" }, 2: { status: "ok" } }) });
  assert.deepStrictEqual([failed.podId, failed.result.status], ["pod1", "failed"]);
  assert.deepStrictEqual(deleted(fake), ["/v1/pods/pod1"]);
  // no result.json at all: both pods run out their time, both are removed, the call fails
  await assert.rejects(gpu.renderOnPod({ campaign: "acme/spring", rid: "r1", spec: SPEC, readJson: async () => null }),
    { status: 502, message: "GPU render r1: no result.json within 1 s, twice" });
  assert.deepStrictEqual(deleted(fake).slice(1), ["/v1/pods/pod2", "/v1/pods/pod3"]);
  assert.deepStrictEqual(fake.pods, []);
});

test("a create whose reply is lost still has its pod found by name and removed, and its time recorded", async (t) => {
  const fake = await fakeRunpod(t, { drop: 1 });
  const { gpu, ledger } = openPods(t, fake);
  await assert.rejects(gpu.renderOnPod({ campaign: "acme/spring", rid: "r1", spec: SPEC, readJson: async () => null }),
    { status: 502 });
  assert.deepStrictEqual(deleted(fake), ["/v1/pods/pod1"]);
  assert.deepStrictEqual(fake.pods, []);
  assert.deepStrictEqual(ledger().map((r) => r.kind), ["reserve", "actual", "release"]);
});

test("a pod the engine fails to remove is settled at its worst case", async (t) => {
  const fake = await fakeRunpod(t, { stuck: ["pod1"] });
  const { gpu, ledger } = openPods(t, fake);
  const logged = t.mock.method(console, "error", () => {});
  const out = await gpu.renderOnPod({ campaign: "acme/spring", rid: "r1", spec: SPEC,
    readJson: volume(fake, { 1: { status: "ok" } }) });
  assert.strictEqual(out.result.status, "ok");
  const [reserved, actual] = ledger();
  assert.strictEqual(actual.usd, reserved.usd);
  assert.match(logged.mock.calls[0].arguments.join(" "), /removing render pod pod1: .*HTTP 500/);
});

test("an EXITED pod counts as gone at once, and a readJson that hangs doesn't hold the poll past its deadline",
  async (t) => {
    const fake = await fakeRunpod(t, { exited: true });
    const { gpu } = openPods(t, fake);
    const t0 = Date.now();
    await assert.rejects(gpu.renderOnPod({ campaign: "acme/spring", rid: "r1", spec: { ...SPEC, timeout_s: 60 },
      readJson: async () => null }), { status: 502, message: "GPU render r1: the pod went away without a result.json, twice" });
    assert.ok(Date.now() - t0 < 5000);
    const quiet = await fakeRunpod(t);
    const { gpu: gpu2 } = openPods(t, quiet);
    await assert.rejects(gpu2.renderOnPod({ campaign: "acme/spring", rid: "r1", spec: SPEC,
      readJson: () => new Promise(() => {}) }), { status: 502 });
    assert.deepStrictEqual(deleted(quiet), ["/v1/pods/pod1", "/v1/pods/pod2"]);
  });

test("with no GPU of any fallback type free, nothing runs and the reservation is released at $0", async (t) => {
  const fake = await fakeRunpod(t, { full: ["NVIDIA GeForce RTX 4090", "NVIDIA GeForce RTX 5090",
    "NVIDIA RTX PRO 4500 Blackwell"] });
  const { gpu, ledger } = openPods(t, fake);
  await assert.rejects(gpu.renderOnPod({ campaign: "acme/spring", rid: "r1", spec: SPEC, readJson: async () => null }),
    { status: 503 });
  assert.deepStrictEqual(created(fake).map((b) => b.gpuTypeIds[0]), ["NVIDIA GeForce RTX 4090",
    "NVIDIA GeForce RTX 5090", "NVIDIA RTX PRO 4500 Blackwell"]);
  assert.deepStrictEqual(ledger().map((r) => [r.kind, r.kind === "actual" ? r.usd : "-"]),
    [["reserve", "-"], ["actual", 0], ["release", "-"]]);
  await assert.rejects(gpu.renderOnPod({ campaign: "acme/nope", rid: "r1", spec: SPEC, readJson: async () => null }),
    { status: 409 });
});

test("the reaper removes render pods past their timeout + 10 min or with an unreadable name, " +
  "and leaves running renders and other pods alone", async (t) => {
  const now = Math.floor(Date.now() / 1000);
  const fake = await fakeRunpod(t, { pods: [
    { id: "old", name: `oe-render-${now - 700}-60-r1` }, { id: "fresh", name: `oe-render-${now - 100}-60-r2` },
    { id: "long", name: `oe-render-${now - 3000}-3600-r3` }, { id: "odd", name: "oe-render-mystery" },
    { id: "room", name: "oe-room-acme-spring" }, { id: "mine", name: "my-own-pod" }] });
  const { gpu } = openPods(t, fake, { podBootMs: 600_000 });
  assert.deepStrictEqual(await gpu.reapPods([...fake.pods]), ["old", "odd"]);
  assert.deepStrictEqual(fake.pods.map((p) => p.id), ["fresh", "long", "room", "mine"]);
});

test("the reaper's grace is the pods' boot allowance, and one pod it can't remove doesn't stop the rest",
  async (t) => {
    const now = Math.floor(Date.now() / 1000);
    const fake = await fakeRunpod(t, { stuck: ["a"], pods: [{ id: "a", name: "oe-render-1000-60-r1" },
      { id: "booting", name: `oe-render-${now - 700}-60-r2` }, { id: "b", name: "oe-render-1000-60-r3" }] });
    const { gpu } = openPods(t, fake, { podBootMs: 1_200_000 });
    const logged = t.mock.method(console, "error", () => {});
    assert.deepStrictEqual(await gpu.reapPods([...fake.pods]), ["b"]);
    assert.match(logged.mock.calls[0].arguments.join(" "), /reaping render pod a: .*HTTP 500/);
    assert.deepStrictEqual(fake.pods.map((p) => p.id), ["a", "booting"]);
  });

test("the engine reaps leftover render pods at startup when a cloud campaign exists, or once this data " +
  "dir has made a render pod", async (t) => {
  const fake = await fakeRunpod(t, { pods: [{ id: "old", name: "oe-render-1000-60-r1" },
    { id: "room", name: "oe-room-acme-spring" }] });
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "output-gpu-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const reaped = () => fake.calls.map((c) => `${c.method} ${c.url}`).join(", ") === "GET /v1/pods, DELETE /v1/pods/old";
  const start = async (cloudy) => {
    const campaign = path.join(root, "orgs", "acme", "spring");
    fs.mkdirSync(campaign, { recursive: true });
    fs.writeFileSync(path.join(campaign, "campaign.json"), JSON.stringify(cloudy ? { cloud: true,
      volume: { id: "vol9", dataCenter: "EU-RO-1", sizeGb: 20 }, openrouterKey: { hash: "h1", since: "x" } } : {}));
    fs.writeFileSync(path.join(root, "keys.env"), `RUNPOD_API_KEY=${RUNPOD}\n`);
    const server = createServer({ dataDir: path.join(root, "data"), orgRoot: path.join(root, "orgs"),
      tokenFile: path.join(root, "engine-token"), keysFile: path.join(root, "keys.env"), ...fake.urls });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    // a reap that never comes can only be waited out; one that comes is polled for
    if (cloudy === null) await new Promise((r) => setTimeout(r, 200));
    for (const end = Date.now() + 15_000; cloudy !== null && !reaped() && Date.now() < end;)
      await new Promise((r) => setTimeout(r, 10));
    await new Promise((r) => server.close(r));
  };
  await start(null);
  assert.deepStrictEqual(fake.calls, []);
  await start(true);
  assert.ok(reaped(), JSON.stringify(fake.calls));
  // the last cloud campaign is gone, but this data dir has made render pods: the reaper still runs
  fake.calls.length = 0;
  fake.pods.push({ id: "old", name: "oe-render-1000-60-r1" });
  fs.writeFileSync(path.join(root, "data", "render-pods"), "");
  await start(false);
  assert.ok(reaped(), JSON.stringify(fake.calls));
});
