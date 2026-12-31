---
name: product-model
description: This skill should be used when the user asks to "build a 3D product model", "model this product", "make the product glb", "create a 3D prop", "update the product model", or "check the 3D model" in an Output Engine brand kit or project folder. It builds parametric, strictly watertight .glb 3D models with Sculta (CLI), verifies dimensions and craftsmanship lint, and prepares named material slots for Blender lighting, refraction, label binding, and shadow-catcher renders.
---

# Product 3D modeling (Sculta)

Sculta builds all physical 3D product, packaging, prop, and custom-ingredient meshes. **Blender is never used to model geometry by hand** — Blender handles only Cycles lighting, transparent shadow-catcher passes, glass/liquid refraction, label texture binding, pour/scatter physics, and MPFB human bodies.

Always drive Sculta through `scripts/model.mjs` (relative to this skill). It prints JSON on stdout and exits non-zero with a one-line error on stderr (exit 2 = `sculta` missing, exit 3 = strict watertightness failure). Never bypass `--strict`.

```sh
S="<skill-dir>/scripts/model.mjs"
node "$S" status
node "$S" spec [deform|curves|uv|remesh|scene]
node "$S" lint model/<slug>.sculta
node "$S" build model/<slug>.sculta \
  --out model/<slug>.glb \
  --preview model/preview.png \
  --dimensions "66x66x210 mm"
```

## 1. Gate & inputs

1. Run `node "$S" status`. If it exits 2, tell the user to install `sculta-3d` (`npm install -g sculta-3d`, or set `SCULTA` to a native binary) and stop.
2. Read the product's truth before modeling:
   - Brand kit product: `product.md` (`dimensions:`, materials, finish, locked descriptors), `label/` (dieline / approved label art), and `refs/` (reference photos).
   - Campaign prop/product: `assets/<slug>/asset.md` and `refs/`.
3. Never invent product dimensions, shapes, or brand colours. If `dimensions:` or shape references are missing, record `TBD` / `NONE UPLOADED — BLOCKER` and ask the user before guessing.

## 2. Modeling conventions (mandatory for Blender handoff)

Every `.sculta` file must obey these five rules so `render/build_scene.py` and `scene-blocking/scripts/previs.py` consume the `.glb` with zero manual fixes:

1. **Units:** Start with `units("mm")` (matching `product.md`). Sculta automatically scales `.glb` exports to real **metres** (`1 unit = 1 m`).
2. **Orientation & grounding:** Right-handed Z-up; base resting flat on **`z = 0`**; front label panel facing **`-Y`** (Blender's `front` camera sits on `-Y`).
3. **Clean part naming:** Prefix temporary cutters/helpers with `_` (`_cut`, `_inner`) so only finished parts export. Always let `model.mjs build` export with `--scene`.
4. **Reserved material names for Blender:**
   - `label_wrap` — cylindrical wrap band around Z; `render/build_scene.py` automatically binds `label/<art>.png` with cylindrical UVs centered on `-Y` when no image texture is embedded.
   - `label_front` / `label_back` — flat front (`-Y`) or back (`+Y`) panel; `build_scene.py` automatically binds `label/<art>.png` with clamped planar UVs.
   - `glass` / `liquid` — set `transmission=0.88..0.95, ior=1.5` (glass) or `ior=1.33` (liquid) in `mat(...)`; glTF 2.0 `KHR_materials_transmission` + `KHR_materials_ior` transfer directly into Cycles Principled BSDF.
5. **UTF-8 without BOM:** Save `.sculta` as plain UTF-8 (`model.mjs` strips BOMs automatically).

Starter recipes for cans, glass bottles, jars, cartons, tubes, and pouches live in `references/packaging-recipes.md`. Load advanced Sculta syntax on demand with `node "$S" spec deform` (or `curves`, `uv`, `remesh`, `scene`).

## 3. Build, verify & revise

1. Write the parametric script to `model/<slug>.sculta`.
2. Run `node "$S" build model/<slug>.sculta --out model/<slug>.glb --preview model/preview.png --dimensions "<from product.md>"`.
   - `model.mjs` enforces `WT=ok NM=0 B=0` on every part, checks exported `size_mm` against `--dimensions` (default ±2% tolerance), saves a BOM-free `<slug>.sculta` beside `<slug>.glb`, and writes `model/model.json`.
3. Inspect `model/preview.png` (4-view studio clay render) and `lint.findings` in the JSON output:
   - Fix any `PART_INTERSECTION` or unintended `GRAZING_GAP` by adjusting placement (`on()`, `align()`, or boolean `add()`/`cut()`).
   - If the user asks for geometry changes later, edit `<slug>.sculta` and re-run `model.mjs build` — never hand-edit the `.glb` in Blender.

## 4. Handoff

- **Product brand-kit jobs:** Once `model/<slug>.glb` (plus `model/<slug>.sculta`, `model/preview.png`, `model/model.json`) and `label/` art are in place, the engine automatically runs Blender to bind `label/` art and render the review package (`view-front.png`, `view-three-quarter.png`, `view-back.png`, `view-top-down.png`, `view-turntable.mp4`, ingredient scatters).
- **Scene blocking (`scene-blocking`):** Reference the exported `.glb` via `model: "<path/to/slug.glb>"` on any `product` or `set` element in `source.json` so Blender renders the real product silhouette alongside posed MPFB people.

## Finish

Report the `.glb` and `.sculta` paths, `size_mm`, watertightness (`WT=ok NM=0`), any remaining lint notes, and the `preview.png` path.
