# video-composite-person

Cut a person out of one video and lay them over another video (the "plate"). SAM3.1 tracks the person by text
prompt and gives a matte per frame; core `ImageCompositeMasked` pastes them onto the plate in the same screen
position. Core nodes only. No relighting: for a match that reads as one shot, run the result through a relight or
harmonise step (see the research doc).

## Inputs

| Node | Field | Meaning |
|---|---|---|
| `1` LoadVideo | `file` | Subject video (for example the output of `video-replace-person-scail2`). |
| `2` LoadVideo | `file` | Plate video: sets output size, fps and audio. |
| `10` CLIPTextEncode | `text` | What to lift out, as SAM3 text (default "person"). |
| `5`, `7` ImageFromBatch | `length` | Frames used from each video (81). Keep both equal. |
| `14` ImageCompositeMasked | `x`, `y` | Offset of the subject on the plate (0,0 = same place as in its own frame). |
| `13` GrowMask | `expand` | Edge choke in pixels (−2). More negative removes halos. |

The subject is scaled and centre-cropped to the plate's size, so both clips should share an aspect ratio.

## Outputs

`16` SaveVideo → MP4 (`oe/composite_*.mp4`) with the plate's audio and fps.

## Cost and time (estimate, not yet run)

SAM3 tracking plus compositing for 81 frames takes about 10–40 GPU-seconds: **~$0.01–0.05**. For comparison,
Bria's partner-node background removal costs ~$0.25 per 5 s, and Beeble SwitchX (relights the person into a new
scene) ~$0.57 per 5 s at 720p.
