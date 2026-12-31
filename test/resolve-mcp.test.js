import { test } from "node:test";
import assert from "node:assert";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { McpClient } from "../mcp.js";

const SERVER = path.join(import.meta.dirname, "..", "resolve-mcp", "server.py");
const BRIDGE = path.join(import.meta.dirname, "..", "resolve-mcp", "resolve_bridge.py");

// Every tool the server promises. The model sees these names, so they are the contract.
const TOOLS = [
  "resolve_status", "list_projects", "open_project", "project_info",
  "list_media_pool_clips", "import_media", "create_timeline", "list_timelines",
  "open_timeline", "append_to_timeline", "list_timeline_items", "add_marker",
  "set_clip_lut", "set_clip_cdl", "apply_grade_drx", "list_render_presets",
  "render", "render_status",
];

// `uv` is what the MCP preset spawns; without it on PATH there is nothing to test here.
const onPath = (exe) => (process.env.PATH || "").split(path.delimiter).some((dir) => {
  try { fs.accessSync(path.join(dir, exe), fs.constants.X_OK); return true; } catch { return false; }
});
const haveUv = onPath("uv");
const havePython3 = onPath("python3");

// The very first run resolves and downloads `mcp`, which is slow but happens once.
async function connect(t) {
  const client = new McpClient({
    name: "resolve", command: "uv", args: ["run", "--with", "mcp", SERVER],
    env: { RESOLVE_MCP_FAKE: "1" }, timeout: 110_000,
  });
  t.after(() => client.close());
  await client.connect();
  return client;
}

const call = async (client, name, args) => (await client.callTool(name, args)).text;

test("the Resolve MCP server offers every tool and drives a fake Resolve", { timeout: 120_000 },
  async (t) => {
    if (!haveUv) return t.skip("uv is not on PATH");
    const client = await connect(t);

    const described = await client.listTools();
    const listed = described.map((x) => x.name);
    for (const name of TOOLS) assert.ok(listed.includes(name), `missing tool: ${name}`);
    assert.ok(described.every((x) => x.description), "every tool describes itself for the model");

    const status = JSON.parse(await call(client, "resolve_status"));
    assert.equal(status.fake, true, "RESOLVE_MCP_FAKE=1 must report itself as fake");

    assert.match(await call(client, "list_projects"), /Demo/);
    await call(client, "open_project", { name: "Demo" });
    assert.match(await call(client, "project_info"), /Demo/);

    const clips = JSON.parse(await call(client, "list_media_pool_clips"));
    assert.ok(clips.length, "the fake media pool has clips");
    const clipName = clips[0].name;

    await call(client, "create_timeline", { name: "Cut 01" });
    assert.match(await call(client, "list_timelines"), /Cut 01/);
    await call(client, "open_timeline", { name: "Cut 01" });

    await call(client, "append_to_timeline",
      { clip_name: clipName, start_frame: 10, end_frame: 40 });
    const items = JSON.parse(await call(client, "list_timeline_items"));
    assert.equal(items.length, 1);
    assert.equal(items[0].name, clipName);
    assert.equal(items[0].start, 10, "the appended sub-range starts where it was asked to");
    assert.equal(items[0].end, 40, "and ends where it was asked to");

    assert.match(
      await call(client, "add_marker", { frame: 12, color: "Blue", name: "look", note: "check this" }),
      /marker/, "add_marker says it added the marker");
    assert.match(await call(client, "set_clip_lut", { item_index: 1, lut_path: "/tmp/look.cube" }),
      /LUT/, "set_clip_lut says it set the LUT");
    assert.match(await call(client, "set_clip_cdl", {
      item_index: 1, slope: [1, 1, 1], offset: [0, 0, 0], power: [1, 1, 1], saturation: 1,
    }), /CDL/, "set_clip_cdl says it set the CDL");
    assert.match(
      await call(client, "apply_grade_drx", { item_index: 1, drx_path: "/tmp/grade.drx" }),
      /DRX|grade/i, "apply_grade_drx says it applied the grade");
    assert.match(await call(client, "import_media", { paths: ["/tmp/C003.mov"] }),
      /imported/i, "import_media says what it imported");

    const presets = JSON.parse(await call(client, "list_render_presets"));
    assert.ok(presets.length, "the fake knows some render presets");
    const job = JSON.parse(await call(client, "render",
      { preset: presets[0], target_dir: "/tmp", custom_name: "cut-01" }));
    assert.ok(job.job_id, "render returns the job id it started");
    const state = await call(client, "render_status", { job_id: job.job_id });
    assert.match(state, /Complete/, "render_status reports the job it was given");
  });

