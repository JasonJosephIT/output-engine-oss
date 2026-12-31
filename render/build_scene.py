"""Builds the finished scene.blend for one render request (#35). The engine runs:
  blender -b --factory-startup --python-exit-code 1 --python build_scene.py -- <render_dir>
It reads <render_dir>/request.json and writes <render_dir>/<request.blend>.

request.json fields used here: kind (turntable | lighting-set | pour | scatter), model (absolute path to a .glb,
.gltf, .obj, .fbx or .blend), label_image? / label_back_image? (optional raster art bound onto untextured
label_wrap / label_front / label_back materials from Sculta), angle (front | three-quarter | back | top-down | low-hero | macro, or
{camera: {location, rotation (degrees), lens}}), resolution [w, h], frames [first, last],
fps, lights (one preset spec per still for a lighting set, one otherwise). A pour or scatter adds
ingredients ([{slug, shape: flake | chunk | sphere | liquid, size_mm: [min, max], color (linear RGB,
as Blender's Base Color), roughness, count, model?}]), sim_frames and seed (the render attempt, so a
retry simulates afresh): the pieces are simulated as rigid bodies and baked here, so render.py only
renders. A still (frames [1, 1]) is frozen at sim_frames; a liquid pours as a ribbon.

A preset spec: {world: {color: [r, g, b], strength, hdri?}, lights: [{type?, position, energy,
size, color?}]}. Positions and sizes are in product radii from the product's centre, energies are
watts for a product of radius 1 m (scaled by radius squared). hdri is an absolute path or the
name of one of Blender's bundled studio-light HDRIs.
"""
import bmesh, bpy, json, math, os, random, re, sys
from mathutils import Matrix, Vector

render_dir = sys.argv[sys.argv.index("--") + 1]
req = json.load(open(os.path.join(render_dir, "request.json")))
first, last = req["frames"]

bpy.ops.wm.read_factory_settings(use_empty=True)
prefs = bpy.context.preferences.edit
scene = bpy.context.scene
scene.render.engine = "CYCLES"
scene.render.fps = req.get("fps", 24)
scene.frame_start, scene.frame_end = first, last
scene.render.resolution_x, scene.render.resolution_y = req["resolution"]



def interpolate(idb, kind):
    """Sets every keyframe of idb to kind; keyframe_new_interpolation_type does not reach Python inserts."""
    a = idb.animation_data.action
    for fc in [fc for l in a.layers for st in l.strips for cb in st.channelbags for fc in cb.fcurves]:
        for k in fc.keyframe_points:
            k.interpolation = kind


def load(model):
    """Imports a model file; returns its new objects, loose cameras and lights dropped."""
    ext = os.path.splitext(model)[1].lower()
    before = set(bpy.data.objects)
    if ext in (".glb", ".gltf"):
        bpy.ops.import_scene.gltf(filepath=model)
    elif ext == ".obj":
        bpy.ops.wm.obj_import(filepath=model)
    elif ext == ".fbx":
        bpy.ops.import_scene.fbx(filepath=model)
    elif ext == ".blend":
        with bpy.data.libraries.load(model) as (src, dst):
            dst.objects = src.objects
        for o in dst.objects:
            if o is not None:
                scene.collection.objects.link(o)
    else:
        sys.exit(f"unsupported model file: {model}")
    for o in [o for o in set(bpy.data.objects) - before if o.type in ("CAMERA", "LIGHT")]:
        bpy.data.objects.remove(o)
    new = list(set(bpy.data.objects) - before)
    if not any(o.type == "MESH" for o in new):
        sys.exit(f"no mesh in {model}")
    return new


# the product: imported and set on the floor at the origin
product = load(req["model"])
meshes = [o for o in product if o.type == "MESH"]
bpy.context.view_layer.update()
pts = [o.matrix_world @ Vector(c) for o in meshes for c in o.bound_box]
lo = Vector(min(p[i] for p in pts) for i in range(3))
hi = Vector(max(p[i] for p in pts) for i in range(3))
pivot = bpy.data.objects.new("turntable", None)
scene.collection.objects.link(pivot)
for o in product:
    if o.parent is None:
        o.parent = pivot
pivot.location = (-(lo.x + hi.x) / 2, -(lo.y + hi.y) / 2, -lo.z)
bpy.context.view_layer.update()


