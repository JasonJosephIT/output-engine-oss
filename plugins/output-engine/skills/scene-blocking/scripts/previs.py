# Blender side of previs.mjs. Run headless (with the MPFB profile's BLENDER_USER_* env when it has people):
#   Blender -b --factory-startup --python-exit-code 1 -P previs.py -- <scene.json> <out-dir>
# scene.json is the normalized scene previs.mjs wrote (every shot has camera.target, a state for every element
# and a pose per MPFB person). Builds grey-box proxies (glass with optional liquid where asked), people, one
# camera per shot (shot n = frame n, bound by a timeline marker) and one world-fixed lighting rig: sun key,
# optional window cut into a wall, colour or HDRI fill, practicals. People come from the MPFB engine
# (mpfb_pose.py next to this file: one human per person and placement, posed per shot), or are drawn as the
# primitive mannequin when they fall back. Every pose is solved before any render: a joint limit hit prints
# PREVIS_LIMITS <json> and exits 3 (the pose gate). Renders beauty (render.engine, the rig's colour management;
# Cycles on the GPU when there is one) plus depth and line-art (EEVEE, Standard) per shot; saves previs.blend
# with each shot's pose keyed on its frame. Last stdout line: PREVIS_RESULT <json>.
import importlib.util
import json
import math
import os
import sys

import bpy
from mathutils import Vector

scene_path, out = sys.argv[sys.argv.index('--') + 1:][:2]
S = json.load(open(scene_path))
ENGINE = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'mpfb_pose.py')
sys.dont_write_bytecode = True  # loading the engine must not leave a __pycache__ in the skill (it would ship)
sc = bpy.context.scene
vl = bpy.context.view_layer

for ob in list(bpy.data.objects):
    bpy.data.objects.remove(ob, do_unlink=True)
bpy.context.preferences.edit.keyframe_new_interpolation_type = 'CONSTANT'


def emission(name, link):
    """Material whose emission colour comes from link(nodes, links) -> socket, or a constant."""
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    nt.nodes.clear()
    em = nt.nodes.new('ShaderNodeEmission')
    outn = nt.nodes.new('ShaderNodeOutputMaterial')
    nt.links.new(em.outputs['Emission'], outn.inputs['Surface'])
    if isinstance(link, tuple):
        em.inputs['Color'].default_value = (*link, 1)
    else:
        nt.links.new(link(nt), em.inputs['Color'])
    return m


def grey(name, v):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    bsdf = m.node_tree.nodes['Principled BSDF']
    bsdf.inputs['Base Color'].default_value = (v, v, v, 1)
    bsdf.inputs['Roughness'].default_value = 0.8
    return m


GREYS = {'set': grey('grey_set', 0.5), 'product': grey('grey_product', 0.8), 'person': grey('grey_person', 0.3),
         'floor': grey('grey_floor', 0.18)}


_paints = {}


def paint(rgb, fallback):
    """Flat colour material for an optional [r, g, b] (0..1, sRGB); the kind's grey when absent."""
    if not rgb:
        return GREYS[fallback]
    key = tuple(round(c, 3) for c in rgb)
    if key not in _paints:
        m = grey('paint_%s' % '_'.join(map(str, key)), 0)
        m.node_tree.nodes['Principled BSDF'].inputs['Base Color'].default_value = (*(c ** 2.2 for c in key), 1)
        _paints[key] = m
    return _paints[key]


def clear(name, rgb, ior, roughness):
    """Transmissive Principled material (glass, liquid); rgb is linear."""
    m = grey(name, 1)
    bsdf = m.node_tree.nodes['Principled BSDF']
    bsdf.inputs['Base Color'].default_value = (*rgb, 1)
    try:
        bsdf.inputs['Transmission Weight'].default_value = 1
    except KeyError:  # Blender before 4.0
        bsdf.inputs['Transmission'].default_value = 1
    bsdf.inputs['Roughness'].default_value = roughness
    bsdf.inputs['IOR'].default_value = ior
    return m


GLASS = clear('glass', (1, 1, 1), 1.5, 0.02)


