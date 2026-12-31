import { test } from "node:test";
import assert from "node:assert";
import { allowed } from "../allow.js";

test("the renderer may reach only /api/ paths, with GET, POST or PATCH", () => {
  for (const [m, p] of [["GET", "/api/orgs"], ["POST", "/api/jobs/job-1/run"], ["PATCH", "/api/jobs/job-1"]])
    assert.ok(allowed(m, p), `${m} ${p}`);
  for (const [m, p] of [["POST", "/mcp"], ["GET", "/"], ["DELETE", "/api/mcp/1"], ["PUT", "/api/keys/a"],
    ["GET", "api/orgs"], ["GET", "//evil/api/"], ["GET", "/api/../mcp"], [undefined, "/api/orgs"], ["GET", 42]])
    assert.ok(!allowed(m, p), `${m} ${p}`);
});
