"""Spike: one-shot Blender blockout -> control passes for a generation model.

Run headless (no UI, no add-ons, no network):
  /Applications/Blender.app/Contents/MacOS/Blender -b --factory-startup -P blockout.py -- --out OUT_DIR

Builds a simple shot (a product on a table, one standing mannequin behind it, a 2 s camera push-in),
then renders, per frame:
  clay/####.png   grey clay animatic frame (Standard view transform)
  depth/####.png  16-bit grayscale depth, near = white, far = black (ControlNet depth convention)
  normal/####.png camera-space normals, RGB (ControlNet normal convention)
  pose/####.png   OpenPose-style skeleton on black, plus pose/####.json (18 keypoints, pixel coords)
and writes camera.json (per-frame camera matrix + lens), manifest.json, and shot.blend.

Passes are rendered as emission-only material overrides with the Raw view transform, so no compositor
graph is needed (the compositor API changed in Blender 5.x). Only bpy, mathutils and numpy are used.
"""
import argparse, json, math, os, sys, time

import bpy
import numpy as np
from bpy_extras.object_utils import world_to_camera_view
from mathutils import Vector

argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
ap = argparse.ArgumentParser()
ap.add_argument("--out", required=True)
ap.add_argument("--frames", type=int, default=48)
ap.add_argument("--fps", type=int, default=24)
ap.add_argument("--width", type=int, default=1024)
ap.add_argument("--height", type=int, default=576)
ap.add_argument("--lens", type=float, default=35.0)
ap.add_argument("--passes", default="clay,depth,normal,pose")
ap.add_argument("--samples", type=int, default=16)
args = ap.parse_args(argv)
OUT = os.path.abspath(args.out)
os.makedirs(OUT, exist_ok=True)
PASSES = args.passes.split(",")

# ---------------------------------------------------------------- scene
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.render.engine = "BLENDER_EEVEE"
scene.render.resolution_x, scene.render.resolution_y = args.width, args.height
scene.render.resolution_percentage = 100
scene.render.fps = args.fps
scene.frame_start, scene.frame_end = 1, args.frames
scene.render.film_transparent = False
try:
    scene.eevee.taa_render_samples = args.samples
except AttributeError:
    pass

world = bpy.data.worlds.new("World")
scene.world = world
world.use_nodes = True
world.node_tree.nodes["Background"].inputs[0].default_value = (0.8, 0.8, 0.82, 1)
world.node_tree.nodes["Background"].inputs[1].default_value = 0.6


def box(name, size, loc):
    bpy.ops.mesh.primitive_cube_add(size=1, location=loc)
    o = bpy.context.object
    o.name = name
    o.scale = size
    return o


def cyl(name, r, depth, loc, rot=(0, 0, 0), verts=32):
    bpy.ops.mesh.primitive_cylinder_add(radius=r, depth=depth, location=loc, rotation=rot, vertices=verts)
    o = bpy.context.object
    o.name = name
    return o


def sphere(name, r, loc):
    bpy.ops.mesh.primitive_uv_sphere_add(radius=r, location=loc, segments=32, ring_count=16)
    o = bpy.context.object
    o.name = name
    bpy.ops.object.shade_smooth()
    return o


# set: floor, back wall, table, product
box("floor", (12, 12, 0.02), (0, 0, -0.01))
box("wall", (12, 0.1, 5), (0, 3.0, 2.5))
box("table_top", (1.6, 0.8, 0.05), (0, 0, 0.75))
for i, (x, y) in enumerate([(-0.75, -0.35), (0.75, -0.35), (-0.75, 0.35), (0.75, 0.35)]):
    box(f"table_leg_{i}", (0.05, 0.05, 0.75), (x, y, 0.375))
can = cyl("product_can", 0.033, 0.122, (0.15, -0.1, 0.836))
bpy.ops.object.shade_smooth()

