---
ad: {{id}}
campaign: {{campaign}}
angle: {{angle}}
hook: {{hook}}
---

# Ad {{id}}

`ad.json` beside this file is what the scripts read: status, rows, copy, claims and the Flow prompt. Keep the
two in step.

## Concept

(One paragraph: what the viewer sees and why it carries the angle's promise.)

## Why this cell

(Why this angle, hook and format for this audience. Cite evidence as `[E#]` or a campaign-guide section.)

## Rows

{{rows}}

## Script or shot list

1.

## On-screen text

-

## Copy

Per language, written natively and never machine-translated: primary text, headline, description, call to
action. A text-only search row takes 3 to 15 headlines (30 characters each) and 2 to 4 descriptions (90 each).

## Prompt

(The Flow prompt and its reasoning. Name colours in words. Brand files by handle: `@dest-…`, `@brand-…`. No
logo or label in the prompt: marks go on in post.)

## 9:16 safe zone (tick before the final is filed)

One 9:16 file serves Meta Reels and Stories, TikTok and Shorts only if it clears the strictest margin on each
edge. Working values at 1080×1920, to confirm against each platform's own template:

- [ ] Nothing that must be read in the top 288 px (profile bar, labels)
- [ ] Nothing that must be read in the bottom 672 px (caption, call to action, music)
- [ ] Nothing in the left 120 px or the right 192 px (300 px across the lower 1080 px: the action buttons)
- [ ] Logo and on-screen text sit inside the remaining centre block
- [ ] Checked on a phone with each platform's overlay, not only on a monitor

## Final

A finished file goes to `final/<row's final name>.<ext>` with its `<file>.json` sidecar, whose `inputs` list
the generated take and, when the ad needs a logo, the logo as `brand:<id>`.
