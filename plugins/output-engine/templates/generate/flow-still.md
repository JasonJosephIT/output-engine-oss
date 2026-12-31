---
tab: generate
title: Flow still (cast)
summary: A still in Google Flow with the org's locked cast and cleared brand files synced first (Nano Banana 2 / Pro).
skill: flow-bridge
inputs:
  - { name: prompt, label: "What the still shows", type: textarea, required: true }
  - { name: model, label: "Model", type: select, options: ["nano2", "nano-pro"], default: "nano2" }
  - { name: ad, label: "Ad id (optional)", type: text }
uses: [brand, cast]
output: generated/flow/<slug>.png with a via gflow-cli sidecar (Mode B) or an ingested download (Mode A)
est_cost: 0
engines: [gflow]
default_engine: gflow
---
Use the `flow-bridge` skill (scripts/flow.mjs) to make one still in Google Flow for project {{project}} of the
{{org}} org.

Prompt: {{prompt}}
Model: {{model}} (Nano Banana 2 / 2.1 is `nano2`; Nano Banana Pro is `nano-pro`)
Ad: {{ad}}

Brand: {{brand}}. Cast to sync and reference by handle:
{{cast}}

Mode B (gflow signed in; `node flow.mjs status` and `gflow auth status` say so):
1. `flow.mjs init --create` if the project has no `flow.json` yet.
2. `flow.mjs sync` to upload the locked cast refs above and the org's cleared brand files. Never a logo or any
   never-flow or blocked file; never `--include-unlocked` unless the user says so.
3. `flow.mjs gen --kind image --model {{model}} --prompt "<prompt with @handles>" --ref @<handle>… --dry-run`.
   Show the user the prompt, model and refs, and wait for an explicit go.
4. Run the same `gen` without `--dry-run`, once. It auto-ingests into `generated/flow/` with `via: gflow-cli`.

Models: only `nano2` or `nano-pro` for stills (`veo-lite`, `omni-1.2` are video). Refuse the retired
`omni_flash`, `veo_3_1_fast` and `veo_3_1_quality`. Never retry a failed `gen` without reading its error.

Mode A fallback (gflow missing or signed out, exit 2 "run gflow auth login"): do not sign in for the user.
`flow.mjs pack --prompt "<prompt>" --prompt-kind image`, hand the user the pack folder and checklist, wait while
they generate in Flow by hand, then `flow.mjs mark-synced --from-pack <manifest.json>` and
`flow.mjs ingest <download> --kind image --model {{model}}`.

Flow spends the user's own Flow credits, not the engine's budget: have the user read the cost Flow shows.
