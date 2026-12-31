import { test } from "node:test";
import assert from "node:assert";
import crypto from "node:crypto";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createServer } from "../server.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "output-test-"));

async function start(t) {
  const dir = tmp();
  const server = createServer({ dataDir: dir, orgRoot: path.join(dir, "orgs"), tokenFile: null });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => new Promise((r) => server.close(r)));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return { base: `http://127.0.0.1:${server.address().port}`, dir };
}

const postCampaign = (base, obj) =>
  fetch(`${base}/api/campaigns`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(obj),
  });

const upload = (base, id, bytes, headers) =>
  fetch(`${base}/api/campaigns/${id}/assets`, { method: "POST", headers, body: bytes });

test("POST /api/campaigns numbers campaigns and rejects a missing name", async (t) => {
  const { base } = await start(t);

  const res = await postCampaign(base, { name: "First", brief: "sell shoes" });
  assert.ok(res.ok, `create failed with ${res.status}`);
  const first = await res.json();
  assert.equal(first.id, "CMP-0001");
  assert.equal(first.name, "First");
  assert.equal(first.brief, "sell shoes");
  assert.ok(first.created_at, "created_at missing");

  const second = await (await postCampaign(base, { name: "Second" })).json();
  assert.equal(second.id, "CMP-0002");
  assert.equal(second.brief, "");

  assert.equal((await postCampaign(base, { brief: "no name" })).status, 400);
  assert.equal((await postCampaign(base, { name: "   " })).status, 400);

  const list = await (await fetch(`${base}/api/campaigns`)).json();
  assert.deepEqual(list.map((c) => c.id), ["CMP-0002", "CMP-0001"], "newest first");
});

test("GET /api/campaigns/:id returns the row plus its assets, 404 when unknown", async (t) => {
  const { base } = await start(t);
  await postCampaign(base, { name: "First" });

  const one = await (await fetch(`${base}/api/campaigns/CMP-0001`)).json();
  assert.equal(one.id, "CMP-0001");
  assert.deepEqual(one.assets, []);

  const missing = await fetch(`${base}/api/campaigns/CMP-9999`);
  assert.equal(missing.status, 404);
  assert.ok((await missing.json()).error);
});

test("PUT /api/campaigns/:id updates name and brief", async (t) => {
  const { base } = await start(t);
  await postCampaign(base, { name: "First", brief: "old" });

  const put = (obj) =>
    fetch(`${base}/api/campaigns/CMP-0001`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(obj),
    });

  const updated = await (await put({ brief: "new brief" })).json();
  assert.equal(updated.brief, "new brief");
  assert.equal(updated.name, "First", "name survives a partial update");

  const renamed = await (await put({ name: "Renamed" })).json();
  assert.equal(renamed.name, "Renamed");
  assert.equal(renamed.brief, "new brief");

  assert.equal((await put({ name: "x" })).status, 200);
  assert.equal((await put({ name: "  " })).status, 400, "blank name");
  assert.equal((await put({ name: null })).status, 400, "null name");
  assert.equal((await put({ brief: null })).status, 400, "null brief");
  assert.equal((await put({ brief: "x" })).status, 200, "brief alone still works");
  assert.equal((await (await fetch(`${base}/api/campaigns/CMP-0001`)).json()).name, "x");
  assert.equal((await put({ name: "Renamed", brief: null })).status, 400, "mixed patch");
  assert.equal(
    (await (await fetch(`${base}/api/campaigns/CMP-0001`)).json()).name,
    "x",
    "a rejected patch writes nothing",
  );
  assert.equal(
    (await fetch(`${base}/api/campaigns/CMP-9999`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "x" }),
    })).status,
    404,
  );
});

