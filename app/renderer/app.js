// The window: rail, Library (orgs → projects → board) and the job panel. Every engine call goes
// through window.engine (preload.cjs → main.js). Navigation re-renders the main view; a live
// event only replaces the changed card and the open panel's details, so nothing open closes.
const $ = (id) => document.getElementById(id);
// builds an element; strings become text nodes, so nothing from the engine is parsed as HTML
const h = (tag, attrs = {}, ...kids) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (v !== false && v != null) el.setAttribute(k, v === true ? "" : v);
  }
  el.append(...kids.flat().filter((k) => k != null && k !== false));
  return el;
};
const enc = encodeURIComponent;
const money = (n) => `$${(n || 0).toFixed(2)}`;
const when = (t) => t ? new Date(t).toLocaleString() : "—";
const pill = (state) => h("span", { class: `pill st-${state.replaceAll(" ", "-")}` }, state);
const LIVE = ["queued", "starting", "running"];
const COLUMNS = [["Drafts", ["draft"]], ["Queued", ["queued"]], ["Running", ["starting", "running"]],
  ["Ready for review", ["ready for review"]], ["Finalized", ["finalized"]], ["Failed / stopped", ["failed", "stopped"]]];

const S = { view: "library", org: null, campaign: null, tab: "board", otab: "research", open: null, paused: false, orgs: [] };

const DOWN = () => h("div", { class: "note warn" }, "Engine not running — run ",
  h("span", { class: "mono" }, "node server.js --install"), " ",
  h("button", { onclick: () => render() }, "Retry"));

// GET that throws "down" when the engine is unreachable, and the error text otherwise
const get = async (path) => {
  const r = await window.engine.get(path);
  if (r.status === 0) throw new Error("down");
  if (r.status !== 200) throw new Error(r.body?.error || `HTTP ${r.status}`);
  return r.body;
};
// POST/PATCH; an error shows as an alert, the reply is returned either way
const act = async (method, path, body) => {
  const r = await window.engine[method](path, body);
  if (r.status === 0) alert("Engine not running — run `node server.js --install`");
  else if (r.status >= 400) alert(r.body?.error || `HTTP ${r.status}`);
  return r;
};

// ---- rail ----
const rail = () => {
  const items = [["inbox", "⬓", "Inbox"], ["live", "◉", "Live"], ["library", "▤", "Library"], ["spend", "$", "Spend"]];
  $("rail").replaceChildren(
    ...items.map(([k, ic, label]) => h("button", { class: S.view === k ? "sel" : "",
      onclick: () => { S.view = k; S.org = S.campaign = null; render(); } }, h("span", { class: "ic" }, ic), label)),
    // the org switcher: one badge per org, the open one selected
    S.orgs.length > 0 && h("div", { class: "rail-lbl" }, "Orgs"),
    ...S.orgs.map((o) => h("button", { class: S.view === "library" && S.org === o.id ? "sel" : "", title: o.name,
      "data-rail-org": o.id, onclick: () => { S.view = "library"; go(o.id, null); } },
      h("span", { class: `badge${o.missing ? " missing" : ""}` }, o.name.replace(/[^\p{L}\p{N} ]/gu, "").split(/\s+/)
        .filter(Boolean).slice(0, 2).map((w) => w[0]).join("").toUpperCase() || "?"),
      h("span", { class: "ell", style: "max-width:72px" }, o.name))),
    h("div", { class: "fill" }),
    h("button", { id: "pause", onclick: async () => {
      // main tells every view (this rail included) the new state through onQueue
      await act("post", `/api/queue/${S.paused ? "resume" : "pause"}`);
    } }, h("span", { class: "ic" }, S.paused ? "▶" : "❚❚"), S.paused ? "Resume" : "Pause"));
};

// ---- Library ----
const crumbs = (...parts) => h("div", { class: "row small" }, h("a", { onclick: () => go(null, null) }, "Library"),
  ...parts.flatMap((p) => [" / ", p]));
const go = (org, campaign) => { S.org = org; S.campaign = campaign; S.tab = "board"; render(); };
const kitTag = (kit) => h("span", { class: `tag ${kit.design === "locked" ? "lock" : "draft"}` },
  `DESIGN.md ${kit.design === "locked" ? "locked" : kit.design === "missing" ? "missing" : "unlocked"}`);

const libraryView = async () => {
  const orgs = await get("/api/orgs");
  const cards = await Promise.all(orgs.map(async (o) => {
    const [cs, kit] = await Promise.all([get(`/api/orgs/${enc(o.id)}/campaigns`), get(`/api/orgs/${enc(o.id)}/brand-kit`)]);
    return h("div", { class: "card pad col", "data-org-name": o.name, onclick: () => go(o.id, null) },
      h("h2", {}, o.name),
      h("div", { class: "row small" }, kitTag(kit), h("span", { class: "tag" }, `${kit.products.length} products`)),
      h("div", { class: "small mut" }, cs.map((c) => c.name).join(" · ") || "No projects yet"));
  }));
  return [h("h1", {}, "Library"), h("p", { class: "mut small" }, "Orgs in the engine's org root"),
    cards.length ? h("div", { class: "orgs" }, cards) : h("p", { class: "mut" }, "No orgs yet: add a folder to the org root.")];
};

// Archive asks first; a cloud campaign's volume goes only after a second, explicit yes. An archived
// campaign whose cloud side is still there keeps "Delete cloud volume…" (a "no" is not for good).
const GONE = " Its rooms, files and OpenRouter key in the cloud go for good; the Mac keeps what was pulled.";
const archiveUrl = (c) => `/api/campaigns/${enc(c.org)}/${enc(c.id)}/archive`;
const archiveCampaign = async (c) => {
  if (!confirm(`Archive ${c.name}?`)) return;
  const r = await act("post", archiveUrl(c), {});
  if (r.status === 200 && r.body.confirm && confirm(r.body.confirm + GONE)) await act("post", archiveUrl(c), { deleteVolume: true });
  render();
};
const deleteVolume = async (c) => {
  if (confirm(`Delete ${c.name}'s cloud volume?` + GONE)) await act("post", archiveUrl(c), { deleteVolume: true });
  render();
};
const button = (label, f) => h("button", { onclick: (e) => { e.stopPropagation(); f(); } }, label);