def mesh(mat, prim, parent, loc, scale):
    getattr(bpy.ops.mesh, prim)(location=loc)
    ob = bpy.context.active_object
    ob.scale = scale
    ob.parent = parent
    ob.data.materials.append(mat)
    return ob


def limb(mat, parent, a, b, r):
    """Cylinder of radius r from point a to point b (local to parent)."""
    a, b = Vector(a), Vector(b)
    ob = mesh(mat, 'primitive_cylinder_add', parent, (a + b) / 2, (r, r, (b - a).length / 2))
    ob.rotation_euler = (b - a).to_track_quat('Z', 'Y').to_euler()
    return ob


def build(e):
    """The element's root (an empty at its base, carrying the proxies); None for an MPFB person (see ENGINES)."""
    k = e['kind']
    if k == 'person' and e['rig'] == 'mpfb':
        return None
    root = bpy.data.objects.new(e['name'], None)
    sc.collection.objects.link(root)
    if k == 'person':
        # Jointed mannequin (legs, hips, torso, neck, head, hair, arms with forearms reaching forward)
        # so a depth or line-art pass still reads as a person. Local -Y is "front". Optional
        # outfit {top, bottom} and colors {skin, hair} paint it so img2img keeps them shot to shot.
        h = e['body']['height_m']
        o, c = e.get('outfit', {}), e.get('colors', {})
        skin, hair = (paint(c.get(n), 'person') for n in ('skin', 'hair'))
        top, bottom = (paint(o.get(n), 'person') for n in ('top', 'bottom'))
        hip, sh, elbow = 0.50 * h, 0.81 * h, 0.62 * h
        for s in (-1, 1):
            limb(bottom, root, (s * 0.055 * h, 0, 0), (s * 0.055 * h, 0, hip), 0.035 * h)            # leg
            limb(top, root, (s * 0.12 * h, 0, sh), (s * 0.13 * h, -0.02 * h, elbow), 0.026 * h)      # upper arm
            limb(top, root, (s * 0.13 * h, -0.02 * h, elbow), (s * 0.09 * h, -0.20 * h, 0.57 * h), 0.022 * h)  # forearm
            mesh(skin, 'primitive_uv_sphere_add', root, (s * 0.09 * h, -0.215 * h, 0.57 * h), (0.025 * h,) * 3)  # hand
        mesh(bottom, 'primitive_uv_sphere_add', root, (0, 0, hip + 0.02 * h), (0.09 * h, 0.065 * h, 0.06 * h))  # hips
        mesh(top, 'primitive_uv_sphere_add', root, (0, 0, 0.665 * h), (0.085 * h, 0.06 * h, 0.16 * h))        # torso
        mesh(top, 'primitive_uv_sphere_add', root, (0, 0, sh - 0.01 * h), (0.125 * h, 0.055 * h, 0.03 * h))   # shoulders
        limb(skin, root, (0, 0, sh), (0, 0, 0.87 * h), 0.028 * h)                                              # neck
        mesh(skin, 'primitive_uv_sphere_add', root, (0, -0.005 * h, 0.93 * h), (0.055 * h, 0.065 * h, 0.072 * h))  # head
        mesh(hair, 'primitive_uv_sphere_add', root, (0, 0.012 * h, 0.95 * h), (0.058 * h, 0.062 * h, 0.062 * h))   # hair
        mesh(hair, 'primitive_uv_sphere_add', root, (0, 0.06 * h, 0.91 * h), (0.03 * h,) * 3)                     # bun
    elif e.get('model'):
        before = set(bpy.data.objects)
        bpy.ops.import_scene.gltf(filepath=e['model'])
        for o in [o for o in set(bpy.data.objects) - before if o.type in ('CAMERA', 'LIGHT')]:
            bpy.data.objects.remove(o, do_unlink=True)
        imported = [o for o in set(bpy.data.objects) - before]
        meshes = [o for o in imported if o.type == 'MESH']
        if not meshes:
            raise RuntimeError(f"no mesh in model {e['model']}")
        vl.update()
        pts = [o.matrix_world @ Vector(c) for o in meshes for c in o.bound_box]
        lo = Vector(min(p[i] for p in pts) for i in range(3))
        hi = Vector(max(p[i] for p in pts) for i in range(3))
        # Ground at z=0 and centre in XY under root so `at` and `facing` match box/cylinder proxies.
        holder = bpy.data.objects.new(e['name'] + '_model', None)
        sc.collection.objects.link(holder)
        holder.parent = root
        for o in imported:
            if o.parent is None:
                o.parent = holder
        holder.location = (-(lo.x + hi.x) / 2, -(lo.y + hi.y) / 2, -lo.z + (0.0001 if e.get('material') == 'glass' else 0))
        root['height'] = hi.z - lo.z
        if e.get('material') == 'glass' or e.get('shape') == 'cylinder':
            root['radius'] = max(hi.x - lo.x, hi.y - lo.y) / 2
    else:
        x, y, z = e['size']
        # The MPFB engine reads these: a grip wraps the glass, and its support check finds the box under it.
        root['height'] = z
        if e['material'] == 'glass' and e['shape'] == 'cylinder':
            root['radius'] = x / 2
        prim = 'primitive_cylinder_add' if e['shape'] == 'cylinder' else 'primitive_cube_add'
        # Both primitives span 2 units per axis, so half the size is the scale. A glass stands 0.1 mm proud of its
        # base: a glass bottom sharing a plane with the counter top renders differently on the CPU (a dark band) and
        # the GPU (clear glass); lifted, both show clear glass.
        mat = GLASS if e['material'] == 'glass' else paint(e.get('color'), k)
        mesh(mat, prim, root, (0, 0, (0.0001 if mat == GLASS else 0) + z / 2), (x / 2, y / 2, z / 2))
        liq = e.get('liquid')
        if liq:
            # Inner volume: 0.9 of the width, 1 cm above the base, `level` of the height less 1.5 cm, so
            # even a full glass stays 5 mm under the rim.
            h = liq['level'] * (z - 0.015)
            mesh(clear('liquid_' + e['name'], [c ** 2.2 for c in liq['color']], 1.33, 0.05), prim, root,
                 (0, 0, 0.01 + h / 2), (0.45 * x, 0.45 * y, h / 2))
    return root


