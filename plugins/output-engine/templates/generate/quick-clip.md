---
tab: generate
title: Quick clip
summary: One short on-brand clip from a prompt, with the locked cast you pick.
skill: quick-generate
inputs:
  - { name: prompt, label: "What happens in the clip", type: textarea, required: true }
  - { name: seconds, label: "Length (s)", type: select, options: [4, 6, 8], default: 6 }
  - { name: aspect, label: "Aspect", type: select, options: ["9:16", "16:9", "1:1"], default: "9:16" }
uses: [brand, cast]
output: generated/quick/<slug>.mp4 with a provenance sidecar
est_cost: 1.5
engines: [comfy_cloud, higgsfield, openrouter, gflow]
default_engine: comfy_cloud
---
Use the `quick-generate` skill to make one {{seconds}}-second {{aspect}} clip for project {{project}} of the {{org}}
org with {{engine}}.

Prompt: {{prompt}}

Brand: follow {{brand}}. Cast to keep consistent (start from their reference images):
{{cast}}

Write the clip to `generated/quick/` in the project folder with its provenance sidecar. One generation, through
the spend gate; ask before a second one.
