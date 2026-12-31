# Output Engine

Turns a brand's briefs into finished ad content through agent-run jobs, organised as org → project → job. (Folders and API routes still say `campaign` for a project.)

## Language

### Brand

**Brand kit**:
An org's lasting brand material: one **DESIGN.md** at its base, plus folders added as the brand grows.
_Avoid_: brand pack, style guide, brand assets

**DESIGN.md**:
The base file of a brand kit and the brand guide: how we want most people to see who we are. Holds identity, guiding principles, brand assets, voice, messaging, common descriptors, colours, type, logo usage, imagery style, references, legal and a "never" list.
_Avoid_: brand MD, BRAND.md, brand doc

**Brand platform**:
The strategy a created brand stands on: purpose, audience, onliness statement, archetype, voice and three core attributes. Every DESIGN.md section cites it or an upload as its source.
_Avoid_: brand strategy doc, positioning doc

**Stylescape**:
One of three visual directions (hot, medium, mild) built from the brand platform before any logo is drawn; the user picks one.
_Avoid_: moodboard (looser, uncomposed)

**Guiding principle**:
One of three to five rules in DESIGN.md for how the brand makes design decisions, each saying when breaking it makes sense. Campaign and product guides inherit them.
_Avoid_: design principle, brand value

**Brand asset**:
A distinctive element of the brand (logo, symbol, colour, character, line, pack shape) listed in DESIGN.md as famous, unique and whether it may bend. Only famous and unique assets may bend.
_Avoid_: distinctive brand asset (fine in research, not in files)

**Break register**:
The table in a campaign or product guide recording every intentional departure from DESIGN.md: the principle or asset broken, the change, the reason, who approved it, and until when.
_Avoid_: exceptions list, deviations

**Range**:
A product line sharing one product guide (`products/<range>/`); a single product is a range of one.
_Avoid_: product family, line

**Product guide**:
How we want someone to see this extension of the business: one range's `products/<range>/guide.md`, inheriting DESIGN.md.
_Avoid_: product sheet (that is product.md), packaging guide

**Product entry**:
One product in a range (`products/<range>/<product>/`): its product.md, 3D model, label art and dieline, reference photos and ingredients. It is the single source of truth for that product.
_Avoid_: product asset (that is the campaign-level pointer), product sheet

**Ingredient**:
A real piece of the product's contents (for example a cereal flake) kept with its product entry so it can be scattered or poured in renders.

### Org and project

**Org**:
One brand or product we make things for (a studio, a client): its brand kit, its cast and its projects. Either a folder under `~/Output Engine Orgs/<org>/` or an `output-engine/` folder inside your own repo, registered by path (`add-org`; the engine's registry is `workspaces.json`). The top-level label in the app is always Org.
_Avoid_: workspace (an engine-internal name only), brand, client

**Project**:
One body of work inside an org, with a kind: ad campaign, website assets, social set or one-off. On disk `<org>/projects/<project>/` (or `<org>/<campaign>/` in an org under the org root); the API and job files still call it a campaign.
_Avoid_: campaign (in the app and new docs), job (one piece of work inside a project)

**Cast**:
The org's locked characters, props (products, wardrobe) and settings, shared by every project: `<org>/cast/characters|props|settings/<slug>/` with a sheet (`character.md`, `asset.md`, `setting.md`) and `refs/`. An older project's own `characters/ assets/ settings/` sheets still count, and one shadows an org sheet with the same slug. Only locked sheets go into a template or to Flow.
_Avoid_: assets (for props), cast list, characters folder

**Campaign guide**:
How we want someone to see what we're doing this time: `campaign-guide.md` beside the project's brief.md, inheriting DESIGN.md, with a break register and an end date.
_Avoid_: campaign toolkit, campaign brief (the brief is what we're asked)

### Work

**Job**:
One piece of work in a project (or an org's brand kit): its title, stages and acceptance criteria, its runs and the items under review. `jobs/<id>/job.json` is its truth.
_Avoid_: task, ticket

**Run**:
One attempt at a job, in `jobs/<id>/runs/<n>/`: an agent session, an engine render or an iteration. A redo or a retry is a new run.
_Avoid_: attempt, execution

**Return package**:
What a run leaves for review: `items/`, `sources/`, `report.md` and `handoff.md`.
_Avoid_: output folder, deliverables

**Room**:
The CPU pod a cloud campaign's job runs its agent in, on the campaign's volume; it stops itself after each run.
_Avoid_: cloud worker, sandbox

**Render pod**:
A one-shot GPU pod that renders one `.blend` from the campaign volume and removes itself.
_Avoid_: GPU worker, render farm

**Brand kit job**:
An org-level job with exactly one target (the DESIGN.md, one range's product guide, or one product entry) that always ends in human review.
_Avoid_: onboarding job, brand setup

**Render job**:
A campaign job whose render spec has a kind (turntable, lighting-set, pour, scatter); the engine renders it in Blender and checks the frames instead of running an agent: on the Mac, or in a cloud campaign's job room, with each render's frames from one GPU pod. It ends in review only when its render review toggle is on or a render still fails its checks.

**Comfy job**:
A campaign job with a comfy spec (a workflow slug, its inputs and images); the engine runs that ComfyUI workflow on Comfy Cloud (`comfy.js`) instead of an agent, reserving the job's estimate first, and its outputs always go to review.
_Avoid_: comfy render, ComfyUI output (Comfy Cloud is a backend, not an output type)

**Lighting preset**:
A named lighting setup (lights, world, optional HDRI) that render specs pick by name: built-ins ship with the engine, custom ones live in the org root's `.lighting-presets/`.
_Avoid_: light rig, lighting template
