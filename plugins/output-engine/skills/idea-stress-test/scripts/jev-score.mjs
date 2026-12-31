#!/usr/bin/env node
// Scores a concept file with TypeSafe Jev in one request: seven Score questions and one Noul.
// Writes scores.vN.json next to concept.vN.md and prints a compact table as JSON.
// Usage: jev-score.mjs <concept.vN.md> [--brief <brief.md>] [--out <scores.json>]
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { main, fail, print, request, findEngine, loadKeys, HttpError, sleep } from '../../../lib/common.mjs';

const USAGE = 'usage: jev-score.mjs <concept.vN.md> [--brief <brief.md>] [--out <scores.json>]';
const URL_ = process.env.OE_TYPESAFE_URL || 'https://api.typesafe.ai/v1/systemone';
const THRESHOLD = 0.7;

// Every dimension is phrased so the top level is best (brand safety is risk, inverted).
const QUESTIONS = {
  clarity: {
    label: 'Clarity of the single idea',
    instructions: 'How clear is the single idea of the advertising concept in `concept`? Could a stranger restate it in one sentence after one read?',
    criteria: [
      'No single idea: several competing ideas, or none',
      'An idea is there but buried under competing messages',
      'One main idea, but it takes effort to restate',
      'One clear idea with minor distractions',
      'One unmistakable idea anyone could restate in a sentence after one read',
    ],
  },
  audience: {
    label: 'Audience specificity',
    instructions: 'How specifically does `concept` define who it is for?',
    criteria: [
      'No audience named, or "everyone"',
      'A broad demographic only (age band, gender, "young people")',
      'A defined segment, but little about their situation or motives',
      'A specific segment with a clear situation, need or behaviour',
      'A sharply drawn audience: who they are, where they are, what they believe and why this reaches them',
    ],
  },
  distinctiveness: {
    label: 'Distinctiveness from category convention',
    instructions: 'How distinct is `concept` from the usual advertising conventions of its product category?',
    criteria: [
      'Pure category cliché; could be any brand in the category',
      'Mostly conventional with a small twist',
      'A recognisable angle, but the execution follows convention',
      'Clearly breaks at least one category convention in a way that fits the brand',
      'Unlike anything else in the category while still unmistakably this brand',
    ],
  },
  credibility: {
    label: 'Proposition credibility',
    instructions: 'How well supported is the proposition in `concept`? Supported means stated in `brief` or backed by evidence the concept cites; unsupported means asserted without basis.',
    criteria: [
      'The proposition rests on claims with no support at all',
      'Mostly unsupported claims with some plausible framing',
      'A mix of supported and unsupported claims',
      'Supported, with minor overreach in wording',
      'Every claim is supported by the brief or cited evidence',
    ],
  },
  shareability: {
    label: 'Shareability',
    instructions: 'How likely is the audience in `concept` to share, remix or talk about this idea unprompted?',
    criteria: [
      'No reason anyone would share it',
      'Might be shared out of obligation, e.g. by staff or fans of the brand',
      'Some talkability: a line, image or moment people could repeat',
      'A clear social currency: people look good, funny or in-the-know by sharing it',
      'Built to spread: an obvious hook, format and reason to pass it on',
    ],
  },
  brand_safety: {
    label: 'Brand safety (inverse of risk)',
    instructions: 'How safe is `concept` for the brand? Consider backlash, offence, misleading claims, legal, regulatory and safety risks.',
    criteria: [
      'Severe risk: likely backlash, legal or regulatory trouble, or harm',
      'High risk: a sensitive topic or claim that could easily turn against the brand',
      'Moderate risk: some groups could object; needs careful handling',
      'Low risk: minor, manageable sensitivities',
      'No foreseeable brand-safety risk',
    ],
  },
  feasibility: {
    label: 'Feasibility on the stated budget',
    instructions: 'How feasible is it to produce and run `concept` on the budget and schedule stated in `brief` (or in the concept, if the brief gives none)?',
    criteria: [
      'Impossible on the stated budget or schedule, or no budget is stated anywhere',
      'Would need far more money or time than stated',
      'Feasible only with big compromises',
      'Feasible with minor compromises',
      'Comfortably feasible as described',
    ],
  },
};

const NOUL = {
  type: 'noul',
  instructions: 'Does `concept` rest on a claim that `brief` does not support?',
  criteria: {
    true: 'The central claim or proposition relies on a fact, statistic, product property or result that the brief does not state',
    false: 'Every claim the concept relies on is stated in, or follows directly from, the brief',
  },
};

