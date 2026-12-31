---
tab: research
title: Competitor teardown
summary: Read a competitor's site and ads, then write a teardown and an ad brief for this project.
skill: marketing-research
inputs:
  - { name: competitor, label: "Competitor URL", type: url, required: true }
  - { name: focus, label: "What to look at", type: textarea }
uses: [brand]
output: research/<competitor>-<date>/teardown.md and ad-brief.md
est_cost: 0.5
---
Use the `marketing-research` skill to tear down {{competitor}} for the {{org}} org, project {{project}}.

Focus: {{focus}}

Our brand: read {{brand}} first, so the teardown says where we differ, not only what they do.

Write `research/<competitor-domain>-<YYYY-MM-DD>/teardown.md` (positioning, offers, hooks, proof, visual style)
and `ad-brief.md` (three angles we can own, each with a hook line) in the project folder. Keep the evidence you
read in `evidence.json` beside them. Read public pages only; no paid calls.
