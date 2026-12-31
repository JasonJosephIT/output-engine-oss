// Fakes for cloud job rooms (#39). fakeRunpod: Runpod REST (/v1 pods and network volumes), GraphQL
// (/graphql: balance and secrets), network volumes, and OpenRouter (/api/v1/keys), recording every call. fakeCore: the
// rooms' cloudroom-core behind Runpod's proxy, one server for every pod at /<pod id>/v1/..., up only
// while its pod is RUNNING, answering only that pod's CLOUDROOM_TOKEN. Each session's records stream
// as SSE `record` events (id = sequence, resumed with ?after= or Last-Event-ID).
import http from "node:http";

export const RUNPOD = "rp-mac-key-0123456789", MGMT = "or-mgmt-key-0123456789";

const listen = async (t, server) => {
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => new Promise((r) => { server.closeAllConnections(); server.close(r); }));
  return `http://127.0.0.1:${server.address().port}`;
};
const bodyOf = (req) => new Promise((resolve) => {
  const chunks = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", () => resolve(chunks.length ? JSON.parse(Buffer.concat(chunks)) : undefined));
});

// knobs: onCreate(pod, spec) (hears each pod made, e.g. to play a GPU render pod), failStart (that many pod starts answer 500), failStop ({ <pod id>: n }: its next n stops answer
// 500), failKeyDelete (that many OpenRouter key DELETEs answer 500), pods (what is there already), secrets,
// billed (pod billing records), usage (every OpenRouter key's usage)
export const fakeRunpod = async (t, knobs = {}) => {
  const calls = [], pods = knobs.pods ?? [], secrets = knobs.secrets ?? [];
  let n = 0;
  const server = http.createServer(async (req, res) => {
    const body = await bodyOf(req);
    calls.push({ method: req.method, url: req.url, body });
    const send = (status, obj) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(obj));
    const want = req.url.startsWith("/api/v1") ? MGMT : RUNPOD;
    if (req.headers.authorization !== `Bearer ${want}`) return send(401, { error: "bad auth" });
    if (req.url === "/graphql") {
      const q = body.query;
      if (q.includes("clientBalance"))
        return send(200, { data: { myself: { clientBalance: 20, currentSpendPerHr: 0, spendLimit: 80 } } });
      if (q.includes("secretDelete")) {
        const id = /secretDelete\(id: "([^"]+)"\)/.exec(q)[1];
        secrets.splice(secrets.findIndex((s) => s.id === id), 1);
        return send(200, { data: { secretDelete: null } });
      }
      if (q.includes("secretCreate")) {
        const s = { id: `sec${++n}`, name: body.variables.name, value: body.variables.value };
        secrets.push(s);
        return send(200, { data: { secretCreate: { id: s.id, name: s.name } } });
      }
      if (q.includes("secrets")) return send(200, { data: { myself: { secrets } } });
    }
    if (req.method === "POST" && req.url === "/v1/pods") {
      const pod = { id: `pod${++n}`, name: body.name, desiredStatus: "RUNNING", env: body.env };
      pods.push(pod);
      knobs.onCreate?.(pod, body);
      return send(200, pod);
    }
    if (req.method === "GET" && req.url === "/v1/pods") return send(200, pods);
    // making a campaign's cloud side (a job sent to the cloud): a new volume and a new campaign key
    if (req.method === "GET" && req.url === "/v1/networkvolumes") return send(200, []);
    if (req.method === "POST" && req.url === "/v1/networkvolumes")
      return send(200, { id: `vol-${++n}`, name: body.name, dataCenterId: body.dataCenterId });
    if (req.method === "GET" && req.url.startsWith("/v1/billing/pods?")) return send(200, knobs.billed ?? []);
    if (req.method === "GET" && /^\/api\/v1\/keys\/[^/]+$/.test(req.url)) return send(200, { data: { usage: knobs.usage ?? 0 } });
    if (req.method === "POST" && req.url === "/api/v1/keys")
      return send(201, { data: { hash: `hash${++n}` }, key: "fk-or-v1-new-campaign-0123456789" });
    if (/^\/v1\/networkvolumes\/[^/]+$/.test(req.url) && req.method === "DELETE") return send(200, {});
    if (/^\/api\/v1\/keys\/[^/]+$/.test(req.url) && req.method === "DELETE") {
      if (knobs.failKeyDelete > 0) { knobs.failKeyDelete--; return send(500, { error: "try later" }); }
      return send(200, { data: {} });
    }
    const m = /^\/v1\/pods\/([^/]+)(?:\/(start|stop))?$/.exec(req.url);
    const pod = m && pods.find((p) => p.id === m[1]);
    if (m && !pod) return send(404, { error: "pod not found" });
    if (m && req.method === "GET") return send(200, pod);
    if (m && req.method === "DELETE") { pods.splice(pods.indexOf(pod), 1); return send(200, {}); }
    if (m?.[2] === "start") {
      if (knobs.failStart > 0) { knobs.failStart--; return send(500, { error: "no capacity on this host" }); }
      pod.desiredStatus = "RUNNING";
      return send(200, pod);
    }
    if (m?.[2] === "stop") {
      if (knobs.failStop?.[pod.id] > 0) { knobs.failStop[pod.id]--; return send(500, { error: "busy" }); }
      pod.desiredStatus = "EXITED";
      return send(200, pod);
    }
    send(404, { error: "no such fake route" });
  });
  const base = await listen(t, server);
  return { calls, pods, secrets, knobs, urls: { runpodUrl: `${base}/v1`, runpodGraphqlUrl: `${base}/graphql`,
    openrouterUrl: `${base}/api/v1` } };
};

