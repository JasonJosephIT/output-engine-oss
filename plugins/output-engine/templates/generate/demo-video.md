---
tab: generate
title: Screen-reveal demo video
summary: A short vertical demo video — a 2-4 s hook, then a device in a real room playing the brand/product film on its screen.
skill: demo-video
inputs:
  - { name: idea, label: "The idea, hook line or subject", type: textarea, required: true }
  - { name: length, label: "Length (s)", type: select, options: [18, 24, 30], default: 24 }
  - { name: hook, label: "Hook kind", type: select, options: [talking-head, text-card, pov], default: "text-card" }
uses: [brand, cast]
output: generated/demo-video/<slug>/ with 05_assembly/output/master.mp4, poster.jpg and share-copy.txt
est_cost: 1.5
engines: [higgsfield, openrouter, comfy_cloud, gflow]
default_engine: higgsfield
---
Use the `demo-video` skill for project {{project}} of the {{org}} org. Start at AGENTS.md in the skill
folder and follow its stage contracts 01 to 06 in order, stopping at each stage gate.

Idea: {{idea}}
Length: {{length}} seconds. Hook kind: {{hook}}. Generation engine: {{engine}}.

Brand: follow {{brand}}. Locked cast to keep identical (for a talking-head hook or a generated plate):
{{cast}}

Write the run to `generated/demo-video/<slug>/` in the project folder. Every paid call goes through the
spend gate and the concept's approved estimate; ask before going over it. A plate still and a hook clip
are the only paid pieces — the on-screen film and the assembly are local.
