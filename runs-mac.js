// Mac runs with no agent of their own: a render job's run (render.js renders it in Blender and checks
// the frames), a product brand kit job's review package, and an iteration on a job's sources (assets.js, #40). Both hold a live slot like an
// agent run: stop kills the current child, tell is refused.
import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { fail } from "./errors.js";
import { files, homeOf, ledgerOf, LIVE, merge, readJson } from "./job-files.js";
import { scrub } from "./plugins/output-engine/lib/common.mjs";
import { resumeComfy, runComfy, specOf } from "./comfy.js";
import { exec, renderRun, renderSpec } from "./render.js";

// A product brand kit job's review package, every file under the reserved prefix view-: four product-real
// stills at the neutral preset, each with view-<angle>-vs-ref.png beside its refs/<angle>.* photo, a draft
// view-turntable.mp4 and view-scatter-<slug>.png per ingredient with an ingredient.json.
// ponytail: soft-box is the neutral built-in; add a "neutral" preset if the stills need a flatter one
const VIEWS = ["front", "three-quarter", "back", "top-down"], NEUTRAL = "soft-box";
// a package item's key (an angle, "turntable" or "scatter-<slug>")
const keyOf = (file) => file.replace(/^view-/, "").replace(/(-vs-ref)?\.\w+$/, "");
// an item is a package item when a package run made it
export const isPackage = (job, item) => !!job.runs.find((r) => r.n === item.run)?.package;
const ls = (dir) => { try { return fs.readdirSync(dir).filter((f) => !f.startsWith(".")).sort(); } catch { return []; } };

// Renders the package into cwd/items (only the keys in `only`, when set; redo: the redo items with their
// feedback), one renderRun per item in package/<key>/. A view that fails is flagged and noted, a pair that
// fails is noted; the rest carry on. Resolves to { flagged: { <file>: "failed" }, cost } with report.md
// written; rejects on a stop, with the spend so far on the error's cost.
const reviewPackage = async (config, product, cwd, ctl, only, redo) => {
  const items = path.join(cwd, "items"), notes = [], parts = [], flagged = {};
  let cost = 0;
  const shot = (o) => renderSpec(config, { product: path.basename(product), aspect: "1:1",
    angle: "three-quarter", preset: NEUTRAL, ...o });
  const plan = [
    ...VIEWS.map((angle) => ({ key: angle, file: `view-${angle}.png`,
      spec: shot({ kind: "lighting-set", detail: "product-real", angle, preset: undefined, presets: [NEUTRAL] }) })),
    { key: "turntable", file: "view-turntable.mp4", spec: shot({ kind: "turntable", detail: "draft", seconds: 5 }) },
    ...ls(path.join(product, "ingredients")).flatMap((slug) => {
      const settings = readJson(path.join(product, "ingredients", slug, "ingredient.json"));
      if (!settings) return [];
      if (settings.shape === "liquid") { notes.push(`- ${slug}: a liquid, so no scatter still`); return []; }
      return [{ key: `scatter-${slug}`, file: `view-scatter-${slug}.png`, slug,
        spec: shot({ kind: "scatter", detail: "draft", ingredients: true }) }];
    })];
  const ffmpeg = async (args) => {
    const { code, err, error } = await exec(config.ffmpegBin, ["-loglevel", "error", "-y", ...args],
      { stdio: ["ignore", "ignore", "pipe"] }, ctl);
    if (ctl.stopped) throw new Error("stopped by user");
    if (code !== 0) throw new Error(`ffmpeg failed: ${err.trim() || error || `exit ${code}`}`);
  };
  try {
    for (const { key, file, spec, slug } of plan) {
      if (only && !only.has(key)) continue;
      const sub = path.join(cwd, "package", key);
      let from = product;
      // a scatter of one ingredient renders a view of the product entry holding only that ingredient
      if (slug) {
        from = path.join(sub, "product");
        fs.mkdirSync(path.join(from, "ingredients"), { recursive: true });
        for (const d of ["model", "label"]) fs.symlinkSync(path.join(product, d), path.join(from, d));
        fs.symlinkSync(path.join(product, "ingredients", slug), path.join(from, "ingredients", slug));
      }
      let res;
      try { res = await renderRun(config, spec, sub, from, ctl, redo.filter((i) => keyOf(i.file) === key)); }
      catch (e) {
        cost += e.cost ?? 0;
        if (ctl.stopped) throw e;
        flagged[file] = "failed";
        notes.push(`- ${file}: not rendered: ${e.message}`);
        continue;
      }
      cost += res.cost;
      fs.copyFileSync(path.join(sub, "items", res.items[0].file), path.join(items, file));
      if (res.items[0].flagged) flagged[file] = res.items[0].flagged;
      parts.push(`## ${file}\n\n${fs.readFileSync(path.join(sub, "report.md"), "utf8")}`);
      if (!VIEWS.includes(key)) continue;
      const ref = ls(path.join(product, "refs")).find((f) => path.parse(f).name === key);
      const pair = `view-${key}-vs-ref.png`;
      if (!ref) { notes.push(`- no refs/${key}.* photo: ${pair} skipped`); continue; }
      // the still and its reference photo at one height, side by side
      // ponytail: a JPEG's EXIF orientation is not applied, so a portrait phone photo may sit sideways
      try {
        await ffmpeg(["-i", path.join(items, file), "-i", path.join(product, "refs", ref), "-filter_complex",
          "[0:v]scale=-2:1024,format=rgba[a];[1:v]scale=-2:1024,format=rgba[b];[a][b]hstack", "-frames:v", "1",
          "-update", "1", path.join(items, pair)]);
      } catch (e) {
        if (ctl.stopped) throw e;
        fs.rmSync(path.join(items, pair), { force: true });
        notes.push(`- ${pair}: not made: ${e.message}`);
      }
    }
  } catch (e) { throw Object.assign(e, { cost }); }
  fs.writeFileSync(path.join(cwd, "report.md"), ["# Review package", ...notes.length ? [notes.join("\n")] : [],
    ...parts].join("\n\n") + "\n");
  return { flagged, cost };
};

