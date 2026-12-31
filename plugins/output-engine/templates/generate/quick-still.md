---
tab: generate
title: Quick still
summary: One on-brand still from a short prompt, with the locked cast you pick.
skill: quick-generate
inputs:
  - { name: prompt, label: "What the still shows", type: textarea, required: true }
  - { name: aspect, label: "Aspect", type: select, options: ["1:1", "4:5", "9:16", "16:9"], default: "1:1" }
uses: [brand, cast]
output: generated/quick/<slug>.png with a provenance sidecar
est_cost: 0.2
engines: [openrouter, comfy_cloud, higgsfield, gflow]
default_engine: openrouter
---
Use the `quick-generate` skill to make one still for project {{project}} of the {{org}} org with {{engine}}.

Prompt: {{prompt}}
Aspect: {{aspect}}

Brand: follow {{brand}}. Cast to keep consistent (use their reference images, never redraw them):
{{cast}}

Write the image to `generated/quick/` in the project folder with its provenance sidecar. One generation,
through the spend gate.
