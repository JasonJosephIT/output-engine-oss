---
name: quick-generate
description: This skill should be used for a quick, one-off image or video — "make me an image of …", "quick image", "generate a picture", "make a quick clip", "animate this", "turn this into a video", "quick gen", or when the user drops images, a video or a text idea into the chat and wants something generated from it. It gathers the context already in the chat (text, images, videos), writes one perfected prompt, shows it with the engine and the cost, and only when the user says go sends it to the active generation engine (OpenRouter or Higgsfield: OpenRouter by default, or the one set in engine.json `quick_engine`) with scripts/quick.mjs, behind the spend gate. Files land in generated/quick/ with a provenance sidecar. Chains and batches go through comfy-bridge; a final-quality clip for a campaign goes through higgsfield-bridge.
---

# Quick generate

One image or one clip, fast, from what is already in the chat. The work is the prompt: gather, perfect,
show, then send only when the user says so.

Call `scripts/quick.mjs` (relative to this skill) from the project directory, or from wherever the user is
working; outside a project folder files land in `./generated/quick/`. Never hand-write HTTP.

```sh
node "<skill-dir>/scripts/quick.mjs" engine [--set openrouter|higgsfield]
node "<skill-dir>/scripts/quick.mjs" cost --kind image|video [--duration 5] [--engine <name>] [--model <id>] [--variant <v>]
node "<skill-dir>/scripts/quick.mjs" run  --kind image|video --prompt "<text>" [--image <path>]... [--video <path>] \
  [--video-at last|first|<s>] [--last-image <path>] [--aspect 16:9] [--duration 5] [--engine <name>] [--model <id>] [--variant <v>] [--slug <name>] [--record <path>]
node "<skill-dir>/scripts/quick.mjs" resume [<id>]
```

`--variant` is for Higgsfield images only, passed to the CLI as is (e.g. `flux_2`: `pro` 1 credit, `flex` 3, `max` 4).

## 1. Gather the context

The valid inputs are **text, images and videos**. Collect them from the conversation before asking anything:

- **Text:** the idea, subject, action, mood, where it will be used (feed post, story, hero, ad, storyboard),
  must-haves and must-nots, any copy that has to appear in the image.
- **Images:** files the user attached or named. Decide each one's role and say it: identity (keep this face
  or product), composition (keep this layout), style (match this look), or first/last frame of a clip.
- **Videos:** extract 3–4 frames to a temp folder (`ffmpeg -i <video> -vf fps=1 -frames:v 4 $TMPDIR/v-%d.png`)
  and look at them to describe the subject, look and motion. Pass the video itself as `--video` when a frame of
  it should be an input: its last frame by default (to continue the shot), or `--video-at first|<seconds>`.
- **Project context, when in a project folder:** the cited sheets' Locked descriptors word for word, the
  approved `art` record's style prefix, and the brand kit's `DESIGN.md` colours and type. Use them; don't
  paraphrase them.

Ask at most one short round of questions, and only for gaps that would change the result (for example the
aspect ratio when the placement is unknown, or which of two people is the subject). Default the rest and say
what you defaulted.

## 2. Perfect the prompt

Write one prompt using `references/prompting.md`: the image or video structure, the reference roles in order
("image 1 = …"), and the model's known faults. Then show the user, in one block:

- the final prompt, exactly as it will be sent;
- the inputs in order with their roles;
- kind, aspect, duration (video), engine and model;
- the cost from `quick.mjs cost` (and for higgsfield, its credits).

**Do not generate yet.** Wait until the user says go ("go", "send it", "generate", "run it", or names an
engine). If they change anything, update the block and show it again.

## 3. Send it to the active engine

Run `quick.mjs engine` to see which engine is active right now and where that came from (flag,
`engine.json` `quick_engine`, or the default). When the user names an engine for this one run, pass
`--engine`; when they say to switch the default, run `engine --set <name>` (it writes `engine.json`).

| Engine | Image | Video | Notes |
|---|---|---|---|
| `openrouter` (default) | Nano Banana Pro `google/gemini-3-pro-image`, ~$0.14 (reserves $0.16) | Kling 3.0 Std `kwaivgi/kling-v3.0-std`, 720p, 3–15 s, ~$0.42 per 5 s | Images go up as base64 data URLs. Kling takes one start frame (image 1) and an optional `--last-image`; extra images are not sent and come back as a warning |
| `higgsfield` | Nano Banana Pro `nano_banana_pro`, 2 credits (~$0.19) | Kling 4.0, 1080p, 3–30 s, ~$1.54 per 5 s | Uses the logged-in `higgsfield` CLI and subscription credits (`higgsfield_usd_per_credit`, default $0.095). Image refs are uploaded only on `run`, never for a quote. Clips run the higgsfield-bridge script (exact frame size) and need a start image or `--video`. Exit 2: tell the user to run `higgsfield auth login` |

`engine.json` can also set `quick_image_model` and `quick_video_model` for OpenRouter, and
`quick_higgsfield_image_model` (any `higgsfield model list --image` job type, e.g. `gpt_image_2_5` for text-heavy images); a model without a
known price needs `--estimate <usd>`. An estimate can raise the reserved price, never lower it; a model without a
known price is held at least at the dearest known one of its kind.

`run` reserves the estimate on the spend gate first: the engine job's ledger inside a job, else the
project's `spend.jsonl` (cap in `spend.json`, default $10). Exit 4 means the gate refused: report what is
left and ask; never retry around it. It then settles at the reported cost (OpenRouter) or the quote (Higgsfield),
or $0 if the call was refused or the job failed. Exit 2 means the engine is unreachable; exit 1 is any other failure (a missing
key, a refusal from the model): report the one-line reason and don't retry blindly.

**Never re-run a call that may be paid for.** A clip (and a Higgsfield image) stays on record in `generated/pending/`
until its file lands. If a run failed after the submit or was killed, `resume` lists such jobs and `resume <id>`
collects one and pays nothing. An OpenRouter image has no job to collect: if the message says OpenRouter may have
taken it, check openrouter.ai/activity before running it again. A Higgsfield clip is collected with the
higgsfield-bridge script's own `resume`.

**On the user's Google plan instead?** If they'd rather run it in Google Flow (Nano Banana 2 at 0 credits,
Nano Banana Pro, Veo 3.1), hand off to the `flow-bridge` skill: same prompt, run by hand, ingested with a sidecar.

**Blockers first.** No real person's likeness while likeness consent is a blocker on a sheet, and no
references uploaded while upload permission is TBD, without the user's say-so.

## 4. Show and iterate

Show the file to the user (open the image; for a clip, send the file). Give the cost and the sidecar path.
If they want changes, edit the prompt (keep what worked, change one thing), show it, and wait for go again.
Every file is a candidate, never an approved deliverable. Never publish, deliver or delete. Never print,
cat or echo a key.