// An org: its projects, then six tabs: each tab's templates (New from template), then what is on disk
// (GET /api/orgs/:org/overview). Generate also shows the engines' readiness.
const OTABS = [["research", "Research"], ["brand", "Brand"], ["cast", "Cast"], ["generate", "Generate"], ["design", "Design"], ["ship", "Ship"]];
const none = (text) => h("p", { class: "pad small mut" }, text);
const table = (head, rows) => h("table", { class: "t" }, h("tr", {}, head.map((x) => h("th", {}, x))), rows);
const lockTag = (state) => h("span", { class: `tag ${state === "locked" ? "lock" : "draft"}` }, state);
const yes = (b) => b ? "yes" : "—";
const otabView = (o) => {
  if (S.otab === "research") return o.research.length ? table(["Project", "Run", "Files", "Teardown", "Ad brief"],
    o.research.map((r) => h("tr", {}, h("td", {}, r.project), h("td", { class: "mono" }, r.run), h("td", {}, String(r.files)),
      h("td", {}, yes(r.teardown)), h("td", {}, yes(r.brief)))))
    : none("No research yet. In the project, ask Claude to research a competitor (marketing-research).");
  if (S.otab === "brand") return h("div", { class: "pad col" }, h("div", { class: "row" }, kitTag(o.brand)),
    o.brand.products.length ? table(["Product entry", "product.md"], o.brand.products.map((p) => h("tr", {}, h("td", {}, p.slug), h("td", {}, p.status))))
      : h("span", { class: "small mut" }, "No product entries yet."),
    h("h4", {}, "Brand sources"),
    o.brand.sources.length ? h("div", { class: "col small mono" }, o.brand.sources.map((x) => h("span", {}, x)))
      : h("span", { class: "small mut" }, "None recorded. The add-org skill records them when the project is added."));
  if (S.otab === "cast") return o.cast.length ? table(["Kind", "Name", "Where", "Images", "Sheet"],
    o.cast.map((c) => h("tr", {}, h("td", {}, c.kind), h("td", {}, h("b", {}, c.slug)),
      h("td", { class: "small mut" }, c.scope === "org" ? "whole org" : c.scope), h("td", {}, String(c.images)), h("td", {}, lockTag(c.sheet)))))
    : none("No characters, props or settings yet. Ask Claude to create a character or a location.");
  if (S.otab === "generate") return o.generate.length ? h("div", { class: "col pad" }, o.generate.map((g) => h("div", { class: "col" },
    h("div", { class: "row" }, h("b", {}, g.project), h("span", { class: "tag" }, `${g.files} files`)),
    h("div", { class: "col small mono mut" }, g.recent.map((f) => h("span", { class: "ell" }, f))))))
    : none("Nothing generated yet.");
  if (S.otab === "design") return o.design.length ? table(["Project", "Ads", "Finished files"],
    o.design.map((d) => h("tr", {}, h("td", {}, d.project), h("td", { class: "small mono" }, d.ads.join(", ")), h("td", {}, String(d.finals)))))
    : none("No ads or finished creative yet.");
  return o.ship.length ? table(["Project", "Links", "Delivery package"],
    o.ship.map((x) => h("tr", {}, h("td", {}, x.project), h("td", {}, x.links === null ? "—" : String(x.links)),
      h("td", { class: "small mono" }, x.delivery.join(", ") || "—"))))
    : none("No project links or delivery package yet.");
};

// ---- templates (slice 4) and engine readiness (slice 4b) ----
// the templates, fetched once per window; readiness, refreshed each time the Generate tab draws
let templatesCache = null;
const templatesOf = async () => templatesCache ??= get("/api/templates").catch((e) => { templatesCache = null; throw e; });
S.readiness = null;
const ENGINE_NAMES = { openrouter: "OpenRouter", higgsfield: "Higgsfield", comfy_cloud: "Comfy Cloud", nodetool: "NodeTool", gflow: "Google Flow" };
const dotClass = (e) => !e ? "r-wait" : e.ready ? "r-ok" : e.fallback ? "r-manual" : "r-off";
// the strip at the top of Generate: a dot and a label per engine; gflow never "off", it is manual mode
const readinessStrip = () => {
  const strip = h("div", { class: "ready-strip", "data-readiness": "checking" }, h("span", { class: "small mut" }, "Checking engines…"));
  get("/api/readiness").then((r) => {
    S.readiness = r.engines;
    strip.dataset.readiness = "done";
    strip.replaceChildren(...r.engines.map((e) => h("span", { class: `rdot ${dotClass(e)}`, "data-engine": e.id,
      "data-status": e.status, title: [e.detail, e.hint].filter(Boolean).join(" · ") }, e.label)));
  }).catch((e) => { strip.dataset.readiness = "error"; strip.replaceChildren(h("span", { class: "small err" }, `Readiness: ${e.message}`)); });
  return strip;
};
const tplCard = (t, open) => h("div", { class: "card pad col tpl", "data-template": `${t.tab}/${t.slug}`, onclick: open },
  h("b", {}, t.title), h("div", { class: "small mut" }, t.summary),
  h("div", { class: "row wrap small" }, h("span", { class: "tag" }, t.est_cost ? `est. ${money(t.est_cost)}` : "no engine spend"),
    t.uses.map((u) => h("span", { class: "tag" }, u)),
    (t.engines || []).map((e) => h("span", { class: "tag eng" }, ENGINE_NAMES[e]))));