def _base_mat_name(name):
    return re.sub(r"\.\d+$", "", name.strip().lower())


def _has_base_color_texture(mat):
    if not mat or not mat.use_nodes or not mat.node_tree:
        return False
    for node in mat.node_tree.nodes:
        if node.type == "BSDF_PRINCIPLED":
            inp = node.inputs.get("Base Color")
            if inp and inp.is_linked:
                return any(l.from_node.type == "TEX_IMAGE" for l in inp.links)
    return False


def bind_labels(mesh_objs, req):
    """Bind label_image / label_back_image onto untextured Sculta label_* materials with clean UVs."""
    front_img = req.get("label_image")
    back_img = req.get("label_back_image")
    if not (front_img or back_img):
        return
    loaded = {}

    def get_image(img_path):
        if not img_path or not os.path.exists(img_path):
            return None
        if img_path not in loaded:
            img = bpy.data.images.load(img_path, check_existing=True)
            try:
                img.pack()
            except RuntimeError:
                pass
            loaded[img_path] = img
        return loaded[img_path]

    bound_mats = set()
    for obj in mesh_objs:
        me = obj.data
        if not me.materials or not me.polygons:
            continue
        slot_modes = {}
        for idx, mat in enumerate(me.materials):
            if not mat:
                continue
            kind = _base_mat_name(mat.name)
            if kind not in ("label_wrap", "label_front", "label_back"):
                continue
            if mat in bound_mats:
                slot_modes[idx] = kind
                continue
            if _has_base_color_texture(mat):
                continue
            img = get_image(back_img or front_img if kind == "label_back" else front_img)
            if not img:
                continue
            mat.use_nodes = True
            nt = mat.node_tree
            bsdf = next((n for n in nt.nodes if n.type == "BSDF_PRINCIPLED"), None)
            if not bsdf:
                continue
            tex = nt.nodes.new("ShaderNodeTexImage")
            tex.image = img
            tex.extension = "CLIP"
            nt.links.new(tex.outputs["Color"], bsdf.inputs["Base Color"])
            bound_mats.add(mat)
            slot_modes[idx] = kind
        if not slot_modes:
            continue
        uv_layer = me.uv_layers.active or me.uv_layers.new(name="UVMap")
        mw = obj.matrix_world
        for slot_idx, kind in slot_modes.items():
            polys = [p for p in me.polygons if p.material_index == slot_idx]
            if not polys:
                continue
            v_ids = {v for p in polys for v in p.vertices}
            world_pts = {v: mw @ me.vertices[v].co for v in v_ids}
            xs = [p.x for p in world_pts.values()]
            zs = [p.z for p in world_pts.values()]
            x_min, x_max = min(xs), max(xs)
            z_min, z_max = min(zs), max(zs)
            dx = max(x_max - x_min, 1e-6)
            dz = max(z_max - z_min, 1e-6)
            for p in polys:
                if kind == "label_wrap":
                    us = [0.5 + math.atan2(world_pts[me.loops[li].vertex_index].x,
                                           -world_pts[me.loops[li].vertex_index].y) / (2.0 * math.pi)
                          for li in p.loop_indices]
                    if max(us) - min(us) > 0.5:
                        us = [u + 1.0 if u < 0.5 else u for u in us]
                    for li, u in zip(p.loop_indices, us):
                        pt = world_pts[me.loops[li].vertex_index]
                        uv_layer.data[li].uv = (u, (pt.z - z_min) / dz)
                elif kind == "label_front":
                    for li in p.loop_indices:
                        pt = world_pts[me.loops[li].vertex_index]
                        uv_layer.data[li].uv = ((pt.x - x_min) / dx, (pt.z - z_min) / dz)
                else:  # label_back (+Y facing)
                    for li in p.loop_indices:
                        pt = world_pts[me.loops[li].vertex_index]
                        uv_layer.data[li].uv = ((x_max - pt.x) / dx, (pt.z - z_min) / dz)


bind_labels(meshes, req)
# the pivot sits at the origin for the spin: re-parent through a centred empty
spin = bpy.data.objects.new("spin", None)
scene.collection.objects.link(spin)
pivot.parent = spin
radius = (hi - lo).length / 2
centre = Vector((0, 0, (hi.z - lo.z) / 2))