test("bad paths and bad arguments come back as text, never as a dead server",
  { timeout: 120_000 }, async (t) => {
    if (!haveUv) return t.skip("uv is not on PATH");
    const client = await connect(t);

    const relative = await client.callTool("set_clip_lut",
      { item_index: 1, lut_path: "looks/warm.cube" });
    assert.match(relative.text, /absolute/, "a relative path is refused with an error text");

    const dotdot = await client.callTool("apply_grade_drx",
      { item_index: 1, drx_path: "/tmp/../etc/grade.drx" });
    assert.match(dotdot.text, /absolute/, "`..` is refused too");

    const escaping = await client.callTool("import_media", { paths: ["/tmp/ok.mov", "nope.mov"] });
    assert.match(escaping.text, /absolute/, "every path in a list is checked");

    const target = await client.callTool("render",
      { preset: "H.265 Master", target_dir: "renders", custom_name: "cut-01" });
    assert.match(target.text, /absolute/, "a relative render target is refused");
    const named = await client.callTool("render",
      { preset: "H.265 Master", target_dir: "/tmp", custom_name: "../../etc/cut-01" });
    assert.match(named.text, /custom_name/, "a custom_name that is a path is refused");

    const noJob = await client.callTool("render_status", { job_id: "job1" });
    assert.match(noJob.text, /no such render job/, "and no render job was added");

    // the server survives all of that and keeps answering
    const missing = await client.callTool("open_project", { name: "no such project" });
    assert.ok(missing.text, "a failing tool answers with text instead of killing the server");
    const after = JSON.parse(await call(client, "resolve_status"));
    assert.equal(after.fake, true, "the server is still alive after every bad call");
  });

// --- The in-Resolve bridge ---------------------------------------------------------
// The free edition of Resolve has no external scripting, so the server reaches it
// through a script running inside Resolve that relays calls over 127.0.0.1. Here the
// bridge runs under a plain python3 and drives the same fake, which is the whole path
// under test: MCP server -> socket -> bridge -> Resolve.

const freePort = () => new Promise((resolve, reject) => {
  const probe = net.createServer();
  probe.on("error", reject);
  probe.listen(0, "127.0.0.1", () => {
    const { port } = probe.address();
    probe.close(() => resolve(port));
  });
});

function startBridge(t, port, statusFile) {
  const child = spawn("python3", [BRIDGE], {
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, RESOLVE_MCP_FAKE: "1", RESOLVE_BRIDGE_PORT: String(port),
           RESOLVE_BRIDGE_STATUS: statusFile },
  });
  t.after(() => child.kill());
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  let out = "", err = "";
  child.stderr.on("data", (c) => { err += c; });
  return new Promise((resolve, reject) => {
    child.stdout.on("data", (c) => { out += c; if (out.includes(String(port))) resolve(out); });
    child.on("exit", (code) => reject(new Error(`the bridge exited (${code}): ${err}`)));
    setTimeout(() => reject(new Error(`the bridge never announced its port: ${out}${err}`)),
      20_000).unref();
  });
}

// One request on its own connection — the bridge serves one client at a time, so this
// only works once the MCP server has let go of the socket.
const bridgeSay = (port, request) => new Promise((resolve, reject) => {
  const sock = net.createConnection(port, "127.0.0.1", () =>
    sock.write(JSON.stringify(request) + "\n"));
  sock.setEncoding("utf8");
  sock.setTimeout(20_000, () => { sock.destroy(); reject(new Error("the bridge did not answer")); });
  sock.on("data", (d) => { sock.end(); resolve(JSON.parse(d)); });
  sock.on("error", reject);
});