// New from template: the template's inputs, the project (or a new one), locked cast, the engine; creates a
// draft job through POST /api/orgs/:org/templates/:tab/:slug/run (it runs later under the spend gate)
const KINDS = [["ad-campaign", "Ad campaign"], ["website-assets", "Website assets"], ["social-set", "Social set"], ["one-off", "One-off"]];
const closeModal = () => document.getElementById("tpl-modal")?.remove();
const openTemplate = (org, o, cs, t) => {
  closeModal();
  const projects = cs.filter((c) => !c.archived);
  const field = (i) => {
    const name = `in:${i.name}`, value = i.default == null ? "" : String(i.default);
    const el = i.type === "textarea" ? h("textarea", { name, rows: 3, required: i.required }, value)
      : i.type === "select" ? h("select", { name }, i.options.map((x) => h("option", { value: String(x), selected: String(x) === value }, String(x))))
      : h("input", { name, value, required: i.required, type: i.type === "url" ? "url" : i.type === "number" ? "number" : "text" });
    return h("label", { class: "col tight small" }, h("span", {}, i.label, i.required && h("span", { class: "err" }, " *")), el);
  };
  const projectSel = t.scope === "project" && h("select", { name: "project", onchange: () => { newBox.hidden = projectSel.value !== "+new"; castBox(); } },
    projects.map((c) => h("option", { value: c.id }, c.name)), h("option", { value: "+new", selected: !projects.length }, "＋ New project…"));
  const newBox = h("div", { class: "row", hidden: !!projects.length },
    h("input", { name: "newProject", placeholder: "New project name" }),
    h("select", { name: "kind" }, KINDS.map(([k, label]) => h("option", { value: k, selected: k === "one-off" }, label))));
  // the cast a project may use: the org's sheets and its own; only locked ones can be picked
  const cast = h("div", { class: "col tight small", "data-cast": "" });
  const castBox = () => {
    if (!t.uses.includes("cast")) return;
    const pid = projectSel?.value;
    const mine = o.cast.filter((c) => c.scope === "org" || c.scope === pid);
    cast.replaceChildren(...mine.length ? mine.map((c) => h("label", { class: c.sheet === "locked" ? "" : "mut" },
      h("input", { type: "checkbox", name: "cast", value: c.path, disabled: c.sheet !== "locked" }),
      `${c.slug} `, h("span", { class: "mut" }, `${c.kind}${c.scope === "org" ? "" : ` · ${c.scope}`}`),
      c.sheet !== "locked" && h("span", { class: "tag draft" }, c.sheet)))
      : [h("span", { class: "mut" }, "No cast yet: lock a character, prop or setting sheet in the Cast tab first.")]);
  };
  castBox();
  // the engine picker: only the template's engines; one not ready stays offered, marked (gflow: manual mode)
  const engineOpts = (picked) => t.engines.map((id) => {
    const r = S.readiness?.find((e) => e.id === id);
    const note = !r ? "" : r.ready ? "ready" : id === "gflow" ? "manual mode (Mode A: pack, upload by hand, ingest)" : r.status.replace("_", " ");
    return h("label", { "data-engine-option": id, "data-status": r?.status || "unknown" },
      h("input", { type: "radio", name: "engine", value: id, checked: id === picked }),
      h("span", { class: `rdot ${dotClass(r)}` }, ENGINE_NAMES[id]), note && h("span", { class: "mut" }, ` ${note}`));
  });
  const engines = t.engines && h("div", { class: "col tight small", "data-engines": "" }, engineOpts(t.default_engine));
  // opened before the Generate strip has checked the engines: check now, keeping the pick
  if (engines && !S.readiness) get("/api/readiness").then((r) => {
    S.readiness = r.engines;
    if (engines.isConnected) engines.replaceChildren(...engineOpts(engines.querySelector("input:checked")?.value));
  }).catch(() => {});
  const status = h("div", { "data-tpl-status": "" });
  const form = h("form", { class: "form", onsubmit: async (e) => {
    e.preventDefault();
    const f = new FormData(form);
    const body = { inputs: Object.fromEntries(t.inputs.map((i) => [i.name, f.get(`in:${i.name}`) ?? ""])) };
    if (projectSel) {
      if (projectSel.value === "+new") {
        if (!String(f.get("newProject") || "").trim()) return status.replaceChildren(h("div", { class: "note bad" }, "Name the new project"));
        Object.assign(body, { newProject: f.get("newProject"), kind: f.get("kind") });
      } else body.project = projectSel.value;
    }
    if (t.uses.includes("cast")) body.cast = f.getAll("cast");
    if (t.engines) body.engine = f.get("engine");
    const submit = form.querySelector("[type=submit]");
    submit.disabled = true;
    const r = await window.engine.post(`/api/orgs/${enc(org)}/templates/${enc(t.tab)}/${enc(t.slug)}/run`, body);
    submit.disabled = false;
    if (r.status !== 201) return status.replaceChildren(h("div", { class: "note bad" },
      r.status === 0 ? "Engine not running" : r.body?.error || `HTTP ${r.status}`));
    const j = r.body, ref = `${j.org}/${j.campaign}`;
    form.hidden = true;
    status.replaceChildren(h("div", { class: "note ok", "data-tpl-created": j.id }, `Draft job made in ${j.campaign === "brand-kit" ? "the brand kit" : j.campaign}: `,
      h("b", {}, j.title), `. Run it from the board; it goes through the spend gate (est. ${money(j.estimate)}).`),
      h("div", { class: "row" }, h("button", { type: "button", onclick: closeModal }, "Close"),
        h("button", { class: "pri right", type: "button", onclick: () => { closeModal(); go(org, ref); } }, "Open the board")));
  } },
    t.inputs.map(field),
    projectSel && h("label", { class: "col tight small" }, h("span", {}, "Project"), projectSel), projectSel && newBox,
    t.uses.includes("cast") && [h("h4", {}, "Cast (locked only)"), cast],
    engines && [h("h4", {}, "Engine"), engines],
    h("div", { class: "small mut", "data-est": "" }, `Estimated cost ${money(t.est_cost)}`,
      t.engines?.includes("gflow") ? " · Flow runs spend your own Flow credits" : "", " · runs under the spend gate"),
    t.uses.includes("brand") && h("div", { class: "small mut" }, "Uses the org's DESIGN.md"),
    h("div", { class: "row" }, h("button", { type: "button", onclick: closeModal }, "Cancel"),
      h("button", { class: "pri right", type: "submit" }, "Create job")));
  document.body.append(h("div", { class: "modal", id: "tpl-modal", "data-tpl-modal": `${t.tab}/${t.slug}`,
    onclick: (e) => { if (e.target.id === "tpl-modal") closeModal(); } },
    h("div", { class: "card pad col dialog" },
      h("div", { class: "row" }, h("h2", { class: "grow" }, `New from template: ${t.title}`), h("button", { class: "ghost", onclick: closeModal }, "✕")),
      h("div", { class: "small mut" }, t.summary, " · skill ", h("span", { class: "mono" }, t.skill), " · makes ", t.output),
      form, status)));
  form.querySelector("input,textarea,select")?.focus();
};

const orgView = async (org) => {
  const [cs, o, tpls] = await Promise.all([get(`/api/orgs/${enc(org)}/campaigns`), get(`/api/orgs/${enc(org)}/overview`), templatesOf()]);
  const kinds = Object.fromEntries(o.projects.map((p) => [p.ref, p.kind]));
  const rows = [...cs.map((c) => [c.name, c.ref, c]), ["Brand kit", `${org}/brand-kit`]];
  return [crumbs(o.org.name), h("h1", { class: "title" }, o.org.name),
    o.org.workspace && h("div", { class: "small mut mono" }, o.org.project),
    o.org.missing && h("div", { class: "note warn" }, "This project folder is gone. Move it back or register it again with add-org."),
    h("h4", {}, "Projects"),
    h("div", { class: "card sect" }, h("table", { class: "t" },
      h("tr", {}, h("th", {}, "Project"), h("th", {}, "Kind"), h("th", {}, "Folder"), h("th", {}, "")),
      rows.map(([name, ref, c]) => h("tr", { class: "click", "data-campaign": ref, onclick: () => go(org, ref) },
        h("td", {}, h("b", {}, name)), h("td", { class: "small mut" }, kinds[ref] || "—"), h("td", { class: "mono mut" }, ref),
        h("td", {}, c?.archived ? [h("span", { class: "tag" }, "archived"),
          c.cloudVolume && button("Delete cloud volume…", () => deleteVolume(c))]
          : c && button("Archive", () => archiveCampaign(c))))))),
    h("div", { class: "tabs mt6" }, OTABS.map(([k, label]) => h("button", { class: S.otab === k ? "sel" : "", "data-otab": k,
      onclick: () => { S.otab = k; render(); } }, label))),
    h("div", { class: "card sect", "data-otab-panel": S.otab },
      S.otab === "generate" && readinessStrip(),
      h("div", { class: "pad col" }, h("h4", {}, "Templates"),
        h("div", { class: "tpls" }, (tpls.tabs[S.otab] || []).map((t) => tplCard(t, () => openTemplate(org, o, cs, t))))),
      h("h4", { class: "pad-x" }, "On disk"), otabView(o))];
};