test("upload stores bytes, hashes them, and round-trips through /content", async (t) => {
  const { base, dir } = await start(t);
  await postCampaign(base, { name: "First" });

  const bytes = crypto.randomBytes(2048);
  const sha = crypto.createHash("sha256").update(bytes).digest("hex");

  const res = await upload(base, "CMP-0001", bytes, {
    "content-type": "image/png",
    "x-filename": "logo.png",
  });
  assert.ok(res.ok, `upload failed with ${res.status}`);
  const asset = await res.json();
  assert.equal(asset.id, "CMP-0001-AST-001");
  assert.equal(asset.campaign_id, "CMP-0001");
  assert.equal(asset.kind, "upload");
  assert.equal(asset.filename, "logo.png");
  assert.equal(asset.mime, "image/png");
  assert.equal(asset.size, bytes.length);
  assert.equal(asset.sha256, sha);
  assert.equal(asset.version, 1);
  assert.ok(fs.existsSync(path.join(dir, asset.storage_path)), "bytes not on disk");

  const meta = await (await fetch(`${base}/api/assets/CMP-0001-AST-001`)).json();
  assert.deepEqual(meta, asset);

  const content = await fetch(`${base}/api/assets/CMP-0001-AST-001/content`);
  assert.equal(content.status, 200);
  assert.equal(content.headers.get("content-type"), "image/png");
  assert.equal(
    content.headers.get("content-disposition"),
    'inline; filename="logo.png"',
  );
  assert.deepEqual(Buffer.from(await content.arrayBuffer()), bytes);

  // a second upload gets the next per-campaign id and shows up on the campaign
  const two = await (await upload(base, "CMP-0001", Buffer.from("hi"), {
    "x-filename": "note.txt",
  })).json();
  assert.equal(two.id, "CMP-0001-AST-002");
  assert.equal(two.mime, "application/octet-stream", "default mime");

  const campaign = await (await fetch(`${base}/api/campaigns/CMP-0001`)).json();
  assert.deepEqual(campaign.assets.map((a) => a.id), ["CMP-0001-AST-001", "CMP-0001-AST-002"]);

  assert.equal((await fetch(`${base}/api/assets/CMP-0001-AST-009`)).status, 404);
  assert.equal((await fetch(`${base}/api/assets/CMP-0001-AST-009/content`)).status, 404);
});

test("/content survives a missing backing file", async (t) => {
  const { base, dir } = await start(t);
  await postCampaign(base, { name: "First" });
  const asset = await (await upload(base, "CMP-0001", Buffer.from("hi"), {
    "x-filename": "note.txt",
  })).json();
  fs.rmSync(path.join(dir, asset.storage_path));

  // the response is cut off instead of served: either the fetch throws or it is not ok
  const failed = await fetch(`${base}/api/assets/${asset.id}/content`)
    .then(async (res) => { await res.arrayBuffer(); return !res.ok; }, () => true);
  assert.ok(failed, "a missing file must not answer with a body");
  assert.ok((await fetch(`${base}/api/keys`)).ok, "the server must still be alive");
});

test("the API refuses a cross-origin request", async (t) => {
  const { base } = await start(t);
  const post = (origin) =>
    fetch(`${base}/api/campaigns`, {
      method: "POST",
      headers: { "content-type": "application/json", origin },
      body: JSON.stringify({ name: "First" }),
    });

  const refused = await post("https://evil.example");
  assert.equal(refused.status, 403);
  assert.equal((await refused.json()).error, "cross-origin request refused");
  assert.deepEqual(await (await fetch(`${base}/api/campaigns`)).json(), [], "nothing was created");

  assert.equal((await post(base)).status, 201, "the local page still works");
});

test("the API refuses a request whose Host is not ours, as a DNS-rebound page would send", async (t) => {
  const { base } = await start(t);
  const port = new URL(base).port;
  // fetch will not forge Host, so a raw request names the attacker's domain; no Origin, like a GET
  const [status, body] = await new Promise((resolve, reject) =>
    http.get({ port, host: "127.0.0.1", path: "/api/mcp/presets", headers: { host: `evil.test:${port}` } },
      (res) => { let b = ""; res.on("data", (c) => { b += c; });
        res.on("end", () => resolve([res.statusCode, JSON.parse(b)])); }).on("error", reject));
  assert.equal(status, 403);
  assert.deepEqual(body, { error: "forbidden host" }, "the token-reading presets are never read");
  assert.ok((await fetch(`${base}/api/mcp/presets`)).ok, "our own Host still passes");
});

test("/content only renders inline for types that cannot script", async (t) => {
  const { base } = await start(t);
  await postCampaign(base, { name: "First" });

  const disposition = async (mime, filename) => {
    const asset = await (await upload(base, "CMP-0001", Buffer.from("hi"), {
      "content-type": mime,
      "x-filename": filename,
    })).json();
    const res = await fetch(`${base}/api/assets/${asset.id}/content`);
    return res.headers.get("content-disposition");
  };

  assert.equal(await disposition("text/html", "evil.html"), 'attachment; filename="evil.html"');
  assert.equal(await disposition("text/plain", "note.txt"), 'inline; filename="note.txt"');
  assert.equal(await disposition("image/svg+xml", "evil.svg"), 'attachment; filename="evil.svg"');
});

