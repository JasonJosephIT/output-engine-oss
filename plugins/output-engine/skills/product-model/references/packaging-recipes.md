# Packaging recipes (`Sculta-Pipe`)

All recipes follow Output Engine conventions:
- `units("mm")` (Sculta scales `.glb` to metres automatically)
- Z-up, resting on `z = 0`, front label facing **`-Y`**
- Reserved material names (`label_wrap`, `label_front`, `label_back`, `glass`, `liquid`) for `render/build_scene.py`

---

## 1. Beverage can (355 ml standard, 66 × 66 × 122 mm)

```sculta
units("mm")
r = 33.0
h = 122.0

# Tapered aluminum body with neck-in top and recessed base
can_body = revolve([
  (0, 2), (24, 2), (27, 0), (31, 0), (r, 6),
  (r, 110), (27.5, 118), (27.5, 122), (25.5, 122), (25.5, 119.5), (0, 119.5)
], segs=64)
  | mat("aluminum", color=(0.82, 0.84, 0.86), metallic=0.92, roughness=0.22)

# Cylindrical label sleeve (bound to label/<art>.png by build_scene.py)
label_wrap = pipe(r + 0.15, r + 0.02, 102, segs=64)
  | align_z0(7)
  | mat("label_wrap", color=(0.95, 0.95, 0.95), metallic=0.0, roughness=0.35)
```

---

## 2. Glass bottle with cap, liquid, and wrap label (66 × 66 × 210 mm)

```sculta
units("mm")
glass_body = revolve([
  (0, 0), (30, 0), (33, 5), (33, 128), (27, 152), (14, 178), (14, 198), (0, 198)
], segs=64)
  | mat("glass", color=(0.94, 0.98, 0.95), metallic=0.0, roughness=0.04, transmission=0.92, ior=1.52)

liquid = revolve([
  (0, 6), (29, 6), (29, 124), (23, 146), (0, 146)
], segs=48)
  | mat("liquid", color=(0.92, 0.72, 0.18), metallic=0.0, roughness=0.04, transmission=0.85, ior=1.33)

cap = cyl(15.2, 16, segs=48, z0=194)
  | bevel(top_rim, 1.5, segs=2)
  | mat("cap", color=(0.10, 0.10, 0.12), metallic=0.2, roughness=0.35)

label_wrap = pipe(33.15, 33.02, 82, segs=64)
  | align_z0(28)
  | mat("label_wrap", color=(0.96, 0.95, 0.92), metallic=0.0, roughness=0.42)
```

---

## 3. Folded carton / cereal box with front label panel (200 × 70 × 300 mm)

```sculta
units("mm")
w = 200.0
d = 70.0
h = 300.0

carton = box(w, d, h, z0=0)
  | bevel(sharp, 1.2, segs=2)
  | mat("cardboard", color=(0.92, 0.88, 0.82), metallic=0.0, roughness=0.68)

# Front panel sitting cleanly on the -Y face for label/<art>.png
label_front = box(w - 3, 0.3, h - 3, at=(0, -(d / 2 + 0.16), h / 2))
  | mat("label_front", color=(0.96, 0.96, 0.96), metallic=0.0, roughness=0.45)
```

---

## 4. Cosmetic jar with screw lid (74 × 74 × 62 mm)

```sculta
units("mm")
jar = cyl(37, 46, segs=64, z0=0)
  | bevel(bottom_rim, 3.0, segs=3)
  | mat("glass", color=(0.95, 0.95, 0.97), metallic=0.0, roughness=0.08, transmission=0.85, ior=1.5)

lid = cyl(37.5, 16, segs=64)
  | bevel(top_rim, 2.0, segs=2)
  | on(jar)
  | mat("lid", color=(0.12, 0.12, 0.13), metallic=0.1, roughness=0.28)

label_wrap = pipe(37.15, 37.02, 30, segs=64)
  | align_z0(8)
  | mat("label_wrap", color=(0.96, 0.96, 0.96), metallic=0.0, roughness=0.4)
```

---

## 5. Notes on thin label sleeves & lint

- `label_wrap` / `label_front` are thin shells (`0.13–0.3 mm`), so `sculta lint` may emit `THIN_WALL` or `GRAZING_GAP` warnings on the label sleeve alone. Verify that **structural parts** (`can_body`, `glass_body`, `cap`, `carton`, `jar`, `lid`) have zero `PART_INTERSECTION` or manifold errors.
- Always keep `z = 0` at the resting bottom face and the hero label facing `-Y`.
