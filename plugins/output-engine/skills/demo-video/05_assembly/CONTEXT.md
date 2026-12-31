# 05_assembly — composite, sound, export

Composites the film into the plate screen, joins the hook, adds the audio and exports the master.

## Reads

- `concept.json` (`format`, `duration_s`, `hook.end`, `audio`, `end_card`), `scene.json`,
  `film.json`, `hook.json`; [_templates/composite.html](../_templates/composite.html);
  `_shared/production-rules.md`.

## Does

1. Copy [_templates/composite.html](../_templates/composite.html) to `<run>/05_assembly/composite.html`.
   Make `<run>/05_assembly/assets/` with a copy of `plate.png`, `screen-film.html` and any files the
   film needs (the page is served from this folder, so everything stays inside it). Fill the
   `window.__CONFIG__` block at the top of the page: `plate`, `film`, `width`, `height`, `fps`,
   `duration` (the plate segment length = `duration_s - hook.end`), `quad` (from scene.json),
   `camera`, `plateSize`. The page draws the plate, puts the live film (its `renderAt(t)`) inside the
   quad, and applies the camera drift as a pure function of time. It exposes `__ready` and `renderAt`.
2. Capture the plate segment at the concept format:
   `node _tools/frames.mjs --root <run>/05_assembly --html composite.html --out frames --fps <fps> --duration <segment_s> --width <w> --height <h>`
3. Encode `composite.mp4` from `frames/` (libx264, yuv420p, 30 fps):
   `ffmpeg -y -framerate 30 -i frames/frame_%05d.jpg -vf "scale=in_range=full:out_range=tv,format=yuv420p" -color_range tv -c:v libx264 -r 30 -crf 18 -preset slow composite.mp4`
   then join hook + composite and add audio. No audio bed:
   `ffmpeg -y -i <run>/04_hook/output/hook.mp4 -i composite.mp4 -filter_complex "[0:v][1:v]concat=n=2:v=1:a=0[v]" -map "[v]" -c:v libx264 -pix_fmt yuv420p -r 30 -crf 18 -preset slow -movflags +faststart output/master.mp4`
   With a music bed: add `-i <audio file>` and `-map 2:a -c:a aac -b:a 192k -ar 48000 -shortest`
   (beside the same `-map "[v]"`). If the hook carries dialogue, keep the hook's audio and mix it
   over the bed with `amix` (dialogue full, bed about -12 dB); listen to the result.
4. Poster: the strongest settled screen frame (a screen beat or the end card — not the hook), saved
   as `output/poster.jpg`, 1080x1920 (concept format). Do not replace frame 0 of the master.
5. `output/share-copy.txt`: 1-3 sentences, specific, ready to post, matching the tone; no "excited
   to share". `output/master.json` (from [_templates/master.json](../_templates/master.json)):
   files, duration, format, audio, `concat`, `spend` (every paid call this run).

## Writes

`<run>/05_assembly/`: `composite.html`, `assets/`, `frames/`, `composite.mp4`, `output/master.mp4`,
`output/poster.jpg`, `output/share-copy.txt`, `output/master.json`, `check.md`.

## Check

    node _tools/check.mjs master <run>/05_assembly/output

(ffprobe: dims, fps, codec, duration within 0.4 s of the concept, audio stream when audio.kind is
not none; poster, share copy and master.json present; spend within the estimate.)

Then `<run>/05_assembly/check.md`: line 1 `pass`/`fail: <why>`; the tool's JSON; judgement — watch
the whole master once: no jump at the hook cut or the beat cuts, audio in sync and not clipping.
