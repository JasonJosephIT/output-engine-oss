// One-shot GPU render pods (#38): one pod per render request, no warm pool. The caller has put the
// finished .blend and request.json on the campaign volume at renders/<rid>/; the pod runs
// render.py --supervise there and removes itself, the engine removes it in a finally, and the
// reaper catches any pod both missed.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseKeys, reserve, round, settle } from "./plugins/output-engine/lib/common.mjs";
import { podOn } from "./cloud.js";
import { fail } from "./errors.js";

// Secure Cloud $/h in fallback order. Check these against Runpod before trusting them: the 4090 and
// RTX PRO 4500 prices are the #12 findings' (2026-10-15), the 5090's is a guess.
const GPUS = [["NVIDIA GeForce RTX 4090", 0.89], ["NVIDIA GeForce RTX 5090", 0.99],
  ["NVIDIA RTX PRO 4500 Blackwell", 0.72]];
const WORST = Math.max(...GPUS.map(([, usd]) => usd));
// what one GPU render may cost at most: the dearest GPU for the render timeout plus a pod's boot
// the pods one render request may take: one infra retry when a pod ends without a result
export const PODS = 2;
export const gpuWorst = (config) => round(WORST * (config.renderTimeoutMs + config.podBootMs) / 3_600_000);
// A pod's name says when it was made and its request's timeout_s, so the reaper needs no state:
// oe-render-<created epoch s>-<timeout_s>-<rid>-<6 hex>, unique so a lost create can be found by name
const NAME = /^oe-render-(\d+)-(\d+)-/;
// Runpod's answer when a GPU type has no stock: "There are no instances currently available"
const noCapacity = (e) => /currently available|capacity/i.test(e.message);
// where the engine notes that it has made render pods, so it keeps reaping after the last cloud campaign
export const podsMarker = (config) => path.join(config.dataDir, "render-pods");

