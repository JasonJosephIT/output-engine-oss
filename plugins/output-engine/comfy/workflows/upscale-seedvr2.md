# upscale-seedvr2

Final still → 2× upscale with detail restoration. SeedVR2 7B (int8), one diffusion step, colour matched to the
input. We have no upscaler today (Nano Banana Pro frames are ~1376×768). Flattened from Comfy's official
template `utility_seedvr2_7b_int8_upscale_image`; its resize node is replaced by core `ImageScaleBy` and its
optional alpha join is dropped.

## Inputs

| Node | Field | Meaning |
|---|---|---|
| `1` LoadImage | `image` | Image to upscale. |
| `2` ImageScaleBy | `scale_by` | Factor (default 2.0; 1376×768 → 2752×1536). The template uses 4; 2 is enough for 1080p/1440p delivery. |
| `8` KSampler | `seed` | Seed (default 7; fixed is fine). |
| `10` SeedVR2PostProcessing | `color_correction_method` | `lab` (most faithful), `wavelet`, `adain` or `none`. |

## Outputs

`11` SaveImage → one PNG (`oe/upscale_*.png`).

## Cost and time (estimate, not yet run)

About 10–40 GPU-seconds for a 2× of a 1 MP frame → **~$0.01–0.05**. Partner alternatives on Comfy: Magnific
~36 credits ($0.17) per 2× step, Clarity Crystal ~5 credits ($0.02).
