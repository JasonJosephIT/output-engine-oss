# 02_scene_plate — the device shot

Produces the physical scene the film plays in: a device (laptop default) in a real room, straight-on,
with measured screen corners and a camera-drift spec.

## Reads

- `<run>/01_concept/output/concept.json` (`plate`, `format`, `hook.end`, `duration_s`).
- `_shared/format-grammar.md`, `_shared/production-rules.md`; [_templates/scene.json](../_templates/scene.json);
  [_templates/quad-overlay.html](../_templates/quad-overlay.html).
- Org brand photos (`<org>/brand-kit/photos/`, `brand-files.json`) and `<project>/uploads/`.

## Does

1. Source the plate still, in this order:
   - **photo**: an owned, rights-cleared photo showing a device in a room (brand-files.json must
     allow it); or
   - **existing**: a frame already in `<project>/generated/` or `<project>/uploads/`; or
   - **generated**: one still through `quick-generate` (the "go" comes from the approved concept):
     house still direction, two-pass pipeline, scene as a warm dim room with a straight-on open
     laptop on a book and a desk mat, glass and lamp glow; the laptop screen is dark and blank; no
     text, no logos, no brand names in the prompt, colour words only
     (_shared/production-rules.md).
2. Record the plate at the concept format (e.g. 1080x1920).
3. Measure the screen's four corners in plate pixels, clockwise from the top-left:
   `[[x,y],[x,y],[x,y],[x,y]]` = TL, TR, BR, BL. The screen must face the camera as a near-rectangle
   (no heavy skew, landscape, area >= 4% of the plate).
4. Camera: `none`, or `push` / `pan` with `start_scale`, `end_scale` (<= 1.03, i.e. <= 3% drift),
   `start_offset`, `end_offset` in pixels. This is applied in the composite (05).
5. `screen_segment`: the screen is dark until `hook.end`; record `{start: hook.end, end: duration_s}`.
6. Proof: copy `_templates/quad-overlay.html`, set `PLATE` and `QUAD` at its top, capture one still:
   `node _tools/frames.mjs --root <output> --html quad-overlay.html --out proof --width <w> --height <h>`
   and save it as `quad-overlay.png`. Look at it: the quad hugs the screen.

## Writes

`<run>/02_scene_plate/output/`: `plate.png` (+ its Output Engine sidecar if generated/downloaded),
`scene.json`, `quad-overlay.png`, `quad-overlay.html`, `check.md`.

`scene.json` (from [_templates/scene.json](../_templates/scene.json)):

- `plate` (file name), `width`, `height`
- `source`: `{kind: generated|photo|existing, prompt, model, cost_usd, licence}`
- `screen_quad`: 4 points `[[x,y], ...]`
- `camera`: `{move, start_scale, end_scale, start_offset, end_offset}`
- `screen_segment`: `{start, end}`

## Check

    node _tools/check.mjs scene <run>/02_scene_plate/output

Then `<run>/02_scene_plate/check.md`: line 1 `pass`/`fail: <why>`; the tool's JSON; judgement — look
at `plate.png` and `quad-overlay.png`: the quad hugs the screen; no gibberish text or logos on the
device; light and room match the concept; if generated, the still-direction, two-pass and casting rules were
followed.

Gate: the human approves the plate before the film or hook is spent on.