// ---- board ----
const cardOf = (j) => h("div", { class: `jcard${S.open === j.id ? " open" : ""}`, id: `card-${j.id}`,
  onclick: () => openPanel(j.id) },
  h("b", {}, j.title),
  h("div", { class: "row small" }, pill(j.state), h("span", { class: "right mut" }, money(j.cost))),
  h("div", { class: "stages" }, j.stages.map((s) => h("span", {}, s))),
  j.blockedBy?.length && h("div", { class: "small mut" }, `waiting on ${j.blockedBy.join(", ")}`),
  j.error && h("div", { class: "small err" }, j.error),
  j.state === "draft" && h("button", { onclick: (e) => { e.stopPropagation(); run(j.id); } }, "▶ Run"));
const columnOf = (state) => COLUMNS.findIndex(([, states]) => states.includes(state));

// a campaign stage (input, strategy) in the board's Stages strip, not in a column
const stageCell = (j) => h("div", { class: "card pad col", "data-stage-cell": j.stage },
  h("a", { onclick: () => openPanel(j.id) }, h("b", {}, j.title)),
  h("div", { class: "row small" }, pill(j.state), j.skipped && h("span", { class: "tag" }, "skipped")),
  h("div", { class: "row" },
    ["draft", "failed", "stopped"].includes(j.state) && button("▶ Run", () => run(j.id)),
    j.state === "ready for review" && button("Approve", async () => {
      const r = await act("post", `/api/jobs/${enc(j.id)}/finalize`, { items: j.items.map((i) => i.file) });
      if (r.status === 200) placeCard(r.body);
    }),
    ["draft", "failed", "stopped", "ready for review"].includes(j.state) && button("Skip", async () => {
      const r = await act("post", `/api/jobs/${enc(j.id)}/skip`);
      if (r.status === 200) placeCard(r.body);
    })));

// puts the job's card in its column (a stage in its strip slot), replacing the old one; nothing else
// on the board changes
const placeCard = (j, root = document) => {
  if (j.kind === "stage") {
    const slot = root.querySelector(`[data-slot="${CSS.escape(j.stage)}"]`);
    if (!slot) return;
    slot.replaceChildren(...j.archived ? [] : [stageCell(j)]);
    const strip = slot.closest(".stage-strip");
    strip.hidden = !strip.querySelector("[data-stage-cell]");
    return;
  }
  root.querySelector(`#card-${CSS.escape(j.id)}`)?.remove();
  const list = root.querySelector(`[data-col="${columnOf(j.state)}"]`);
  if (list && !j.archived) {
    // ids sort by creation within a column
    const after = [...list.children].find((c) => c.id > `card-${j.id}`);
    list.insertBefore(cardOf(j), after || null);
  }
  root.querySelectorAll("[data-count]").forEach((el) => {
    el.textContent = root.querySelector(`[data-col="${el.dataset.count}"]`).children.length;
  });
};

const draftForm = (ref) => {
  const kit = ref.endsWith("/brand-kit");
  const form = h("form", { class: "card pad form", hidden: true, onsubmit: async (e) => {
    e.preventDefault();
    const f = new FormData(form);
    const body = { campaign: ref, title: f.get("title"), criteria: f.get("criteria"),
      stages: f.get("stages").split(",").map((s) => s.trim()).filter(Boolean),
      ...kit && { target: f.get("target") } };
    const r = await act("post", "/api/jobs", body);
    if (r.status === 201) { form.reset(); form.hidden = true; placeCard(r.body); }
  } },
    h("input", { name: "title", placeholder: "Title", required: true }),
    h("input", { name: "stages", placeholder: "Stages, comma separated", required: true }),
    kit && h("input", { name: "target", placeholder: "design, product:<slug> or ingredients:<slug>", required: true }),
    h("textarea", { name: "criteria", rows: 3, placeholder: "Acceptance criteria" }),
    h("div", { class: "row" }, h("button", { type: "button", onclick: () => { form.hidden = true; } }, "Cancel"),
      h("button", { class: "pri right", type: "submit" }, "Save as draft")));
  return [form, h("button", { class: "dash", onclick: () => { form.hidden = false; form.elements.title.focus(); } }, "＋ New draft")];
};

