// A fake Comfy Cloud v2: the endpoints comfy.js calls. Every
// /api call needs `Authorization: Bearer <key>` (401 otherwise). It records { method, path, key, type, body }
// per request in `calls`. A job is queued, then running, then `finish` ("succeeded" by default), with
// execution_ms 2000 and two outputs: an image and a latent. The first poll answers 429 with Retry-After 0.
// An output's content URL redirects to /signed/<name>, which refuses any Authorization header. `plan`
// false answers a submit 403 as a free account does. The returned object's fields break it while a test runs: `drop`
// polls end in a dropped socket (counted down), `dropSubmit` takes the job but drops the answer, `gone` is a 404 for the
// job, `finish` its last status.
import http from "node:http";

export const COMFY_KEY = "comfy-key-0123456789";
export const PNG = Buffer.from("89504e470d0a1a0a-fake-png");

export async function fakeComfy(t, { finish = "succeeded", plan = true } = {}) {
  const calls = [], fake = { calls, finish, drop: 0, dropSubmit: false, gone: false };
  let polls = 0;
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = Buffer.concat(chunks), url = new URL(req.url, "http://x"), base = `http://127.0.0.1:${server.address().port}`;
    calls.push({ method: req.method, path: url.pathname, key: req.headers.authorization ?? null,
      type: req.headers["content-type"] ?? null, idem: req.headers["idempotency-key"] ?? null,
      body: body.toString("latin1") });
    const json = (status, v, headers = {}) => {
      res.writeHead(status, { "content-type": "application/json", ...headers });
      res.end(JSON.stringify(v));
    };
    if (url.pathname.startsWith("/signed/")) {
      if (req.headers.authorization) return json(400, { error: "auth sent to storage" });
      res.writeHead(200, { "content-type": "image/png" });
      return res.end(PNG);
    }
    if (req.headers.authorization !== `Bearer ${COMFY_KEY}`) return json(401, { error: { code: "unauthorized" } });
    const job = (status) => ({ id: "j-1", status, urls: { self: `${base}/api/v2/jobs/j-1`,
      cancel: `${base}/api/v2/jobs/j-1/cancel` },
      ...status === fake.finish && { metrics: { queue_ms: 900, execution_ms: 2000 },
        outputs: [{ id: "a-out", name: "oe_00001_.png", type: "image", content_type: "image/png",
          url: `${base}/api/v2/assets/a-out/content` }, { id: "a-lat", name: "x.latent", type: "latent",
          url: `${base}/api/v2/assets/a-lat/content` }] },
      ...status === "failed" && { error: { code: "execution_error", message: "ModelDownloadError: tiny.safetensors" } } });
    if (req.method === "POST" && url.pathname === "/api/v2/assets") {
      // as Cloud does: content_type must come before the file part
      const text = body.toString("latin1"), ct = text.indexOf('name="content_type"'), file = text.indexOf('name="file"');
      if (ct < 0 || ct > file) return json(422, { error: { code: "invalid_body",
        message: "content_type is required and must be sent before the file field" } });
      return json(201, { id: "a-in-1" });
    }
    if (req.method === "POST" && url.pathname === "/api/v2/jobs") {
      if (!plan) return json(403, { error: { code: "forbidden",
        message: "API key authentication is not available for free tier accounts" } });
      if (fake.dropSubmit) return req.socket.destroy();
      return json(201, job("queued"));
    }
    if (req.method === "POST" && url.pathname === "/api/v2/jobs/j-1/cancel") return json(200, job("canceling"));
    if (url.pathname === "/api/v2/jobs/j-1") {
      if (fake.gone) return json(404, { error: { code: "not_found" } });
      if (fake.drop > 0) return fake.drop--, req.socket.destroy();
      if (++polls === 1) return json(429, { error: { code: "rate_limited" } }, { "retry-after": "0" });
      return json(200, job(polls === 2 ? "running" : fake.finish));
    }
    if (url.pathname === "/api/v2/assets/a-out/content") {
      res.writeHead(302, { location: `${base}/signed/oe_00001_.png` });
      return res.end();
    }
    json(404, { error: { code: "not_found" } });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => new Promise((r) => server.close(r)));
  return Object.assign(fake, { url: `http://127.0.0.1:${server.address().port}` });
}
