---
name: engine-setup
description: This skill should be used when the user asks to "set up the output engine", "start a campaign here", "new ad project", "scaffold an output engine project", or "check if the output engine is ready". It creates the Output Engine project folder (engine.json, brief.md and the shared sub-folders) in the current project and reports whether keys, NodeTool, Open Design and MiroFish are ready.
---

# Engine setup

Create the Output Engine project folder in the current project directory, write `brief.md`, then
report readiness. Every other Output Engine skill reads this folder, so follow the layout exactly.

## 1. Get the campaign name and brief

Ask the user for anything not already given in the conversation:

- the campaign name (required; it becomes the slug);
- the brief content: client, deliverables, due date, objective, audience, proposition, mandatory
  elements, budget and schedule signals, approvers.

Infer nothing about the client. Anything the user does not supply is written as `TBD`. Do not ask
for every field one by one; ask once for what is missing and accept "TBD" or "don't know".

## 2. Scaffold

Run, from the project directory (quote the name):

```sh
sh "<skill-dir>/scripts/scaffold.sh" . "<campaign name>"
```

`<skill-dir>` is this skill's directory. The script:

- stops with `ALREADY SET UP` and exit code 3 if `engine.json` or `brief.md` exists. In that case
  write nothing, tell the user which of the two exist (and which folders are present), and stop.
  Skip to step 4 only if the user asks for a readiness check.
- otherwise creates `records/ characters/ assets/ settings/ uploads/ generated/ stress-tests/`,
  each with a `.gitkeep`, and `engine.json`:

```json
{"name": "Spring Launch", "slug": "spring-launch", "created": "2026-09-25T10:00:00Z",
 "nodetool_url": "http://127.0.0.1:7777", "open_design_daemon": "",
 "mirofish_url": "http://127.0.0.1:5001", "keys_file": "~/.config/output-engine/keys.env"}
```

`open_design_daemon` stays empty unless the user runs Open Design's daemon at a fixed URL: the app's
own daemon listens on a random port, which `open-design-bridge` finds by itself.

Never overwrite an existing `engine.json` or `brief.md`, including by hand.

## 3. Write brief.md

Fill `templates/brief.md` with what the user gave and write it to `./brief.md`. Keep the user's
wording; do not embellish or add claims, statistics or client facts. Replace every `{{…}}` left
unanswered with `TBD`. Frontmatter fields: `title`, `client`, `deliverables`, `due`.

Uploads: tell the user to drop reference material (brand guides, product shots, prior scripts) into
`uploads/`.

## 4. Readiness check

Run:

```sh
sh "<skill-dir>/scripts/check.sh" .
```

It prints a Markdown table: whether `~/.config/output-engine/keys.env` exists and is mode 600, which
of `OPENROUTER_API_KEY`, `ELEVENLABS_API_KEY`, `HIVE_API_KEY`, `TYPESAFE_API_KEY`, `COMFY_CLOUD_API_KEY` are set, whether
NodeTool answers on `nodetool_url` (`/health`), whether an Open Design daemon answers (found by
`opendesign.mjs health`), and whether
MiroFish answers on `mirofish_url` (`/health`). Any HTTP answer counts as up. It never prints a key
value. Never print, cat, or echo the keys file yourself.

Show the table to the user, then say what each missing item disables:

| Missing | Disables |
|---|---|
| keys.env, or not mode 600 | Every skill that calls an outside service; fix with `chmod 600 ~/.config/output-engine/keys.env` |
| `COMFY_CLOUD_API_KEY` | every image and video job: the engine runs them on Comfy Cloud (needs a paid plan) |
| `TYPESAFE_API_KEY` | `idea-stress-test` phase 1 scoring (the idea can still go to phase 2 unscored) |
| `OPENROUTER_API_KEY` | nothing directly; it is used inside MiroFish's own `.env` and NodeTool's settings |
| `ELEVENLABS_API_KEY` | nothing directly; speech runs through NodeTool, which holds its own copy in its settings |
| `HIVE_API_KEY` | nothing in this plugin (media detection is in OutPut) |
| NodeTool down | `nodetool-bridge`, and with it reference images in `character-creation` and `asset-and-setting-creation` and `engine-stage` runs of `generative`/`post` with tools |
| Open Design down | `open-design-bridge`, until it opens the app in the background itself (`opendesign.mjs start`) |
| MiroFish down | `idea-stress-test` phase 2; the manual mirofish.my fallback still works (setup in `idea-stress-test/references/mirofish-setup.md`) |

`engine-setup`, `engine-stage` without tools, and writing character, asset and setting sheets work
with none of the above.

## 5. Finish

Tell the user the folder is ready and that the next step is "run the input stage" (the
`engine-stage` skill).