# mannequin behind the table: (name, a, b, radius) capsule segments between joint positions
J = {  # world-space joints, OpenPose-18 order is built from these below
    "nose": (0.0, 0.62, 1.66), "neck": (0.0, 0.62, 1.48),
    "r_sho": (-0.20, 0.62, 1.44), "r_elb": (-0.28, 0.55, 1.18), "r_wri": (-0.18, 0.40, 1.00),
    "l_sho": (0.20, 0.62, 1.44), "l_elb": (0.30, 0.62, 1.18), "l_wri": (0.33, 0.62, 0.94),
    "r_hip": (-0.11, 0.62, 0.95), "r_knee": (-0.12, 0.62, 0.52), "r_ank": (-0.12, 0.62, 0.08),
    "l_hip": (0.11, 0.62, 0.95), "l_knee": (0.12, 0.62, 0.52), "l_ank": (0.12, 0.62, 0.08),
    "r_eye": (-0.035, 0.54, 1.69), "l_eye": (0.035, 0.54, 1.69), "r_ear": (-0.08, 0.62, 1.67), "l_ear": (0.08, 0.62, 1.67),
}


def limb(name, a, b, r):
    a, b = Vector(J[a]), Vector(J[b])
    mid, d = (a + b) / 2, b - a
    o = cyl(name, r, d.length, mid, verts=16)
    o.rotation_mode = "QUATERNION"
    o.rotation_quaternion = Vector((0, 0, 1)).rotation_difference(d.normalized())
    bpy.ops.object.shade_smooth()
    return o


sphere("m_head", 0.11, (0.0, 0.62, 1.63))
box("m_torso", (0.36, 0.2, 0.55), (0.0, 0.62, 1.2))
for seg in [("m_neck", "neck", "nose", 0.05), ("m_r_upper", "r_sho", "r_elb", 0.045), ("m_r_fore", "r_elb", "r_wri", 0.04),
            ("m_l_upper", "l_sho", "l_elb", 0.045), ("m_l_fore", "l_elb", "l_wri", 0.04),
            ("m_r_thigh", "r_hip", "r_knee", 0.07), ("m_r_shin", "r_knee", "r_ank", 0.055),
            ("m_l_thigh", "l_hip", "l_knee", 0.07), ("m_l_shin", "l_knee", "l_ank", 0.055)]:
    limb(*seg)

# key light so the clay pass reads as form
light = bpy.data.lights.new("key", "AREA")
light.energy, light.size = 250, 2.0
lo = bpy.data.objects.new("key", light)
lo.location, lo.rotation_euler = (-2.0, -2.5, 3.5), (math.radians(50), 0, math.radians(-35))
scene.collection.objects.link(lo)

# camera: 2 s push-in toward the product, slight drop
cam_data = bpy.data.cameras.new("cam")
cam_data.lens = args.lens
cam_data.clip_start, cam_data.clip_end = 0.1, 20
cam = bpy.data.objects.new("cam", cam_data)
scene.collection.objects.link(cam)
scene.camera = cam
target = Vector((0.05, 0.1, 1.0))


def place_cam(loc):
    cam.location = loc
    cam.rotation_euler = (target - Vector(loc)).to_track_quat("-Z", "Y").to_euler()


place_cam((0.6, -3.4, 1.45)); cam.keyframe_insert("location", frame=1); cam.keyframe_insert("rotation_euler", frame=1)
place_cam((0.25, -1.9, 1.2)); cam.keyframe_insert("location", frame=args.frames); cam.keyframe_insert("rotation_euler", frame=args.frames)
for fc in (cam.animation_data.action.fcurves if hasattr(cam.animation_data.action, "fcurves") else []):
    for kp in fc.keyframe_points:
        kp.interpolation = "BEZIER"

# ---------------------------------------------------------------- materials
def emission_material(name, build):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    em = nt.nodes.new("ShaderNodeEmission")
    nt.links.new(em.outputs[0], out.inputs[0])
    build(nt, em)
    return m


clay = bpy.data.materials.new("clay")
clay.use_nodes = True
clay.node_tree.nodes["Principled BSDF"].inputs["Base Color"].default_value = (0.7, 0.7, 0.7, 1)
clay.node_tree.nodes["Principled BSDF"].inputs["Roughness"].default_value = 0.8