def aim(ob, at, target):
    """Place ob at `at` with its -Z (camera view, area light beam) toward target."""
    ob.location = at
    ob.rotation_euler = (Vector(target) - Vector(at)).to_track_quat('-Z', 'Y').to_euler()


roots = {e['name']: r for e in S['elements'] for r in [build(e)] if r}
# The internal floor plane is 'previs_floor' and is found by reference, so an element named 'floor' (or
# anything else) never collides with it.
floor = None
if S.get('floor', True):
    bpy.ops.mesh.primitive_plane_add(size=40, location=(0, 0, 0))
    floor = bpy.context.active_object
    floor.name = 'previs_floor'
    floor.data.materials.append(paint(S.get('floor_color'), 'floor'))


def engine(e, k, pl):
    """The MPFB engine loaded as a module: builds person e's human at placement pl, with the scene's roots as props."""
    spec = importlib.util.spec_from_file_location('mpfb_%d_%d' % (S['elements'].index(e), k), ENGINE)
    mod = importlib.util.module_from_spec(spec)
    mod.SPEC = {'person': dict(e['mpfb'], at=pl['at'], facing=pl['facing']), 'props': []}
    spec.loader.exec_module(mod)
    mod.PROPS.update({n: r for n, r in roots.items()})
    return mod


# One built human per MPFB person and placement (a distinct at + facing across the shots). Built before the
# lighting and the world, so previs.py's own materials keep their names.
ENGINES = {(e['name'], k): engine(e, k, pl) for e in S['elements'] if e['kind'] == 'person' and e['rig'] == 'mpfb'
           for k, pl in enumerate(e['placements'])}

