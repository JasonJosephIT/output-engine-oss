# storyboard-qwen-edit

Previs frame + two look references → storyboard frame. The open-model counterpart of our Nano Banana Pro
storyboard call (previs frame as image 1, woman and drink refs after it).
Qwen Image Edit 2511 (fp8) with the Lightning 4-step LoRA. Flattened from Comfy's official template
`image_qwen_image_edit_2511` with its "Lightning" switch on.

## Inputs

| Node | Field | Meaning |
|---|---|---|
| `1` LoadImage | `image` | Image 1, layout: the previs `beauty.png`. Output keeps its framing and aspect (scaled to ~1 MP). |
| `2` LoadImage | `image` | Image 2, look reference A (person). |
| `3` LoadImage | `image` | Image 3, look reference B (product). |
| `11` TextEncodeQwenImageEditPlus | `prompt` | Prompt. Refer to inputs as "image 1/2/3", e.g. "Keep image 1's camera, layout and lighting exactly. The woman is the woman from image 2; the drinks are the lemonade from image 3." |
| `16` KSampler | `seed` | Seed (default 7). |

Only one reference? Point node `3` at the same file as `2`, or delete node `3` and the `image3` input of nodes
`11` and `12`. Leave the hero image out, as with Nano Banana Pro (it pulled every shot to the hero's framing).

## Outputs

`18` SaveImage → one PNG (`oe/storyboard_*.png`).

## Cost and time (estimate, not yet run)

About 8–30 GPU-seconds including load → **~$0.01–0.04** per frame, against ~$0.14 for Nano Banana Pro.
Quality against Nano Banana Pro is unknown: the shortlist's first paid test is a side-by-side on the two-drinks shots.