NEAR, FAR = 1.0, 8.0  # metres; depth is mapped linearly NEAR->white, FAR->black


def build_depth(nt, em):
    cd = nt.nodes.new("ShaderNodeCameraData")
    mr = nt.nodes.new("ShaderNodeMapRange")
    mr.inputs["From Min"].default_value, mr.inputs["From Max"].default_value = NEAR, FAR
    mr.inputs["To Min"].default_value, mr.inputs["To Max"].default_value = 1.0, 0.0
    mr.clamp = True
    nt.links.new(cd.outputs["View Z Depth"], mr.inputs["Value"])
    nt.links.new(mr.outputs["Result"], em.inputs["Color"])


def build_normal(nt, em):
    geo = nt.nodes.new("ShaderNodeNewGeometry")
    vt = nt.nodes.new("ShaderNodeVectorTransform")
    vt.vector_type, vt.convert_from, vt.convert_to = "NORMAL", "WORLD", "CAMERA"
    # camera space: +X right, +Y up, -Z toward the scene; encode as (x, y, -z) * 0.5 + 0.5
    flip = nt.nodes.new("ShaderNodeVectorMath"); flip.operation = "MULTIPLY"; flip.inputs[1].default_value = (0.5, 0.5, -0.5)
    add = nt.nodes.new("ShaderNodeVectorMath"); add.operation = "ADD"; add.inputs[1].default_value = (0.5, 0.5, 0.5)
    nt.links.new(geo.outputs["Normal"], vt.inputs["Vector"])
    nt.links.new(vt.outputs["Vector"], flip.inputs[0])
    nt.links.new(flip.outputs["Vector"], add.inputs[0])
    nt.links.new(add.outputs["Vector"], em.inputs["Color"])


depth_mat = emission_material("depth", build_depth)
normal_mat = emission_material("normal", build_normal)
MESHES = [o for o in scene.objects if o.type == "MESH"]


def assign(mat):
    for o in MESHES:
        o.data.materials.clear()
        o.data.materials.append(mat)


def set_view(transform):
    scene.view_settings.look = "None"
    scene.view_settings.view_transform = transform
    scene.view_settings.exposure, scene.view_settings.gamma = 0.0, 1.0


def render_pass(name, mat, transform, depth16, bw, world_strength):
    assign(mat)
    set_view(transform)
    world.node_tree.nodes["Background"].inputs[1].default_value = world_strength
    lo.hide_render = mat is not clay
    s = scene.render.image_settings
    s.file_format, s.color_depth = "PNG", "16" if depth16 else "8"
    s.color_mode = "BW" if bw else "RGB"
    os.makedirs(os.path.join(OUT, name), exist_ok=True)
    scene.render.filepath = os.path.join(OUT, name, "####")
    t = time.time()
    bpy.ops.render.render(animation=True)
    return round(time.time() - t, 2)


timings = {}
if "clay" in PASSES:
    timings["clay"] = render_pass("clay", clay, "Standard", False, False, 0.25)
if "depth" in PASSES:
    world.node_tree.nodes["Background"].inputs[0].default_value = (0, 0, 0, 1)  # sky = far = black
    timings["depth"] = render_pass("depth", depth_mat, "Raw", True, True, 1.0)
if "normal" in PASSES:
    world.node_tree.nodes["Background"].inputs[0].default_value = (0.5, 0.5, 1.0, 1)  # facing-camera blue
    timings["normal"] = render_pass("normal", normal_mat, "Raw", False, False, 1.0)
assign(clay)
world.node_tree.nodes["Background"].inputs[0].default_value = (0.8, 0.8, 0.82, 1)

# ---------------------------------------------------------------- pose skeleton + camera log
OP18 = ["nose", "neck", "r_sho", "r_elb", "r_wri", "l_sho", "l_elb", "l_wri", "r_hip", "r_knee", "r_ank",
        "l_hip", "l_knee", "l_ank", "r_eye", "l_eye", "r_ear", "l_ear"]
