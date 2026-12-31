---
name: add-org
description: This skill should be used when the user asks to "add this project to Output Engine", "make this an org", "add this as an org", "register this project", "bring this project into Output Engine", or "what brand stuff does this project have" in any project folder. It finds the project root, scans it for brand material (design docs, logos, favicons, fonts, colours, brand folders, character, prop and location references), lets the user pick what belongs to the brand, then makes the project an Output Engine org - an output-engine folder inside the project with workspace.json, brand-kit, cast and projects - and registers it so the engine and desktop app show it. The user's files are referenced, never moved or copied. Works the same under Claude, Gemini or any agent that can run Node.
---

# Add org

Make the project the user is working in an Output Engine **org**. The org lives inside the project,
in `output-engine/`, and the engine finds it through `~/.config/output-engine/workspaces.json`.

The script is `<skill-dir>/scripts/org.mjs` (Node 22, no dependencies, no network). It prints JSON.
Run it from anywhere inside the project; it walks up to the nearest `.git` folder. Pass
`--dir <path>` to point it at another folder.

## 1. Scan

```sh
node "<skill-dir>/scripts/org.mjs" scan
```

It returns `project` (root, name, where the name came from, the suggested org id), `design_docs`,
`logos`, `favicons`, `fonts`, `colors` (value, name, source file), `brand_dirs`, `cast` (folders of
characters, props or settings with image counts), `existing_org` (when `output-engine/` is already
there) and `legacy_project` (an old plugin `engine.json` at the root). `node_modules`, build output
and dot-folders are skipped.

If `existing_org` is set, say so: adding again only merges new sources and re-registers.

## 2. Confirm with the user

Show one short table: the org name and id, then each finding with a tick box state you propose
(design docs, logos and brand folders ticked; fonts, colours and favicons ticked when they look like
the brand's own; cast folders ticked). Ask once:

- Is the name right? (A different name changes the id: pass `--name`.)
- Untick anything that is not the brand's (a library's logo, a test font, a stock image folder).

Infer nothing about the brand beyond what the files show. Do not open or describe images.

## 3. Add

```sh
node "<skill-dir>/scripts/org.mjs" add [--name "<name>"] --source <path> --source <path> ...
```

`--source` takes project-relative paths from the scan, one per ticked item. The script checks every
source before writing anything, then:

- creates `output-engine/` with `brand-kit/`, `cast/characters/`, `cast/props/`, `cast/settings/`,
  `projects/` and a `.gitignore` for generated media and run logs;
- writes `workspace.json` (name, slug, created, `brand_sources`), or merges new sources into an
  existing one, keeping every other field;
- records an old root `engine.json` project under `legacy_projects` (it is not moved);
- adds the project to `workspaces.json` once.

Exit 1 with a one-line reason when: a source is outside the project or missing, the id is taken by
another org (suggest `--name`), or `workspaces.json` is not a JSON list (never overwrite it; ask the
user to fix it).

## 4. Report and offer the next step

Tell the user the org id and that the desktop app and the engine's `list_workspaces` tool now show
it (the engine watches `workspaces.json`; if the engine is not running it picks the org up on its
next start). Then offer, one at a time:

1. "Build the brand guide (DESIGN.md) from these sources?" — the `brand-kit` skill, with the
   `brand_sources` as its uploads.
2. "Add a first project?" — ask for the kind (ad campaign, website assets, social set, one-off) and a
   short brief; the project goes in `output-engine/projects/<slug>/`.

Never commit, push or call a paid service from this skill.