export function openGpu(config, cloud) {
  // the ids of the pods this process has up, so a stop can remove them (room/render-job.mjs)
  const live = new Set();

  // One pod from create to removal, its worst case reserved first and its actual settled after (and
  // added to paid.usd): { result, gpu, podId }, or { lost } when it ended without a result.json of its own.
  const attempt = async (c, rid, dir, timeoutS, readJson, paid, job, run) => {
    const hours = (timeoutS * 1000 + config.podBootMs) / 3_600_000, worst = round(WORST * hours);
    const ledger = path.join(c.dir, "spend.jsonl");
    const sp = reserve({ ledger, usd: worst, provider: "runpod", job, run, note: `GPU render ${rid}`,
      secrets: Object.values(parseKeys(config.keysFile).keys) });
    let pod, gpu, price = 0, unsure = false, t0 = Date.now();
    try {
      fs.mkdirSync(config.dataDir, { recursive: true });
      fs.writeFileSync(podsMarker(config), "");
      for (const [type, usd] of GPUS) {
        const spec = { name: `oe-render-${Math.floor(Date.now() / 1000)}-${timeoutS}-${rid}-` +
          crypto.randomBytes(3).toString("hex"), computeType: "GPU",
          gpuCount: 1, gpuTypeIds: [type], ...podOn(c.state.volume), imageName: config.renderImage,
          containerDiskInGb: 10, ports: [],
          dockerStartCmd: ["python3", "/opt/oe/render.py", "--supervise", `/workspace/${dir}`], env: {} };
        // render pods get none of our keys (createPod checks; the pod-scoped RUNPOD_API_KEY is Runpod's own)
        [gpu, price, t0] = [type, usd, Date.now()];
        try { pod = await cloud.createPod(spec, { usdPerHour: usd, hours }); } catch (e) {
          if (noCapacity(e)) continue;
          // no HTTP answer (a cut-off reply, a timeout): the pod may exist anyway
          if (!e.httpStatus) {
            pod = (await cloud.listPods().catch(() => { unsure = true; return []; })).find((p) => p.name === spec.name);
          }
          throw e;
        }
        break;
      }
      if (pod) live.add(pod.id);
      if (!pod) throw fail(503, `no GPU capacity in ${c.state.volume.dataCenter}: ${GPUS.map(([t]) => t).join(", ")}`);
      // a hung readJson counts as no result for this poll
      const read = () => Promise.race([readJson(`${dir}/result.json`).catch(() => null),
        sleep(config.podPollMs).then(() => null)]);
      for (const end = t0 + hours * 3_600_000; Date.now() < end; await sleep(config.podPollMs)) {
        // gone first, then the result: a pod that wrote its result and removed itself still counts
        const gone = await cloud.getPod(pod.id).then((p) => p.desiredStatus === "EXITED",
          (e) => e.httpStatus === 404);
        // a result.json left by an earlier pod for this rid is not this pod's
        const result = await read();
        if (result?.pod_id === pod.id) return { result, gpu, podId: pod.id };
        if (gone) return { lost: "the pod went away without a result.json" };
      }
      return { lost: `no result.json within ${Math.round(hours * 3600)} s` };
    } finally {
      if (pod) await cloud.removePod(pod.id).then(() => live.delete(pod.id), (e) => {
        // it bills until it removes itself or is reaped: record the worst case
        unsure = true;
        console.error(`removing render pod ${pod.id}:`, e.message);
      });
      const usd = unsure ? worst : pod ? round(price * (Date.now() - t0) / 3_600_000) : 0;
      paid.usd = round(paid.usd + usd);
      settle({ ledger, id: sp, usd });
    }
  };

  return {
    live,
    // spec is the request.json already on the volume at dir (default renders/<rid>; timeout_s is used).
    // One infra retry when a pod ends without a result of its own; a failed or timeout result goes back
    // as it is (quality retries are the caller's). Resolves to { result, gpu, podId, usd: what its pods
    // cost }; a failure carries that usd too. job, run: whose run the spend is (null for none).
    renderOnPod: async ({ campaign, rid, dir = `renders/${rid}`, spec, readJson, job = null, run = null }) => {
      const c = cloud.cloudOf(campaign);
      if (!c?.state.volume) throw fail(409, `${campaign} is not a cloud campaign`);
      if (!/^[\w-]+$/.test(rid)) throw fail(400, "rid must be letters, digits, _ or -");
      if (!(Number.isInteger(spec?.timeout_s) && spec.timeout_s > 0))
        throw fail(400, "spec.timeout_s must be a whole number of seconds > 0");
      if (!dir.split("/").every((s) => /^[\w.-]+$/.test(s) && s !== "." && s !== ".."))
        throw fail(400, "dir must be a relative path on the volume");
      const paid = { usd: 0 };
      try {
        let out = await attempt(c, rid, dir, spec.timeout_s, readJson, paid, job, run);
        if (out.lost) out = await attempt(c, rid, dir, spec.timeout_s, readJson, paid, job, run);
        if (out.lost) throw fail(502, `GPU render ${rid}: ${out.lost}, twice`);
        return { ...out, usd: paid.usd };
      } catch (e) { throw Object.assign(e, { usd: paid.usd }); }
    },
    // Removes every oe-render- pod past its request's timeout + the boot allowance, or whose name
    // doesn't say. Resolves to the ids it removed; one it can't remove waits for the next round.
    reapPods: async (pods) => {
      const now = Date.now() / 1000, reaped = [];
      for (const p of pods) {
        if (!p.name?.startsWith("oe-render-")) continue;
        const m = NAME.exec(p.name);
        if (m && now < Number(m[1]) + Number(m[2]) + config.podBootMs / 1000) continue;
        try {
          await cloud.removePod(p.id);
          reaped.push(p.id);
        } catch (e) { console.error(`reaping render pod ${p.id}:`, e.message); }
      }
      return reaped;
    },
  };
}
