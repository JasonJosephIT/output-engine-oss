# The screen-reveal demo format

What the format is, why the reference works, and the grammar every run follows.

## The reference (analysed 2026-12-21)

A public brand-identity reveal reel: 720x1280 vertical, 28.77 s,
30 fps, music-led, no voiceover. The reveal is framed as a first-person joke.

| Time (s) | What is on screen |
|---|---|
| 0.0-3.6 | Hook: one person on a phone selfie, looking up past the camera, top-centre white caption with a one-line joke about the logo. No product shown. |
| 3.6 | Hard cut to a dark, warm room: an open laptop sitting on a book on a woven desk mat, a glass at left in lamp light. Camera static. The screen does all the motion from here. |
| 3.7-6.0 | Logo build: a thin line draws, a dot glows, unfolds into a ring mark, then icon + wordmark lockup. |
| 6.0-9.5 | App icon / dock + dark app window grid with the brand mark. |
| 9.5-12.0 | Tagline on two short lines, with one word in the accent colour. |
| 12.0-15.0 | Colour card: full-bleed brand colour with its name and hex value. |
| 15.0-18.5 | Type specimen: the typeface name large, weight names, glyph rows, on light paper. |
| 18.5-21.5 | Second colour + large alphabet scroll; the lockup. |
| 21.5-24.5 | Logo mark tiled as a pattern grid, fading to dark on the right. |
| 24.5-28.8 | End application: the brand in use (a site/poster mockup with the tagline). |

Its audio is a trending track. Never reuse a trending track for a brand:
use licensed, royalty-free or original audio and record the licence in `concept.json`.

## Why it works

1. **The hook is a first-person joke with a promise.** One line, specific, no product; the brand is
   the payoff the viewer waits for. It buys the 3 seconds the reveal needs.
2. **The hard cut makes it real.** A believable warm-dark room (laptop, book, mat, glass, lamp)
   says "someone is really working on this" — not a flat mockup.
3. **The screen is crisp and always doing one thing.** One idea per beat, 2-3 s, large type.
4. **The beats form a system, not a list.** Mark -> idea -> colour -> type -> pattern -> application:
   the viewer feels they saw the whole brand.
5. **Static camera, moving screen.** No shaky or fancy camera; the screen carries all the motion.
6. **Sound carries the cut.** Cuts land on the music; there is no voiceover competing with the text.
7. **Any frozen frame looks like a poster.** Every beat is settled and postable.

## Grammar to follow

### Length and shape

- 18-32 s (default 24 s), vertical 9:16, 1080x1920, 30 fps.
- Hook 2-4 s -> hard cut to the device plate -> 5-8 screen beats of 2-3 s -> end card.
- 4 beats minimum: a logo build, an idea line, one system beat (colour, type or pattern), an end card.
  Product runs add one or two real-UI beats (the flow in use, a list, a result).

### Hook

- One or two short lines, first person, <= 12 words, complete on its own, approved copy only.
- Types: `talking-head` (a consented person says it; caption burned in top-centre), `text-card`
  (kinetic brand title card), `pov` (phone-style first-person shot + caption).
- Never show the product in the hook. Never invent a claim, a number or a testimonial.
- Hold the line long enough to read (about 0.3 s per word, counted from when the whole line is visible).

### Reveal plate

- Hard cut, no transition. Straight-on device (laptop default), screen facing the camera as a near-rectangle.
- A real room with warm, directional light and one or two honest props (book, mat, glass, lamp, plant).
- Camera static or a slow push/pan of at most 3% over the whole plate. The screen is dark before the film starts.
- See [_shared/production-rules.md](production-rules.md) for generated-still rules (still direction, casting).

### Screen beats

- Every beat has one idea and looks visibly different from its neighbours (dark/light, big type/image/diagram).
- The sequence tells the system story: mark -> idea -> colour -> type -> pattern -> product in use -> end card.
- Product beats show real UI (real screens, real labels, real copy) — never an invented mockup of something
  the product does not do.
- Keep one fixed margin (about 6-8% of the width), large type (headline >= 7% of screen height), and ample hold time.

### On-screen text

- Approved copy only. Each displayed line <= 6 words; <= 3 lines at once.
- Reading time: at least 0.3 s per word for every line, counted from when the whole line is on screen
  (`_tools/check.mjs concept` enforces this).
- One accent highlight per line at most. Body contrast >= 4.5:1, large display type >= 3:1.
- A colour card may show the brand's own name and hex value; nothing else gets raw code.

### End card

- Logo lockup, the line, the call to action and the URL. Hold long enough to read; the poster comes from a
  settled screen frame (not the hook).

### Sound

- `licensed-music`, `original` or `none` only. Record title, source, licence and cost in `concept.json`.
- Cut the screen beats on the pulse. Keep levels under -1 dBFS; the hook is silent unless it is a
  talking-head clip with dialogue (mixed over the bed at assembly).

## Anti-patterns

- A second talking-head cut in the middle of the reveal (it breaks the "screen world").
- More than one idea per beat; text that changes before it can be read; 6+ lines on screen.
- A camera that moves, shakes or zooms hard; a device seen from a steep angle.
- Generated stills with text or logos on the device; logos sent to an image model.
- Generic filler ("innovative solutions", "streamline your workflow") in place of the brand's own words.
- Copying the reference's shots, text, mark or audio.
