# video-multishot-kling

Start frame + two references → one 15 s, three-shot video. That meets Performance Max's 10–60 s video rule in one
call. Kling 3.0 Omni with storyboards: each shot has its own prompt and length, and the total must equal
`duration`. Flattened from Comfy's `templates_rob_kling3_0_multishot_llm_product`. Its LLM and regex nodes (custom
nodes that wrote the shot prompts) are dropped, because the engine writes the shots itself.

## Inputs

| Node | Field | Meaning |
|---|---|---|
| `1` LoadImage | `image` | Image 1: the start frame (storyboard frame). Other images are padded to its size. |
| `2`, `3` LoadImage | `image` | Images 2 and 3: product or person references. |
| `8` Kling Omni | `storyboards.storyboard_N_prompt` | Shot N prompt, ≤512 chars. Refer to inputs as `<<<image_1>>>`, `<<<image_2>>>`, `<<<image_3>>>`. |
| `8` Kling Omni | `storyboards.storyboard_N_duration` | Shot N seconds. **The sum must equal `duration`.** |
| `8` Kling Omni | `duration` | 3–15 s total (15 default: 5 + 5 + 5). |
| `8` Kling Omni | `aspect_ratio` | `16:9`, `9:16` or `1:1`. Make the vertical and square versions here directly, or with `video-reframe-kling`. |
| `8` Kling Omni | `resolution`, `seed` | `720p` (default), `1080p` or `4k`; seed. |

For 1–6 shots, change `storyboards` to "N storyboards" and add or remove the matching fields. Up to 7 reference images
fit; add LoadImage nodes and `images.imageN` inputs on node `7`.

## Outputs

`9` SaveVideo → MP4, no audio (`generate_audio` false; add voice and music in post).

## Cost

From the node's price badge: $0.084/s at 720p, $0.112/s at 1080p → **$1.26 per 15 s at 720p**, $1.68 at 1080p,
$6.30 at 4K ($0.42/s).
Partner node: send the Comfy API key in `extra_data.api_key_comfy_org`.