target = bpy.data.objects.new("target", None)
target.location = centre
scene.collection.objects.link(target)


def aim(obj):
    obj.constraints.new("TRACK_TO").target = target


bpy.ops.mesh.primitive_plane_add(size=radius * 40)
bpy.context.object.name = "shadow_catcher"
bpy.context.object.is_shadow_catcher = True

# camera: a named angle frames the whole product (its bounding sphere), or the custom camera as given
cam = bpy.data.objects.new("camera", bpy.data.cameras.new("camera"))
scene.collection.objects.link(cam)
scene.camera = cam
angle = req["angle"]
w, h = req["resolution"]
if isinstance(angle, dict):
    c = angle["camera"]
    cam.location = c["location"]
    cam.rotation_euler = [math.radians(a) for a in c["rotation"]]
    cam.data.lens = c["lens"]
else:
    cam.data.lens = 100 if angle == "macro" else 50
    half = math.atan(18 * min(w, h) / max(w, h) / cam.data.lens)
    dist = radius / math.sin(half) * 1.2 * (0.5 if angle == "macro" else 1)
    d = Vector({"front": (0, -1, 0.12), "three-quarter": (0.7, -0.7, 0.35), "back": (0, 1, 0.12),
                "top-down": (0, -0.001, 1),
                "low-hero": (0.25, -1, -0.25), "macro": (0, -1, 0.12)}[angle]).normalized()
    cam.location = centre + d * dist
    cam.location.z = max(cam.location.z, radius * 0.05)
    aim(cam)
    cam.data.clip_end = dist * 10

# lighting: one preset per still; each still's lights and world show only on its frame
world = bpy.data.worlds.new("lighting")
scene.world = world
world.use_nodes = True
wn = world.node_tree
out = wn.nodes["World Output"]
for n in [n for n in wn.nodes if n != out]:
    wn.nodes.remove(n)
shader = None
prefs.keyframe_new_interpolation_type = "CONSTANT"
for i, spec in enumerate(req["lights"]):
    frame = first + i
    alone = len(req["lights"]) == 1
    bg = wn.nodes.new("ShaderNodeBackground")
    W = spec["world"]
    hdri = W.get("hdri")
    if hdri:
        path = hdri if os.path.isabs(hdri) else os.path.join(
            bpy.utils.system_resource("DATAFILES", path="studiolights/world"), hdri + ".exr")
        env = wn.nodes.new("ShaderNodeTexEnvironment")
        env.image = bpy.data.images.load(path, check_existing=True)
        wn.links.new(env.outputs["Color"], bg.inputs["Color"])
    else:
        bg.inputs["Color"].default_value = (*W["color"], 1)
    strength = bg.inputs["Strength"]
    strength.default_value = W["strength"]
    if not alone:  # ponytail: one key per still; a set is a handful of frames
        for f in range(first, last + 1):
            strength.default_value = W["strength"] if f == frame else 0
            strength.keyframe_insert("default_value", frame=f)
    if shader is None:
        shader = bg.outputs["Background"]
    else:
        add = wn.nodes.new("ShaderNodeAddShader")
        wn.links.new(shader, add.inputs[0])
        wn.links.new(bg.outputs["Background"], add.inputs[1])
        shader = add.outputs["Shader"]
    for j, L in enumerate(spec["lights"]):
        light = bpy.data.lights.new(f"p{i}-{j}", L.get("type", "AREA"))
        light.energy = L["energy"] * radius ** 2
        light.color = L.get("color", (1, 1, 1))
        if hasattr(light, "size"):
            light.size = L["size"] * radius
        obj = bpy.data.objects.new(light.name, light)
        obj.location = centre + Vector(L["position"]) * radius
        scene.collection.objects.link(obj)
        aim(obj)
        if not alone:
            for f in range(first, last + 1):
                obj.hide_render = f != frame
                obj.keyframe_insert("hide_render", frame=f)
wn.links.new(shader, out.inputs["Surface"])

if req["kind"] == "turntable":
    # a seamless 360°: the frame after the last one is back at the start
    spin.rotation_euler.z = 0
    spin.keyframe_insert("rotation_euler", index=2, frame=first)
    spin.rotation_euler.z = 2 * math.pi
    spin.keyframe_insert("rotation_euler", index=2, frame=last + 1)
    interpolate(spin, "LINEAR")