// ---- assets (#40): a job's sources, and iterating on them ----
// job id → what waits for its iteration or scoped run to end (each gets the job once)
const awaiting = new Map();
// one source as a card: per kind its edits, then for every source the agent, Open in and Bring back
const assetCard = (job, a) => {
  const path = `/api/jobs/${enc(job)}/assets`;
  const status = h("div", { class: "small mut" });
  const said = (text, bad) => { status.replaceChildren(h("div", { class: `note${bad ? " bad" : ""}` }, text)); };
  const iterate = async (action, params, started) => {
    const r = await act("post", `${path}/iterate`, { source: a.source, action, params });
    if (r.status === 202 && r.body.needsApproval) said("Waiting for a spend approval: see the Inbox");
    else if (r.status === 202) {
      said(started);
      awaiting.set(job, [...awaiting.get(job) || [], (j) => j.error ? said(j.error, true)
        : said("Done: the new versions are in review")]);
    }
    return r;
  };
  const ed = a.editable, kids = [];
  if (a.kind === "open-design") {
    const form = h("form", { class: "form", onsubmit: async (e) => {
      e.preventDefault();
      const f = new FormData(form);
      const texts = Object.fromEntries(ed.texts.map((k) => [k, f.get(k)]).filter(([, v]) => v));
      const sizes = f.getAll("size").map((s) => s.split("x").map(Number));
      if (!sizes.length) return said("Pick at least one size", true);
      await iterate("od-reexport", { texts, sizes, ...f.get("background") && { background: f.get("background") } },
        "Re-export started ($0): new versions come to review");
    } },
      ed.texts.map((k) => h("input", { name: k, placeholder: `New ${k} (blank keeps it)` })),
      h("div", { class: "row wrap small" }, "Background",
        h("label", {}, h("input", { type: "radio", name: "background", value: "", checked: true }), "as is"),
        ed.colours.map((c) => {
          const sw = h("span", { class: "swatch", title: c });
          sw.style.background = c; // CSSOM, which the CSP allows
          return h("label", {}, h("input", { type: "radio", name: "background", value: c }), sw);
        })),
      h("div", { class: "row wrap small" }, ed.sizes.map(([w, hh], i) => h("label", {},
        h("input", { type: "checkbox", name: "size", value: `${w}x${hh}`, checked: i === 0 }), `${w}×${hh}`))),
      h("div", { class: "row" }, h("button", { class: "pri", type: "submit" }, "Re-export")));
    kids.push(form);
  }
  if (a.kind === "nodetool") {
    // the workflow's nodes, read-only; the picked node's settings edit as JSON values
    const fields = h("div", { class: "col tight" });
    const rerun = h("button", { class: "pri", type: "submit" }, "Re-run from here");
    const pick = h("select", { name: "node", onchange: () => show() },
      ed.nodes.map((n) => h("option", { value: n.id }, `${n.id} · ${n.type}`)));
    const show = async () => {
      const node = ed.nodes.find((n) => n.id === pick.value);
      fields.replaceChildren(...Object.entries(node?.settings || {}).map(([k, v]) =>
        h("label", { class: "small" }, h("span", { class: "mono" }, k), h("input", { name: k, value: JSON.stringify(v) }))));
      rerun.textContent = "Re-run from here";
      rerun.disabled = false;
      const r = await window.engine.post(`${path}/iterate`, { source: a.source, action: "nodetool-rerun",
        params: { node: pick.value, settings: {}, dryRun: true } });
      if (r.status === 200) rerun.textContent = `Re-run from here (est. ${money(r.body.estimate)})`;
      // for now only input nodes change (the engine says why otherwise)
      else { rerun.disabled = true; rerun.title = r.body?.error || ""; }
    };
    const form = h("form", { class: "form", onsubmit: async (e) => {
      e.preventDefault();
      const settings = {};
      for (const input of fields.querySelectorAll("input")) {
        try { settings[input.name] = JSON.parse(input.value); } catch { return said(`${input.name}: not a JSON value`, true); }
      }
      await iterate("nodetool-rerun", { node: pick.value, settings }, "Re-run started: new versions come to review");
    } }, pick, fields, h("div", { class: "row" }, rerun));
    if (ed.nodes.length) show();
    kids.push(form);
  }
  if (a.kind === "blender" && ed.presets) {
    const sel = (name, opts, cur) => h("select", { name }, opts.map((o) => h("option", { value: o, selected: o === cur }, o)));
    const form = h("form", { class: "row wrap", onsubmit: async (e) => {
      e.preventDefault();
      const f = new FormData(form);
      // a custom camera has no angle select: keep it
      await iterate("blender-rerender", { preset: f.get("preset"), ...f.get("angle") && { angle: f.get("angle") } },
        ed.estimate === undefined ? "Re-render started ($0 on the Mac): new versions come to review"
          : `Re-render queued in the job's room on GPU pods: new versions come to review`);
    } }, sel("preset", ed.presets, ed.preset), typeof ed.angle === "string" && sel("angle", ed.angles, ed.angle),
      h("button", { class: "pri", type: "submit" },
        ed.estimate === undefined ? "Re-render"
          : `Re-render: up to ${money(ed.estimate)} if every retry is needed (${money(ed.perPod)} per pod)`));
    kids.push(form);
  }
  const ask = h("form", { class: "row", onsubmit: async (e) => {
    e.preventDefault();
    const box = e.target.elements.message;
    if (!box.value.trim()) return;
    const r = await iterate("ask-agent", { message: box.value }, "The agent is on it: a scoped run is queued");
    if (r.status === 202) box.value = "";
  } }, h("input", { name: "message", placeholder: "Ask the agent about this source…" }), h("button", { type: "submit" }, "Ask"));
  return h("div", { class: "card pad col asset", "data-source": a.source },
    h("div", { class: "row" }, h("span", { class: "tag" }, a.kind), h("span", { class: "mono ell grow", title: a.source }, a.source)),
    kids, ask,
    h("div", { class: "row" },
      h("button", { onclick: async () => { const r = await act("post", `${path}/open`, { source: a.source });
        if (r.status === 200) said("Opened on the Mac. Save there, then Bring back saved version."); } }, "Open in ↗"),
      h("button", { onclick: async () => { const r = await act("post", `${path}/import`, { source: a.source });
        if (r.status === 202) said("Brought back as a new version: it is in review"); } }, "Bring back saved version")),
    status);
};

const assetsView = async (ref) => {
  const list = await get(`/api/campaigns/${ref.split("/").map(enc).join("/")}/assets`);
  return list.length ? h("div", { class: "assets" }, list.map((a) => assetCard(a.job, a)))
    : h("p", { class: "mut" }, "No sources yet: they appear when a job's run comes back.");
};

const boardView = async (org, ref) => {
  const name = ref.endsWith("/brand-kit") ? "Brand kit" : ref.slice(org.length + 1);
  const tabs = h("div", { class: "tabs" }, [["board", "Board"], ["assets", "Assets"]].map(([k, label]) =>
    h("button", { class: S.tab === k ? "sel" : "", onclick: () => { S.tab = k; render(); } }, label)));
  const head = [crumbs(h("a", { onclick: () => go(org, null) }, org), name), h("h1", { class: "title" }, name), tabs];
  if (S.tab === "assets") return [...head, await assetsView(ref)];
  const jobs = await get(`/api/jobs?campaign=${enc(ref)}`);
  const board = h("div", { class: "board" }, COLUMNS.map(([title], i) => h("div", { class: `colm${i === 0 || i === 5 ? " narrow" : ""}` },
    h("div", { class: "hd" }, h("h4", {}, title), h("span", { class: "mut small", "data-count": i }, "0")),
    h("div", { class: "col", "data-col": i }), i === 0 && draftForm(ref))));
  // the strip shows once the campaign has stage jobs (a refused Run makes them)
  const strip = h("div", { class: "stage-strip", hidden: true }, h("h4", {}, "Stages"),
    h("div", { class: "row" }, ["input", "strategy"].map((s) => h("div", { "data-slot": s }))));
  const view = h("div", {}, strip, board);
  for (const j of jobs) placeCard(j, view);
  return [...head, view];
};

const run = async (id) => {
  const r = await act("post", `/api/jobs/${enc(id)}/run`);
  if (r.status === 200) placeCard(r.body);
  // a refusal for unapproved stages may have made their drafts
  else if (r.status === 409 && S.campaign && r.body?.error?.startsWith("campaign stages not approved")) render();
};

// ---- Inbox ----
// a review job opens full-screen review (review.js); anything else opens the job panel
const inboxRow = (j, note) => h("tr", { class: "click", ...j.state === "ready for review"
  ? { "data-review": j.id, onclick: () => openReview(j.id) } : { onclick: () => openPanel(j.id) } },
  h("td", {}, h("b", {}, j.title)), h("td", { class: "mut" }, `${j.org} / ${j.campaign}`),
  h("td", {}, pill(j.state)), h("td", { class: "small mut" }, note));