async function score() {
  let args;
  try {
    args = parseArgs({ allowPositionals: true, options: { brief: { type: 'string' }, out: { type: 'string' } } });
  } catch (e) { fail(`${e.message}. ${USAGE}`); }
  const { values: o, positionals: [conceptPath] } = args;
  if (!conceptPath) fail(USAGE);

  let concept;
  try { concept = fs.readFileSync(conceptPath, 'utf8'); } catch (e) { fail(`cannot read ${conceptPath}: ${e.message}`); }
  const version = path.basename(conceptPath).match(/\.v(\d+)\.md$/)?.[1];
  if (!version && !o.out) fail(`name the concept concept.vN.md or pass --out. ${USAGE}`);
  const outPath = path.resolve(o.out || path.join(path.dirname(conceptPath), `scores.v${version}.json`));

  const eng = findEngine(path.dirname(path.resolve(conceptPath)));
  const briefPath = o.brief || (fs.existsSync(path.join(eng.root, 'brief.md')) ? path.join(eng.root, 'brief.md') : null);
  const brief = briefPath ? fs.readFileSync(briefPath, 'utf8') : '(no brief supplied)';

  const { file: keysFile, keys } = loadKeys(eng.cfg);
  const key = keys.TYPESAFE_API_KEY;
  if (!key) fail(`TYPESAFE_API_KEY is not set in ${keysFile}`);

  const questions = { unsupported_claim: NOUL };
  for (const [id, q] of Object.entries(QUESTIONS)) questions[id] = { type: 'score', instructions: q.instructions, criteria: q.criteria };
  const body = { state: { concept, brief }, model: 'jev-latest', questions };

  let res;
  for (let attempt = 0; ; attempt++) {
    try {
      res = await request(URL_, URL_, { method: 'POST', json: body, headers: { authorization: `Bearer ${key}` }, timeoutMs: 120_000 });
      break;
    } catch (e) {
      if (!(e instanceof HttpError) || ![429, 529].includes(e.status) || attempt === 3) {
        throw e instanceof HttpError ? new Error(`TypeSafe ${e.message}`) : e;
      }
      await sleep(2000 * 2 ** attempt);
    }
  }

  const scores = {};
  for (const [id, q] of Object.entries(QUESTIONS)) {
    const a = res.answers?.[id];
    if (typeof a?.score !== 'number') fail(`TypeSafe returned no score for ${id}`);
    const max = q.criteria.length - 1;
    scores[id] = {
      label: q.label, score: a.score, max, normalized: +(a.score / max).toFixed(3),
      confidence: a.confidence ?? null, probabilities: a.probabilities ?? null,
    };
  }
  const noul = res.answers?.unsupported_claim?.noul;
  if (typeof noul !== 'number') fail('TypeSafe returned no noul for unsupported_claim');

  const weakest = Object.keys(scores).sort((a, b) => scores[a].normalized - scores[b].normalized);
  const flagged = noul >= 0.5;
  const pass = weakest.every((id) => scores[id].normalized >= THRESHOLD) && !flagged;
  const doc = {
    tool: 'typesafe-jev',
    model: res.model ?? 'jev-latest',
    prompt: null,
    inputs: [path.resolve(conceptPath), briefPath && path.resolve(briefPath)].filter(Boolean),
    created: new Date().toISOString(),
    source_ids: {},
    cost_if_known: null,
    engine_record: null,
    usage: res.usage ?? null,
    threshold: THRESHOLD,
    pass,
    weakest,
    unsupported_claim: { noul, flagged },
    scores,
  };
  fs.writeFileSync(outPath, JSON.stringify(doc, null, 2) + '\n');

  const rows = weakest.map((id) => {
    const s = scores[id];
    return `| ${s.label} | ${s.score.toFixed(2)}/${s.max} | ${s.normalized.toFixed(2)} | ${s.confidence == null ? '-' : s.confidence.toFixed(2)} | ${s.normalized >= THRESHOLD ? 'yes' : 'no'} |`;
  });
  const table = [
    '| Dimension | Score | Of range | Confidence | ≥ 0.7 |',
    '|---|---|---|---|---|',
    ...rows,
    `| Rests on an unsupported claim (Noul, lower is better) | ${noul.toFixed(2)} | | | ${flagged ? 'no' : 'yes'} |`,
  ].join('\n');
  print({ file: outPath, pass, weakest: weakest.slice(0, 3), unsupported_claim: noul, table });
}

main(score, 'TypeSafe', 'Check the network connection and retry.');