# Lighting rig: world-fixed, same for every shot.
L = S['lighting']
kl = L['key']
sun = bpy.data.objects.new('key_light', bpy.data.lights.new('key_light', 'SUN'))
sc.collection.objects.link(sun)
sun.data.energy = kl['strength']
sun.data.color = kl['rgb']
sun.data.angle = math.radians(kl['softness'])
# Azimuth 0 puts the sun on the camera side (-Y) shining toward +Y; 90 from +X, 180 from +Y, 270 from -X.
sun.rotation_euler = (math.radians(90 - kl['elevation']), 0, math.radians(kl['azimuth']))

w = L.get('window')  # left out when the scene has no window
if w:
    # Hidden cube cutter, not parented, so the opening (and its sun patch) never moves between shots.
    bpy.ops.mesh.primitive_cube_add(location=w['at'])
    cutter = bpy.context.active_object
    cutter.name = 'window'
    cutter.scale = [n / 2 for n in w['size']]
    cutter.hide_render = True
    cutter.display_type = 'WIRE'
    cut = roots[w['in']].children[0].modifiers.new('window', 'BOOLEAN')
    cut.operation = 'DIFFERENCE'
    cut.object = cutter

for i, p in enumerate(L['practicals']):
    name = 'practical_%d' % (i + 1)
    lamp = bpy.data.objects.new(name, bpy.data.lights.new(name, p['type'].upper()))
    sc.collection.objects.link(lamp)
    lamp.location = p['at']
    lamp.data.energy = p['power']
    lamp.data.color = p['rgb']
    if 'size' in p:
        lamp.data.size = p['size']
    if 'target' in p:
        aim(lamp, p['at'], p['target'])

F = L['fill']
world = bpy.data.worlds.new('previs')
sc.world = world
world.use_nodes = True
wn = world.node_tree
bg = wn.nodes['Background']
if 'hdri' in F:
    # A bare name is one of Blender's bundled studio-light HDRIs; previs.mjs made file paths absolute.
    hdri = F['hdri'] if os.path.isabs(F['hdri']) else os.path.join(
        bpy.utils.system_resource('DATAFILES', path='studiolights/world'), F['hdri'] + '.exr')
    env = wn.nodes.new('ShaderNodeTexEnvironment')
    env.image = bpy.data.images.load(hdri, check_existing=True)
    turn = wn.nodes.new('ShaderNodeMapping')
    turn.inputs['Rotation'].default_value = (0, 0, math.radians(F['rotation']))
    wn.links.new(wn.nodes.new('ShaderNodeTexCoord').outputs['Generated'], turn.inputs['Vector'])
    wn.links.new(turn.outputs['Vector'], env.inputs['Vector'])
    wn.links.new(env.outputs['Color'], bg.inputs['Color'])
else:
    bg.inputs['Color'].default_value = (*(c ** 2.2 for c in F['color']), 1)

cams = []
for i, shot in enumerate(S['shots']):
    f = i + 1
    for name, st in shot['state'].items():
        if name not in roots:
            continue
        ob = roots[name]
        ob.location = st['at']
        ob.rotation_euler = (0, 0, math.radians(st['facing']))
        ob.keyframe_insert('location', frame=f)
        ob.keyframe_insert('rotation_euler', frame=f)
    c = shot['camera']
    cam = bpy.data.objects.new(shot['id'], bpy.data.cameras.new(shot['id']))
    sc.collection.objects.link(cam)
    aim(cam, c['at'], c['target'])
    cam.data.lens = c['lens']
    cam.data.clip_end = 200
    sc.timeline_markers.new(shot['id'], frame=f).camera = cam
    cams.append(cam)
    # Each MPFB human shows only in the shots that use its placement.
    for (name, k), mod in ENGINES.items():
        for ob in [mod.RIG, mod.HUMAN] + mod.PARTS:
            ob.hide_render = shot['poses'][name]['placement'] != k
            ob.keyframe_insert('hide_render', frame=f)
sc.frame_start, sc.frame_end = 1, len(S['shots'])

