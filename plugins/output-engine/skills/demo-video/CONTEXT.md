# demo-video — pipeline contract

One run builds one screen-reveal demo video (format: [_shared/format-grammar.md](_shared/format-grammar.md))
inside an Output Engine org and project.

## What a run reads

- **Working (this run):** the user's idea or line; `<project>/brief.md` and `<project>/campaign-guide.md`
  when they exist; approved ads/social rows for copy and claims; `<project>/uploads/` and `<project>/generated/`.
- **Reference (every run):** [_shared/format-grammar.md](_shared/format-grammar.md),
  [_shared/production-rules.md](_shared/production-rules.md), [_shared/review-checklist.md](_shared/review-checklist.md),
  and [_shared/org-profiles/](_shared/org-profiles/) `<org>` when one exists.
- **Brand:** `<org>/brand-kit/DESIGN.md`, `<org>/brand-kit/brand-files.json`, the logos and photos beside it;
  `<org>/cast/` for locked characters.

## Where a run writes

`<project>/generated/demo-video/<slug>/`, one folder per stage, named like the numbered folders here:

    01_concept/output/      concept.md, concept.json
    02_scene_plate/output/  plate.png, scene.json, quad-overlay.png
    03_screen_film/output/  screen-film.html, film.json, screen-film.mp4, stills/
    04_hook/output/         hook.mp4, hook.json
    05_assembly/output/     master.mp4, poster.jpg, share-copy.txt, master.json
    06_review/              check.md
    <stage>/check.md        written by every stage beside its output

Pick `<slug>` from the subject (for example `front-desk-reveal`). Never overwrite an older run;
a redo is a new slug.

## Defaults

- 9:16, 1080x1920, 30 fps. Length 18-32 s (default 24 s).
- Hook 2-4 s. Screen beats 2-3 s each, 5-8 beats. The plate runs from the hook's end to the end of the video.
- The on-screen film is HTML built from real brand tokens, assets and copy, captured frame by frame
  (`_tools/frames.mjs`). The plate is a still photo or one generated still (camera drift is added in the composite).
  Paid generation is optional (plate still, hook clip only); never for the logo or the UI.

## Stages

| # | Stage | Writes | Tool check | Gate |
|---|---|---|---|---|
| 1 | 01_concept | concept.md, concept.json | `node _tools/check.mjs concept <out>` | human approves concept and estimate before any spend |
| 2 | 02_scene_plate | plate.png, scene.json, quad-overlay.png | `node _tools/check.mjs scene <out>` | human approves the plate |
| 3 | 03_screen_film | screen-film.html, film.json, screen-film.mp4, stills/ | `node _tools/check.mjs film <out>` | human approves the film stills |
| 4 | 04_hook | hook.mp4, hook.json | `node _tools/check.mjs hook <out>` | human approves the hook |
| 5 | 05_assembly | master.mp4, poster.jpg, share-copy.txt, master.json | `node _tools/check.mjs master <out>` | none |
| 6 | 06_review | 06_review/check.md | `node _tools/check.mjs run <slug-dir>` | final human approval; nothing is published here |

The stage checks find the concept at `<slug>/01_concept/output/concept.json` on their own; pass
`--concept <path>` only to override.

Every stage writes `check.md` beside its output: first line `pass`, or `fail: <one line>`; then the
tool's JSON and the evidence (what was looked at, findings). A failed stage does not hand off: fix and
re-check, or stop and say why.

## Stop rules

- No paid call before the user approves the concept's `paid_calls_estimate_usd` and the exact prompt
  and inputs (_shared/production-rules.md).
- Missing likeness consent, a blocked brand file, or unclear audio rights is a blocker: stop and name it.
- Never publish, deliver or delete. A run ends at 06_review with a candidate master and a delivery note.
