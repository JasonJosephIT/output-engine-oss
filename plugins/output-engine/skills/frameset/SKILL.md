---
name: frameset
description: This skill should be used when the user wants a shot built from a real reference frame — "make a frameset", "use this film still as the composition", "take the camera angle from this ad", "ref to look to final", "depth map from this reference", "run the chain on this shot", "try the look with Soul / FLUX / GPT Image", or names a FrameThrower frame, a commercial shot or a Foreplay ad frame as the base for a shot in an Output Engine project. It turns one real frame into a depth map (or line-art) on the user's own machine, has a cinematic model make the look from that structure, then has Nano Banana Pro make the final with the campaign's locked character and product refs. The reference frame's pixels never go to a generation model. scripts/frameset.mjs keeps the folder and the frameset.json record; generation runs through quick-generate behind the spend gate.
---

# Frameset: ref → structure → look → final

One frameset is one shot built from one real frame. The real frame lends its camera: angle, framing, where
things sit near and far. Nothing else of it reaches the result.

| Step | File | Made by |
|---|---|---|
| 1 Ref | `1-ref.*` | a real frame: FrameThrower film frame or commercial shot, a Foreplay ad frame cut with ffmpeg, any still |
| 2 Structure | `2-depth.png` (+ 16-bit `2-depth16.png`) or `2-lineart.png` | `frameset.mjs depth` (our model, local) or `lineart` |
| 3 Look | `3-look-N-*.png` | a cinematic model through quick-generate, from the structure and a text prompt |
| 4 Final | `4-final-N-*.png` | Nano Banana Pro through quick-generate, with the locked refs |

Call `scripts/frameset.mjs` (relative to this skill) from the project folder. It prints JSON, makes no
network calls, and exits 1 with a one-line reason.

```sh
node "<skill-dir>/scripts/frameset.mjs" init --shot S03 --ref <image> [--source "<film or spot, shot n>"] [--url <link>] [--tags '<json>']
node "<skill-dir>/scripts/frameset.mjs" depth <dir> [--model small|large]
node "<skill-dir>/scripts/frameset.mjs" lineart <dir>
node "<skill-dir>/scripts/frameset.mjs" add <dir> --step look|final --file generated/quick/<file>.png [--variant soul] [--inputs "2-depth.png,woman.png"]
node "<skill-dir>/scripts/frameset.mjs" status <dir>
node "<skill-dir>/scripts/frameset.mjs" depth-setup [--large]
```

## 1. Ref

`init` copies the frame into `generated/frameset/<shot>-<slug>-<stamp>/` and starts `frameset.json` with its
hash, source line, link and tags (FrameThrower gives shot size, angle, camera move, lighting). Strip
FrameThrower captions of zero-width characters before quoting them; they carry a watermark.

Match the aspect ratio first: a 2.39:1 film frame for a 16:9 shot gets centre-cropped
(`ffmpeg -i in -vf "crop=ih*16/9:ih" out.png`) before `init`, so the structure and the output agree.

**Rights.** A ref is someone else's frame. Never attach `1-ref.*` to a generation call; attach the structure.
`add` refuses an image whose sidecar lists the ref file as an input.

## 2. Structure

`depth` runs Depth Anything V2 **Small** (Apache-2.0, fine for commercial work) as ONNX on the GPU through
DirectML on Windows, else the CPU: about 2–6 s a frame. It resizes the short side to 518 px and snaps depth
edges to the photo with a guided filter. Near = bright. In tests it matched FrameThrower's own depth maps at
0.995 with sharper edges; larger input sizes gave no gain. `--model large` is sharper but CC-BY-NC-4.0:
comparisons only, never a deliverable.

If `depth` says it is not set up, run `depth-setup` and do the steps it prints once (a venv in
`~/.output-engine/depth` and a 99 MB model). `lineart` (ffmpeg edges) is the fallback; it carries any
lettering in the frame into the structure, so prompts must say "no text, no logos".

## 3. Look

Write the prompt from the shot (script, camera record, style prefix) with `quick-generate/references/prompting.md`.
Show it with the cost and wait for go, as quick-generate does. Open a depth prompt with:

> Image 1 is a depth map (near = bright, far = dark). Use it for composition only: keep the camera position,
> framing and the exact place, size and distance of every near and far shape. Do not copy its grey look.

| Look model | quick-generate flags | Reads the structure? | Cost |
|---|---|---|---|
| GPT Image | `--model openai/gpt-5.4-image-2 --estimate 0.30 --image 2-depth.png` | yes | ~$0.15 |
| Higgsfield Soul Cinematic | `--engine higgsfield --model soul_cinematic` (no `--image`) | **no**: Higgsfield drops the prompt when an image is attached, so describe the framing in words | 0.12 credits |
| Higgsfield FLUX.2 | `--engine higgsfield --model flux_2 --variant max --image 2-depth.png` (`pro`, `flex` also) | expected yes, untested | max 4 credits (~$0.38), flex 3, pro 1 (1k) |

FLUX is on Higgsfield only: OpenRouter has no FLUX image model (checked 2026-12-03; its image models are
Gemini and OpenAI). Prefer FLUX.2 `max`, else `pro`; there is no `dev` variant. Quote first with
`quick.mjs cost --kind image --engine higgsfield --model flux_2 --variant max`. A Starter plan past its trial
returns `grace_daily_limit_reached` on every model: stop and tell the user; don't retry in a loop.

Then `add <dir> --step look --file <generated file>`. Make two looks when the user is choosing a model.

## 4. Final

Nano Banana Pro (quick-generate's default image model, ~$0.14). Two ways, and the user picks:

- **Locked to the ref:** inputs `2-depth.png` (composition), the look (light, grade, set), then the locked
  character and product refs. Holds the ref's camera; can flatten a look that drifted from it.
- **Character only:** inputs the look, then the character ref. "Keep image 1 exactly; only make the person
  match image 2." Keeps the look's own composition and feel; use it when the look is already right.

Cite the sheets' Locked descriptors word for word, and respect their blockers (no likeness while consent is a
blocker). Then `add <dir> --step final --file <generated file> --variant locked|character-only`.

## 5. Show

`status` gives the files, the models and the spend. Show ref, structure, look and final side by side with each
prompt and cost. Every look and final is a candidate, never approved; the human picks.
