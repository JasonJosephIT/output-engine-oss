---
tab: ship
title: UTM links
summary: Tagged campaign links for every placement, written to the project's links plan.
skill: campaign-links
inputs:
  - { name: url, label: "Landing page", type: url, required: true }
  - { name: placements, label: "Placements (comma separated)", type: text, default: "meta-feed, meta-story, tiktok" }
uses: []
output: links/links.json and links/links.md
est_cost: 0
---
Use the `campaign-links` skill to write UTM links for project {{project}} of the {{org}} org.

Landing page: {{url}}
Placements: {{placements}}

Write `links/links.json` and a readable `links/links.md` in the project folder. No paid calls, no posting.