const inboxSection = (title, rows, none) => [h("h4", {}, title),
  h("div", { class: "card sect" }, rows.length ? h("table", { class: "t" }, rows) : h("p", { class: "pad small mut" }, none))];

// a campaign stage waiting for approval: Approve finalizes it with every item, Open reviews it first
const stageRow = (j) => h("tr", { "data-stage": j.id },
  h("td", {}, h("b", {}, j.title)), h("td", { class: "mut" }, `${j.org} / ${j.campaign}`),
  h("td", {}, pill(j.state)), h("td", {}, h("div", { class: "row" },
    button("Open", () => openReview(j.id)),
    h("button", { class: "pri", onclick: async () => {
      const r = await act("post", `/api/jobs/${enc(j.id)}/finalize`, { items: j.items.map((i) => i.file) });
      if (r.status === 200 && S.view === "inbox") render();
    } }, "Approve"))));

const inboxView = async () => {
  const ib = await get("/api/inbox"), q = ib.queue;
  // the queue lists ids only: its rows show each job's title (or the id if it is gone)
  const queued = await Promise.all([...q.running, ...q.queued].map((id) => get(`/api/jobs/${enc(id)}`).catch(() => null)));
  return [h("h1", { class: "title" }, "Inbox"), ...[
    inboxSection("Spend approval", ib.spend.map((j) => inboxRow(j, "needs spend approval")), "No spend waiting"),
    inboxSection("Stages", ib.stages.map(stageRow), "No stages waiting"),
    inboxSection("Ready for review", ib.review.map((j) => inboxRow(j, `${j.items.length} items`)), "Nothing to review"),
    inboxSection("Failed / stopped", ib.failed.map((j) => inboxRow(j, j.error)), "Nothing failed"),
    inboxSection("Blocked", ib.blocked.map((j) => inboxRow(j, `waiting on ${j.blockedBy.join(", ")}`)), "Nothing blocked"),
    inboxSection(`Queue${q.paused ? " (paused)" : ""}`, [...q.running, ...q.queued].map((id, n) => queued[n]
      ? inboxRow(queued[n], n < q.running.length ? "running" : "in the queue")
      : h("tr", {}, h("td", { class: "mono" }, id))), "Nothing running or queued")].flat()];
};

// ---- job panel ----
const runsTable = (j) => h("table", { class: "t" },
  h("tr", {}, ["Run", "Exit", "Cost", "Started", "Ended"].map((c) => h("th", {}, c))),
  j.runs.map((r) => h("tr", {}, h("td", {}, String(r.n)), h("td", {}, r.ended ? String(r.exit ?? "—") : "running"),
    h("td", {}, money(r.cost)), h("td", {}, when(r.started)), h("td", {}, when(r.ended)))));

// Where the job runs (j.inCloud, from GET /api/jobs/:id). A draft, failed or stopped job of a local
// campaign can be sent to run in its own cloud room; the campaign's other jobs stay on the Mac.
const cloudRow = (j) => {
  const note = (text) => h("div", { class: "small mut", "data-cloud": "" }, text);
  if (j.inCloud === "campaign") return note("Runs in the cloud (a cloud project)");
  if (j.inCloud === "job") return note("Runs in the cloud (its own room)");
  if (j.cloud) return note("Sent to the cloud, but the project's volume or key is gone: it runs on the Mac");
  return j.kind !== "brand-kit" && ["draft", "failed", "stopped"].includes(j.state) && h("div", { class: "row small", "data-cloud": "" },
    h("button", { onclick: async (e) => {
      const b = e.target;
      b.disabled = true;
      b.textContent = "Making its cloud side…";
      const r = await act("post", `/api/jobs/${enc(j.id)}/cloud`);
      if (r.status === 200) {
        if (S.open === j.id) S.openCloud = "job";
        b.closest("[data-cloud]").replaceWith(cloudRow({ ...r.body, inCloud: "job" }));
      } else { b.disabled = false; b.textContent = "Run in the cloud"; }
    } }, "Run in the cloud"),
    h("span", { class: "mut" }, "room $0.08/h while it runs, plus what it spends; while it runs it holds the " +
      "project's budget, so the Mac jobs' paid calls wait"));
};

const details = (j) => {
  const dir = `jobs/${j.id}/`;
  const draft = j.state === "draft" && h("form", { class: "card pad form", onsubmit: async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    const r = await act("patch", `/api/jobs/${enc(j.id)}`, { title: f.get("title"), criteria: f.get("criteria") });
    if (r.status === 200) placeCard(r.body);
  } }, h("h4", {}, "Draft"),
    h("input", { name: "title", value: j.title }),
    h("textarea", { name: "criteria", rows: 4 }, j.criteria),
    h("div", { class: "row" }, h("button", { type: "submit" }, "Save"),
      h("button", { class: "pri right", type: "button", onclick: () => run(j.id) }, "▶ Run")));
  return [draft, cloudRow(j),
    j.error && h("div", { class: "note bad" }, j.error),
    !draft && h("div", {}, h("h4", {}, "Acceptance criteria"), h("p", { class: "small pre" }, j.criteria)),
    h("h4", {}, `Items (${j.items.length})`),
    j.items.length ? h("table", { class: "t" }, h("tr", {}, h("th", {}, "Item"), h("th", {}, "Version"), h("th", {}, "Review")),
      j.items.map((i) => h("tr", {}, h("td", { class: "mono" }, `runs/${i.run}/items/${i.file}`),
        h("td", {}, `v${i.version}`), h("td", {}, i.dropped ? "dropped" : i.review || "open"))))
      : h("p", { class: "small mut" }, LIVE.includes(j.state) ? "Items appear when the run returns." : "No items."),
    h("h4", {}, "Return package"),
    h("div", { class: "mono small col tight" }, h("span", {}, dir + "job.json"),
      j.runs.at(-1)?.report && h("span", {}, dir + j.runs.at(-1).report),
      j.handoff && h("span", {}, dir + j.handoff),
      j.sources.map((s) => h("span", {}, dir + s))),
    h("h4", {}, "Runs & cost"), j.runs.length ? runsTable(j) : h("p", { class: "small mut" }, "Not run yet.")];
};

// one stream-json line as a line of the agent tail, or null to skip it
const tailLine = (raw) => {
  let m;
  try { m = JSON.parse(raw); } catch { return h("div", {}, raw); }
  if (m.type === "assistant") return (m.message?.content || []).map((c) =>
    c.type === "text" ? h("div", {}, c.text) : c.type === "tool_use" ? h("div", { class: "k-tool" }, `→ ${c.name}`) : null);
  if (m.type === "user" && typeof m.message?.content === "string") return h("div", { class: "k-you" }, m.message.content);
  if (m.type === "result") return h("div", { class: "k-cost" }, `done · ${money(m.total_cost_usd)}`);
  if (m.type === "system") return h("div", { class: "k-sys" }, m.subtype || "system");
  return null;
};

