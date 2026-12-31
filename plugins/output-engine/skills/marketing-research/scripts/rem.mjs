#!/usr/bin/env node
// Marketing research: drives REM (Reverse Engineer Marketing, github.com/dansugc/reverse-engineer-marketing,
// MIT) at a pinned commit. setup installs it once under ~/.output-engine/rem/<commit>; run collects the
// public evidence for one link into research/<domain>-<date>/evidence.json; show pulls single evidence
// items; validate checks a written teardown against the bundle. Prints JSON; one-line error on stderr.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { main, fail, print, redact, findEngine, loadKeys, slugify } from '../../../lib/common.mjs';
import { fill } from './adlib.mjs';
import { digest } from './digest.mjs';

export const REPO = 'https://github.com/dansugc/reverse-engineer-marketing';
export const COMMIT = '5b78198b2578997412853ab0858b10670fa74984';
export const AREAS = ['website', 'seo', 'history', 'apps', 'paid', 'social', 'founders', 'community'];

const USAGE = 'usage: rem.mjs setup | where | doctor | '
  + 'run --url <link> [--only a,b] [--handle platform=name ...] [--max-credits 50] | '
  + 'show --run <dir> (--ids E1,E2 | --source <name>) | validate --run <dir> [--report teardown.md] | '
  + 'fill --run <dir> [--only meta,google,linkedin] [--force] | digest --run <dir> [--with-harness]';

export const remHome = () => path.join(
  (process.env.OE_REM_HOME || path.join(os.homedir(), '.output-engine', 'rem')).replace(/^~(?=\/|\\|$)/, os.homedir()),
  COMMIT.slice(0, 12),
);
const cliPath = () => path.join(remHome(), 'dist', 'cli.js');
const installed = () => fs.existsSync(cliPath());
const needInstall = () => { if (!installed()) throw new Error('REM is not installed; run: rem.mjs setup'); };

// research/<domain>-<YYYY-MM-DD>, from the bundle REM returns.
export function runDirName(bundle) {
  const who = bundle?.target?.domain || bundle?.brand || 'unknown';
  return `${slugify(String(who).replace(/^www\./, '')) || 'unknown'}-${String(bundle?.generatedAt || new Date().toISOString()).slice(0, 10)}`;
}

// The child gets the Scrape Creators key from keys.env and never an LLM key: the agent writes the report.
export function childEnv(keys, base = process.env) {
  const env = { ...base };
  delete env.ANTHROPIC_API_KEY;
  delete env.OPENAI_API_KEY;
  if (keys.SCRAPECREATORS_API_KEY) env.SCRAPECREATORS_API_KEY = keys.SCRAPECREATORS_API_KEY;
  return env;
}

function sh(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, ...opts });
  if (r.error?.code === 'ENOENT') throw new Error(`${cmd} not found on PATH`);
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(`${cmd} ${args[0]} failed: ${String(r.stderr || r.stdout).trim().split(/\r?\n/).slice(-1)[0]}`);
  return r.stdout;
}

function setup() {
  const dir = remHome();
  if (installed()) return { installed: true, already: true, dir, commit: COMMIT, harness: path.join(dir, 'harness') };
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  sh('git', ['init', '-q'], { cwd: dir });
  sh('git', ['fetch', '-q', '--depth', '1', REPO, COMMIT], { cwd: dir });
  sh('git', ['checkout', '-q', COMMIT], { cwd: dir });
  // npm is a .cmd shim on Windows, which spawn will not run without a shell: call its JS entry instead.
  const npmCli = path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
  const [npm, pre] = process.platform === 'win32' && fs.existsSync(npmCli) ? [process.execPath, [npmCli]] : ['npm', []];
  sh(npm, [...pre, 'ci', '--ignore-scripts', '--no-audit', '--no-fund', '--loglevel=error'], { cwd: dir });
  // Not `npm run build`: its chmod step fails on Windows. tsc alone is the build.
  sh(process.execPath, [path.join('node_modules', 'typescript', 'bin', 'tsc'), '-p', 'tsconfig.build.json'], { cwd: dir });
  if (!installed()) throw new Error(`build finished but ${cliPath()} is missing`);
  return { installed: true, already: false, dir, commit: COMMIT, harness: path.join(dir, 'harness') };
}

function runCli(args, cfg) {
  const { keys } = loadKeys(cfg);
  const r = spawnSync(process.execPath, [cliPath(), ...args], {
    encoding: 'utf8', env: childEnv(keys), maxBuffer: 512 * 1024 * 1024, timeout: 10 * 60_000,
  });
  if (r.error) throw r.error;
  return { r, hasKey: Boolean(keys.SCRAPECREATORS_API_KEY) };
}

