import { test } from "node:test";
import assert from "node:assert";
import http from "node:http";
import { ask, parseHandoff, questionsFor, recommend, HANDOFF_LABELS } from "../judge.js";

// A stub TypeSafe System One endpoint: records every request, replies with canned answers.
async function stubTypeSafe(t, { status = 200, answers = { english: { noul: 0.97 } } } = {}) {
  const seen = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      seen.push({ url: req.url, auth: req.headers.authorization,
        body: JSON.parse(Buffer.concat(chunks).toString() || "{}") });
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(status === 200
        ? { model: "jev-latest", answers, usage: { questions: Object.keys(answers).length } }
        : { error: "bad key fk-typesafe-SECRET is not valid" }));
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => new Promise((r) => server.close(r)));
  return { seen, base: `http://127.0.0.1:${server.address().port}/v1` };
}

const QUESTION = { english: { type: "noul", instructions: "Is this text in English?" } };

test("ask posts state and questions to /systemone with a Bearer key and returns the answers", async (t) => {
  const stub = await stubTypeSafe(t);
  const answers = await ask({
    apiKey: "fk-typesafe-0001", baseUrl: stub.base,
    state: { text: "This sentence is in English." }, questions: QUESTION,
  });
  assert.deepEqual(answers, { english: { noul: 0.97 } });
  assert.equal(stub.seen.length, 1);
  assert.equal(stub.seen[0].url, "/v1/systemone");
  assert.equal(stub.seen[0].auth, "Bearer fk-typesafe-0001");
  assert.equal(stub.seen[0].body.model, "jev-latest", "the model defaults to jev-latest");
  assert.deepEqual(stub.seen[0].body.state, { text: "This sentence is in English." });
  assert.deepEqual(stub.seen[0].body.questions, QUESTION);
});

test("ask sends the configured model and every question in one request", async (t) => {
  const stub = await stubTypeSafe(t, { answers: { a: { noul: 0.1 }, b: { noul: 0.2 } } });
  await ask({
    apiKey: "fk-typesafe-0001", baseUrl: stub.base, model: "jev-2026-01",
    state: {}, questions: { a: { type: "noul" }, b: { type: "noul" } },
  });
  assert.equal(stub.seen.length, 1, "independent questions go in one request");
  assert.equal(stub.seen[0].body.model, "jev-2026-01");
  assert.deepEqual(Object.keys(stub.seen[0].body.questions), ["a", "b"]);
});

test("ask throws with the status and a redacted body on a non-2xx reply", async (t) => {
  const KEY = "fk-typesafe-SECRET";
  const stub = await stubTypeSafe(t, { status: 401 });
  await assert.rejects(
    () => ask({ apiKey: KEY, baseUrl: stub.base, state: {}, questions: QUESTION }),
    (e) => {
      assert.match(e.message, /401/);
      assert.ok(!e.message.includes(KEY), "the error leaked the key");
      assert.match(e.message, /\[redacted\]/);
      return true;
    });
});

// --- parseHandoff -----------------------------------------------------------

const block = (value) => "## Department Handoff\n" +
  HANDOFF_LABELS.map((l) => `- ${l}: ${typeof value === "function" ? value(l) : value}`).join("\n");

const record = (body) => `# Social direction brief CMP-0001\n\nBODY\n\n${body}\n`;

test("parseHandoff reads every label of a complete handoff block", () => {
  const out = parseHandoff(record(block((l) => `${l} value`)));
  assert.deepEqual(Object.keys(out.fields), HANDOFF_LABELS);
  assert.equal(out.fields["Handoff ID"], "Handoff ID value");
  assert.equal(out.fields["Recommended next agent"], "Recommended next agent value");
  assert.deepEqual(out.missing, []);
  assert.equal(out.placeholderOnly, false);
});

test("parseHandoff keeps a value that contains a colon, and stops at the next heading", () => {
  const text = record(`## Department Handoff
- Handoff ID: CMP-0001-REC-002
- Status: READY FOR REVIEW: awaiting the Director
- Missing information: TBD
- Owner / due date:

## Tool activity

- **"resolve__echo"** {"text":"hi"}
- Handoff ID: not a handoff line any more`);
  const out = parseHandoff(text);
  assert.equal(out.fields["Handoff ID"], "CMP-0001-REC-002");
  assert.equal(out.fields.Status, "READY FOR REVIEW: awaiting the Director");
  assert.equal(out.fields["Owner / due date"], "", "an empty field is present but empty");
  assert.ok(out.missing.includes("Owner / due date"), "an empty field counts as missing");
  assert.ok(out.missing.includes("Missing information"), "a TBD field counts as missing");
  assert.ok(out.missing.includes("Agent"), "an absent label counts as missing");
  assert.ok(!out.missing.includes("Handoff ID"));
  assert.equal(out.placeholderOnly, false, "two fields carry real values");
});

