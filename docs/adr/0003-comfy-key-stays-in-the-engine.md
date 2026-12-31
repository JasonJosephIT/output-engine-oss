# The Comfy Cloud key stays in the engine

Status: accepted (2026-10-22)

Image and video generation moved from OpenRouter to Comfy Cloud. The OpenRouter path had a hard stop: each
campaign's own key, limited to its cap. A Comfy key has no provider-side limit, so an agent holding it could
spend past the cap with nothing to stop it (ADR 0001: the spend gate is advisory for agents).

So `COMFY_CLOUD_API_KEY` is never in `runKeys`. A Mac run gets `OE_ENGINE_URL` and a token of its own
(`OE_RUN_TOKEN`), and the comfy-bridge skill's script asks the engine (`/api/run-comfy`), which runs the workflow with its key
inside the run's ledger (comfy.js reserves before anything is sent). The token dies when the run ends. This
makes the cap a hard stop for Comfy, from the engine's side.

The agent still types the run's estimate, so since 2026-12-24 a run reserves at least the workflow's own price for
its inputs (`comfyFloor` in the plugin's `lib/comfy.mjs`); a Partner Node with no price there can't run.

The cost: cloud rooms cannot reach the Mac's engine, so they keep generating through NodeTool and the capped
OpenRouter key until a room-side equivalent exists. Revisit when rooms move to Comfy.