# The pose gate: every person in every shot is posed before any render. Each solved pose is snapshotted (restored
# for its render and keyed on its frame at the end); any limit hit fails the build with exit 3.
SNAP, POSES, HITS = {}, {}, []
for i, shot in enumerate(S['shots']):
    sc.frame_set(i + 1)
    for name, p in shot['poses'].items():
        mod = ENGINES[name, p['placement']]
        rep = mod.apply_pose(p['pose'])
        SNAP[name, i] = {b.name: b.matrix_basis.copy() for b in mod.RIG.pose.bones}
        HITS += ['%s %s: %s' % (shot['id'], name, h) for h in rep['limit_hits']]
        lk = rep['look']
        # The body turn is the pelvis's actual turn over the feet plus any re-planted facing (the look's own
        # pelvis_turn is only what its last solver pass still needed, about 0 once the solve converges).
        sp = rep['spine']['pelvis_turn']
        POSES.setdefault(shot['id'], {})[name] = {'notes': rep['notes'], 'split': {
            'neck': {'yaw': lk['neck_yaw'], 'pitch': lk['neck_pitch'], 'tilt': lk['neck_tilt']},
            'chest': {'yaw': lk['torso_yaw'], 'pitch': lk['torso_pitch'], 'bend': lk['torso_bend']},
            'eyes': {'yaw': lk['eyes_yaw'], 'pitch': lk['eyes_pitch']},
            'body_turn': round(sp['yaw'] + sp['facing'], 1)} if lk else None}
if HITS:
    print('PREVIS_LIMITS ' + json.dumps(HITS), flush=True)
    sys.exit(3)

# Depth: camera Z mapped near..far -> 1..0 (near white), per shot.
mr_ref = {}


def depth_socket(nt):
    cd = nt.nodes.new('ShaderNodeCameraData')
    mr = nt.nodes.new('ShaderNodeMapRange')
    mr.clamp = True
    mr.inputs['To Min'].default_value = 1
    mr.inputs['To Max'].default_value = 0
    nt.links.new(cd.outputs['View Z Depth'], mr.inputs['Value'])
    mr_ref['node'] = mr
    return mr.outputs['Result']


DEPTH = emission('previs_depth', depth_socket)
BLACK = emission('previs_black', (0, 0, 0))

r = sc.render
R = S['render']


def use_engine(name):
    if name == 'cycles':
        r.engine = 'CYCLES'
        return
    for eng in ('BLENDER_EEVEE', 'BLENDER_EEVEE_NEXT'):
        try:
            r.engine = eng
            return
        except TypeError:
            pass


try:
    sc.eevee.taa_render_samples = 16
except AttributeError:
    pass
sc.cycles.samples = R['samples']
sc.cycles.use_denoising = R['denoise']


def use_gpu():
    """Cycles on the GPU: Metal on a Mac, else OptiX or CUDA. False when there is none (the render stays on the CPU)."""
    cp = bpy.context.preferences.addons['cycles'].preferences
    for kind in ('METAL', 'OPTIX', 'CUDA'):
        try:
            cp.compute_device_type = kind
        except TypeError:  # not a backend of this Blender build
            continue
        cp.get_devices()
        if any(d.type == kind for d in cp.devices):
            for d in cp.devices:
                d.use = d.type == kind
            sc.cycles.device = 'GPU'
            return True
    sc.cycles.device = 'CPU'
    return False


# Render speed without a change of look: the GPU, GPU denoising
# and persistent data. Samples, bounces, resolution, the denoiser and EEVEE stay as they are. The CPU warning is
# only for a beauty Cycles renders (an EEVEE scene never runs Cycles).
WARNINGS = [] if R['engine'] != 'cycles' or use_gpu() else ['Cycles: no Metal, OptiX or CUDA GPU; rendered on the CPU']
for w in WARNINGS:
    print('WARNING ' + w, file=sys.stderr, flush=True)
sc.cycles.denoising_use_gpu = True
r.use_persistent_data = True
r.resolution_x, r.resolution_y = S['resolution']
r.resolution_percentage = 100
r.image_settings.file_format = 'PNG'
r.line_thickness_mode = 'ABSOLUTE'
r.line_thickness = 1.5
ls = vl.freestyle_settings.linesets[0] if vl.freestyle_settings.linesets else vl.freestyle_settings.linesets.new('lines')
ls.select_by_visibility = True
ls.select_crease = ls.select_silhouette = ls.select_border = True
ls.linestyle.color = (1, 1, 1)


