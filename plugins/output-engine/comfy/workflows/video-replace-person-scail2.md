# video-replace-person-scail2

Swap the person in a video for a new person from one reference image. Motion, timing and camera come from the
driving video; the new person's look comes from the image. SCAIL-2 (Wan 2.1 14B, int8) in replacement mode, with
SAM3.1 tracking both people by text prompt, so no hand-drawn masks. Flattened from Comfy's official template
`video_wan21_scail2_character_replacement_int8` (base pass only; its 6-step lightx2v switch is on). Core nodes only.

## Inputs

| Node | Field | Meaning |
|---|---|---|
| `1` LoadVideo | `file` | Driving video: the clip with the person to replace. |
| `2` LoadImage | `image` | The new person: a full-body or three-quarter image on a plain background works best. |
| `7` CLIPTextEncode | `text` | Who to replace, as SAM3 text ("woman", "man in red jacket"). |
| `20` CLIPTextEncode | `text` | Scene prompt describing the new person in the shot. |
| `25` SamplerCustom | `noise_seed` | Seed (default 7). |
| `4` ImageFromBatch | `batch_index`, `length` | Window of driving frames: 81 from frame 0. |
| `5` ImageScale + `22` WanSCAILToVideo | `width`, `height` | 896×512 (16:9, multiples of 32). Change both together. |

## Writing the two prompts

**Who to replace (`7`).** Name the person by screen position as well as look, so SAM3 picks the right one when
there are two: "woman on the left in the red jacket", not "woman". Check the first frame before writing it.

**Scene prompt (`20`).** Short plain prose, in this order:

1. What the video controls: "The driving video controls this person's movement, timing and the camera, nothing
   else. Their face, hair and outfit come from the reference image."
2. The mouth lock, one of three, chosen before writing (ask the user if unsure, never guess the words):
   - closed: "Nobody speaks or mouths a word at any point; mouths stay closed or part only to breathe."
   - exact words: "They say only these words, at the same moments as in the video: "...". Every other mouth
     stays closed." Take the words from the user or a transcript.
   - match: "The mouth follows the driving video's mouth movement exactly, and nothing else is mouthed."
3. The new person: the character sheet's Locked descriptors, word for word.
4. Physics on the real surface: "real bodyweight on the wooden floor, contact shadows, hair and sleeves lag
   the turns; nothing floats, nothing slides."
5. Population: "No one else appears in the frame" (or the exact people who do). Unmentioned extras get invented.

**Two people, both replaced:** run one pass per person, each naming its own screen position. Give each a
different movement quality in its scene prompt ("sits behind the beat, weight low" against "hits each shape and
stops dead") so the two never read as clones of each other.

## Outputs

`28` SaveVideo → MP4 (`oe/replace-person_*.mp4`), at the driving video's fps, without audio.

## Length

One pass is 81 frames: about 3.4 s at 24 fps. Longer clips need the template's "extend" pass. That pass is the same
graph with `previous_frames` set to the last output, `previous_frame_count` 5 and `video_frame_offset` taken
from the previous pass. Chaining passes belongs in the adapter or the job; it is not in this file.

## Cost and time (estimate, not yet run)

About 60–150 GPU-seconds per 81-frame pass, including SAM3 tracking and model load: **~$0.08–0.19 per pass**.
For comparison, Kling O3 video edit is ~$0.63 per 5 s at 720p.

## Use only with rights

Only replace people in footage we own or have rights to, and only with likenesses we are cleared to use.
