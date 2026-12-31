// One chat call, two providers, no client objects. The api key lives in this file's
// arguments only: it is never logged and never put into a thrown message.
//
// With `tools` and `callTool` the call becomes a loop: the provider asks for a tool, we run
// it, hand back the result, and ask again, until the model answers with text instead.

const MAX_ROUNDS = 25;

export async function complete({ provider, apiKey, model, baseUrl, system, user, tools, callTool }) {
  // typesafe is a judgment provider, not a chat one: it belongs to judge.js and the orchestrator
  if (provider === "typesafe") throw new Error("typesafe answers judgments, not records");
  const anthropic = provider !== "openai";
  const url = anthropic
    ? `${baseUrl || "https://api.anthropic.com"}/v1/messages`
    : `${baseUrl || "https://api.openai.com/v1"}/chat/completions`;
  // no tools: the request keeps exactly the shape it had before they existed
  const withTools = tools?.length && callTool ? tools : null;

  const ask = async (messages) => {
    const res = await fetch(url, {
      method: "POST",
      // ponytail: records are long, so allow ten minutes rather than the fetch default
      signal: AbortSignal.timeout(600_000),
      headers: anthropic
        ? { "content-type": "application/json", "x-api-key": apiKey, "anthropic-version": "2023-06-01" }
        : { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
      body: JSON.stringify(anthropic
        ? {
            model: model || "claude-opus-5",
            max_tokens: 16000,
            system,
            messages,
            ...(withTools ? { tools: withTools } : {}),
          }
        : {
            model: model || "gpt-4o",
            messages,
            ...(withTools ? {
              tools: withTools.map((t) => ({
                type: "function",
                function: { name: t.name, description: t.description, parameters: t.input_schema },
              })),
            } : {}),
          }),
    });

    // ponytail: the response body is the only useful detail; truncate it so an HTML
    // error page cannot flood the UI, and redact the key in case the provider echoed it.
    if (!res.ok) {
      // redact before truncating: a key straddling the cut would leak its prefix
      const body = (await res.text()).split(apiKey || "\0").join("[redacted]").slice(0, 300);
      throw new Error(`${anthropic ? "anthropic" : "openai"} request failed: ${res.status} ${body}`);
    }
    return res.json();
  };

  const messages = anthropic
    ? [{ role: "user", content: user }]
    : [{ role: "system", content: system }, { role: "user", content: user }];

  for (let round = 0; ; round++) {
    const data = await ask(messages);

    if (anthropic) {
      if (data.stop_reason === "refusal") throw new Error("model refused the request");
      const content = data.content || [];
      const calls = content.filter((b) => b.type === "tool_use");
      if (withTools && data.stop_reason === "tool_use" && calls.length) {
        if (round >= MAX_ROUNDS) throw new Error(`tool loop exceeded ${MAX_ROUNDS} rounds`);
        messages.push({ role: "assistant", content });
        const results = [];
        for (const call of calls) {
          const { text, isError } = await callTool(call.name, call.input || {});
          results.push({
            type: "tool_result", tool_use_id: call.id, content: text,
            ...(isError ? { is_error: true } : {}),
          });
        }
        messages.push({ role: "user", content: results });
        continue;
      }
      const text = content.filter((b) => b.type === "text").map((b) => b.text).join("");
      if (!text) throw new Error("empty response from provider");
      return text;
    }

    const choice = data.choices?.[0] ?? {};
    const message = choice.message ?? {};
    const calls = message.tool_calls || [];
    if (withTools && choice.finish_reason === "tool_calls" && calls.length) {
      if (round >= MAX_ROUNDS) throw new Error(`tool loop exceeded ${MAX_ROUNDS} rounds`);
      messages.push(message);
      for (const call of calls) {
        let input = {}, note = "";
        // a model can emit arguments that are not JSON: call the tool with nothing and say so
        try { input = JSON.parse(call.function?.arguments || "{}"); }
        catch (e) { note = `\n\n(the arguments sent were not valid JSON: ${e.message})`; }
        const { text } = await callTool(call.function?.name, input);
        messages.push({ role: "tool", tool_call_id: call.id, content: text + note });
      }
      continue;
    }
    const text = message.content ?? "";
    if (!text) throw new Error("empty response from provider");
    return text;
  }
}

// A process uses its own slot when that slot has a key, otherwise `default`.
export function resolveKey(db, slot) {
  const get = (s) => db.prepare("SELECT * FROM keys WHERE slot = ?").get(s);
  const row = get(slot);
  const eff = row && row.api_key ? row : get("default");
  if (!eff || !eff.api_key) return null;
  return {
    slot: eff.slot, provider: eff.provider, apiKey: eff.api_key,
    model: eff.model, baseUrl: eff.base_url,
  };
}
