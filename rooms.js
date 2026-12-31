// Cloud job rooms (#39): one CPU pod per job, oe-room-<job>, with its campaign's volume at /workspace,
// running cloudroom-core (room/Dockerfile). The engine reaches Core through Runpod's proxy with a
// per-room bearer token that lives only in the pod's env and <dataDir>/room-tokens/<job> (0600), never
// on the volume. The room stops itself after a run (room/entrypoint.sh); the next run starts it again,
// and a start that fails terminates it and makes it again from the same spec, once.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseKeys, scrub } from "./plugins/output-engine/lib/common.mjs";
import { campaignSecret, podOn, ROOM_KEYS, ROOM_USD, runpodFetch } from "./cloud.js";
import { fail } from "./errors.js";
import { openS3, pool, UA } from "./s3.js";


export function openRooms(config, cloud) {
  const s3 = openS3(config);
  const nameOf = (job) => `oe-room-${job}`;
  const tokensDir = path.resolve(config.dataDir, "room-tokens");
  const tokenOf = (job) => { try { return fs.readFileSync(path.join(tokensDir, job), "utf8"); } catch { return null; } };
  const keys = () => parseKeys(config.keysFile).keys;
  const closing = new AbortController(); // close() ends every call and stream
  const idleSince = new Map(); // reap: pod id → when it was first seen running with no run here
  const urlOf = (pod) => config.roomUrl.replace("{pod}", pod);

  // one Core call; an error says nothing from keys.env, no campaign's OpenRouter key and not the token
  // (scrubbed before runpodFetch cuts it, so no part of a key survives the cut)
  const core = ({ pod, token }) => (method, route, body) => runpodFetch(urlOf(pod) + route, { key: token, method,
    body, what: `Core ${method} ${route}`,
    hide: (s) => scrub(s, [token, ...Object.values(keys()), ...cloud.campaignKeys()]),
    signal: AbortSignal.any([closing.signal, AbortSignal.timeout(30_000)]) });

  const spec = (c, job, token) => ({ name: nameOf(job), computeType: "CPU", cpuFlavorIds: ["cpu3g"], vcpuCount: 2,
      ...podOn(c.state.volume), imageName: config.roomImage, containerDiskInGb: 20, ports: ["9840/http"],
      // keys only as Runpod secret refs; Claude's token reaches Core through its sign-in call instead
      // the room's own spend ledger, one per job (one writer per folder); spend.json beside it is the
      // cap the engine puts there before each run
      // the volume's id and datacenter: what a render's GPU pods mount (room/render-job.mjs)
      env: { CLOUDROOM_TOKEN: token, OE_JOB: job, OE_SPEND_LEDGER: `/workspace/jobs/${job}/spend.jsonl`,
        OE_VOLUME_ID: c.state.volume.id, OE_DATA_CENTER: c.state.volume.dataCenter,
        OE_ROOM_TIMEOUT_S: String(Math.round(config.roomTimeoutMs / 1000)),
        OPENROUTER_API_KEY: `{{ RUNPOD_SECRET_${campaignSecret(`${c.org}/${c.campaign}`)} }}`,
        ...Object.fromEntries(ROOM_KEYS.filter((k) => k !== "CLAUDE_CODE_OAUTH_TOKEN")
          .map((k) => [k, `{{ RUNPOD_SECRET_oe_${k} }}`])) } });

  // Core answers through the proxy once the pod is up and Core has started
  const ready = async (room, signal) => {
    for (const end = Date.now() + config.roomBootMs; ; await sleep(config.roomPollMs)) {
      try { return await core(room)("GET", "/v1/capabilities"); } catch (e) {
        if (signal?.aborted) throw fail(409, "stopped while the room came up");
        if (Date.now() >= end || closing.signal.aborted) throw fail(502, `room ${room.pod} never answered: ${e.message}`);
      }
    }
  };
  const make = async (c, job, hours) => {
    const token = crypto.randomBytes(32).toString("hex");
    fs.mkdirSync(tokensDir, { recursive: true, mode: 0o700 });
    // saved first: a pod whose create reply is lost is still reachable once found by name
    fs.writeFileSync(path.join(tokensDir, job), token, { mode: 0o600 });
    const pod = await cloud.createPod(spec(c, job, token), { usdPerHour: ROOM_USD, hours });
    return { pod: pod.id, token };
  };

  return {
    usd: ROOM_USD,
    cloudOf: cloud.cloudOf,
    // the job's room as { pod, token, running }, or null when there is none we can talk to
    find: async (job) => {
      const p = (await cloud.listPods()).find((p) => p.name === nameOf(job)), token = tokenOf(job);
      return p && token ? { pod: p.id, token, running: p.desiredStatus === "RUNNING" } : null;
    },
    // A running room for the job, Core answering: the stopped one started, else a new one.
    // onPod(id) hears each pod it uses, so a stop can reach it before Core answers; after signal
    // aborts (the user stopped) it makes no new pod.
    up: async (c, job, hours, onPod, signal) => {
      const old = (await cloud.listPods()).find((p) => p.name === nameOf(job)), token = tokenOf(job);
      if (old && token) {
        try {
          if (old.desiredStatus !== "RUNNING") await cloud.startPod(old.id, { usdPerHour: ROOM_USD, hours });
          onPod(old.id);
          await ready({ pod: old.id, token }, signal);
          return { pod: old.id, token };
        } catch (e) {
          if (e.status === 402 || signal?.aborted) throw e;
          console.error(`room ${nameOf(job)}: start failed, making it again: ${e.message}`);
        }
      }
      if (old) await cloud.removePod(old.id);
      if (signal?.aborted) throw fail(409, "stopped while the room came up");
      const room = await make(c, job, hours);
      onPod(room.pod);
      await ready(room, signal);
      return room;
    },
    // whether Core has the session (a restart's question: did the prompt go in?)
    hasSession: (room, sid) => core(room)("GET", `/v1/sessions/${sid}`).then(() => true,
      (e) => { if (/HTTP 404/.test(e.message)) return false; throw e; }),
    // what a room's output may never carry: its token and the campaign's own OpenRouter key
    secretsOf: (job, ref) => [tokenOf(job), cloud.campaignKeyOf(ref)].filter(Boolean),
    // the room's gate cap for the next run: jobs/<job>/spend.json on the volume
    putCap: (c, job, cap) => s3.put(c.state.volume, `jobs/${job}/spend.json`, JSON.stringify({ cap })),
    // a render run's request for room/render-job.mjs, jobs/<job>/runs/<n>/render.json, and its product
    // entry (product: the Mac snapshot's folder), which may have joined the snapshot after the volume got it
    // ponytail: the whole entry every render run; a size check first if models get big
    putRender: async (c, job, n, request, product) => {
      const files = fs.readdirSync(product, { recursive: true, withFileTypes: true }).filter((e) => e.isFile())
        .map((e) => path.relative(product, path.join(e.parentPath, e.name)).split(path.sep).join("/"));
      await pool(files, 8, (f) => s3.put(c.state.volume, `brand-kit-snapshot/products/${path.basename(product)}/${f}`,
        fs.readFileSync(path.join(product, f))));
      await s3.put(c.state.volume, `jobs/${job}/runs/${n}/render.json`, JSON.stringify(request));
    },
    // whether run n's run.json is on the volume yet
    hasRunJson: async (c, job, n) => (await s3.read(c.state.volume, `jobs/${job}/runs/${n}/run.json`)) !== null,
    // the room gate's ledger on the volume, or null
    readLedger: async (c, job) => (await s3.read(c.state.volume, `jobs/${job}/spend.jsonl`))?.toString("utf8") ?? null,
    // archive: the token files of rooms that are gone
    forget: (jobs) => { for (const j of jobs) fs.rmSync(path.join(tokensDir, j), { force: true }); },
    // The backstop for every stop that didn't happen: a RUNNING oe-room- pod that no run in this engine
    // holds (live: job ids), seen so for longer than roomBootMs, is stopped, or removed if the stop
    // fails. pods: one listing shared with the render reaper. Resolves to the ids it reaped.
    reap: async (pods, live) => {
      const now = Date.now(), reaped = [];
      for (const p of pods) {
        const orphan = p.name?.startsWith("oe-room-") && p.desiredStatus === "RUNNING" && !live.has(p.name.slice(8));
        if (!orphan) { idleSince.delete(p.id); continue; }
        if (!idleSince.has(p.id)) idleSince.set(p.id, now);
        if (now - idleSince.get(p.id) < config.roomBootMs) continue;
        try { await cloud.stopPod(p.id); } catch (e) {
          console.error(`reaping room ${p.name}: stop failed, removing it: ${e.message}`);
          try { await cloud.removePod(p.id); } catch (e2) { console.error(`reaping room ${p.name}:`, e2.message); continue; }
        }
        idleSince.delete(p.id);
        reaped.push(p.id);
      }
      return reaped;
    },
    // signs Core in and prompts the run's session; request ids are fixed per run, so a retry repeats nothing
    begin: async (room, job, n, text) => {
      const call = core(room), oauth = keys().CLAUDE_CODE_OAUTH_TOKEN;
      if (!oauth) throw fail(503, "CLAUDE_CODE_OAUTH_TOKEN is missing from keys.env");
      await call("POST", "/v1/accounts/claude/token", { request_id: `signin-${job}-r${n}`, token: oauth });
      const { session_id: sid } = await call("POST", "/v1/sessions", { request_id: `${job}-r${n}`, harness: "claude-code" });
      await call("POST", `/v1/sessions/${sid}/prompts`, { request_id: `${job}-r${n}-p0`, text });
      return sid;
    },
    sessionOf: (job, n) => `cr_${job}-r${n}`,
    tell: (room, sid, requestId, text) => core(room)("POST", `/v1/sessions/${sid}/prompts`, { request_id: requestId, text }),
    interrupt: (room, sid, target) => core(room)("POST", `/v1/sessions/${sid}/interrupt`,
      { request_id: `stop-${crypto.randomBytes(4).toString("hex")}`, target_request_id: target }),
    // retried with backoff; a pod that is gone is stopped. The reaper catches what this can't.
    stopPod: async (room) => {
      for (let i = 0; ; i++) {
        try { return await cloud.stopPod(room.pod); } catch (e) {
          if (e.httpStatus === 404) return;
          if (i >= 3 || closing.signal.aborted) throw e;
          await sleep(config.roomPollMs * 2 ** i);
        }
      }
    },
    // Follows the session's records from sequence `after` until signal aborts, reconnecting with
    // Last-Event-ID (Cloudflare cuts a proxied stream at 100 s). Between connections it asks Runpod:
    // a pod EXITED or gone for one pull interval + roomGoneGraceMs (run.json had its chance to land)
    // calls onGone() and ends.
    follow: async (room, sid, after, onRecord, signal, onGone) => {
      const stop = AbortSignal.any([closing.signal, signal]);
      let gone = null, told = false;
      while (!stop.aborted) {
        try {
          const res = await fetch(`${urlOf(room.pod)}/v1/sessions/${sid}/stream?after=${after}`, { signal: stop,
            headers: { authorization: `Bearer ${room.token}`, "user-agent": UA, accept: "text/event-stream",
              "last-event-id": String(after) } });
          // a wrong token or an unknown session won't mend by asking again: said once
          if ([401, 403, 404].includes(res.status) && !told) {
            told = true;
            console.error(`room ${room.pod}: stream of ${sid} -> HTTP ${res.status}`);
          }
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          let buf = "";
          for await (const chunk of res.body.pipeThrough(new TextDecoderStream())) {
            buf += chunk;
            for (let i; (i = buf.indexOf("\n\n")) >= 0; buf = buf.slice(i + 2)) {
              const block = buf.slice(0, i);
              const data = block.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.replace(/^data: ?/, "")).join("\n");
              let rec;
              try { rec = JSON.parse(data); } catch { continue; }
              after = Number(/^id: ?(\d+)$/m.exec(block)?.[1] ?? rec.sequence) || after;
              onRecord(rec, after);
            }
          }
        } catch {} // a cut, a stopped room: try again
        if (stop.aborted) break;
        const up = await cloud.getPod(room.pod).then((p) => p.desiredStatus === "RUNNING",
          (e) => e.httpStatus === 404 ? false : null); // null: Runpod can't say right now
        if (up === false) {
          gone ??= Date.now();
          // onGone answers false while run.json is on its way: the clock starts again
          if (Date.now() - gone >= config.pullEveryMs + config.roomGoneGraceMs) {
            if (await onGone()) return;
            gone = Date.now();
          }
        } else if (up) gone = null;
        await sleep(config.roomPollMs);
      }
    },
    close: () => closing.abort(),
  };
}
