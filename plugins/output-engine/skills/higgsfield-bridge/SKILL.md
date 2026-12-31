---
name: higgsfield-bridge
description: This skill should be used for final-quality video clips in an Output Engine project folder — "make the final clip", "animate this frame for the final cut", "render the shot in 1080p", "make a 10 s clip", or when an approved generative record asks for finished clips. It runs Kling 4.0 on Higgsfield (1080p, up to 30 s, image-to-video or reference-to-video) through the logged-in higgsfield CLI with scripts/higgsfield.mjs, behind the spend gate; every clip lands in generated/higgsfield/ at an exact frame size with a provenance sidecar. Drafts, chains and reframes stay on comfy-bridge; a quick 720p one-shot goes through quick-generate.
---

# Higgsfield bridge

Since 2026-10-30, final clips are made with **Kling 4.0 on Higgsfield**. A pilot on three test shots
found it followed prompts
better than Kling 3.0 Std. It also gives 1080p, which Kling 3.0 Pro on OpenRouter (720p only) does not.

Call `scripts/higgsfield.mjs` (relative to this skill) from the project directory. Never call the
`higgsfield` CLI by hand for a deliverable: the script adds the spend gate, the size fix and the sidecar.

```sh
node "<skill-dir>/scripts/higgsfield.mjs" cost --image <frame> --prompt "<text>" [--duration 5] [--aspect 16:9] [--resolution 1080p] [--ref <path>]...
node "<skill-dir>/scripts/higgsfield.mjs" run  --image <frame> --prompt "<text>" [same options] [--slug <what-it-is>] [--out <dir>] [--record <record path>]
```

## 1. Check the CLI

The script uses the `higgsfield` CLI's own login and spends the account's subscription credits. It
does not use an API key. Exit 2 means the CLI is missing or not logged in: tell the user to run
`higgsfield auth login`, then stop. A plan refusal ("Pro or Ultimate plan required") is passed through
as-is: report it and do not switch models on your own.

## 2. Build the clip

- `--image` is the storyboard frame. It becomes the clip's exact first frame.
- `--ref` (repeatable, up to 8) switches to reference-to-video. In the pilot it zoomed and gave an
  awkward hand on a product shot, so use it only to hold a face or product across shots, and say so.
- `--duration` takes 3–30 s. `--aspect` takes 16:9, 9:16 or 1:1. `--resolution` takes 1080p (the
  default) or 720p.
- **Prompt.** Follow the Video section of the quick-generate skill's `references/prompting.md`
  (start, geometry, lens in degrees, one camera register, timed beats, physics, acting, locks;
  about 250 words). Build the prompt from the cited sheets' Locked descriptors, word for word.
- **Blockers first.** Do not animate a real person's likeness while likeness consent is a blocker,
  and do not upload references while upload permission is TBD without the user's say-so.

## 3. Cost, then run

Run `cost` first and tell the user the credits and the dollar figure. For example, a 5 s 1080p clip is
16.25 credits, about $1.54 at the default $0.095 a credit (Starter: $19 for 200 credits). Set
`higgsfield_usd_per_credit` in `engine.json` if the plan differs. Ask before a batch, or before
anything over the cost cap of the approved `generative` record.

`run` reserves that dollar figure on the spend gate. That is the job's ledger (`OE_SPEND_LEDGER`)
inside an engine job, or else the project's `spend.jsonl` (cap in `spend.json`, default $10). Exit 4
means the gate refused: ask the user to raise the cap, and do not retry. The script then:

1. Waits for the clip (up to 30 minutes).
2. Settles the cost: at the quote if the job finished or may still finish, or at $0 if it was refused, failed or
   was flagged (Higgsfield refunds those).
3. Scales the clip to the exact frame size (Kling 4.0 returns 1924×1076, for example).
4. Writes `generated/higgsfield/<stamp>-<slug>.mp4` with a sidecar holding the job id and credits.

**Never re-run a clip that may be paid for.** It stays on record in `generated/pending/` until its file lands. If a
run timed out, lost its connection, was killed, or failed after the clip finished (no ffmpeg, a failed download):

```sh
node "<skill-dir>/scripts/higgsfield.mjs" resume          # lists the clips still to collect
node "<skill-dir>/scripts/higgsfield.mjs" resume <id>     # collects one; pays nothing
```

The job is found by its prompt in the account's own list. If `resume` says it can't tell which job it is, look in
`higgsfield generate list` before running it again.

## 4. Report

Show each file with its sidecar, its credits and its cost. Every clip is a candidate, never an
approved deliverable. Never publish, deliver or delete.
