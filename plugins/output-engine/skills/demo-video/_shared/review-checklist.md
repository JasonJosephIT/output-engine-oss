# Final review checklist

The fresh-context reviewer scores every item at 06_review. A **P0** cannot ship; a **P1** must be
fixed before shipping; P2 is worth fixing; P3 is a note.

## Hook (0 to hook.end)

- [ ] Understandable to a stranger with no sound: the caption carries it.
- [ ] One or two complete lines, exact approved copy, <= 12 words, holder per word >= 0.3 s.
- [ ] It is the line from `concept.json` (`hook.line`), nothing silently reworded.
- [ ] A consented person (consent recorded) or a brand title card; no third-party clip.
- [ ] First frame is strong as a thumbnail; no black or half-loaded frame at 0.0 s.

## Plate (hook.end to end)

- [ ] Warm, believable real-room scene; device straight-on; no gibberish text or logos on the device.
- [ ] The film sits exactly inside the screen corners across the whole shot (no spill, no gap).
- [ ] Camera static or <= 3% drift; no shake, no visible jump.
- [ ] Generated stills followed the rules (house still direction, two passes, explicit casting, no hex in prompt).

## Screen film

- [ ] One idea per beat, visibly different neighbours, beats 2-3 s (1.5-6 s tolerated).
- [ ] Every line readable: >= 0.3 s per word, <= 6 words a line, no overflow or clipping, contrast OK.
- [ ] Brand tokens, fonts and logo are the current ones (palette version, logo version, light/dark).
- [ ] Real product UI where product is shown; approved copy only; no invented claims, prices, testimonials.
- [ ] End card: logo, line, CTA, URL — held long enough to read.
- [ ] Correct language and spelling for the target locale (spelling variants, diacritics).

## Audio and pacing

- [ ] Audio kind in concept.json is licensed-music, original or none; licence recorded.
- [ ] Cuts land on the pulse; no clipping (peak under -1 dBFS); dialogue (if any) sits above the bed.
- [ ] Duration within 0.4 s of `concept.duration_s`; no dead air or abrupt cut at the end.

## Export and package

- [ ] `master.mp4`: 1080x1920 (or concept format), 30 fps, h264/yuv420p, audio track when audio.kind is not none, faststart.
- [ ] `poster.jpg` is a settled screen frame (not the hook), 1080x1920.
- [ ] `share-copy.txt`: 1-3 specific sentences, ready to post, no "excited to share".
- [ ] Every stage `check.md` first line is `pass`; sidecars present for every generated/downloaded file.
- [ ] Spend: sum in `master.json` spend entries <= approved `paid_calls_estimate_usd`.

## Delivery note

One paragraph in `06_review/check.md`: what the video is, the files and where they are, total spend,
open items, and the single thing to change first if the human wants a round 2.
