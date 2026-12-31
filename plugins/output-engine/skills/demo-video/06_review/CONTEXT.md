# 06_review — the gate

A fresh-context reviewer (a model or a person who did not write the run) checks the whole run against
the concept and the checklist and writes the verdict. Last stage; nothing is published from here.

## Reads

- [_shared/review-checklist.md](../_shared/review-checklist.md)
- `<run>/01_concept/output/concept.md`; every stage's `check.md`; `<run>/05_assembly/output/master.mp4`,
  `poster.jpg`, `share-copy.txt`, `master.json`; the run folder listing.

## Does

1. Run the whole-run tool check:
   `node _tools/check.mjs run <run> --concept <run>/01_concept/output/concept.json`
   (runs every stage check in order, plus every stage `check.md` gate, in one JSON).
2. Look at the master: a contact sheet of one settled frame per beat (from `03_screen_film/output/stills/`),
   the poster, and frames at 1 fps through the master for motion and audio. Play it if a player is
   available.
3. Score every item of `_shared/review-checklist.md`: pass, or a finding with severity
   P0 (cannot ship) / P1 (must fix before shipping) / P2 (worth fixing) / P3 (note). Name the
   file and timecode for every finding.
4. Write `<run>/06_review/check.md`:
   - line 1: `pass` only when the tool check is ok and there is no P0 or P1; otherwise `fail: <why>`
   - the tool's JSON
   - the checklist table (item -> pass / finding id)
   - findings, most severe first, and what to change
   - a one-paragraph delivery note: what the video is, files and paths, total spend, open items,
     and the first thing to change for a round 2.

## Writes

`<run>/06_review/check.md` only.

## Check

The human reads `06_review/check.md` and approves. Approved means a candidate deliverable: nothing is
posted, sent or deleted from this skill.