def view_depths(cam):
    """Min and max camera-space depth over every mesh vertex in view range."""
    inv = cam.matrix_world.inverted()
    dg = bpy.context.evaluated_depsgraph_get()
    zs = []
    for ob in sc.objects:
        if ob.type != 'MESH' or ob == floor or ob.hide_render:
            continue
        mw = ob.evaluated_get(dg).matrix_world
        for v in ob.data.vertices:
            z = -(inv @ (mw @ v.co)).z
            if z > 0.01:
                zs.append(z)
    return (min(zs), max(zs)) if zs else (0.1, 20.0)


def look(beauty):
    """Beauty: render.engine, the fill and the rig's colour management. Depth and line-art: EEVEE, no
    world light, Standard view at exposure 0 without white balance."""
    use_engine(R['engine'] if beauty else 'eevee')
    bg.inputs['Strength'].default_value = F['strength'] if beauty else 0.0
    vs = sc.view_settings
    vs.view_transform = L['view_transform'] if beauty else 'Standard'
    vs.exposure = L['exposure'] if beauty else 0
    try:  # white balance arrived in Blender 4.3
        vs.use_white_balance = beauty and L.get('white_balance') is not None
        if vs.use_white_balance:
            vs.white_balance_temperature = L['white_balance']
    except (AttributeError, TypeError):
        pass


def shoot(path, override, beauty, freestyle, mode):
    vl.material_override = override
    look(beauty)
    r.use_freestyle = freestyle
    r.image_settings.color_mode = mode
    r.filepath = path
    bpy.ops.render.render(write_still=True)


result = {'blender': bpy.app.version_string, 'warnings': WARNINGS, 'shots': []}
for i, (shot, cam) in enumerate(zip(S['shots'], cams)):
    sc.frame_set(i + 1)
    for name, p in shot['poses'].items():
        mod = ENGINES[name, p['placement']]
        mod.reset_pose()
        for b in mod.RIG.pose.bones:
            b.matrix_basis = SNAP[name, i][b.name]
        mod.upd()
        mod.knee_fold()
    sc.camera = cam
    d = os.path.join(out, shot['id'])
    os.makedirs(d, exist_ok=True)
    near, far = view_depths(cam)
    # Pad so the nearest and farthest surfaces stay just inside 0..1.
    near, far = max(near * 0.9, 0.01), far * 1.1
    mr_ref['node'].inputs['From Min'].default_value = near
    mr_ref['node'].inputs['From Max'].default_value = far
    files = {
        'beauty': os.path.join(d, 'beauty.png'),
        'depth': os.path.join(d, 'depth.png'),
        'lineart': os.path.join(d, 'lineart.png'),
    }
    shoot(files['beauty'], None, True, False, 'RGB')
    shoot(files['depth'], DEPTH, False, False, 'BW')
    shoot(files['lineart'], BLACK, False, True, 'BW')
    result['shots'].append({'id': shot['id'], 'files': files, 'depth_range': [round(near, 3), round(far, 3)],
                            'poses': POSES.get(shot['id'], {})})

# previs.blend shows each shot's pose on its frame (keyed only now: an action would override the posing above);
# the knee-fold contact skin shows the last shot's state.
for (name, i), snap in SNAP.items():
    mod = ENGINES[name, S['shots'][i]['poses'][name]['placement']]
    for b in mod.RIG.pose.bones:
        b.matrix_basis = snap[b.name]
        for channel in ('location', 'rotation_quaternion', 'scale'):
            b.keyframe_insert(channel, frame=i + 1)

vl.material_override = None
look(True)
r.use_freestyle = False
r.image_settings.color_mode = 'RGB'
sc.frame_set(1)
sc.camera = cams[0]
blend = os.path.join(out, 'previs.blend')
# relative_remap=False keeps the HDRI path absolute (an unsaved file would otherwise get '//..' paths), so
# the .blend still opens with its fill after the output dir moves.
bpy.ops.wm.save_as_mainfile(filepath=blend, relative_remap=False)
result['blend'] = blend
print('PREVIS_RESULT ' + json.dumps(result))
