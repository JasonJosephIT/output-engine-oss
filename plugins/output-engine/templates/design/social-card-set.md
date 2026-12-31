---
tab: design
title: Social card set
summary: A set of on-brand social cards (feed, story, link) from one message.
skill: open-design-bridge
inputs:
  - { name: message, label: "Headline or message", type: text, required: true }
  - { name: cta, label: "Call to action", type: text }
uses: [brand, cast]
output: ads/<ad-id>/final/ cards in 1080x1080, 1080x1350 and 1080x1920
est_cost: 0.5
---
Use the `open-design-bridge` skill to design a social card set for project {{project}} of the {{org}} org.

Message: {{message}}
Call to action: {{cta}}

Brand: {{brand}}. Cast you may feature (their approved images only):
{{cast}}

Export 1080x1080, 1080x1350 and 1080x1920 into `ads/<ad-id>/final/`. Text stays editable for re-export.
