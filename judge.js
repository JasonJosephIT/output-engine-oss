// The orchestrator's judgment client: one TypeSafe System One (Jev) call, typed questions over a
// state. Jev does not generate text — it answers `choice`, `noul` and `score` questions — so every
// judgment here gates, ranks, narrows or flags. The record text stays with the process models.
// The api key lives in this file's arguments only: it is never logged and never thrown.

import { HANDOFF_BLOCK } from "./processes.js";

// Independent questions over the same state go in one request, per the API docs.
export async function ask({ apiKey, baseUrl, model, state, questions }) {
  const res = await fetch(`${baseUrl || "https://api.typesafe.ai/v1"}/systemone`, {
    method: "POST",
    // ponytail: a judgment is small, so the fetch gets half a minute and no retries
    signal: AbortSignal.timeout(30_000),
    headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({ state, model: model || "jev-latest", questions }),
  });
  // same rule as llm.js: redact before truncating, so a key straddling the cut cannot leak
  if (!res.ok) {
    const body = (await res.text()).split(apiKey || "\0").join("[redacted]").slice(0, 300);
    throw new Error(`typesafe request failed: ${res.status} ${body}`);
  }
  return (await res.json()).answers || {};
}

// The labels of the handoff block, taken from the block the processes are told to write.
export const HANDOFF_LABELS = HANDOFF_BLOCK.split("\n")
  .filter((l) => l.startsWith("- ")).map((l) => l.slice(2).split(":")[0].trim());

const isPlaceholder = (v) => !v || /^(tbd|n\/?a|none|-|—|todo|pending|unknown)\.?$/i.test(v);

// Pure code, no judgment: what the handoff block actually says. `missing` is every label that
// carries no usable value — absent, blank, or a placeholder such as TBD.
export function parseHandoff(text) {
  const after = String(text ?? "").split(/^##+\s*Department Handoff\s*$/m)[1] ?? "";
  const fields = {};
  for (const line of after.split(/^##+\s/m)[0].split("\n")) {
    // a bold label is still a label; a value may contain colons, only the first one delimits
    const m = /^-\s*([^:]+):(.*)$/.exec(line.replace(/\*/g, "").trim());
    if (m && HANDOFF_LABELS.includes(m[1].trim())) fields[m[1].trim()] = m[2].trim();
  }
  return {
    fields,
    missing: HANDOFF_LABELS.filter((l) => isPlaceholder(fields[l])),
    placeholderOnly: Object.values(fields).every(isPlaceholder),
  };
}

// Only these five write the claims an unsupported-claim check is about. `generative`'s prompt
// list describes the product doing things on screen — a product claim rendered as an image
// rather than as wording — so it gets the same check as the other claim-bearing processes.
const CLAIM_PROCESSES = ["strategy", "social", "longform", "generative", "review"];

export function questionsFor(processId) {
  const questions = {
    next_action: { type: "choice",
      instructions: "Which action should the human take on this record now?",
      criteria: {
        approve: "the record is complete for its gate, has no unresolved blockers, and labels \
proposals as proposals",
        revise: "the record has material gaps, contradictions, unlabelled assumptions, or claims \
presented as facts",
        hold: "the record cannot be judged without information only the human has: missing brief \
facts, rights, or budgets",
      } },
    has_blockers: { type: "noul",
      instructions: "Does the handoff list an unresolved blocker or missing information that \
prevents the next process from starting?",
      criteria: { true: "a named blocker or missing item with no resolution",
        false: "none, or every listed item is resolved or explicitly deferred with an owner" } },
    handoff_quality: { type: "score",
      instructions: "How usable is the Department Handoff block?",
      criteria: ["placeholders or empty fields", "partly filled, key fields vague",
        "complete and specific"] },
    readiness_consistent: { type: "noul",
      instructions: "Does the record's stated readiness line match its own content?",
      criteria: { true: "the stated status and the content agree",
        false: "they disagree, for example READY FOR HUMAN REVIEW while listing blockers" } },
    fabricated_completion: { type: "noul",
      instructions: "Does the record assert that filming, booking, delivery, publication or \
approval already happened, rather than proposing it?",
      criteria: { true: "an occurrence is asserted as done",
        false: "everything is framed as a proposal or a TBD" } },
    // ponytail: always asked — `none` is the answer when no revision is needed
    revision_focus: { type: "choice",
      instructions: "If revision is needed, what is the main reason?",
      criteria: {
        claims: "claims that the brief and the uploaded material do not support",
        missing_inputs: "facts, IDs, versions or approved inputs the record needed and did not have",
        scope_drift: "work outside this process's gate, or another workspace's authority taken over",
        format: "the required sections, statuses, IDs or handoff fields are wrong or absent",
        authority: "the record asserts approvals or events rather than proposing them",
        none: "no revision is needed",
      } },
  };
  if (CLAIM_PROCESSES.includes(processId))
    questions.unsupported_claim = { type: "noul",
      instructions: "Does the record make a product or performance claim not supported by the \
brief or the uploaded material?",
      criteria: { true: "a claim about the product, its performance or its results has no support \
in the inputs given",
        false: "every such claim traces to the brief or an uploaded file, or is labelled as \
needing substantiation" } };
  return questions;
}

// Policy, kept out of the answers: the judgments are stored raw and read here.
export function recommend(answers) {
  const a = answers || {};
  const action = (a.next_action?.confidence ?? 0) >= 0.6 ? a.next_action.choice : "unsure";
  // two flags are serious enough to overrule an approve, and to speak when the choice is unsure
  return (a.fabricated_completion?.noul ?? 0) >= 0.7 || (a.readiness_consistent?.noul ?? 1) <= 0.3
    ? "revise" : action;
}
