# video-reframe-kling

16:9 video → 9:16 or 1:1, with the new area generated rather than letterboxed. A core pad node puts the frames on a
white canvas of the target size, and Kling 3.0 Omni video edit outpaints the white borders. Flattened from Comfy's
`template_horizontal_vertical_extension`; its LayerStyle, masquerade and JW custom nodes are replaced by core
`ResizeAndPadImage`.

## Inputs

| Node | Field | Meaning |
|---|---|---|
| `1` LoadVideo | `file` | The 16:9 source. |
| `2` Video Slice | `start_time`, `duration` | Window to reframe. **Kling edit takes 3–10 s of input**, so a 15 s video is two runs (0–10 s, then 10–15 s), joined in post. |
| `4` ResizeAndPadImage | `target_width`, `target_height` | Canvas: 1080 × 1920 for 9:16, 1080 × 1080 for 1:1. Each side must be 720–2160. |
| `6` Kling edit | `prompt` | Outpaint instruction (default keeps footage unchanged). |
| `6` Kling edit | `resolution`, `seed` | `720p` (std) or `1080p` (pro); seed. |

## Outputs

`7` SaveVideo → MP4 with the source audio.

## Cost

Kling 3.0 Omni edit: 26.59 credits/s at 720p, 35.45 at 1080p → **~$1.26 per 10 s at 720p**, ~$1.89 for a 15 s video
in two runs. Unverified: that the output keeps the padded canvas's aspect ratio. Check it on the first run. Partner
node: send the Comfy API key in `extra_data.api_key_comfy_org`.
