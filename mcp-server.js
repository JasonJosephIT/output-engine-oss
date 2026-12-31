// The engine's own MCP server: JSON-RPC 2.0 over Streamable HTTP, one POST per message, plain
// JSON replies. ponytail: no SSE stream and no sessions — every tool answers in one reply.

const str = (description) => ({ type: "string", ...description && { description } });

// The tool table. Later tickets add rows; each row's run gets the arguments and returns data.
export const engineTools = (index, jobs) => ({
  list_orgs: {
    description: "List the orgs under the org root.",
    inputSchema: { type: "object", properties: {} },
    run: () => index.orgs(),
  },
  list_workspaces: {
    description: "List the workspaces: orgs under the org root plus project folders registered with add_workspace.",
    inputSchema: { type: "object", properties: {} },
    run: () => index.workspaces(),
  },
  add_workspace: {
    description: "Register a project folder as a workspace: scaffolds <path>/output-engine/ " +
      "(workspace.json, brand-kit/, cast/, projects/) without overwriting anything, and adds it to workspaces.json.",
    inputSchema: { type: "object", properties: { path: str("absolute path to the project folder") },
      required: ["path"] },
    run: ({ path }) => index.addWorkspace(path),
  },
  list_campaigns: {
    description: "List the campaigns of one org.",
    inputSchema: { type: "object", properties: { org: { type: "string" } }, required: ["org"] },
    run: ({ org }) => {
      const campaigns = index.campaigns(org);
      if (!campaigns) throw new Error(`unknown org: ${org}`);
      return campaigns;
    },
  },
  list_jobs: {
    description: "List a campaign's jobs (not archived ones), optionally only those in one state.",
    inputSchema: { type: "object", properties: { campaign: str("<org>/<campaign>"),
      state: str("draft, queued, starting, running, ready for review, finalized, failed or stopped") },
    required: ["campaign"] },
    run: ({ campaign, state }) => jobs.list(campaign, state),
  },
  get_job: {
    description: "Get one job's job.json.",
    inputSchema: { type: "object", properties: { id: str() }, required: ["id"] },
    run: ({ id }) => jobs.get(id),
  },
  create_job: {
    description: "Create a draft job in a campaign, or a brand kit job in <org>/brand-kit (needs target).",
    inputSchema: { type: "object", properties: { campaign: str("<org>/<campaign> or <org>/brand-kit"),
      title: str(), stages: { type: "array", items: str() }, criteria: str("acceptance criteria"),
      target: str('brand kit jobs only: "design", "product:<slug>" or "ingredients:<slug>"'),
      render: { type: "object", description: "campaign jobs that render a product: run_job waits " +
        "until its product entry is complete. With a kind, the engine renders it in Blender on the Mac " +
        "(turntable: draft only; lighting-set: draft or product-real stills) and checks the frames",
        properties: { product: str("product slug"), ingredients: { type: "boolean" },
        kind: { enum: ["turntable", "lighting-set", "pour", "scatter"] },
        detail: { enum: ["draft", "product-real", "hero-macro"] },
        angle: { description: 'front, three-quarter, back, top-down, low-hero, macro, or { camera: { location: ' +
          "[x, y, z], rotation: [x, y, z] (degrees), lens (mm) } }" },
        aspect: { enum: ["1:1", "4:5", "9:16", "16:9"] }, seconds: { type: "number", description: "motion, 3–15" },
        preset: str("lighting preset name (GET /api/presets)"),
        presets: { type: "array", items: str(), description: "lighting-set: one still per preset" } },
        required: ["product"] },
      comfy: { type: "object", description: "campaign jobs only, no render: the engine runs this Comfy Cloud " +
        "workflow (plugins/output-engine/comfy/workflows/<workflow>.json) on the Mac and the outputs go to review",
        properties: { workflow: str("workflow slug"), inputs: { type: "object", description: "by the " +
          "workflow's map: prompt, seed, width, height, ..." }, images: { type: "object",
          description: "{ <input>: path relative to the campaign folder }, uploaded first" } },
        required: ["workflow"] },
      estimate: { type: "number", description: "planned metered spend in USD; run_job waits for " +
        "approve_spend when it is over what the campaign has left" },
      renderReview: { type: "boolean", description: "render jobs: false finalizes renders that pass " +
        "their checks; default from the campaign's campaign.json, else false" } },
    required: ["campaign", "title", "stages", "criteria"] },
    run: (args) => jobs.create(args),
  },
  run_job: {
    description: "Queue a draft, failed or stopped job; it starts when a local slot is free. " +
      "A campaign job needs the org's DESIGN.md locked; a render job whose product entry is " +
      "incomplete waits on brand kit jobs (blockedBy).",
    inputSchema: { type: "object", properties: { id: str() }, required: ["id"] },
    run: ({ id }) => jobs.run(id),
  },
  tell_job: {
    description: "Send a starting or running job's agent another message.",
    inputSchema: { type: "object", properties: { id: str(), message: str() }, required: ["id", "message"] },
    run: ({ id, message }) => jobs.tell(id, message),
  },
  stop_job: {
    description: "Stop a queued, starting or running job; run_job retries it.",
    inputSchema: { type: "object", properties: { id: str() }, required: ["id"] },
    run: ({ id }) => jobs.stop(id),
  },
  review_items: {
    description: "Pass or redo items of a job that is ready for review. Any redo queues a new run.",
    inputSchema: { type: "object", properties: { id: str(), items: { type: "array", items: {
      type: "object", properties: { item: str("item file name"), verdict: { enum: ["pass", "redo"] },
        feedback: str() }, required: ["item", "verdict"] } } }, required: ["id", "items"] },
    run: ({ id, items }) => jobs.review(id, items),
  },
  finalize_job: {
    description: "Finalize a job with the given items (default: the passed ones); the rest are dropped.",
    inputSchema: { type: "object", properties: { id: str(), items: { type: "array", items: str() } },
      required: ["id"] },
    run: ({ id, items }) => jobs.finalize(id, items),
  },
  approve_spend: {
    description: "Approve the spend a queued job waits for (needsApproval): raises its campaign's " +
      "cap (or its org's brand kit cap) by what it needs, or by usd, and lets it run.",
    inputSchema: { type: "object", properties: { run: str("the job id"), usd: { type: "number",
      description: "optional: approve this much instead (it must fit afterwards)" } },
    required: ["run"] },
    run: ({ run, usd }) => jobs.approveSpend(run, usd),
  },
});

