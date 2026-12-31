import { test } from "node:test";
import assert from "node:assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createServer } from "../server.js";

test("createServer takes a config object and stores its data under config.dataDir", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "output-config-"));
  const dataDir = path.join(root, "data");
  const server = createServer({ dataDir, orgRoot: path.join(root, "orgs"),
    tokenFile: null, runpodUrl: "http://127.0.0.1:1" });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => new Promise((r) => server.close(r)));

  const res = await fetch(`http://127.0.0.1:${server.address().port}/api/campaigns`);
  assert.strictEqual(res.status, 200);
  assert.deepStrictEqual(await res.json(), []);
  assert.ok(fs.existsSync(path.join(dataDir, "output.db")));
});