export function openMacRuns({ config, live, dirOf, update, guard, runEnv, endRun, macBusy, finalize, comfyPendingOf }) {
  // A run in runs/<n>/ (check(j) may refuse it first): its run record (plus record(j)), its env, and its
  // live slot. ctl is what render.js, the bridges and the spend gate get: { env, blenderEnv (no keys:
  // Blender needs none), onBlender, ledger, job, run, signal, child, stopped }. end(o, then) ends it
  // through endRun.
  const macRun = (id, { harness, noTell, check = () => {}, record = () => ({}) }) => {
    let n, cwd, env, secrets, keysFile;
    const job = update(id, (j, dir) => {
      check(j);
      n = j.runs.length + 1;
      cwd = path.join(dir, "runs", String(n));
      fs.mkdirSync(path.join(cwd, "items"), { recursive: true });
      ({ env, secrets, keysFile } = runEnv(id, n)); // a throw here leaves job.json untouched
      j.state = "running";
      j.error = null;
      j.runs.push({ n, room: "mac", agent: { harness, model: null }, started: new Date().toISOString(),
        ended: null, cost: 0, report: null, exit: null, pid: null, ...record(j) });
    });
    const abort = new AbortController();
    const ctl = { env, ledger: ledgerOf(dirOf(id)), job: id, run: n, signal: abort.signal,
      onBlender: (pid) => update(id, (j) => { j.runs.at(-1).pid = pid; }),
      blenderEnv: Object.fromEntries(Object.entries(env)
        .filter(([k]) => !config.runKeys.includes(k) && k !== "OE_KEYS_FILE")) };
    const handle = {
      tell: () => { throw fail(409, noTell); },
      stop: () => {
        ctl.stopped = true;
        abort.abort();
        try { process.kill(-ctl.child.pid, "SIGKILL"); } catch {} // between children: nothing to kill
      },
    };
    live.set(id, handle);
    const end = (o, then) => endRun(id, n, { handle, keysFile, secrets, ...o }, then);
    return { job, n, cwd, ctl, secrets, end };
  };

  // A render job's run: passed checks with renderReview off finalize it, anything flagged goes to
  // review regardless.
  const startRender = (id) => {
    const { job, n, cwd, ctl, secrets, end } = macRun(id, { harness: "blender",
      noTell: "a render job takes no messages" });
    const redo = job.items.filter((i) => i.review === "redo").map(({ file, feedback }) => ({ file, feedback }));
    const product = path.join(homeOf(dirOf(id)), "brand-kit-snapshot", "products", job.render.product);
    renderRun(config, job.render, cwd, product, ctl, redo).then(guard(id, ({ items, cost }) => {
      const done = end({ cost, exit: ctl.stopped ? null : 0 }, (j) => {
        if (ctl.stopped) { j.state = "stopped"; j.error = "stopped by user"; return; }
        j.items = items.map(({ file, flagged }) => ({ file,
          version: (j.items.find((i) => i.file === file)?.version ?? 0) + 1, run: n, review: null,
          feedback: null, ...flagged && { flagged } }));
        j.sources = files(path.join(cwd, "sources")).map((f) => path.join("runs", String(n), "sources", f));
        j.handoff = null;
        j.state = "ready for review";
      });
      if (!ctl.stopped && !done.renderReview && !done.items.some((i) => i.flagged))
        finalize(id, done.items.map((i) => i.file));
    }), guard(id, (e) => end({ cost: e.cost ?? 0, exit: ctl.stopped ? null : 1 }, (j) => {
      j.state = ctl.stopped ? "stopped" : "failed";
      j.error = ctl.stopped ? "stopped by user" : scrub(e.message, secrets);
    })));
  };

  // A comfy job's run (comfy.js): its outputs always go to review. A paid job an earlier run lost, for this same
  // spec, is collected instead of bought again.
  const startComfy = (id) => {
    const { job, n, cwd, ctl, secrets, end } = macRun(id, { harness: "comfy-cloud",
      noTell: "a comfy job takes no messages" });
    const go = async () => {
      const lost = comfyPendingOf(id).find((p) => isDeepStrictEqual(p.record.spec, specOf(job.comfy)));
      return lost ? resumeComfy(config, lost.record, cwd, { ...ctl, pending: lost.dir })
        : runComfy(config, { ...job.comfy, estimate: job.estimate }, cwd, homeOf(dirOf(id)), ctl);
    };
    go().then(guard(id, ({ items, cost }) => end({ cost, exit: ctl.stopped ? null : 0 }, (j) => {
        if (ctl.stopped) { j.state = "stopped"; j.error = "stopped by user"; return; }
        j.items = merge(j.items, items, n);
        j.sources = files(path.join(cwd, "sources")).map((f) => path.join("runs", String(n), "sources", f));
        j.state = "ready for review";
      })), guard(id, (e) => end({ cost: e.cost ?? 0, exit: ctl.stopped ? null : 1 }, (j) => {
        j.state = ctl.stopped ? "stopped" : "failed";
        j.error = ctl.stopped ? "stopped by user" : scrub(e.message, secrets) +
          (e.pending ? ". It is paid for: run this job again to collect it" : "");
      })));
  };

  // A product brand kit job's review package, after its agent run or for its redo package items alone
  // (only those rerender; none marked means the whole package). It always ends in review.
  const startPackage = (id) => {
    const { job, n, cwd, ctl, secrets, end } = macRun(id, { harness: "blender",
      noTell: "a review package render takes no messages", record: () => ({ package: true }) });
    const redo = job.items.filter((i) => i.review === "redo" && isPackage(job, i))
      .map(({ file, feedback }) => ({ file, feedback }));
    const product = path.join(homeOf(dirOf(id)), "products", job.target.slice("product:".length));
    reviewPackage(config, product, cwd, ctl, redo.length ? new Set(redo.map((i) => keyOf(i.file))) : null, redo)
      .then(guard(id, ({ flagged, cost }) => end({ cost, exit: ctl.stopped ? null : 0 }, (j) => {
        if (ctl.stopped) { j.state = "stopped"; j.error = "stopped by user"; return; }
        // a view that failed stays an item, flagged, so its redo renders it again
        j.items = merge(j.items, [...new Set([...files(path.join(cwd, "items")), ...Object.keys(flagged)])], n)
          .map((i) => flagged[i.file] && i.run === n ? { ...i, flagged: flagged[i.file] } : i);
        j.state = "ready for review";
      })), guard(id, (e) => end({ cost: e.cost ?? 0, exit: ctl.stopped ? null : 1 }, (j) => {
        j.state = ctl.stopped ? "stopped" : "failed";
        j.error = ctl.stopped ? "stopped by user" : scrub(e.message, secrets);
      })));
  };

  // An iteration on a job's sources outside an agent run: work(cwd, ctl) writes items/ and resolves to
  // { cost, flagged?: { <file>: "failed" }, render? }. It answers at once; the made files become new item
  // versions and the job goes to review, even from finalized (render: the job's new render spec). A
  // failure or a stop leaves the job as it was, with the error.
  const iterate = (id, harness, work) => {
    if (macBusy() >= config.maxLocalRuns) throw fail(409, `the Mac is busy (${macBusy()} runs)`);
    let before;
    const { job, n, cwd, ctl, secrets, end } = macRun(id, { harness, noTell: "an iteration takes no messages",
      check: (j) => {
        if (LIVE.includes(j.state) || live.has(id)) throw fail(409, `job is ${j.state}`);
        before = j.state;
      },
      record: () => ({ iteration: true, before }) });
    Promise.resolve().then(() => work(cwd, ctl)).then(({ cost = 0, flagged = {}, render } = {}) => {
      if (ctl.stopped) throw Object.assign(new Error("stopped by user"), { cost });
      const made = files(path.join(cwd, "items"));
      if (!made.length) throw Object.assign(new Error("the iteration made no file"), { cost });
      return end({ cost, exit: 0 }, (j) => {
        if (render) j.render = render;
        j.items = merge(j.items, made, n).map((i) => flagged[i.file] && i.run === n ? { ...i, flagged: flagged[i.file] } : i);
        j.state = "ready for review";
      });
      // a failure anywhere above, the success update's included, leaves the job as it was
    }).catch(guard(id, (e) => end({ cost: e.cost ?? 0, exit: ctl.stopped ? null : 1 }, (j) => {
      j.state = before;
      j.error = ctl.stopped ? "stopped by user" : scrub(e.message, secrets);
    })));
    return job;
  };

  return { startRender, startPackage, startComfy, iterate };
}