// Answers one JSON-RPC message: { status, reply } where reply is undefined for a notification.
export async function answerMcp(msg, tools) {
  if (!msg || typeof msg !== "object" || Array.isArray(msg))
    return { status: 400, reply: { jsonrpc: "2.0", id: null,
      error: { code: -32600, message: "invalid request" } } };
  const { id = null, method, params = {} } = msg;
  if (String(method).startsWith("notifications/")) return { status: 202 };
  const ok = (result) => ({ status: 200, reply: { jsonrpc: "2.0", id, result } });
  if (method === "initialize") return ok({ protocolVersion: "2025-06-18",
    capabilities: { tools: {} }, serverInfo: { name: "output-engine", version: "0.1.0" } });
  if (method === "tools/list") return ok({ tools: Object.entries(tools)
    .map(([name, { description, inputSchema }]) => ({ name, description, inputSchema })) });
  if (method === "tools/call") {
    const tool = Object.hasOwn(tools, params.name) && tools[params.name];
    const text = (s) => [{ type: "text", text: s }];
    if (!tool) return ok({ content: text(`unknown tool: ${params.name}`), isError: true });
    try { return ok({ content: text(JSON.stringify(await tool.run(params.arguments || {}))) }); }
    catch (e) { return ok({ content: text(e.message), isError: true }); }
  }
  return { status: 200, reply: { jsonrpc: "2.0", id,
    error: { code: -32601, message: `method not found: ${method}` } } };
}
