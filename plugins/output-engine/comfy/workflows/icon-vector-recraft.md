# icon-vector-recraft

Text → one editable SVG icon or illustration in the brand palette. Recraft V4.1 vector with
Recraft colour controls. Flattened from Comfy's `api_recraft_vector_gen`, with the newer V4.1 model and the template's
muted palette nodes switched on.

## Inputs

| Node | Field | Meaning |
|---|---|---|
| `4` Recraft V4 vector | `prompt` | What to draw, e.g. "simple line icon of a paper plane, 2 px stroke, no text". |
| `4` Recraft V4 vector | `seed` | Seed. |
| `4` Recraft V4 vector | `model`, `model.size` | `recraftv4_1_vector`, `1024x1024`. |
| `1`, `2` RecraftColorRGB | `r`, `g`, `b` | Palette. Defaults are example brand colours #336699 and #DDDDDD. Chain more colours through `recraft_color`. |

## Outputs

`5` SaveSVGNode → one SVG (`oe/icon-svg_*`).

## Cost

Recraft V4.1 vector: 24.14 credits ≈ **$0.11 per SVG**. Partner node: send the Comfy API key in
`extra_data.api_key_comfy_org`.
