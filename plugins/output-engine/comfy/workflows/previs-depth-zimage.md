# previs-depth-zimage

Blender previs control image (depth or line-art) → photoreal still with the previs layout locked.
Z-Image Turbo (6B, 8 steps) with the Fun ControlNet Union model patch (depth, canny, HED, pose, MLSD in one).
Flattened from Comfy's official template `image_z_image_turbo_fun_union_controlnet`; the template's Canny
pre-processor is dropped because Blender's `depth.png` / `lineart.png` are already clean control maps.

## Inputs

| Node | Field | Meaning |
|---|---|---|
| `1` LoadImage | `image` | Control image: `generated/previs/<id>/<shot>/depth.png` (near = white) or `lineart.png`. Its size sets the output size. |
| `8` CLIPTextEncode | `text` | Prompt (style prefix + locked descriptors + shot line). |
| `12` KSampler | `seed` | Seed (default 7). |
| `6` QwenImageDiffsynthControlnet | `strength` | Control strength, 1.0 = template default. Try 0.6–0.8 if the look is too flat. |

Render the control image at the target aspect (for example 1344×768); width and height should be multiples of 16.

## Outputs

`14` SaveImage → one PNG (`oe/previs-depth_*.png`).

## Cost and time (estimate, not yet run)

About 5–25 GPU-seconds including model load on an RTX PRO 6000 → **~$0.01–0.03** per image at
$0.00126/GPU-s. Today's equivalent, a Nano Banana Pro storyboard frame, is ~$0.14.

## Limits

No reference images, so faces, wardrobe and product graphics are not held across shots. Use it for layout-exact
drafts, background plates and variants; use `storyboard-qwen-edit` (or Nano Banana Pro) when identity matters.
