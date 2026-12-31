# Output Engine: AI creative automation and ad production

**Output Engine turns a brand brief into finished ad content.** AI agents do the work as jobs, a human reviews every result, and tracked paid generation passes a spend cap. It is a local-first **Node.js server** with a built-in **MCP server**, an **Electron desktop app**, and a Claude Code plugin that drives **Blender**, **ComfyUI** (Comfy Cloud), **DaVinci Resolve**, Higgsfield, Google Flow, NodeTool and Open Design.

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

> A public showcase snapshot of a working private project, published with a fresh history. Client work, rendered media and internal notes are left out, and all names in examples and tests are fictional.

## What it does

- **Agent-run creative jobs.** Work is organised as org, project, job. Each job runs a headless Claude Code agent on your machine or in a cloud room, and comes back as a package to review.
- **Human review by default.** Pass, redo with notes, or finalize each item. Brand guides, characters and products are locked before they are reused.
- **Spend gates.** Comfy Cloud, OpenRouter and Higgsfield calls reserve their estimate against a per-project cap before anything is sent, then settle at the real price.
- **Product renders in Blender.** Turntables, lighting sets, pours and scatters are built from one product entry, then rendered locally or on one-shot GPU pods.
- **Storyboard and previs.** Lit Blender scenes with posed people, exported as beauty, depth and line-art frames that guide image and video models.
- **Brand and campaign system.** `DESIGN.md` brand kits, campaign guides, multi-channel ad plans, landing-page specs and UTM links, each with a deterministic checker.
- **Editing through MCP.** A bundled DaVinci Resolve MCP server imports media, builds timelines, applies grades and renders.

## Architecture

```mermaid
flowchart LR
  App["Electron app<br/>Inbox, Live, Library, Spend, Review"] -->|"HTTP + bearer token"| Engine
  Claude["Claude Code or any MCP client"] -->|"MCP over HTTP"| Engine
  Engine["Output Engine<br/>Node.js, zero npm dependencies"] --> Files[("Org folders<br/>job.json is the truth")]
  Engine --> Agent["Agent runs<br/>claude -p + plugin skills"]
  Engine --> Blender["Blender renders<br/>local or GPU pod"]
  Engine --> Comfy["Comfy Cloud workflows"]
  Engine --> Cloud["Cloud job rooms<br/>Runpod"]
  Agent --> Tools["Higgsfield, Google Flow,<br/>NodeTool, Open Design, ffmpeg"]
  Engine --> Resolve["DaVinci Resolve<br/>MCP server"]
```

| Path | What is there |
|---|---|
| [`server.js`](server.js) | HTTP API, configuration and the login-service commands |
| [`mcp-server.js`](mcp-server.js) | The engine's MCP server, 13 tools from `list_orgs` to `approve_spend` |
| [`jobs.js`](jobs.js), [`runs-agent.js`](runs-agent.js) | Job state, the queue and agent runs |
| [`render.js`](render.js), [`gpu.js`](gpu.js), [`render/`](render/) | Blender render jobs, one-shot GPU pods and their image |
| [`cloud.js`](cloud.js), [`rooms.js`](rooms.js), [`room/`](room/) | Cloud campaigns, job rooms and their image |
| [`app/`](app/) | The Electron desktop app |
| [`plugins/output-engine/`](plugins/output-engine/README.md) | The Claude Code plugin: skills, Comfy workflows and job templates |
| [`resolve-mcp/`](resolve-mcp/) | The DaVinci Resolve MCP server, its free-edition bridge and a fake for tests |
| [`docs/adr/`](docs/adr/) | Architecture decisions: key isolation, cloud credentials, the Comfy key |
| [`CONTEXT.md`](CONTEXT.md) | Glossary: org, project, job, run, cast, brand kit |

The engine keeps no hidden state for this work. Orgs are folders, `job.json` is the truth, and the SQLite index can be rebuilt from them.

## Quick start

