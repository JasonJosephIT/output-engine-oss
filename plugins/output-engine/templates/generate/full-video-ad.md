---
tab: generate
title: Full video ad
summary: The full staged pipeline for one video ad, from brief to final cut, with review at each stage.
skill: engine-stage
inputs:
  - { name: brief, label: "The ad in a few lines", type: textarea, required: true }
  - { name: length, label: "Length (s)", type: select, options: [15, 30, 60], default: 30 }
uses: [brand, cast]
output: ads/<ad-id>/ with the stage records and final/ cut
est_cost: 8
engines: [comfy_cloud, higgsfield, gflow]
default_engine: comfy_cloud
---
Use the `engine-stage` skill to run the video ad pipeline for project {{project}} of the {{org}} org.

Brief: {{brief}}
Length: {{length}} seconds
Generation engine: {{engine}}

Brand: {{brand}}. Cast (locked; keep them identical across every shot):
{{cast}}

Stop at each stage's gate and hand the record back for review. Every paid call goes through the spend gate;
the job's estimate covers the whole ad, so ask before going over it.
