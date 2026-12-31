# Agent runs are not sandboxed from keys.env

Status: accepted (v1, 2026-10-15)

Local agent runs are `claude -p --permission-mode bypassPermissions`. Each run's env is the engine's
minus every keys.env name, plus an allowlist (`runKeys`), and plugin scripts read a per-run keys file
holding only that allowlist. That is hygiene, not a sandbox: an agent with bypassPermissions can still
read `~/.config/output-engine/keys.env` (or any file the user can) and use what it finds.

The spend gate (`oe-spend reserve`/`settle`) is advisory in the same way: a well-behaved agent asks
first, but nothing stops a call it doesn't ask about. The hard stop is each campaign's own OpenRouter
key, made with a limit equal to the campaign's cap (raised only by approve_spend); keys the agent
could reach on the Mac (RUNPOD_API_KEY, OPENROUTER_MANAGEMENT_KEY, the S3 keys) are never allowlisted,
and every return package, stream line and error is scrubbed of every keys.env value.

We accept this for v1: the agents are our own skills on the user's own Mac, and real isolation (a
sandboxed run user or container per run) costs more than it saves today. Revisit before running
agents on briefs or skills we don't write.