function collect(v) {
  needInstall();
  const eng = findEngine();
  if (!eng.file) throw new Error('no engine.json here or above; set up the output engine first');
  if (!v.url) throw new Error(USAGE);
  const only = v.only ? v.only.split(',').map((s) => s.trim()).filter(Boolean) : [];
  const bad = only.filter((a) => !AREAS.includes(a));
  if (bad.length) throw new Error(`unknown area(s): ${bad.join(', ')}; use: ${AREAS.join(', ')}`);
  const credits = Number(v['max-credits'] ?? 50);
  if (!Number.isFinite(credits) || credits < 0) throw new Error('--max-credits must be a number of credits');
  const args = [v.url, '--json', '--no-ai', '--quiet', '--max-credits', String(credits)];
  if (only.length) args.push('--only', only.join(','));
  for (const h of v.handle ?? []) {
    if (!/^[a-z]+=[^\s=]+$/i.test(h)) throw new Error(`--handle wants platform=name, got: ${h}`);
    args.push('--handle', h);
  }
  const { r, hasKey } = runCli(args, eng.cfg);
  if (r.status !== 0) throw new Error(`REM failed: ${String(r.stderr).trim().split(/\r?\n/).slice(-1)[0] || `exit ${r.status}`}`);
  let bundle;
  try { bundle = JSON.parse(r.stdout); } catch { throw new Error('REM did not print an evidence bundle'); }
  const dir = path.join(eng.root, 'research', runDirName(bundle));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'evidence.json'), JSON.stringify(bundle, null, 2) + '\n');
  return {
    run: path.relative(eng.root, dir).split(path.sep).join('/'),
    brand: bundle.brand,
    target: bundle.target,
    scrapecreators_key: hasKey,
    credits_used: bundle.credits?.scrapecreators ?? null,
    harness: bundle.harness,
    scorecard: bundle.scorecard,
    evidence: (bundle.evidence ?? []).map((e) => ({ id: e.id, source: e.source, kind: e.kind, title: e.title })),
    unknowns: bundle.unknowns ?? [],
    content_items: (bundle.content ?? []).length,
    founders: (bundle.identity?.founders ?? []).map((f) => ({ name: f.name, role: f.role ?? null, confidence: f.confidence ?? null })),
  };
}

function loadBundle(runDir) {
  if (!runDir) throw new Error('--run <dir> is required');
  const file = path.resolve(runDir, 'evidence.json');
  if (!fs.existsSync(file)) throw new Error(`no evidence.json in ${runDir}`);
  return { file, bundle: JSON.parse(fs.readFileSync(file, 'utf8')) };
}

export function pick(bundle, { ids, source }) {
  if (ids) {
    const want = ids.split(',').map((s) => s.trim().toUpperCase()).filter(Boolean);
    const found = (bundle.evidence ?? []).filter((e) => want.includes(String(e.id).toUpperCase()));
    const missing = want.filter((id) => !found.some((e) => String(e.id).toUpperCase() === id));
    return { evidence: found, missing };
  }
  if (source) {
    return {
      evidence: (bundle.evidence ?? []).filter((e) => e.source === source),
      content: (bundle.content ?? []).filter((c) => c.platform === source || c.source === source),
    };
  }
  throw new Error('show needs --ids E1,E2 or --source <name>');
}

async function validate(v) {
  needInstall();
  const { file, bundle } = loadBundle(v.run);
  const report = path.resolve(path.dirname(file), v.report || 'teardown.md');
  if (!fs.existsSync(report)) throw new Error(`no report at ${report}`);
  const { validateReport } = await import(pathToFileURL(path.join(remHome(), 'dist', 'index.js')).href);
  return { report, ...validateReport(fs.readFileSync(report, 'utf8'), bundle) };
}

async function cli() {
  let parsed;
  try {
    parsed = parseArgs({
      allowPositionals: true,
      options: {
        url: { type: 'string' }, only: { type: 'string' }, handle: { type: 'string', multiple: true },
        'max-credits': { type: 'string' }, run: { type: 'string' }, ids: { type: 'string' },
        source: { type: 'string' }, report: { type: 'string' }, force: { type: 'boolean' }, 'with-harness': { type: 'boolean' },
      },
    });
  } catch (e) { fail(`${e.message}. ${USAGE}`); }
  const { values: v, positionals: [cmd] } = parsed;
  if (cmd === 'setup') return print(setup());
  if (cmd === 'where') return print({ installed: installed(), dir: remHome(), commit: COMMIT, harness: path.join(remHome(), 'harness') });
  if (cmd === 'doctor') {
    needInstall();
    const { r, hasKey } = runCli(['doctor'], findEngine().cfg);
    return print({ scrapecreators_key: hasKey, ok: r.status === 0, report: String(r.stdout || r.stderr).trim() });
  }
  if (cmd === 'run') return print(collect(v));
  if (cmd === 'show') return print(pick(loadBundle(v.run).bundle, v));
  if (cmd === 'validate') return print(await validate(v));
  if (cmd === 'fill') {
    if (!v.run) throw new Error('--run <dir> is required');
    const only = v.only?.split(',').map((s) => s.trim()).filter(Boolean);
    // No key and no REM install needed to read the libraries; the install only recomputes the scorecard.
    return print(await fill(v.run, { only, force: v.force, remDist: installed() ? path.join(remHome(), 'dist') : null }));
  }
  if (cmd === 'digest') {
    // Compact, one line: this is the read the model pays for.
    const d = digest(loadBundle(v.run).bundle, { harnessDir: path.join(remHome(), 'harness'), withHarness: v['with-harness'] });
    return void process.stdout.write(redact(JSON.stringify(d)) + '\n');
  }
  fail(USAGE);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) main(cli, 'REM');
