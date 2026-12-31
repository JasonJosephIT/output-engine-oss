// A fake Runpod S3 API: path-style /<bucket>/<key> served from <dir>/<bucket>/<key>. It checks every
// request's SigV4 signature against the secret (403 otherwise), records { method, key, range, query },
// answers HEAD, GET (with Range: bytes=N-) and PUT, refuses any query (a LIST), and cuts the body of
// a key in `cut` halfway, once, answers 429 once for a key in `busy`, and holds a key in `slow` for
// 300 ms. `open` counts the answers
// still being sent. onRequest(call) runs before each answer.
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

export const S3_ACCESS = "s3-access-0123456789", S3_SECRET = "s3-secret-0123456789";

const hmac = (k, s) => crypto.createHmac("sha256", k).update(s).digest();
// AWS's canonical URI: each segment of the decoded key encoded, only A-Z a-z 0-9 - _ . ~ left bare
const awsPath = (p) => p.split("/").map((s) => [...Buffer.from(decodeURIComponent(s))]
  .map((b) => /[A-Za-z0-9\-_.~]/.test(String.fromCharCode(b)) ? String.fromCharCode(b)
    : "%" + b.toString(16).toUpperCase().padStart(2, "0")).join("")).join("/");
const signature = (req, secret) => {
  const m = /^AWS4-HMAC-SHA256 Credential=([^/]+)\/(\d{8})\/([^/]+)\/s3\/aws4_request, SignedHeaders=([^,]+), Signature=([0-9a-f]{64})$/
    .exec(req.headers.authorization || "");
  if (!m) return false;
  const [, access, day, region, signed, sig] = m, names = signed.split(";");
  if (access !== S3_ACCESS || !names.includes("host") || !names.includes("x-amz-date")) return false;
  const [p, q = ""] = req.url.split("?");
  const canon = [req.method, awsPath(p), q, ...names.map((n) => `${n}:${req.headers[n]}`), "", signed,
    req.headers["x-amz-content-sha256"]].join("\n");
  const scope = `${day}/${region}/s3/aws4_request`;
  const toSign = ["AWS4-HMAC-SHA256", req.headers["x-amz-date"], scope,
    crypto.createHash("sha256").update(canon).digest("hex")].join("\n");
  let k = "AWS4" + secret;
  for (const part of [day, region, "s3", "aws4_request"]) k = hmac(k, part);
  return crypto.createHmac("sha256", k).update(toSign).digest("hex") === sig;
};

export const fakeS3 = async (t, { onRequest } = {}) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "output-s3-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const calls = [], cut = new Set(), busy = new Set(), slow = new Set(), state = { open: 0 };
  const server = http.createServer((req, res) => {
    const [p, query] = req.url.split("?");
    const key = decodeURIComponent(p.slice(1));
    const call = { method: req.method, key, range: req.headers.range ?? null, query: query ?? null };
    calls.push(call);
    onRequest?.(call);
    if (!signature(req, S3_SECRET)) return res.writeHead(403).end("<Error>SignatureDoesNotMatch</Error>");
    if (query !== undefined || !key.includes("/")) return res.writeHead(400).end("no LIST here");
    const file = path.join(dir, key);
    if (req.method === "PUT") {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      return req.pipe(fs.createWriteStream(file)).on("finish", () => res.writeHead(200).end());
    }
    if (busy.delete(key)) return res.writeHead(429).end("<Error>SlowDown</Error>");
    if (!fs.existsSync(file)) return res.writeHead(404).end("<Error>NoSuchKey</Error>");
    const body = fs.readFileSync(file);
    if (req.method === "HEAD") return res.writeHead(200, { "content-length": body.length }).end();
    const from = Number(/^bytes=(\d+)-$/.exec(req.headers.range ?? "")?.[1] ?? 0);
    if (from >= body.length && from > 0) return res.writeHead(416).end();
    const part = body.subarray(from);
    res.writeHead(from ? 206 : 200, { "content-length": part.length,
      ...from && { "content-range": `bytes ${from}-${body.length - 1}/${body.length}` } });
    state.open++;
    res.on("close", () => state.open--);
    if (slow.has(key)) return setTimeout(() => res.end(part), 300);
    if (cut.delete(key)) {
      res.write(part.subarray(0, part.length >> 1));
      return setTimeout(() => res.destroy(), 20);
    }
    res.end(part);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => new Promise((r) => { server.closeAllConnections(); server.close(r); }));
  // puts a file on the fake volume
  const put = (key, content) => {
    fs.mkdirSync(path.dirname(path.join(dir, key)), { recursive: true });
    fs.writeFileSync(path.join(dir, key), content);
  };
  return { calls, cut, busy, slow, state, dir, put, url: `http://127.0.0.1:${server.address().port}` };
};