test("upload sanitizes the filename and rejects bad requests", async (t) => {
  const { base, dir } = await start(t);
  await postCampaign(base, { name: "First" });

  const evil = await (await upload(base, "CMP-0001", Buffer.from("x"), {
    "x-filename": "../../evil name.txt",
  })).json();
  assert.equal(evil.filename, "evil_name.txt");
  assert.equal(evil.storage_path, "assets/CMP-0001-AST-001-evil_name.txt");
  assert.ok(fs.existsSync(path.join(dir, "assets", "CMP-0001-AST-001-evil_name.txt")));
  // the extracted text is a sidecar next to the bytes, under the same sanitized name
  assert.deepEqual(fs.readdirSync(path.join(dir, "assets")).sort(),
    ["CMP-0001-AST-001-evil_name.txt", "CMP-0001-AST-001-evil_name.txt.txt"]);

  assert.equal(
    (await upload(base, "CMP-0001", Buffer.from("x"), {})).status,
    400,
    "missing x-filename",
  );
  assert.equal(
    (await upload(base, "CMP-0001", Buffer.alloc(0), { "x-filename": "empty.txt" })).status,
    400,
    "empty body",
  );
  assert.equal(
    (await upload(base, "CMP-9999", Buffer.from("x"), { "x-filename": "a.txt" })).status,
    404,
    "unknown campaign",
  );
});

test("an upload is extracted on the way in and served from /text", async (t) => {
  const { base, dir } = await start(t);
  await postCampaign(base, { name: "First" });

  const notes = "# Notes\n\nMARKER-4242 lives in the notes.";
  const md = await (await upload(base, "CMP-0001", Buffer.from(notes), {
    "content-type": "text/markdown",
    "x-filename": "notes.md",
  })).json();
  assert.equal(md.text_chars, notes.length);
  assert.equal(md.text_method, "utf8");
  assert.equal(fs.readFileSync(path.join(dir, `${md.storage_path}.txt`), "utf8"), notes,
    "the extracted text is stored beside the bytes");

  const text = await fetch(`${base}/api/assets/${md.id}/text`);
  assert.equal(text.status, 200);
  assert.equal(text.headers.get("content-type"), "text/plain; charset=utf-8");
  assert.equal(text.headers.get("x-content-type-options"), "nosniff");
  assert.equal(await text.text(), notes);

  // bytes that are not text: no sidecar, no /text, and re-running extraction changes nothing
  const blob = await (await upload(base, "CMP-0001", Buffer.from([0x68, 0x00, 0x69]), {
    "x-filename": "blob.bin",
  })).json();
  assert.equal(blob.text_chars, 0);
  assert.equal(blob.text_method, "none");
  assert.ok(!fs.existsSync(path.join(dir, `${blob.storage_path}.txt`)), "no sidecar for binary bytes");
  assert.equal((await fetch(`${base}/api/assets/${blob.id}/text`)).status, 404);

  const again = await fetch(`${base}/api/assets/${blob.id}/extract`, { method: "POST" });
  assert.equal(again.status, 200);
  const row = await again.json();
  assert.equal(row.text_chars, 0);
  assert.equal(row.text_method, "none");

  assert.equal((await fetch(`${base}/api/assets/CMP-0001-AST-009/text`)).status, 404, "unknown asset");
  assert.equal(
    (await fetch(`${base}/api/assets/CMP-0001-AST-009/extract`, { method: "POST" })).status,
    404,
    "unknown asset",
  );
});

test("POST /extract fills in text for a file uploaded before extraction existed", async (t) => {
  const { base, dir } = await start(t);
  await postCampaign(base, { name: "First" });
  const body = "MARKER-9090 was uploaded yesterday.";
  const asset = await (await upload(base, "CMP-0001", Buffer.from(body), {
    "x-filename": "old.txt",
  })).json();

  // pretend this row predates task 8: drop the sidecar and the columns
  fs.rmSync(path.join(dir, `${asset.storage_path}.txt`));
  const before = await fetch(`${base}/api/assets/${asset.id}/extract`, { method: "POST" });
  assert.ok(before.ok, `extract failed with ${before.status}`);
  const row = await before.json();
  assert.equal(row.text_chars, body.length);
  assert.equal(row.text_method, "utf8");
  assert.equal(await (await fetch(`${base}/api/assets/${asset.id}/text`)).text(), body);
});