def variants(ing, rnd):
    """Three unit-size meshes for an ingredient's pieces: its supplied model, or procedural ones."""
    if ing.get("model"):
        out, new = [], load(ing["model"])
        for o in [o for o in new if o.type == "MESH"]:
            me = o.data.copy()
            me.transform(o.matrix_world)
            lo = Vector(min(v.co[i] for v in me.vertices) for i in range(3))
            hi = Vector(max(v.co[i] for v in me.vertices) for i in range(3))
            # centred on the piece's origin (its centre of mass in the sim), then unit-sized
            me.transform(Matrix.Scale(1 / max(max(hi - lo), 1e-9), 4) @ Matrix.Translation(-(lo + hi) / 2))
            out.append(me)
        for o in new:  # the importer's objects, empties too; the pieces own the meshes now
            bpy.data.objects.remove(o)
        return out
    out = []
    for k in range(3):
        bm = bmesh.new()
        if ing["shape"] == "sphere":
            bmesh.ops.create_uvsphere(bm, u_segments=10, v_segments=6, radius=0.5)
        elif ing["shape"] == "chunk":
            bmesh.ops.create_cube(bm, size=0.8)
            bmesh.ops.bevel(bm, geom=list(bm.edges), offset=0.1, segments=2, affect="EDGES", profile=0.5)
        else:  # a flake: a bent, wrinkled plane
            bmesh.ops.create_grid(bm, x_segments=4, y_segments=4, size=0.5)
        bend = rnd.uniform(0.1, 0.3)
        for v in bm.verts:
            if ing["shape"] == "flake":
                v.co.z += bend * v.co.x ** 2 * 4 + rnd.uniform(-0.03, 0.03)
            else:
                v.co *= rnd.uniform(0.9, 1.1)
        me = bpy.data.meshes.new(f'{ing["slug"]}-{k}')
        bm.to_mesh(me)
        bm.free()
        out.append(me)
    return out


def material(ing, liquid=False):
    mat = bpy.data.materials.new(ing["slug"])
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes["Principled BSDF"]
    bsdf.inputs["Base Color"].default_value = (*ing["color"], 1)
    bsdf.inputs["Roughness"].default_value = 0.05 if liquid else ing["roughness"]
    if liquid:
        bsdf.inputs["Transmission Weight"].default_value = 0.9
        bsdf.inputs["IOR"].default_value = 1.33
    return mat


def ribbon(ing, motion):
    """A pour of liquid: one tapered tube from above frame to the product's top, no fluid sim."""
    curve = bpy.data.curves.new("pour_ribbon", "CURVE")
    curve.dimensions = "3D"
    curve.bevel_depth = ing["size_mm"][1] / 1000
    curve.bevel_resolution = 4
    curve.use_fill_caps = True
    spline = curve.splines.new("BEZIER")
    spline.bezier_points.add(1)
    top = hi.z - lo.z
    for p, co, r in zip(spline.bezier_points, ((radius * 0.4, 0, top + radius * 2.5), (0, 0, top)), (1, 0.35)):
        p.co = co
        p.handle_left_type = p.handle_right_type = "AUTO"
        p.radius = r  # wide at the top, narrow at the impact point
    obj = bpy.data.objects.new("pour_ribbon", curve)
    scene.collection.objects.link(obj)
    obj.data.materials.append(material(ing, liquid=True))
    if motion:  # the stream grows along the curve over the first second
        curve.bevel_factor_end = 0
        curve.keyframe_insert("bevel_factor_end", frame=first)
        curve.bevel_factor_end = 1
        curve.keyframe_insert("bevel_factor_end", frame=first + 24)
        interpolate(curve, "LINEAR")


def rigid(objs, kind, shape):
    with bpy.context.temp_override(selected_objects=objs, active_object=objs[0], object=objs[0]):
        bpy.ops.rigidbody.objects_add(type=kind)
    for o in objs:
        o.rigid_body.collision_shape = shape
        o.rigid_body.collision_margin = 0.0005