You need [Node.js](https://nodejs.org) 22.13 or later. Agent jobs also need the [Claude Code](https://claude.com/claude-code) CLI, signed in.

```sh
git clone https://github.com/JasonJosephIT/output-engine-oss.git
cd output-engine-oss
npm start                       # engine on http://127.0.0.1:4317
```

The engine has no dependencies to install. In a second terminal, start the desktop app:

```sh
cd app
npm install
npm start
```

To drive the engine from Claude Code over MCP:

```sh
claude mcp add --transport http output-engine http://127.0.0.1:4317/mcp \
  --header "Authorization: Bearer $(cat ~/.config/output-engine/engine-token)"
```

To run the engine at login on macOS (launchd) or Windows (Task Scheduler), use `node server.js --install`. `--status` and `--uninstall` do what they say. [Driving a Windows engine from a Mac](docs/remote-mac-access.md) covers the SSH tunnel.

## Configuration

[`.env.example`](.env.example) lists every API key and the main settings, with placeholders. Two rules:

1. **Keys** go in `~/.config/output-engine/keys.env` (mode 600). The engine does not read a `.env` file. Each key is optional and unlocks one integration.
2. **Settings** such as `OE_PORT` and `DATA_DIR` are environment variables of the process that starts the engine.

Orgs live under `~/Output Engine Orgs/`, or inside any repo you register with the plugin's `add-org` skill.

### Integrations

| Integration | Used for | Needs |
|---|---|---|
| Blender | Product renders, previs | Blender 4.2 or later. The engine's own path defaults to the macOS app (`blenderBin` in [`server.js`](server.js)); plugin scripts read `BLENDER` |
| Comfy Cloud | Image and video workflows | `COMFY_CLOUD_API_KEY` |
| OpenRouter | One-off stills and clips | `OPENROUTER_API_KEY` |
| Higgsfield | Final video clips | The `higgsfield` CLI, signed in |
| DaVinci Resolve | Timelines, grades, renders | Resolve running and [`uv`](https://docs.astral.sh/uv/); the free edition uses the [bridge](resolve-mcp/resolve_bridge.py) |
| Runpod | Cloud rooms, GPU renders | Runpod keys, plus your own builds of [`room/Dockerfile`](room/Dockerfile) and [`render/Dockerfile`](render/Dockerfile) |

No container images are published with this repo. Build and push your own with the two manual workflows in [`.github/workflows/`](.github/workflows/), then set `OE_ROOM_IMAGE` and `OE_RENDER_IMAGE`. The room image also carries its own `OE_RENDER_IMAGE` line in `room/Dockerfile`; point that at your build too.

## Security model

- The engine listens on `127.0.0.1` only. Every `/api` and `/mcp` request needs a bearer token, and requests with a browser `Origin` or a non-local `Host` are refused.
- **Agent runs are not sandboxed.** They run with `bypassPermissions` and could read files your user can read. Read [ADR 0001](docs/adr/0001-agent-key-isolation.md) before running briefs or skills you did not write.
- The Comfy Cloud key stays in the engine, so its cap is a hard stop ([ADR 0003](docs/adr/0003-comfy-key-stays-in-the-engine.md)). Google Flow, NodeTool, ElevenLabs, MiroFish and TypeSafe calls are not gated or recorded yet.
- The legacy web UI stores its own keys in plaintext SQLite. Do not expose the port or run it on a shared machine.

## Tests

```sh
npm test                                              # engine
node --test plugins/output-engine/test/*.test.mjs     # plugin scripts
cd app && npm test                                    # desktop app, after npm install
```

The tests use local fakes for every paid service. A few plugin tests drive a real Blender when one is installed; `OE_SKIP_BLENDER=1` skips them.

The suites were written for macOS. On Windows some tests fail or time out, because they check Unix file modes and start fake tools by their `#!` line.

## Status

Version 0.x, built for one operator on one machine. The engine still serves an older 15-step pipeline at its root URL, which is being retired and is documented in [docs/legacy-pipeline.md](docs/legacy-pipeline.md).

## License

[MIT](LICENSE) © 2026 Jason Joseph. Blender, MPFB, ComfyUI, DaVinci Resolve and the other tools named here belong to their owners, keep their own licences and are not included.
