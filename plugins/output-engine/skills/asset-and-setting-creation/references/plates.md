# Plate prompts (settings and scenes)

How to write the prompt for a location plate, a person placed in a location, a matching angle, or an edit to an
existing plate. Model-agnostic: it works for Nano Banana Pro on Comfy and through quick-generate.

## Plan first, silently

Decide these before writing a word. None of them appear in the prompt as labels or numbers.

1. Camera: position, height, what it looks at, how wide.
2. Subject and placement: what the eye lands on and where it sits (left third, right third, centred only when the
   space is symmetrical). Moving things get room ahead of them. Several figures sit at different depths, not in a row.
3. Visible detail: only what this camera can resolve (next section).
4. World: the place as materials and wear, not an inventory of architecture.
5. Light and air.
6. Capture: lens feel, grain, grade.

## Only what the camera can see

For every detail ask: at this distance and lens would a real lens resolve it? Would it survive the motion? Is
there enough light to see it? If any answer is no, cut it. A car at 60 m at speed is a silhouette, colour blocks
and headlight bloom, not badge lettering. A face lit by one small source at night is shape and eye glints, not pores.

## The prompt: five paragraphs of plain prose

No headers, no coordinates, no rule lists inside the prompt. Write like a cinematographer describing a real frame.

1. **Opening shot.** One sentence: medium, framing, place and time, camera position and height, what the frame holds.
2. **No on-screen text.** "No captions, subtitles, titles, watermarks, logos laid over the image, timecode, UI or
   borders anywhere in the image."
3. **The world.** Materials, wear, weather on surfaces, set dressing that earns its place, with positions
   ("in the deeper background camera-right"). With a location reference attached: "the location carries exactly
   from image N", then spend the words on the moment. For a plate with people, a people paragraph comes first:
   who, where, doing what, described by build, hair and wardrobe (the sheet's Locked descriptors), never by name
   or age word.
4. **Focal point and light.** What the eye lands on, and how light arrives (rules below).
5. **Capture.** Lens by feel and field of view ("a long lens pressing the planes together"), never a make or
   model. Grade and grain in look words. Close with one realism sentence; that is the only place negations go
   ("no CGI look, no plastic surfaces, no oversharpening").

Never write the aspect ratio in the prompt; set it on the workflow. Never name a character in the prompt. In-world
text (a sign, a label) is a physical object in paragraph 3: shape, material, placement, and the exact words in
quotes.

## Light

Light is direction, quality and temperature, never a fixture or brand of lamp. Every plate says:

- where the main light comes from, relative to camera and subject;
- its quality: hard and raking, soft and wrapping, broad and even, small and pointed;
- its temperature, and where two temperatures meet;
- what it catches and where it stops.

Every colour needs a source. An accent colour with nothing in frame producing it will not render: tie it to a
surface or something that glows (a window, a sign, a screen).

## Air

Air fills the whole frame, foreground included, as density that softens with distance. Never write fog, mist,
haze banks, light rays or floating particles: generators draw those as shapes. Thin in a clean interior, moderate
outdoors, heavier at night or in weather.

## Plate types

| Type | What | Workflow |
|---|---|---|
| A, environment | The empty location. The widest one becomes the master. | `still-nano-banana-pro` with a previs frame or ref as image 1; a lone first plate can go through quick-generate |
| B, people in scene | Characters placed in the location. Character sheet + approved master as images. Say which side the light lands on each face. | `still-nano-banana-pro` |
| C, coverage | More angles of one location that must cut together. Get the master approved first. Each angle attaches the master and says where it stands relative to it ("the reverse, looking back toward where the master was shot"). Rewrite the light for the new angle: a source camera-right in the master is camera-left on the reverse. Time, weather, surfaces and dressing stay identical. | `still-nano-banana-pro` |
| D, edit | A change to an existing plate. Never a full rewrite of the scene: that drifts the whole frame. | `storyboard-qwen-edit` (cheap) or `still-nano-banana-pro` with the plate as image 1 |

An edit prompt has three plain parts:

- **Target:** exactly what changes, located by position and description.
- **Change:** what it becomes, with material, colour and light matching the scene.
- **Protected:** everything that stays: composition, camera, lens, light direction and temperature, every other
  surface, every person's pose and identity. "Match the existing grain, contrast and colour."

## Check before sending

Show the user a short plain-text check first: plate type, camera, subject placement, light (direction, quality,
temperature), air, references attached. After the user approves a plate, small tweaks skip the check, but always
resend the full revised prompt, never a one-line patch.
