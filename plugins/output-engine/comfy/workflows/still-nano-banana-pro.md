# still-nano-banana-pro

Nano Banana Pro still from a prompt and up to three images, in order. This is the Comfy replacement for
a direct OpenRouter call. Use it for storyboard frames, look references and hero images.
Gemini partner node. The two extra images are padded to image 1's size so the three can travel as one batch.

## Inputs

| Node | Field | Meaning |
|---|---|---|
| `1` LoadImage | `image` | Image 1. For a storyboard frame: the previs frame, with the prompt saying "keep image 1's composition exactly". |
| `2`, `3` LoadImage | `image` | Images 2 and 3: look references (person, product). For fewer than three, point the spare nodes at image 1's file. |
| `8` GeminiImage2Node | `prompt` | Prompt (style prefix + shot line). Refer to inputs as image 1/2/3. Leave hero images out of per-shot calls. |
| `8` GeminiImage2Node | `aspect_ratio` | `16:9` default; also `1:1`, `4:5`, `9:16`, `auto`, ... |
| `8` GeminiImage2Node | `resolution` | `1K` (default, matches the old OpenRouter calls), `2K`, `4K`. |
| `8` GeminiImage2Node | `seed` | Seed. Not deterministic. |

## Outputs

`9` SaveImage → one PNG.

## Cost

~34 credits at 1K or 2K ≈ **$0.16 per image** (OpenRouter was ~$0.14); 4K ≈ $0.29. Partner node: the job must send
the Comfy API key in `extra_data.api_key_comfy_org`, and the ledger must settle it at the estimate (GPU time is
near zero).
