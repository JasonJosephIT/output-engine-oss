# The demo-video skill lives in Output Engine

Status: accepted (2026-12-21)

A screen-reveal demo video (a 2-4 s hook, then a device in a real room playing a brand/product film
on its screen; see `plugins/output-engine/skills/demo-video/_shared/format-grammar.md`) needs a brief
and approved copy, the brand kit and its file rights, locked cast, optional paid generation through
the spend gate, real UI assets, and an ffmpeg export. Output Engine already owns all of these:
org -> project -> job, `brand-kit/` + `brand-files.json`, `cast/`, the bridge skills and the spend
gate, and the app's Generate tab. So the process was added as an Output Engine skill, `demo-video`,
written as an ICM workspace (numbered stages with contracts, `_shared/` references, `_templates/`,
`_tools/`), with a `generate/demo-video` template.

Design Studio was the alternative and was rejected as the home: it runs a multi-candidate UI
prototype tournament over design-native skills (fresh-context creators build interactive prototypes,
critics score them). It produces design directions and prototypes, not video, and has no spend gate
or media pipeline. It stays usable upstream: a studio run could pick between competing demo
concepts, and the winner is then produced here.

The cost: demo-video lives inside the output-engine plugin folder, so it ships with the plugin
version (0.15.0) and its checks run under `node --test plugins/output-engine/test/`. A run's outputs
stay in the project folder (`<project>/generated/demo-video/<slug>/`), so the skill holds no run data.
