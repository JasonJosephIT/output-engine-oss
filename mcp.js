// An MCP client: JSON-RPC 2.0 over a child process's stdio, one JSON object per line, or
// over streamable HTTP — one POST per message — when a url is given instead of a command.
// No SDK, no dependency. The child is spawned with an argument array and never through a
// shell, and its env values are never logged — only the last 2 KB of its stderr, which the
// server writes itself, is quoted back in an error.

import { spawn } from "node:child_process";

const HELLO = {
  protocolVersion: "2025-06-18",
  capabilities: {},
  clientInfo: { name: "output", version: "0.1.0" },
};

export class McpClient {
  // a tool call may generate a clip or run an export, so it gets far longer than the handshake
  constructor({ name, command, args = [], env = {}, url, headers = {}, timeout = 60_000,
    callTimeout = 600_000 }) {
    Object.assign(this, { name, command, args, env, url, headers, timeout, callTimeout });
    this.nextId = 0;
    this.pending = new Map();
    this.stderr = "";
    this.stdout = "";
  }

  async connect() {
    if (this.url) {
      await this.#request("initialize", HELLO);
      // every request after initialize says which protocol it speaks, as 2025-06-18 requires
      this.protocol = HELLO.protocolVersion;
      // the notification has no id, so there is no reply to match: whatever comes back is noise
      await this.#http({ jsonrpc: "2.0", method: "notifications/initialized" });
      return this;
    }
    this.child = spawn(this.command, this.args, {
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, ...this.env },
    });
    // a failed spawn writes an error to stdin as well: swallow it, the spawn error is the news
    this.child.stdin.on("error", () => {});
    this.child.on("error", (e) => this.#fail(e));
    this.child.on("exit", (code, signal) =>
      this.#fail(new Error(`mcp server ${this.name} exited (${signal || code})`)));
    this.child.stderr.setEncoding("utf8");
    this.child.stderr.on("data", (c) => { this.stderr = (this.stderr + c).slice(-2048); });
    this.child.stdout.setEncoding("utf8");
    this.child.stdout.on("data", (c) => this.#receive(c));

    await this.#request("initialize", HELLO);
    this.#send({ jsonrpc: "2.0", method: "notifications/initialized" });
    return this;
  }

  async listTools() {
    const result = await this.#request("tools/list", {});
    return (result.tools || []).map(({ name, description, inputSchema }) =>
      ({ name, description: description || "", inputSchema: inputSchema || { type: "object" } }));
  }

  async callTool(name, args) {
    let result;
    try {
      result = await this.#request("tools/call", { name, arguments: args || {} }, this.callTimeout);
    } catch (e) {
      if (!e.message.startsWith("mcp timeout")) throw e;
      // the editor never hears that we gave up: say so, so a paid job is not simply repeated
      throw new Error(`mcp timeout: tools/call ${name} after ${this.callTimeout / 1000}s — the job ` +
        `may still be running in the editor; check its status before repeating it${this.#tail()}`);
    }
    const content = result.content || [];
    const parts = content.filter((c) => c && c.type === "text").map((c) => c.text);
    const others = content.length - parts.length;
    // an image- or resource-only result still has to say something: a provider rejects ""
    const text = parts.join("\n") ||
      (others ? `(${others} non-text content blocks)` : "(empty result)");
    return { text, isError: !!result.isError };
  }

  close() {
    if (!this.url) return void this.child?.kill();
    // best effort: releasing the session is a courtesy and nobody can act on the answer
    if (this.session) fetch(this.url, { method: "DELETE", headers: this.#headers() }).catch(() => {});
    this.session = null;
  }

  #send(message) {
    this.child.stdin.write(JSON.stringify(message) + "\n");
  }

  #request(method, params, timeout = this.timeout) {
    if (this.url) return this.#http({ jsonrpc: "2.0", id: ++this.nextId, method, params }, timeout);
    // the child is gone: nothing can ever answer, so do not write and do not wait for the timeout
    if (this.dead) return Promise.reject(this.dead);
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`mcp timeout: ${method}${this.#tail()}`));
      }, timeout);
      this.pending.set(id, { resolve, reject, timer });
      this.#send({ jsonrpc: "2.0", id, method, params });
    });
  }

  // One POST per JSON-RPC message, with the session id the initialize reply handed out.
  // ponytail: no GET listening channel and no resumption — OutPut only ever asks and waits.
  async #http(message, timeout = this.timeout) {
    let res, body;
    try {
      res = await fetch(this.url, {
        method: "POST",
        headers: { "content-type": "application/json", ...this.#headers() },
        body: JSON.stringify(message),
        signal: AbortSignal.timeout(timeout),
      });
      // the deadline covers the body too: a server may answer the headers and then stall
      body = await res.text();
    } catch (e) {
      if (e.name === "TimeoutError" || e.name === "AbortError")
        throw new Error(`mcp timeout: ${message.method}`);
      // fetch says only "fetch failed": the cause's code says the editor is not running
      throw new Error(`mcp ${this.url}: ${e.cause?.code || e.message}`);
    }
    this.session ||= res.headers.get("mcp-session-id");
    if (message.id == null) return {};
    if (!res.ok) throw new Error(`mcp http ${res.status}: ${body.slice(0, 300)}`);
    const reply = this.#parseReply(res, body, message);
    if (reply.error)
      throw new Error(`mcp error: ${reply.error.message || JSON.stringify(reply.error)}`);
    return reply.result || {};
  }

  #headers() {
    return {
      accept: "application/json, text/event-stream",
      ...this.headers,
      ...(this.session ? { "mcp-session-id": this.session } : {}),
      ...(this.protocol ? { "mcp-protocol-version": this.protocol } : {}),
    };
  }

  // A reply is either plain JSON or an event stream whose data: lines carry the messages;
  // in a stream only the one with our id is the answer, the rest (heartbeats included) is the
  // server thinking aloud.
  #parseReply(res, body, { id, method }) {
    if ((res.headers.get("content-type") || "").includes("application/json")) {
      try { return JSON.parse(body); } catch {
        throw new Error(`mcp error: reply is not JSON: ${body.slice(0, 300)}`);
      }
    }
    for (const line of body.split("\n")) {
      if (!line.startsWith("data:")) continue;
      let message;
      try { message = JSON.parse(line.slice(5)); } catch { continue; }
      if (message?.id === id) return message;
    }
    throw new Error(`mcp error: no reply for ${method}`);
  }

  // Replies are matched by id; notifications and ids nobody asked for are ignored, as is
  // any line that is not JSON at all (some servers chat on stdout).
  #receive(chunk) {
    this.stdout += chunk;
    const lines = this.stdout.split("\n");
    this.stdout = lines.pop();
    // a server that never sends a newline must not grow the buffer without end
    if (this.stdout.length > 4 * 1024 * 1024) {
      this.stdout = "";
      return this.#fail(new Error("mcp stdout line too long"));
    }
    for (const line of lines) {
      let message;
      try { message = JSON.parse(line); } catch { continue; }
      const waiting = message?.id != null && this.pending.get(message.id);
      if (!waiting) continue;
      this.pending.delete(message.id);
      clearTimeout(waiting.timer);
      if (message.error)
        waiting.reject(new Error(`mcp error: ${message.error.message || JSON.stringify(message.error)}`));
      else waiting.resolve(message.result || {});
    }
  }

  #fail(error) {
    this.dead = new Error(`${error.message}${this.#tail()}`);
    for (const [id, waiting] of this.pending) {
      this.pending.delete(id);
      clearTimeout(waiting.timer);
      waiting.reject(new Error(`${error.message}${this.#tail()}`));
    }
  }

  #tail() {
    return this.stderr.trim() ? ` — server stderr: ${this.stderr.trim()}` : "";
  }
}
