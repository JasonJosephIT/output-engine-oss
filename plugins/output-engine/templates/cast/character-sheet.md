---
tab: cast
title: Character sheet
summary: Create one character's sheet and reference images, locked once and reused by every project.
skill: character-creation
inputs:
  - { name: name, label: "Character name", type: text, required: true }
  - { name: description, label: "Who they are and how they look", type: textarea, required: true }
uses: [brand]
output: cast/characters/<slug>/character.md plus reference images
est_cost: 1
engines: [openrouter, comfy_cloud, gflow]
default_engine: openrouter
---
Use the `character-creation` skill to create {{name}} for the {{org}} org.

Description: {{description}}

Follow the brand in {{brand}}. Write the sheet to the org's `cast/characters/<slug>/character.md` (front matter
`status: unlocked`) with front, side and three-quarter reference images beside it, generated with {{engine}}.
Every paid call goes through the spend gate; stay within the job's estimate. The user locks the sheet.
