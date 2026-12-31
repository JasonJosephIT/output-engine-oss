# Prompting for quick generation

Lessons from the engine's own runs (previs spikes, the two-drinks pilot, the Higgsfield pilot). Write plain
sentences, most important first. One subject, one action, one look.

## Image (Nano Banana Pro)

Build it in this order, skipping what doesn't apply:

1. **Subject:** who or what, with the Locked descriptors word for word (age, hair, wardrobe, product name and label).
2. **Action and pose:** what they are doing, where the hands are, where the eyes look.
3. **Setting:** place, time of day, the two or three props that matter.
4. **Framing:** shot size and lens ("medium close-up, 50 mm, eye level"), where the subject sits in frame,
   headroom. Explicit framing text is what makes framing stick.
5. **Light:** direction, quality, colour ("soft window light from camera left, warm").
6. **Style:** medium and finish ("photorealistic, natural skin texture", or the approved style prefix).
7. **Text in the image:** the exact words in quotes, and where they go. Keep it short.
8. **References, in order:** "Image 1 is the layout: keep its composition, pose and camera exactly. Image 2 is
   her face and outfit. Image 3 is the product label." The order you name must match the `--image` order.
9. **Must-nots:** one line ("no extra people, no watermark, no text other than the headline").

Known faults:
- "Keep the composition exactly" alone drifts at a distance: the camera pulls back and the subject slides
  off-centre. Add the framing line and the subject's position in frame.
- Reference images fix face and colour drift; words alone don't. Use one for any face or product that must match.
- Depth or line-art inputs lock layout, not look; the look comes from the words and the other refs.

## Video (Kling, Wan)

Write only what a camera would record: bodies, light, contact, sound. Keep it short: **about 250 words for
Kling, 120 for Wan**. Longer prompts drown the action. Each fact goes in once, in this order:

1. **Start:** what image 1 shows, and that the clip opens on it already moving ("open on image 1's composition
   exactly, already in motion"). No empty hold before the action.
2. **Geometry:** who stands where, in screen terms (left of frame, deeper background), what is off-frame where.
   A character's own left is not screen-left: write "turns to her OWN right" when you mean the body.
3. **Lens:** one lens for the shot, as a field of view: "lens locked at 47° (50 mm), no focal drift". Use
   84° for full-body action, 63° walking alongside, 47° medium or two-shot, 29° bust or hands, 18° held
   close-up, 12° insert. For a long lens add what it does: "strong compression, background thrown soft, not wide".
4. **Camera:** one register. **Locked-off** (tripod, or one very slow push; the default for dialogue and product),
   **gentle handheld** (floats on breath, settles and holds) or **heavy handheld** (jolts, corrects, never settles).
   Never two moves in one clip.
5. **Action, beat by beat with timing:** "0–2 s she lifts the glass to her lips; 2–4 s she holds, eyes on the
   window". **Every visible body acts in every beat**, even if the action is "holds still, breathing": a body
   you don't mention drifts, and a listener you don't mention starts talking. Head moves: eyes, then head,
   then chest a beat behind.
6. **Physics:** mass, contact, give, rebound. "The cushion sinks under her weight, the glass rings on the
   marble, her sleeve lags the turn. Nothing floats, nothing slides." Use numbers the model can read: km/h,
   cm, kg, metres.
7. **Acting:** emotions as muscles, never the word: "shoulders lift, jaw sets, exhales through the nose", not
   "she's stressed". Natural blinking. Eyes on a named target, never the lens.
8. **Locks:** "Same face, hair and outfit as the first frame throughout. Mouth closed." (or the exact words if
   they speak). Name what stays still: "feet, hips and the other hand stay still; nothing else in the room moves."
   With a `--last-image`, say the clip ends on it.

**Check before sending.** Show the user a short plain-text check: lens, camera register, beats with timing, who
moves, what is locked, word count. Then send the full prompt. After a change, resend the whole revised prompt,
never a patch.

Known faults:
- Kling may grab or move props it wasn't asked to touch: name what stays still.
- It rolls eyes up ahead of a head tilt, and negative prompts didn't fix it; keep tilts small or add a mid keyframe.
- A two-beat move ("whip then pause") needs a keyframe, not more words.
- Realistic people are fine on Kling. Seedance rejects them, and that filter is respected: don't route around it.
- Kling 4.0 (higgsfield) follows "nothing else moves" better than Kling 3.0 Std; use it when that matters.
- Wan drops anything past its first two or three sentences: put start, action and the lock first.

## Aspect by placement

| Placement | Aspect |
|---|---|
| Story, Reel, TikTok, Shorts | 9:16 |
| Feed post | 4:5 or 1:1 (Kling: 1:1) |
| Hero, YouTube, storyboard | 16:9 |