// Several lines down one raw connection, resolved once every line has been answered.
const bridgeLines = (port, lines) => new Promise((resolve, reject) => {
  const sock = net.createConnection(port, "127.0.0.1", () => {
    for (const line of lines) sock.write(line);
  });
  let out = "";
  sock.setTimeout(20_000, () => { sock.destroy(); reject(new Error("the bridge did not answer")); });
  sock.on("data", (d) => {
    out += d.toString("utf8");
    if (out.split("\n").length > lines.length) {
      sock.end();
      resolve(out.trim().split("\n").map((l) => JSON.parse(l)));
    }
  });
  sock.on("error", reject);
});

test("a malformed line, or a bridge verb on the wrong object, is a reply and not the end",
  { timeout: 60_000 }, async (t) => {
    if (!havePython3) return t.skip("python3 is not on PATH");

    const port = await freePort();
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), "output-badline-"));
    t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
    await startBridge(t, port, path.join(temp, "output-bridge.json"));

    const [notObject, notUtf8] = await bridgeLines(port, [
      "5\n",                              // valid JSON, but no request at all
      Buffer.from([0xff, 0xfe, 0x0a]),     // not even UTF-8
    ]);
    assert.match(notObject.error, /JSON object/, "a non-object line is refused with an error");
    assert.ok(notUtf8.error, "and so are undecodable bytes");

    // a handle to something that is not the root object, to try the bridge's own verbs on
    const pm = await bridgeSay(port, { id: 3, obj: 0, method: "GetProjectManager", args: [] });
    const handle = pm.result.$obj;
    assert.ok(handle > 0, "the project manager comes back as a handle");
    const pinged = await bridgeSay(port, { id: 4, obj: handle, method: "$ping", args: [] });
    assert.match(pinged.error, /no such method/, "$ping is the root object's verb only");
    const stopped = await bridgeSay(port, { id: 5, obj: handle, method: "$stop", args: [] });
    assert.match(stopped.error, /no such method/, "and so is $stop");
    const inArg = await bridgeSay(port,
      { id: 6, obj: 0, method: "GetProjectManager", args: [{ $obj: 99 }] });
    assert.match(inArg.error, /no such object handle/, "an unknown handle in an argument says so");

    // after all of that the bridge is still there, on a new connection
    const pong = await bridgeSay(port, { id: 7, obj: 0, method: "$ping", args: [] });
    assert.equal(pong.result.pong, true, "the bridge still answers $ping");
  });