// what the user tells a running job's agent (the panel and Live's cards)
const tellForm = (id) => h("form", { class: "row", onsubmit: async (e) => {
  e.preventDefault();
  const input = e.target.elements.message;
  if (!input.value.trim()) return;
  const r = await act("post", `/api/jobs/${enc(id)}/tell`, { message: input.value });
  if (r.status === 200) input.value = "";
} }, h("input", { name: "message", placeholder: "Tell the agent…" }), h("button", { type: "submit" }, "Tell"));

// set when an event for the job being opened lands while its panel is still being fetched
let panelStale = false;
const openPanel = async (id) => {
  const was = S.open;
  S.open = id;
  panelStale = false;
  let j;
  try {
    j = await get(`/api/jobs/${enc(id)}`);
    if (panelStale && S.open === id) j = await get(`/api/jobs/${enc(id)}`);
  } catch (e) { S.open = was; return alert(e.message); }
  if (S.open !== id) return;
  S.openCloud = j.inCloud;
  document.querySelector(".jcard.open")?.classList.remove("open");
  document.getElementById(`card-${id}`)?.classList.add("open");
  $("sheet").replaceChildren(
    h("div", { class: "hd" }, h("div", { class: "row" },
      h("button", { class: "ghost", onclick: closePanel }, "✕"),
      h("h1", { class: "grow ell", id: "p-title" }, j.title), h("span", { id: "p-state" }, pill(j.state)),
      h("button", { class: "bad", id: "p-stop", hidden: !LIVE.includes(j.state),
        onclick: () => act("post", `/api/jobs/${enc(id)}/stop`) }, "■ Stop")),
      h("div", { class: "small mut mt6" }, `${j.org} / ${j.campaign} · ${j.id}`)),
    h("div", { class: "bd" }, h("div", {}, h("div", { id: "p-details", class: "col" }, details(j)),
      h("div", { id: "p-assets", class: "col" })),
      h("div", {}, h("h4", {}, "Agent session"), h("div", { class: "stream", id: "p-tail" }), tellForm(id))));
  $("sheet").dataset.id = id;
  $("sheet").hidden = false;
  loadAssets(j);
  window.engine.tail(id);
};
const closePanel = () => {
  document.querySelector(".jcard.open")?.classList.remove("open");
  S.open = null;
  delete $("sheet").dataset.id;
  $("sheet").hidden = true;
  window.engine.tail(null);
};

// the panel's sources: fetched on open and again only when the job's sources change, so the edit
// forms keep what is typed while the job changes
const loadAssets = (j) => {
  $("p-assets").dataset.sources = j.sources.join("\n");
  get(`/api/jobs/${enc(j.id)}/assets`).then((list) => {
    if (S.open === j.id) $("p-assets").replaceChildren(...list.length
      ? [h("h4", {}, `Assets (${list.length})`), ...list.map((a) => assetCard(j.id, a))] : []);
  }).catch(() => {});
};

// the open panel follows its job without touching the tail or what is typed in Tell
const refreshPanel = (j) => {
  if ($("p-assets").dataset.sources !== j.sources.join("\n")) loadAssets(j);
  $("p-title").textContent = j.title;
  $("p-state").replaceChildren(pill(j.state));
  $("p-stop").hidden = !LIVE.includes(j.state);
  // a draft's form is being edited: leave it until the job leaves draft
  if (j.state !== "draft") $("p-details").replaceChildren(...details({ ...j, inCloud: S.openCloud }).filter(Boolean));
};

window.engine.onTail((id, event, data) => {
  if (id !== S.open || event !== "message") return;
  const tail = $("p-tail"), atEnd = tail.scrollTop + tail.clientHeight >= tail.scrollHeight - 4;
  const line = tailLine(data);
  if (line) tail.append(...[line].flat().filter(Boolean));
  if (atEnd) tail.scrollTop = tail.scrollHeight;
});

let inboxTimer, liveTimer, spendTimer;
// Spend keeps an amount being typed: it redraws only when no input there has the focus
const typing = () => document.activeElement?.matches("#main input");
window.engine.onEvents(async ({ id, state }) => {
  if (id === S.open && $("sheet").dataset.id !== id) panelStale = true;
  // the inbox redraws on any change, unless a review is open over it
  if (S.view === "inbox" && $("review").hidden) {
    clearTimeout(inboxTimer);
    inboxTimer = setTimeout(() => { if (S.view === "inbox" && $("review").hidden) render(); }, 300);
  }
  if (S.view === "spend") {
    clearTimeout(spendTimer);
    spendTimer = setTimeout(() => { if (S.view === "spend" && !typing()) render(); }, 300);
  }
  if (S.view === "live") { clearTimeout(liveTimer); liveTimer = setTimeout(syncLive, 200); }
  const shown = document.getElementById(`card-${id}`) || id === S.open;
  const ended = !LIVE.includes(state) && awaiting.get(id);
  if (!shown && !S.campaign && !ended) return;
  let j;
  try { j = await get(`/api/jobs/${enc(id)}`); } catch { return; }
  // an asset card that started an iteration hears how it ended
  if (ended) { awaiting.delete(id); for (const f of ended) f(j); }
  if (S.campaign === `${j.org}/${j.campaign}`) placeCard(j);
  // only a panel already drawn for this job refreshes; one still opening re-fetches itself
  if (id === S.open && $("sheet").dataset.id === id) {
    // a new run starts a new stream: follow it
    if (state === "starting") { $("p-tail").replaceChildren(); window.engine.tail(id); }
    refreshPanel(j);
  }
});

window.engine.onQueue((q) => { S.paused = q.paused; rail(); });

// The engine dropped or came back: say so, or refetch what changed meanwhile, unless the user is
// in the middle of something (an open panel or a draft form keeps its state).
let engineUp = null; // seeded by render(), then followed from main's "engine" messages
window.engine.onEngine((up) => {
  const was = engineUp;
  engineUp = up;
  if (was === null || was === up || S.open || document.getElementById("tpl-modal") ||
    document.querySelector("#main form:not([hidden])")) return;
  if (up) render();
  else $("main").replaceChildren(DOWN());
});

