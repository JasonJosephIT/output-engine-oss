// Runpod's S3 API, signed by hand (SigV4, port of #12's run.py): bucket = the network volume id,
// region = its datacenter, path-style URLs. Keys RUNPOD_S3_ACCESS_KEY / RUNPOD_S3_SECRET from
// keys.env, Mac only. Never a LIST: a key is always named (a bucket-level path would also need no
// trailing slash, Runpod refuses one).
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { parseKeys, scrub } from "./plugins/output-engine/lib/common.mjs";
import { fail } from "./errors.js";

// Cloudflare in front of Runpod refuses library User-Agents (error 1010)
export const UA = "output-engine/0.1";
const hmac = (k, s) => crypto.createHmac("sha256", k).update(s).digest();
// each segment encoded, only A-Z a-z 0-9 - _ . ~ left bare
const enc = (key) => key.split("/").map((s) => encodeURIComponent(s)
  .replace(/[!'()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase())).join("/");
const size = (f) => { try { return fs.statSync(f).size; } catch { return 0; } };

// runs f over list, n at a time; after a failure no new item starts, and the first error is thrown
// only once every running f has ended (so nothing still writes when the caller retries)
export const pool = async (list, n, f) => {
  let i = 0, error;
  await Promise.all(Array.from({ length: Math.min(n, list.length) }, async () => {
    while (i < list.length && !error) {
      try { await f(list[i++]); } catch (e) { error ??= e; }
    }
  }));
  if (error) throw error;
};
// an answer that asking again won't change (a 404, a 400 InvalidArgument); everything else, a 403
// from clock skew or a keys.env being edited, a 408, a 429, a 5xx, a network error, is retried
const permanent = (message) => Object.assign(fail(502, message), { permanent: true });

export function openS3(config) {
  const keys = () => {
    const k = parseKeys(config.keysFile).keys;
    for (const n of ["RUNPOD_S3_ACCESS_KEY", "RUNPOD_S3_SECRET"])
      if (!k[n]) throw fail(503, `${n} is missing from keys.env`);
    return k;
  };
  // an S3 error can echo the access key id: nothing from keys.env goes into a message
  const hide = (text) => scrub(text, Object.values(parseKeys(config.keysFile).keys));
  // vol: { id, dataCenter } from campaign.json
  const send = async (vol, method, key, { range, body } = {}) => {
    const k = keys(), url = new URL(config.s3Url), p = `/${vol.id}/${enc(key)}`;
    const amz = new Date().toISOString().replace(/[-:]|\.\d+/g, ""), day = amz.slice(0, 8);
    const h = { host: url.host, "x-amz-content-sha256": "UNSIGNED-PAYLOAD", "x-amz-date": amz };
    const signed = Object.keys(h).join(";"); // already sorted
    const canon = [method, p, "", ...Object.entries(h).map(([n, v]) => `${n}:${v}`), "", signed,
      "UNSIGNED-PAYLOAD"].join("\n");
    const scope = `${day}/${vol.dataCenter}/s3/aws4_request`;
    let sk = "AWS4" + k.RUNPOD_S3_SECRET;
    for (const part of [day, vol.dataCenter, "s3", "aws4_request"]) sk = hmac(sk, part);
    const sig = hmac(sk, ["AWS4-HMAC-SHA256", amz, scope,
      crypto.createHash("sha256").update(canon).digest("hex")].join("\n")).toString("hex");
    let res;
    try {
      res = await fetch(url.origin + p, { method, body, signal: AbortSignal.timeout(300_000),
        headers: { "x-amz-content-sha256": "UNSIGNED-PAYLOAD", "x-amz-date": amz, "user-agent": UA,
          authorization: `AWS4-HMAC-SHA256 Credential=${k.RUNPOD_S3_ACCESS_KEY}/${scope}, ` +
            `SignedHeaders=${signed}, Signature=${sig}`, ...range && { range } } });
    } catch (e) { throw fail(502, hide(`${method} ${p} failed: ${e.cause?.code || e.message}`)); }
    if (res.status === 404 || res.status === 416) await res.body?.cancel();
    else if (!res.ok) {
      const text = await res.text();
      const message = hide(`${method} ${p} -> HTTP ${res.status}: ${text}`).slice(0, 300);
      throw res.status === 400 && text.includes("InvalidArgument") ? permanent(message) : fail(502, message);
    }
    return res;
  };

  return {
    // a small object's body, or null when there is no such key
    read: async (vol, key) => {
      const res = await send(vol, "GET", key);
      return res.status === 404 ? null : Buffer.from(await res.arrayBuffer());
    },
    // Downloads to dest via dest.part, resuming a cut transfer with Range; renamed only when whole
    // (bytes: its size, from a manifest). A dest already that size is skipped.
    get: async (vol, key, dest, bytes) => {
      if (size(dest) === bytes && fs.existsSync(dest)) return;
      const part = dest + ".part";
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      for (let tries = 1; ; tries++) {
        try {
          let have = size(part);
          if (have > bytes) fs.rmSync(part), have = 0;
          if (have < bytes) {
            const res = await send(vol, "GET", key, { range: have ? `bytes=${have}-` : undefined });
            if (res.status === 404) throw permanent(`GET ${key} -> HTTP 404: no such key`);
            // a 206 for any other offset is not this part's tail: start again from 0
            if (res.status === 206 && !res.headers.get("content-range")?.startsWith(`bytes ${have}-`)) {
              await res.body?.cancel();
              fs.rmSync(part, { force: true });
              throw fail(502, `GET ${key}: a 206 not from byte ${have}`);
            }
            // 416: the part already holds it all
            if (res.status !== 416) await pipeline(Readable.fromWeb(res.body),
              fs.createWriteStream(part, { flags: res.status === 206 ? "a" : "w" }));
          }
          if (size(part) !== bytes)
            throw fail(502, `GET ${key}: ${size(part)} of ${bytes} bytes`);
          return fs.renameSync(part, dest);
        } catch (e) { if (tries >= 3 || e.permanent) throw e; }
      }
    },
    put: async (vol, key, body) => { await send(vol, "PUT", key, { body }); },
  };
}
