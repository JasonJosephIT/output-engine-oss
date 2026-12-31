// Full-screen review of one ready-for-review job: one item at a time, verdicts kept here until the
// end action posts them. Uses h, get, act, enc and render from app.js. Item bytes and the run's
// report load through oe:// (main.js), never with the token in the page.
const R = { job: null, i: 0, sel: new Set(), verdicts: new Map(), reports: {}, busy: false };
const IMAGE = /\.(png|jpe?g|webp|gif)$/i, VIDEO = /\.(mp4|mov|webm)$/i, TEXT = /\.(txt|md)$/i;
const FPS = 24; // ponytail: the engine renders at 24 fps; read the real rate when items carry it
// lands in the middle of the frame d away, so float drift never shows the neighbour frame
const step = (v, d) => {
  v.pause();
  const frame = Math.floor(v.currentTime * FPS + 1e-3) + d;
  v.currentTime = Math.max(0, Math.min(v.duration || 0, (frame + 0.5) / FPS));
};
const itemUrl = (it) => `oe://item/${enc(R.job.id)}/${enc(it.file)}?v=${it.version}`;

// the items a verdict applies to: the filmstrip selection, or the item on screen
const targets = () => R.sel.size ? [...R.sel] : [R.i];

const openReview = async (id) => {
  let j;
  try { j = await get(`/api/jobs/${enc(id)}`); } catch (e) { return alert(e.message); }
  const items = j.items.filter((i) => !i.dropped);
  Object.assign(R, { job: { ...j, items }, i: 0, sel: new Set([0]), reports: {}, busy: false,
    // an earlier round's passes still stand
    verdicts: new Map(items.filter((i) => i.review).map((i) => [i.file, { verdict: i.review, feedback: i.feedback }])) });
  const note = h("form", { id: "rv-note", class: "rv-note", hidden: true, onsubmit: (e) => { e.preventDefault(); saveNote(); } },
    h("div", { class: "small", id: "rv-note-for" }),
    h("textarea", { rows: 3, placeholder: "What to change" }),
    h("div", { class: "small mut" }, "Enter saves · Shift+Enter new line · Esc cancels"));
  $("review").replaceChildren(
    h("div", { class: "rv-hd row" },
      h("button", { class: "ghost", onclick: closeReview, title: "Esc" }, "✕"),
      h("h1", { class: "grow ell" }, j.title), h("span", { class: "small", id: "rv-count" }),
      h("button", { class: "pri", id: "rv-end", onclick: finish })),
    h("div", { class: "rv-bd" }, h("div", { class: "stage", id: "rv-stage" }),
      h("aside", { class: "rv-side col" }, h("h4", {}, "Acceptance criteria"), h("p", { class: "small pre" }, j.criteria),
        h("h4", { id: "rv-report-hd" }, "Report"), h("pre", { class: "small pre", id: "rv-report" }))),
    note,
    h("div", { class: "rv-strip", id: "rv-strip" }));
  $("review").hidden = false;
  draw();
};

const closeReview = () => {
  $("review").hidden = true;
  $("review").replaceChildren(); // stops a playing video
  R.job = null;
  if (S.view === "inbox") render();
};

// ---- drawing ----
const media = (it) => {
  if (IMAGE.test(it.file)) return h("img", { src: itemUrl(it), alt: it.file });
  if (TEXT.test(it.file)) {
    const pre = h("pre", { class: "rv-text" });
    fetch(itemUrl(it)).then((r) => r.text()).then((t) => { pre.textContent = t; }, () => {});
    return pre;
  }
  if (!VIDEO.test(it.file)) return h("p", { class: "mono" }, `runs/${it.run}/items/${it.file}`);
  const v = h("video", { src: itemUrl(it), preload: "auto" });
  const scrub = h("input", { type: "range", min: 0, max: 0, step: "any", value: 0,
    oninput: () => { v.currentTime = Number(scrub.value); } });
  const time = h("span", { class: "mono" }, "0.00");
  const play = h("button", { onclick: () => toggle(v) }, "▶");
  const loop = h("button", { id: "rv-loop", onclick: () => { v.loop = !v.loop; loop.classList.toggle("on", v.loop); } }, "Loop");
  v.addEventListener("loadedmetadata", () => { scrub.max = v.duration; });
  v.addEventListener("timeupdate", () => { scrub.value = v.currentTime; time.textContent = v.currentTime.toFixed(2); });
  v.addEventListener("play", () => { play.textContent = "❚❚"; });
  v.addEventListener("pause", () => { play.textContent = "▶"; });
  return [v, h("div", { class: "rv-ctl row" }, play, scrub, time, loop,
    h("span", { class: "small mut" }, "Space play · , . frame · L loop"))];
};
const toggle = (v) => v.paused ? v.play() : v.pause();

