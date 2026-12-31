---
name: flow-bridge
description: This skill should be used when the user works in Google Flow for an Output Engine campaign, by hand or through the gflow CLI — "set up Flow", "link the Flow project", "what's synced to Flow", "pack the refs for Flow", "I uploaded them", "mark it synced", "bring in the Flow clip", "ingest this Flow download", "sync to Flow", or wants Nano Banana 2, Nano Banana Pro or Veo 3.1 on their Flow plan. It keeps one Flow project per campaign in step with the campaign folder (flow.json tracks uploads by hash), stages clean upload folders of locked, unblocked character, setting and asset refs plus the org's cleared brand files (never a logo) with a checklist of Flow buckets and handles, checks a prompt against the org's prompt rules, and brings Flow stills and clips back into generated/flow/ (filed per ad when one is named) with a provenance sidecar, using scripts/flow.mjs. By hand (Mode A) it never calls Flow. With the user's signed-in gflow CLI (Mode B) it can also upload the refs and run an approved generation.
---

# Flow bridge

Google Flow (labs.google/fx/tools/flow) runs Nano Banana 2, Nano Banana Pro, Veo 3.1 and Omni on the user's
Google plan. This skill keeps the campaign folder and the Flow project in step. The campaign folder stays the
truth; Flow holds copies. There are two ways to work, over one `flow.json` and one set of blockers:

- **Mode A, by hand** (sections 1 to 4). The user clicks in Flow; the script makes no network calls and needs
  nothing installed. It always works, and it is the fallback whenever gflow is missing or signed out.
- **Mode B, the gflow CLI** (section 5). The script drives the user's own signed-in `gflow` (gflow-cli):
  `init --create`, `sync`, `gen`.

Call `scripts/flow.mjs` (relative to this skill) from the campaign folder. It prints JSON and exits 1 with a
one-line reason; exit 2 means gflow is not installed or not signed in.

```sh
node "<skill-dir>/scripts/flow.mjs" init --url <flow-project-url> [--name <project-name>] [--project-id <id>]
node "<skill-dir>/scripts/flow.mjs" status [--brand-tag <tag>]... [--brand-dest <slug>]... [--brand-id <id>]...
node "<skill-dir>/scripts/flow.mjs" pack [--out <dir>] [--include-unlocked] [--prompt "<text>" [--prompt-kind image|video]] [--brand-...]
node "<skill-dir>/scripts/flow.mjs" mark-synced --asset <rel-path|brand:id> --handle @slug --kind character|scene|ingredient|frame
node "<skill-dir>/scripts/flow.mjs" mark-synced --from-pack <manifest.json>
node "<skill-dir>/scripts/flow.mjs" ingest <file> --kind image|video --model <model> [--ad <ad-id> --placement <placement>] \
  [--prompt "<text>"] [--ref @slug|<path>]... [--slug <name>] [--credits <n>] [--record <path>] [--out <dir>] [--move]
```

## 1. One Flow project per campaign

Ask the user to make (or open) one Flow project for the campaign and paste its URL, then run `init`. It writes
`flow.json` at the campaign root: `{ project_url, project_name, synced_assets }`. A different URL starts a new,
empty sync record. Never mix two campaigns in one Flow project.

## 2. Hold the campaign's assets in Flow

1. `status` lists every ref image in `characters/*/refs/`, `settings/*/refs/` and `assets/*/refs/`, and in the
   org's shared cast, `<org>/cast/characters|props|settings/*/refs/` (keyed `org:cast/…` in `flow.json`, with
   `scope: org`; a campaign sheet with the same slug shadows the org one):
   `in_sync`, `stale` (changed since upload), `unsynced`, `unlocked` (sheet not locked) or `blocked`.
2. `pack` copies the `unsynced` and `stale` refs of locked sheets into `generated/flow/pack-<stamp>/` with clean
   names (`character-nora-face-lock.png`), plus `manifest.json` and `UPLOAD-CHECKLIST.md`. `--include-unlocked`
   adds candidates, only when the user asks. Show the checklist.
3. The user uploads each file in Flow: characters to **Characters**, settings and assets to **Uploads /
   Ingredients**, named with the handle (`@nora`). A Flow prompt then calls it by handle.
4. When the user says it's done, `mark-synced --from-pack <manifest.json>` (or one file with `--asset`).

**Org brand files.** `status` and `pack` also read the org's `brand-kit/brand-files.json` (see the `brand-kit`
skill, `scripts/brand-files.mjs`). A campaign takes the files named in `strategy/plan.json` `brand_assets`
(`{ destinations, tags, ids }`), plus any `--brand-tag`, `--brand-dest` or `--brand-id` given; nothing else in
the registry is touched. Sheet handles stay `@<slug>`; brand files are `@dest-<id>` (destination scenes, kind
`scene`) and `@brand-<id>` (photos, visuals, product shots, kind `ingredient`), both in **Uploads /
Ingredients**, staged as `dest-<id>.<ext>` and `brand-<id>.<ext>` and recorded in `flow.json` as `brand:<id>`.
`status` lists them under `brand` with `brand_counts`: `in_sync`, `stale`, `unsynced`, `candidate` (not
approved; packed only with `--include-unlocked`), `never_flow` or `blocked` (with the reasons).

