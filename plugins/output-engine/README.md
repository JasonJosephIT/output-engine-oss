# output-engine

A Claude Cowork plugin (Claude Code plugin format) that runs OutPut's advertisement production
pipeline as skills over a plain project folder. Claude writes every record as a proposal; a human
approves, skips or sends back each stage in the conversation. Skills only: no MCP servers, agents or
hooks. Local apps (NodeTool, Open Design, MiroFish, Blender) are driven by small dependency-free
Node 22 scripts over their local HTTP API or CLI; each prints JSON and exits non-zero with a one-line
reason when its app is not reachable.

## Skills

| Skill | Say | Does |
|---|---|---|
| `add-org` | "add this project to Output Engine", "make this an org" | Scans the project for brand material, asks what belongs to the brand, then makes `output-engine/` (workspace.json, brand-kit, cast, projects) and registers it so the engine and app show the org; files are referenced, never moved |
| `engine-setup` | "set up the output engine", "start a campaign here" | Scaffolds the project folder, writes `engine.json` and `brief.md`, checks keys and local apps |
| `marketing-research` | "reverse engineer the marketing of …", "research a competitor", "what ads is X running" | The research step before production: REM (Reverse Engineer Marketing, MIT, installed at a pinned commit) collects public evidence from one link into `research/<domain>-<date>/`. With no API key, `rem.mjs fill` reads the Meta Ad Library (headless Edge/Chrome), the Google Ads Transparency Center and the LinkedIn Ad Library itself and adds each finding as cited evidence; `rem.mjs digest` hands the model one compact read. You write an `[E#]`-cited `teardown.md` and an `ad-brief.md` (angles, offer, formats, gaps) that feeds `brief.md`, the input stage and campaign links. Runs the same under Claude or Gemini (`skills/marketing-research/references/agents.md`) |
| `brand-kit` | "build the brand kit", "make a brand guide", "turn this guide into a DESIGN.md", "run brand QA" | Brand kit job for the org's `brand-kit/DESIGN.md`: extracts an existing brand from uploads, or creates one (discover → platform → stylescapes → identity), then runs `brand-qa.mjs` (contrast, colour agreement, typos, font fallbacks, Source lines) before review and lock. `brand-files.mjs` keeps the org's brand file registry (`brand-kit/brand-files.json`): logos, photos, visuals, destination scenes and product shots, each blocked until its rights are recorded; logos never go to a generator |
| `campaign-guide` | "make a campaign guide", "what's the campaign idea", "write the break register" | Turns `brief.md` and the locked DESIGN.md into `campaign-guide.md` (strategy → idea → brand relationship → system), with a break register and an end date; QA with `brand-qa.mjs --kind campaign` |
| `ad-strategy` | "plan the ads", "write the ad strategy", "scaffold an ad", "check the ads" | The step between the campaign idea and production: `strategy/ad-strategy.md` + `strategy/plan.json` (funnel, channels, audiences, angles, hooks, offers, claims, and the campaign's status, dates, window, languages and brand files), one folder per ad (`ads/<ad-id>/`, channel on each row so one 9:16 cut serves Meta, TikTok and Shorts; text-only search rows) and per organic post (`social/<post-id>/`), and `ads.mjs check`: cross-references, links, message match, copy limits, claims, rights, prompt rules, cited `[E#]` evidence and `ffprobe` on finals. Never publishes or spends media money |
| `campaign-links` | "make the campaign links", "plan the landing pages", "set up UTMs", "export the links" | `links/links.json` (every destination with its UTMs, short code and expiry, per language, including WhatsApp click-to-message links) and data-only landing specs (`links/landing/<slug>.json`, localized text, package tiers, proof, enquiry, FAQ); `links.mjs check` is the draft gate, `check --strict` and `export` the ship gate |
| `product-guide` | "make a product guide", "range guide", "write the variant system" | Brand kit job for one range's `brand-kit/products/<range>/guide.md` (portfolio → position → bridge → packaging → imagery → label and claims); QA with `brand-qa.mjs --kind product` |
| `product-model` | "build a 3D product model", "model this product", "make the product glb" | Builds parametric, strictly watertight `.glb` product, prop and custom-ingredient models via the Sculta CLI (`model.mjs build`), verifying dimensions and craftsmanship lint while reserving material slots (`label_wrap`, `label_front`, `glass`, `liquid`) for Blender rendering |
| `engine-stage` | "run the strategy stage", "next stage", "approve strategy" | Runs one of the 15 stages with its role prompt, writes `records/NN-<stage>.vK.md`, enforces the gate |
| `character-creation` | "create a character", "character sheet for …" | Builds a character sheet with you, in the org's shared cast (`<org>/cast/characters/<slug>/character.md`) or an older project's own `characters/<slug>/`; `scripts/cast.mjs where|list` says which; reference images via the bridge |
| `asset-and-setting-creation` | "create a product asset", "create a location" | Same for props, products, wardrobe (`<org>/cast/props/`, or an older project's `assets/`) and locations (`<org>/cast/settings/`, or `settings/`) |
| `higgsfield-bridge` | "make the final clip" | Kling 4.0 on Higgsfield via the `higgsfield` CLI, behind the spend gate; clips land in `generated/higgsfield/` at exact frame sizes |
| `quick-generate` | "make me an image of …", "quick clip", "animate this" | Gathers the chat's text, images and videos, perfects one prompt, shows it with the cost, and on go sends it to the active engine (`quick_engine` in `engine.json`: OpenRouter by default, or Higgsfield); files land in `generated/quick/` |
| `flow-bridge` | "pack the refs for Flow", "mark it synced", "bring in the Flow clip", "sync the refs to Flow" | Google Flow, by hand or through the user's signed-in `gflow` CLI (Nano Banana 2 / Pro, Veo 3.1, Omni 1.2): `flow.mjs init --create`, `sync` and `gen` drive gflow under the same blockers, and the by-hand commands stay as the fallback. `flow.json` tracks uploads by hash, `flow.mjs pack` stages locked, unblocked sheet refs and the org's cleared brand files (`@brand-`, `@dest-` handles; never a logo) with an upload checklist and a check against the org's `prompt-rules.json`, `ingest` brings downloads into `generated/flow/` (per ad with `--ad --placement`) with a sidecar |
| `nodetool-bridge` | "generate an image/video/voice/music" | Runs NodeTool workflows; files land in `generated/nodetool/` with a provenance sidecar |
| `open-design-bridge` | "make an ad creative", "make titles", "export as PDF" | Runs Open Design's built-in design skills; files land in `generated/open-design/` with a sidecar |
| `idea-stress-test` | "stress test this idea" | Refines the idea with TypeSafe Jev scoring, then simulates the audience reaction in MiroFish and writes a verdict |
| `hook-extractor` | "find the hook", "cut a cold open" | Transcribes footage, picks standalone cold opens with you, cuts them on word boundaries, optional 9:16, into `generated/hooks/` |
| `scene-blocking` | "block the scene", "render the previs", "set up previs people", "approve the previs" | Turns the approved camera record's Previs block into a lit Blender scene with posed MPFB people, renders beauty, depth and line-art frames per shot into `generated/previs/<scene-id>/`, and records your approval for `generative` |
| `frameset` | "make a frameset", "use this film still as the composition", "ref to look to final" | One real reference frame (FrameThrower, a commercial shot, a Foreplay ad frame) → our own depth map (Depth Anything V2 Small, Apache-2.0, run locally by `frameset.mjs depth`) or line-art → a look from a cinematic model on that structure → a Nano Banana Pro final with the locked character and product refs. `frameset.json` records each step, its model and spend; the ref frame's pixels never go to a generation model |
| `demo-video` | "make a demo video", "make a screen demo", "make a brand reveal reel" | Screen-reveal demo video as an ICM workspace (`skills/demo-video/`, entry `AGENTS.md`): 01 concept (hook line, screen beats, spend estimate) → 02 device plate and measured screen quad → 03 on-screen brand film as a time-pure HTML page captured frame by frame → 04 hook clip → 05 composite (film warped into the screen, camera drift), audio and ffmpeg master → 06 fresh-context review gate. `check.mjs` checks timings, readability, quad, media specs and gates; `frames.mjs` drives headless Edge/Chrome over DevTools; `links.mjs` checks the workspace links. Paid calls only through the bridges; logos go on screen from the brand kit, never to a generator |

## Local apps

| App | Address (`engine.json`) | Needed by | If it is not running |
|---|---|---|---|
| NodeTool desktop | `nodetool_url`, `http://127.0.0.1:7777` | `nodetool-bridge` | `open -a Nodetool` |
| Open Design | `open_design_daemon` (optional; empty = find the app's daemon, which has a random port) | `open-design-bridge` | the skill opens the app in the background itself (`start`) |
| MiroFish (self-hosted) | `mirofish_url`, `http://127.0.0.1:5001` | `idea-stress-test` phase 2 | one-time setup in `skills/idea-stress-test/references/mirofish-setup.md`, or the manual mirofish.my fallback |
| ffmpeg / ffprobe (command line) | on `PATH` | `hook-extractor`, `ad-strategy` (media checks; without it they are reported as unchecked) | `brew install ffmpeg` |
| Blender | `/Applications/Blender.app`, or the path in `BLENDER` | `scene-blocking` | install Blender 4.2 or later |
| Sculta CLI (`sculta-3d`) | on `PATH`, or `SCULTA` | `product-model` (all 3D product/prop geometry) | `npm install -g sculta-3d` |
| MPFB 2.0.17 (Blender add-on) + MakeHuman CC0 assets | profile `~/.output-engine/blender-mpfb`, or `OE_BLENDER_PROFILE` | `scene-blocking` (posed people) | `previs.mjs setup` (one-time, about 326 MB; the skill asks first; without it people are drawn as the mannequin) |

`scene-blocking` renders with Cycles on the GPU (Metal on a Mac, OptiX or CUDA elsewhere), with GPU denoising and
persistent data. Measured on one Apple-silicon Mac (the 2026-10-14 look check, load average 24–44): about 5–7 s per
shot at 1024 × 576 and 64 samples on Metal against 26–29 s on the CPU, for the same picture (PSNR 62.7–62.9 dB), and
up to about 20 s on Metal when the Mac was busier. With no GPU it renders on the CPU and says so in `warnings`.
MPFB's code (GPL-3.0-or-later) and the CC0 assets are downloaded by `setup`, never shipped here.

Every generated or downloaded file gets a `<file>.json` sidecar:
`{tool, model, prompt, inputs, created, source_ids, cost_if_known, engine_record}`. Previs output is
the exception: each `generated/previs/<scene-id>/` folder carries one `previs.json` manifest instead.

## Project folder

```
<project>/
  engine.json   brief.md
  records/  characters/<slug>/  assets/<slug>/  settings/<slug>/
  uploads/  generated/  stress-tests/<YYYY-MM-DD>-<slug>/  research/<domain>-<date>/
  strategy/ad-strategy.md  strategy/plan.json  ads/<ad-id>/  social/<post-id>/  links/
```

In an org (made by `add-org`), the project folder is `<org>/projects/<project>/` and the cast is shared:

```
<repo>/output-engine/
  workspace.json  brand-kit/DESIGN.md
  cast/characters/<slug>/  cast/props/<slug>/  cast/settings/<slug>/     each: <sheet>.md + refs/
  projects/<project>/   engine.json, brief.md, … (as above)
```

`lib/common.mjs` `findOrgRoot` / `resolveCastDir` / `castSheets` find the org (the nearest folder with
`cast/`, `brand-kit/` or `workspace.json`) and its cast; a project's own `characters/ assets/ settings/`
sheets still count and shadow an org sheet with the same slug. `flow.mjs` reads both (org refs keyed
`org:cast/…` in `flow.json`).

Stages run in order: input, social, longform, director, producer, strategy, art, safety, camera,
continuity, generative, post, review, assets, output. A stage runs only when the one before it is
approved or skipped; only social, longform and generative may be skipped.

## Keys

`~/.config/output-engine/keys.env`, mode 600, holding `OPENROUTER_API_KEY`, `ELEVENLABS_API_KEY`,
`HIVE_API_KEY`, `TYPESAFE_API_KEY`, and optionally `SCRAPECREATORS_API_KEY` (marketing-research: social stats, founders and Reddit; the ad libraries need no key). Of the scripts, `jev-score.mjs` reads it (for
`TYPESAFE_API_KEY`) and `hooks.mjs` reads it the same way (for `ELEVENLABS_API_KEY`); each parses the
file itself and redacts every key from its output. Two shell
recipes source it, only when the user asks, to hand a key to an app without echoing it:
`nodetool-bridge/SKILL.md` (store a key in NodeTool) and
`idea-stress-test/references/mirofish-setup.md` (MiroFish's `.env`). Provider keys
for NodeTool, Open Design and MiroFish live in those apps (MiroFish in its own `.env`). No skill
prints a key or writes one into the project folder. `engine-setup` reports which keys are set
without showing them.

## Stage prompts

`skills/engine-stage/references/stages.md` is generated from OutPut's `processes.js`. After changing
`processes.js`, regenerate it from the repo root:

```sh
node plugins/output-engine/scripts/export-stages.mjs
```

## Tests

The scripts are tested mostly against local fakes of each app (no network); a few tests run the real Blender:

```sh
node --test plugins/output-engine/test/*.test.mjs
```

The repo's `npm test` covers only `test/*.test.js` and does not run these.
Real-Blender tests skip without Blender, and `OE_SKIP_BLENDER=1` skips them (without starting Blender) where Blender
is installed. The MPFB ones also skip unless `previs.mjs status` reports `ready` (`OE_BLENDER_PROFILE` picks the
profile).

## Package and install

```sh
cd plugins/output-engine && zip -r /tmp/output-engine.plugin . -x "*.DS_Store" "test/*" "scripts/*"
```

- Claude Cowork: add `/tmp/output-engine.plugin` as a plugin (upload the file in Cowork's plugin
  settings, or drop it into a Cowork chat and accept the install).
- Claude Code, for testing: `claude --plugin-dir plugins/output-engine`.

Validate with `claude plugin validate plugins/output-engine/.claude-plugin/plugin.json`.