// A stub OpenAI-compatible provider, so a run can produce a record with no network call.
async function stubLlm(t) {
  const server = http.createServer((req, res) => {
    req.resume().on("end", () => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ choices: [{ message: { content: "# Normalized brief\n" } }] }));
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => new Promise((r) => server.close(r)));
  return `http://127.0.0.1:${server.address().port}`;
}

const move = (base, id, body) =>
  fetch(`${base}/api/assets/${id}`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

test("an upload takes its folder from the x-folder header, sanitized", async (t) => {
  const { base } = await start(t);
  await postCampaign(base, { name: "First" });
  const folderOf = async (headers) =>
    (await (await upload(base, "CMP-0001", Buffer.from("x"),
      { "x-filename": "a.txt", ...headers })).json()).folder;

  assert.equal(await folderOf({ "x-folder": "Brand/Logos" }), "Brand/Logos");
  assert.equal(await folderOf({ "x-folder": "../a/..//b/./c" }), "a/b/c", "no escaping, no blanks");
  assert.equal(await folderOf({ "x-folder": "1/2/3/4/5/6/7/8/9/10" }), "1/2/3/4/5/6/7/8",
    "eight segments at most");
  assert.equal(await folderOf({ "x-folder": "sales report/Q1" }), "sales_report/Q1",
    "every segment goes through the filename rule");
  assert.equal(await folderOf({}), "", "no header means the campaign root");
});

test("PUT /api/assets/:id moves an upload without touching its bytes", async (t) => {
  const { base, dir } = await start(t);
  await postCampaign(base, { name: "First" });
  const asset = await (await upload(base, "CMP-0001", Buffer.from("hi"), {
    "x-filename": "note.txt", "x-folder": "Inbox",
  })).json();
  assert.equal(asset.folder, "Inbox");

  const moved = await (await move(base, asset.id, { folder: "Brand/Logos" })).json();
  assert.equal(moved.folder, "Brand/Logos");
  assert.equal(moved.storage_path, asset.storage_path, "the bytes stay where they are");
  assert.ok(fs.existsSync(path.join(dir, asset.storage_path)), "bytes still on disk");
  assert.ok(fs.existsSync(path.join(dir, `${asset.storage_path}.txt`)), "sidecar still on disk");
  assert.equal((await (await fetch(`${base}/api/assets/${asset.id}`)).json()).folder, "Brand/Logos");

  assert.equal((await (await move(base, asset.id, { folder: "../x" })).json()).folder, "x",
    "a move sanitizes like an upload does");
  assert.equal((await (await move(base, asset.id, { folder: "" })).json()).folder, "",
    "back to the campaign root");

  const bad = await move(base, asset.id, { folder: 7 });
  assert.equal(bad.status, 400);
  assert.ok((await bad.json()).error);
  assert.equal((await move(base, "CMP-0001-AST-009", { folder: "x" })).status, 404, "unknown asset");
});

test("a produced record lives under records/<process> and cannot be moved", async (t) => {
  const { base } = await start(t);
  await postCampaign(base, { name: "First" });
  await fetch(`${base}/api/keys/default`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      provider: "openai", api_key: "fk-test", model: "stub", base_url: await stubLlm(t),
    }),
  });

  const queued = await (await fetch(`${base}/api/campaigns/CMP-0001/run/input`,
    { method: "POST" })).json();
  let row = null;
  for (let i = 0; i < 200 && row?.status !== "READY FOR REVIEW"; i++) {
    await new Promise((r) => setTimeout(r, 50));
    row = await (await fetch(`${base}/api/runs/${queued.id}`)).json();
  }
  assert.equal(row.status, "READY FOR REVIEW", `run stuck at ${row && row.status}`);

  const record = await (await fetch(`${base}/api/assets/${row.output_asset_id}`)).json();
  assert.equal(record.kind, "record");
  assert.equal(record.folder, "records/input");

  const refused = await move(base, record.id, { folder: "Brand" });
  assert.equal(refused.status, 409);
  assert.equal((await refused.json()).error, "records cannot be moved");
  assert.equal((await (await fetch(`${base}/api/assets/${record.id}`)).json()).folder,
    "records/input", "a refused move changes nothing");
});
