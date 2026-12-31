// Cloud campaigns: one Runpod network volume and one capped OpenRouter key per campaign, the room
// keys as Runpod secrets, and the Runpod balance check every pod creation goes through.
// campaign.json { cloud, cloudJobs, volume: { id, dataCenter, sizeGb }, openrouterKey: { hash } } is the
// truth (openrouterKey.since: when the key was made); the key value lives only in
// <dataDir>/campaign-keys/<org>__<campaign>.env (0600), so no cloud org or campaign name has "__".
// cloud: every job of the campaign runs in a room; cloudJobs: [job ids], only those jobs do (POST
// /api/jobs/:id/cloud), on the same volume and key. openrouterKey.secret: the key is a Runpod secret.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { ledgerLines, parseKeys, scrub, spent, writeJson } from "./plugins/output-engine/lib/common.mjs";
import { fail } from "./errors.js";
import { snapshot } from "./brandkit.js";
import { openS3, pool, UA } from "./s3.js";

const DATA_CENTER = "EU-RO-1";
export const ROOM_USD = 0.08; // cpu3g 2 vCPU / 8 GB on Secure Cloud, $/h
// ponytail: Runpod's network volume price, $0.07/GB/month, at our 20 GB
const VOLUME_USD_MONTH = 20 * 0.07;
// a campaign's volume name: one per "<org>/<campaign>", which "oe-<org>-<campaign>" is not (a-b/c, a/b-c)
const volumeName = (org, campaign) =>
  `oe-v-${crypto.createHash("sha256").update(`${org}/${campaign}`).digest("hex").slice(0, 16)}`;
// what a room gets as Runpod secrets; never the Mac's RUNPOD_API_KEY, OPENROUTER_MANAGEMENT_KEY or S3
// keys. OE_RUNPOD_API_KEY is the room's own key, made separately by the user.
export const ROOM_KEYS = ["CLAUDE_CODE_OAUTH_TOKEN", "OE_RUNPOD_API_KEY", "KLING_API_KEY", "TYPESAFE_API_KEY",
  "HIVE_API_KEY", "ELEVENLABS_API_KEY"];

// One bearer call to Runpod (REST, GraphQL, a room's Core) or OpenRouter, answered as JSON. Every error
// is a 502 whose text went through hide(); one with an HTTP answer carries its httpStatus.
export const runpodFetch = async (url, { key, method = "GET", body, hide, signal = AbortSignal.timeout(30_000),
  what }) => {
  let res;
  try {
    // inside the try: a malformed URL is a hidden 502 too
    what ??= `${method} ${new URL(url).pathname}`;
    res = await fetch(url, { method, body: body && JSON.stringify(body), signal,
      headers: { authorization: `Bearer ${key}`, "user-agent": UA, ...body && { "content-type": "application/json" } } });
  } catch (e) { throw fail(502, hide(`${what ?? method} failed: ${e.cause?.code || e.message}`)); }
  const text = await res.text();
  // scrubbed before cutting, so a value straddling the cut can't show in part
  if (!res.ok) throw Object.assign(fail(502, hide(`${what} -> HTTP ${res.status}: ${text}`).slice(0, 300)),
    { httpStatus: res.status });
  return text ? JSON.parse(text) : {};
};
// the Runpod secret that holds a campaign's OpenRouter key: oe_OPENROUTER_<hex of "org/campaign"> (lossless;
// Runpod names take [A-Za-z0-9_])
export const campaignSecret = (ref) => `oe_OPENROUTER_${Buffer.from(ref).toString("hex")}`;
// what every pod of a campaign shares: Secure Cloud, in its volume's datacenter, the volume at /workspace
export const podOn = (volume) => ({ cloudType: "SECURE", dataCenterIds: [volume.dataCenter], networkVolumeId: volume.id,
  volumeMountPath: "/workspace" });
// a call whose 404 means it is gone already
const gone = (e) => { if (e.httpStatus !== 404) throw e; };

