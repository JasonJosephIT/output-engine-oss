# 01_concept — what the video is

Writes the concept, hook line, screen beat sheet and the spend ceiling every later stage follows.

## Reads

- The user's idea or line; `<project>/brief.md` and `<project>/campaign-guide.md` when they exist;
  approved ads/social rows for copy and claims.
- `<org>/brand-kit/DESIGN.md` and `brand-files.json`; `_shared/format-grammar.md`,
  `_shared/production-rules.md`, `_shared/org-profiles/<org>.md` when present.
- [_templates/concept.md](../_templates/concept.md), [_templates/concept.json](../_templates/concept.json).

## Does

1. Pick the subject and payoff (brand reveal, one product flow, the companion app), the placement
   (Reels / TikTok / Shorts: 9:16 default), the target length (default 24 s, 18-32 s).
2. Write the hook: `talking-head`, `text-card` or `pov`; one or two approved lines (<= 12 words),
   first person, complete on its own; say who says it and how the caption sits.
3. Write 5-8 `screen_beats`: each with `id`, `start`, `end`, `title`, `on_screen_text` (one string
   per displayed line, <= 6 words), `motion`, and `assets` (paths: brand-kit logo, photos, real UI
   source, screenshots). The beats run contiguously from `hook.end` to `duration_s`. One idea per beat.
4. Describe the plate: device (laptop default), room, surface, props, light, `screen_aspect`
   (16:10 default for a laptop), and `source` (`generated` | `photo` | `existing`). Straight-on
   screen facing the camera is required by 02.
5. Audio: `licensed-music` | `original` | `none`; title, source, licence, cost_usd. Never a
   trending track. End card: line, CTA, URL.
6. Estimate paid calls (USD) for the whole run: plate still and/or talking-head clip; 0 when the
   plate is an owned photo and the hook is a text card. Nothing is generated in this stage.

## Writes

`<run>/01_concept/output/concept.md` and `<run>/01_concept/output/concept.json`.

`concept.json` fields:

- `slug`, `org`, `project`, `made` (YYYY-MM-DD)
- `format`: `{aspect, width, height, fps}` — 9:16 1080x1920 30, or 1:1 1080x1080, or 16:9 1920x1080
- `duration_s` (number)
- `hook`: `{start: 0, end, type, line, delivery}`
- `screen_beats[]`: `{id, start, end, title, on_screen_text[], motion, assets[]}`
- `plate`: `{device, setting, screen_aspect, source}`
- `audio`: `{kind, title, source, licence, cost_usd}`
- `end_card`: `{line, cta, url}`
- `paid_calls_estimate_usd` (number >= 0)

## Check

    node _tools/check.mjs concept <run>/01_concept/output

Then write `<run>/01_concept/check.md`:

- line 1: `pass`, or `fail: <one line>`
- the tool's JSON
- judgement (fresh-context reviewer or the human): the hook is a complete, specific, approved line
  that pays off on screen; no invented claims, prices or testimonials; every asset exists and is
  not blocked in brand-files.json; the user accepts the concept and the `paid_calls_estimate_usd`.

Gate: the human approves the concept and the estimate before any stage spends.