**Logos never go to Flow.** A `logo`, and any file with `flow` in its `usage.never`, is `never_flow`: it has no
handle, `pack` lists it under `never_flow` and "Not for Flow" in the checklist, and `mark-synced` refuses it.
A blocked brand file (rights unknown, consent missing, upload permission not recorded, licence expired, file
missing or changed) is never staged either, and `mark-synced` refuses it on `--asset` and `--from-pack` alike.
Marks are put on in post.

**Blockers.** A sheet with any `MISSING — BLOCKER`, `MISSING CLEARANCE — BLOCKER` or `NONE UPLOADED` line is
blocked: `pack` never stages its refs and `mark-synced` refuses them. Never tell the user to upload one by hand.
No real person's likeness goes to Flow while likeness consent is a blocker; ask before uploading anything whose
upload permission is TBD.

## 3. Generate in Flow

Write the prompt with `quick-generate/references/prompting.md`, the cited sheets' Locked descriptors word for
word, and handles for the references. `pack --prompt "<text>"` checks the handles: it appends a References
list and flags `unknown` handles (not uploaded) and `blocked` ones.

**Org prompt rules.** When the org has `brand-kit/prompt-rules.json`, `pack --prompt` also lists every rule the
prompt breaks under `prompt.rules` and in the checklist. Fix the prompt before the user runs it. A rule is
`{ id, kind?, when?, require?, forbid?, message }`, each pattern a case-insensitive regular expression:
`when` limits the rule to prompts that match it, and `kind: image|video` to prompts of that kind, so pass
`--prompt-kind` (a Veo image-to-video prompt describes camera and motion only, and the still-only rules must
not run on it). A forbidden word the prompt negates ("no HDR", "without lens flare") is not a breach. Start
from `brand-kit/templates/prompt-rules.json`: no hex colour codes (3 to 8 digits), no hotel or fashion brand
names, and the still and video rules.

Then the user runs the prompt in Flow:

| Model in Flow | Use | Cost |
|---|---|---|
| Nano Banana 2 | drafts, coverage angles, quick stills | 0 credits on plans that include it |
| Nano Banana Pro | final stills, refinement, text in image | plan credits |
| Veo 3.1 | clips from a start frame plus ingredients | plan credits |

Have the user read the credit cost Flow shows before clicking, and record it with `--credits` on ingest.

**Model Fusion, step 2.** A seed made elsewhere (Soul 2.0 on Higgsfield, Recraft V4.1) is step 1. Ingest or
keep it with its sidecar, upload it to Flow as a `frame`, and refine it with Nano Banana Pro: "image 1 = the
seed: keep its composition and look; replace identity with @nora". Ingest the result with `--ref` naming the
seed's path and every handle, so the chain stays traceable.

**Blender previs layout.** A shot's `generated/previs/<scene-id>/<shot>/beauty.png` goes up as a `frame` for
layout only: "image 1 = layout only: keep framing, camera height and where each body stands; replace every grey
body and material". Identity comes from the character handles, never from the previs frame.

**Client product labels.** Flow redraws label text and logos. Never ship a client's label from Flow: generate
the product plain or with the label area clear, then put the approved label on in Blender and
`nodetool-bridge/scripts/composite.mjs`.

## 4. Bring results back

The user downloads the still or clip from Flow; `ingest` copies it (`--move` to move it) into
`generated/flow/<stamp>-<slug>.<ext>` with a `<file>.json` sidecar: `tool: google-flow`, model, prompt, inputs
(the `--ref` handles and paths), `source_ids { flow_project_url, kind, credits }`, `cost_if_known` (0 when
`--credits 0`, else null), `engine_record`. Every ingested file is a candidate, never an approved deliverable.
Never publish, deliver or delete.

**For an ad.** With `--ad <ad-id> --placement <placement>` (an ad made by `ad-strategy`'s `ads.mjs new-ad`,
and a placement one of its rows has), the file goes to `generated/flow/<ad-id>/<stamp>-<placement>-<slug>.<ext>`
and the sidecar's `source_ids` gain `ad_id` and `placement`. `ads.mjs status` counts these as the ad's
candidates. An unknown ad or placement is refused with the ad's rows listed.

**Blocked inputs.** If a `--ref` names a handle, path or `brand:<id>` that is blocked or never meant for Flow,
`ingest` still files the download (it is already made) but records `blocked_inputs` in the sidecar and prints
a `warning`. Tell the user at once; `ads.mjs check` fails any ad with such a file until it is cleared or removed.

## 5. Mode B: the gflow CLI

