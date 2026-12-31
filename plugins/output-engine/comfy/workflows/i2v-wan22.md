# i2v-wan22

Storyboard frame → 5 s 720p clip. Wan 2.2 I2V 14B (fp8, high/low-noise pair) with the lightx2v 4-step LoRAs.
Draft-tier alternative to Kling 3.0 Std (`kwaivgi/kling-v3.0-std` on OpenRouter, $0.42 per 5 s 720p).
Flattened from Comfy's official template `video_wan2_2_14B_i2v` with its 4-step switch on
(4 steps, cfg 1, split at step 2).

## Inputs

| Node | Field | Meaning |
|---|---|---|
| `1` LoadImage | `image` | First frame (storyboard frame). Centre-cropped to the size below. |
| `10` CLIPTextEncode | `text` | Motion prompt (camera and action only; the frame carries the look). |
| `13` KSamplerAdvanced | `noise_seed` | Seed (default 7). |
| `12` WanImageToVideo | `width`, `height` | 1280×720 default. Use 832×480 for cheaper drafts. |
| `12` WanImageToVideo | `length` | Frames, 4n+1. 81 at 16 fps (`16` CreateVideo `fps`) = 5 s. |

## Outputs

`17` SaveVideo → one MP4 (`oe/i2v-wan22_*.mp4`), H.264, no audio.

## Cost and time (estimate, not yet run)

Comfy's own figure is ~11 credits ($0.05) for this template at 640×640, 81 frames, 4 steps. 1280×720 has
2.25× the pixels and attention grows faster than that, so expect **~$0.15–0.25** and 2–4 minutes at 720p,
~$0.05 at 832×480. Kling 3.0 Std stays the default until a side-by-side shows Wan holds faces and glass.

## Check before first run

`SaveVideo` takes its codec as the dynamic sub-input `format.codec`. If Cloud's `/api/object_info` shows a
different shape, adjust node `17` (or swap in `SaveWEBM`).