// pods: fakeRunpod's list. cut: a session id whose stream is cut after its next event (once).
// refuse: route endings answered 500 (e.g. "/prompts"), the error saying why (set it to echo a value).
export const fakeCore = async (t, pods) => {
  const calls = [], sessions = new Map(), cut = new Set(), refuse = new Set();
  let seq = 0;
  const session = (sid) => sessions.get(sid) ?? sessions.set(sid, { records: [], streams: new Set() }).get(sid);
  // a record as Core streams it; native is the harness's own line (claude's stream-json)
  const push = (sid, native) => {
    const r = { sequence: ++seq, session_id: sid, kind: "native_record", data: {}, native: JSON.stringify(native) };
    const s = session(sid);
    s.records.push(r);
    for (const send of s.streams) send(r);
  };
  const server = http.createServer(async (req, res) => {
    const body = await bodyOf(req);
    const [, pid, route = ""] = /^\/([^/]+)(\/.*)?$/.exec(req.url.split("?")[0]) ?? [];
    const call = { pod: pid, method: req.method, route, body, auth: req.headers.authorization };
    calls.push(call);
    const send = (status, obj) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(obj));
    const pod = pods.find((p) => p.id === pid);
    if (pod?.desiredStatus !== "RUNNING") return send(502, { error: "proxy: pod not reachable" });
    if (req.headers.authorization !== `Bearer ${pod.env.CLOUDROOM_TOKEN}`) return send(401, { error: "unauthorized" });
    if ([...refuse].some((r) => route.endsWith(r))) return send(500, { error: `refused ${api.why}` });
    if (route === "/v1/capabilities") return send(200, { claude_auth: true, child_threads: true });
    if (route === "/v1/accounts/claude/token") return send(202, { receipt: "accepted" });
    if (route === "/v1/sessions" && req.method === "POST") {
      session(`cr_${body.request_id}`);
      return send(202, { session_id: `cr_${body.request_id}`, receipt: "accepted" });
    }
    const m = /^\/v1\/sessions\/([^/]+)(?:\/(prompts|interrupt|stream))?$/.exec(route);
    if (!m || !sessions.has(m[1])) return send(404, { error: "unknown session" });
    if (!m[2]) return send(200, { session_id: m[1], state: "running" });
    if (m[2] !== "stream") return send(202, { session_id: m[1], receipt: "accepted" });
    const after = Number(req.headers["last-event-id"] ?? new URL(req.url, "http://x").searchParams.get("after") ?? 0);
    call.after = after;
    res.writeHead(200, { "content-type": "text/event-stream" });
    const s = session(m[1]);
    const out = (r) => {
      res.write(`event: record\nid: ${r.sequence}\ndata: ${JSON.stringify(r)}\n\n`);
      if (cut.delete(m[1])) { s.streams.delete(out); res.end(); }
    };
    for (const r of s.records.filter((r) => r.sequence > after)) { out(r); if (res.writableEnded) return; }
    s.streams.add(out);
    res.on("close", () => s.streams.delete(out));
  });
  const base = await listen(t, server);
  const api = { calls, push, cut, refuse, sessions, roomUrl: `${base}/{pod}`, why: "",
    of: (route) => calls.filter((c) => c.route.endsWith(route) && c.method === "POST") };
  return api;
};
