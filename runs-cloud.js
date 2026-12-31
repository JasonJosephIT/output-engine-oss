// Cloud runs (#39): every run of a cloud campaign's job goes to the job's room (rooms.js), a render job's
// render too (#43: its session runs room/render-job.mjs). The room
// writes the package on the volume and pull.js lands it (landCloud); meanwhile the session's records
// become the run's stream.jsonl, so Live and /stream work as for a Mac run.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fail } from "./errors.js";
import { podsMarker } from "./gpu.js";
import { files, land, ledgerOf, left, read, RUNNING } from "./job-files.js";
import { append, closeRun, ledgerLines, locked, reserve, round, scrub, settle, spent, SpendRefused }
  from "./plugins/output-engine/lib/common.mjs";

// the room's ledger lines that join the campaign's
const KINDS = ["reserve", "actual", "release", "refused"];

export function openCloudRuns({ config, events, live, dirOf, update, guard, close, keyValues, endRun, streamed, free,
  finalize }) {
  const rooms = config.rooms;
  // a job's cloud campaign, if it runs in a room: every run of a cloud campaign's job does (renders too),
  // and of a job sent to the cloud on its own (job.cloud)
  const cloudFor = (j) => {
    const c = rooms?.cloudOf(`${j.org}/${j.campaign}`);
    return c && (c.state.cloud === true || j.cloud === true) ? c : null;
  };
  const refOf = (id) => { const j = read(dirOf(id)); return `${j.org}/${j.campaign}`; };
  // what a cloud run's output is scrubbed of: keys.env, the room's token, the campaign's OpenRouter key
  const roomSecrets = (id, ref) => [...keyValues(), ...rooms?.secretsOf(id, ref) ?? []];

  // the room's hours, settled once at the elapsed time (when it lands, stops or fails)
  const settleRoom = (id, n) => {
    try {
      const dir = dirOf(id), r = read(dir).runs.find((r) => r.n === n);
      if (r?.roomSpend) settle({ ledger: ledgerOf(dir), id: r.roomSpend,
        usd: round(rooms.usd * (Date.now() - Date.parse(r.started)) / 3_600_000) });
    } catch (e) { if (!/already settled/.test(e.message)) console.error(`job ${id}: room spend:`, e.message); }
  };
  // The room gate's ledger (roomLedger: its text, from the volume) is mirrored beside job.json, and every
  // line of it not yet in the campaign's ledger joins it, keyed by kind and reservation id (a refusal by
  // its time), so a merge can run at every end of a run and repeats nothing.
  const mergeRoomSpend = (id, roomLedger) => {
    if (!roomLedger) return;
    const dir = dirOf(id), mirror = path.join(dir, "room-spend.jsonl"), ledger = ledgerOf(dir);
    fs.writeFileSync(mirror, roomLedger);
    const key = (e) => `${e.kind}:${e.id ?? e.ts}`;
    const theirs = ledgerLines(mirror).filter((e) => KINDS.includes(e.kind));
    locked(ledger, () => {
      const have = new Set(ledgerLines(ledger).map(key));
      for (const e of theirs) if (!have.has(key(e))) append(ledger, e);
    });
  };
  // Every end of a cloud run (land, stop, gone, failure) closes its ledger so: the room's spend merged,
  // the budget held for its gate given back (the merged lines are what it spent), its hours settled,
  // then closeRun settles anything else the run left open at its worst case.
  const endRoom = (id, n, roomLedger) => {
    const dir = dirOf(id), ledger = ledgerOf(dir);
    try { mergeRoomSpend(id, roomLedger); } catch (e) { console.error(`job ${id}: room spend:`, e.message); }
    const gate = read(dir).runs.find((r) => r.n === n)?.gateSpend;
    try { if (gate) settle({ ledger, id: gate, usd: 0 }); }
    catch (e) { if (!/already settled/.test(e.message)) console.error(`job ${id}: room budget:`, e.message); }
    settleRoom(id, n);
    try { closeRun({ ledger, job: id, run: n }); } catch (e) { console.error(`job ${id}: spend ledger:`, e.message); }
  };
  // the room gate's ledger from the volume, or null (a failed fetch still ends the run; the next end
  // merges what it missed)
  const roomLedgerOf = async (id) => {
    try {
      const c = rooms?.cloudOf(refOf(id));
      return c ? await rooms.readLedger(c, id) : null;
    } catch (e) { console.error(`job ${id}: room spend:`, e.message); return null; }
  };
  // a cloud run that failed, once the room's ledger is in: the run ends failed, if it is still the job's
  // live run (exit: what its record says, if anything)
  const failRun = (id, n, error, { only = RUNNING, exit = 1 } = {}) => roomLedgerOf(id).then((roomLedger) =>
    endRun(id, n, { exit, only, closeLedger: () => endRoom(id, n, roomLedger) }, (j, r) => {
      j.state = r.ask?.before ?? "failed";
      j.error = error;
    }));
  // what the campaign's ledger holds for the room's gate: the room's own lines so far
  const roomPast = (id) => {
    const r = spent(path.join(dirOf(id), "room-spend.jsonl"));
    return round(r.spent + r.reserved);
  };

  // A cloud run's live entry: tell prompts the session, stop interrupts its turn and stops the pod.
  // handle.room ({ pod, token }) is set once Core answers.
  const cloudLive = (id, n) => {
    const ctl = new AbortController(), sid = rooms.sessionOf(id, n), ref = refOf(id);
    const cwd = path.join(dirOf(id), "runs", String(n));
    const onRecord = (rec, seq) => {
      const line = scrub(typeof rec.native === "string" ? rec.native : JSON.stringify(rec), roomSecrets(id, ref));
      fs.appendFileSync(path.join(cwd, "stream.jsonl"), line + "\n");
      fs.writeFileSync(path.join(cwd, ".seq"), String(seq)); // where a restart picks the stream up
      events.emit("line", id, line);
      try { streamed(id, JSON.parse(line)); } catch {}
    };
    const handle = { cloud: true, room: null, last: `${id}-r${n}-p0`, signal: ctl.signal,
      // the Mac is done with this run: the stream ends and the slot frees
      end: () => {
        ctl.abort();
        free(id, handle);
      },
      follow: (room, after) => rooms.follow(room, sid, after, guard(id, onRecord), ctl.signal, handle.gone),
      // The room stopped: unless the puller is landing the run or its run.json is on the volume (then
      // false: ask again later), the run fails "room stopped without run.json" and ends (true).
      gone: async () => {
        if (ctl.signal.aborted) return true;
        try {
          const last = read(dirOf(id)).runs.at(-1), c = rooms.cloudOf(ref);
          if (last?.n === n && last.landing) return false;
          if (c && await rooms.hasRunJson(c, id, n)) return false;
          if (ctl.signal.aborted) return true;
          handle.end();
          await failRun(id, n, "room stopped without run.json");
        } catch (e) { console.error(`job ${id}: room gone:`, e.message); return false; }
        return true;
      },
      tell: (message) => {
        if (!handle.room) throw fail(409, "the job's room is not up");
        handle.last = `${id}-r${n}-t${crypto.randomBytes(4).toString("hex")}`;
        return rooms.tell(handle.room, sid, handle.last, message);
      },
      stop: () => {
        handle.end();
        (async () => {
          const room = handle.room ?? await rooms.find(id);
          if (!room) return;
          await rooms.interrupt(room, sid, handle.last).catch(() => {}); // a room that is down can't answer
          await rooms.stopPod(room);
        })().catch((e) => console.error(`job ${id}: stopping its room (the reaper will):`, e.message));
        roomLedgerOf(id).then((roomLedger) => endRoom(id, n, roomLedger))
          .catch((e) => console.error(`job ${id}: spend ledger:`, e.message));
      } };
    live.set(id, handle);
    return handle;
  };

  // run n of a job, in its room (cloudState: its campaign's cloud state); prompt: what the session is told.
  // render: a render run's { request (render.json), product (the snapshot's entry) } for the volume.
  const start = (id, n, cloudState, prompt, render) => {
    const dir = dirOf(id), ledger = ledgerOf(dir), hours = config.roomTimeoutMs / 3_600_000;
    // the room's worst case: its hourly price for the whole run timeout (the room stops itself by then).
    // With nothing left for it the job waits for approve_spend, as a plan over what is left does.
    let roomSpend;
    try {
      roomSpend = reserve({ ledger, usd: round(rooms.usd * hours), provider: "runpod", job: id, run: n,
        note: `room oe-room-${id}`, secrets: keyValues() });
    } catch (e) {
      if (!(e instanceof SpendRefused)) throw e;
      return update(id, (j) => {
        close(j);
        j.state = "queued";
        j.needsApproval = { usd: round(rooms.usd * hours), remaining: left(dir) };
      });
    }
    // and its gate's budget: all the campaign has left is held for this run (provider room-gate), so
    // another run, here or in another room, can't spend it too; the room gets it plus its own past lines
    const budget = Math.max(0, left(dir));
    const gate = budget > 0 ? reserve({ ledger, usd: budget, provider: "room-gate", job: id, run: n,
      note: `room oe-room-${id}'s gate`, secrets: keyValues() }) : null;
    update(id, (j) => { Object.assign(j.runs.at(-1), { roomSpend, gateSpend: gate }); });
    const handle = cloudLive(id, n);
    (async () => {
      await rooms.putCap(cloudState, id, round(budget + roomPast(id)));
      if (render) {
        // the room makes render pods: the Mac's reaper keeps looking for them
        fs.mkdirSync(config.dataDir, { recursive: true });
        fs.writeFileSync(podsMarker(config), "");
        await rooms.putRender(cloudState, id, n, render.request, render.product);
      }
      const room = await rooms.up(cloudState, id, hours, (pod) => update(id, (j) => { j.runs.at(-1).pod = pod; }),
        handle.signal);
      if (handle.signal.aborted) return rooms.stopPod(room); // stopped while it came up
      handle.room = room;
      await rooms.begin(room, id, n, prompt);
      if (handle.signal.aborted) return;
      update(id, (j) => { if (j.runs.at(-1).n === n && j.state === "starting") j.state = "running"; });
      handle.follow(room, 0);
    })().catch((e) => {
      const pod = read(dir).runs.at(-1).pod;
      const stopIt = () => pod && rooms.stopPod({ pod })
        .catch((e2) => console.error(`job ${id}: stopping its room (the reaper will):`, e2.message));
      if (handle.signal.aborted) return stopIt(); // stopped while it came up
      handle.end();
      stopIt();
      return failRun(id, n, scrub(e.message, roomSecrets(id, refOf(id))));
    }).catch((e) => console.error(`job ${id}:`, e.message));
  };

  // a cloud run that was running before a restart: its stream again. A room that is down or gone
  // still has a grace for its run.json (follow's gone check), then the run fails.
  const attach = (id, n) => {
    const handle = cloudLive(id, n), seq = path.join(dirOf(id), "runs", String(n), ".seq");
    rooms.find(id).then((room) => {
      if (handle.signal.aborted) return;
      // no room to follow: the grace, asked again until the run lands or fails
      const later = () => setTimeout(async () => { if (!(await handle.gone())) later(); },
        config.pullEveryMs + config.roomGoneGraceMs).unref();
      if (!room) return later();
      handle.room = room;
      let after = 0;
      try { after = Number(fs.readFileSync(seq, "utf8")) || 0; } catch {}
      handle.follow(room, after);
    }).catch((e) => console.error(`job ${id}: finding its room:`, e.message));
  };
  // A cloud run still starting at a restart: if its room is up and Core has its session, the prompt
  // went in and the run goes on as running; else it fails (its room, untouched, stops itself).
  const resume = (id, n) => {
    const failIt = () => failRun(id, n, "engine restarted while its room was starting",
      { only: ["starting"], exit: undefined }).catch((e) => console.error(`job ${id}:`, e.message));
    if (!rooms) return failIt();
    (async () => {
      const room = await rooms.find(id);
      if (!room?.running || !await rooms.hasSession(room, rooms.sessionOf(id, n))) return failIt();
      update(id, (j) => { if (j.state === "starting") j.state = "running"; });
      attach(id, n);
    })().catch((e) => { console.error(`job ${id}: finding its room:`, e.message); failIt(); });
  };

  return {
    cloudFor, start, attach, resume,
    // pull.js is bringing run n's package down: the room-gone check leaves the run to it
    landing: (id, n) => update(id, (j) => { if (j.runs.at(-1)?.n === n) j.runs.at(-1).landing = true; }),
    // pull.js: a cloud run's package landed in runs/<n>/ with its run.json { status, error? }
    landCloud: (id, n, marker) => {
      const dir = dirOf(id), was = read(dir), last = was.runs.at(-1);
      if (live.get(id)?.cloud) live.get(id).end();
      // the room stops itself too; this is the engine's own stop, in case it doesn't
      if (last?.n === n && last.pod) rooms?.stopPod({ pod: last.pod })
        .catch((e) => console.error(`job ${id}: stopping its room (the reaper will):`, e.message));
      // pull.js fetched the room's ledger beside job.json
      let roomLedger = null;
      try { roomLedger = fs.readFileSync(path.join(dir, "room-spend.jsonl"), "utf8"); } catch {}
      const secrets = roomSecrets(id, `${was.org}/${was.campaign}`), done = marker.status === "done";
      // a render run (room/render-job.mjs): its cost (GPU pods, vision check) adds to the session's, and
      // its items come as the Mac's renders do: flagged ones say so, and with render review off and
      // nothing flagged the job finalizes (a re-render, ask.render, goes to review as its new versions)
      const render = was.render?.kind && (!last?.ask || last.ask.render);
      const cost = render && typeof marker.cost === "number" && marker.cost >= 0 ? round(last.cost + marker.cost) : undefined;
      const flagged = new Set((Array.isArray(marker.items) ? marker.items : [])
        .filter((i) => typeof i?.file === "string" && i.flagged).map((i) => i.file));
      const cwd = path.join(dir, "runs", String(n));
      const out = endRun(id, n, { secrets, exit: done ? 0 : 1, agent: true, only: RUNNING, cost,
        closeLedger: () => endRoom(id, n, roomLedger) }, (j, r) => {
        if (!(done && r.report)) {
          // a failed re-render (ask.before) puts the job back as it was
          j.state = r.ask?.before ?? "failed";
          j.error = done ? "no report.md" : scrub(String(marker.error ?? `cloud run ${marker.status}`), secrets);
          return;
        }
        if (!render) return land(j, n, cwd, r.ask);
        if (r.ask) {
          land(j, n, cwd, r.ask);
          j.render = r.ask.render;
        } else {
          j.items = files(path.join(cwd, "items")).map((file) => ({ file,
            version: (j.items.find((i) => i.file === file)?.version ?? 0) + 1, run: n, review: null, feedback: null }));
          // from run.json: scene.blend is a master, so it comes down only once the job is finalized
          j.sources = [...new Set(marker.files.filter((f) => f.name.startsWith("sources/"))
            .map((f) => f.name.split("/")[1]))].sort().map((f) => path.join("runs", String(n), "sources", f));
          j.handoff = null;
          j.state = "ready for review";
        }
        j.items = j.items.map((i) => i.run === n && flagged.has(i.file) ? { ...i, flagged: "failed" } : i);
      });
      if (render && !out.runs.at(-1).ask && out.state === "ready for review" && !out.renderReview &&
        !out.items.some((i) => i.flagged)) finalize(id, out.items.map((i) => i.file));
      return out;
    },
  };
}
