# i2v-kling

Storyboard frame → Kling 3.0 clip that starts exactly on that frame. This is the Comfy replacement for
a direct OpenRouter call ( `kwaivgi/kling-v3.0-std`, 5 s, 720p, no audio). Kling 3.0 partner
node in single-prompt mode. For multi-shot clips use `video-multishot-kling`.

## Inputs

| Node | Field | Meaning |
|---|---|---|
| `1` LoadImage | `image` | First frame. Crop it to the target aspect first (for example 1280 × 720) so Kling doesn't reframe. |
| `2` Kling 3.0 | `multi_shot.prompt` | Motion prompt: camera and action only. |
| `2` Kling 3.0 | `multi_shot.duration` | 3–15 s (default 5). |
| `2` Kling 3.0 | `model.resolution`, `model.aspect_ratio` | `720p` / `16:9` default; `1080p`, `4k`; `9:16`, `1:1`. |
| `2` Kling 3.0 | `generate_audio`, `seed` | `false` (default; add sound in post); seed. |

## Outputs

`3` SaveVideo → one MP4.

## Cost

From the node's price badge: $0.084/s at 720p with no audio → **$0.42 per 5 s** (same as OpenRouter); $0.112/s at
1080p; audio adds about 50%; 4K is $0.42/s ($2.10 per 5 s) with or without audio. Partner node: send the Comfy API key in `extra_data.api_key_comfy_org`, and settle the
ledger at the estimate.
