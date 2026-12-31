# character-sheet-nbp

Three-panel character sheet from an approved face lock: panel 1 face chest-up, panel 2 full body front with the
head out of frame, panel 3 full body rear. Each panel is its own Nano Banana Pro call with the face as its only
reference, then core `ImageStitch` joins them left to right. Use it for station 3 of the character-creation skill,
after the user has approved the face lock and the outfit text. Gemini partner node.

## Inputs

| Node | Field | Meaning |
|---|---|---|
| `1` LoadImage | `face` | The approved face lock (from quick-generate, or an upload with rights). Required. |
| `2` GeminiImage2Node | `prompt_face` | Panel 1 prompt: chest-up, facing camera, neutral expression. |
| `3` GeminiImage2Node | `prompt_front` | Panel 2 prompt: full body front, frame cut at the chin, wardrobe from the sheet. |
| `4` GeminiImage2Node | `prompt_rear` | Panel 3 prompt: full body from behind, same wardrobe, hair from the back. |
| `2`–`4` | `seed` | One seed for all three panels (default 7). Not deterministic. |
| `2`–`4` | `resolution` | `2K` default; `1K` for drafts. |

Every panel prompt has the same three parts, in order:

1. "The person in image 1" plus the sheet's Locked descriptors word for word (for a variant, that variant's).
2. The panel line (above).
3. The plate line: "Flat 18% neutral gray background, seamless, no floor line. Shadowless, even, frontal studio
   light, no rim light, no colour cast. Neutral, sharp, no film grain, no vignette, no text, no props."

Why headless: a second full face in the same sheet drifts from the lock, and generators then average the two.
The face lives only in panel 1.

## Outputs

`7` SaveImage → the stitched sheet (`oe/character-sheet_*.png`). `8`–`10` → each panel on its own, for use as
separate references later.

## Cost

Three Nano Banana Pro calls at 2K: ~34 credits each ≈ **$0.48 per sheet** (charged at the estimate; pass
`--estimate 0.48`). Not yet run on Comfy Cloud.