const draw = () => {
  const { job, i } = R, it = job.items[i], v = R.verdicts.get(it.file);
  $("rv-count").textContent = `Item ${i + 1} of ${job.items.length}`;
  $("rv-stage").replaceChildren(...[media(it)].flat(),
    h("div", { class: "small rv-cap" }, h("span", { class: "mono" }, `${it.file} · v${it.version}`),
      v ? ` · ${v.verdict}${v.feedback ? `: ${v.feedback}` : ""}` : " · not reviewed", " · P pass · R redo · ← →"));
  // the report of the run that made this item
  const run = job.runs.find((r) => r.n === it.run);
  $("rv-report-hd").textContent = `Report (run ${it.run})`;
  $("rv-report").textContent = R.reports[it.run] ?? (run?.report ? "Loading…" : "No report.");
  if (run?.report && R.reports[it.run] === undefined) {
    fetch(`oe://report/${enc(job.id)}/${it.run}`).then((r) => r.ok ? r.text() : "No report.").then((t) => {
      R.reports[it.run] = t;
      if (R.job === job && job.items[R.i].run === it.run) $("rv-report").textContent = t;
    }, () => {});
  }
  $("rv-strip").replaceChildren(...job.items.map((x, n) => {
    const vx = R.verdicts.get(x.file)?.verdict;
    return h("button", { class: `thumb${n === i ? " cur" : ""}${R.sel.has(n) ? " sel" : ""}${vx ? ` v-${vx}` : ""}`,
      title: x.file, onclick: (e) => pick(n, e) },
      IMAGE.test(x.file) ? h("img", { src: itemUrl(x), alt: "" }) : h("span", { class: "mono" }, x.file.split(".").pop()),
      h("span", { class: "badge" }, vx === "pass" ? "✓" : vx === "redo" ? "↺" : ""));
  }));
  const redo = [...R.verdicts.values()].filter((x) => x.verdict === "redo").length;
  const passed = [...R.verdicts.values()].filter((x) => x.verdict === "pass").length;
  const end = $("rv-end");
  // finalize keeps the passed items and drops the rest, and says how many it drops
  const drop = job.items.length - passed;
  end.textContent = redo ? `Send ${redo} back for a new run` : `Finalize with ${passed} passed${drop ? `, drop ${drop}` : ""}`;
  end.disabled = R.busy || (!redo && !passed);
};

// ---- actions ----
// click selects one item, shift adds the range from the current one, cmd/ctrl toggles one
const pick = (n, e) => {
  if (e.shiftKey) for (let k = Math.min(n, R.i); k <= Math.max(n, R.i); k++) R.sel.add(k);
  else if (e.metaKey || e.ctrlKey) R.sel.has(n) ? R.sel.delete(n) : R.sel.add(n);
  else R.sel = new Set([n]);
  R.i = n;
  draw();
};
const move = (d) => {
  R.i = Math.max(0, Math.min(R.job.items.length - 1, R.i + d));
  R.sel = new Set([R.i]);
  draw();
};
// sets the verdict on the targets; a single item then moves on to the next
const verdict = (v, feedback = null) => {
  const many = targets().length > 1;
  for (const n of targets()) R.verdicts.set(R.job.items[n].file, { verdict: v, feedback });
  if (many) draw();
  else move(1);
};

const showNote = () => {
  const n = targets().length, box = $("rv-note").querySelector("textarea");
  $("rv-note-for").textContent = `Redo note for ${n} item${n > 1 ? "s" : ""}`;
  const cur = R.verdicts.get(R.job.items[R.i].file);
  box.value = cur?.verdict === "redo" ? cur.feedback || "" : "";
  $("rv-note").hidden = false;
  box.focus();
};
const hideNote = () => { $("rv-note").hidden = true; };
const saveNote = () => {
  verdict("redo", $("rv-note").querySelector("textarea").value.trim() || null);
  hideNote();
};

// one end action at a time: a second click while it is in flight does nothing
const finish = async () => {
  if (R.busy) return;
  R.busy = true;
  $("rv-end").disabled = true;
  const id = R.job.id;
  const items = [...R.verdicts].map(([item, { verdict: v, feedback }]) => ({ item, verdict: v, feedback }));
  const redo = items.some((x) => x.verdict === "redo");
  const ok = (await act("post", `/api/jobs/${enc(id)}/review`, { items })).status === 200 &&
    (redo || (await act("post", `/api/jobs/${enc(id)}/finalize`, {})).status === 200);
  if (ok) return closeReview();
  R.busy = false;
  draw();
};

document.addEventListener("keydown", (e) => {
  if ($("review").hidden || e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.target.closest?.("#rv-note")) {
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); saveNote(); }
    else if (e.key === "Escape") { e.preventDefault(); hideNote(); }
    return;
  }
  const v = $("rv-stage")?.querySelector("video"), k = e.key.toLowerCase();
  if (e.key === "ArrowRight") move(1);
  else if (e.key === "ArrowLeft") move(-1);
  else if (e.key === "Escape") closeReview();
  else if (k === "p") verdict("pass");
  else if (k === "r") showNote();
  else if (v && e.key === " ") toggle(v);
  else if (v && (e.key === "," || e.key === ".")) step(v, e.key === "." ? 1 : -1);
  // Enter would re-activate whichever review button was clicked last (End, say)
  else if (e.key === "Enter") {}
  else if (v && k === "l") $("rv-loop").click();
  else return;
  e.preventDefault();
});
