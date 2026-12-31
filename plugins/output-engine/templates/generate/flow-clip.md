---
tab: generate
title: Flow clip (cast)
summary: A clip in Google Flow from the org's locked cast and cleared brand files (Veo Lite / Omni 1.2).
skill: flow-bridge
inputs:
  - { name: prompt, label: "What happens in the clip", type: textarea, required: true }
  - { name: model, label: "Model", type: select, options: ["veo-lite", "omni-1.2"], default: "veo-lite" }
  - { name: mode, label: "Mode", type: select, options: ["r2v", "i2v"], default: "r2v" }
  - { name: max_credits, label: "Credit cap", type: number, default: 100 }
  - { name: ad, label: "Ad id (optional)", type: text }
uses: [brand, cast]
output: generated/flow/<slug>.mp4 with a via gflow-cli sidecar (Mode B) or an ingested download (Mode A)
est_cost: 0
engines: [gflow]
default_engine: gflow
---
Use the `flow-bridge` skill (scripts/flow.mjs) to make one clip in Google Flow for project {{project}} of the
{{org}} org.

Prompt: {{prompt}}
Model: {{model}} (Veo Lite is `veo-lite`, up to 3 refs; Omni 1.2 is `omni-1.2`, up to 7 refs)
Mode: {{mode}} (r2v: the refs guide the clip; i2v: exactly one ref is the first frame)
Credit cap: {{max_credits}}
Ad: {{ad}}

Brand: {{brand}}. Cast to sync and reference by handle:
{{cast}}

Mode B (gflow signed in):
1. `flow.mjs init --create` if the project has no `flow.json` yet.
2. `flow.mjs sync` to upload the locked cast refs above and the org's cleared brand files. Never a logo or any
   never-flow or blocked file.
3. `flow.mjs gen --kind video --model {{model}} --mode {{mode}} --max-credits {{max_credits}} --prompt "<prompt>"
   --ref @<handle>… --dry-run`. Show the user the prompt, model, refs and credit cap; wait for an explicit go.
4. Run the same `gen` without `--dry-run`, once. It auto-ingests into `generated/flow/` with `via: gflow-cli`.

Models: only `veo-lite` or `omni-1.2` for clips (Nano Banana 2 / 2.1 and Nano Banana Pro are stills). Refuse the
retired `omni_flash`, `veo_3_1_fast` and `veo_3_1_quality`. A failed `gen` saying `(charged: maybe …)`: have the
user check the Flow project before anything is submitted again.

Mode A fallback (gflow missing or signed out, exit 2 "run gflow auth login"): do not sign in for the user.
`flow.mjs pack --prompt "<prompt>" --prompt-kind video`, hand the user the pack folder and checklist, wait while
they generate in Flow by hand, then `flow.mjs mark-synced --from-pack <manifest.json>` and
`flow.mjs ingest <download> --kind video --model {{model}}`.

Flow spends the user's own Flow credits, not the engine's budget: have the user read the cost Flow shows.
