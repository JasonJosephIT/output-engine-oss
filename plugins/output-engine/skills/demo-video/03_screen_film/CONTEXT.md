# 03_screen_film — what plays on the screen

Builds the brand/product film that plays inside the device screen: one self-contained HTML page whose
every frame is a pure function of time, captured frame by frame and encoded to mp4.

## Reads

- `<run>/01_concept/output/concept.json` (`screen_beats`, `hook.end`, `duration_s`).
- `<run>/02_scene_plate/output/scene.json` (screen aspect and size).
- `<org>/brand-kit/DESIGN.md`, the logos and photos beside it, `brand-files.json` (rights, logo
  SVGs); real site/app UI (source in the repo or screenshots) for product beats.
- `_shared/format-grammar.md`, `_shared/production-rules.md`; [_templates/film.json](../_templates/film.json).

## Does

1. Size the film canvas to the plate screen's aspect (16:10: 1280x800). The flat film is also a
   usable standalone screen recording.
2. Build `output/screen-film.html`: one file, inline CSS/JS/SVG, local fonts and images (no network,
   no CDN). Use the real brand tokens, the logo SVG from the brand kit and approved copy only.
   Expose:
   - `window.__ready` — a Promise (or truthy value) resolved when fonts and images are loaded;
   - `window.renderAt(t)` — sets the page to film time `t` seconds (pure: same `t`, same frame; no
     animation timers or CSS animations);
   - `window.__duration` — film length in seconds (`duration_s - hook.end`).
   Beat times are `concept.screen_beats[].start - hook.end`.
   Series ideas per [_shared/format-grammar.md](../_shared/format-grammar.md): logo build, idea line,
   colour card, type specimen, pattern/motifs, real product UI, end card (logo + line + CTA + URL).
3. Render a still at every beat midpoint (plus first and last frame) into `output/stills/` and look
   at each: no overflow or collision, every line fits and reads, contrast is fine, it is the current
   brand (palette + logo version).
4. Render the film:
   `node _tools/frames.mjs --root <output> --html screen-film.html --out frames --fps 30 --duration <film_s> --width 1280 --height 800`
   then encode `output/screen-film.mp4` (libx264, yuv420p, 30 fps):
   `ffmpeg -y -framerate 30 -i frames/frame_%05d.jpg -vf "scale=in_range=full:out_range=tv,format=yuv420p" -color_range tv -c:v libx264 -r 30 -crf 18 -preset slow output/screen-film.mp4`
   (the range filter matters: JPEG frames encode as full-range `yuvj420p` without it, and the check warns).
5. Write `film.json` (from [_templates/film.json](../_templates/film.json)): `html`, `video`,
   `width`, `height`, `fps`, `duration_s`, `offset_s` (= hook.end), `beats` (`[{id, start, end}]`,
   absolute seconds like the concept), `assets`.

## Writes

`<run>/03_screen_film/output/`: `screen-film.html`, `film.json`, `screen-film.mp4`, `still-<beat>.jpg`
proof stills in `stills/`, `frames/` (working), `check.md`.

## Check

    node _tools/check.mjs film <run>/03_screen_film/output

(ffprobes the mp4; compares beats, offset and duration with the concept; checks the page exposes
`renderAt` and `__ready`; checks a still exists per beat.)

Then `<run>/03_screen_film/check.md`: line 1 `pass`/`fail: <why>`; the tool's JSON; judgement — read
every still: each line readable (>= 0.3 s per word), current brand tokens and logo, approved copy
only, no clipped text.

Gate: the human approves the film stills (or sends fixes) before assembly.