test("the MCP server drives Resolve through the in-Resolve bridge", { timeout: 180_000 },
  async (t) => {
    if (!haveUv) return t.skip("uv is not on PATH");
    if (!havePython3) return t.skip("python3 is not on PATH");

    const port = await freePort();
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), "output-bridge-"));
    t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
    const statusFile = path.join(temp, "output-bridge.json");
    await startBridge(t, port, statusFile);

    const status = JSON.parse(fs.readFileSync(statusFile, "utf8"));
    assert.equal(status.port, port, "the bridge writes the port it listens on");
    assert.ok(status.pid > 0 && status.started, "with its pid and start time");

    const pong = await bridgeSay(port, { id: 1, obj: 0, method: "$ping", args: [] });
    assert.equal(pong.result.pong, true, "the bridge answers $ping");
    assert.equal(pong.result.fake, true, "and says it is driving the fake");

    // No RESOLVE_MCP_FAKE, and the direct scripting paths point nowhere: the only way
    // the server can reach Resolve is the bridge.
    const client = new McpClient({
      name: "resolve", command: "uv", args: ["run", "--with", "mcp", SERVER],
      env: {
        RESOLVE_MCP_FAKE: "", RESOLVE_MCP_BRIDGE_PORT: String(port),
        RESOLVE_SCRIPT_API: path.join(temp, "no-such-scripting-api"),
        RESOLVE_SCRIPT_LIB: path.join(temp, "no-such-fusionscript.so"),
      },
      timeout: 110_000,
    });
    t.after(() => client.close());
    await client.connect();

    const reported = JSON.parse(await call(client, "resolve_status"));
    assert.equal(reported.mode, "bridge", "the server reports it is talking over the bridge");
    assert.equal(reported.fake, false, "the server itself is not faking");
    assert.match(reported.product, /Resolve/, "the product comes back from inside Resolve");

    // The same round-trip as fake mode, but every object crosses the socket as a handle.
    await call(client, "open_project", { name: "Demo" });
    await call(client, "create_timeline", { name: "Bridge Cut" });
    assert.match(await call(client, "list_timelines"), /Bridge Cut/);

    const media = path.join(temp, "C003.mov");
    fs.writeFileSync(media, "not really a movie");
    const imported = JSON.parse(await call(client, "import_media", { paths: [media] }));
    assert.equal(imported.imported, 1, "import_media imports over the bridge");
    assert.deepEqual(imported.names, ["C003.mov"]);

    // the clip object inside the AppendToTimeline dict has to survive the round trip
    await call(client, "append_to_timeline",
      { clip_name: "C003.mov", start_frame: 10, end_frame: 40 });
    const items = JSON.parse(await call(client, "list_timeline_items"));
    assert.equal(items.length, 1, "the clip landed on the timeline");
    assert.equal(items[0].name, "C003.mov");
    assert.equal(items[0].start, 10);
    assert.equal(items[0].end, 40);

    assert.match(await call(client, "add_marker",
      { frame: 12, color: "Blue", name: "look", note: "check this" }), /marker/);
    assert.match(await call(client, "set_clip_cdl", {
      item_index: 1, slope: [1, 1, 1], offset: [0, 0, 0], power: [1, 1, 1], saturation: 1,
    }), /CDL/);

    const presets = JSON.parse(await call(client, "list_render_presets"));
    const job = JSON.parse(await call(client, "render",
      { preset: presets[0], target_dir: temp, custom_name: "bridge-cut" }));
    assert.ok(job.job_id, "render starts a job over the bridge");
    assert.match(await call(client, "render_status", { job_id: job.job_id }), /Complete/);

    // the bridge stops when told to, and lets go of the port
    client.close();
    const stopped = await bridgeSay(port, { id: 2, obj: 0, method: "$stop", args: [] });
    assert.equal(stopped.result, "stopping", "$stop answers before it closes the listener");
    let listening = true;
    for (let i = 0; i < 40 && listening; i++) {
      listening = await new Promise((resolve) => {
        const sock = net.createConnection(port, "127.0.0.1", () => { sock.end(); resolve(true); });
        sock.on("error", () => resolve(false));
      });
      if (listening) await new Promise((r) => setTimeout(r, 100));
    }
    assert.equal(listening, false, "and then lets go of the port");
  });

test("the MCP server says how to start the bridge when it cannot reach one",
  { timeout: 120_000 }, async (t) => {
    if (!haveUv) return t.skip("uv is not on PATH");

    const port = await freePort(); // free, and nothing is listening on it
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), "output-nobridge-"));
    t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
    const client = new McpClient({
      name: "resolve", command: "uv", args: ["run", "--with", "mcp", SERVER],
      env: {
        RESOLVE_MCP_FAKE: "", RESOLVE_MCP_BRIDGE_PORT: String(port),
        RESOLVE_SCRIPT_API: path.join(temp, "no-such-scripting-api"),
        RESOLVE_SCRIPT_LIB: path.join(temp, "no-such-fusionscript.so"),
      },
      timeout: 110_000,
    });
    t.after(() => client.close());
    await client.connect();

    const text = (await client.callTool("resolve_status", {})).text;
    assert.match(text, /external scripting is unavailable/, "it still says what is wrong");
    assert.match(text, /Workspace > Scripts > Utility > OutPut Bridge/,
      "and, for the free edition, how to fix it");
  });