```sh
node "<skill-dir>/scripts/flow.mjs" init --create [--name <title>]
node "<skill-dir>/scripts/flow.mjs" sync [--include-unlocked] [--characters] [--trash-replaced] [--brand-...]
node "<skill-dir>/scripts/flow.mjs" gen --kind image|video --prompt "<text>" --model <alias> [--ref @slug|brand:<id>|<path>]... \
  [--mode r2v|i2v] [--ad <ad-id> --placement <placement>] [--aspect <ratio>] [--duration <s>] [--max-credits <n>] \
  [--slug <name>] [--record <path>] [--out <dir>] [--dry-run]
```

**Before anything: the user signs in.** gflow uses the user's own Google session. The user runs
`gflow auth login` once, in their own terminal, and `gflow auth status` shows whether it holds. Never sign in for
them, and never work around a sign-in page, a CAPTCHA or an "unusual activity" refusal: stop and tell the user.
Every Mode B command checks the session first and exits 2 with "run gflow auth login" when there is none; then
carry on in Mode A (`pack`, the user uploads, `mark-synced`, `ingest`), which needs no gflow. `OE_GFLOW_BIN`
(or `GFLOW_BIN`) names a gflow that is not on the PATH. The commands follow gflow-cli 0.112.0.

**The project.** `init --create` makes a new Flow project named after the campaign and writes `flow.json` with
its `project_id` and `project_url`. It refuses when `flow.json` already links a project. For a project that
already exists, `init --url <url>` is enough when the URL ends in `/project/<id>`; otherwise add
`--project-id <id>`.

**`sync`** uploads what `pack` would stage, with `gflow image upload`, and records each file's `media_id` in
`flow.json` beside its hash, handle and kind (`status` then shows it). The rules are `pack`'s, checked before
gflow is called: never a blocked ref, never a logo or other never-flow file, and an unlocked sheet or an
unapproved brand file only with `--include-unlocked`. A changed file is uploaded again; `--trash-replaced` then
moves the old copy to Flow's Trash (`gflow media trash`), and a trash that fails is listed under `trash_failed`.
`--characters` makes the first ref of each character sheet a Flow character named after its handle
(`gflow character create --image`, on flow.google.com), recorded as `entity_id`. It prints
`{ flow, project_id, synced, skipped, blocked, never_flow, trashed }`. An upload is not idempotent: if `sync`
stops part way, run it again and only what is still missing goes up.

**`gen` spends the user's credits and is not idempotent.** Each run submits one new generation; a second run
makes a second one and pays again. So:

1. Run it with `--dry-run` first. It does every check and prints the gflow command, and calls nothing.
2. Show the user the prompt, the model, the refs and the credit cap, and wait for an explicit go. One go covers
   one `gen`.
3. Never retry a `gen` that failed without reading the error. `(charged: maybe …)` means Flow may have taken
   the job: have the user look in the Flow project before anything is submitted again.

Checks, in this order, all before gflow is called: the org's `prompt-rules.json` for the `--kind` (a prompt that
breaks a rule is refused, not flagged); a retired model; `--ad` and `--placement` (as in `ingest`); and every
`--ref`. A ref is a handle, a `brand:<id>` or a file. A blocked one is refused, and so is a logo or other
never-flow file, by handle, by id, by path, or as a copy with the same bytes. An unlocked sheet's ref or an
unapproved brand file is refused unless `sync --include-unlocked` put it in Flow.

| `--model` | Kind | Use |
|---|---|---|
| `nano2` | image | Nano Banana 2: drafts, coverage angles, quick stills |
| `nano-pro` | image | Nano Banana Pro: final stills, refinement, text in image |
| `veo-lite` | video | Veo 3.1 Lite, the cheapest clip; up to 3 refs |
| `omni-1.2` | video | Omni 1.2; up to 7 refs |

Flow retired `omni-flash`, `veo-fast` and `veo-quality` (`omni_flash`, `veo_3_1_fast`, `veo_3_1_quality`) on
2026-12-05: `gen` refuses them. Any other alias is passed to gflow, which refuses one it does not know before
anything is submitted.

How the refs are sent: an image with refs is image-to-image, and a synced ref goes by its `media_id` (no second
upload). A video with refs is reference-to-video (`--mode r2v`, the default), which takes files only, so each
ref is sent as its local file. `--mode i2v` takes exactly one ref as the first frame, by `media_id` when it is
synced. A character made with `sync --characters` is sent as that Flow character. No ref is text-to-image or
text-to-video. `--max-credits <n>` and `--duration` are for video: gflow refuses the job before it is submitted
when Flow's quote is over the cap. gflow's image commands have no credit cap, so `gen` refuses `--max-credits`
with `--kind image`; read the cost in Flow first.

The result is brought in as `ingest` does (`generated/flow/`, or `generated/flow/<ad-id>/` with `--ad`), and the
sidecar also has `via: gflow-cli` and, in `source_ids`, `flow_project_id`, `flow_media_id`, `command` (such as
`video r2v`) and `credits` (Flow's quote, for video). It is a candidate, never an approved deliverable.