// ---- Live: a card per running job, each with its own agent stream (main.js "watch") ----
const TAIL = 12;
const liveCard = (j) => h("div", { class: "card pad col live", "data-live": j.id },
  h("div", { class: "row" }, h("b", { class: "grow ell", onclick: () => openPanel(j.id) }, j.title),
    h("span", { class: "small mut", "data-cost": "" }, money(j.cost)),
    h("button", { class: "bad", onclick: () => act("post", `/api/jobs/${enc(j.id)}/stop`) }, "■ Stop")),
  h("div", { class: "small mut" }, `${j.org} / ${j.campaign}`),
  h("div", { class: "row small", "data-progress": "", hidden: true }, h("progress", { class: "grow" }), h("span", {})),
  h("div", { class: "stream" }), tellForm(j.id));
const liveOf = (id) => document.querySelector(`[data-live="${CSS.escape(id)}"]`);

// Adds cards for jobs that started and drops those that ended; cards that stay keep what is typed.
// After each await the user may have left Live: then it stops (the view that replaced it closed the
// streams already).
const syncLive = async () => {
  const shown = () => S.view === "live" && $("live-grid");
  if (!shown()) return;
  let q;
  try { q = await get("/api/queue"); } catch { return; }
  if (!shown()) return;
  for (const c of [...$("live-grid").children]) if (!q.running.includes(c.dataset.live)) c.remove();
  for (const id of q.running) {
    if (liveOf(id)) continue;
    const j = await get(`/api/jobs/${enc(id)}`).catch(() => null);
    if (!shown()) return;
    if (j && !liveOf(id)) $("live-grid").append(liveCard(j));
  }
  $("live-none").hidden = !!$("live-grid").children.length;
  window.engine.watch(q.running);
};
// a hidden window holds no streams (main drops them): shown again, it opens them again
window.engine.onShow(() => {
  if (S.open) { $("p-tail").replaceChildren(); window.engine.tail(S.open); }
  syncLive();
});

window.engine.onLive((id, event, data) => {
  const card = liveOf(id);
  if (!card) return;
  if (event === "state") {
    try { card.querySelector("[data-cost]").textContent = money(JSON.parse(data).cost); } catch {}
    return;
  }
  const tail = card.querySelector(".stream"), line = tailLine(data);
  if (line) tail.append(...[line].flat().filter(Boolean));
  while (tail.children.length > TAIL) tail.firstChild.remove();
});

// ponytail: render progress has no event, so the shown cards poll it every 2 s
setInterval(() => {
  if (S.view !== "live") return;
  for (const card of document.querySelectorAll("[data-live]")) get(`/api/jobs/${enc(card.dataset.live)}/progress`)
    .then((p) => {
      const row = card.querySelector("[data-progress]");
      row.hidden = !p;
      if (!p) return;
      Object.assign(row.firstChild, { value: p.done, max: p.total || 1 });
      row.lastChild.textContent = `${p.done}/${p.total} frames · render ${p.attempt}`;
    }).catch(() => {});
}, 2000);

const liveView = () => [h("h1", { class: "title" }, "Live"),
  h("p", { class: "mut", id: "live-none" }, "Nothing running."), h("div", { class: "assets", id: "live-grid" })];

// ---- Spend: per campaign and brand kit, with the jobs waiting for an approval ----
const waitingRow = (j) => {
  const usd = h("input", { type: "number", min: 0, step: "0.01", value: String(j.needsApproval?.usd ?? 0), class: "usd" });
  return h("tr", { "data-waiting": j.id },
    h("td", {}, h("b", {}, j.title)), h("td", { class: "mono mut" }, j.id),
    h("td", {}, `needs ${money(j.needsApproval?.usd)}`, h("span", { class: "mut" }, ` · ${money(j.needsApproval?.remaining)} left`)),
    h("td", {}, h("div", { class: "row" }, usd, h("button", { class: "pri", onclick: async () => {
      const r = await act("post", `/api/jobs/${enc(j.id)}/approve-spend`, usd.value === "" ? {} : { usd: Number(usd.value) });
      if (r.status === 200) render();
    } }, "Approve"))));
};
const spendView = async () => {
  const sp = await get("/api/spend");
  const cards = await Promise.all(sp.campaigns.map(async (c) => {
    const waiting = (await Promise.all(c.waiting.map((id) => get(`/api/jobs/${enc(id)}`).catch(() => null)))).filter(Boolean);
    return h("div", { class: "card pad col sect", "data-ref": c.ref },
      h("div", { class: "row" }, h("h2", { class: "grow" }, c.ref.endsWith("/brand-kit") ? `${c.ref.split("/")[0]} brand kit` : c.ref),
        h("span", {}, `${money(c.spent)} / ${money(c.cap)}`)),
      h("meter", { min: 0, max: c.cap || 1, value: c.spent, high: (c.cap || 1) * 0.8 }),
      h("div", { class: "small mut" }, `${money(c.reserved)} reserved`,
        c.openrouterUsage != null && ` · OpenRouter says ${money(c.openrouterUsage)}`),
      c.drift != null && h("div", { class: "note warn" }, `The ledger and OpenRouter differ by ${money(c.drift)}`),
      c.error && h("div", { class: "note warn" }, c.error),
      waiting.length > 0 && h("table", { class: "t" }, waiting.map(waitingRow)));
  }));
  const rp = sp.runpod;
  return [h("h1", { class: "title" }, "Spend"),
    rp && h("div", { class: `note${rp.error ? " warn" : ""} sect` }, rp.error ? `Runpod: ${rp.error}`
      : `Runpod balance ${money(rp.balance)} · ${money(rp.spendPerHr)}/hr now` +
        (rp.billedToday != null ? ` · ${money(rp.billedToday)} billed today` : "") +
        (rp.settling ? " (a room is running: its hours settle when it ends)" : "")),
    rp?.drift != null && h("div", { class: "note warn sect" }, `Today's Runpod billing and the ledger differ by ${money(rp.drift)}`),
    rp?.billingError && h("div", { class: "note warn sect" }, `Runpod billing: ${rp.billingError}`),
    ...cards];
};

// ---- views ----

// only the latest render draws: a slow earlier one (the Library, say) must not overwrite it
let renders = 0;
const render = async () => {
  const mine = ++renders;
  closeModal();
  rail();
  let view;
  try {
    const q = await get("/api/queue");
    S.paused = q.paused;
    S.orgs = await get("/api/orgs");
    rail();
    view = S.view === "inbox" ? await inboxView()
      : S.view === "live" ? liveView()
      : S.view === "spend" ? await spendView()
      : S.campaign ? await boardView(S.org, S.campaign)
      : S.org ? await orgView(S.org) : await libraryView();
    engineUp = true;
  } catch (e) {
    if (e.message === "down") engineUp = false;
    view = e.message === "down" ? [DOWN()] : [h("div", { class: "note bad" }, e.message)];
  }
  if (mine !== renders) return;
  $("main").replaceChildren(...[view].flat().filter(Boolean));
  // Live opens its streams once its grid is drawn; any other view closes them
  if (S.view === "live") syncLive();
  else window.engine.watch([]);
};

render();
