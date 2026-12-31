---
name: nodetool-bridge
description: This skill should be used when the user asks to "make a voiceover", "generate speech", "generate music", "run a NodeTool workflow", or "composite the product render", in an Output Engine project folder. It drives the local NodeTool app through its REST API with scripts/nodetool.mjs; every file lands in generated/nodetool/ with a provenance sidecar. A single image or clip asked for on its own goes through quick-generate (OpenRouter) since 2026-11-01; final-quality clips go through higgsfield-bridge (Kling 4.0). Chained, batched or open-model image and video work goes through the comfy-bridge skill instead, since 2026-10-21.
---

# NodeTool bridge

Generate media through the local NodeTool server. Call `scripts/nodetool.mjs` (relative to this
skill) from the project directory; never hand-write HTTP. It reads `nodetool_url` from
`engine.json` (default `http://127.0.0.1:7777`), prints JSON, and exits 2 with a one-line reason
when NodeTool is not reachable. If `engine.json` is missing, tell the user to run the setup first
("set up the output engine") and stop.

```sh
node "<skill-dir>/scripts/nodetool.mjs" health
node "<skill-dir>/scripts/nodetool.mjs" workflows | workflow <id> [--full] | examples
node "<skill-dir>/scripts/nodetool.mjs" import-example <package> <name>
node "<skill-dir>/scripts/nodetool.mjs" run <id> --params <json-file> --slug <slug> [--out <dir>] [--record <path>] [--timeout <s>]
```

## 1. Check NodeTool

Run `health`. On exit 2, tell the user to open NodeTool (`open -a Nodetool`), or run
`nodetool serve` if the CLI is installed, and stop. `ok: false` means NodeTool answered but is not
ready; say so and retry once after the user confirms it has finished starting.

## 2. Pick a workflow

1. Reuse an id from `engine.json` `nodetool_workflows` (name → id) when one fits the job.
2. Else look in `workflows` for a saved workflow that fits.
3. Else find a template in `examples` and run `import-example <package_name> <name>`. It creates a
   runnable copy and records its id in `engine.json`; running it again reuses that copy.

`references/workflows.md` says what to look for per modality (image, image-to-video, speech with
ElevenLabs, music). Tell the user which workflow you picked and why. If nothing fits, say what is
missing and stop; do not build a graph by hand.

## 3. Build the params

Run `workflow <id>`: each entry in `inputs` is a param (its `name`) with its node type and default.
Write a JSON object keyed by those names to a temp file outside the project (e.g. `$TMPDIR`).

- **Consistency.** Build the prompt from the cited sheets' Locked descriptors, word for word (a
  state variant's own descriptors when a variant is asked for), plus the style prefix from the
  approved `art` record if there is one. Pass the sheets' `refs/` images as image inputs where the
  workflow takes them (`{"type": "image", "uri": "file:///<absolute path>"}`).
- **Blockers first.** Do not generate a real person's likeness while likeness consent is a blocker
  on the sheet, and do not send references to a generator while upload permission is TBD without
  the user's say-so.
- **Cost.** State the model and count before long videos, batches, or anything over the cost cap
  of the approved `generative` record; ask before going over it.

## 4. Run

```sh
node "<skill-dir>/scripts/nodetool.mjs" run <id> --params "$TMPDIR/params.json" --slug <what-it-is> --record records/11-generative.v1.md
```

- `--slug` names the file (`generated/nodetool/<YYYYMMDD-HHMMSS>-<slug>.<ext>`).
- `--record` is the record or sheet the file serves; it goes into the sidecar's `engine_record`.
- `--out characters/<slug>/refs` (or an asset or setting `refs/`) writes reference images straight
  into a sheet.

The run waits for the job to finish (default timeout 1800 s). Asset outputs are downloaded, text
outputs are written as `.txt`, and each file gets `<file>.json`:
`{tool, model, prompt, inputs, created, source_ids, cost_if_known, engine_record}`. Other values
come back under `values`. Exit 1 with `error` means the job failed: report NodeTool's error (a
missing provider key is fixed in NodeTool's Settings), do not retry blindly.

## Composite a product render

When a still used a product render as image 1, put the rendered product back over the generated
scene so the label is exact (needs ffmpeg):

```sh
node "<skill-dir>/scripts/composite.mjs" --scene <generated.png> --product <render frame.png> --shadow <shadow pass.png> \
  [--x <px> --y <px>] [--scale 1] [--shadow-opacity 0.6] --out generated/nodetool/<slug>-composite.png
```

- `--product` is a render's `frames/frame_NNNN.png` (16-bit RGBA) and `--shadow` the same frame
  from `shadow/`; they are scaled together by `--scale`.
- `--x --y` is where the product frame's bottom centre lands in the scene; without them it stands
  centre-bottom on the floor line (85% down). A negative value (product partly off the edge) needs
  the `=` form: `--x=-5`.
- `--out` must be a `.png`; file names are taken literally (a `%` or a leading `-` is fine).
- The out file gets a sidecar listing scene, product and shadow as `inputs`, and the placement.

## 5. Report

List each file with its sidecar and show images to the user. Every generated file is a candidate,
never an approved deliverable. When a stage runs "with tools", record each run as a confirmed event
with its file path in the handoff's Work completed section. Never publish, deliver or delete.

## CLI and keys

- The `nodetool` CLI is optional. Use it only if `command -v nodetool` succeeds; never install it
  without asking. Its one-shot path is for images only:
  `nodetool generate <provider> <model> "<prompt>" -o <file>`, then write the sidecar yourself
  with the same fields. `nodetool models list --kind image|video|tts` lists models.
- Provider keys (OpenRouter, ElevenLabs, fal, …) live in NodeTool's Settings, not in the project.
  Only when the user asks, store one from the keys file, piping it on stdin so it is never echoed:
  `set -a; . ~/.config/output-engine/keys.env; set +a; printf %s "$ELEVENLABS_API_KEY" | nodetool secrets store ELEVENLABS_API_KEY`.
  Never print, cat or echo a key.
