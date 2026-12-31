# 04_hook — the 2-4 second opener

Makes the short opener that comes before the device shot.

## Reads

- `<run>/01_concept/output/concept.json` (`hook`, `format`), `_shared/format-grammar.md`,
  `_shared/production-rules.md`; [_templates/hook.json](../_templates/hook.json).
- Org cast (`<org>/cast/characters/<slug>/`) for a locked character; brand files for a title card.

## Does

One kind, from `concept.hook.type`, delivered at `concept.format` (1080x1920, 30 fps):

- **talking-head** — a clip of a consented person saying the line: recorded by the user or a creator
  (`likeness_consent: true` and the consent location recorded in `hook.json`), or generated from a
  locked cast character through `quick-generate` (`likeness_consent: "generated-cast"`, start image =
  the character's locked reference, image-to-video, vertical). Caption burned in top-centre (white,
  shadow/outline, <= 2 short lines, exact `hook.line`), held long enough to read.
- **text-card** — a kinetic title card in HTML from the brand tokens (`window.__ready` +
  `window.renderAt(t)` like 03), optional rights-cleared brand photo behind it; captured with
  `_tools/frames.mjs` and encoded like 03.
- **pov** — a first-person phone-style shot (owned or generated footage) with the caption line over it.

Length 2-4 s (match `concept.hook.end`), silent unless a talking-head clip carries dialogue; the
music bed comes in at assembly. The line is exactly `concept.hook.line`.

## Writes

`<run>/04_hook/output/`: `hook.mp4` (plus source stills / the HTML page if text-card, plus sidecars
for generated files), `hook.json`, `check.md`.

`hook.json`: `{kind, line, duration_s, source: {kind: recorded|generated|html, who, model,
cost_usd}, likeness_consent: true|false|"not-applicable"|"generated-cast", audio: {dialogue, notes}}`.

## Check

    node _tools/check.mjs hook <run>/04_hook/output

Then `<run>/04_hook/check.md`: line 1 `pass`/`fail: <why>`; the tool's JSON; judgement — first and
last frame readable, the line is the exact approved copy, the person (if any) is the consented person
or the locked cast character, no artefacts.

Gate: the human approves the hook.
