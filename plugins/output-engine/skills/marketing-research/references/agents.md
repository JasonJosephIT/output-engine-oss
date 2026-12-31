# Running marketing-research from any agent (Claude, Gemini, others)

The skill is plain markdown plus Node scripts. Nothing in it needs a Claude-only tool: no MCP server,
no connector, no browser tool, no subagent. Any agent that can run a shell command and write a file
can follow `SKILL.md`.

## What the machine needs

- Node 22 or newer, `git` and `npm` (for the one-time `rem.mjs setup`)
- Edge, Chrome or Chromium for the Meta Ad Library (`fill` finds it; set `OE_BROWSER` to its path otherwise)
- A project folder with `engine.json`
- Optional: `SCRAPECREATORS_API_KEY` in `~/.config/output-engine/keys.env` for social stats, founders and Reddit

## The whole run, as commands

```sh
S="<plugin>/skills/marketing-research/scripts/rem.mjs"
node "$S" run --url example.com                         # ~5 s, free
node "$S" fill --run research/example-com-<date>         # ~6 s, free: Meta, Google, LinkedIn ad libraries
node "$S" digest --run research/example-com-<date> --with-harness   # the one read for writing
# the agent writes research/<run>/teardown.md and ad-brief.md
node "$S" validate --run research/example-com-<date>     # must print "ok": true
```

Every command prints JSON on stdout and, on failure, one line on stderr with exit code 1.

## Claude (Claude Code, Cowork)

Install the plugin; the skill triggers on "research a competitor", "what ads is X running" and the
other phrases in its description.

## Gemini (Antigravity `agy`, Gemini CLI)

Gemini does not load Claude plugins, so point it at the file. From the project folder:

```sh
agy --model "Gemini 4 Carbon (Medium)" -i "Read <plugin>/skills/marketing-research/SKILL.md and follow it for example.com. Free no-key mode. The skill directory is <plugin>/skills/marketing-research."
```

Gemini CLI takes the same prompt (`gemini -i "<prompt>"`). To make it a standing skill, link the
skill folder into the tool's skills directory the way your setup manages skills; do not copy it.

Checked once (2026-12-03) with a Gemini 4 model given only `SKILL.md`: it ran `run`, `fill` and `digest`, wrote
both files, and `validate` passed. Gemini CLI itself has not been tested.

Two things to know:

- **Permissions.** The agent must be allowed to run `node` and write files in the project folder.
  In `agy`'s one-shot print mode (`-p`) with default permissions the run waits forever on approval
  prompts, so use an interactive session (`-i`) and approve the `node` commands.
- **Tell it not to browse.** A Gemini agent with a browser tool may try to open the ad libraries
  itself. The skill says not to; the scripts already did it, for free and without tokens.

## Other agents (Codex, Cursor, MiMo, …)

Same prompt: "Read `<path>/SKILL.md` and follow it for `<link>`". The contract is only the commands
above and the two files to write.
