// Hive's AI-generated and deepfake content detection: evidence for the review step, never a
// verdict. One call per file, and a pure summary of what came back.
// The api key lives in this file's arguments only: it is never logged and never thrown.

// `input` is `{ media_base64 }` or `{ media_url }`, as Hive's V3 API takes it.
export async function detect({ apiKey, baseUrl, input }) {
  const redact = (s) => s.split(apiKey || "\0").join("[redacted]");
  let res;
  try {
    res = await fetch(`${baseUrl || "https://api.thehive.ai"}/api/v3/hive/ai-generated-and-deepfake-content-detection`, {
      method: "POST",
      // ponytail: a video is scored frame by frame in the one request; five minutes, no retries
      signal: AbortSignal.timeout(300_000),
      headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({ input: [input] }),
    });
  } catch (e) {
    // fetch names a bad header value in its message: a key with a newline in it would leak
    throw new Error(redact(String(e.message)));
  }
  // same rule as llm.js: redact before truncating, so a key straddling the cut cannot leak
  if (!res.ok) throw new Error(`hive ${res.status}: ${redact(await res.text()).slice(0, 300)}`);
  return res.json();
}

// Every class Hive returns that is not a generator: what is left on a frame is its source guess.
const NOT_SOURCES = ["ai_generated", "not_ai_generated", "none", "inconclusive", "inconclusive_video",
  "deepfake", "ai_generated_audio", "not_ai_generated_audio"];

// Pure code: Hive's per-frame scores reduced to what review needs, flagged at Hive's own
// recommended thresholds.
export function summarize(response) {
  const frames = (response?.output || []).map((f) =>
    Object.fromEntries((f.classes || []).map((c) => [c.class, c.value])));
  const max = (k) => {
    const v = frames.map((f) => f[k]).filter((x) => typeof x === "number");
    return v.length ? Math.max(...v) : null;
  };
  const ai_generated = max("ai_generated"), deepfake = max("deepfake"),
    ai_generated_audio = max("ai_generated_audio");

  const top = frames.find((f) => f.ai_generated === ai_generated);
  const [name, score] = top && ai_generated >= 0.5 ? Object.entries(top)
    .filter(([c]) => !NOT_SOURCES.includes(c)).sort((a, b) => b[1] - a[1])[0] ?? [] : [];

  // a video deepfake: 0.5 on two consecutive frames, or on at least 5% of them
  const hits = frames.map((f) => (f.deepfake ?? 0) >= 0.5);
  const videoDeepfake = frames.length > 1 && (hits.some((h, i) => h && hits[i + 1]) ||
    hits.filter(Boolean).length >= frames.length * 0.05);
  const flags = [
    ai_generated >= 0.9 && "ai_generated",
    (deepfake >= 0.9 || videoDeepfake) && "deepfake",
    ai_generated_audio >= 0.9 && "ai_generated_audio",
  ].filter(Boolean);

  return { at: new Date().toISOString(), frames: frames.length, ai_generated, deepfake,
    ai_generated_audio, likely_source: name ? { name, score } : null, flags };
}