test("parseHandoff flags a block that is all placeholders", () => {
  const out = parseHandoff(record(block("TBD")));
  assert.deepEqual(Object.keys(out.fields), HANDOFF_LABELS, "the lines are there");
  assert.deepEqual(out.missing, HANDOFF_LABELS, "but none of them says anything");
  assert.equal(out.placeholderOnly, true);
});

test("parseHandoff reports a record with no handoff block at all", () => {
  for (const text of ["# A record\n\nBODY, and nothing else.\n", "", null, undefined]) {
    const out = parseHandoff(text);
    assert.deepEqual(out.fields, {});
    assert.deepEqual(out.missing, HANDOFF_LABELS);
    assert.equal(out.placeholderOnly, true);
  }
});

// --- the questions ----------------------------------------------------------

test("questionsFor asks the five always-on questions plus the revision focus", () => {
  const q = questionsFor("camera");
  assert.deepEqual(Object.keys(q), ["next_action", "has_blockers", "handoff_quality",
    "readiness_consistent", "fabricated_completion", "revision_focus"]);
  assert.equal(q.next_action.type, "choice");
  assert.deepEqual(Object.keys(q.next_action.criteria), ["approve", "revise", "hold"]);
  assert.equal(q.has_blockers.type, "noul");
  assert.equal(q.readiness_consistent.type, "noul");
  assert.equal(q.fabricated_completion.type, "noul");
  assert.equal(q.handoff_quality.type, "score");
  assert.deepEqual(q.handoff_quality.criteria,
    ["placeholders or empty fields", "partly filled, key fields vague", "complete and specific"]);
  assert.deepEqual(Object.keys(q.revision_focus.criteria),
    ["claims", "missing_inputs", "scope_drift", "format", "authority", "none"]);
  for (const [id, body] of Object.entries(q))
    assert.ok(String(body.instructions ?? "").trim(), `${id} has no instructions`);
});

test("questionsFor adds unsupported_claim only for the five claim-bearing processes", () => {
  for (const pid of ["strategy", "social", "longform", "generative", "review"])
    assert.equal(questionsFor(pid).unsupported_claim?.type, "noul", `${pid} must be asked`);
  for (const pid of ["input", "director", "producer", "art", "safety", "camera", "continuity",
    "post", "assets", "output"])
    assert.equal(questionsFor(pid).unsupported_claim, undefined, `${pid} must not be asked`);
});

// --- the recommendation policy ---------------------------------------------

const answers = (over = {}) => ({
  next_action: { choice: "approve", probabilities: { approve: 0.9 }, confidence: 0.82 },
  fabricated_completion: { noul: 0.02 },
  readiness_consistent: { noul: 0.95 },
  ...over,
});

test("recommend follows next_action above the confidence floor", () => {
  assert.equal(recommend(answers()), "approve");
  assert.equal(recommend(answers({
    next_action: { choice: "hold", confidence: 0.6 } })), "hold", "0.6 is enough");
});

test("recommend says unsure below the confidence floor", () => {
  assert.equal(recommend(answers({ next_action: { choice: "approve", confidence: 0.59 } })), "unsure");
  assert.equal(recommend(answers({ next_action: { choice: "approve" } })), "unsure",
    "an answer with no confidence is not acted on");
  assert.equal(recommend({}), "unsure");
  assert.equal(recommend(null), "unsure");
});

test("recommend overrides to revise on asserted completion or an inconsistent readiness line", () => {
  assert.equal(recommend(answers({ fabricated_completion: { noul: 0.7 } })), "revise");
  assert.equal(recommend(answers({ readiness_consistent: { noul: 0.3 } })), "revise");
  // the override applies to a confident approve and to an unsure answer alike
  assert.equal(recommend(answers({
    next_action: { choice: "approve", confidence: 0.2 }, fabricated_completion: { noul: 0.9 },
  })), "revise");
  assert.equal(recommend(answers({ fabricated_completion: { noul: 0.69 } })), "approve",
    "just under the threshold changes nothing");
  assert.equal(recommend(answers({ readiness_consistent: { noul: 0.31 } })), "approve");
});