LIMBS = [(1, 2), (1, 5), (2, 3), (3, 4), (5, 6), (6, 7), (1, 8), (8, 9), (9, 10), (1, 11), (11, 12), (12, 13),
         (1, 0), (0, 14), (14, 16), (0, 15), (15, 17)]
COLORS = [(255, 0, 0), (255, 85, 0), (255, 170, 0), (255, 255, 0), (170, 255, 0), (85, 255, 0), (0, 255, 0),
          (0, 255, 85), (0, 255, 170), (0, 255, 255), (0, 170, 255), (0, 85, 255), (0, 0, 255), (85, 0, 255),
          (170, 0, 255), (255, 0, 255), (255, 0, 170), (255, 0, 85)]
W, H = args.width, args.height


def draw_pose(pts):
    img = np.zeros((H, W, 3), np.float32)
    yy, xx = np.mgrid[0:H, 0:W]
    for i, (a, b) in enumerate(LIMBS):
        pa, pb = pts[a], pts[b]
        if pa is None or pb is None:
            continue
        (x1, y1), (x2, y2) = pa, pb
        d = np.hypot(x2 - x1, y2 - y1) or 1
        t = np.clip(((xx - x1) * (x2 - x1) + (yy - y1) * (y2 - y1)) / d ** 2, 0, 1)
        dist = np.hypot(xx - (x1 + t * (x2 - x1)), yy - (y1 + t * (y2 - y1)))
        img[dist <= max(3, W // 256)] = np.array(COLORS[i % 18]) * 0.6 / 255
    for i, p in enumerate(pts):
        if p is not None:
            img[np.hypot(xx - p[0], yy - p[1]) <= max(4, W // 200)] = np.array(COLORS[i]) / 255
    return img


cams, t0 = [], time.time()
if "pose" in PASSES:
    os.makedirs(os.path.join(OUT, "pose"), exist_ok=True)
for f in range(scene.frame_start, scene.frame_end + 1):
    scene.frame_set(f)
    cams.append({"frame": f, "matrix_world": [list(r) for r in cam.matrix_world], "lens_mm": cam_data.lens,
                 "sensor_width_mm": cam_data.sensor_width})
    if "pose" not in PASSES:
        continue
    pts = []
    for k in OP18:
        v = world_to_camera_view(scene, cam, Vector(J[k]))
        pts.append((v.x * W, (1 - v.y) * H) if v.z > 0 and 0 <= v.x <= 1 and 0 <= v.y <= 1 else None)
    with open(os.path.join(OUT, "pose", f"{f:04d}.json"), "w") as fh:
        json.dump({"version": 1.3, "people": [{"pose_keypoints_2d": sum(([round(p[0], 1), round(p[1], 1), 1.0] if p else [0, 0, 0] for p in pts), [])}],
                   "canvas_width": W, "canvas_height": H}, fh)
    rgba = np.concatenate([draw_pose(pts)[::-1], np.ones((H, W, 1), np.float32)], axis=2)
    im = bpy.data.images.new(f"pose{f}", W, H, alpha=False)
    im.pixels.foreach_set(rgba.ravel())
    im.filepath_raw, im.file_format = os.path.join(OUT, "pose", f"{f:04d}.png"), "PNG"
    im.save()
    bpy.data.images.remove(im)
timings["pose"] = round(time.time() - t0, 2)

json.dump(cams, open(os.path.join(OUT, "camera.json"), "w"), indent=1)
json.dump({"shot_id": "spike-01", "frames": [scene.frame_start, scene.frame_end], "fps": args.fps,
           "resolution": [W, H], "lens_mm": args.lens, "depth_mapping": {"near_m": NEAR, "far_m": FAR, "near": "white"},
           "passes": PASSES, "render_seconds": timings, "blender": bpy.app.version_string},
          open(os.path.join(OUT, "manifest.json"), "w"), indent=1)
bpy.ops.wm.save_as_mainfile(filepath=os.path.join(OUT, "shot.blend"))
print("SPIKE_DONE", json.dumps(timings))
