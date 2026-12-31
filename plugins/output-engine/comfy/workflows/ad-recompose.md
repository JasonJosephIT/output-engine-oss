# ad-recompose

One approved design → the same design rebuilt for another aspect ratio. It is recomposed (background extended, elements
moved), not cropped. Nano Banana Pro partner node with the prompt from Comfy's official template
`templates_graphic_design_recomposer` (its Nano Banana 2 switch is dropped). A core resize then outputs Google's
exact pixel size.

## Inputs

| Node | Field | Meaning |
|---|---|---|
| `1` LoadImage | `image` | The approved design (key art or a finished ad). |
| `2` GeminiImage2Node | `aspect_ratio` | Generation ratio: `16:9`, `1:1`, `4:5`, `9:16`, ... (Gemini's list; no 1.91:1). |
| `3` ImageScale | `width`, `height` | Final size, centre-cropped. |
| `2` GeminiImage2Node | `seed`, `prompt` | Seed; the template prompt (override to add brand notes). |

One run per ratio. For Performance Max:

| Google slot | `aspect_ratio` | `width` × `height` |
|---|---|---|
| Landscape 1.91:1 | `16:9` | 1200 × 628 (crop trims ~7% top and bottom) |
| Square 1:1 | `1:1` | 1200 × 1200 |
| Portrait 4:5 | `4:5` | 960 × 1200 |

Don't use it for the 4:1 landscape logo: Gemini has no 4:1 or wider-than-21:9 ratio. Make that logo from the brand
kit's vector logo instead.

## Outputs

`4` SaveImage → one PNG at the exact size.

## Cost

Nano Banana Pro at 2K: ~34 credits ≈ **$0.16 per ratio**, so ~$0.48 for the three image slots. Partner node: the
job must send the Comfy API key in `extra_data.api_key_comfy_org`.