export function openCloud(config, index) {
  const s3 = openS3(config);
  const keys = () => parseKeys(config.keysFile).keys;
  const need = (name) => keys()[name] || (() => { throw fail(503, `${name} is missing from keys.env`); })();
  const keysDir = path.resolve(config.dataDir, "campaign-keys");
  const keyFiles = () => {
    try { return fs.readdirSync(keysDir).filter((f) => f.endsWith(".env")); } catch { return []; }
  };
  const campaignKey = (f) => parseKeys(path.join(keysDir, f)).keys.OPENROUTER_API_KEY;
  // every string sent in a body (a secret's value among them)
  const strings = (v) => v && typeof v === "object" ? Object.values(v).flatMap(strings)
    : typeof v === "string" ? [v] : [];
  // what an error may say: no key from keys.env, no campaign key, nothing that was sent
  const hide = (text, body) => scrub(text, [...Object.values(keys()), ...keyFiles().map(campaignKey)
    .filter(Boolean), ...strings(body)]);
  const call = (url, key, method, body) => runpodFetch(url, { key, method, body, hide: (s) => hide(s, body) });
  const runpod = (route, method, body) => call(config.runpodUrl + route, need("RUNPOD_API_KEY"), method, body);
  const openrouter = (route, method, body) =>
    call(config.openrouterUrl + route, need("OPENROUTER_MANAGEMENT_KEY"), method, body);

  const dirOf = (org, campaign) => {
    const dir = index.campaign(org, campaign)?.path;
    if (!dir) throw fail(404, `unknown campaign: ${org}/${campaign}`);
    return dir;
  };
  // strict, unlike campaignState: a campaign.json that can't be read is never saved over
  const stateOf = (dir) => {
    try { return JSON.parse(fs.readFileSync(path.join(dir, "campaign.json"), "utf8")); }
    catch (e) { if (e.code === "ENOENT") return {}; throw e; }
  };
  const save = (dir, state) => writeJson(path.join(dir, "campaign.json"), state);

  // the campaign's brand-kit-snapshot/ onto its volume, file by file
  // ponytail: a file removed from the snapshot stays on the volume (no LIST to find it)
  const upload = async (dir, volume) => {
    const snap = path.join(dir, "brand-kit-snapshot");
    const files = fs.readdirSync(snap, { recursive: true, withFileTypes: true }).filter((e) => e.isFile())
      .map((e) => path.relative(snap, path.join(e.parentPath, e.name)).split(path.sep).join("/"));
    await pool(files, 8, (f) => s3.put(volume, `brand-kit-snapshot/${f}`, fs.readFileSync(path.join(snap, f))));
  };

  const making = new Map();
  const make = async (org, campaign, jobId) => {
    if (`${org}/${campaign}`.includes("__")) throw fail(400, "a cloud org or campaign name can't contain __");
    const dir = dirOf(org, campaign), name = `oe-${org}-${campaign}`, keyFile = `${org}__${campaign}.env`;
    const vname = volumeName(org, campaign);
    // each step is saved as it lands: a retry after a failure creates only what is still missing
    let state = stateOf(dir);
    const snap = path.join(dir, "brand-kit-snapshot"), kit = path.join(index.org(org).path, "brand-kit");
    // every precondition is checked before anything is made: a refused make leaves nothing behind
    if (!state.openrouterKey || !campaignKey(keyFile)) need("OPENROUTER_MANAGEMENT_KEY");
    if (!hasCloud(state) && !fs.existsSync(snap) && !fs.existsSync(kit)) throw fail(409, `no brand kit for ${org}`);
    // a room can't start without the room keys as Runpod secrets
    if (!state.openrouterKey?.secret) {
      const have = new Set((await secretsNow()).map((s) => s.name));
      const missing = ROOM_KEYS.filter((k) => keys()[k] && !have.has(`oe_${k}`)).map((k) => `oe_${k}`);
      if (missing.length)
        throw fail(409, `the room keys are not Runpod secrets yet (${missing.join(", ")}): run sync-secrets once`);
    }
    // the volume's first month and one room hour (afford takes $/h × h)
    if (!state.volume) await afford(VOLUME_USD_MONTH + ROOM_USD, 1);
    if (!state.volume) {
      // a create whose reply was lost still made the volume: it is found by name, not made twice
      const v = (await runpod("/networkvolumes")).find((v) => v.name === vname && v.dataCenterId === DATA_CENTER)
        ?? await runpod("/networkvolumes", "POST", { name: vname, size: 20, dataCenterId: DATA_CENTER });
      save(dir, state = { ...state, volume: { id: v.id, dataCenter: DATA_CENTER, sizeGb: 20 } });
    }
    // a hash saved without its key file (the write failed): that key is useless, so it goes first
    if (state.openrouterKey && !campaignKey(keyFile)) {
      await openrouter(`/keys/${state.openrouterKey.hash}`, "DELETE").catch(gone);
      const { openrouterKey, ...rest } = state;
      save(dir, state = rest);
    }
    if (!state.openrouterKey) {
      const { cap } = spent(path.join(dir, "spend.jsonl"));
      const since = new Date().toISOString(), k = await openrouter("/keys", "POST", { name, limit: cap });
      // the hash first: a key whose file then fails to write can still be deleted
      save(dir, state = { ...state, openrouterKey: { hash: k.data.hash, since } });
      fs.mkdirSync(keysDir, { recursive: true, mode: 0o700 });
      fs.chmodSync(keysDir, 0o700);
      const file = path.join(keysDir, keyFile);
      fs.writeFileSync(file, `OPENROUTER_API_KEY=${k.key}\n`, { mode: 0o600 });
      fs.chmodSync(file, 0o600);
    }
    // the rooms read the key from its Runpod secret
    if (!state.openrouterKey.secret) {
      await pushSecret(campaignSecret(`${org}/${campaign}`), campaignKey(keyFile), await secretsNow());
      save(dir, state = { ...state, openrouterKey: { ...state.openrouterKey, secret: true } });
    }
    if (!hasCloud(state)) {
      // the rooms read the campaign's brand kit snapshot from the volume (made first if none yet)
      if (!fs.existsSync(snap)) snapshot(kit, snap);
      await upload(dir, state.volume);
    }
    if (jobId === undefined ? state.cloud !== true : !state.cloudJobs?.includes(jobId))
      save(dir, state = { ...state, ...jobId === undefined ? { cloud: true }
        : { cloudJobs: [...state.cloudJobs ?? [], jobId] } });
    return state;
  };

  // the cloud state of "<org>/<campaign>", or null for a local campaign (no job of it in the cloud), a
  // brand kit, or a cloud campaign whose key or volume was deleted
  const cloudOf = (ref) => {
    const [org, campaign] = ref.split("/"), dir = index.campaign(org, campaign)?.path;
    const state = dir && stateOf(dir);
    return state && hasCloud(state) && state.openrouterKey && state.volume ? { org, campaign, dir, state } : null;
  };

  const hasCloud = (state) => state.cloud === true || state.cloudJobs?.length > 0;
  const graphql = async (query, variables) => {
    const body = { query, variables }, out = await call(config.runpodGraphqlUrl, need("RUNPOD_API_KEY"), "POST", body);
    // GraphQL answers its errors with a 200
    if (out.errors?.length)
      throw fail(502, hide(`Runpod GraphQL: ${out.errors.map((e) => e.message).join("; ")}`, body));
    return out.data;
  };
  const secretsNow = async () => (await graphql("{ myself { secrets { id name } } }")).myself.secrets;
  // every secret of that name in the listing; inline: the id argument's type (ID! or String!) is
  // undocumented, a literal fits both
  const dropSecret = async (name, secrets) => {
    for (const s of secrets.filter((s) => s.name === name))
      await graphql(`mutation { secretDelete(id: ${JSON.stringify(s.id)}) }`);
  };
  // Runpod documents no update: a secret of that name is deleted and created again
  const pushSecret = async (name, value, secrets) => {
    await dropSecret(name, secrets);
    await graphql("mutation($name: String!, $value: String!) " +
      "{ secretCreate(input: { name: $name, value: $value }) { id name } }", { name, value });
  };

  const account = async () => (await graphql("{ myself { clientBalance currentSpendPerHr spendLimit } }")).myself;
  // ponytail: spendLimit is per hour, not a total; the prepaid balance is the real cap
  // a pod about to bill: refused (402) when the balance can't cover its worst case
  const afford = async (usdPerHour, hours) => {
    if (![usdPerHour, hours].every((v) => Number.isFinite(v) && v >= 0))
      throw fail(400, "a pod needs { usdPerHour, hours }");
    const balance = (await account()).clientBalance, need = Math.round(usdPerHour * hours * 100) / 100;
    if (balance < need) throw fail(402, `Runpod balance $${balance} can't cover ~$${need}`);
  };

  const api = {
    // GET /api/spend: { campaigns, runpod }. Each cloud campaign row gains its key's OpenRouter usage
    // and a drift when the ledger's openrouter actuals since the key was made differ from it by more
    // than $0.05. runpod is the account (its billing can't be split per campaign), or null with no
    // cloud campaign: { balance, spendPerHr, billedToday, ledgerToday, drift? }, drift when today's pod
    // billing and today's runpod actuals in every campaign's ledger differ by more than $0.05
    // (billedToday null with billingError when the billing call fails); while a room runs (roomsLive)
    // its hours are not settled yet, so there is no drift but settling: true. A cloudJobs campaign's
    // key is its cloud jobs' alone: only their lines count. A failed call shows as an error in its place.
    reconcile: async (rows, roomsLive = false) => {
      const out = await Promise.all(rows.map(async (row) => {
        const c = cloudOf(row.ref);
        if (!c) return row;
        try {
          const usage = (await openrouter(`/keys/${c.state.openrouterKey.hash}`)).data.usage;
          const ledger = ledgerLines(path.join(c.dir, "spend.jsonl"))
            .filter((e) => e.kind === "actual" && e.provider === "openrouter" && !(e.ts < c.state.openrouterKey.since) &&
              (c.state.cloud === true || c.state.cloudJobs.includes(e.job))).reduce((a, e) => a + e.usd, 0);
          const drift = Math.round((usage - ledger) * 1e6) / 1e6;
          return { ...row, openrouterUsage: usage, ...Math.abs(drift) > 0.05 && { drift } };
        } catch (e) { return { ...row, error: e.message }; }
      }));
      if (!rows.some((r) => cloudOf(r.ref))) return { campaigns: out, runpod: null };
      let a;
      try { a = await account(); } catch (e) { return { campaigns: out, runpod: { error: e.message } }; }
      const runpodRow = { balance: a.clientBalance, spendPerHr: a.currentSpendPerHr };
      // today (UTC) on Runpod's pod billing against today's runpod actuals in every campaign's ledger
      // ponytail: pods only; volume storage is billed by Runpod but never on the ledger
      const since = new Date().toISOString().slice(0, 10) + "T00:00:00.000Z";
      try {
        const billed = (await runpod(`/billing/pods?bucketSize=day&startTime=${since}&endTime=${new Date().toISOString()}`))
          .reduce((s, r) => s + r.amount, 0);
        const ledger = rows.flatMap((r) => {
          const dir = index.campaign(...r.ref.split("/"))?.path;
          return dir ? ledgerLines(path.join(dir, "spend.jsonl")) : [];
        }).filter((e) => e.kind === "actual" && e.provider === "runpod" && e.ts >= since)
          .reduce((s, e) => s + e.usd, 0);
        const r6 = (v) => Math.round(v * 1e6) / 1e6, drift = r6(billed - ledger);
        return { campaigns: out, runpod: { ...runpodRow, billedToday: r6(billed), ledgerToday: r6(ledger),
          ...roomsLive ? { settling: true } : Math.abs(drift) > 0.05 && { drift } } };
      } catch (e) { return { campaigns: out, runpod: { ...runpodRow, billedToday: null, billingError: e.message } }; }
    },
    cloudOf,
    // every campaign's own OpenRouter key value, for scrubbing what a room's Core says
    campaignKeys: () => keyFiles().map(campaignKey).filter(Boolean),
    // the campaign's own OpenRouter key value ("<org>/<campaign>"), for scrubbing what rooms send back
    campaignKeyOf: (ref) => { try { return campaignKey(`${ref.split("/").join("__")}.env`); } catch { return undefined; } },
    // GPU pods (gpu.js); they are created only through createPod. removePod ignores a 404.
    listPods: () => runpod("/pods"),
    getPod: (id) => runpod(`/pods/${id}`),
    removePod: (id) => runpod(`/pods/${id}`, "DELETE").catch(gone),
    // job rooms (rooms.js): a stopped room keeps nothing but its volume, so stop and start are cheap.
    // A start bills like a create: the same balance check.
    startPod: async (id, { usdPerHour, hours } = {}) => {
      await afford(usdPerHour, hours);
      return runpod(`/pods/${id}/start`, "POST");
    },
    stopPod: (id) => runpod(`/pods/${id}/stop`, "POST"),
    // Every pod (#38/#39 build the spec) is made here: refused when the balance is short, and never with a
    // key from keys.env in its spec (rooms get theirs as Runpod secret refs, render pods none)
    createPod: async (spec, { usdPerHour, hours } = {}) => {
      const sent = JSON.stringify(spec);
      if (Object.values(keys()).some((k) => k.length >= 8 && sent.includes(k)))
        throw fail(500, "a pod spec may not carry a key from keys.env");
      await afford(usdPerHour, hours);
      return runpod("/pods", "POST", spec);
    },
    // The room's keys become Runpod secrets oe_<NAME> (pods reference {{ RUNPOD_SECRET_oe_<NAME> }}),
    // each campaign's OpenRouter key campaignSecret(ref). Runpod documents no update, so an existing
    // secret of that name is deleted and created again.
    syncSecrets: async () => {
      const mine = keys(), push = [], missing = [];
      for (const k of ROOM_KEYS) mine[k] ? push.push([`oe_${k}`, mine[k]]) : missing.push(k);
      for (const f of keyFiles()) {
        const v = campaignKey(f);
        if (v) push.push([campaignSecret(f.slice(0, -4).split("__").join("/")), v]);
      }
      const secrets = await secretsNow();
      for (const [name, value] of push) await pushSecret(name, value, secrets);
      return { synced: push.map(([name]) => name), missing };
    },
    // approve_spend raised a campaign's cap: its OpenRouter key may spend up to the new cap
    capRaised: async (ref, cap) => {
      const c = cloudOf(ref);
      if (c) await openrouter(`/keys/${c.state.openrouterKey.hash}`, "PATCH", { limit: cap });
    },
    // for archiving (#39): the key goes on OpenRouter, then its local file and its hash
    deleteCampaignKey: async (org, campaign) => {
      const dir = dirOf(org, campaign), { openrouterKey, ...rest } = stateOf(dir);
      if (!openrouterKey) return;
      await openrouter(`/keys/${openrouterKey.hash}`, "DELETE").catch(gone);
      fs.rmSync(path.join(keysDir, `${org}__${campaign}.env`), { force: true });
      save(dir, rest);
    },
    // after refresh-brand-kit: a cloud campaign's volume gets the new snapshot too
    snapshotRefreshed: async (org, campaign) => {
      const dir = dirOf(org, campaign), state = stateOf(dir);
      if (hasCloud(state) && state.volume) await upload(dir, state.volume);
    },
    // jobId: that one job goes to the cloud (it joins cloudJobs); the campaign stays local.
    // Makes of one campaign run one after another, so two clicks never create two volumes.
    makeCloud: (org, campaign, jobId) => {
      const ref = `${org}/${campaign}`;
      const p = (making.get(ref) ?? Promise.resolve()).catch(() => {}).then(() => make(org, campaign, jobId));
      making.set(ref, p);
      p.catch(() => {}).finally(() => { if (making.get(ref) === p) making.delete(ref); });
      return p;
    },
    // Marks the campaign archived. A cloud campaign's cloud side goes only with deleteVolume: true
    // (else the answer asks first): its job rooms (jobs: its job ids), the volume, its OpenRouter key,
    // that key's secret, in that order (a volume can't go while a pod has it). Each step runs on its
    // own state, so a retry after a failure finishes what is left. A make that failed half way (a
    // volume or key but no cloud yet) counts as cloud; with deleteVolume, a volume campaign.json lost
    // is found by its name volumeName(org, campaign) (looked up only with a Runpod key to look with).
    archive: async (org, campaign, jobs, deleteVolume) => {
      const dir = dirOf(org, campaign), state = { ...stateOf(dir), archived: true };
      save(dir, state);
      if (deleteVolume !== true)
        return state.volume ? { archived: true, confirm: `delete volume ${state.volume.id}?` } : { archived: true };
      const cloudSide = hasCloud(state) || state.volume || state.openrouterKey;
      if (cloudSide) {
        const rooms = new Set(jobs.map((j) => `oe-room-${j}`));
        for (const p of await api.listPods()) if (rooms.has(p.name)) await api.removePod(p.id);
      }
      const name = volumeName(org, campaign), volumeId = state.volume?.id ?? (cloudSide || keys().RUNPOD_API_KEY ?
        (await runpod("/networkvolumes")).find((v) => v.name === name && v.dataCenterId === DATA_CENTER)?.id : undefined);
      if (volumeId) await runpod(`/networkvolumes/${volumeId}`, "DELETE").catch(gone);
      if (state.volume) {
        const { volume, ...rest } = stateOf(dir);
        save(dir, rest);
      }
      if (!cloudSide) return volumeId ? { archived: true, deleted: true } : { archived: true };
      await api.deleteCampaignKey(org, campaign);
      await dropSecret(campaignSecret(`${org}/${campaign}`), await secretsNow());
      return { archived: true, deleted: true };
    },
  };
  return api;
}
