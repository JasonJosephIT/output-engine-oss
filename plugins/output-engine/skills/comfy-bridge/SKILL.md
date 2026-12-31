---
name: comfy-bridge
description: This skill should be used for image and video generation in an Output Engine project folder or engine job — "generate a still", "make the storyboard frames", "animate this frame", "upscale this", "make the ad in every size", "reframe to vertical", "make icons", "run a Comfy workflow" — and whenever the generative stage runs with tools. A lone Nano Banana Pro still or Kling clip is a one-shot and goes through quick-generate on OpenRouter instead; a final-quality clip goes through higgsfield-bridge (Kling 4.0). It runs the plugin's Comfy Cloud workflows (Nano Banana Pro, Kling 3.0, Recraft, and open models) through scripts/comfy.mjs, behind the spend gate; every file lands in generated/comfy/ with a provenance sidecar.
---

# Comfy bridge

Since 2026-10-21 image and video generation runs on Comfy Cloud, except one-shots.

**Final clips go to Higgsfield.** A finished, final-quality clip (1080p, or longer than 15 s) goes
through the higgsfield-bridge skill (Kling 4.0) since 2026-10-30; `i2v-kling` here stays for drafts
and chains.

**One-shots stay on OpenRouter.** A single Nano Banana Pro still or a single Kling clip, asked for
on its own, goes through the quick-generate skill (OpenRouter), not here. Use Comfy when the call
is part of a chain (still → upscale, frame → clip → reframe), a batch, or needs an open model,
Recraft, recompose or reframe. The `still-nano-banana-pro` and `i2v-kling` workflows are for those
chains, not for a lone still or clip.

Call `scripts/comfy.mjs` (relative to this skill) from the project directory or the job's run folder;
never hand-write HTTP. It prints JSON. Inside an engine job on the Mac the engine runs each workflow
with its own key; in a project folder it needs `COMFY_CLOUD_API_KEY` in the keys file (a paid Comfy
Cloud plan). If it says the key is missing, tell the user and stop.

```sh
node "<skill-dir>/scripts/comfy.mjs" workflows
node "<skill-dir>/scripts/comfy.mjs" run <workflow> --inputs '<json>' [--images '<json>'] --estimate <usd> \
  [--slug <what-it-is>] [--out <dir>] [--record <record path>]
node "<skill-dir>/scripts/comfy.mjs" resume [<job id>] [--slug <what-it-is>] [--out <dir>] [--record <record path>]
```

## 1. Pick a workflow

Run `workflows`. Each entry gives `slug`, `inputs` (the names `--inputs` and `--images` take),
`partner` (it calls a paid model such as Nano Banana Pro or Kling), `min_usd` (the least a run
reserves with its default inputs) and `notes` (what it does and its cost). The usual ones:

| Job | Workflow |
|---|---|
| Still, storyboard frame, look reference, hero, in a chain or batch | `still-nano-banana-pro` (image 1 = previs frame, images 2–3 = refs) |
| Character sheet (face, front, rear) from an approved face lock | `character-sheet-nbp` |
| Image-to-video from a storyboard frame, in a chain or batch | `i2v-kling` (5 s 720p default) |
| 10–15 s multi-shot clip | `video-multishot-kling` |
| One design in another aspect ratio | `ad-recompose` |
| 16:9 video to 9:16 or 1:1 | `video-reframe-kling` |
| Upscale a final still | `upscale-seedvr2` |
| Icons | `brand-icons-grid`, `icon-vector-recraft` |
| Cheap drafts (open models) | `previs-depth-zimage`, `storyboard-qwen-edit`, `i2v-wan22` |

Tell the user which workflow you picked and why. If nothing fits, say what is missing and stop.

## 2. Build the inputs

- `--inputs` is a JSON object keyed by the workflow's input names (`prompt`, `seed`, `aspect`, ...).
- `--images` maps image or video inputs to paths inside the project (`{"image": "generated/previs/s1/beauty.png"}`).
- **Consistency.** Build prompts from the cited sheets' Locked descriptors word for word, plus the
  approved style prefix. With an approved lit previs frame, use it as image 1 and say "keep image 1's
  composition exactly"; leave hero images out of per-shot calls.
- **Video prompts** (`i2v-kling`, `video-multishot-kling`, `i2v-wan22`) follow the Video section of
  the quick-generate skill's `references/prompting.md`: about 250 words for Kling, 120 for Wan.
- **Character sheets** (`character-sheet-nbp`) come from the character-creation skill's station 3.
- **Blockers first.** No real person's likeness while likeness consent is a blocker; no references
  sent while upload permission is TBD without the user's say-so.
- **Estimate.** `--estimate` is required: take it from the workflow's notes (e.g. $0.16 a Nano Banana
  Pro still, $0.42 a 5 s Kling clip). It can't go under the workflow's own price for these inputs
  (length, resolution, audio): a lower number is raised to that price, so `--estimate 0` buys nothing. Partner
  workflows are charged the reserved amount, so don't pad it. Open-model workflows settle at GPU time, so use the top of their range.

## 3. Run

The script reserves the estimate, or the workflow's price when that is more, on the spend gate before anything is sent: the engine job's ledger
inside a job, else the project's `spend.jsonl` (cap in `spend.json`, default $10). Exit 4 means the
gate refused: report the remaining budget and ask the user, never retry around it. State the
workflow, count and total before batches or anything over the approved record's cost cap.

`--slug` names the file (`generated/comfy/<YYYYMMDD-HHMMSS>-<slug>.<ext>`); `--out items` puts it in
an engine run's return package instead; `--record` goes into the sidecar's `engine_record`. Each file
gets `<file>.json`: `{tool: "comfy-cloud", model: <workflow>, prompt, inputs, created, cost_if_known, engine_record}`.
Exit 1 is a failed job: report Comfy's error, do not retry blindly.

**Never re-run a job that may be paid for.** From its submit until its files land, a job is on record in
`generated/pending/` (inside an engine job, in the run's folder). If a run fails with "It is paid for", or was
killed or timed out, run `resume` to list such jobs, then `resume <job id>`: it collects the files and pays
nothing. If the message says Comfy may have taken the job but gives no id, check cloud.comfy.org first.

## 4. Report

List each file with its sidecar and show images to the user. Every generated file is a candidate,
never an approved deliverable. When a stage runs "with tools", record each run as a confirmed event
with its file path and cost in the handoff's Work completed section. Never publish, deliver or delete.
Never print, cat or echo a key.
