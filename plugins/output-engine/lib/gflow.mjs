// The signed-in `gflow` CLI (gflow-cli, checked against 0.112.0): Google Flow from the terminal, on the user's own
// Google session. Used by flow-bridge Mode B. Sign-in is the user's: `gflow auth login`. Nothing here works around it.
import { spawnSync } from 'node:child_process';
import { Unreachable } from './common.mjs';

export const BIN = process.env.OE_GFLOW_BIN || process.env.GFLOW_BIN || 'gflow';
const SIGN_IN = 'run gflow auth login';
// a .mjs/.js bin (a test shim) runs under this Node: Windows has no shebangs. PYTHONUTF8=1: gflow is Python and
// prints emoji, which crash it under the Windows cp1252 console encoding otherwise.
const run = (args) => {
  const js = /\.(mjs|js)$/i.test(BIN);
  const r = spawnSync(js ? process.execPath : BIN, [...js ? [BIN] : [], ...args],
    { encoding: 'utf8', maxBuffer: 1 << 26, env: { ...process.env, PYTHONUTF8: '1' } });
  if (r.error?.code === 'ENOENT') throw new Unreachable(`${BIN} (not installed)`);
  if (r.error) throw new Error(`gflow: ${r.error.message}`);
  return r;
};
const lastLine = (r) => `${r.stderr}\n${r.stdout}`.trim().split(/\r?\n/).filter((l) => l.trim()).pop()?.trim() ?? `exit ${r.status}`;

// `gflow auth status` verifies the saved session against Flow: no browser, no credits. Exit 0 = signed in.
export function signedIn() {
  if (run(['auth', 'status']).status !== 0) throw new Unreachable(`${BIN} (not signed in: ${SIGN_IN})`);
}

// One gflow command: `gflow <verb…> <options…> --json -- <positionals…>`. Returns its JSON document.
// A failure is gflow's { status: "fail", error: { detail, next_action, charged, … } } (gflow's own docs/ERRORS.md) or, for a
// usage error, an "Error: …" line on stderr. A dead session is exit 2 here (unreachable); the rest is one line.
export function gflow(verb, opts = [], pos = []) {
  const r = run([...verb, ...opts, '--json', '--', ...pos]);
  let doc = null;
  try { doc = JSON.parse(r.stdout); } catch {}
  if (r.status === 0 && doc && doc.status !== 'fail') return doc;
  const e = doc?.error ?? doc ?? {};
  const text = e.detail ?? e.error_message ?? e.title
    ?? (`${r.stderr}\n${r.stdout}`.split(/\r?\n/).find((l) => l.startsWith('Error:'))?.replace(/^Error:\s*/, '') || lastLine(r));
  if (e.next_action === 'reauth' || (!doc && /not (signed|logged) in|not authenticated|auth login/i.test(text)))
    throw new Unreachable(`${BIN} (not signed in: ${SIGN_IN})`);
  // Flow may have taken the job: say so, a blind retry could pay twice
  const charged = e.charged && e.charged !== 'no' ? ` (charged: ${e.charged}; check Flow before trying again)` : '';
  throw new Error(`gflow ${verb.join(' ')}: ${text}${charged}`);
}
