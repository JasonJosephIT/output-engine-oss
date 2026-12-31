# brand-icons-grid

One style-reference icon + a brand description → 9 matching icons. Use them on the landing pages, one per sitelink
page, and in callout graphics. Nano Banana Pro draws a 3×3 grid (prompt from Comfy's
`templates-3x3_grid_brand_icons`). Core nodes then cut it into nine 1024 px tiles, replacing the template's
custom SimpleMath and ImageBatchMulti nodes.

## Inputs

| Node | Field | Meaning |
|---|---|---|
| `1` LoadImage | `image` | Style reference: one icon in the look you want (flat, line, isometric...). |
| `2` GeminiImage2Node | `prompt` | Template prompt; replace `DESCRIPTION` with the brand and the 9 things to draw (e.g. the 6 sitelink pages + 3 themes). |
| `2` GeminiImage2Node | `seed` | Seed. |

## Outputs

- `14` SaveImage → 9 PNGs, 1024 × 1024 (`oe/icon_*`), row by row.
- `15` SaveImage → the full grid (`oe/icon-grid_*`) for review.

The cut assumes even 3 × 3 cells. If the model draws uneven cells, use the grid output and crop by hand.

## Cost

Nano Banana Pro at 4K: ~61 credits ≈ **$0.29 per grid** (9 icons). Partner node: send the Comfy API key in
`extra_data.api_key_comfy_org`. For editable SVG versions, use `icon-vector-recraft`.
