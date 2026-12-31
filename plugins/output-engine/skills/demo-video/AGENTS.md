# demo-video — entry

Builds one screen-reveal demo video for an Output Engine org and project: hook -> device shot ->
on-screen brand film -> master. Format rules: [_shared/format-grammar.md](_shared/format-grammar.md).

This folder is the **factory** (stages, contracts, references, templates, tools). A run writes to
`<project>/generated/demo-video/<slug>/`. Run every command from this skill folder.

## Where to go

| Task | Read | Then |
|---|---|---|
| Start or resume a run | [CONTEXT.md](CONTEXT.md) | make `<project>/generated/demo-video/<slug>/`, start at 01 |
| 1. Concept, hook line, beat sheet | [01_concept/CONTEXT.md](01_concept/CONTEXT.md) | writes `01_concept/output/concept.md`, `concept.json` |
| 2. Device plate + screen corners | [02_scene_plate/CONTEXT.md](02_scene_plate/CONTEXT.md) | writes `02_scene_plate/output/plate.png`, `scene.json`, `quad-overlay.png` |
| 3. On-screen brand film | [03_screen_film/CONTEXT.md](03_screen_film/CONTEXT.md) | writes `03_screen_film/output/screen-film.html`, `film.json`, `screen-film.mp4`, `stills/` |
| 4. Hook clip | [04_hook/CONTEXT.md](04_hook/CONTEXT.md) | writes `04_hook/output/hook.mp4`, `hook.json` |
| 5. Assembly and export | [05_assembly/CONTEXT.md](05_assembly/CONTEXT.md) | writes `05_assembly/output/master.mp4`, `poster.jpg`, `share-copy.txt`, `master.json` |
| 6. Review gate | [06_review/CONTEXT.md](06_review/CONTEXT.md) | writes `06_review/check.md` |
| Format (what makes it work) | [_shared/format-grammar.md](_shared/format-grammar.md) | |
| Spend, rights, casting, prompts | [_shared/production-rules.md](_shared/production-rules.md) | |
| Final QA | [_shared/review-checklist.md](_shared/review-checklist.md) | |
| Org pointers (copy the example per org) | [_shared/org-profiles/example-brand.md](_shared/org-profiles/example-brand.md) | |
| File to copy from | [_templates/](_templates/) | |
| Checks | `node _tools/check.mjs --help` | `node _tools/links.mjs` for this folder |
| Render frames from HTML | `node _tools/frames.mjs --help` | |

## Rules that never bend

- Outputs are candidates until the human approves; never publish, deliver or delete.
- Paid calls only through the Output Engine bridge skills and the spend gate; ask before any paid call.
- Logos go on screen through HTML/SVG from the brand kit; never send a logo to a generator.
- A real person's likeness needs consent; missing consent is a blocker.
- On-screen text is approved brand copy only: no invented claims, numbers, prices or testimonials.
- Music is licensed, royalty-free or original; never a trending track.