if req["kind"] in ("pour", "scatter"):
    rnd = random.Random(req.get("seed", 1))
    sim = req["sim_frames"]
    still = first == last
    top = hi.z - lo.z
    bpy.ops.rigidbody.world_add()
    world_rb = scene.rigidbody_world
    world_rb.point_cache.frame_start, world_rb.point_cache.frame_end = first, first + sim - 1
    world_rb.substeps_per_frame = 20
    rigid(meshes, "PASSIVE", "CONVEX_HULL")
    # the floor collides as a thick box under the shadow catcher: thin pieces tunnel through a plane
    bpy.ops.mesh.primitive_cube_add(size=1, location=(0, 0, -radius / 2))
    ground = bpy.context.object
    ground.name, ground.scale, ground.hide_render = "ground", (radius * 40, radius * 40, radius), True
    rigid([ground], "PASSIVE", "BOX")
    pieces, releases, per_frame = [], [], {}
    total = sum(i["count"] for i in req["ingredients"])
    # a pour lets its pieces go over time from just above the opening: over the whole sim for a still
    # (caught mid-pour), over its first 80% for motion (settled by the end)
    span = max(1, sim - 3 if still else int(sim * 0.8))
    for ing in req["ingredients"]:
        if ing["shape"] == "liquid":
            if req["kind"] == "pour":
                ribbon(ing, not still)
            continue
        if not ing["count"]:
            continue
        shapes = variants(ing, rnd)
        if not ing.get("model"):  # a supplied model keeps its own materials
            mat = material(ing)
            for me in shapes:
                me.materials.append(mat)
        for k in range(ing["count"]):
            o = bpy.data.objects.new(f'{ing["slug"]}.{k:03d}', shapes[k % len(shapes)])
            size = rnd.uniform(*ing["size_mm"]) / 1000
            o.scale = (size, size, size)
            o.rotation_euler = [rnd.uniform(0, 2 * math.pi) for _ in range(3)]
            i = len(pieces)
            if req["kind"] == "scatter":  # dropped from above, around the product
                a, d = rnd.uniform(0, 2 * math.pi), rnd.uniform(0.3, 1.6) * radius
                o.location = (math.cos(a) * d, math.sin(a) * d, top + radius * rnd.uniform(0.1, 1))
            else:
                # parked out of view, then held still at the opening the frame before its release, so
                # it drops from rest; pieces let go on the same frame stack up
                rel = first + 2 + i * span // total
                j = per_frame[rel] = per_frame.get(rel, -1) + 1
                o.location = (1000 + i, 0, 0)
                # each release frame's pieces wait in a column at the next golden-angle step of a ring,
                # so none waits where the last frame's are still falling (a waiting piece is
                # kinematic and would shove them hard); a column falls together, keeping its spacing
                big = ing["size_mm"][1] / 1000
                ring, turn = max(radius * 0.1, big * 2), rel * 2.39996
                releases.append((o, rel, (ring * math.cos(turn), ring * math.sin(turn),
                                          top + radius * 0.5 + j * big * 1.2)))
            scene.collection.objects.link(o)
            pieces.append(o)
    if pieces:
        rigid(pieces, "ACTIVE", "CONVEX_HULL")
        for o in pieces:
            o.rigid_body.mass = 0.002
            o.rigid_body.friction = 0.8
            o.rigid_body.restitution = 0.1
        for o, rel, spot in releases:
            o.keyframe_insert("location", frame=first)
            o.rigid_body.kinematic = True
            o.rigid_body.keyframe_insert("kinematic", frame=first)
            o.location = spot
            o.keyframe_insert("location", frame=rel - 1)
            o.rigid_body.kinematic = False
            o.rigid_body.keyframe_insert("kinematic", frame=rel + 1)
            interpolate(o, "CONSTANT")
    with bpy.context.temp_override(point_cache=world_rb.point_cache):
        bpy.ops.ptcache.bake(bake=True)
    if still:
        # freeze the settled (or mid-pour) frame as plain transforms; frame 1 renders it
        scene.frame_set(first + sim - 1)
        poses = [(o, o.matrix_world.copy()) for o in pieces]
        bpy.ops.rigidbody.world_remove()
        for o, m in poses:
            o.animation_data_clear()
            o.matrix_world = m
        scene.frame_set(first)

bpy.ops.wm.save_as_mainfile(filepath=os.path.join(render_dir, req["blend"]), relative_remap=False)
