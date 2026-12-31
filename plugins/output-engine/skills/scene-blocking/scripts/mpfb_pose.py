# Posing engine for MPFB (MakeHuman for Blender 2.0.17) people in scene-blocking previs, checked by a
# joint-anatomy audit (2026-10-12).
# As a library (previs.py): load this file as a module, set module.SPEC = {'person': {...}, 'props': []} before
#   running it, fill module.PROPS, then call apply_pose(pose) per shot. Only the person is built; nothing is
#   cleared or rendered.
# Standalone, with the MPFB profile's BLENDER_USER_* env (previs.mjs setup):
#   "$BLENDER" -b --python-exit-code 1 -P mpfb_pose.py -- <spec.json> <out-dir>   (dry spec: exit 3 = limit hit)
# Body: MPFB 2.0.17 default human + "default" rig (163 bones) + MPFB eye IK helpers (166) + high-poly eyes,
# eyebrow001, eyelashes01 (CC0 system pack), matte clay skin, render-only subdivision, scaled to person.height.
# Spec (field names mirror the mannequin's a.json / b.json):
#   person{height, at, facing, body{gender, age, muscle, weight, proportions, ...}, parts[[kind, name]],
#          clothes[names], color, roughness, subdiv}
#   props[{name, shape:"glass", radius, height, at, liquid} | {name, size, at, color}]
#   pose{pelvis{tilt, obliquity, yaw, at | shift}, legs{left|right{ankle, knee, foot{pitch, yaw}, toes}} | false,
#        ground, torso{twist, lean, bend, lumbar}, look{at | yaw, pitch; tilt, nod, eye_lead}, gaze,
#        shrug (deg | {left, right}),
#        hands{left|right{grip{object, height, angle, tilt, gap, palm_at, auto_height} | point_at | reach;
#                         shape: open|relaxed|fist|point|hold-glass, curl{thumb..pinky: 0..1}, spread,
#                         thumb_oppose, thumb_abduct, thumb_roll, palm, fingers, elbow,
#                         upper_arm, forearm, hand_dir (a goal-less arm in the chest frame)}}}
#   cameras[{id, lens, at, target}], render{samples, size, engine}, renders[{name, camera}]
#   cases[{name, pose}]   one body, many poses (renders named <case>_<job>)
#   eye_lead, neck_limits, torso_limits, eye_comfort, look_pelvis_turn, facing_turn, level_eyes_tolerance,
#   level_eyes_side_bend, neck_rest, spine_caps, pelvis_turn, feet_follow, wrist_limits, forearm_limits,
#   humerus_limits, elbow_limits, crease_limits, girdle, sc_depth_mm, palm_roll_cost, grip_clearance_tries,
#   point_clearance_tries, hang, elbow_fold_mm, hip_limits, hip_width, hip_shift_max_mm, curl_max, thumb_axes,
#   stance{toe_out, screw_home, screw_range, width, knee_min}, knee_fold, shoe_heel_fix, shoe_socks, side_wall, floor,
#   fill, key, dry, save_blend
# Hips: the hip joint centres (upperleg01 heads) are pulled medially from MPFB's trochanter-side fit toward
# hip_width (HJC-to-HJC / stature, 0.099), at most hip_shift_max_mm (12) x H/1.75 per side, which keeps the rest knee
# hinge square to the thigh (0.109 H on the default body).
# Pelvis and legs (all world coordinates, like look targets): the pelvis (MPFB root) turns about the mid-HJC, i.e. the
# hip axis: tilt + = anterior, obliquity + = left hip up, yaw + = turn left; at = world mid-HJC or shift = offset from
# rest (with a default-stance foot, from the rest pelvis lifted ~5 mm, see below). Both legs are always solved by
# two-bone IK (knee hinge = lowerleg01 X; legs: false keeps MPFB's rest legs): ankle = world ankle centre ([x, y]
# keeps the rest height; default = the default stance: ankle centres stance.width 0.10 H apart instead of MPFB's
# 0.22 H, at the rest height and depth, so the feet stay planted while the pelvis moves; the pelvis, unless placed by
# 'at', is lifted to keep the rest leg length), knee = direction the knee points (default the foot's forward, less
# the screw-home), foot pitch (+ = toes down) and toe-out yaw from rest (a foot given neither toes out stance.toe_out
# 10 from the hip), toes = MTP extension. An ankle out of reach leaves the knee at stance.knee_min 1 deg. The shank
# turns out by the knee's screw-home (8 deg at full extension, none past 20 deg of flexion).
# ground: true drops the body onto the floor (person.at z) afterwards. Shoe heels are stretched down to the forefoot
# sole at build (MPFB fits a heeled shoe to the flat bare foot, leaving the heel 7-14 mm off the floor), and a knee
# bent past 60 deg gets a soft-tissue contact: calf and thigh skin that LBS pushes through each other is pressed onto
# the plane bisecting the knee (Geometry Nodes offsets on the skin and trousers).
# Hip limits (checked on every pose): flexion 90 with the knee straight up to 130 with it bent >= 60, extension 30 /
# 20, abduction 50 (60 once flexed >= 60), adduction 35, internal rotation 45, external rotation 55, all measured
# against the posed pelvis (ISB joint coordinate system); an ankle more than 5 mm out of reach is a hit too.
# Torso (+ lean forward, + bend left, + twist left): split over three spine joints, J1 lumbar (spine05..03 against the
# pelvis), J2 thoracolumbar (spine02), J3 thorax (spine01), with the joint-anatomy spec's default shares (flexion
# 0.60/0.25/0.15, extension 0.70/0.20/0.10, side bend 0.55/0.23/0.22, twist 0.20/0.35/0.45) and per-joint caps
# (flexion/extension/side/axial J1 55/30/30/10, J2 20/12/12/14, J3 18/10/12/16, whole trunk 90/40/40/40); a joint at
# its cap passes the excess on, and what the trunk cannot take goes to the pelvis (lean -> pelvis tilt, twist ->
# pelvis yaw with the feet pivoting by feet_follow 0.65; at most pelvis_turn 40 tilt / 45 yaw). Each joint is a swing
# then a twist about the bone's own axis (flexion, side bend, then twist), so lean + twist adds no side bend; thoracic
# side bend carries 0.4 same-side rotation. lumbar adds flexion to J1 only (sitting flattens the lumbar curve under an
# upright chest; - arches the back). lean is the trunk's lean: with no pelvis.tilt in the pose a forward lean past 10
# is shared with the hips (lumbopelvic rhythm: pelvis 0.15 of lean 30, 0.30 of 60, 0.42 of 90, 0.52 of 115) and, with
# the pelvis not placed and the feet on the default stance, the pelvis moves back to keep the centre of mass 0.03 H in
# front of the ankles (lumbopelvic, LPR). An explicit pelvis.tilt turns that off, and a standing bend whose hips do not
# take their share (spec B7's FAIL rule) is a limit hit.
# Neck joints: moved at build onto the vertebral bodies and the C0-C2 centre (neck_rest; joint-anatomy spec N1, N2,
# HD1): head pivot 30 mm below and 25 mm behind the ear canal, neck base 0.042 H above the GH midpoint, the chord
# between them leaning 10 deg, neck01-03 a lordotic curve (20 / 10 / 0 deg); the skin is untouched at rest.
# Head/neck: FK split over neck01..03 + head (half the turn on the head bone = C0-C2; extension and side-bend shares
# from the fact-checked neck numbers). Look-at comfort caps (user direction): the head turns at most 50 deg on the
# chest and pitches at most 30 up or down, read as the audit reads them (Fick yaw / pitch of the face on the chest and
# R2 axial / flexion of spine01 -> head); lateral 40. The eyes stay centred in the head (eye_lead 0) unless the spec
# asks for a glance (eye_lead = degrees the eyes take first). Past the neck caps the shoulders turn with the chest
# (torso twist up to the trunk's 40) and the chest tilts toward where the face looks (up to 10 more, so a 40 deg change
# of view is 30 head + 10 chest); past head + chest the eyes take up to their comfortable 20 sideways (eye_comfort,
# read per eye); a look still further round turns the whole body: the pelvis over the feet up to look_pelvis_turn 30
# (the feet pivot 0.65 of it), then the person's facing with the feet re-planted (facing_turn: false reports
# 'look needs the whole body turned' instead). The report's notes say how far the body turned. A steep look up or down
# leaves the rest to the eyes (a note past their comfortable 15 up / 25 down; a limit hit past 30 / 40). Level eyes:
# with no tilt asked the eye line is kept within level_eyes_tolerance (3) deg of level, spending at most
# level_eyes_side_bend (20) deg of neck side bend; tilt = roll of the eye line from level (+ = left ear down), past
# the neck's 40 into a trunk side bend. On a chest bent far over (a forward bend) the neck's turn rolls the eye line,
# so a look down and to the side cannot be levelled with the eyes centred (the eyes-not-level hit says so): such
# frames need eye_lead (~25, a glance), as audit P4b / P4c use. The look's chest tilt (up to 10) adds to an authored
# lean: the user's cap counts it from the trunk the pose sets. A damped refine loop (steps <= 8 deg) solves face direction and roll from the
# bones, so explicit yaw / pitch / tilt add no unrequested pitch or roll.
# Eyes: MPFB eye IK helpers (left/right_eye_ik), each goal turned about its eye until the eye's visible look axis (globe
# centre through the textured iris disc's centroid, EYE_CAL; the cornea shell is transparent) meets the gaze point;
# upper/lower lids follow eye pitch.
# Arms: analytic two-bone IK (shoulder->elbow->wrist) about the rig's elbow hinge (lowerarm01 X), which the build
# tilts off the humerus by the carrying angle (carrying_angle, default 15 - 4 x gender; rest pose and skin rebaked);
# humeral twist split 0.5/0.5 over upperarm01/02, pronation 0.45/0.55 over lowerarm01/02 (twist_split), wrist takes
# only the swing. Elbow flexion stops at 150 (a nearer goal leaves the wrist short) and keeps 7 when straightening.
# Shoulder girdle (scapulohumeral rhythm): the GH-SC line rises 0.10 deg per deg of humerothoracic elevation above
# the 30 deg setting phase (+14 at 170; clavicle 0.7, shoulder01 the rest), protracts with the plane of elevation
# (reaching across the chest), retracts behind the trunk and overhead; shrug lifts it with the arm still hanging.
# The SC joints (clavicle heads) are moved from MPFB's mid-thorax fit onto the front of the chest (sc_depth_mm 22).
# Arm limits (checked, and part of the grip / point searches; elbow, forearm and wrist read with the joint-anatomy
# spec's R5-R7 recipes, as the audit reads them): wrist circumduction ellipse (ext 70, flex 80, ulnar 30, radial 20;
# 0.8 of it off the dart-thrower's path) with a cost past Ryu's functional ranges (ext 60, flex 54, radial 17), forearm
# pronation 80 / supination 85 from the thumb-up mid-position, humeral rotation internal 70 /
# external 90, elbow crease 20-95 deg toward medial with the humerus >= 120 deg up near the frontal / scapular plane
# (never lateral; external rotation overhead), elbow flexion 150, upper arm and forearm clear of torso and head,
# forearm no more than 10 mm into the biceps (elbow fold). Point / reach goals search palm roll x elbow swivel (+/-40;
# +/-120 with 5 / 10 deg rolls for a goal >= 120 up near the frontal / scapular plane, where palms facing each other
# need the elbow crease turned ~90 toward medial); a palm turned more than 15 from the spec's is a note, and an 'open'
# hand overhead keeps its fingers loosely together (spread 0.3) unless spread is given.
# Hanging arm (no grip / point / reach goal): humerus 7 deg out, palm to the thigh with half the carrying angle
# showing (the humerus turns in ~25 deg for the rest, as a mid-position forearm hides it); built in the chest frame
# for an upright trunk, swung back toward world-down as the chest tilts (a relaxed arm hangs toward the floor, not
# along a bent trunk; full from 16.5 deg of tilt), the girdle following the humerus it ends at, and swung out until
# its skin (hand included) clears the torso, head and legs (HANG).
# Hands: per-joint flexion about each finger bone's local X (MPFB's own grip convention), spread about Z,
# thumb CMC opposition/abduction/roll in hand-frame axes. 'hold-glass': palm placed on the glass from the
# skinned mesh (palm_at 0.85 of the way to the knuckles), then every finger's MCP/PIP/DIP (and the ring and little
# fingers' metacarpal cupping) fitted so each phalanx's palm-side pad meets the glass with no skin inside it, read
# from a numpy copy of the armature skinning (hand_lbs, exact to 0.001 mm) rather than the dorsal bone line; the
# thumb's CMC opposition/abduction/roll and MCP/IP fitted the same way round the side away from the fingers. A low
# glass is wrapped diagonally (fingers down to 40 deg) when a level wrap would bend the wrist past its range.
# Writes <out>/<render>.png and <out>/result.json; last stdout line: SPIKE_RESULT <json>.
import importlib
import json
import math
import os
import sys
import time

import addon_utils
import bmesh
import bpy
import numpy as np
from mathutils import Matrix, Quaternion, Vector

T0 = time.time()
sc = bpy.context.scene
if __name__ == '__main__':
    spec_path, out = sys.argv[sys.argv.index('--') + 1:][:2]
    SPEC = json.load(open(spec_path))
    os.makedirs(out, exist_ok=True)
    for ob in list(bpy.data.objects):
        bpy.data.objects.remove(ob, do_unlink=True)

MOD = 'bl_ext.user_default.mpfb'
if MOD not in bpy.context.preferences.addons:
    addon_utils.enable(MOD, default_set=True)


def mp(path, key):
    return getattr(importlib.import_module(MOD + '.' + path), key)


HumanService = mp('services.humanservice', 'HumanService')
AssetService = mp('services.assetservice', 'AssetService')
TargetService = mp('services.targetservice', 'TargetService')
EyeHelpers = mp('entities.rigging.righelpers.eyehelpers.eyehelpers', 'EyeHelpers')

# ----------------------------------------------------------------------------------------------- materials


def principled(name, srgb, rough=0.45):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    b = m.node_tree.nodes['Principled BSDF']
    b.inputs['Base Color'].default_value = (*(c ** 2.2 for c in srgb), 1)
    b.inputs['Roughness'].default_value = rough
    return m



# ----------------------------------------------------------------------------------------------- human

PERSON = SPEC['person']
macros = TargetService.get_default_macro_info_dict()
for k, v in PERSON.get('body', {}).items():
    if k == 'race':
        macros['race'].update(v)
    else:
        macros[k] = v
HUMAN = HumanService.create_human(macro_detail_dict=macros)
RIG = HumanService.add_builtin_rig(HUMAN, 'default')   # before the body parts, so they get rigged too
# Clothing is mandatory: a nude frame must never become image 1. No 'clothes' key = the default outfit for the body's
# gender; an empty list is refused. Garments get flat colours (person.clothes[i].top/bottom/color), never the pack's
# diffuse textures (they carry a MakeHuman(TM) logo).
WARDROBE_DEFAULT = {'top': (0.36, 0.42, 0.50), 'bottom': (0.20, 0.22, 0.26), 'shoes': (0.14, 0.13, 0.12)}
CLOTHES = PERSON.get('clothes')
if CLOTHES is None:
    CLOTHES = ['female_casualsuit01' if macros.get('gender', 0.5) < 0.5 else 'male_casualsuit02', 'shoes01']
CLOTHES = [c if isinstance(c, dict) else {'name': c} for c in CLOTHES]
if not CLOTHES:
    sys.exit('person.clothes is empty: previs frames must never show a nude figure')
PARTS, GARMENTS = [], []
for kind, name in [('eyes', 'high-poly')] + [tuple(p) for p in PERSON.get('parts', [['eyebrows', 'eyebrow001'],
                                                                                    ['eyelashes', 'eyelashes01']])] + \
        [('clothes', c['name']) for c in CLOTHES]:
    path = AssetService.find_asset_absolute_path('%s/%s.mhclo' % (name, name), kind)
    PARTS.append(HumanService.add_mhclo_asset(path, HUMAN, asset_type=kind, subdiv_levels=0, material_type='MAKESKIN'))
    if kind == 'clothes':
        GARMENTS.append(PARTS[-1])
bpy.context.view_layer.objects.active = RIG
EyeHelpers.get_instance({'eye_ik': True, 'eye_parenting_strategy': 'HEAD'}).apply_ik(RIG)
if bpy.context.object and bpy.context.object.mode != 'OBJECT':
    bpy.ops.object.mode_set(mode='OBJECT')

# Clay skin. Modifiers: keep the helper mask for render only (so evaluated vertex indices match the base mesh
# during the contact solve), and a render-only subdivision level for smooth fingers at insert framing.
CLAY = principled('clay', tuple(PERSON.get('color', (0.80, 0.66, 0.56))), PERSON.get('roughness', 0.55))
HUMAN.data.materials.clear()
HUMAN.data.materials.append(CLAY)
for m in HUMAN.modifiers:
    if m.type == 'MASK':
        m.show_viewport = False
sub = HUMAN.modifiers.new('subdiv_render', 'SUBSURF')
sub.levels, sub.render_levels = 0, PERSON.get('subdiv', 1)
for ob in [HUMAN] + PARTS:
    for p in ob.data.polygons:
        p.use_smooth = True

B = RIG.data.bones


def flat_garment(ob, c):
    """Replace a garment's textured material with flat colours: each mesh island above the waist (spine04) takes
    'top', below it 'bottom'; shoes take 'shoes'; 'color' overrides everything."""
    upd_ = bpy.context.view_layer.update
    upd_()
    M = RIG.matrix_world.inverted() @ ob.matrix_world
    co = np.array([tuple(M @ v.co) for v in ob.data.vertices])
    waist = B['spine04'].head_local.z
    parent = list(range(len(co)))

    def find(i):
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i
    for e in ob.data.edges:
        a_, b_ = find(e.vertices[0]), find(e.vertices[1])
        if a_ != b_:
            parent[a_] = b_
    roots = np.array([find(i) for i in range(len(co))])
    shoes = 'shoe' in c['name']
    slots, cols = {}, {}
    for k_ in ('top', 'bottom', 'shoes'):
        cols[k_] = list(c.get('color') or c.get(k_) or WARDROBE_DEFAULT[k_])
        slots[k_] = principled('%s_%s' % (c['name'], k_), tuple(cols[k_]), c.get('roughness', 0.8))
    ob.data.materials.clear()
    order = ['shoes'] if shoes else ['top', 'bottom']
    for k_ in order:
        ob.data.materials.append(slots[k_])
    isl = {}
    for r_ in set(roots.tolist()):
        isl[r_] = 0 if shoes else (0 if co[roots == r_, 2].mean() > waist else 1)
    for p in ob.data.polygons:
        p.material_index = isl[roots[p.vertices[0]]]
    return {'garment': c['name'], 'islands': len(isl), 'srgb': {k_: cols[k_] for k_ in order}}


WARDROBE = [flat_garment(ob, c) for ob, c in zip(GARMENTS, CLOTHES)]
for img in list(bpy.data.images):
    if img.users == 0:
        bpy.data.images.remove(img)
# Coverage check: the chest and groin skin (body verts weighted to breast.L/R, spine05, pelvis.L/R) must be hidden
# under a garment (MPFB's Delete.* mask groups, render-enabled).
_del = {g.index for g in HUMAN.vertex_groups if g.name.startswith('Delete.')}
_tor = {g.index for g in HUMAN.vertex_groups if g.name in ('breast.L', 'breast.R', 'spine05', 'pelvis.L', 'pelvis.R')}
_body = HUMAN.vertex_groups['body'].index
_tv = [v for v in HUMAN.data.vertices if any(g.group == _body for g in v.groups) and
       any(g.group in _tor and g.weight > 0.3 for g in v.groups)]
COVER = sum(1 for v in _tv if any(g.group in _del for g in v.groups)) / max(1, len(_tv))
if COVER < 0.98:
    sys.exit('clothes %s leave %.0f%% of the chest/pelvis skin uncovered; previs frames must never show a nude figure'
             % ([c['name'] for c in CLOTHES], 100 * (1 - COVER)))
PB = RIG.pose.bones
for p in PB:
    p.rotation_mode = 'QUATERNION'
SIDES = {'L': 1, 'R': -1}   # +X is the character's left; the character faces -Y


def upd():
    bpy.context.view_layer.update()


# Body vertex set (the mask's "body" group) for height and contact checks.
BODY_IDX = np.array([v.index for v in HUMAN.data.vertices
                     if any(g.group == HUMAN.vertex_groups['body'].index for g in v.groups)])


def world_verts(idx=None):
    dg = bpy.context.evaluated_depsgraph_get()
    me = HUMAN.evaluated_get(dg).data
    co = np.empty(len(me.vertices) * 3, np.float32)
    me.vertices.foreach_get('co', co)
    co = co.reshape(-1, 3)
    if idx is not None:
        co = co[idx]
    M = np.array(HUMAN.matrix_world)
    return co @ M[:3, :3].T + M[:3, 3]


upd()
c = world_verts(BODY_IDX)
h0 = float(c[:, 2].max() - c[:, 2].min())
k = PERSON.get('height', 1.75) / h0
RIG.scale = (RIG.scale[0] * k,) * 3
upd()
zmin = float(world_verts(BODY_IDX)[:, 2].min())
at = PERSON.get('at', (0, 0, 0))
RIG.location = (RIG.location.x + at[0], RIG.location.y + at[1], RIG.location.z - zmin + at[2])
RIG.rotation_euler = (0, 0, math.radians(PERSON.get('facing', 0)))
upd()
SCALE = RIG.matrix_world.to_scale()[0]


def side_x(P):
    """Signed distance of world points P (n, 3) along the person's +X (the character's left) from the rig's origin, so
    a build-time left / right split holds wherever the person stands and faces (person.at, person.facing)."""
    M = np.array(RIG.matrix_world)
    return (P - M[:3, 3]) @ M[:3, 0] / np.linalg.norm(M[:3, 0])


# Hip joint centres. MPFB fits upperleg01's head 0.119-0.126 H apart (gender 0-1), out toward the trochanters; CT puts
# the femoral heads 79-81 mm either side of the midline (Mullaji 2010): spec target 0.099 H, window 0.088-0.112.
# Each upperleg01 bone slides medially toward hip_width (same axes and roll, so only the pivot moves; pelvis.L/R end
# on it), by at most hip_shift_max_mm x H/1.75 per side: MPFB's knees stay where its splayed rest legs put them, so
# a bigger shift bows the rest leg into varus and tips the knee's flexion plane off the femur axis (12 mm: 0.109 H
# on the default body, plane 2.4 deg; the full 20 mm to 0.099 H: 4.0 deg, past the 3 deg knee-hinge limit). The
# skin is untouched at rest; posed thighs turn about the new pivot. hip_width: null keeps MPFB's joints.
HIP_W = SPEC.get('hip_width', 0.099)
HIP_SHIFT_MAX = SPEC.get('hip_shift_max_mm', 12.0) / 1000 * PERSON.get('height', 1.75) / 1.75
HIP_SHIFT = 0.0
if HIP_W:
    bpy.context.view_layer.objects.active = RIG
    bpy.ops.object.mode_set(mode='EDIT')
    for _s, _sg in (('L', 1), ('R', -1)):
        _ul = RIG.data.edit_bones['upperleg01.' + _s]
        _want = abs(_ul.head.x) - HIP_W / 2 * PERSON.get('height', 1.75) / SCALE
        HIP_SHIFT = min(max(0.0, _want), HIP_SHIFT_MAX / SCALE)
        _d = Vector((-_sg * HIP_SHIFT, 0, 0))
        _ul.head += _d
        _ul.tail += _d
        RIG.data.edit_bones['pelvis.' + _s].tail = _ul.head.copy()
    bpy.ops.object.mode_set(mode='OBJECT')
    upd()
    HIP_SHIFT *= SCALE
# Sternoclavicular joints. MPFB's clavicle head (joint-l-clavicle) sits mid-depth in the thorax, ~70 mm behind the
# skin over the joint, so its SC -> GH line runs straight lateral (retraction p0 ~0 deg). The SC joint sits on the
# front of the thorax 2-3 cm lateral of the jugular notch, and the SC -> GH line runs 10-40 deg retracted at rest (the
# clavicle itself 19.2 deg, Ludewig 2009). Each clavicle head slides straight forward to sc_depth_mm x H/1.75 behind
# the front skin at its own height and lateral offset (its tail, the mid-clavicle shoulder01 pivot, stays; ~17 deg
# on the default body). The skin is untouched at rest; the girdle's elevation (about the thorax forward axis) is
# nearly unchanged, protraction / retraction now swing GH round the front of the chest. sc_depth_mm: null keeps
# MPFB's joints.
SC_DEPTH = SPEC.get('sc_depth_mm', 22.0)
SC_SHIFT = 0.0
if SC_DEPTH:
    _W2A = np.array(RIG.matrix_world.inverted())
    _sk = world_verts(BODY_IDX) @ _W2A[:3, :3].T + _W2A[:3, 3]           # rest skin, armature space
    _hs = PERSON.get('height', 1.75) / 1.75 / SCALE                        # mm x H/1.75 -> armature units / 1000
    bpy.context.view_layer.objects.active = RIG
    bpy.ops.object.mode_set(mode='EDIT')
    for _s in ('L', 'R'):
        _cl = RIG.data.edit_bones['clavicle.' + _s]
        _near = _sk[(np.abs(_sk[:, 0] - _cl.head.x) < 0.012 * _hs) & (np.abs(_sk[:, 2] - _cl.head.z) < 0.012 * _hs)]
        if not len(_near):
            continue
        _y = float(_near[:, 1].min()) + SC_DEPTH / 1000 * _hs              # armature -Y is forward
        if _cl.head.y > _y:
            SC_SHIFT = (_cl.head.y - _y) * SCALE
            _cl.head.y = _y
    bpy.ops.object.mode_set(mode='OBJECT')
    upd()
# Neck joints (joint-anatomy spec 2.6 / 2.7, tests N1, N2, HD1). MPFB's neck chain runs in the back third of the neck
# (the neck01 head, its C7/T1 joint, sits 38 mm in front of the back skin and 73 mm behind the front at its height),
# its top bone leans 26 deg forward over 17 below (a kyphotic upper neck: the head joint rests at 29 deg extension, N2
# FAIL) and the head pivot is only 16 mm below the ear canal (HD1 FAIL). The joints move: the head pivot to
# pivot_below_ear_mm / pivot_behind_ear_mm x H/1.75 from the ear canal (tragus-region centroid of MPFB's 'ears' group
# moved 4 mm down, in the head's rest axes); the neck base (neck01 head, the C7/T1 disc) to base_above_gh x H above the
# GH midpoint and forward until the chord to the pivot leans `chord` deg; neck02 and neck03 heads on a lordotic
# polyline of three equal bones leaning chord + curve, chord, chord - curve (20 / 10 / 0). Defaults: 30 mm below and
# 25 behind (C0-C2 centre 33 / 17, Chancey 2007; 30 / 4, Moore 2005; HD1 band 20-45 / 0-30, and 30 keeps the pivot
# within 15 mm of the nose base), base 0.042 H above GH (cervicale - 3.7 cm and the sternal notch + 3.5-4 cm give
# ~0.045), chord 10 (spec -3 to 12; Zhu 2020 C2 plumb line 14.6 mm ahead of C7). The base comes only 9 mm forward:
# MPFB's thoracic bones run behind the vertebral bodies (B1 depth 0.20), so a base further forward swings past the
# 1 cm a 20 deg trunk twist may move it (B10); the pivot sits further back instead to keep the chord inside 12. The
# head bone moves without turning (face axis and eye calibration unchanged) and neck01 is detached from spine01's
# tail, so the chest frame is unchanged. The skin is untouched at rest; posed, the neck turns about the vertebral
# bodies and the head nods about C0-C2. neck_rest: null keeps MPFB's joints.
NECK_REST = SPEC.get('neck_rest', {'chord': 10.0, 'curve': 10.0, 'base_above_gh': 0.042, 'pivot_below_ear_mm': 30.0,
                                   'pivot_behind_ear_mm': 25.0})
NECK_FIX = {}
if NECK_REST:
    _hs = PERSON.get('height', 1.75) / 1.75 / SCALE                        # mm x H/1.75 -> armature units / 1000
    _W2A = np.array(RIG.matrix_world.inverted())
    _sk = world_verts() @ _W2A[:3, :3].T + _W2A[:3, 3]                     # rest skin, armature space
    _eg = HUMAN.vertex_groups['ears'].index
    _ev = np.array([v.index for v in HUMAN.data.vertices if any(g.group == _eg and g.weight > 0.5 for g in v.groups)])
    _Rh = B['head'].matrix_local.to_3x3()
    _up, _fw = _Rh.col[1].normalized(), _Rh.col[2].normalized()           # head rest up (bone Y) and face (local Z)
    _eam = Vector()
    for _sg in (1, -1):
        _e = _sk[_ev[_sk[_ev, 0] * _sg > 0]]
        _y0, _y1, _z0, _z1 = _e[:, 1].min(), _e[:, 1].max(), _e[:, 2].min(), _e[:, 2].max()
        _tr = _e[(_e[:, 1] < _y0 + 0.3 * (_y1 - _y0)) & (np.abs(_e[:, 2] - (_z0 + _z1) / 2) < 0.2 * (_z1 - _z0))]
        _eam += (Vector(_tr.mean(0)) - _up * 0.004 * _hs) / 2
    _eam.x = 0.0
    _P = _eam - _up * NECK_REST['pivot_below_ear_mm'] / 1000 * _hs - _fw * NECK_REST['pivot_behind_ear_mm'] / 1000 * _hs
    _P.x = 0.0
    _gh = (B['upperarm01.L'].head_local + B['upperarm01.R'].head_local) / 2
    _bz = _gh.z + NECK_REST['base_above_gh'] * PERSON.get('height', 1.75) / SCALE
    _c, _a = math.radians(NECK_REST['chord']), math.radians(NECK_REST['curve'])
    _Bn = Vector((0.0, _P.y + (_P.z - _bz) * math.tan(_c), _bz))          # behind the pivot (+Y) by the chord lean
    _len = (_P - _Bn).length / (2 * math.cos(_a) + 1)                       # three bones whose sum runs along the chord

    def _dir(t_):
        return Vector((0.0, -math.sin(t_), math.cos(t_)))
    _J1 = _Bn + _dir(_c + _a) * _len
    _J2 = _J1 + _dir(_c) * _len
    _old = {n_: (B[n_].head_local.copy(), B[n_].tail_local.copy()) for n_ in ('neck01', 'neck02', 'neck03', 'head')}
    bpy.context.view_layer.objects.active = RIG
    bpy.ops.object.mode_set(mode='EDIT')
    _eb = RIG.data.edit_bones
    _eb['neck01'].use_connect = False
    _h0 = _eb['head'].head.copy()
    for n_, (h_, t_) in (('neck01', (_Bn, _J1)), ('neck02', (_J1, _J2)), ('neck03', (_J2, _P))):
        _r = _eb[n_].roll
        _eb[n_].head, _eb[n_].tail = h_, t_
        _eb[n_].roll = _r
    _d = _P - _h0
    _eb['head'].tail = _eb['head'].tail + _d
    _eb['head'].head = _P.copy()
    bpy.ops.object.mode_set(mode='OBJECT')
    upd()
    NECK_FIX = {n_: {'head_mm': [round(x_ * SCALE * 1000, 1) for x_ in (B[n_].head_local - _old[n_][0])]}
                for n_ in _old}
# Carrying angle (joint-anatomy spec 2.4, test E3). MPFB's elbow hinge (lowerarm01 X) is square to the humerus, so the
# straightened arm has no carrying angle (gamma 0.0; healthy adults +5 to +20, means 11 M / 15 F, Paraskevas 2004). The
# rig's plain-bone hinge keeps the forearm square to the hinge (beta_f ~0), so the whole valgus goes on the humeral side
# (beta_u = -gamma, accepted by the spec): forearm, hand and their skin turn about the elbow centre, in the plane of
# the humerus and the hinge, until the hinge makes 90 - gamma with the humerus. The skin, clothes and body parts are
# posed with that turn and baked into their meshes (MPFB's macro shape keys folded in first), then the bones get the
# same turn in edit mode, so the rest pose carries the angle and nothing deforms at rest. Every arm solve keeps the
# tilted hinge (solve_arm). carrying_angle (deg; default 15 - 4 x gender: 15 female, 11 male, 13 at MPFB's 0.5);
# 0 / null keeps MPFB's square hinge.
CARRY = SPEC.get('carrying_angle', round(15.0 - 4.0 * macros.get('gender', 0.5), 1))
CARRY_TURN = {}
if CARRY:
    for _s, _sg in SIDES.items():
        _E = B['lowerarm01.' + _s].head_local.copy()
        _u = (_E - B['upperarm01.' + _s].head_local).normalized()
        _f = (B['wrist.' + _s].head_local - _E).normalized()
        _hx = B['lowerarm01.' + _s].matrix_local.to_3x3().col[0]
        _m = _hx if _hx.x * _sg < 0 else -_hx                                  # hinge toward the midline
        _bu = math.degrees(math.asin(max(-1.0, min(1.0, -_u.dot(_m)))))       # beta_u = asin(u . lateral)
        _bf = math.degrees(math.asin(max(-1.0, min(1.0, -_f.dot(_m)))))
        # beta_u grows by the turn about u x m, so this lands gamma = beta_f - beta_u on CARRY
        CARRY_TURN[_s] = (Matrix.Translation(_E) @ Matrix.Rotation(math.radians(_bf - CARRY - _bu), 4,
                                                                    _u.cross(_m).normalized()) @
                          Matrix.Translation(-_E))
    for _s in SIDES:
        PB['lowerarm01.' + _s].matrix = CARRY_TURN[_s] @ B['lowerarm01.' + _s].matrix_local
    upd()
    _dg = bpy.context.evaluated_depsgraph_get()
    for _ob in [HUMAN] + PARTS:
        _me = _ob.evaluated_get(_dg).data
        _co = np.empty(len(_me.vertices) * 3, np.float64)
        _me.vertices.foreach_get('co', _co)
        if len(_co) != 3 * len(_ob.data.vertices):
            sys.exit('carrying angle: %s evaluates to %d verts, mesh has %d' % (_ob.name, len(_co) // 3,
                                                                                 len(_ob.data.vertices)))
        if _ob.data.shape_keys:
            _ob.shape_key_clear()
        _ob.data.vertices.foreach_set('co', _co)
        _ob.data.update()
    for _s in SIDES:
        PB['lowerarm01.' + _s].matrix_basis = Matrix.Identity(4)
    _names = {_s: ['lowerarm01.' + _s] + [c_.name for c_ in B['lowerarm01.' + _s].children_recursive] for _s in SIDES}
    bpy.context.view_layer.objects.active = RIG
    bpy.ops.object.mode_set(mode='EDIT')
    _eb = RIG.data.edit_bones
    for _s in SIDES:
        _new = {n_: CARRY_TURN[_s] @ _eb[n_].matrix for n_ in _names[_s]}
        for n_ in _names[_s]:
            _eb[n_].matrix = _new[n_]
    bpy.ops.object.mode_set(mode='OBJECT')
    upd()
# Shoe heels. MPFB fits each shoe to the bare foot, which stands flat (heel and ball skin on the floor), but a heeled
# shoe's heel block then hangs above the floor while its ball touches it (shoes01: 7-14 mm, 11.7 at the back of the
# heel), so every planted foot shows a floating heel (joint-anatomy spec 2.5 "planted feet not planted", test K7; a
# seated foot reads as not flat, K8). Each shoe's heel block is stretched down to the shoe's own forefoot sole level:
# shoe vertices behind the ankle (faded out over the first 20 mm x H/1.75 of the arch) and below half the ankle height
# move down so the lowest point of every 12 mm slice of the heel lands on that level, the move fading to zero at half
# the ankle height. The upper and the collar stay; the skin inside the shoe is masked at render. shoe_heel_fix: false
# keeps MPFB's fit.
SHOE_HEEL = {}
if SPEC.get('shoe_heel_fix', True):
    _hs = PERSON.get('height', 1.75) / 1.75
    for _ob in [o_ for o_ in PARTS if 'shoe' in o_.name]:
        _W = np.array(_ob.matrix_world)
        _co = np.empty(len(_ob.data.vertices) * 3, np.float64)
        _ob.data.vertices.foreach_get('co', _co)
        _co = _co.reshape(-1, 3)
        _cw = _co @ _W[:3, :3].T + _W[:3, 3]
        _A = {s_: np.array(RIG.matrix_world @ B['foot.' + s_].head_local) for s_ in SIDES}
        _T = {s_: np.array(RIG.matrix_world @ B['toe2-1.' + s_].head_local) for s_ in SIDES}
        _left = np.linalg.norm(_cw - _A['L'], axis=1) < np.linalg.norm(_cw - _A['R'], axis=1)
        _dz = np.zeros(len(_co))
        for s_ in SIDES:
            _i = np.where(_left if s_ == 'L' else ~_left)[0]
            _ax = (_T[s_] - _A[s_])[:2] / np.linalg.norm((_T[s_] - _A[s_])[:2])
            _t = (_cw[_i, :2] - _A[s_][:2]) @ _ax                       # + toward the toes, 0 under the ankle
            _z = _cw[_i, 2]
            _sole = float(_z[_t > 0.03 * _hs].min())                     # forefoot sole (the ball contact)
            _top = _sole + 0.5 * (_A[s_][2] - _sole)
            _wt = np.clip((0.02 * _hs - _t) / (0.02 * _hs), 0, 1)       # 1 behind the ankle, 0 from 20 mm into the arch
            _hz = (_wt > 0) & (_z < _top)
            _zb = np.array([_z[_hz & (np.abs(_t - t_) < 0.006 * _hs)].min() for t_ in _t[_hz]])
            _wz = np.clip((_top - _z[_hz]) / np.maximum(_top - _zb, 1e-6), 0, 1)
            _dz[_i[_hz]] = -np.maximum(_zb - _sole, 0) * _wz * _wt[_hz]
            SHOE_HEEL['%s.%s' % (_ob.name, s_)] = round(float(np.maximum(_zb - _sole, 0).max()) * 1000, 1)
        _Wi = np.linalg.inv(_W[:3, :3])
        _d = (np.c_[np.zeros(len(_dz)), np.zeros(len(_dz)), _dz]) @ _Wi.T   # world drop -> object space
        _ob.data.vertices.foreach_set('co', (_co + _d).ravel())
        if _ob.data.shape_keys:
            for _kb in _ob.data.shape_keys.key_blocks:
                _kc = np.empty(len(_co) * 3, np.float64)
                _kb.data.foreach_get('co', _kc)
                _kb.data.foreach_set('co', (_kc.reshape(-1, 3) + _d).ravel())
        _ob.data.update()
    upd()
# Socks. shoes01 carries a sock tube per foot (its own mesh island, from inside the shoe to 0.13 H up the shin). Under
# a tight trouser leg it pokes through as shoe-coloured patches 4-10 cm above the shoe collar (Cycles; the image model
# would copy them as stains), but it also covers the ankle skin, which the shoe's mask hides, where a trouser hem
# lifts off the shoe (seiza: deleting the sock opened a hole there). So a shoe island smaller than the shoe itself
# takes the colour of the garment whose leg reaches below the top of that shoe around it (the trousers' 'bottom'):
# a poke-through then reads as trouser, never as a stain. Bare-ankle outfits keep the shoe colour. shoe_socks: true
# keeps MPFB's colouring.
SOCK_COLOUR = {}
if not SPEC.get('shoe_socks', False):
    def _rest_world(ob_):
        c_ = np.empty(len(ob_.data.vertices) * 3, np.float64)
        ob_.data.vertices.foreach_get('co', c_)
        W_ = np.array(ob_.matrix_world)
        return c_.reshape(-1, 3) @ W_[:3, :3].T + W_[:3, 3]
    _cloth = [(o_, _rest_world(o_)) for o_ in GARMENTS if 'shoe' not in o_.name]
    for _ob in [o_ for o_ in PARTS if 'shoe' in o_.name]:
        _cw = _rest_world(_ob)
        _par = list(range(len(_cw)))

        def _find(i_):
            while _par[i_] != i_:
                _par[i_] = _par[_par[i_]]
                i_ = _par[i_]
            return i_
        for _e in _ob.data.edges:
            _a, _b = _find(_e.vertices[0]), _find(_e.vertices[1])
            if _a != _b:
                _par[_a] = _b
        _root = np.array([_find(i_) for i_ in range(len(_cw))])
        _vmat = {}
        for _sg in (1, -1):
            _isl = {r_: np.where(_root == r_)[0] for r_ in set(_root[side_x(_cw) * _sg > 0].tolist())}
            _main = max(_isl, key=lambda r_: len(_isl[r_]))
            _top = _cw[_isl[_main], 2].max()
            for r_, i_ in _isl.items():
                if r_ == _main:
                    continue
                _c = _cw[i_, :2].mean(axis=0)
                _rad = np.linalg.norm(_cw[i_, :2] - _c, axis=1).max() + 0.03 * PERSON.get('height', 1.75) / 1.75
                _low = [(float(g_[np.linalg.norm(g_[:, :2] - _c, axis=1) < _rad][:, 2].min()), o_) for o_, g_ in _cloth
                        if (np.linalg.norm(g_[:, :2] - _c, axis=1) < _rad).any()]
                _low = [x_ for x_ in _low if x_[0] < _top]
                if _low:
                    _g = min(_low, key=lambda x_: x_[0])[1]
                    _m = _g.data.materials[min(1, len(_g.data.materials) - 1)]   # flat_garment: [top, bottom]
                    for v_ in i_:
                        _vmat[int(v_)] = _m
        if _vmat:
            for _m in set(_vmat.values()):
                if _m.name not in _ob.data.materials:
                    _ob.data.materials.append(_m)
            _names = [m_.name for m_ in _ob.data.materials]
            for _p in _ob.data.polygons:
                _m = _vmat.get(_p.vertices[0])
                if _m is not None:
                    _p.material_index = _names.index(_m.name)
                    SOCK_COLOUR[_ob.name] = _m.name
_AWI = np.array(RIG.matrix_world.inverted())
REST_ARM = world_verts() @ _AWI[:3, :3].T + _AWI[:3, 3]   # rest-pose skin (shape keys applied), armature space
# Eyes: registration and calibration (joint-anatomy spec HD5: the gaze is the pupil seen from the globe centre). Each
# MPFB high-poly eye is two shells: a cornea with a bulge, which the eye texture makes fully transparent (alpha 0), and
# the eyeball under it carrying the iris and pupil, so what a viewer, and the image model, reads as the look is the
# textured iris. Its centre is found by sampling the eyeball's triangles densely through their UVs: the area centroid
# of the texels within 0.15 UV of the pupil (texels darker than 0.06) whose colour differs from the sclera ring around
# it (0.16-0.20 UV) by more than 0.25, pupil included (eye_iris_centroids).
# Registration: the brown texture's irises do not sit under the cornea bulges, which are mirror images (5.8 deg off
# the face axis, 2.4 out and 5.3 down): the left iris sits 2.2 deg and the right 0.7 deg off its bulge, so the
# irises are not mirror images either (left 1.8 deg lower). Aiming the bulges, as the first calibration did, left the
# visible irises 2.5 (left, 0.55 mm low) and 0.7 deg off the gaze target (eyeball-only renders from a camera at the
# target); aiming each iris instead turned the left eyeball 1.9 deg further up than the right for every target (HD6:
# the eyes' pitch must agree within 1). The build turns each eyeball shell about its globe centre (a sphere fitted to
# the eye) until its iris centre lies on the cornea bulge axis, as in a real eye, so the two eyes are mirror images
# again and the iris, bulge and calibrated axis agree (visible iris 0.1-0.15 deg off the target, either eye). eye_iris_register: false keeps MPFB's texture placement. The brown texture also
# draws its pupil about 2 deg (0.5 mm) below the iris centre in both eyes; the iris (limbus) centre is the look axis,
# as in a real eye the pupil is the hole at its centre.
# Calibration: MPFB's eye bones point 7.6 deg off the face axis, so aiming the bone leaves the eye off the target. The
# look axis runs from the globe centre through the iris centre (no texture or no iris found: through the cornea bulge,
# the vertices more than 1 mm proud of the sphere); centre and axis are stored in the eye bone's rest frame so they
# ride with the bone, and apply_gaze aims that axis, not the bone. EYE_AXIS reports the source and offsets.
_eo = PARTS[0]


def eye_world(eo):
    """Evaluated vertex positions of the eye mesh, world space (n, 3)."""
    mw_ = np.array(eo.matrix_world)
    co_ = np.empty(len(eo.data.vertices) * 3, np.float64)
    eo.evaluated_get(bpy.context.evaluated_depsgraph_get()).data.vertices.foreach_get('co', co_)
    return co_.reshape(-1, 3) @ mw_[:3, :3].T + mw_[:3, 3]


def eye_texture(eo):
    """(texture (h, w, 4) with row 0 = v 0, loop UVs (L, 2), loop vertex indices (L,)) or None."""
    img = next((n_.image for m_ in eo.data.materials if m_ and m_.use_nodes for n_ in m_.node_tree.nodes
                if n_.type == 'TEX_IMAGE' and n_.image and n_.image.size[0] > 0), None)
    if img is None or eo.data.uv_layers.active is None:
        return None
    w_, h_ = img.size
    tex = np.empty(w_ * h_ * 4, np.float32)
    img.pixels.foreach_get(tex)
    me = eo.data
    uv = np.empty(len(me.loops) * 2)
    me.uv_layers.active.data.foreach_get('uv', uv)
    lv = np.empty(len(me.loops), np.int64)
    me.loops.foreach_get('vertex_index', lv)
    return tex.reshape(h_, w_, 4), uv.reshape(-1, 2), lv


def tex_at(tex, U):
    h_, w_ = tex.shape[:2]
    return tex[np.clip((U[:, 1] * h_).astype(int), 0, h_ - 1), np.clip((U[:, 0] * w_).astype(int), 0, w_ - 1)]


def eye_iris_centroids(eo, co_w, et):
    """{side: (iris disc centroid, pupil centroid)} in world space from the eye texture (see Eyes above)."""
    if et is None:
        return {}
    tex, uv, lv = et
    me = eo.data
    ls, lt = np.empty(len(me.polygons), np.int64), np.empty(len(me.polygons), np.int64)
    me.polygons.foreach_get('loop_start', ls)
    me.polygons.foreach_get('loop_total', lt)
    tri = np.array([(a_, a_ + k_, a_ + k_ + 1) for a_, t_ in zip(ls, lt) for k_ in range(1, t_ - 1)])
    g_ = 10
    bc = np.array([(1 - (a_ + b_) / g_, a_ / g_, b_ / g_) for a_ in range(g_ + 1) for b_ in range(g_ + 1 - a_)])
    v3 = co_w[lv[tri]]                                   # (T, 3, 3)
    P = np.einsum('sk,tkd->tsd', bc, v3).reshape(-1, 3)
    U = np.einsum('sk,tkd->tsd', bc, uv[tri]).reshape(-1, 2)
    A = np.repeat(np.linalg.norm(np.cross(v3[:, 1] - v3[:, 0], v3[:, 2] - v3[:, 0]), axis=1) / 2, len(bc))
    C = tex_at(tex, U)
    lum = C[:, :3].mean(1)
    out = {}
    for s_, sg_ in SIDES.items():
        m_ = (side_x(P) * sg_ > 0) & (C[:, 3] >= 0.5)
        pu = m_ & (lum < 0.06)
        if A[pu].sum() <= 0:
            continue
        uc = (U[pu] * A[pu, None]).sum(0) / A[pu].sum()
        r_ = np.linalg.norm(U - uc, axis=1)
        ring = m_ & (r_ > 0.16) & (r_ < 0.20)
        if ring.sum() < 10:
            continue
        ir = m_ & (r_ < 0.15) & (np.linalg.norm(C[:, :3] - np.median(C[ring, :3], axis=0), axis=1) > 0.25)
        out[s_] = ((P[ir] * A[ir, None]).sum(0) / A[ir].sum(), (P[pu] * A[pu, None]).sum(0) / A[pu].sum())
    return out


def eye_globe(co_w, sg_):
    """Globe centre (sphere fit to the eye's vertices) and the cornea bulge axis (world)."""
    p_ = co_w[side_x(co_w) * sg_ > 0]
    x_ = np.linalg.lstsq(np.c_[2 * p_, np.ones(len(p_))], (p_ ** 2).sum(1), rcond=None)[0]
    c_, r_ = x_[:3], float(np.sqrt(x_[3] + x_[:3] @ x_[:3]))
    return Vector(c_), Vector(p_[np.linalg.norm(p_ - c_, axis=1) - r_ > 0.001].mean(0) - c_).normalized()


_eco = eye_world(_eo)
_et = eye_texture(_eo)
_iris = eye_iris_centroids(_eo, _eco, _et)
EYE_REG = {}
if SPEC.get('eye_iris_register', True) and _iris:
    _tex, _uv, _lv = _et
    _va = np.zeros(len(_eo.data.vertices))
    np.add.at(_va, _lv, tex_at(_tex, _uv)[:, 3])
    _va /= np.maximum(np.bincount(_lv, minlength=len(_va)), 1)       # mean texture alpha of each vertex's loops
    _Mw = _eo.matrix_world.copy()
    _blocks = [_eo.data.vertices] + ([kb_.data for kb_ in _eo.data.shape_keys.key_blocks] if _eo.data.shape_keys
                                     else [])
    for _s, _sg in SIDES.items():
        if _s not in _iris:
            continue
        _c, _corn = eye_globe(_eco, _sg)
        _q = Vector(_iris[_s][0] - np.array(_c)).normalized().rotation_difference(_corn)
        _T = np.array(_Mw.inverted() @ Matrix.Translation(_c) @ _q.to_matrix().to_4x4() @ Matrix.Translation(-_c) @
                      _Mw)
        _sel = (_va >= 0.5) & (side_x(_eco) * _sg > 0)                  # the opaque eyeball shell of this eye
        for _bd in _blocks:
            _bc = np.empty(len(_bd) * 3)
            _bd.foreach_get('co', _bc)
            _bc = _bc.reshape(-1, 3)
            _bc[_sel] = _bc[_sel] @ _T[:3, :3].T + _T[:3, 3]
            _bd.foreach_set('co', _bc.ravel())
        EYE_REG[_s] = round(math.degrees(_q.angle), 2)
    _eo.data.update()
    upd()
    _eco = eye_world(_eo)
    _iris = eye_iris_centroids(_eo, _eco, _et)
EYE_CAL, EYE_AXIS = {}, {}
for _s, _sg in SIDES.items():
    _cw, _corn = eye_globe(_eco, _sg)
    _fw = _corn
    EYE_AXIS[_s] = {'axis': 'cornea bulge (no iris texture)'}
    if _s in _iris:
        _fw = Vector(_iris[_s][0] - np.array(_cw)).normalized()
        EYE_AXIS[_s] = {'axis': 'iris', 'iris_registered_deg': EYE_REG.get(_s, 0.0),
                        'iris_vs_cornea_deg': round(math.degrees(_fw.angle(_corn)), 2),
                        'textured_pupil_vs_iris_deg': round(math.degrees(_fw.angle(Vector(_iris[_s][1] -
                                                                                         np.array(_cw)))), 2)}
    _M = B['eye.' + _s].matrix_local
    _ca = RIG.matrix_world.inverted() @ _cw
    _fa = (RIG.matrix_world.inverted().to_3x3() @ _fw).normalized()
    EYE_CAL[_s] = (_M.inverted() @ _ca, (_M.to_3x3().inverted() @ _fa).normalized())
T_BUILD = time.time() - T0

# Per-vertex dominant deform bone (for contact sets).
VG_NAME = {g.index: g.name for g in HUMAN.vertex_groups}
DOM = {}
for v in HUMAN.data.vertices:
    best = max(((g.weight, VG_NAME[g.group]) for g in v.groups if VG_NAME[g.group] in B), default=None)
    if best and best[0] > 0.3:
        DOM.setdefault(best[1], []).append(v.index)
DOM = {k_: np.array(v_) for k_, v_ in DOM.items()}

# ----------------------------------------------------------------------------------------------- props

PROPS = {}
GLASS = principled('glass', (1, 1, 1), 0.02)
GLASS.node_tree.nodes['Principled BSDF'].inputs['Transmission Weight'].default_value = 1
GLASS.node_tree.nodes['Principled BSDF'].inputs['IOR'].default_value = 1.5


def mesh_object(name, bm, mat, smooth=True):
    for f in bm.faces:
        f.smooth = smooth
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    me.materials.append(mat)
    ob = bpy.data.objects.new(name, me)
    sc.collection.objects.link(ob)
    return ob


def cylinder_bm(r, h, z0=0.0):
    bm = bmesh.new()
    bmesh.ops.create_cone(bm, cap_ends=True, segments=48, radius1=r, radius2=r, depth=h,
                          matrix=Matrix.Translation((0, 0, z0 + h / 2)))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return bm


for p in SPEC.get('props', []):
    if p.get('shape') == 'glass':      # boxes carry no 'shape' (see the header)
        r, h = p['radius'], p['height']
        g = mesh_object(p['name'], cylinder_bm(r, h), GLASS)
        if p.get('liquid'):
            lm = principled('liquid', (0.85, 0.55, 0.2), 0.05)
            lm.node_tree.nodes['Principled BSDF'].inputs['Transmission Weight'].default_value = 1
            lm.node_tree.nodes['Principled BSDF'].inputs['IOR'].default_value = 1.33
            liq = mesh_object('liquid_' + p['name'], cylinder_bm(r - 0.0028, p['liquid'] * (h - 0.015), 0.004), lm)
            liq.parent = g
        g['radius'], g['height'] = r, h
    else:
        x, y, z = p['size']
        bm = bmesh.new()
        bmesh.ops.create_cube(bm, size=1, matrix=Matrix.Diagonal((x, y, z, 1)) @ Matrix.Translation((0, 0, 0.5)))
        g = mesh_object(p['name'], bm, principled('prop_' + p['name'], p.get('color', (0.5, 0.5, 0.5)), 0.6), False)
        g['height'] = z
    g.location = p['at']
    g.rotation_euler = [math.radians(a) for a in p.get('rotation', (0, 0, 0))]
    PROPS[p['name']] = g
    if SPEC.get('wire_props'):
        g.display_type = 'WIRE'
        for ch in g.children:
            ch.display_type = 'WIRE'
upd()

# ----------------------------------------------------------------------------------------------- pose helpers

AW = RIG.matrix_world          # armature space <-> world
AWI = AW.inverted()


def to_arm(v):
    return AWI @ Vector(v)


def to_world(v):
    return AW @ Vector(v)


def rest3(n):
    return B[n].matrix_local.to_3x3()


def set_rot(n, q):
    PB[n].rotation_quaternion = q


def local_q(axis, deg):
    return Quaternion(Vector(axis), math.radians(deg))


def rest_axis_q(n, axis_rest, deg):
    """Rotation about an armature-rest-space axis, as a basis quaternion of bone n."""
    a = (rest3(n).inverted() @ Vector(axis_rest)).normalized()
    return Quaternion(a, math.radians(deg))


def set_matrix(n, M3, head=None):
    """Armature-space pose rotation for bone n (parents must be up to date)."""
    p = PB[n]
    h = head if head is not None else p.head.copy()
    p.matrix = Matrix.Translation(h) @ M3.to_4x4()


def frame_yz(y, z):
    y = Vector(y).normalized()
    z = Vector(z) - y * y.dot(Vector(z))
    z.normalize()
    return Matrix((y.cross(z), y, z)).transposed()


def frame_yx(y, x):
    y = Vector(y).normalized()
    x = Vector(x) - y * y.dot(Vector(x))
    x.normalize()
    return Matrix((x, y, x.cross(y))).transposed()


def twist_angle(q, axis):
    """Signed angle (deg) of the twist part of q about axis (swing-twist decomposition)."""
    axis = Vector(axis).normalized()
    v = Vector((q.x, q.y, q.z))
    a = 2 * math.atan2(v.dot(axis), q.w)
    a = (a + math.pi) % (2 * math.pi) - math.pi
    return math.degrees(a)


def clamp(x, lo, hi):
    return max(lo, min(hi, x))


def target_point(v):
    """[x,y,z] world, 'camera', or a prop name (its centre at 60% height)."""
    if isinstance(v, str):
        if v == 'camera':
            return CAMS[0].matrix_world.translation.copy()
        o = PROPS[v]
        return o.matrix_world.translation + Vector((0, 0, o.get('height', 0.1) * 0.6))
    return Vector(v)


# ----------------------------------------------------------------------------------------------- torso / neck / eyes

# Look-at comfort caps (2026-10-10): the head turns at most 50 deg on the chest and pitches at most
# 30 up or down, read both ways the audit reads them (the face direction's yaw / pitch in the chest frame, and R2's
# axial / flexion of spine01 -> head); past that the body joins in, as a person turns toward something outside easy
# view: the shoulders turn with the chest (torso twist up to the trunk's 40, the thoracic bones taking most of it) and
# the chest tilts (up to 10 more, so a 40 deg change of view is 30 head + 10 chest). The eyes stay centred in the head
# until head + chest are used up (or the spec gives eye_lead); then they take up to their comfortable range
# (EYE_COMFORT) or the asked lead, whichever is larger; a look still further round turns the whole body: the pelvis
# over the feet (up to look_pelvis_turn 30, the feet pivoting 0.65 of it; pelvis_turn's 45 is for a torso twist), then
# the person's facing (feet re-planted; facing_turn: false only reports it). Healthy
# adult end ranges are larger (axial 70, flexion 58, extension 60); neck_limits overrides. Lateral flexion 40.
NECK = SPEC.get('neck_limits', {'rot': 50, 'flex': 30, 'ext': 30, 'lat': 40})
TORSO = SPEC.get('torso_limits', {'rot': 40, 'flex': 10, 'ext': 10, 'lat': 20})   # look-at overflow into the torso
NECK_MARGIN = 0.2           # deg kept inside the neck caps by the look solver
EYE_MAX = {'yaw': 40, 'up': 30, 'down': 40}
# Settled eye-in-head range used before the body turns (neck-anatomy numbers B: soft 20 sideways, 15 up, 25 down; the
# audit's held-gaze band is 22 / 15 / 30).
EYE_COMFORT = SPEC.get('eye_comfort', {'yaw': 20, 'up': 15, 'down': 25})
FACING_TURN = SPEC.get('facing_turn', True)
LOOK_PELVIS_TURN = SPEC.get('look_pelvis_turn', 30)
NECK_BONES = ('neck01', 'neck02', 'neck03', 'head')
# Share of each motion per bone (neck01, neck02, neck03, head = C0-C2 lumped). Extension and side bend follow the
# neck-anatomy numbers C (head / C2-C4 / C4-T1: extension 0.30 / 0.35 / 0.35, roll 0.12 / 0.33 / 0.55): with the old
# 0.35 / 0.15 at the head joint a turn plus a look up read as head-joint side bend past the spec's 0.25 share (N4;
# the nod happens on top of the C1-C2 turn, and the eye-levelling tilt adds to it).
NECK_SHARE = {'yaw': (0.15, 0.17, 0.18, 0.50), 'flex': (0.2, 0.25, 0.25, 0.30), 'ext': (0.21, 0.25, 0.26, 0.28),
              'lat': (0.33, 0.30, 0.25, 0.12)}
LEVEL_TOL = SPEC.get('level_eyes_tolerance', 3.0)   # deg of eye-line slope a no-tilt look leaves (N5 PASS <= 5)
LEVEL_SIDE_BEND = SPEC.get('level_eyes_side_bend', 20.0)   # most neck side bend a no-tilt look spends levelling
# Spine (joint-anatomy spec 2.2, R2). Three joints: J1 lumbar = spine05..spine03 against the pelvis (L5/S1 at the
# spine04 head, L3 at spine03; spine05 runs from the hip axis to L5/S1), J2 thoracolumbar = spine02 (head at T12/L1),
# J3 thorax = spine01 (head at ~T8). Default split of each motion over J1/J2/J3 and per-joint caps (flexion,
# extension, |side bend|, |axial|) from the spec; a joint at its cap passes the excess on (SPINE_SPILL order), and what
# the whole spine cannot take (total caps 90 / 40 / 40 / 40) goes to the pelvis: lean -> pelvis tilt, twist -> pelvis
# yaw over the feet. Thoracic side bend carries same-side axial rotation (0.4 of it, Fujimori 2014).
SPINE_J1 = {'spine05': 3 / 11, 'spine04': 4 / 11, 'spine03': 4 / 11}
SPINE_CAPS = SPEC.get('spine_caps', {'J1': (55, 30, 30, 10), 'J2': (20, 12, 12, 14), 'J3': (18, 10, 12, 16),
                                     'total': (90, 40, 40, 40)})
SPINE_SPLIT = {'flex': (0.60, 0.25, 0.15), 'ext': (0.70, 0.20, 0.10), 'lat': (0.55, 0.23, 0.22),
               'axial': (0.20, 0.35, 0.45)}
SPINE_SPILL = {'flex': (0, 2, 1), 'ext': (0, 1, 2), 'lat': (0, 1, 2), 'axial': (1, 2, 0)}
SPINE_MARGIN = 0.2          # deg kept inside every cap, so a capped joint still reads PASS
THORACIC_COUPLING = 0.4
# 'lumbar' = extra flexion of J1 only (- = arch). Sitting flattens the lumbar curve: the pelvis rolls back 20-30 deg
# under an upright trunk and the lumbar spine flexes (Fader 2018: hip 62, spine 35), which a whole-trunk lean cannot
# give without tipping the chest.
# Pelvis turn passed on from the spine and the look-at: at most PELVIS_TURN deg; the feet pivot on their ankles by
# FEET_FOLLOW of the turn (the knees follow the feet), so the hips rotate by the rest.
PELVIS_TURN = SPEC.get('pelvis_turn', {'yaw': 45, 'tilt': 40})
FEET_FOLLOW = SPEC.get('feet_follow', 0.65)


def spine_split(twist=0.0, lean=0.0, bend=0.0, lumbar=0.0):
    """Per-joint R2 angles for a torso request: {'J1'|'J2'|'J3': {flex, lat, axial}} (+ forward, + toward the
    character's left, + turn left) and 'over' = the part of lean / bend / twist the spine cannot take."""
    J = [{'flex': 0.0, 'lat': 0.0, 'axial': 0.0} for _ in range(3)]
    over = {}
    for comp, v in (('flex', lean), ('lat', bend), ('axial', twist)):
        key = comp if comp != 'flex' else ('flex' if v >= 0 else 'ext')
        k = ('flex', 'ext', 'lat', 'axial').index(key)
        cap = [SPINE_CAPS[j][k] - SPINE_MARGIN for j in ('J1', 'J2', 'J3')]
        a = min(abs(v), SPINE_CAPS['total'][k] - SPINE_MARGIN)
        got = [min(a * s_, c_) for s_, c_ in zip(SPINE_SPLIT[key], cap)]
        rest = a - sum(got)
        for j in SPINE_SPILL[key]:
            d_ = min(rest, cap[j] - got[j])
            got[j] += d_
            rest -= d_
        over[comp] = math.copysign(abs(v) - a + rest, v)
        for j in range(3):
            J[j][comp] = math.copysign(got[j], v)
    J[0]['flex'] += lumbar
    for j in (1, 2):
        J[j]['axial'] += THORACIC_COUPLING * J[j]['lat']
    for j, n in enumerate(('J1', 'J2', 'J3')):    # lumbar and coupling ride on top: clamp, never pass on
        c = SPINE_CAPS[n]
        J[j]['flex'] = clamp(J[j]['flex'], -(c[1] - SPINE_MARGIN), c[0] - SPINE_MARGIN)
        J[j]['axial'] = clamp(J[j]['axial'], -(c[3] - SPINE_MARGIN), c[3] - SPINE_MARGIN)
    return {'J1': J[0], 'J2': J[1], 'J3': J[2], 'over': over}


def joint_q(flex, lat, axial):
    """Child-bone rotation in its rest axes (X left, Y up the bone, Z forward) that R2 reads back exactly: the bone
    axis swings to (flex, lat), then the bone turns `axial` about its own axis (flexion, side bend, then twist)."""
    f, l_ = math.radians(flex), math.radians(lat)
    y = Vector((math.sin(l_), math.cos(l_) * math.cos(f), math.cos(l_) * math.sin(f)))
    return Vector((0, 1, 0)).rotation_difference(y) @ Quaternion((0, 1, 0), math.radians(axial))


def spine_total():
    """Trunk total, chest (spine01) against pelvis (root), as R2 reads it: flex, lat, axial (deg)."""
    upd()
    D = (rest3('root').inverted() @ rest3('spine01')).inverted() @ \
        (PB['root'].matrix.to_3x3().normalized().inverted() @ PB['spine01'].matrix.to_3x3().normalized())
    y = D @ Vector((0, 1, 0))
    q = D.to_quaternion()
    return {'flex': math.degrees(math.atan2(y.z, y.y)), 'lat': math.degrees(math.asin(clamp(y.x, -1, 1))),
            'axial': (math.degrees(2 * math.atan2(q.y, q.w)) + 180) % 360 - 180}


def pose_spine(twist, lean, bend=0.0, lumbar=0.0):
    """+twist = turn left (counter-clockwise from above), +lean = forward, +bend = to the left, +lumbar = extra
    lumbar flexion (- = arch). Returns spine_split()'s report. J1 is one rotation in spine03's rest axes shared out
    over spine05/04/03 as powers of the same rotation, so the lumbar joint reads exactly the split value. The three
    joints' angles do not add up exactly through the chain (bone axes differ by up to 8 deg), so each requested plane
    is corrected until the trunk total (chest against pelvis) reads the sum of the split."""
    def put(S_):
        R3 = rest3('spine03').to_quaternion()
        G = R3 @ joint_q(**S_['J1']) @ R3.inverted()          # armature rest axes
        if G.w < 0:
            G.negate()
        for n, f_ in SPINE_J1.items():
            Rb = rest3(n).to_quaternion()
            set_rot(n, Rb.inverted() @ Quaternion().slerp(G, f_) @ Rb)
        set_rot('spine02', joint_q(**S_['J2']))
        set_rot('spine01', joint_q(**S_['J3']))
    S0 = spine_split(twist, lean, bend, lumbar)
    goal = {k_: sum(S0[j][k_] for j in ('J1', 'J2', 'J3')) for k_ in ('flex', 'lat', 'axial')}
    tcap = {'axial': SPINE_CAPS['total'][3], 'flex': SPINE_CAPS['total'][0 if lean >= 0 else 1],
            'lat': SPINE_CAPS['total'][2]}
    cmd = {k_: math.copysign(min(abs(v_), tcap[k_] - SPINE_MARGIN), v_)     # what the trunk takes
           for k_, v_ in (('axial', twist), ('flex', lean), ('lat', bend))}
    live = [k_ for k_, v_ in cmd.items() if abs(v_) > 1e-6]
    S = S0
    for it in range(4):
        put(S)
        if not live or it == 3:
            break
        tot = spine_total()
        err = {k_: goal[k_] - tot[k_] for k_ in live}
        if max(abs(e_) for e_ in err.values()) < 0.05:
            break
        for k_ in live:
            cmd[k_] += err[k_]
        S = spine_split(cmd['axial'], cmd['flex'], cmd['lat'], lumbar)
    S = dict(S, over=S0['over'])
    return S


def pose_neck(yaw, pitch, tilt):
    """Head direction relative to the chest. +yaw = left, +pitch = up (extension), +tilt = left ear down.
    Each neck bone rotates about the chest's vertical (Z), lateral (X) and forward (Y) axes converted into its own
    bone space (the neck bones lean 17-26 deg forward, so their local Y is not vertical)."""
    sh_p = NECK_SHARE['ext'] if pitch > 0 else NECK_SHARE['flex']
    for i, n in enumerate(NECK_BONES):
        q = rest_axis_q(n, (0, 0, 1), yaw * NECK_SHARE['yaw'][i]) @ rest_axis_q(n, (1, 0, 0), -pitch * sh_p[i]) \
            @ rest_axis_q(n, (0, 1, 0), tilt * NECK_SHARE['lat'][i])
        set_rot(n, q)


def bone_rot(n):
    """Posed rotation relative to rest (armature space)."""
    return PB[n].matrix.to_3x3() @ rest3(n).inverted()


def eye_mid():
    return (PB['eye.L'].head + PB['eye.R'].head) / 2


FWD = Vector((0, -1, 0))


def yaw_pitch(d):
    """Angles of direction d (rest-frame coords; forward = -Y): +yaw left, +pitch up."""
    return math.degrees(math.atan2(d.x, -d.y)), math.degrees(math.atan2(d.z, math.hypot(d.x, d.y)))


def dir_from(yaw, pitch):
    return Matrix.Rotation(math.radians(yaw), 3, 'Z') @ Matrix.Rotation(math.radians(-pitch), 3, 'X') @ FWD


def head_angles(ref):
    """Achieved head yaw, pitch, roll (deg) relative to rotation `ref` (e.g. bone_rot('spine01')): the head's
    rotation decomposed as Z(yaw) X(pitch) Y(roll); +roll = left ear down."""
    M = ref.inverted() @ bone_rot('head')
    y, p = yaw_pitch(M @ FWD)
    Rq = (Matrix.Rotation(math.radians(y), 3, 'Z') @ Matrix.Rotation(math.radians(-p), 3, 'X')).inverted() @ M
    x = Rq @ Vector((1, 0, 0))
    return y, p, math.degrees(math.atan2(-x.z, x.x))


def r2(p, c):
    """Joint-anatomy spec R2 for parent p -> child c, as the audit reads it: flexion (+ forward), lateral (+ toward the
    character's left) and axial (+ turn left), deg, in the child's rest axes."""
    Mp, Mc = PB[p].matrix.to_3x3().normalized(), PB[c].matrix.to_3x3().normalized()
    Rp, Rc = rest3(p).normalized(), rest3(c).normalized()
    Dm = (Rp.inverted() @ Rc).inverted() @ (Mp.inverted() @ Mc)
    y = Dm @ Vector((0, 1, 0))
    q = Dm.to_quaternion()
    return {'flex': math.degrees(math.atan2(y.z, y.y)), 'lat': math.degrees(math.asin(clamp(y.x, -1.0, 1.0))),
            'axial': (math.degrees(2 * math.atan2(q.y, q.w)) + 180) % 360 - 180}


def eye_line_roll(tol=0.0):
    """Roll of the head about its face axis away from level eyes (deg, + = left ear down): the smallest turn about the
    face axis that brings the eye line's slope (asin of the head's lateral axis . world up, the audit's tau) inside
    +/-tol (armature Z is world up). Smallest, so a head bent over with its crown pointing down (P4b) is levelled by
    a few degrees, not turned upright; 0 when the slope is already inside tol."""
    R = bone_rot('head')
    x, u = R @ Vector((1, 0, 0)), R @ Vector((0, 0, 1))
    a, b = x.z, u.z                     # a turn th about the face axis (+ = left ear up) gives a cos th + b sin th
    goal = clamp(a, -math.sin(math.radians(tol)), math.sin(math.radians(tol)))
    if abs(goal - a) < 1e-9:
        return 0.0
    r_, phi = math.hypot(a, b), math.atan2(b, a)
    c_ = math.acos(clamp(goal / r_, -1.0, 1.0))
    th = min(((phi + c_ + math.pi) % (2 * math.pi) - math.pi, (phi - c_ + math.pi) % (2 * math.pi) - math.pi), key=abs)
    return math.degrees(th)


def apply_look(P, ref=None):
    """Returns the split report. look: {at: target} or {yaw, pitch} (head direction relative to the chest), plus
    tilt (roll of the eye line from level, + = left ear down; default 0 = level eyes), nod (deg, + = chin down, on top
    of the look and inside the neck's own 30 / 30 pitch caps; the eyes stay on the target) and eye_lead (degrees of
    the offset the eyes take first, a glance; default 0 = eyes centred). The face is aimed from the mid-eye point along the
    wanted direction held inside the head + chest budget (yaw 50 + 40, pitch 30 + 10 each way); the neck turns up to
    its caps (read from the bones as the audit reads them, Fick yaw / pitch of the face and R2 axial / flexion), the
    torso takes the overflow (twist, tilt, side bend for a roll), and the eyes look the rest. A target past the eyes'
    comfortable range sideways returns a body turn (pelvis_turn) that apply_pose gives the pelvis and the feet.
    ref = the chest rotation the {yaw, pitch} form is relative to when the pelvis has since turned under it."""
    look = P.get('look')
    info = {}
    if look is None:
        return info, None
    if not isinstance(look, dict):
        look = {'at': look}
    tilt = look.get('tilt', 0.0)
    tgt = None
    lead = look.get('eye_lead', SPEC.get('eye_lead', 0))
    t0 = P.get('torso', {})
    tw0, ln0, bd0, lm0 = t0.get('twist', 0), t0.get('lean', 0), t0.get('bend', 0), t0.get('lumbar', 0)
    upd()
    chest0 = bone_rot('spine01')
    bud = {'yaw': NECK['rot'] + TORSO['rot'], 'up': NECK['ext'] + TORSO['ext'], 'down': NECK['flex'] + TORSO['flex']}
    nod = float(look.get('nod', 0.0))
    nod_got = [0.0]

    def nodded(h_):
        """The face direction with the nod on top (+ = chin down, - = chin up), held inside the neck's own pitch caps
        (30 / 30): the nod is the head's own motion, so it never tilts the chest, and a look that already needs the
        neck's whole pitch nods no further. The eyes stay on the look's target."""
        if not nod:
            return h_
        y_, p_ = yaw_pitch(h_)
        nod_got[0] = clamp(nod, -max(0.0, NECK['ext'] - NECK_MARGIN - p_), max(0.0, NECK['flex'] - NECK_MARGIN + p_))
        return dir_from(y_, p_ - nod_got[0])
    if look.get('at') is not None:
        tgt = to_arm(target_point(look['at']))

        def wanted():
            """Target direction (chest-0 frame) and the face direction before the budget: the target pulled back
            toward straight ahead by the eyes' lead (the first `lead` degrees of the great-circle offset), then the
            nod."""
            d_ = (chest0.inverted() @ (tgt - eye_mid())).normalized()
            th_ = math.degrees(FWD.angle(d_))
            e_ = min(th_, lead)
            return d_, nodded(d_ if th_ < 1e-3 or e_ <= 0 else
                              Quaternion(d_.cross(FWD).normalized(), math.radians(e_)) @ d_)
    else:
        d_fix = dir_from(look.get('yaw', 0.0), look.get('pitch', 0.0))
        if ref is not None:
            d_fix = (chest0.inverted() @ ref @ d_fix).normalized()

        def wanted():
            return d_fix, nodded(d_fix)

    side = []

    def unwrap(y_):
        """A target behind flips between +180 and -180 as the turning head carries the eyes; keep the side the
        first reading chose (left on a tie) for anything past the head + chest budget."""
        if not side:
            side.append(1.0 if y_ >= 0 else -1.0)
        if abs(y_) > bud['yaw'] and y_ * side[0] < 0:
            y_ += 360.0 * side[0]
        return y_

    def head_dir():
        """Where the face points (chest-0 frame): the wanted direction held inside the head + chest budget."""
        d_, h_ = wanted()
        y_, p_ = yaw_pitch(h_)
        return d_, dir_from(clamp(unwrap(y_), -bud['yaw'], bud['yaw']), clamp(p_, -bud['down'], bud['up']))
    # Level eyes (no tilt asked) are the neck's job alone; an asked tilt past the neck's lateral range bends the trunk.
    roll_lim = NECK['lat'] + (TORSO['lat'] if 'tilt' in look else 0.0)
    tilt_goal = clamp(tilt, -roll_lim, roll_lim)
    bend_lim = TORSO['lat'] if 'tilt' in look else 0.0
    # Levelling the eyes alone uses at most LEVEL_SIDE_BEND of neck side bend: for a face pointing nearly straight
    # down (bent far over, P4b) a few degrees of eye-line slope would take most of the neck's range.
    lat_lim = NECK['lat'] if 'tilt' in look else min(NECK['lat'], LEVEL_SIDE_BEND)
    spine = {}
    st = {}
    cap = {}
    chest_ok = [True]

    def chest_view_tilt(hy_):
        """Pitch the chest adds to the view along the face's azimuth on it (deg, + = up): the posed chest's horizontal
        direction at the face's yaw on the chest, read in the chest before the look (chest0)."""
        v_ = chest0.inverted() @ bone_rot('spine01') @ dir_from(hy_, 0.0)
        return math.degrees(math.asin(clamp(v_.z, -1.0, 1.0)))

    def put():
        # The chest tilts toward where the face looks: extension or flexion for a look straight up or down, plus a
        # side bend for a diagonal one (to raise a gaze up and to the left the chest leans back and to the right, to
        # lower it down and to the left forward and to the left), so the tilt adds its full 10 to the view. The
        # trunk's flexion and side bend swing the chest in the pelvis frame before its twist (joint_q), so the
        # direction is the face's azimuth on the pelvis: the neck's yaw on the chest plus the trunk's twist.
        psi = math.radians(st['ny'] + st['ty'] + tw0)
        spine.update(pose_spine(tw0 + st['ty'], ln0 - st['tp'] * math.cos(psi), bd0 + st['tb'] - st['tp'] * math.sin(psi),
                                lm0))
        upd()
        pose_neck(st['ny'], st['np'], st['nt'])
        upd()

    def tighten():
        """Move each neck command's cap so the achieved head-on-chest angle lands on its comfort cap, read both ways
        (Fick yaw / pitch of the face in the chest frame and R2 axial / flexion of spine01 -> head: a turn with the
        head pitched reads a little more axial in R2). Only a command sitting at its cap moves it (up to the cap)."""
        hy_, hp_, _ = head_angles(bone_rot('spine01'))
        r_ = r2('spine01', 'head')
        for k_, got_, cmd_ in (('rot', max(abs(hy_), abs(r_['axial'])), abs(st['ny'])),
                               ('ext', max(hp_, -r_['flex']), st['np']), ('flex', max(-hp_, r_['flex']), -st['np'])):
            lim_ = NECK[k_] - NECK_MARGIN / 2
            if cmd_ >= cap[k_] - 0.02:
                cap[k_] = clamp(cmd_ + (lim_ - got_), 0.0, NECK[k_] - NECK_MARGIN)
            elif got_ > lim_ and cmd_ > 1e-6:
                cap[k_] = min(cap[k_], cmd_ - (got_ - lim_))
        # The chest's tilt is capped as the view reads it: the pitch the chest adds along the face's azimuth on it
        # (chest_view_tilt), not the swing command. Twisting about MPFB's forward-leaning chest axis tips the chest
        # ~4 deg on its own (a left twist lowers the right side), which on a diagonal look takes from (down and to
        # the side) or adds to (up and to the side) the commanded swing; the command's cap moves (up to twice the
        # cap) until the chest adds its 10 to the view, so a 40 deg change of view is 30 head + 10 chest any way round.
        e_c = chest_view_tilt(hy_)
        for k_, got_, cmd_ in (('ext', e_c, st['tp']), ('flex', -e_c, -st['tp'])):
            lim_ = TORSO[k_]
            if not chest_ok[0]:
                break
            if cmd_ >= cap['t' + k_] - 0.02:
                cap['t' + k_] = clamp(cmd_ + (lim_ - got_), 0.0, 2.0 * lim_)
            elif got_ > lim_ and cmd_ > 1e-6:
                cap['t' + k_] = min(cap['t' + k_], cmd_ - (got_ - lim_))

    def solve(chest_tilt):
        """Refine loop. chest_tilt False: the chest may not tilt for pitch (the head and eyes take it all)."""
        chest_ok[0] = chest_tilt
        cap.update({'rot': NECK['rot'] - NECK_MARGIN, 'flex': NECK['flex'] - NECK_MARGIN,
                    'ext': NECK['ext'] - NECK_MARGIN, 'tflex': TORSO['flex'] if chest_tilt else 0.0,
                    'text': TORSO['ext'] if chest_tilt else 0.0})
        tol_ = 0.0 if 'tilt' in look else LEVEL_TOL
        hy, hp = yaw_pitch(head_dir()[1])
        st['ny'] = clamp(hy, -cap['rot'], cap['rot'])
        st['ty'] = clamp(hy - st['ny'], -TORSO['rot'], TORSO['rot'])
        st['np'] = clamp(hp, -cap['flex'], cap['ext'])
        st['tp'] = clamp(hp - st['np'], -cap['tflex'], cap['text'])
        st['nt'] = clamp(tilt_goal, -lat_lim, lat_lim)
        st['tb'] = clamp(tilt_goal - st['nt'], -bend_lim, bend_lim)
        put()
        it_ = 0
        alpha, err0 = 1.0, None
        for it_ in range(80):
            tighten()
            y1, p1 = yaw_pitch(bone_rot('head').inverted() @ (chest0 @ head_dir()[1]))
            r1 = tilt_goal - eye_line_roll(tol_)
            # Damped steps once the error stops shrinking: with the chest bent far over (P4b) the neck's tilt and
            # turn act on the eye line together and a full step overshoots into a 2-cycle.
            err = math.sqrt(y1 * y1 + p1 * p1 + r1 * r1)
            if err0 is not None and err > 0.8 * err0:
                alpha = max(0.15, alpha * 0.5)
            err0 = err
            # whole turn still wanted per plane, then the neck takes it up to its cap and the torso the rest (the
            # torso never keeps overflow the neck can now take); steps of at most 8 deg
            wy = st['ny'] + st['ty'] + clamp(alpha * y1, -8.0, 8.0)
            wp = st['np'] + st['tp'] + clamp(alpha * p1, -8.0, 8.0)
            wt = st['nt'] + st['tb'] + clamp(alpha * r1, -8.0, 8.0)
            nxt = {'ny': clamp(wy, -cap['rot'], cap['rot']), 'np': clamp(wp, -cap['flex'], cap['ext']),
                   'nt': clamp(wt, -lat_lim, lat_lim)}
            nxt['ty'] = clamp(wy - nxt['ny'], -TORSO['rot'], TORSO['rot'])
            nxt['tp'] = clamp(wp - nxt['np'], -cap['tflex'], cap['text'])
            nxt['tb'] = clamp(wt - nxt['nt'], -bend_lim, bend_lim)
            step = max(abs(nxt[k_] - st[k_]) for k_ in nxt)
            if step < 0.01 and (err < 0.05 or step < 1e-4):
                break
            st.update(nxt)
            put()
        return it_

    def eye_off():
        return math.degrees(FWD.angle(bone_rot('head').inverted() @ (tgt - eye_mid())))
    it = solve(True)
    info['chest_tilt'] = 'used' if abs(st['tp']) > 0.05 else 'not needed'
    if tgt is not None and abs(st['tp']) > 0.05:
        # The chest tilts only where it widens the view: for a near target below or above, tilting carries the eyes
        # toward it and steepens the look by as much as it gains (parallax), so keep the chest still if that leaves
        # the eyes no further off the target.
        with_tilt, cap_t, off1 = dict(st), dict(cap), eye_off()
        it = solve(False)
        if eye_off() > off1 + 0.25:
            st.update(with_tilt)
            cap.update(cap_t)
            put()
        else:
            info['chest_tilt'] = 'skipped (no gain for this near target)'
    ny, np_, nt, ty, tp, tb = (st[k_] for k_ in ('ny', 'np', 'nt', 'ty', 'tp', 'tb'))
    d, hw = wanted()
    yaw, pitch = yaw_pitch(d)
    yaw = unwrap(yaw)
    ey = ep = 0.0
    if tgt is not None:
        dh = (bone_rot('head').inverted() @ (tgt - eye_mid())).normalized()
        ey, ep = yaw_pitch(dh)
        info['eyes_offset'] = round(math.degrees(FWD.angle(dh)), 1)
        # Past the head + chest budget the eyes hold up to their comfortable range sideways, read per eye from its
        # rest look axis as the audit reads it (MPFB's rest pupils sit ~3.4 deg divergent, so the outer eye turns
        # ~3.4 deg more than the mid-eye ray), or an asked lead (wanted() aims the face that far short of the target
        # on the mid-eye ray); the rest of the yaw turns the whole body (apply_pose). resid[sg] = how much further the
        # body should turn toward side sg (+1 left), less the head + chest yaw not yet used (so the body turns only
        # once the neck is at its cap and the chest at its 40, and a turn past that point reads negative and turns
        # back): the leading eye past its comfortable yaw or, for a lead, the smaller of that and the yaw the face
        # still misses of its lead-short aim (the eyes keep whichever is larger, 20 per eye or the lead).
        # A steep look turns the body rather than sending the eyes off obliquely: once the neck is at its pitch cap
        # and the eyes carry the rest of the pitch, their sideways allowance shrinks on an ellipse through 20 sideways
        # and 15 up / 25 down (e = 1 level .. 0 at those pitches; the leading eye's 20 blends toward the eyes looking
        # straight ahead sideways), so a look that needs the eyes well down and to the side turns the body further
        # instead. Pitch and yaw here are the two eyes' mean from their rest look axes, as the audit reads them.
        ye, pe = eye_angles(tgt)
        ym_, pm_ = (ye[0] + ye[1]) / 2, (pe[0] + pe[1]) / 2
        up_ = pm_ > 0
        pitch_capped = st['np'] >= cap['ext'] - 0.05 if up_ else -st['np'] >= cap['flex'] - 0.05
        e_ = math.sqrt(max(0.0, 1.0 - (pm_ / EYE_COMFORT['up' if up_ else 'down']) ** 2)) if pitch_capped else 1.0
        keep = max(EYE_COMFORT['yaw'], min(lead, EYE_MAX['yaw']))
        hy0 = head_angles(chest0)[0]
        res_y = (yaw - hy0 + 180) % 360 - 180                       # yaw the face misses, chest-0 frame
        at_budget = abs(hy0) >= bud['yaw'] - 1.5 or (abs(st['ny']) >= cap['rot'] - 0.5 and
                                                     abs(st['ty']) >= TORSO['rot'] - 0.5)
        # head + chest yaw not yet used: how far the face's wanted yaw sits inside the budget, nil once the neck and
        # the chest commands are both at their caps
        capped = abs(st['ny']) >= cap['rot'] - 0.05 and abs(st['ty']) >= TORSO['rot'] - 0.05
        slack = 0.0 if capped else max(0.0, bud['yaw'] - abs(unwrap(yaw_pitch(hw)[0])))
        miss_y = (unwrap(yaw_pitch(hw)[0]) - hy0 + 180) % 360 - 180    # yaw of the lead-short aim the face misses
        resid = {}
        for sg_ in (1.0, -1.0):
            resid[sg_] = e_ * (max(v_ * sg_ for v_ in ye) - EYE_COMFORT['yaw']) + (1.0 - e_) * ym_ * sg_
            if lead > 0:
                resid[sg_] = min(resid[sg_], sg_ * miss_y)
            resid[sg_] -= slack
        sg0 = 1.0 if ey >= 0 else -1.0
        if not at_budget:
            body = 0.0                       # head + chest not at their yaw budget yet: nothing for the body to do
        elif abs(ep) < 60:
            body = sg0 * max(0.0, resid[sg0])
        else:       # steep target: the eye-in-head yaw is ill-conditioned, use the face's yaw shortfall instead
            body = math.copysign(max(0.0, abs(res_y) - keep), res_y)
        info['_turn_resid'] = resid
        info['eye_keep'] = keep
        if e_ < 1.0 and at_budget:
            info['eye_yaw_share'] = round(e_, 2)      # steep look past the budget: share of the eyes' sideways 20 left
        info['eyes_rest_rel'] = {'yaw': [round(v_, 1) for v_ in ye], 'pitch': [round(v_, 1) for v_ in pe]}
    else:
        body = yaw_pitch(bone_rot('head').inverted() @ (chest0 @ d))[0]      # angles form: yaw the budget missed
    info['pelvis_turn'] = round(body, 2) if abs(body) > 0.5 else 0.0
    info['spine_over'] = {k_: round(v_, 2) for k_, v_ in spine['over'].items()}
    hvc = head_angles(bone_rot('spine01'))     # neck articulation: head vs the posed chest
    tot = head_angles(chest0)                  # whole turn: head vs the chest before overflow
    rr = r2('spine01', 'head')
    roll = eye_line_roll()
    tau = math.degrees(math.asin(clamp((bone_rot('head') @ Vector((1, 0, 0))).z, -1.0, 1.0)))   # + = left ear up
    info.update({'head_aim_error_deg': round(math.degrees(FWD.angle(bone_rot('head').inverted() @ (chest0 @ hw))), 2),
                 'head_roll_deg': round(hvc[2], 2), 'eye_line_roll_deg': round(roll, 2),
                 'eye_line_slope_deg': round(tau, 2), 'tilt_spec': tilt,
                 'mode': 'at' if tgt is not None else 'angles', 'eye_lead': lead,
                 'target_yaw': round(yaw, 1), 'target_pitch': round(pitch, 1),
                 'eyes_yaw': round(ey, 1), 'eyes_pitch': round(ep, 1),
                 'neck_yaw': round(hvc[0], 1), 'neck_pitch': round(hvc[1], 1), 'neck_tilt': round(hvc[2], 1),
                 'neck_r2': {k_: round(v_, 1) for k_, v_ in rr.items()},
                 'head_total': {'yaw': round(tot[0], 1), 'pitch': round(tot[1], 1), 'roll': round(tot[2], 1)},
                 'neck_cmd': {'yaw': round(ny, 1), 'pitch': round(np_, 1), 'tilt': round(nt, 1)},
                 'torso_yaw': round(ty, 1), 'torso_pitch': round(tp, 1), 'torso_bend': round(tb, 1),
                 'chest_view_tilt': round(chest_view_tilt(hvc[0]), 1),
                 'refine_iters': it + 1})
    if tgt is not None:
        info['face_on_target_deg'] = round(math.degrees(FWD.angle(bone_rot('head').inverted() @ (tgt - eye_mid()))),
                                           2)
    if nod:
        info['nod'] = {'asked': nod, 'got': round(nod_got[0], 1)}
        if abs(nod_got[0]) < abs(nod) - 0.05:
            info['nod_note'] = ('nod %g held to %.1f: the head pitches at most %g / %g on the chest and the nod stays '
                                'inside it' % (nod, nod_got[0], NECK['flex'], NECK['ext']))
    if abs(ey) > EYE_MAX['yaw'] or ep > EYE_MAX['up'] or ep < -EYE_MAX['down']:
        info['warning'] = 'gaze beyond eye range: target unreachable without moving the body'
    elif tgt is not None:
        pmax, pmin = max(info['eyes_rest_rel']['pitch']), min(info['eyes_rest_rel']['pitch'])
        if pmax > EYE_COMFORT['up'] or pmin < -EYE_COMFORT['down']:
            up_ = pmax > EYE_COMFORT['up']
            hk_, ct_ = NECK['ext' if up_ else 'flex'], info.get('chest_tilt', 'used')
            why = ('the head nodded %+.1f and the eyes held on the target' % nod_got[0] if nod_got[0] * (1 if up_ else -1)
                   > 0 else 'head %g + chest %g used' % (hk_, TORSO['ext' if up_ else 'flex']) if ct_ == 'used'
                   else 'head %g used, chest tilt %s' % (hk_, ct_))
            info['note'] = ('eyes %+.1f deg %s past their comfortable %g: %s'
                            % (pmax if up_ else pmin, 'up' if up_ else 'down', EYE_COMFORT['up' if up_ else 'down'], why))
    return info, tgt


def eye_angles(tgt):
    """Each eye's yaw and pitch to tgt in the posed head, from its rest look axis (deg, + left / up), [L, R]."""
    R = bone_rot('head').inverted()
    ys, ps = [], []
    for s in 'LR':
        c, _ = eye_ray(s)
        y1, p1 = yaw_pitch(R @ (tgt - c))
        y0, p0 = yaw_pitch(rest3('eye.' + s) @ EYE_CAL[s][1])
        ys.append(y1 - y0)
        ps.append(p1 - p0)
    return ys, ps


def eye_ray(s):
    """Globe centre and look axis (through the iris) of eye s in armature space (EYE_CAL, carried by the posed eye
    bone)."""
    M = PB['eye.' + s].matrix
    return M @ EYE_CAL[s][0], (M.to_3x3().normalized() @ EYE_CAL[s][1]).normalized()


def apply_gaze(P, look_tgt):
    """Eyes on the gaze point (default: the look target, else straight out of the face): MPFB's eye IK aims each eye
    bone, and each IK goal is turned about its eye until the eye's iris axis (EYE_CAL), not the bone, meets the
    point (single-bone IK swings without twist, as Listing's law has it)."""
    g = P.get('gaze')
    if g is not None:
        tgt = to_arm(target_point(g))
    elif look_tgt is not None:
        tgt = look_tgt
    else:
        upd()
        # Straight ahead = the mean of both eyes' rest look axes, carried by the head (eyes centred).
        fwd = sum(((rest3('eye.' + s_) @ EYE_CAL[s_][1]) for s_ in 'LR'), Vector()).normalized()
        tgt = eye_mid() + bone_rot('head') @ (fwd * 2.0)
    upd()
    for side in ('left', 'right'):
        PB[side + '_eye_ik'].matrix = Matrix.Translation(tgt)
    upd()
    for _ in range(8):
        off = 0.0
        for side, s in (('left', 'L'), ('right', 'R')):
            c, f = eye_ray(s)
            want = (tgt - c).normalized()
            off = max(off, math.degrees(f.angle(want)))
            e = PB['eye.' + s].head.copy()
            h = PB[side + '_eye_ik'].matrix.translation.copy()
            PB[side + '_eye_ik'].matrix = Matrix.Translation(e + f.rotation_difference(want) @ (h - e))
        upd()
        if off < 0.005:
            break
    # Lids: upper lid follows eye pitch (down fully, up partly); lower lid a little.
    res = {}
    for s in 'LR':
        e = bone_rot('head').inverted() @ (PB['eye.' + s].tail - PB['eye.' + s].head)
        rest_dir = B['eye.' + s].tail_local - B['eye.' + s].head_local
        _, p_now = yaw_pitch(e)
        _, p_rest = yaw_pitch(rest_dir)
        dp = p_now - p_rest   # + = looking up
        set_rot('orbicularis03.' + s, rest_axis_q('orbicularis03.' + s, (1, 0, 0), -dp * (0.5 if dp > 0 else 0.8)))
        set_rot('orbicularis04.' + s, rest_axis_q('orbicularis04.' + s, (1, 0, 0), -dp * (0.15 if dp > 0 else 0.3)))
        res[s] = round(dp, 1)
    upd()
    err = []
    for s in 'LR':
        c, f = eye_ray(s)
        err.append(round(math.degrees(f.angle(tgt - c)), 3))
    return {'eye_aim_error_deg': err, 'eye_pitch_from_rest': res}


# ----------------------------------------------------------------------------------------------- hands

FINGERS = {'thumb': 1, 'index': 2, 'middle': 3, 'ring': 4, 'pinky': 5}
# Joint flexion at curl = 1 (deg): fingers MCP, PIP, DIP; thumb (unused), MCP, IP (CMC set by opposition).
# Tuned on MPFB's hand (fist lab): at curl 1 the fingertips meet the palm; 10% more and the nails show
# through the back of the hand (LBS on dorsal-lying finger bones).
CURL_MAX = {'thumb': (0, 50, 70), 'index': (74, 86, 50), 'middle': (77, 87, 51), 'ring': (78, 87, 51),
            'pinky': (81, 86, 50)}
SPREAD_DEG = {'index': 6, 'middle': 0, 'ring': -5, 'pinky': -11}    # + = radial, at spread = 1
CUP = {'ring': ('metacarpal3', 6), 'pinky': ('metacarpal4', 12)}    # 4th/5th CMC flexion at curl = 1
# Thumb CMC: oppose = sweep across the palm toward the fingers, abduct = out in front of the palm,
# roll = axial (negative pronates the pad toward the fingers); values x THUMB degrees.
PRESETS = {
    'open':     {'curl': {'thumb': 0.0, 'index': 0.0, 'middle': 0.0, 'ring': 0.0, 'pinky': 0.0}, 'spread': 1.0,
                 'thumb_oppose': -0.3, 'thumb_abduct': 0.2, 'thumb_roll': 0.0},
    'relaxed':  {'curl': {'thumb': 0.25, 'index': 0.18, 'middle': 0.25, 'ring': 0.3, 'pinky': 0.36}, 'spread': -0.4,
                 'thumb_oppose': 0.3, 'thumb_abduct': 0.3, 'thumb_roll': -0.2},
    'fist':     {'curl': {'thumb': 0.8, 'index': 1.0, 'middle': 1.0, 'ring': 1.0, 'pinky': 1.0}, 'spread': -0.3,
                 'thumb_oppose': 1.1, 'thumb_abduct': 0.4, 'thumb_roll': -0.6},
    # 'point': the curled fingers cascade (little finger tightest), so they read as three separate fingers rather than
    # one fused fist (at 1.0 / 1.0 / 1.0 adjacent fingers sit 0.5-0.7 mm apart and render as one lump).
    'point':    {'curl': {'thumb': 0.6, 'index': 0.0, 'middle': 0.8, 'ring': 0.9, 'pinky': 1.0}, 'spread': 0.0,
                 'thumb_oppose': 1.1, 'thumb_abduct': 0.5, 'thumb_roll': -0.6},
    # 'wrap': fingers and thumb are solved against the gripped object's skinned contact (fallback: these curls).
    'hold-glass': {'curl': {'thumb': 0.3, 'index': 0.5, 'middle': 0.55, 'ring': 0.6, 'pinky': 0.65}, 'spread': -0.15,
                   'thumb_oppose': 0.8, 'thumb_abduct': 0.6, 'thumb_roll': -0.6, 'wrap': True},
}
CURL_MAX.update({k_: tuple(v_) for k_, v_ in SPEC.get('curl_max', {}).items()})
THUMB = SPEC.get('thumb_axes', {'oppose': 35, 'abduct': 45, 'roll': 35})   # CMC deg at 1.0


def hand_rest_frame(s):
    """Rest (fingers f0, palm normal n0 pointing out of the palm, radial r0) in armature rest space."""
    w = B['wrist.' + s].head_local
    f0 = (B['finger3-1.' + s].head_local - w).normalized()
    r0 = (B['finger2-1.' + s].head_local - B['finger5-1.' + s].head_local)
    r0 = (r0 - f0 * f0.dot(r0)).normalized()
    n0 = r0.cross(f0) if s == 'R' else f0.cross(r0)
    return f0, n0, r0


def palm_point(s, at=0.6):
    """Rest-space point on the palmar skin, `at` of the way from the wrist to the knuckles (contact for grips)."""
    f0, n0, _ = hand_rest_frame(s)
    c = sum(((B['metacarpal%d.%s' % (i, s)].head_local).lerp(B['metacarpal%d.%s' % (i, s)].tail_local, at)
             for i in range(1, 5)), Vector()) / 4
    idx = np.concatenate([DOM[n] for n in ('metacarpal1.' + s, 'metacarpal2.' + s, 'metacarpal3.' + s,
                                           'metacarpal4.' + s, 'wrist.' + s) if n in DOM])
    co = REST_ARM[idx]
    rel = co - np.array(c)
    t = rel @ np.array(n0)
    lateral = np.linalg.norm(rel - np.outer(t, np.array(n0)), axis=1)
    near = t[lateral < 0.012]
    return c + n0 * float(near.max())


def finger_axes(s):
    """Per finger bone: flexion = local +X (MPFB's grip convention); spread axis local Z signed to radial."""
    _, _, r0 = hand_rest_frame(s)
    sgn = {}
    for f, i in FINGERS.items():
        if f == 'thumb':
            continue
        n = 'finger%d-1.%s' % (i, s)
        x = rest3(n).col[0]
        sgn[f] = 1 if (-x).dot(r0) > 0 else -1     # +Z rotation moves Y toward -X
    return sgn


def thumb_cmc_q(s, oppose, abduct, roll):
    n = 'finger1-1.' + s
    f0, n0, r0 = hand_rest_frame(s)
    y = (B[n].tail_local - B[n].head_local).normalized()
    a_abd = y.cross(n0).normalized()                     # rotates the thumb toward the palm side
    a_opp = n0 if n0.cross(y).dot(-r0) > 0 else -n0       # sweeps it across the palm toward the pinky
    a_roll = y if s == 'R' else -y
    return rest_axis_q(n, a_opp, oppose) @ rest_axis_q(n, a_abd, abduct) @ rest_axis_q(n, a_roll, roll)


def hand_params(h):
    shape = dict(PRESETS.get(h.get('shape', 'relaxed'), PRESETS['relaxed']))
    curls = dict(shape['curl'])
    curls.update(h.get('curl', {}))
    return shape, curls


def set_fingers(s, h, joints=None):
    """joints: optional {finger: [deg, deg, deg]} explicit angles overriding the curl mapping (ring / pinky: a 4th
    value is their metacarpal's flexion, the palm's cupping)."""
    shape, curls = hand_params(h)
    spread = h.get('spread', shape['spread'])
    sgn = finger_axes(s)
    for f, i in FINGERS.items():
        ang = joints[f] if joints and f in joints else [CURL_MAX[f][j] * curls[f] for j in range(3)]
        if f == 'thumb':
            opp = h.get('thumb_oppose', shape['thumb_oppose'])
            abd = h.get('thumb_abduct', shape.get('thumb_abduct', 0.2))
            roll = h.get('thumb_roll', shape.get('thumb_roll', 0.0))
            set_rot('finger1-1.' + s, thumb_cmc_q(s, THUMB['oppose'] * opp, THUMB['abduct'] * abd, THUMB['roll'] * roll))
            set_rot('finger1-2.' + s, local_q((1, 0, 0), ang[1]))
            set_rot('finger1-3.' + s, local_q((1, 0, 0), ang[2]))
            continue
        sp = SPREAD_DEG[f] * spread * sgn[f]
        set_rot('finger%d-1.%s' % (i, s), local_q((0, 0, 1), sp) @ local_q((1, 0, 0), ang[0]))
        set_rot('finger%d-2.%s' % (i, s), local_q((1, 0, 0), ang[1]))
        set_rot('finger%d-3.%s' % (i, s), local_q((1, 0, 0), ang[2]))
        if f in CUP:
            cup = ang[3] if len(ang) > 3 else (0.0 if shape.get('wrap') else CUP[f][1] * curls[f])
            set_rot('%s.%s' % (CUP[f][0], s), local_q((1, 0, 0), cup))


# ----------------------------------------------------------------------------------------------- arms

# Shoulder girdle (joint-anatomy spec 2.3, coupling 1-8). The R3 thorax frame lives in spine01's local space: up =
# spine01's axis, lat = SC_R -> SC_L (clavicle heads) made perpendicular to it, fwd = lat x up. With the humerus at
# elevation theta (angle of shoulder -> elbow from thorax-down) in plane phi (0 = abduction, +90 = flexion, 180 =
# across the chest): the GH-SC line rises dg = rhythm x (theta - start) above the 30 deg setting phase (+6 at 90,
# +9 at 120, +14 at 170; the GH centre rises ~0.02 H overhead), split between clavicle.X (clavicle_share; the
# clavicle itself rises only ~10 deg at full elevation) and shoulder01.X (the scapula's upward rotation lifting the
# acromion), solved so the GH-SC line lands on the target; it protracts with the plane of elevation (prot_plane x phi,
# ramped in over theta 20-60: reaching across the chest pairs with 5-15 deg), retracts when the arm goes behind the
# trunk (retract_behind x phi) and as it goes overhead (retract_overhead x (theta - 90)). shrug (pose.shrug, deg of
# GH-SC elevation, clavicle only, arm keeps hanging) adds to the elevation; the total stays inside min_elev..max_elev
# (spec S5: depression 10, full shrug 25-35, max 40) and max_ret..max_prot.
GIRDLE = {'rhythm': 0.10, 'start': 30, 'clavicle_share': 0.7, 'min_elev': -10, 'max_elev': 40, 'prot_plane': 0.10,
          'retract_behind': 0.25, 'retract_overhead': 0.10, 'max_prot': 15, 'max_ret': 25}
GIRDLE.update(SPEC.get('girdle', {}))
SHRUG = {'L': 0.0, 'R': 0.0}           # deg of shrug per side, set by apply_pose from pose.shrug
GIRDLE_REP = {}                        # last girdle placement per side
_SP = B['spine01'].matrix_local.inverted()
_THX = {}
for s_ in SIDES:
    _cl, _sh, _ua = 'clavicle.' + s_, 'shoulder01.' + s_, 'upperarm01.' + s_
    _THX[s_] = {'cl': _SP @ B[_cl].matrix_local, 'sh': B[_cl].matrix_local.inverted() @ B[_sh].matrix_local,
                'ua': B[_sh].matrix_local.inverted() @ B[_ua].matrix_local}
_THX['up'] = Vector((0, 1, 0))
_lat = (_THX['L']['cl'].translation - _THX['R']['cl'].translation)
_THX['lat'] = (_lat - _THX['up'] * _THX['up'].dot(_lat)).normalized()
_THX['fwd'] = _THX['lat'].cross(_THX['up'])
_up_a, _fwd_a = B['spine01'].matrix_local.to_3x3() @ _THX['up'], B['spine01'].matrix_local.to_3x3() @ _THX['fwd']


def girdle_q(n, sg, elev, prot):
    """Basis rotation of a girdle bone: elevation (+ raises the lateral end) about the thorax forward axis, then
    protraction (+ moves it forward) about thorax up, both in the rest thorax frame."""
    return rest_axis_q(n, _fwd_a * sg, elev) @ rest_axis_q(n, -_up_a * sg, prot)


def girdle_gh(s, e1, e2, prot):
    """(SC, GH) in spine01-local space with clavicle elevation e1, shoulder01 elevation e2, clavicle protraction."""
    sg, T = SIDES[s], _THX[s]
    Mc = T['cl'] @ girdle_q('clavicle.' + s, sg, e1, prot).to_matrix().to_4x4()
    Ms = Mc @ T['sh'] @ girdle_q('shoulder01.' + s, sg, e2, 0.0).to_matrix().to_4x4()
    return T['cl'].translation, (Ms @ T['ua']).translation


def girdle_angles(s, sc, gh):
    """R3 girdle angles (g elevation, p protraction) of the SC -> GH line, deg, in spine01-local space."""
    v = (gh - sc).normalized()
    side = _THX['lat'] * SIDES[s]
    return math.degrees(math.asin(clamp(v.dot(_THX['up']), -1, 1))), \
        math.degrees(math.atan2(v.dot(_THX['fwd']), v.dot(side)))


G_REST = {s_: girdle_angles(s_, *girdle_gh(s_, 0, 0, 0)) for s_ in SIDES}


def humerus_angles(s, u_arm):
    """R3 elevation theta and plane phi (deg) of the armature-space shoulder -> elbow direction u_arm."""
    u = (PB['spine01'].matrix.to_3x3().inverted() @ Vector(u_arm)).normalized()
    th = math.degrees(u.angle(-_THX['up']))
    phi = math.degrees(math.atan2(u.dot(_THX['fwd']), u.dot(_THX['lat'] * SIDES[s]))) if 10 <= th <= 170 else None
    return th, phi


def girdle_target(s, th, phi):
    """(rhythm elevation, shrug elevation, protraction) of the SC -> GH line, deg, for humerus theta / phi."""
    G = GIRDLE
    rh = G['rhythm'] * max(0.0, th - G['start'])
    sh = SHRUG.get(s, 0.0)
    tot = clamp(rh + sh, G['min_elev'], G['max_elev'])
    rh = clamp(rh, 0.0, max(0.0, tot - min(sh, 0.0)))
    sh = tot - rh
    pr = 0.0
    if phi is not None:
        if phi >= 0:
            pr = G['prot_plane'] * min(phi, 130.0) * clamp((th - 20) / 40, 0, 1)
        else:
            pr = max(G['retract_behind'] * phi, -G['max_ret']) * clamp((th - 10) / 20, 0, 1)
    pr -= G['retract_overhead'] * max(0.0, th - 90)
    return rh, sh, clamp(pr, -G['max_ret'], G['max_prot'])


def girdle_solve(s, rh, sh, pr):
    """Clavicle and shoulder01 elevations (e1, e2) that raise the SC -> GH line by rh + sh: the clavicle takes the
    shrug and clavicle_share of the rhythm, shoulder01 the rest (secant on the GH-SC elevation)."""
    tgt = G_REST[s][0] + rh + sh
    e1 = GIRDLE['clavicle_share'] * rh + sh
    f0 = girdle_angles(s, *girdle_gh(s, e1, 0.0, pr))[0] - tgt
    if abs(f0) < 0.05:
        return e1, 0.0
    f1 = girdle_angles(s, *girdle_gh(s, e1, 10.0, pr))[0] - tgt
    e2 = -10.0 * f0 / (f1 - f0) if abs(f1 - f0) > 1e-6 else 0.0
    return e1, e2


def girdle_set(s, e1, e2, pr):
    sg = SIDES[s]
    set_rot('clavicle.' + s, girdle_q('clavicle.' + s, sg, e1, pr))
    set_rot('shoulder01.' + s, girdle_q('shoulder01.' + s, sg, e2, 0.0))


def ik_elbow(S, W, bend, L1, L2):
    """Two-bone IK elbow position for shoulder S, wrist goal W, elbow bend direction."""
    d = Vector(W) - S
    D = clamp(d.length, abs(L1 - L2) * 1.05, (L1 + L2) * 0.998)
    dn = d.normalized()
    a = (L1 * L1 - L2 * L2 + D * D) / (2 * D)
    hh = math.sqrt(max(0.0, L1 * L1 - a * a))
    b = Vector(bend) - dn * dn.dot(Vector(bend))
    b.normalize()
    return S + dn * a + b * hh


def place_girdle(s, W, bend, L1, L2):
    """Scapulohumeral rhythm for a wrist goal: the girdle follows the humerus elevation the IK will give from the
    raised shoulder (fixed point, 4 passes), then is posed. Returns its report."""
    M = PB['spine01'].matrix
    S = M @ girdle_gh(s, 0, 0, 0)[1]
    th, phi = humerus_angles(s, Vector(W) - S)
    for _ in range(4):
        rh, sh, pr = girdle_target(s, th, phi)
        e1, e2 = girdle_solve(s, rh, sh, pr)
        S = M @ girdle_gh(s, e1, e2, pr)[1]
        th, phi = humerus_angles(s, ik_elbow(S, W, bend, L1, L2) - S)
    girdle_set(s, e1, e2, pr)
    return {'theta': round(th, 1), 'phi': None if phi is None else round(phi, 1), 'elevation': round(rh + sh, 1),
            'shrug': round(sh, 1), 'protraction': round(pr, 1), 'clavicle': round(e1, 1), 'shoulder01': round(e2, 1)}


def hold_girdle(s):
    """Girdle for an arm posed without a wrist goal (hanging): only the shrug (theta stays in the setting phase)."""
    rh, sh, pr = girdle_target(s, 0.0, None)
    e1, e2 = girdle_solve(s, rh, sh, pr)
    girdle_set(s, e1, e2, pr)
    GIRDLE_REP[s] = {'theta': None, 'phi': None, 'elevation': round(rh + sh, 1), 'shrug': round(sh, 1),
                     'protraction': round(pr, 1), 'clavicle': round(e1, 1), 'shoulder01': round(e2, 1)}
    upd()
    return GIRDLE_REP[s]


# Elbow, forearm and wrist read with the joint-anatomy spec's recipes, as audit/audit.py reads them, so the limits the
# solvers keep are the ones the audit grades. R5: hinge s = the rest lowerarm01 X carried by upperarm02 (the carrying
# angle tilts it off the humerus), m = s toward the midline, flexion theta = angle between the shoulder -> elbow and
# elbow -> wrist lines projected square to s (+ = flexion). R6: forearm rotation phi = the forearm-carried palm normal
# about the elbow -> wrist line f, against m (+ supination, 0 = thumb up with the elbow bent). R7: wrist from the
# third-knuckle line k (finger3-1 head - wrist head) against f and the palm normal n / thumb direction r carried by
# lowerarm02: psi = atan2(k.n, k.f) (+ palmar flexion), delta = asin(k.r) (+ radial). Rest palm normal = the way the
# middle PIP moves under a 20 deg finger3-1 curl, square to k; r = wrist -> thumb base, square to f and n.
ARM_CAL = {}
for s_, sg_ in SIDES.items():
    _S0, _E0, _W0 = B['upperarm01.' + s_].head_local, B['lowerarm01.' + s_].head_local, B['wrist.' + s_].head_local
    _hx = rest3('lowerarm01.' + s_).col[0].normalized()
    _k0 = (B['finger3-1.' + s_].head_local - _W0).normalized()
    _L3 = B['finger3-1.' + s_].length
    _dp = rest3('finger3-1.' + s_) @ Vector((0, _L3 * (math.cos(math.radians(20)) - 1),
                                            _L3 * math.sin(math.radians(20))))
    _n = (_dp - _k0 * _k0.dot(_dp)).normalized()
    _fa = (_W0 - _E0).normalized()
    _r = B['finger1-1.' + s_].head_local - _W0
    _r = _r - _fa * _fa.dot(_r)
    _r = (_r - _n * _n.dot(_r)).normalized()
    if (_n.dot(_fa.cross(_r)) if s_ == 'L' else _n.dot(_r.cross(_fa))) < 0:
        _n = -_n
    _u0 = (_E0 - _S0).normalized()
    _up, _fp = _u0 - _hx * _hx.dot(_u0), _fa - _hx * _hx.dot(_fa)
    _f5 = Quaternion(_hx, math.radians(5)) @ _fa        # +X on lowerarm01 must read as more flexion
    _f5 = _f5 - _hx * _hx.dot(_f5)
    _th0 = math.degrees(math.atan2(_up.cross(_fp).dot(_hx), _up.dot(_fp)))
    _ths = 1 if math.degrees(math.atan2(_up.cross(_f5).dot(_hx), _up.dot(_f5))) > _th0 else -1
    ARM_CAL[s_] = {'hinge': _hx, 'msign': 1 if _hx.x * sg_ < 0 else -1, 'n': _n, 'r': _r, 'thsign': _ths,
                   'theta0': _ths * _th0,
                   'u0': _u0, 'f0': _fa, 'L1': (_E0 - _S0).length, 'L2': (_W0 - _E0).length,
                   'P': _up.length * _fp.length, 'Q': _u0.dot(_hx) * _fa.dot(_hx)}


def elbow_frame(s):
    """(R5 flexion theta deg, hinge s, medial m, u = shoulder -> elbow, f = elbow -> wrist), armature space."""
    C = ARM_CAL[s]
    S, E, W = PB['upperarm01.' + s].head, PB['lowerarm01.' + s].head, PB['wrist.' + s].head
    sp = (bone_rot('upperarm02.' + s) @ C['hinge']).normalized()
    u, f = (E - S).normalized(), (W - E).normalized()
    up, fp = u - sp * sp.dot(u), f - sp * sp.dot(f)
    return C['thsign'] * math.degrees(math.atan2(up.cross(fp).dot(sp), up.dot(fp))), sp, sp * C['msign'], u, f


def arm_dist(s, theta):
    """Shoulder -> wrist distance (armature units) at R5 elbow flexion theta (deg)."""
    C = ARM_CAL[s]
    c = C['P'] * math.cos(math.radians(theta)) + C['Q']
    return math.sqrt(C['L1'] ** 2 + C['L2'] ** 2 + 2 * C['L1'] * C['L2'] * c)


# Twist shares of the proximal bone of each pair (spec E6: each 0.35-0.65 of the total): humerus upperarm01 / 02 and
# forearm lowerarm01 / 02. The forearm's skin blends lowerarm01 into lowerarm02 at mid-forearm, where the difference
# between the two twists pinches it (candy wrapper): 0.45 keeps that section >= 0.9 of its rest area at ~80 deg of
# roll while the elbow end still turns less than the wrist end.
TWIST_SPLIT = (SPEC.get('twist_split', {}).get('humerus', 0.5), SPEC.get('twist_split', {}).get('forearm', 0.45))


def solve_arm(s, W, hand_R, bend, twist_split=TWIST_SPLIT, girdle=True):
    """Two-bone IK in armature space. W = wrist joint goal, hand_R = rest->posed rotation of the hand,
    bend = direction the elbow should point; girdle False keeps the girdle as it is (hold_girdle). The elbow is the
    rig's hinge (lowerarm01 X, tilted off the humerus by the carrying angle): the flexion that puts the wrist at the
    goal distance is found about it, the whole arm is turned so the elbow points along bend, and the forearm is
    hinged on the posed upper arm. Flexion stays within ELBOW min..flex: a goal nearer than the flexion cap allows
    (goal_close_m) or beyond reach (reach_short_m) leaves the wrist short of it on the shoulder -> goal line.
    Returns a report dict."""
    ua1, ua2, la1, la2, wr = ('upperarm01.' + s, 'upperarm02.' + s, 'lowerarm01.' + s, 'lowerarm02.' + s,
                              'wrist.' + s)
    C = ARM_CAL[s]
    L1, L2 = C['L1'], C['L2']
    upd()
    gird = place_girdle(s, W, bend, L1, L2) if girdle else GIRDLE_REP.get(s)
    GIRDLE_REP[s] = gird
    # Joints only rotate: clear the float residue each set_matrix leaves in .location, or it random-walks over the
    # thousands of solves of a grip search (0.12 mm on the upper arm in P4b).
    for n_ in (ua1, la1, wr):
        PB[n_].location = (0, 0, 0)
    upd()
    S = PB[ua1].head.copy()
    d = Vector(W) - S
    D = d.length
    d_lo, d_hi = arm_dist(s, ELBOW['flex']), arm_dist(s, ELBOW.get('min', 7.0))
    short, close = max(0.0, D - d_hi), max(0.0, d_lo - D)
    D = clamp(D, d_lo, d_hi)
    dn = d.normalized()
    W = S + dn * D
    E = ik_elbow(S, W, bend, L1, L2)
    th = math.degrees(math.acos(clamp(((D * D - L1 * L1 - L2 * L2) / (2 * L1 * L2) - C['Q']) / C['P'], -1, 1)))
    f_r = Quaternion(C['hinge'], math.radians(C['thsign'] * (th - C['theta0']))) @ C['f0']
    # Upper arm: rest (humerus, forearm at that flexion) onto the posed (humerus, forearm); humeral twist split.
    yu0, yu = C['u0'], (E - S).normalized()
    Ru = frame_yx(yu, W - E) @ frame_yx(yu0, f_r).transposed()
    Rs = yu0.rotation_difference(yu).to_matrix()
    tw_u = twist_angle((Rs.inverted() @ Ru).to_quaternion(), yu0)
    Ru1 = Rs @ Quaternion(yu0, math.radians(tw_u * twist_split[0])).to_matrix()
    set_matrix(ua1, Ru1 @ rest3(ua1), S)
    upd()
    set_rot(ua2, local_q((0, 1, 0), tw_u * (1 - twist_split[0])))
    upd()
    # Forearm: hinged about the hinge the posed upper arm carries, flexed until it points at the goal.
    Ep = PB[la1].head.copy()
    R2 = bone_rot(ua2)
    sp = (R2 @ C['hinge']).normalized()
    a_, b_ = R2 @ C['f0'], W - Ep
    a_, b_ = a_ - sp * sp.dot(a_), b_ - sp * sp.dot(b_)
    Rl = Quaternion(sp, math.atan2(a_.cross(b_).dot(sp), a_.dot(b_))).to_matrix() @ R2
    yl0 = C['f0']
    # Forearm pronation/supination: the twist part of the hand's rotation relative to the forearm.
    tw_f = twist_angle((Rl.inverted() @ hand_R).to_quaternion(), yl0)
    set_matrix(la1, Rl @ Quaternion(yl0, math.radians(tw_f * twist_split[1])).to_matrix() @ rest3(la1), Ep)
    upd()
    set_rot(la2, local_q((0, 1, 0), tw_f * (1 - twist_split[1])))
    upd()
    set_matrix(wr, hand_R @ rest3(wr))
    upd()
    wq = PB[wr].rotation_quaternion
    return {'reach_short_m': round(short * SCALE, 4), 'goal_close_m': round(close * SCALE, 4),
            'wrist_err_m': round((PB[wr].head - W).length * SCALE, 4), 'elbow_flex': round(elbow_frame(s)[0], 1),
            'humeral_twist': round(tw_u, 1), 'forearm_twist': round(tw_f, 1),
            'wrist_swing': round(math.degrees(wq.angle), 1), 'girdle': gird}


def carry_forearm(s, ua, fa):
    """Forearm direction for upper-arm direction ua that keeps the humeral rotation and elbow flexion of an arm
    drawn with a square hinge and its forearm along fa (the hinge normal to ua and fa): on the rig's tilted hinge the
    forearm then angles out by the carrying angle instead of the humerus rolling to hide it."""
    C = ARM_CAL[s]
    h = ua.cross(fa)
    if h.length < 1e-6:
        return Vector(fa).normalized()
    R = frame_yx(ua, h) @ frame_yx(C['u0'], C['hinge'] * C['thsign']).transposed()
    th = math.degrees(Vector(ua).angle(Vector(fa)))
    return (R @ (Quaternion(C['hinge'], math.radians(C['thsign'] * (th - C['theta0']))) @ C['f0'])).normalized()


def hand_R_for(s, f, n):
    f0, n0, _ = hand_rest_frame(s)
    return frame_yz(f, n) @ frame_yz(f0, n0).transposed()


# Arm hanging without a goal (setup_hand): the chest-frame pose is swung back toward world-down by w of the chest's
# tilt from world vertical (forward, back, sideways or any mix; the twist about vertical stays), w a smoothstep from 0
# at tilt[0] to 1 at tilt[1] deg, so the standing hang (P1 leans 6 deg back with its pelvic tilt) is the tuned
# chest-frame one; at w = 1 the upper arm hangs 'out' deg out of world-down and none back. The tilt taken back out is
# capped at max_flex for a forward lean and max_side for a lean back or sideways (blended by the lean direction), which
# keeps the humerus inside S2 (theta <= 172; behind the trunk the extension stays <= max_side + 5 against S2's 65).
# out_step / out_max: swing-out steps (deg of abduction, then two halvings back toward the last step that was inside)
# while the arm, forearm or hand skin is inside the torso, head or a leg (a side bend's convex-side arm comes to rest
# against the ribs, the concave side's hand off the thigh). abduct: the upright hang's humeral abduction in the chest
# frame (deg); carry: the share of the carrying angle a palm-to-thigh hang shows (setup_hand).
HANG = {'tilt': (6.5, 16.5), 'out': 3.0, 'max_flex': 150.0, 'max_side': 40.0, 'out_step': 6.0, 'out_max': 60.0,
        'abduct': 7.0, 'carry': 0.5}
HANG.update(SPEC.get('hang', {}))


def hang_frame(chest):
    """(chest tilt from vertical, deg; its forward part, deg + = forward; weight w; rest -> posed rotation of a
    hanging arm) for chest = bone_rot of spine01: the chest's own rotation with w of its tilt taken back out."""
    up = (AWI.to_3x3() @ Vector((0, 0, 1))).normalized()
    u, fh = (chest @ Vector((0, 0, 1))).normalized(), (chest @ Vector((1, 0, 0))).cross(up)
    q = chest.to_quaternion()
    tilt = math.degrees(u.angle(up))
    fwd = math.degrees(math.atan2(u.dot(fh.normalized()), u.dot(up))) if fh.length > 0.3 else 0.0
    k = up.cross(u)
    if k.length < 1e-6:
        return 0.0, 0.0, 0.0, q
    t = clamp((tilt - HANG['tilt'][0]) / (HANG['tilt'][1] - HANG['tilt'][0]), 0.0, 1.0)
    w = t * t * (3 - 2 * t)
    h = u - up * u.dot(up)
    cf = clamp(h.normalized().dot(fh.normalized()), 0.0, 1.0) if fh.length > 0.3 else 0.0
    cap = HANG['max_side'] + (HANG['max_flex'] - HANG['max_side']) * cf * cf
    return tilt, fwd, w, Quaternion(k.normalized(), math.radians(-min(tilt, cap) * w)) @ q


def default_bend(s):
    sg = SIDES[s]
    chest = bone_rot('spine01')
    return chest @ Vector((sg * 0.2, 0.15, -0.45))   # elbow points down, a little out and back


# ----------------------------------------------------------------------------------------------- joint limits

# Wrist hard limits (deg from neutral = third-knuckle line along the forearm, R7): extension 70, flexion 80,
# ulnar 30, radial 20. 'load' = elliptical combination (1.0 = on the limit boundary of the circumduction ellipse);
# the ellipse is the limit, so a combined pose (e.g. extension + ulnar deviation) with load > 1 is a hit even when
# each axis is inside its own range. The spec's own ellipse (E7: flexion 80, extension 70, radial 20, ulnar 40) holds
# too, shrunk to 0.8 off the dart-thrower's path (flexion with radial deviation, extension with ulnar); 'load' is the
# larger of the two. WRIST_NATURAL: Ryu 1991's functional ranges (extension 60, flexion 54, radial 17, ulnar 40); the
# solvers pay for going past them (the audit warns there).
WRIST = SPEC.get('wrist_limits', {'ext': 70, 'flex': 80, 'ulnar': 30, 'radial': 20})
WRIST_NATURAL = SPEC.get('wrist_natural', {'ext': 60, 'flex': 54, 'ulnar': 40, 'radial': 17})
# Forearm rotation, deg from mid-position (palm facing the medial elbow-hinge direction, i.e. thumb up with the
# elbow bent): pronation 80, supination 85. Humeral axial rotation, deg from neutral (arm hanging, forearm forward;
# the twist left after the shortest swing from hanging, in the thorax frame): internal 70, external 90.
# Both are measured from the posed joint positions, not against MakeHuman's rest pose.
FOREARM = SPEC.get('forearm_limits', {'pron': 80, 'sup': 85})
HUMERUS = SPEC.get('humerus_limits', {'int': 70, 'ext': 90})
# Elbow flexion (R5, about the rig's hinge): about 145-150 active, about 160 passive; past ~150 the forearm skin sinks
# into the biceps (measured 27-33 mm at 160). solve_arm stops the elbow at 'flex' (a nearer goal leaves the wrist
# short of it) and keeps 'min' of flexion when straightening (a relaxed straight arm, never hyperextended).
ELBOW = {'flex': 150, 'min': 7.0}
ELBOW.update(SPEC.get('elbow_limits', {}))
# Humeral rotation overhead (spec 2.3 coupling 6, test S4): with the humerus elevated >= 120 deg near the frontal or
# scapular plane (|phi| <= 30) the elbow crease turns 20-95 deg toward medial (external rotation; anatomically ~30-70,
# palms facing each other overhead needs ~90 with the forearm near full supination) and never faces lateral; above
# 172 deg it may face at most 20 deg lateral. alpha = the R4 crease angle (0 = crease forward, + = toward medial),
# measured like the audit: the upperarm02 axis that best matches the crease at rest, made perpendicular to the
# humerus, against the thorax frame. 'soft' = the solvers start paying this far inside the band (end-range).
CREASE = SPEC.get('crease_limits', {'theta': 120, 'phi': 30, 'min': 20, 'max': 95, 'lat_max': 20, 'soft': 10})
_CREASE_AX = {}
for s_ in SIDES:
    _u0 = (B['lowerarm01.' + s_].head_local - B['upperarm01.' + s_].head_local).normalized()
    _f0 = (B['wrist.' + s_].head_local - B['lowerarm01.' + s_].head_local).normalized()
    _n0 = (_f0 - _u0 * _u0.dot(_f0)).normalized()
    _R0 = rest3('upperarm02.' + s_)
    _i = max(range(3), key=lambda i_: abs(_R0.col[i_].dot(_n0)))
    _CREASE_AX[s_] = (_i, 1 if _R0.col[_i].dot(_n0) > 0 else -1)


def crease_angles(s):
    """(theta, phi, alpha, lateral crease deg) of arm s from the posed bones (R3 thorax frame, R4 crease axis)."""
    M = PB['spine01'].matrix.to_3x3()
    up = (M @ _THX['up']).normalized()
    lat = PB['clavicle.L'].head - PB['clavicle.R'].head
    lat = (lat - up * up.dot(lat)).normalized()
    fwd, side = lat.cross(up), lat * SIDES[s]
    u = (PB['lowerarm01.' + s].head - PB['upperarm01.' + s].head).normalized()

    def perp(v):
        return (v - u * u.dot(v)).normalized()
    i, sg = _CREASE_AX[s]
    n = perp(PB['upperarm02.' + s].matrix.to_3x3().col[i] * sg)
    th = math.degrees(u.angle(-up))
    phi = math.degrees(math.atan2(u.dot(fwd), u.dot(side))) if 10 <= th <= 170 else None
    alpha = math.degrees(math.atan2(n.dot(perp(-side)), n.dot(perp(fwd))))
    return th, phi, alpha, math.degrees(math.asin(clamp(n.dot(perp(side)), -1, 1)))


def crease_eval(s, phi_goal=None):
    """(end-range cost, overflow deg, values) of the overhead crease rule; zeros when it does not apply. phi_goal:
    the plane of the shoulder -> goal line; when it lies in the band the rule holds whatever plane the humerus ends
    in (a search may not leave the band by swinging the elbow, which with the elbow near straight moves the humerus
    plane by up to ~20 deg overhead)."""
    th, phi, al, lat = crease_angles(s)
    C = CREASE
    if th > 172:
        return 0.0, max(0.0, lat - C['lat_max']), (th, phi, al, lat)
    in_band = (phi is not None and abs(phi) <= C['phi']) or (phi_goal is not None and abs(phi_goal) <= C['phi'])
    if th < C['theta'] or not in_band:
        return 0.0, 0.0, (th, phi, al, lat)
    over = max(0.0, al - C['max']) + max(0.0, C['min'] - al)
    soft = max(0.0, al - (C['max'] - C['soft'])) + max(0.0, (C['min'] + C['soft']) - al)
    return 0.02 * min(soft, C['soft']), over, (th, phi, al, lat)
# Grip search window: palm angle round the glass, finger tilt, elbow swivel about the shoulder-wrist line, and the
# grip height (+/- around the spec, fraction of glass height). A glass below the shoulder is reached with the forearm
# sloping down, and a level wrap on it costs radial deviation equal to that slope, so the fingers may wrap the glass
# diagonally, down to 40 deg (a hand coming down onto a glass on a table).
GRIP_WIN = {'angle': (50, 90, 5), 'tilt': (-10, 40, 5), 'swivel': (-40, 40, 10), 'height': (-0.08, 0.08, 0.08)}
GRIP_WIN.update({k_: tuple(v_) for k_, v_ in SPEC.get('grip_window', {}).items()})
# Second stage, only when nothing in GRIP_WIN is within limits without straining (wrist load, forearm or humeral
# rotation past GRIP_EASY of its range, or any end-range cost; e.g. a short person holding the glass high): the hand
# may also wrap the glass diagonally (fingers up to 45 deg up, or 50 down), further round it, with the elbow further
# out; the cheapest of both windows is kept. A glass at face height held with level fingers needs ~88 deg of
# supination (R6; limit 85); 45 deg up brings it to ~77. The 1.58 m woman's glass at 1.2 m (a_h158): the level-finger
# window's best was wrist extension 50 / ulnar 18 (load 0.95) with supination 77 and the elbow at 129, a strained
# hold inside every limit; widened, she wraps it 30 deg fingers-up with the wrist at extension 12 / ulnar 5 (load
# 0.24), supination 63 and the elbow at 117.
GRIP_WIDE = dict(GRIP_WIN, angle=(50, 110, 5), tilt=(-45, 50, 5), swivel=(-40, 70, 10))
GRIP_WIDE.update({k_: tuple(v_) for k_, v_ in SPEC.get('grip_window_wide', {}).items()})
GRIP_EASY = SPEC.get('grip_easy_load', 0.75)
# Point / reach search: cost per degree of palm roll away from the spec's palm direction (the image model copies the
# hand's orientation, so a limit is met mostly with the elbow swivel and forearm, the palm turning only as needed).
PALM_ROLL_COST = SPEC.get('palm_roll_cost', 0.02)
# Overhead goals (shoulder -> goal >= crease_limits.theta 120 up): palms facing each other overhead need the elbow
# crease turned ~85-90 toward medial (humeral external rotation) with the forearm near full supination, i.e. the elbow
# swung 60-80 deg round the shoulder -> wrist line. With the old +/-40 the search could not reach it and turned the
# palms 45 deg toward the camera instead (P3: a 'hands up' gesture, not a reach). The swivel range widens to
# +/-overhead_swivel there, and the crease band is held by the goal's plane as well (crease_eval). A palm turned more
# than palm_roll_note deg from the spec's is reported as a note. An 'open' hand overhead with no spread asked keeps
# its fingers loosely together (open_overhead_spread; the open preset's 1.0 fans them, which reads as a wave).
OVERHEAD_SWIVEL = SPEC.get('overhead_swivel', 120)
PALM_ROLL_NOTE = SPEC.get('palm_roll_note', 15)
OPEN_OVERHEAD_SPREAD = SPEC.get('open_overhead_spread', 0.3)
CLEAR_TRIES = SPEC.get('grip_clearance_tries', 24)
POINT_CLEAR_TRIES = SPEC.get('point_clearance_tries', 24)    # was 8: with the dearer palm roll the first 8 of an
# impossible goal (G5 elbow over-flexion) were all one roll, and the least-inside of them sank 48 mm into the torso
# Arm skin allowed this deep into the torso / head skin (mm): the upper arm resting on the chest wall compresses
# soft tissue on both sides, the forearm crossing the body does not.
PEN_MM = {'forearm': SPEC.get('forearm_penetration_mm', 2.0), 'upper arm': SPEC.get('upper_arm_penetration_mm', 6.0)}
DEFORMERS = [m for ob_ in [HUMAN] + PARTS for m in ob_.modifiers if m.type == 'ARMATURE']


def deform(on):
    """Skinning off while the arm solver searches (bones only, ~10x faster); back on before any mesh check."""
    for m in DEFORMERS:
        m.show_viewport = on
    upd()


def wrist_angles(s):
    """R7 wrist (deg): (psi + palmar flexion / - extension, delta + radial / - ulnar deviation) of the third-knuckle
    line against the elbow -> wrist line and the palm normal / thumb direction carried by lowerarm02, so forearm
    rotation is never read as deviation (audit E7)."""
    C = ARM_CAL[s]
    W = PB['wrist.' + s].head
    f = (W - PB['lowerarm01.' + s].head).normalized()
    R2 = bone_rot('lowerarm02.' + s)
    k = (PB['finger3-1.' + s].head - W).normalized()
    return math.degrees(math.atan2(k.dot(R2 @ C['n']), k.dot(f))), \
        math.degrees(math.asin(clamp(k.dot(R2 @ C['r']), -1, 1)))


def wrist_eval(fl, dv):
    """(load, overflow deg, natural deg): load = elliptical norm (1 = on the ellipse): the larger of WRIST's ellipse
    and the spec's E7 ellipse (0.8 of its area off the dart-thrower's path); overflow = how far past, along the ray
    from neutral; natural = degrees past Ryu's functional ranges (WRIST_NATURAL)."""
    lf = WRIST['flex'] if fl >= 0 else WRIST['ext']
    ld = WRIST['radial'] if dv >= 0 else WRIST['ulnar']
    load = max(math.hypot(fl / lf, dv / ld), math.hypot(fl / (80 if fl >= 0 else 70), dv / (20 if dv >= 0 else 40)) /
               (math.sqrt(0.8) if fl * dv > 0 else 1.0))
    N = WRIST_NATURAL
    nat = max(0.0, fl - N['flex']) + max(0.0, -fl - N['ext']) + max(0.0, dv - N['radial']) + max(0.0, -dv - N['ulnar'])
    return load, (math.hypot(fl, dv) * (1 - 1 / load) if load > 1 else 0.0), nat


def forearm_rotation(s):
    """R6 (forearm-carried phi, hand-borne phi), deg, + supination / - pronation from thumb-up (audit E5)."""
    C = ARM_CAL[s]
    _, sp, m, _, f = elbow_frame(s)
    d = sp.cross(f).normalized()
    mp_ = (m - f * f.dot(m)).normalized()
    out = []
    for R_ in (bone_rot('lowerarm02.' + s), bone_rot('wrist.' + s)):
        n = R_ @ C['n']
        n = (n - f * f.dot(n)).normalized()
        out.append(math.degrees(math.atan2(n.dot(d), n.dot(mp_))))
    return tuple(out)


def arm_rotation(s):
    """Anatomical (forearm rotation, humeral axial rotation, humeral elevation), deg, from the posed joints.
    Forearm: R6 phi with the forearm-carried palm normal; + supination, - pronation.
    Humerus (ISB-style, the left arm mirrored into a right arm): thorax X forward, Y up, Z lateral; humerus
    Y = elbow -> shoulder, Z = the elbow hinge the humerus carries (R5, toward the midline); the twist about Y left
    after the shortest swing from hanging; + internal, - external."""
    sg = SIDES[s]
    _, _, m, u, _ = elbow_frame(s)
    sup = forearm_rotation(s)[0]
    Rc = bone_rot('spine01')
    T = Matrix((Rc @ Vector((0, -1, 0)), Rc @ Vector((0, 0, 1)), Rc @ Vector((-1, 0, 0))))   # rows: fwd, up, right
    yh, zh = T @ (-u), T @ (m * sg)
    if s == 'L':
        yh.z = -yh.z
        zh = Vector((-zh.x, -zh.y, zh.z))         # mirrored cross product flips sign
    xh = yh.cross(zh).normalized()
    zh = xh.cross(yh).normalized()
    Rh = Matrix((xh, yh, zh)).transposed()
    tw = (Vector((0, 1, 0)).rotation_difference(yh).to_matrix().inverted() @ Rh).to_quaternion()
    hum = (math.degrees(2 * math.atan2(tw.y, tw.w)) + 180) % 360 - 180
    return sup, hum, math.degrees(yh.angle(Vector((0, 1, 0))) if yh.length else 0.0)


def elbow_flex(s):
    """R5 elbow flexion (deg) about the rig's hinge."""
    return elbow_frame(s)[0]


def rot_eval(sup, hum):
    """Forearm / humeral (load, overflow deg) against FOREARM / HUMERUS."""
    lf = FOREARM['sup'] if sup >= 0 else FOREARM['pron']
    lh = HUMERUS['int'] if hum >= 0 else HUMERUS['ext']
    return (abs(sup) / lf, max(0.0, abs(sup) - lf)), (abs(hum) / lh, max(0.0, abs(hum) - lh))


def arm_eval(s, phi_goal=None):
    """Bones-only plausibility of one arm for the solvers: (wrist load, end-range cost, overflow deg, values).
    End-range = forearm and humeral rotation past 75% of their range (so mid-range poses are not pulled toward
    neutral); overflow = degrees past any hard limit (wrist ellipse, pronation/supination, humeral internal/external
    rotation, elbow flexion). phi_goal: see crease_eval."""
    fl, dv = wrist_angles(s)
    wl, wo, wn = wrist_eval(fl, dv)
    sup, hum, _ = arm_rotation(s)
    (fl_, fo), (hl, ho) = rot_eval(sup, hum)
    el = elbow_flex(s)
    eo = max(0.0, el - ELBOW['flex'] - 0.5)
    ce, co, _ = crease_eval(s, phi_goal)
    return wl, 2 * (max(0.0, fl_ - 0.75) + max(0.0, hl - 0.75)) + ce + 0.05 * wn, wo + fo + ho + eo + co, \
        (round(fl, 1), round(dv, 1), round(sup, 1), round(hum, 1), round(el, 1))


def wrist_report(s):
    fl, dv = wrist_angles(s)
    load, over, nat = wrist_eval(fl, dv)
    split = '%s %.1f, %s %.1f' % ('flexion' if fl >= 0 else 'extension', abs(fl), 'radial' if dv >= 0 else 'ulnar',
                                  abs(dv))
    hits = []
    for v_, lim, nm in ((fl, WRIST['flex'], 'flexion'), (-fl, WRIST['ext'], 'extension'),
                        (dv, WRIST['radial'], 'radial deviation'), (-dv, WRIST['ulnar'], 'ulnar deviation')):
        if v_ > lim + 0.5:
            hits.append('wrist.%s %s %.1f > %g' % (s, nm, v_, lim))
    if not hits and round(load, 2) > 1.0:
        hits.append('wrist.%s %s outside the circumduction ellipse (load %.2f > 1)' % (s, split, load))
    return {'flexion': round(fl, 1), 'deviation': round(dv, 1), 'split': split, 'load': round(load, 2),
            'past_natural_deg': round(nat, 1), 'limits': WRIST, 'natural': WRIST_NATURAL}, hits


def rotation_report(s):
    sup, hum, elev = arm_rotation(s)
    hits = []
    for v_, lim, nm in ((sup, FOREARM['sup'], 'forearm supination'), (-sup, FOREARM['pron'], 'forearm pronation'),
                        (hum, HUMERUS['int'], 'humeral internal rotation'),
                        (-hum, HUMERUS['ext'], 'humeral external rotation')):
        if v_ > lim + 0.5:
            hits.append('arm.%s %s %.1f > %g' % (s, nm, v_, lim))
    el = elbow_flex(s)
    if el > ELBOW['flex'] + 0.5:
        hits.append('arm.%s elbow flexion %.1f > %g (goal too close to the shoulder)' % (s, el, ELBOW['flex']))
    _, co, (th, phi, al, lat) = crease_eval(s)
    if co > 0.5:
        hits.append('arm.%s elbow crease %s overhead (theta %.1f): %s' % (
            s, '%.1f deg lateral > %g' % (lat, CREASE['lat_max']) if th > 172 else
            '%.1f deg toward medial outside %g..%g' % (al, CREASE['min'], CREASE['max']), th,
            'too much external rotation' if th <= 172 and al > CREASE['max'] else 'too little external rotation'))
    return {'elbow_flex': round(el, 1), 'forearm': round(sup, 1), 'forearm_split': '%s %.1f' % ('supination' if sup >= 0 else 'pronation', abs(sup)),
            'humerus': round(hum, 1), 'humerus_split': '%s %.1f' % ('internal' if hum >= 0 else 'external', abs(hum)),
            'humerus_elevation': round(elev, 1),
            'humerothoracic': {'theta': round(th, 1), 'phi': None if phi is None else round(phi, 1),
                               'crease': round(al, 1)},
            'limits': {'forearm': FOREARM, 'humerus': HUMERUS, 'elbow': ELBOW, 'crease': CREASE}}, hits


TORSO_SKIN = np.concatenate([DOM[n] for n in ('spine01', 'spine02', 'spine03', 'spine04', 'spine05', 'breast.L',
                                              'breast.R', 'pelvis.L', 'pelvis.R') if n in DOM])
HEAD_SKIN = np.concatenate([DOM[n] for n in ['neck01'] + [c_.name for c_ in B['neck01'].children_recursive]
                            if n in DOM])


def limb_skin(s):
    """Upper-arm skin past the armpit (40% of the way to the elbow) and forearm + wrist skin, rest vertex indices."""
    S0, E0 = np.array(B['upperarm01.' + s].head_local), np.array(B['lowerarm01.' + s].head_local)
    ua = np.concatenate([DOM[n] for n in ('upperarm01.' + s, 'upperarm02.' + s) if n in DOM])
    t = (REST_ARM[ua] - S0) @ (E0 - S0) / float((E0 - S0) @ (E0 - S0))
    fa = np.concatenate([DOM[n] for n in ('lowerarm01.' + s, 'lowerarm02.' + s, 'wrist.' + s) if n in DOM])
    return {'upper arm': ua[t >= 0.4], 'forearm': fa}


LIMB_SKIN = {s: limb_skin(s) for s in SIDES}
# Legs (thighs and shanks, both sides) and the hand (metacarpals and fingers): checked against the arm only for an arm
# that hangs without a goal (setup_hand), whose hand may swing into a thigh or the buttock when the trunk leans.
LEG_SKIN = np.concatenate([DOM[n + s_] for s_ in SIDES for n in ('upperleg01.', 'upperleg02.', 'lowerleg01.',
                                                                'lowerleg02.') if n + s_ in DOM])
HAND_SKIN = {s: np.concatenate([DOM[n] for n in DOM if n.endswith('.' + s) and n.startswith(('metacarpal', 'finger'))])
             for s in SIDES}
# Elbow fold: forearm skin past 30% of the forearm (not the crease itself) against all upper-arm skin, body mesh only.
# Biceps and forearm flexors compress against each other at full flexion, so up to ELBOW_FOLD_MM is allowed.
ELBOW_FOLD_MM = SPEC.get('elbow_fold_mm', 10.0)
_BODY_VG = HUMAN.vertex_groups.get('body')
_BODY = np.zeros(len(HUMAN.data.vertices), bool)
if _BODY_VG is not None:
    for v in HUMAN.data.vertices:
        _BODY[v.index] = any(g.group == _BODY_VG.index for g in v.groups)
else:
    _BODY[:] = True


def fold_skin(s):
    E0, W0 = np.array(B['lowerarm01.' + s].head_local), np.array(B['wrist.' + s].head_local)
    ua = np.concatenate([DOM[n] for n in ('upperarm01.' + s, 'upperarm02.' + s) if n in DOM])
    fa = np.concatenate([DOM[n] for n in ('lowerarm01.' + s, 'lowerarm02.' + s) if n in DOM])
    t = (REST_ARM[fa] - E0) @ (W0 - E0) / float((W0 - E0) @ (W0 - E0))
    return ua[_BODY[ua]], fa[(t >= 0.3) & _BODY[fa]]


FOLD_SKIN = {s: fold_skin(s) for s in SIDES}


def arm_clearance(s, legs=False):
    """Signed distance of the upper-arm and forearm skin to the torso and head/neck skin, and of the distal forearm
    skin to the same arm's upper-arm skin (elbow fold) (nearest 3 verts, along their normals): negative = inside.
    legs: also the upper arm, forearm and hand against both legs, and the hand against the torso.
    On the skinned mesh. Keys 'forearm/torso', 'upper arm/head', 'forearm/upper arm', 'hand/leg', ..."""
    from mathutils.kdtree import KDTree
    dg = bpy.context.evaluated_depsgraph_get()
    me = HUMAN.evaluated_get(dg).data
    co = np.empty(len(me.vertices) * 3, np.float32)
    me.vertices.foreach_get('co', co)
    nr = np.empty(len(me.vertices) * 3, np.float32)
    me.vertex_normals.foreach_get('vector', nr)
    M = np.array(HUMAN.matrix_world)
    co = co.reshape(-1, 3) @ M[:3, :3].T + M[:3, 3]
    nr = nr.reshape(-1, 3) @ M[:3, :3].T
    nr /= np.linalg.norm(nr, axis=1, keepdims=True) + 1e-12
    res = {}
    ua_f, fa_f = FOLD_SKIN[s]
    checks = [('torso', TORSO_SKIN, list(LIMB_SKIN[s].items())), ('head', HEAD_SKIN, LIMB_SKIN[s].items()),
              ('upper arm', ua_f, [('forearm', fa_f)])]
    if legs:
        checks[0][2].append(('hand', HAND_SKIN[s]))
        checks.append(('leg', LEG_SKIN, list(LIMB_SKIN[s].items()) + [('hand', HAND_SKIN[s])]))
    for body, BI, parts in checks:
        kd = KDTree(len(BI))
        for i, vi in enumerate(BI):
            kd.insert(co[vi], i)
        kd.balance()
        for part, idx in parts:
            allow = ELBOW_FOLD_MM if body == 'upper arm' else PEN_MM.get(part, PEN_MM['forearm'])
            worst, pen, touch = 1.0, 0, 0
            for vi in idx:
                near = kd.find_n(co[vi], 3)
                if near[0][2] > 0.05:
                    continue
                nv = sum(nr[BI[j]] for _, j, _ in near)
                nv /= np.linalg.norm(nv) + 1e-12
                sd = float((co[vi] - co[BI[near[0][1]]]) @ nv)
                worst = min(worst, sd)
                pen += sd < -allow / 1000
                touch += sd < 0.003
            res['%s/%s' % (part, body)] = {'min_signed_mm': round(worst * 1000, 1) if worst < 1.0 else None,
                                           'verts_inside': int(pen), 'verts_touching': int(touch)}
    return res


def arm_checks(s, rep, legs=False):
    """Wrist split + ellipse limit, forearm and humeral rotation limits, and arm-torso / arm-head (legs: and arm-leg,
    hand-torso) clearance for one arm; returns the limit hits."""
    upd()
    rep['wrist'], hits = wrist_report(s)
    rep['rotation'], h2 = rotation_report(s)
    hits += h2
    rep['arm_clearance'] = arm_clearance(s, legs)
    rep['forearm_clearance'] = rep['arm_clearance']['forearm/torso']
    for k_, c_ in rep['arm_clearance'].items():
        if c_['verts_inside']:
            part, body = k_.split('/')
            hits.append('%s.%s inside the %s by %.1f mm (%d verts)' % (part, s, body, -c_['min_signed_mm'],
                                                                     c_['verts_inside']))
    if rep.get('arm', {}).get('reach_short_m', 0) > 0.005:
        hits.append('arm.%s cannot reach its goal (short %.3f m)' % (s, rep['arm']['reach_short_m']))
    if rep.get('arm', {}).get('goal_close_m', 0) > 0.005:
        hits.append('arm.%s elbow stops at %g flexion: goal %.3f m too close to the shoulder' % (
            s, ELBOW['flex'], rep['arm']['goal_close_m']))
    rep['limit_hits'] = hits
    return hits


# ----------------------------------------------------------------------------------------------- grasp closing


def glass_contact(g, idx, tol):
    """For world verts idx: True per vertex when inside radius+tol of a glass's side wall within its height."""
    P = world_verts(idx)
    ax = np.array(g.matrix_world.translation)
    z0, z1 = ax[2], ax[2] + g['height']
    rr = np.hypot(P[:, 0] - ax[0], P[:, 1] - ax[1])
    inside_h = (P[:, 2] > z0 - 0.002) & (P[:, 2] < z1 + 0.002)
    return rr, inside_h


def seg_idx(s, f, k, t_min=0.35, t_max=9.0):
    """Skin vertices of a phalanx, without the web/palm skin at its base (t along the bone >= t_min, <= t_max)."""
    n = 'finger%d-%d.%s' % (FINGERS[f], k, s)
    ids = DOM.get(n, np.zeros(0, int))
    if not len(ids):
        return ids
    hd, tl = np.array(B[n].head_local), np.array(B[n].tail_local)
    t = (REST_ARM[ids] - hd) @ (tl - hd) / float((tl - hd) @ (tl - hd))
    return ids[(t >= t_min) & (t <= t_max)]


# Skinned-hand model: linear blend skinning in numpy, what Blender's armature modifier computes for this mesh (vertex
# groups, weights normalised per vertex, no preserve-volume), for the skin of each hand (body verts with any weight on
# a metacarpal or finger bone). The grasp solver poses finger bones by forward kinematics and reads their skin from
# this model, with no depsgraph update, so it can fit each phalanx's palm-side skin to the object.
HAND_LBS = {}


def hand_lbs(s):
    if s in HAND_LBS:
        return HAND_LBS[s]
    vg = {g_.index: g_.name for g_ in HUMAN.vertex_groups if g_.name in B and B[g_.name].use_deform}
    rows = []
    for v in HUMAN.data.vertices:
        if not _BODY[v.index]:
            continue
        ws = [(vg[g_.group], g_.weight) for g_ in v.groups if g_.group in vg and g_.weight > 0]
        if any(n_.endswith('.' + s) and n_.startswith(('metacarpal', 'finger')) and w_ > 0.01 for n_, w_ in ws):
            rows.append((v.index, ws))
    bones = sorted({n_ for _, ws in rows for n_, _ in ws})
    bi = {n_: i for i, n_ in enumerate(bones)}
    W = np.zeros((len(rows), len(bones)))
    for i, (_, ws) in enumerate(rows):
        for n_, w_ in ws:
            W[i, bi[n_]] += w_
    W /= W.sum(1, keepdims=True)
    ids = np.array([vi for vi, _ in rows])
    HAND_LBS[s] = {'ids': ids, 'row': {int(vi): i for i, vi in enumerate(ids)}, 'bones': bones, 'bi': bi, 'W': W,
                   'rest': np.c_[REST_ARM[ids], np.ones(len(ids))],
                   'inv_rest': np.array([np.array(B[n_].matrix_local.inverted()) for n_ in bones])}
    return HAND_LBS[s]


def hand_rows(s, ids):
    L = hand_lbs(s)
    return np.array([L['row'][int(i)] for i in ids if int(i) in L['row']], int)


def hand_skin(s, mats, rows):
    """World positions of hand-skin rows; mats = numpy (n_bones, 4, 4) posed armature-space bone matrices in
    hand_lbs(s)['bones'] order."""
    L = hand_lbs(s)
    S = (mats @ L['inv_rest'])[:, :3, :]
    P = np.einsum('nj,jab,nb->na', L['W'][rows], S, L['rest'][rows])
    A = np.array(AW)
    return P @ A[:3, :3].T + A[:3, 3]


def hand_mats(s):
    """Current posed armature-space matrices of every bone the hand skin depends on (numpy, hand_lbs order)."""
    return np.array([np.array(PB[n_].matrix) for n_ in hand_lbs(s)['bones']])


def chain_mats(s, names, qs, mats):
    """mats with the bone chain `names` (each the child of the one before, the first a child of a bone already in
    mats or posed in PB) re-posed by basis rotations qs (Quaternions); returns a new array."""
    L = hand_lbs(s)
    out = mats.copy()
    par = B[names[0]].parent.name
    M = Matrix(out[L['bi'][par]].tolist()) if par in L['bi'] else PB[par].matrix.copy()
    for n_, q in zip(names, qs):
        M = M @ (B[par].matrix_local.inverted() @ B[n_].matrix_local) @ q.to_matrix().to_4x4()
        if n_ in L['bi']:
            out[L['bi'][n_]] = np.array(M)
        par = n_
    return out


def finger_qs(s, f, ang, spread):
    """Basis rotations of finger f's three bones for joint angles ang (deg) and spread (x SPREAD_DEG)."""
    sp = local_q((0, 0, 1), SPREAD_DEG[f] * spread * finger_axes(s)[f])
    return [sp @ local_q((1, 0, 0), ang[0]), local_q((1, 0, 0), ang[1]), local_q((1, 0, 0), ang[2])]


def thumb_qs(s, opp, abd, roll, mcp, ip):
    return [thumb_cmc_q(s, THUMB['oppose'] * opp, THUMB['abduct'] * abd, THUMB['roll'] * roll),
            local_q((1, 0, 0), mcp), local_q((1, 0, 0), ip)]


def phalanx_rows(s, f, k, t_min=0.2, palmar=False, t_max=9.0):
    """hand_lbs rows of phalanx k (1-3) of finger f; palmar: only the skin on the flexor side of the bone (local +Z,
    where a +X curl moves the finger), the side that should meet a gripped object."""
    ids = [i for i in seg_idx(s, f, k, t_min, t_max) if _BODY[i]]
    if palmar:
        n = 'finger%d-%d.%s' % (FINGERS[f], k, s)
        z, hd = np.array(rest3(n).col[2]), np.array(B[n].head_local)
        ids = [i for i in ids if (REST_ARM[i] - hd) @ z > 0]
    return hand_rows(s, ids)


# Grasp (hold-glass): joint ranges (deg) the wrap may use (MCP slightly hyperextended to 90 flexion; PIP 105; DIP 80;
# thumb MCP 55, IP 75), the skin gap kept to the glass (m) and the penetration tolerated (m).
GRASP = {'mcp': (-10, 90), 'pip': (0, 105), 'dip': (0, 80), 'thumb_mcp': (0, 55), 'thumb_ip': (0, 75),
         'gap': 0.0008, 'pen': 0.0003, 'palm_at': 0.85}
GRASP.update(SPEC.get('grasp', {}))


def grasp_glass(s, h, g):
    """Wrap fingers and thumb round a glass, fitted to the skinned palm-side skin (hand_lbs), not the bone line.
    Fingers (index..little): MCP x PIP x DIP grid (ring / little finger also their metacarpal's cupping), refined to
    1 deg, scored on every phalanx's pad (palmar skin 25-85% along the bone, so one contact at a knuckle never counts
    for two phalanges) sitting within GRASP gap of the glass, no finger skin inside the glass (or below its base when
    it stands on something), DIP ~2/3 PIP, neighbours curling alike; two passes so each finger sees its neighbours'
    final skin. A finger that cannot reach the glass at all (off its top or bottom) curls like its neighbour.
    Thumb: CMC opposition x abduction x roll x MCP x IP, coarse grid then coordinate descent, scored on the distal
    pad and proximal phalanx touching the glass, no penetration, no thumb-finger overlap, staying on the glass's
    height, and wrapping round the side away from the fingers (opposed). Verified on the real skinned mesh.
    Returns (hand spec, joints, report)."""
    r = g['radius']
    ax = g.matrix_world.translation
    z0, z1 = ax.z, ax.z + g['height']
    gap, tol = GRASP['gap'], GRASP['pen']
    shape, _ = hand_params(h)
    spread = h.get('spread', shape['spread'])
    four = [f for f in FINGERS if f != 'thumb']
    hf = dict(h, thumb_oppose=-0.3, thumb_abduct=0.0, thumb_roll=0.0)
    set_fingers(s, hf, {f: [0, 0, 0] for f in FINGERS})
    upd()
    base = hand_mats(s)

    def radial(P):
        """(distance to the glass surface, m: + outside; inside the glass's height band?)"""
        return np.hypot(P[:, 0] - ax.x, P[:, 1] - ax.y) - r, (P[:, 2] > z0 - 0.002) & (P[:, 2] < z1 + 0.002)

    def clearance(mats, rows):
        if not len(rows):
            return math.inf
        d, inb = radial(hand_skin(s, mats, rows))
        return float(d[inb].min()) if inb.any() else math.inf

    # Contact is read on each phalanx's pad (palmar skin, 25-85% along the bone), never at a joint crease, so one
    # contact at a knuckle cannot count for the phalanges on both sides of it.
    seg = {f: [phalanx_rows(s, f, k, 0.25, True, 0.85 if k < 3 else 9.0) for k in (1, 2, 3)] for f in FINGERS}
    whole = {f: hand_rows(s, [i for k in (1, 2, 3) for i in DOM.get('finger%d-%d.%s' % (FINGERS[f], k, s), [])
                              if _BODY[i]]) for f in FINGERS}
    # A glass standing on something (a prop's top or the floor at its base): skin below the base is inside that.
    floor = any(abs(o_.matrix_world.translation.z + o_.get('height', 0) - z0) < 0.01 for n_, o_ in PROPS.items()
                if o_ is not g and 'radius' not in o_) or z0 < 0.01
    lim = [GRASP['mcp'], GRASP['pip'], GRASP['dip']]

    def chain_of(f, x):
        """(bone names, basis rotations) of finger f at x = [MCP, PIP, DIP] (+ metacarpal cup for ring / pinky)."""
        names = ['finger%d-%d.%s' % (FINGERS[f], k, s) for k in (1, 2, 3)]
        qs = finger_qs(s, f, x, spread)
        if len(x) > 3:
            return ['%s.%s' % (CUP[f][0], s)] + names, [local_q((1, 0, 0), x[3])] + qs
        return names, qs

    def finger_eval(f, x, mats_, nb=()):
        """(cost, penetration m, per-phalanx clearance m or None) of finger f at x; nb = neighbours' PIP angles."""
        P = hand_skin(s, chain_mats(s, *chain_of(f, x), mats_), whole[f])
        d, inb = radial(P)
        pen = max(0.0, -float(d[inb].min())) if inb.any() else 0.0
        if floor:
            pen = max(pen, float(z0 - P[:, 2].min()))
        cost, gaps = 0.0, []
        for k in range(3):
            q_ = seg_pos[f][k]
            if len(q_) and inb[q_].any():
                gk = float(d[q_][inb[q_]].min())
                gaps.append(gk)
                cost += (2.0 if k == 0 else 1.0) * min(max(0.0, gk - gap), 0.03)
            else:
                gaps.append(None)
                cost += 0.004
        # Fingers flex as a chain: DIP ~2/3 PIP (FDP and the oblique retinacular ligament couple them); neighbouring
        # fingers curl alike; among wraps that fit equally, the tighter one (a grip presses in).
        cost += 0.0003 * abs(x[2] - 0.67 * x[1]) - 0.00001 * sum(x[:3]) + 0.00004 * sum(abs(x[1] - v_) for v_ in nb) + \
            (200 * (pen - tol) + 1 if pen > tol else 0.0) + (1.0 if x[2] > 0.9 * x[1] + 10 else 0.0)
        return cost, pen, gaps
    for f in CUP:                       # a cupped ring / little finger moves its palm skin too
        mc = DOM.get('%s.%s' % (CUP[f][0], s), np.zeros(0, int))
        whole[f] = np.concatenate([whole[f], hand_rows(s, [i for i in mc if _BODY[i]])])
    pos_w = {f: {int(i): j for j, i in enumerate(whole[f])} for f in FINGERS}
    seg_pos = {f: [np.array([pos_w[f][int(i)] for i in seg[f][k] if int(i) in pos_w[f]], int) for k in range(3)]
               for f in FINGERS}
    lim_c = (-10.0, 15.0)               # 4th / 5th CMC: a little extension to the cupping of a power grip
    joints, touch, off_glass, mats = {}, {}, set(), base
    straight = {}
    nbrs = {'index': ('middle',), 'middle': ('index', 'ring'), 'ring': ('middle', 'pinky'), 'pinky': ('ring',)}
    for pass_ in (0, 1):            # second pass: each finger again with its neighbours' skin and curl where they ended
        for f in four:
            nb = [joints[n_][1] for n_ in nbrs[f] if n_ in joints] if pass_ else []
            cups = (-10, -5, 0, 5, 10, 15) if f in CUP else (None,)
            if not pass_:
                x0 = [0.0, 0.0, 0.0] + ([0.0] if f in CUP else [])
                _, p0, g0 = finger_eval(f, x0, mats)
                straight[f] = [None if x_ is None else round(x_ * 1000, 1) for x_ in g0] + [round(p0 * 1000, 1)]
                best = None
                for cup in cups:
                    for a1 in range(int(lim[0][0]), int(lim[0][1]) + 1, 5):
                        for a2 in range(int(lim[1][0]), int(lim[1][1]) + 1, 7):
                            for rr in (0.4, 0.67, 0.9):
                                x = [float(a1), float(a2), float(round(rr * a2))] + ([float(cup)] if cup is not None else [])
                                c_ = finger_eval(f, x, mats)
                                if best is None or c_[0] < best[0]:
                                    best = (c_[0], x)
            else:
                best = (finger_eval(f, joints[f], mats, nb)[0], list(joints[f]))
            lims = lim + ([lim_c] if f in CUP else [])
            for step in (3, 1):                 # local refinement
                improved = True
                while improved:
                    improved = False
                    for k in range(len(lims)):
                        for dlt in (-step, step):
                            x = list(best[1])
                            x[k] = clamp(x[k] + dlt, *lims[k])
                            c_ = finger_eval(f, x, mats, nb)
                            if c_[0] < best[0] - 1e-9:
                                best, improved = (c_[0], x), True
            x = best[1]
            _, pen, gaps = finger_eval(f, x, mats, nb)
            off_glass.discard(f)
            if all(x_ is None for x_ in gaps):
                off_glass.add(f)
            joints[f] = [round(a_, 1) for a_ in x]
            mats = chain_mats(s, *chain_of(f, x), mats)
            touch[f] = [None if x_ is None else round(1000 * x_, 1) for x_ in gaps]
    # A finger that cannot reach the glass (off its top or bottom) curls like its neighbour.
    for f, nb in (('index', 'middle'), ('middle', 'ring'), ('ring', 'middle'), ('pinky', 'ring')):
        if f in off_glass and nb not in off_glass:
            joints[f] = [round(min(a_ * 1.08, lim[k][1]), 1) for k, a_ in enumerate(joints[nb][:3])] + \
                ([0.0] if f in CUP else [])
            mats = chain_mats(s, *chain_of(f, joints[f]), mats)
    # Thumb: opposed, round the side of the glass away from the fingers.
    L = hand_lbs(s)
    A = np.array(AW)
    tn = ['finger1-%d.%s' % (k, s) for k in (1, 2, 3)]
    th_w = L['W'][:, [L['bi'][n_] for n_ in tn if n_ in L['bi']]].sum(1)
    th_all = np.where(th_w > 0.3)[0]                    # thumb and thenar skin
    pos = {int(i): j for j, i in enumerate(th_all)}
    th_seg = [np.array([pos[int(i)] for i in phalanx_rows(s, 'thumb', k, 0.25, True, 0.85 if k < 3 else 9.0)
                        if int(i) in pos], int) for k in (1, 2, 3)]
    fing_P = hand_skin(s, mats, np.concatenate([whole[f] for f in four]))[::2]

    def top2(v):
        return np.array([v[0] - ax.x, v[1] - ax.y])
    c2 = top2(to_world(PB['metacarpal2.' + s].tail))    # middle knuckle: where the palm meets the glass
    tipm = Matrix(mats[L['bi']['finger3-3.' + s]].tolist()) @ Vector((0, B['finger3-3.' + s].length, 0))
    f2 = top2(A[:3, :3] @ np.array(tipm) + A[:3, 3])
    fsign = 1.0 if c2[0] * f2[1] - c2[1] * f2[0] > 0 else -1.0     # fingers wrap this way round (top view)
    tlim = {'opp': (0.0, 1.8), 'abd': (0.0, 1.8), 'roll': (-2.6, 0.4), 'mcp': GRASP['thumb_mcp'], 'ip': GRASP['thumb_ip']}

    def thumb_eval(x):
        opp, abd, roll, mcp, ip = x
        tm = chain_mats(s, tn, thumb_qs(s, opp, abd, roll, mcp, ip), mats)
        P = hand_skin(s, tm, th_all)
        d, inb = radial(P)
        pen = max(0.0, -float(d[inb].min())) if inb.any() else 0.0
        if floor:
            pen = max(pen, float(z0 - P[:, 2].min()))
        dist_ = [float(d[q_][inb[q_]].min()) if len(q_) and inb[q_].any() else math.inf for q_ in th_seg]
        tipm = Matrix(tm[L['bi'][tn[2]]].tolist()) @ Vector((0, B[tn[2]].length, 0))
        tw = A[:3, :3] @ np.array(tipm) + A[:3, 3]
        t2 = top2(tw)
        wrap = -fsign * math.atan2(c2[0] * t2[1] - c2[1] * t2[0], c2 @ t2)   # + = round the side away from the fingers
        above = max(0.0, tw[2] - (z1 - 0.008)) + max(0.0, (z0 + 0.004) - tw[2])
        near = float(np.min(np.linalg.norm(P[th_seg[2]][:, None, :] - fing_P[None], axis=2))) if len(th_seg[2]) else 1.0
        sc_ = (max(0.0, min(dist_[2], 0.03) - gap) + 0.5 * max(0.0, min(dist_[1], 0.03) - gap) + 4 * above +
               2 * max(0.0, 0.006 - near) - 0.006 * min(max(wrap, -1.0), 1.7) - 0.00002 * (mcp + ip) +
               (200 * (pen - tol) + 1 if pen > tol else 0.0))
        return sc_, wrap, pen, dist_, near
    best = None
    for opp in (0.0, 0.4, 0.8, 1.2, 1.6):
        for abd in (0.0, 0.4, 0.8, 1.2, 1.6):
            for roll in (-2.4, -1.6, -0.8, 0.0):
                for mcp in (0, 25, 50):
                    for ip in (0, 30, 60):
                        x = (opp, abd, roll, mcp, ip)
                        sc_ = thumb_eval(x)[0]
                        if best is None or sc_ < best[0]:
                            best = (sc_, x)
    keys = ('opp', 'abd', 'roll', 'mcp', 'ip')
    for steps in ((0.2, 0.2, 0.2, 6, 8), (0.1, 0.1, 0.1, 3, 4), (0.05, 0.05, 0.05, 1, 2)):
        improved = True
        while improved:
            improved = False
            for k in range(5):
                for dlt in (-steps[k], steps[k]):
                    x = list(best[1])
                    x[k] = clamp(x[k] + dlt, *tlim[keys[k]])
                    sc_ = thumb_eval(x)[0]
                    if sc_ < best[0] - 1e-9:
                        best, improved = (sc_, tuple(x)), True
    opp, abd, roll, mcp, ip = [round(v_, 2) for v_ in best[1]]
    _, wrap, pen, dist_, near = thumb_eval((opp, abd, roll, mcp, ip))
    best = (None, opp, abd, mcp, ip, wrap, pen, dist_, near)
    _, opp, abd, mcp, ip, wrap, pen, dist_, near = best
    joints['thumb'] = [0, float(mcp), float(ip)]
    hh = dict(h, thumb_oppose=opp, thumb_abduct=abd, thumb_roll=roll)
    set_fingers(s, hh, joints)
    upd()
    # Verify on the real skinned mesh (the Blender depsgraph), not the model.
    rep_pen, rep_gap = {}, {}
    for f in FINGERS:                   # skin only: MakeHuman's helper geometry (joint cubes) sits inside the fingers
        ids = np.concatenate([seg_idx(s, f, k, 0.2) for k in (1, 2, 3)])
        rr_, inh = glass_contact(g, ids[_BODY[ids]], 0)
        rep_pen[f] = round(max(0.0, (r - float(rr_[inh].min()))) * 1000, 2) if inh.any() else 0.0
        rep_gap[f] = []
        for k in (1, 2, 3):
            ids = seg_idx(s, f, k, 0.25, 0.85 if k < 3 else 9.0)
            rr_, inh = glass_contact(g, ids[_BODY[ids]], 0)
            rep_gap[f].append(round((float(rr_[inh].min()) - r) * 1000, 1) if inh.any() else None)
    return hh, joints, {'joints_deg': {f: [round(a_, 1) for a_ in v] for f, v in joints.items()},
                        'thumb': {'oppose': opp, 'abduct': abd, 'roll': roll, 'mcp': mcp, 'ip': ip,
                                  'wrap_deg': round(math.degrees(wrap)), 'finger_clear_mm': round(near * 1000, 1)},
                        'off_glass': sorted(off_glass), 'penetration_mm': rep_pen, 'gap_mm': rep_gap,
                        'straight_gap_pen_mm': straight,
                        'model_gap_mm': touch}


# ----------------------------------------------------------------------------------------------- arms + hands


def grip_goal(s, h, g, S_w, ang_deg, tilt_deg, hfrac):
    """Wrist goal W and hand rotation hR for a palm on glass g at palm angle ang_deg (round the glass from the
    shoulder direction), finger tilt tilt_deg (down) and grip height hfrac, with the knuckle auto-height."""
    sg = SIDES[s]
    r = g['radius']
    axis = g.matrix_world.translation + Vector((0, 0, g['height'] * hfrac))
    d = axis - S_w
    d.z = 0
    d.normalize()
    n = Matrix.Rotation(-sg * math.radians(ang_deg), 3, 'Z') @ d
    f = Matrix.Rotation(sg * math.radians(90), 3, 'Z') @ n
    tilt = math.radians(tilt_deg)
    f = (f * math.cos(tilt) + Vector((0, 0, -1)) * math.sin(tilt)).normalized()
    nA, fA = (AWI.to_3x3() @ n).normalized(), (AWI.to_3x3() @ f).normalized()
    hR = hand_R_for(s, fA, nA)
    pp = palm_point(s, h['grip'].get('palm_at', GRASP['palm_at']))
    gap = h['grip'].get('gap', 0.001)
    # Keep the index..pinky knuckles on the glass: shift the contact height if the hand would hang off it.
    A3 = AW.to_3x3()
    kz = [(A3 @ (hR @ (B['finger%d-1.%s' % (i, s)].head_local - pp))).z for i in (2, 5)]
    lo_k, hi_k = min(kz), max(kz)
    # A diagonal wrap carries the fingers down the glass: the fingertips (at most the straight finger's drop) must
    # stay on the glass too, or the ring and little fingers have nowhere to go but into the palm.
    kt = [((A3 @ (hR @ (B['finger%d-1.%s' % (i, s)].head_local - pp))).z, (A3 @ (hR @ (
        B['finger%d-3.%s' % (i, s)].tail_local - B['finger%d-1.%s' % (i, s)].head_local))).z) for i in (2, 3, 4, 5)]
    lo_t = min(k_ + min(0.0, t_) for k_, t_ in kt)
    # A fingers-up wrap carries the fingertips up the glass the same way: past its rim they hold nothing (a_h158's
    # 45 deg up wrap stood the index's last phalanx over the rim, pointing at her chin). That costs like a wrist short
    # of its goal (50 per m, tip_over_m).
    hi_t = max(k_ + max(0.0, t_) for k_, t_ in kt)
    z0g, z1g = g.matrix_world.translation.z, g.matrix_world.translation.z + g['height']
    dz, short, over_t = 0.0, 0.0, 0.0
    if h['grip'].get('auto_height', True):
        # Fingers droop from their knuckles, so the lowest knuckle needs more room than the highest.
        span_lo, span_hi = axis.z + lo_k, axis.z + hi_k
        up_need = max(0.0, z0g + 0.035 - span_lo, z0g + 0.010 - (axis.z + lo_t))
        up_room = (z1g - 0.010) - span_hi
        dn_need = max(0.0, span_hi - (z1g - 0.010), axis.z + hi_t - (z1g + 0.005))
        if up_need > 0:
            dz = max(0.0, min(up_need, up_room))
            short = up_need - dz          # the hand is too tall for the glass at this tilt
        elif dn_need > 0:
            dz = -min(dn_need, max(0.0, span_lo - (z0g + 0.035)))
        if hi_t > hi_k + 0.001:          # fingertips above the top knuckle: those still past the rim
            over_t = max(0.0, axis.z + dz + hi_t - (z1g + 0.005))
        axis = axis + Vector((0, 0, dz))
    W = to_arm(axis - n * (r + gap)) - hR @ (pp - B['wrist.' + s].head_local)
    info = {'grip_height': round((axis.z - z0g) / g['height'], 3),
            'knuckle_span_z': [round(axis.z - dz + lo_k - z0g, 3), round(axis.z - dz + hi_k - z0g, 3), round(dz, 3)],
            'fit_short_m': round(short, 4), 'tip_over_m': round(over_t, 4)}
    return W, hR, n, info


def swivel_bend(s, W, bend0, deg, S=None):
    """Elbow bend direction turned by deg about the shoulder -> wrist line (+ = elbow up / out). S: a fixed shoulder
    for that line (default: where the last solve's girdle left it, so a search's reading of a swivel depends on the
    candidate tried before it; over the point / reach search's wide overhead range that moved the crease 2 deg)."""
    S = PB['upperarm01.' + s].head if S is None else S
    ax = (Vector(W) - S).normalized() * SIDES[s]
    return Quaternion(ax, math.radians(deg)) @ Vector(bend0)


def setup_hand(s, h):
    sg = SIDES[s]
    upd()
    S_w = to_world(PB['upperarm01.' + s].head)
    chest = bone_rot('spine01')
    rep = {}
    if 'grip' in h:
        g = PROPS[h['grip']['object']]
        r = g['radius']
        gp = h['grip']
        hh = dict(h, shape=h.get('shape', 'hold-glass'))
        set_fingers(s, dict(hh, curl={f_: 0.1 for f_ in FINGERS}))
        bend0 = default_bend(s) + Vector(h.get('elbow', (0, 0, 0)))
        a_spec, t_spec, h_spec = gp.get('angle', 75), gp.get('tilt', 10), gp.get('height', 0.45)

        def rng(lo, hi, st):
            return [lo + i * st for i in range(int(round((hi - lo) / st)) + 1)]
        # Grip search: palm angle x finger tilt x height x elbow swivel, cheapest arm first. The cost is the
        # wrist's elliptical load, a big penalty per degree past any hard limit (wrist ellipse, pronation/
        # supination, humeral internal/external rotation, overhead elbow crease) and small ones for straying from
        # the spec; then the arm-torso / arm-head clearance is checked on the skinned mesh in cost order (if none of
        # the first CLEAR_TRIES clears, the one with the fewest skin verts inside is kept and reported as a hit).
        t_ = time.time()
        deform(False)

        def search(win):
            out_ = []
            angs = rng(*win['angle']) if gp.get('search', True) else [a_spec]
            tilts = rng(*win['tilt']) if gp.get('search', True) else [t_spec]
            swvs = rng(*win['swivel']) if gp.get('search', True) else [0]
            hts = [round(h_spec + x, 3) for x in rng(*win['height'])] if gp.get('search', True) else [h_spec]
            for hf in hts:
                for ang in angs:
                    for tl in tilts:
                        W, hR, n, gi = grip_goal(s, hh, g, S_w, ang, tl, hf)
                        for sw in swvs:
                            arm = solve_arm(s, W, hR, swivel_bend(s, W, bend0, sw))
                            wl, er, over, v_ = arm_eval(s)
                            # fit_short: the wrapped fingers would leave the glass (its base) at this tilt
                            cost = wl + er + 10 * over + 50 * arm['reach_short_m'] + 0.002 * abs(ang - a_spec) + \
                                0.002 * abs(tl - t_spec) + 0.001 * abs(sw) + 0.2 * abs(hf - h_spec) + \
                                20 * gi['fit_short_m'] + 50 * gi['tip_over_m']
                            # strained: wrist load or forearm / humeral rotation past GRIP_EASY of its range, or
                            # any other end-range cost (er)
                            out_.append((cost, ang, tl, hf, sw, v_[0], v_[1],
                                         round(over, 2) + 10 * arm['reach_short_m'], v_[2], v_[3],
                                         wl > GRIP_EASY or er > 0))
            return sorted(out_)
        cands = search(GRIP_WIN)
        n_default, widened = len(cands), False
        if gp.get('search', True) and not any(c_[7] == 0 and not c_[10] for c_ in cands):
            cands, widened = search(GRIP_WIDE), True
        deform(True)
        chosen, tried, inside = None, 0, []
        for c_ in cands[:CLEAR_TRIES]:
            tried += 1
            W, hR, n, gi = grip_goal(s, hh, g, S_w, c_[1], c_[2], c_[3])
            bend = swivel_bend(s, W, bend0, c_[4])
            rep['arm'] = solve_arm(s, W, hR, bend)
            upd()
            inside.append((sum(x_['verts_inside'] for x_ in arm_clearance(s).values()), c_))
            if not inside[-1][0]:
                chosen = c_
                break
        if chosen is None:
            chosen = min(inside)[1]
            W, hR, n, gi = grip_goal(s, hh, g, S_w, chosen[1], chosen[2], chosen[3])
            bend = swivel_bend(s, W, bend0, chosen[4])
            rep['arm'] = solve_arm(s, W, hR, bend)
        rep.update(gi)
        ok = [c_ for c_ in cands if c_[7] == 0]
        rep['grip_solve'] = {'angle': chosen[1], 'tilt': chosen[2], 'height': chosen[3], 'swivel': chosen[4],
                             'spec': {'angle': a_spec, 'tilt': t_spec, 'height': h_spec},
                             'candidates': len(cands), 'within_limits': len(ok), 'clearance_tried': tried,
                             'widened': widened, 'default_window_candidates': n_default,
                             'search_s': round(time.time() - t_, 2),
                             'spec_pose_wrist': next(([c_[5], c_[6]] for c_ in cands if
                                                      (c_[1], c_[2], c_[3], c_[4]) == (a_spec, t_spec, h_spec, 0)), None),
                             'spec_pose_rotation': next(([c_[8], c_[9]] for c_ in cands if
                                                         (c_[1], c_[2], c_[3], c_[4]) == (a_spec, t_spec, h_spec, 0)),
                                                        None)}
        # Palm contact: slide the hand along the palm normal until the palm just touches the glass.
        gap = gp.get('gap', 0.001)
        palm_idx = np.concatenate([DOM[k_] for k_ in ('metacarpal1.' + s, 'metacarpal2.' + s, 'metacarpal3.' + s,
                                                      'metacarpal4.' + s) if k_ in DOM])
        palm_idx = palm_idx[_BODY[palm_idx]]
        for _ in range(3):
            rr, inh = glass_contact(g, palm_idx, 0)
            if not inh.any():
                break
            dist = float(rr[inh].min())
            delta = dist - (r + gap)
            if abs(delta) < 0.0005:
                break
            W = W + (AWI.to_3x3() @ n) * (delta / SCALE)
            rep['arm'] = solve_arm(s, W, hR, bend)
        rep['palm_gap_mm'] = round((dist - r) * 1000, 2) if inh.any() else None
        if PRESETS.get(hh['shape'], {}).get('wrap'):
            t_ = time.time()
            hh, _, rep['grasp'] = grasp_glass(s, hh, g)
            rep['grasp']['solve_s'] = round(time.time() - t_, 2)
        else:
            set_fingers(s, hh)
        arm_checks(s, rep)
        return rep
    if 'point_at' in h or 'reach' in h:
        tgt = to_arm(target_point(h.get('point_at') or h.get('reach')))
        S = PB['upperarm01.' + s].head.copy()
        d = (tgt - S).normalized()
        L = (B['lowerarm01.' + s].head_local - B['upperarm01.' + s].head_local).length + \
            (B['wrist.' + s].head_local - B['lowerarm01.' + s].head_local).length
        palm = AWI.to_3x3() @ Vector(h.get('palm', (0, 0, -1)))
        if 'point_at' in h:
            W = S + d * L * h.get('extend', 0.97)
            fdir = d
        else:
            W = tgt
            fdir = AWI.to_3x3() @ Vector(h.get('fingers', to_world(d) - to_world(Vector())))
        th_g, phi_g = humerus_angles(s, W - S)
        # widen only where the crease band holds the search (the goal's plane inside it): elsewhere a wide swivel
        # would let the elbow crease turn round to ~140 deg (no rule overhead outside the frontal / scapular band)
        overhead = th_g >= CREASE['theta'] and phi_g is not None and abs(phi_g) <= CREASE['phi']
        if overhead and h.get('shape') == 'open' and 'spread' not in h:
            h = dict(h, spread=OPEN_OVERHEAD_SPREAD)
        set_fingers(s, h)
        bend0 = default_bend(s) + Vector(h.get('elbow', (0, 0, 0)))
        # Palm roll about the finger direction x elbow swivel: the spec pose unless it breaks a hard limit
        # (wrist ellipse, pronation/supination, humeral rotation, overhead elbow crease), then the least-overflow,
        # closest-to-spec one (palm roll costs PALM_ROLL_COST per degree);
        # the first POINT_CLEAR_TRIES in that order are checked for arm-torso / arm-head clearance on the skinned
        # mesh (the first clear one is taken, else the one with the fewest skin verts inside). Whatever
        # cannot be brought inside stays a limit hit (the torso has to turn toward the target instead).
        t_ = time.time()
        deform(False)
        cands = []
        search = h.get('search', True)
        sw_max = OVERHEAD_SWIVEL if overhead else 40
        rolls = [0] + [k_ * sg_ for k_ in ([5, 10] if overhead else []) + list(range(15, 91, 15)) for sg_ in (1, -1)]
        for rl in (rolls if search else [0]):
            pn = Quaternion(fdir.normalized(), math.radians(rl)) @ palm
            hR = hand_R_for(s, fdir, pn)
            for sw in (range(-sw_max, sw_max + 1, 10) if search else [0]):
                solve_arm(s, W, hR, swivel_bend(s, W, bend0, sw, S))
                _, er, over, v_ = arm_eval(s, phi_g if overhead else None)
                cands.append((10 * over + er + PALM_ROLL_COST * abs(rl) + 0.002 * abs(sw), rl, sw, round(over, 1)))
        cands.sort()
        deform(True)

        def put_point(c_):
            hR_ = hand_R_for(s, fdir, Quaternion(fdir.normalized(), math.radians(c_[1])) @ palm)
            rep['arm'] = solve_arm(s, W, hR_, swivel_bend(s, W, bend0, c_[2], S))
            upd()
        inside, pick = [], None
        for c_ in cands[:POINT_CLEAR_TRIES]:
            put_point(c_)
            inside.append((sum(x_['verts_inside'] for x_ in arm_clearance(s).values()), c_))
            if not inside[-1][0]:
                pick = c_
                break
        if pick is None:
            pick = min(inside)[1]
            put_point(pick)
        _, rl, sw, over = pick
        rep['point_solve'] = {'palm_roll': rl, 'swivel': sw, 'overflow_deg': over, 'candidates': len(cands),
                              'within_limits': sum(1 for c_ in cands if c_[3] == 0), 'clearance_tried': len(inside),
                              'overhead': overhead, 'goal_plane': {'theta': round(th_g, 1),
                                                                   'phi': None if phi_g is None else round(phi_g, 1)},
                              'search_s': round(time.time() - t_, 2)}
        if over:
            rep['point_solve']['note'] = 'no palm roll / elbow swivel keeps this arm inside its limits: turn the ' \
                                         'torso toward the target'
        if abs(rl) > PALM_ROLL_NOTE:
            rep['notes'] = ['hand.%s palm turned %d deg from the spec\'s palm direction to keep the arm inside its '
                            'limits (forearm rotation, humeral rotation, elbow crease); the gesture may read '
                            'differently' % (s, rl)]
        arm_checks(s, rep)
        return rep
    # Hanging arm: upper arm down and slightly out/back, elbow softly bent forward, palm to the thigh, built in the
    # chest's rest frame (the vectors below were drawn for a square elbow hinge, the humerus 14.6 deg out so that a
    # straight forearm cleared MakeHuman's wide hips; the elbow bends in the arm's own sagittal plane, forearm = upper
    # arm tipped forward). The forearm now carries the carrying angle (carry_forearm), so the whole arm is turned in to
    # HANG['abduct'] of humeral abduction, and only HANG['carry'] of the carrying angle shows: palm to the thigh is the
    # forearm near mid-position, where the radius crossing the ulna hides about half of it; the rig rolls the forearm
    # about its own axis and cannot (E8), so the humerus turns in instead (internal rotation ~25 deg, the elbow crease
    # facing forward-medial as in relaxed standing) and the lateral part of the carry becomes forward bend. P1: humerus
    # 7 deg out, shoulder -> wrist 10 deg from vertical, hand ~6 mm off the thigh (was 15 / 21 / 113 mm with the full
    # carry on the 14.6 deg hang). A relaxed arm hangs toward the floor, not along a bent trunk, so the whole arm
    # (upper arm, forearm, hand) is swung back toward world-down as the chest leans (hang_frame, HANG) and, by the same
    # weight, toward pendant (nothing holds it out once the hand is off the thigh). Explicit upper_arm / forearm /
    # palm / hand_dir keep the chest frame, their own abduction and the full carry. The girdle starts from the shrug
    # (hold_girdle) and follows the humerus elevation the arm ends at (place_girdle; theta ~115 when bent double); the
    # arm hangs from where that puts the shoulder. If its skin then enters the torso, head or a leg, it swings out in
    # steps.
    L1 = (B['lowerarm01.' + s].head_local - B['upperarm01.' + s].head_local).length
    L2 = (B['wrist.' + s].head_local - B['lowerarm01.' + s].head_local).length
    ua0 = Vector(h.get('upper_arm', (sg * 0.26, 0.08, -1))).normalized()
    fa0 = Vector(h.get('forearm', (sg * 0.26, -0.14, -1))).normalized()
    n0 = Vector(h.get('palm', (-sg, 0.25, 0)))
    hd0 = Vector(h.get('hand_dir', (sg * 0.06, -0.12, -1)))
    explicit = any(k_ in h for k_ in ('upper_arm', 'forearm', 'palm', 'hand_dir'))
    carry = 1.0 if explicit else HANG['carry']
    if not explicit:        # the whole arm (forearm and hand with it) turned in to HANG['abduct']
        Rab = Quaternion(Vector((0, 1, 0)), math.radians(-sg * (HANG['abduct'] - math.degrees(math.atan(0.26)))))
        ua0, fa0, n0, hd0 = Rab @ ua0, Rab @ fa0, Rab @ n0, Rab @ hd0
    tilt, lean, w, Qg = (0.0, 0.0, 0.0, chest.to_quaternion()) if explicit else hang_frame(chest)
    pend = Vector((sg * math.tan(math.radians(HANG['out'])), 0, -1)).normalized()
    Ra = Quaternion().slerp(ua0.rotation_difference(pend), w)
    set_fingers(s, h)

    def hang(out_):
        """Pose the arm swung out_ deg further out (abduction, rest frame); returns its skin verts inside."""
        hold_girdle(s)
        Rr = (Qg @ Quaternion(Vector((0, 1, 0)), math.radians(-sg * out_)) @ Ra).to_matrix()
        ua, fa = Rr @ ua0, Rr @ fa0
        fc = carry_forearm(s, ua, fa)           # the carrying angle shows; the hand keeps its wrist angles
        if carry < 1.0:
            # Turn the forearm about the humerus (humeral rotation; flexion unchanged) until only `carry` of the
            # lateral flare the carrying angle added to the square-hinge forearm fa is left; the rest goes forward.
            lat = Rr @ Vector((sg, 0, 0))
            lat = (lat - ua * ua.dot(lat)).normalized()
            d, d0 = fc - ua * ua.dot(fc), fa - ua * ua.dot(fa)
            dl, dq = d.dot(lat), d.dot(ua.cross(lat))
            dl1 = d0.dot(lat) + carry * (dl - d0.dot(lat))
            dq1 = math.copysign(math.sqrt(max(0.0, d.length_squared - dl1 * dl1)), dq)
            fc = Quaternion(ua, math.atan2(dq1, dl1) - math.atan2(dq, dl)) @ fc
        Rw = fa.normalized().rotation_difference(fc).to_matrix()
        fa = fc
        for i_ in range(5):
            S = PB['upperarm01.' + s].head.copy()
            E = S + ua * L1
            W = E + fa * L2
            bend = E - (S + (W - S).normalized() * (E - S).dot((W - S).normalized()))
            if i_ == 4 or (not w and not out_):
                break           # upright: theta stays in the setting phase, the shrug-only girdle is the answer
            GIRDLE_REP[s] = place_girdle(s, W, bend, L1, L2)
            upd()
        rep['arm'] = solve_arm(s, W, Rw @ hand_R_for(s, Rr @ hd0, Rr @ n0), bend, girdle=False)
        upd()
        return sum(c_['verts_inside'] for c_ in arm_clearance(s, legs=True).values())
    # Swing out in out_step steps until the skin clears (out_max at most), then halve back twice toward the last
    # inside step (1.5 deg); keep the clear (else least-inside) one with the least swing.
    out_, tried = 0.0, []
    while True:
        tried.append((hang(out_), out_))
        if not tried[-1][0] or out_ >= HANG['out_max']:
            break
        out_ += HANG['out_step']
    if out_ and not tried[-1][0]:
        lo, hi = out_ - HANG['out_step'], out_          # inside at lo, clear at hi: bisect to a quarter step
        for _ in range(2):
            mid = (lo + hi) / 2
            tried.append((hang(mid), mid))
            lo, hi = (mid, hi) if tried[-1][0] else (lo, mid)
    out_ = min(tried)[1]
    if min(tried) != tried[-1]:
        hang(out_)
    th_, phi_ = humerus_angles(s, PB['lowerarm01.' + s].head - PB['upperarm01.' + s].head)
    rep['hang'] = {'chest_tilt': round(tilt, 1), 'chest_lean': round(lean, 1), 'w': round(w, 3), 'swing_out': out_,
                   'theta': round(th_, 1), 'phi': None if phi_ is None else round(phi_, 1),
                   'tries': [[o_, n_] for n_, o_ in tried]}     # [swing-out deg, skin verts inside]
    arm_checks(s, rep, legs=True)
    return rep


# ----------------------------------------------------------------------------------------------- pelvis and legs

def rot3(axis, deg):
    return Matrix.Rotation(math.radians(deg), 3, Vector(axis).normalized())


def mid_hjc_rest():
    """Rest mid point of the two hip joint centres (upperleg01 heads), armature space."""
    return (B['upperleg01.L'].head_local + B['upperleg01.R'].head_local) / 2


def pose_pelvis(p):
    """The pelvis (MPFB 'root', which carries pelvis.L/R and the spine) turns about the mid-HJC, i.e. about the hip
    axis, never about the root's own head (74 mm behind and below it, so a 15 deg tilt would slide the hips 19 mm).
    tilt + = anterior (top of the pelvis forward), obliquity + = left hip up, yaw + = turn to the left, all in the
    body's rest axes; at = world mid-HJC, or shift = world offset of the mid-HJC from rest."""
    c0 = mid_hjc_rest()
    c = to_arm(p['at']) if p.get('at') is not None else to_arm(to_world(c0) + Vector(p.get('shift', (0, 0, 0))))
    R = rot3((0, 0, 1), p.get('yaw', 0)) @ rot3((0, -1, 0), p.get('obliquity', 0)) @ rot3((1, 0, 0), p.get('tilt', 0))
    PB['root'].matrix = Matrix.Translation(c) @ R.to_4x4() @ Matrix.Translation(-c0) @ B['root'].matrix_local
    upd()


def foot_delta(s, f):
    """Rotation applied to the rest foot (body axes): pitch about the left axis (+ = toes down), then toe-out yaw."""
    return rot3((0, 0, 1), SIDES[s] * f.get('yaw', 0)) @ rot3((1, 0, 0), f.get('pitch', 0))


# Standing feet and the knee's screw-home (joint-anatomy spec 2.5, tests K3, K7, K9). MPFB's rest feet point 2.6 deg
# inward (FPA -2.6, thigh-foot angle -2.9), so a foot with neither yaw nor pitch given toes out by stance.toe_out (10:
# FPA ~7, spec P1 5-15) from the hip, moving knee and foot together (coupling 7; never by yawing the foot at the
# ankle). Screw-home: the tibia turns outward under the femur over the last 20 deg of extension, up to 8 deg at full
# extension (Jeon & Hong 2021); the shank gets that external rotation about its own axis and, when the knee
# direction is left to the foot, the knee plane sits that much inside the foot, so a nearly straight standing leg
# shows the normal outward thigh-foot angle while a bent knee still tracks over the second toe (K5).
STANCE = SPEC.get('stance', {})
TOE_OUT = STANCE.get('toe_out', 10.0)
SCREW = STANCE.get('screw_home', 8.0)
SCREW_RANGE = STANCE.get('screw_range', 20.0)
# Stance width (joint-anatomy spec 3.5 and 3.8, test A5). MPFB's rest legs are abducted ~6 deg, which plants the
# ankle centres 0.22 H apart (38 cm on a 1.75 m figure): a wide-legged stance the image model copies. A leg given no
# ankle stands with the ankle centres stance.width (0.10 H, McIlroy & Maki 1997; spec band 0.06-0.14) apart, each
# moved straight in from its rest place (same height and depth). Bringing the legs under the hips lengthens their
# vertical reach, so when the pelvis is not placed by 'at' it is lifted by the amount that keeps each leg's rest
# hip-to-ankle length (~5 mm): the knees keep their bend instead of folding ~8 deg more. width: null keeps the rest
# ankles.
# Straight-leg limit: an ankle out of reach leaves the knee at stance.knee_min (1 deg) of flexion, never fully locked
# (the IK's knee direction stays defined) and never the 3.6 deg the old 0.9995-of-reach clamp left. Standing knees
# read -1.6 deg (IQR -4.8 to 1.8, Hasegawa 2017; spec K4); at 3.6 the knee sat 0.006 H in front of the gravity line
# (A3 wants it behind, -0.040 to 0 H).
STANCE_W = STANCE.get('width', 0.10)
KNEE_MIN = STANCE.get('knee_min', 1.0)


def _stance():
    A0 = {s_: B['foot.' + s_].head_local.copy() for s_ in SIDES}
    if not STANCE_W:
        return A0, 0.0
    mid, half = (A0['L'].x + A0['R'].x) / 2, STANCE_W * PERSON.get('height', 1.75) / SCALE / 2
    A, lift = {}, 0.0
    for s_ in SIDES:
        A[s_] = Vector((mid + SIDES[s_] * half, A0[s_].y, A0[s_].z))
        H0 = B['upperleg01.' + s_].head_local
        dx, dy = H0.x - A[s_].x, H0.y - A[s_].y
        lift += (math.sqrt((H0 - A0[s_]).length_squared - dx * dx - dy * dy) - (H0.z - A[s_].z)) / 2
    return A, lift * SCALE       # armature-space ankles, world lift (m)


STANCE_ANKLE, STANCE_LIFT = _stance()


def screw_home(theta):
    """Tibial external rotation (deg) at knee flexion theta (deg)."""
    return SCREW * clamp((SCREW_RANGE - theta) / SCREW_RANGE, 0.0, 1.0)


def solve_leg(s, A, bend, foot=None, toes=0.0, knee_free=False):
    """Two-bone leg IK in armature space: ankle centre A, knee toward `bend`. The knee hinge (lowerleg01 X) stays
    normal to the leg plane; upperleg02 / lowerleg02 keep their rest twist, and the shank turns outward about its
    own axis by the screw-home (knee_free: `bend` is the foot's forward, so the knee plane turns inward by the same
    amount). foot = {pitch, yaw} sets the foot's rotation from rest in body axes (None = it rides on the shank); toes =
    MTP extension (deg). Returns the reach miss (m), the knee angle (deg) and the screw-home rotation (deg)."""
    upd()
    H = PB['upperleg01.' + s].head.copy()
    H0, K0, A0 = (B[n + s].head_local for n in ('upperleg01.', 'lowerleg01.', 'foot.'))
    L1, L2 = (K0 - H0).length, (A0 - K0).length
    hinge0 = rest3('lowerleg01.' + s).col[0]
    d = Vector(A) - H
    Dd = d.length
    Dmax = math.sqrt(L1 * L1 + L2 * L2 + 2 * L1 * L2 * math.cos(math.radians(KNEE_MIN)))
    miss = max(0.0, Dd - Dmax)
    Dd = clamp(Dd, abs(L1 - L2) * 1.05, Dmax)
    dn = d.normalized()
    Ag = H + dn * Dd
    a = (L1 * L1 - L2 * L2 + Dd * Dd) / (2 * Dd)
    hh = math.sqrt(max(0.0, L1 * L1 - a * a))
    er = screw_home(math.degrees(math.acos(clamp((Dd * Dd - L1 * L1 - L2 * L2) / (2 * L1 * L2), -1.0, 1.0))))
    b = Vector(bend) - dn * dn.dot(Vector(bend))
    b.normalize()
    if knee_free:       # dn points down the leg: + about it turns the left knee toward the midline
        b = Matrix.Rotation(math.radians(SIDES[s] * er), 3, dn) @ b
    K = H + dn * a + b * hh
    hinge = b.cross(dn).normalized()
    u0, u = (K0 - H0).normalized(), (K - H).normalized()
    Ru = frame_yx(u, hinge) @ frame_yx(u0, hinge0).transposed()
    for n in ('upperleg02.', 'lowerleg02.'):
        PB[n + s].matrix_basis = Matrix.Identity(4)
    set_matrix('upperleg01.' + s, Ru @ rest3('upperleg01.' + s), H)
    upd()
    Kp = PB['lowerleg01.' + s].head.copy()
    f0, f = (A0 - K0).normalized(), (Ag - Kp).normalized()
    Rl = frame_yx(f, hinge) @ frame_yx(f0, hinge0).transposed()
    Rl = Matrix.Rotation(math.radians(-SIDES[s] * er), 3, f) @ Rl       # f points down: toes outward
    set_matrix('lowerleg01.' + s, Rl @ rest3('lowerleg01.' + s), Kp)
    upd()
    if foot is not None:
        set_matrix('foot.' + s, foot_delta(s, foot) @ rest3('foot.' + s), PB['foot.' + s].head.copy())
        upd()
    for t_ in [n for n in B.keys() if n.startswith('toe') and n.endswith('-1.' + s)]:
        PB[t_].rotation_quaternion = rest_axis_q(t_, (1, 0, 0), -toes)
    upd()
    return miss * SCALE, math.degrees(u.angle(f)), er


def ob_world_verts(ob):
    me = ob.evaluated_get(bpy.context.evaluated_depsgraph_get()).data
    co = np.empty(len(me.vertices) * 3, np.float32)
    me.vertices.foreach_get('co', co)
    M = np.array(ob.matrix_world)
    return co.reshape(-1, 3) @ M[:3, :3].T + M[:3, 3]


SHOES = [o_ for o_ in PARTS if 'shoe' in o_.name]


def pose_lower_body(P, turn=None):
    """pelvis, legs and ground (see the header). Both legs are always solved (a pose with neither pelvis nor legs
    stands on the default stance: ankles stance.width apart, pelvis lifted to keep the rest leg length, toe-out and
    screw-home); legs: false keeps MPFB's rest legs.
    turn = {yaw, tilt, facing} added to the pelvis (spine / look-at overflow); with a yaw the feet pivot on their
    ankles by FEET_FOLLOW of it; facing (a look past what the pelvis can turn over the feet) turns the whole lower body
    about the vertical through the mid-ankle point: pelvis, ankles and feet, i.e. the person steps round."""
    pel, legs = P.get('pelvis'), P.get('legs')
    rep = {}
    turn = turn or {}
    fac = turn.get('facing', 0.0) if legs is not False else 0.0
    ank = {}
    for side, s in (('left', 'L'), ('right', 'R')) if legs is not False else ():
        leg = (legs or {}).get(side, {})
        if 'ankle' in leg:      # world; [x, y] keeps the rest ankle height
            a_ = list(leg['ankle'])
            ank[s] = to_arm(a_ if len(a_) == 3 else a_ + [to_world(B['foot.' + s].head_local).z])
        else:                   # planted on the default stance
            ank[s] = STANCE_ANKLE[s].copy()
    if STANCE_LIFT and len(ank) and any('ankle' not in (legs or {}).get(sd_, {}) for sd_ in ('left', 'right')) \
            and (pel or {}).get('at') is None:
        pel = dict(pel or {})       # the default stance's rest pelvis: lifted so the narrowed legs keep their length
        sh_ = list(pel.get('shift', (0, 0, 0)))
        pel['shift'] = [sh_[0], sh_[1], sh_[2] + STANCE_LIFT]
        rep['stance'] = {'width_H': STANCE_W, 'pelvis_lift_mm': round(STANCE_LIFT * 1000, 1)}
    if fac:
        piv = (ank['L'] + ank['R']) / 2
        Rf = rot3((0, 0, 1), fac)
        pel = dict(pel or {})
        c_ = to_arm(pel['at']) if pel.get('at') is not None else \
            to_arm(to_world(mid_hjc_rest()) + Vector(pel.get('shift', (0, 0, 0))))
        pel.pop('shift', None)
        pel['at'] = list(to_world(piv + Rf @ (c_ - piv)))
        pel['yaw'] = pel.get('yaw', 0) + fac
        ank = {s_: piv + Rf @ (a_ - piv) for s_, a_ in ank.items()}
    if turn.get('yaw') or turn.get('tilt'):
        pel = dict(pel or {})
        pel['yaw'] = pel.get('yaw', 0) + turn.get('yaw', 0)
        pel['tilt'] = pel.get('tilt', 0) + turn.get('tilt', 0)
    if turn.get('yaw') or turn.get('tilt') or fac:
        rep['pelvis_turn'] = {k_: round(turn.get(k_, 0), 2) for k_ in ('yaw', 'tilt', 'facing')}
    if pel:
        pose_pelvis(pel)
    for side, s in (('left', 'L'), ('right', 'R')) if legs is not False else ():
        leg = (legs or {}).get(side, {})
        A = ank[s]
        foot = leg.get('foot', {})
        if 'yaw' not in foot and 'pitch' not in foot:      # a standing foot: default toe-out
            foot = dict(foot, yaw=TOE_OUT)
        if turn.get('yaw') or fac:
            foot = dict(foot, yaw=foot.get('yaw', 0) + SIDES[s] * (FEET_FOLLOW * turn.get('yaw', 0) + fac))
        if 'knee' in leg:
            bend = AWI.to_3x3() @ Vector(leg['knee'])
            if fac:
                bend = rot3((0, 0, 1), fac) @ bend
        else:
            fwd = foot_delta(s, foot) @ Vector((0, -1, 0))
            bend = Vector((fwd.x, fwd.y, 0)).normalized() + Vector((0, 0, 0.001))
        miss, kd, er = solve_leg(s, A, bend, foot, leg.get('toes', 0.0), knee_free='knee' not in leg)
        rep.setdefault('leg_miss_m', {})[s], rep.setdefault('knee_deg', {})[s] = round(miss, 4), round(kd, 1)
        rep.setdefault('screw_home_deg', {})[s] = round(er, 1)
    if P.get('ground'):
        zmin = min(float(world_verts(BODY_IDX)[:, 2].min()), *[float(ob_world_verts(o_)[:, 2].min()) for o_ in SHOES])
        dz = P.get('ground_at', PERSON.get('at', (0, 0, 0))[2]) - zmin
        PB['root'].matrix = Matrix.Translation(AWI.to_3x3() @ Vector((0, 0, dz))) @ PB['root'].matrix
        upd()
        rep['ground_dz_m'] = round(dz, 4)
    return rep


# Hip range of motion, relative to the pelvis (ISB joint coordinate system), FAIL edges of the joint-anatomy spec
# (H4-H6): flexion 90 with the knee straight (<= 20; hamstrings) up to 130 with it bent (>= 60), interpolated;
# extension 30 straight / 20 bent (rectus femoris); abduction 50 (60 once the hip is flexed >= 60); adduction 35;
# internal rotation 45; external rotation 55.
HIP = SPEC.get('hip_limits', {'flex_straight': 90, 'flex_bent': 130, 'ext_straight': 30, 'ext_bent': 20,
                              'abd': 50, 'abd_flexed': 60, 'add': 35, 'int': 45, 'ext': 55})


def hip_angles(s):
    """Flexion, abduction (- = adduction) and internal rotation (- = external) of hip s against the posed pelvis,
    plus the knee angle (deg)."""
    upd()
    H, K, A = (PB[n + s].head for n in ('upperleg01.', 'lowerleg01.', 'foot.'))
    x = (PB['upperleg01.L'].head - PB['upperleg01.R'].head).normalized()
    y = bone_rot('root') @ Vector((0, -1, 0))
    y = (y - x * x.dot(y)).normalized()
    z = y.cross(x)
    d = (K - H).normalized()
    flex = math.degrees(math.atan2(d.dot(y), -d.dot(z)))
    abd = math.degrees(math.atan2(SIDES[s] * d.dot(x), math.hypot(d.dot(y), d.dot(z))))
    e2 = x.cross(-d).normalized()
    a = bone_rot('upperleg02.' + s) @ Vector((0, -1, 0))
    a = (a - d * a.dot(d)).normalized()
    psi = math.degrees(math.atan2(e2.cross(a).dot(-d), e2.dot(a)))
    return flex, abd, -psi if s == 'L' else psi, math.degrees(d.angle((A - K).normalized()))


def hip_checks():
    hits, rep = [], {}
    for s in SIDES:
        f, ab, ir, k = hip_angles(s)
        t = clamp((k - 20) / 40.0, 0, 1)
        fmax = HIP['flex_straight'] + t * (HIP['flex_bent'] - HIP['flex_straight'])
        emax = HIP['ext_straight'] + t * (HIP['ext_bent'] - HIP['ext_straight'])
        amax = HIP['abd_flexed'] if f >= 60 else HIP['abd']
        rep[s] = {'flexion': round(f, 1), 'abduction': round(ab, 1), 'internal_rotation': round(ir, 1),
                  'knee': round(k, 1)}
        for name, v, lim in (('flexion', f, fmax), ('extension', -f, emax), ('abduction', ab, amax),
                             ('adduction', -ab, HIP['add']), ('internal rotation', ir, HIP['int']),
                             ('external rotation', -ir, HIP['ext'])):
            if v > lim:
                hits.append('hip.%s %s %.1f > %.0f (knee %.0f)' % (s, name, v, lim, k))
    return rep, hits


# Lumbopelvic rhythm (joint-anatomy spec 2.2 and test B7; Esola 1996, Tafazzol 2014). A standing forward bend is
# shared between the hips and the spine: of Esola's bend (lumbar + hip flexion) the hips take 0.34 at 30 deg, 0.40 at
# 45, 0.44 at 60, 0.50 at 80, 0.53 at 90 and 0.625 at full bend. torso.lean is the trunk's forward lean (the chest's
# tilt from upright, pelvis plus spine); when the pose gives no pelvis.tilt, the pelvis takes share(lean) of it,
# tilting forward about the hip axis, and the spine the rest (split and capped as before); none up to lean 10 (a
# slight lean stays in the spine; spec B10's lean +10 probe reads it there). Without pelvis.at / shift and with both
# feet on the default stance, the pelvis then moves back until the whole-body centre of mass (de Leva segments on the
# posed bones, each arm lumped at its shoulder) is com_ahead_H (0.03 H, A3's quiet-standing 0.032) in front of the
# ankles, never forward of where the lean left it, and drops to keep the legs' default-stance length (the knees keep
# their ~7 deg). Measured as B7 reads it (hip = pelvis tilt + the thighs' tilt from the shift back), lean 45 / 60 /
# 75 / 90 / 115: hip share of Esola's bend 0.41 / 0.48 / 0.54 / 0.60 / 0.68 at bends of 34 / 48 / 63 / 78 / 103
# (about 0.07 above Esola's mean, which keeps B7's thoracic share, chest tilt - hip - lumbar, at 18.6-19.7 against
# its 20; a share nearer Esola's puts more of the lean on J2-J3), pelvis 3.6 / 7.2 / 10.5 / 13.1 / 15.1 cm back. Lean
# 115 is P4b's hand-tuned bend (pelvis 55 + spine 60): pelvis 59.8 + spine 55.2 here.
# An explicit pelvis.tilt (0 included) turns the rhythm off; with a bent back and straight-ish knees the gate then
# reports a bend the hips do not share (B7's FAIL rule: lean 90 on an upright pelvis is a hit).
LPR = {'share': ((10, 0.0), (30, 0.15), (45, 0.25), (60, 0.30), (90, 0.42), (115, 0.52), (150, 0.60)),
       'com_ahead_H': 0.03, 'max_back_m': 0.30}
LPR.update(SPEC.get('lumbopelvic', {}))
_GEN = macros.get('gender', 0.5)            # 0 female .. 1 male: de Leva's female / male columns blended
# de Leva 1996 Table 4 (the audit's R14): mass fraction and CM fraction from the proximal end, (male, female).
_DL = {'head': ((.0694, .5002), (.0668, .4841)), 'trunk': ((.4346, .5138), (.4257, .4964)),
       'upperarm': ((.0271, .5772), (.0255, .5754)), 'forearm': ((.0162, .4574), (.0138, .4559)),
       'hand': ((.0061, .7900), (.0056, .7474)), 'thigh': ((.1416, .4095), (.1478, .3612)),
       'shank': ((.0433, .4395), (.0481, .4352)), 'foot': ((.0137, .4415), (.0129, .4014))}
DELEVA = {k_: tuple(f_ + (m_ - f_) * _GEN for m_, f_ in zip(*v_)) for k_, v_ in _DL.items()}
HIP_REST = {}


def lpr_share(lean):
    pts = LPR['share']
    if lean <= pts[0][0]:
        return pts[0][1]
    for (a_, ha), (b_, hb) in zip(pts, pts[1:]):
        if lean <= b_:
            return ha + (hb - ha) * (lean - a_) / (b_ - a_)
    return pts[-1][1]


def _along(pts, frac):
    seg = [(pts[i + 1] - pts[i]).length for i in range(len(pts) - 1)]
    tgt = frac * sum(seg)
    for i, l_ in enumerate(seg):
        if tgt <= l_ or i == len(seg) - 1:
            return pts[i].lerp(pts[i + 1], tgt / l_ if l_ > 0 else 0.0)
        tgt -= l_


def body_com():
    """Whole-body centre of mass (world): de Leva segments on the posed bones (head = neck base -> head-bone tip,
    trunk along the spine from the neck base to the mid hip joint, legs from the joint centres), each arm's mass
    lumped at its shoulder (the arms are posed after the trunk; a hanging or reaching-down arm sits about plumb
    under it)."""
    upd()

    def w(n, tail=False):
        return to_world(PB[n].tail if tail else PB[n].head)
    acc, tot = Vector(), 0.0

    def add(seg, a, b):
        nonlocal acc, tot
        m_, c_ = DELEVA[seg]
        acc += m_ * a.lerp(b, c_)
        tot += m_
    nb = w('neck01')
    add('head', w('head', True), nb)                            # de Leva: from the vertex
    hip = (w('upperleg01.L') + w('upperleg01.R')) / 2
    m_, c_ = DELEVA['trunk']
    acc += m_ * _along([nb] + [w(n) for n in ('spine01', 'spine02', 'spine03', 'spine04', 'spine05')] + [hip], c_)
    tot += m_
    for s in SIDES:
        acc += (DELEVA['upperarm'][0] + DELEVA['forearm'][0] + DELEVA['hand'][0]) * w('upperarm01.' + s)
        tot += DELEVA['upperarm'][0] + DELEVA['forearm'][0] + DELEVA['hand'][0]
        add('thigh', w('upperleg01.' + s), w('lowerleg01.' + s))
        add('shank', w('lowerleg01.' + s), w('foot.' + s))
        add('foot', w('foot.' + s), w('foot.' + s, True))
    return acc / tot


def lumbopelvic(P):
    """(pose with the rhythm applied, report or None): see LPR. The pelvis gets tilt = share x lean and, for a
    default-stance pose with no pelvis placement, the balance shift; torso.lean becomes the spine's part."""
    t = P.get('torso', {})
    lean = float(t.get('lean', 0.0))
    pel = P.get('pelvis') or {}
    if lean <= 0 or 'tilt' in pel or P.get('legs') is False:
        return P, None
    h_ = lpr_share(lean)
    if h_ <= 0:
        return P, None
    tilt = h_ * lean
    P2 = dict(P, torso=dict(t, lean=lean - tilt), pelvis=dict(pel, tilt=tilt))
    rep = {'lean': round(lean, 1), 'pelvis_tilt': round(tilt, 1), 'spine_lean': round(lean - tilt, 1),
           'pelvis_share': round(h_, 3)}
    legs = P.get('legs') or {}
    if pel.get('at') is not None or pel.get('shift') is not None or \
            any('ankle' in legs.get(sd_, {}) for sd_ in ('left', 'right')):
        rep['balance'] = 'pelvis placed by the pose (or an ankle given): no balance shift'
        return P2, rep
    fwd = AW.to_3x3() @ Vector((0, -1, 0))
    fwd = Vector((fwd.x, fwd.y, 0)).normalized()
    Hw = {s_: to_world(B['upperleg01.' + s_].head_local) + Vector((0, 0, STANCE_LIFT)) for s_ in SIDES}
    Aw = {s_: to_world(STANCE_ANKLE[s_]) for s_ in SIDES}
    goal = LPR['com_ahead_H'] * PERSON.get('height', 1.75)

    def shift_for(b_):
        """World shift of the mid-HJC: b_ m back, and down so each leg keeps its default-stance hip-ankle length."""
        dz = 0.0
        for s_ in SIDES:
            v0 = Hw[s_] - Aw[s_]
            u_ = v0 - fwd * b_
            dz += (math.sqrt(max(0.0, v0.length_squared - u_.x * u_.x - u_.y * u_.y)) - u_.z) / 2
        return [-fwd.x * b_, -fwd.y * b_, dz]

    def ahead(b_):
        reset_pose()
        Q = dict(P2, pelvis=dict(P2['pelvis'], shift=shift_for(b_)))
        pose_lower_body(Q)
        pose_spine(t.get('twist', 0.0), lean - tilt, t.get('bend', 0.0), t.get('lumbar', 0.0))
        a_ = (to_world(PB['foot.L'].head) + to_world(PB['foot.R'].head)) / 2
        return (body_com() - a_).dot(fwd) - goal
    b0, f0 = 0.0, ahead(0.0)
    b, f = b0, f0
    if f0 > 0:
        b1 = min(LPR['max_back_m'], f0 / 0.8)
        f1 = ahead(b1)
        b, f = b1, f1
        for _ in range(4):
            if abs(f) < 0.002 or abs(f1 - f0) < 1e-9:
                break
            b2 = clamp(b1 - f1 * (b1 - b0) / (f1 - f0), 0.0, LPR['max_back_m'])
            b0, f0, b1 = b1, f1, b2
            f1 = ahead(b1)
            b, f = b1, f1
    reset_pose()
    P2['pelvis']['shift'] = shift_for(b)
    rep['balance'] = {'pelvis_back_m': round(b, 3), 'pelvis_drop_mm': round(-shift_for(b)[2] * 1000, 1),
                      'com_ahead_of_ankles_H': round((f + goal) / PERSON.get('height', 1.75), 4),
                      'target_H': LPR['com_ahead_H']}
    return P2, rep


def lpr_check(hip_rep):
    """Spec B7's FAIL rule as a gate, for any standing bend (both knees <= 20): Esola's bend = J1 lumbar flexion
    (R2 root -> spine03) + hip flexion (mean, from MPFB's rest); 45-80: the hips take >= 0.25 of it; past 80: >= 0.35
    and lumbar / hip <= 1.5. Returns (values, hit or None)."""
    if not HIP_REST:
        return None, None
    if max(hip_rep[s_]['knee'] for s_ in SIDES) > 20:
        return None, None
    lam = r2('root', 'spine03')['flex']
    phi = sum(hip_rep[s_]['flexion'] for s_ in SIDES) / 2 - HIP_REST['flex']
    th = lam + phi
    v = {'lumbar': round(lam, 1), 'hip': round(phi, 1), 'bend': round(th, 1)}
    bad = (45 < th <= 80 and phi < 0.25 * th) or (th > 80 and (phi < 0.35 * th or (phi > 0 and lam / phi > 1.5)))
    if not bad:
        return v, None
    return v, ('trunk bend without the hips (lumbopelvic rhythm, spec B7): lumbar %.1f + hip %.1f = %.1f, the hips '
               'need >= %.2f of it%s; leave pelvis.tilt out and torso.lean shares it'
               % (lam, phi, th, 0.25 if th <= 80 else 0.35, '' if th <= 80 else ' and lumbar / hip <= 1.5'))


# Knee fold contact (joint-anatomy spec 2.5 "rigid parts in deep flexion", test K2). Linear-blend skinning lets the
# calf and the back of the thigh pass through each other once the knee bends past ~110 deg (MPFB: 46 mm at 127, 75 at
# 160), where real soft tissue meets and flattens. After every pose, each leg bent >= knee_fold.from (60) deg gets a
# contact surface: the plane through the knee centre that bisects the thigh and the shank (it holds the hinge axis).
# Thigh-side skin (thigh, buttock) that has crossed onto the shank side is pressed back to the plane, and shank skin
# that has crossed onto the thigh side likewise, so the two tissues meet on a shared flat patch instead of
# interpenetrating. The press is a smooth one-sided squeeze of the distance to the plane, d -> soft_mm x
# softplus(d / soft_mm) (mirrored for the shank): skin more than ~10 mm inside its own side keeps its place, crossed
# skin ends 0.2-3 mm back on its own side, and the squeeze never flips a face (a straight projection folds the deep
# part of the crossed calf onto the plane upside down). Only the fold behind the knee moves: the press fades in from
# r0 to r1 (30 -> 60 mm x H/1.75) away from the knee centre and over the first 20 mm behind it, so the kneecap and
# the sides of the joint keep their skinning (below ~120 deg it only tidies the popliteal crease LBS drags across).
# Skin and clothes (the trousers fold the same way) take the offsets through a Geometry Nodes 'contact_offset'
# modifier right after the armature; reset_pose() clears them.
KNEE_FOLD = SPEC.get('knee_fold', {'from': 60.0, 'r0_mm': 30.0, 'r1_mm': 60.0, 'back_mm': 20.0, 'soft_mm': 4.0})
FOLD_OBS = [HUMAN] + [o_ for o_ in GARMENTS if 'shoe' not in o_.name]


def _fold_setup():
    ng = bpy.data.node_groups.new('contact_offset', 'GeometryNodeTree')
    ng.interface.new_socket('Geometry', in_out='INPUT', socket_type='NodeSocketGeometry')
    ng.interface.new_socket('Geometry', in_out='OUTPUT', socket_type='NodeSocketGeometry')
    gi, go = ng.nodes.new('NodeGroupInput'), ng.nodes.new('NodeGroupOutput')
    sp, na = ng.nodes.new('GeometryNodeSetPosition'), ng.nodes.new('GeometryNodeInputNamedAttribute')
    na.data_type = 'FLOAT_VECTOR'
    na.inputs['Name'].default_value = 'contact_offset'
    ng.links.new(gi.outputs[0], sp.inputs['Geometry'])
    ng.links.new(na.outputs['Attribute'], sp.inputs['Offset'])
    ng.links.new(sp.outputs['Geometry'], go.inputs[0])
    sets = {}
    for ob in FOLD_OBS:
        if 'contact_offset' not in ob.data.attributes:
            ob.data.attributes.new('contact_offset', 'FLOAT_VECTOR', 'POINT')
        m = ob.modifiers.new('contact_offset', 'NODES')
        m.node_group = ng
        m.show_viewport = m.show_render = False
        arm_i = next(i for i, m_ in enumerate(ob.modifiers) if m_.type == 'ARMATURE')
        ob.modifiers.move(len(ob.modifiers) - 1, arm_i + 1)
        names = {g.index: g.name for g in ob.vertex_groups}
        n = len(ob.data.vertices)
        acc = {(s_, k_): np.zeros(n) for s_ in SIDES for k_ in ('thigh', 'shank')}
        part = {}
        for s_ in SIDES:
            for b_ in ('upperleg01.', 'upperleg02.', 'pelvis.'):
                part[b_ + s_] = (s_, 'thigh')
            for b_ in ('lowerleg01.', 'lowerleg02.'):
                part[b_ + s_] = (s_, 'shank')
        for v in ob.data.vertices:
            for g in v.groups:
                k_ = part.get(names.get(g.group))
                if k_:
                    acc[k_][v.index] += g.weight
        sets[ob.name] = {k_: np.where(a_ >= 0.5)[0] for k_, a_ in acc.items()}
    return sets


FOLD_SETS = _fold_setup()


def fold_clear():
    for ob in FOLD_OBS:
        m = ob.modifiers['contact_offset']
        if m.show_viewport:
            ob.data.attributes['contact_offset'].data.foreach_set('vector', np.zeros(3 * len(ob.data.vertices)))
            m.show_viewport = m.show_render = False


def knee_fold():
    """Lay the crossed fold skin of every leg bent >= KNEE_FOLD['from'] onto its knee's bisecting plane. Returns
    {side: {knee_deg, moved verts per object, deepest move (mm)}}."""
    rep, todo = {}, []
    hs = PERSON.get('height', 1.75) / 1.75
    r0, r1 = KNEE_FOLD['r0_mm'] / 1000 * hs, KNEE_FOLD['r1_mm'] / 1000 * hs
    rb, dl = KNEE_FOLD['back_mm'] / 1000 * hs, KNEE_FOLD['soft_mm'] / 1000 * hs
    for s in SIDES:
        Hh, Kk, Aa = (np.array(to_world(PB[n + s].head)) for n in ('upperleg01.', 'lowerleg01.', 'foot.'))
        ut, us = (Hh - Kk) / np.linalg.norm(Hh - Kk), (Aa - Kk) / np.linalg.norm(Aa - Kk)
        th = math.degrees(math.acos(clamp(float(-ut @ us), -1.0, 1.0)))
        if th < KNEE_FOLD['from']:
            continue
        nrm, bis = ut - us, ut + us                  # plane normal (toward the thigh), fold direction
        todo.append((s, Kk, nrm / np.linalg.norm(nrm), bis / np.linalg.norm(bis)))
        rep[s] = {'knee_deg': round(th, 1), 'moved': {}, 'max_mm': 0.0}
    if not todo:
        return rep
    for ob in FOLD_OBS:
        co = ob_world_verts(ob).astype(np.float64)
        off = np.zeros_like(co)
        for s, Kk, nrm, bis in todo:
            n_mv = 0
            for part, sg in (('thigh', 1.0), ('shank', -1.0)):
                idx = FOLD_SETS[ob.name][s, part]
                if not len(idx):
                    continue
                q = co[idx] - Kk
                d = sg * (q @ nrm)                          # + = on the segment's own side of the plane
                w = np.clip((np.linalg.norm(q, axis=1) - r0) / (r1 - r0), 0, 1) * np.clip((q @ bis) / rb, 0, 1)
                mv = w * (dl * np.logaddexp(0.0, d / dl) - d)   # >= 0: pushes crossed skin back to its own side
                hit = mv > 1e-4
                off[idx[hit]] += (sg * mv[hit])[:, None] * nrm
                n_mv += int(hit.sum())
                if hit.any():
                    rep[s]['max_mm'] = max(rep[s]['max_mm'], round(float(mv[hit].max()) * 1000, 1))
            rep[s]['moved'][ob.name] = n_mv
        Mi = np.linalg.inv(np.array(ob.matrix_world)[:3, :3])
        ob.data.attributes['contact_offset'].data.foreach_set('vector', (off @ Mi.T).astype(np.float32).ravel())
        m = ob.modifiers['contact_offset']
        m.show_viewport = m.show_render = True
        ob.data.update()
    upd()
    return rep


def reset_pose():
    fold_clear()
    for p in PB:
        p.rotation_mode = 'QUATERNION'
        p.matrix_basis = Matrix.Identity(4)
    upd()


def apply_pose(P):
    if not HIP_REST:
        reset_pose()
        HIP_REST['flex'] = sum(hip_angles(s_)[0] for s_ in SIDES) / 2
    P, lpr = lumbopelvic(P)
    t = P.get('torso', {})
    turn = {'yaw': 0.0, 'tilt': 0.0, 'facing': 0.0}
    body_short = 0.0
    raw_tw = raw_tl = None
    T, hist = 0.0, []

    def split_turn(T_):
        """Pelvis yaw / tilt and facing for the spine's overflow plus a look's body turn T_: the pelvis turns over the
        feet up to pelvis_turn (look_pelvis_turn 30 for a look, the feet pivoting 0.65 of it), then the look's share
        turns the person's facing (feet re-planted); a twist request past the pelvis is a limit hit."""
        yaw_ = raw_tw + T_
        cap_y = PELVIS_TURN['yaw']
        if T_ and FACING_TURN and P.get('legs') is not False:
            cap_y = min(cap_y, LOOK_PELVIS_TURN)
        tr_ = {'yaw': clamp(yaw_, -cap_y, cap_y), 'tilt': clamp(raw_tl, -PELVIS_TURN['tilt'], PELVIS_TURN['tilt']),
               'facing': 0.0}
        rest_, short_ = yaw_ - tr_['yaw'], 0.0
        if T_ and rest_ * T_ > 0:
            fac_ = math.copysign(min(abs(rest_), abs(T_)), rest_)
            if FACING_TURN and P.get('legs') is not False:
                tr_['facing'] = fac_
            else:
                short_ = fac_
        return tr_, short_
    for pass_ in range(8):
        # Pass 0 finds what the spine and the look-at pass on to the pelvis (twist beyond the spine's 40 or a look
        # beyond neck + trunk + the eyes' comfortable range -> yaw; lean beyond the spine's 90 / -40 -> tilt); later
        # passes re-pose with the turn, which a secant on the look's leftover body turn refines (parallax: turning
        # the body carries the eyes).
        reset_pose()
        lower = pose_lower_body(P, turn)
        hip_rep, hits = hip_checks()
        hits += ['leg.%s ankle %.3f m out of reach' % (s_, m_) for s_, m_ in lower.get('leg_miss_m', {}).items()
                 if m_ > 0.005]
        spine = pose_spine(t.get('twist', 0), t.get('lean', 0), t.get('bend', 0), t.get('lumbar', 0))
        upd()
        if not pass_:
            chest_ref = bone_rot('spine01')     # {yaw, pitch} looks stay relative to the chest before the turn
        look_info, look_tgt = apply_look(P, chest_ref if pass_ else None)
        f = look_info.get('pelvis_turn', 0.0)
        if T and look_info.get('_turn_resid'):
            # once the body turns, the residual is signed against that turn (apply_look's resid: the eyes past what
            # they keep, less any head + chest yaw still unused; negative = turned too far, turn back)
            sg_ = 1.0 if T > 0 else -1.0
            f = sg_ * look_info['_turn_resid'][sg_]
        if raw_tw is None:
            raw_tw, raw_tl = spine['over']['axial'], spine['over']['flex']
            if abs(raw_tw + f) < 0.05 and abs(raw_tl) < 0.05:
                break
        elif abs(f) < 0.5 or pass_ == 7:
            break
        hist.append((T, f))
        if len(hist) >= 2 and abs(hist[-1][1] - hist[-2][1]) > 1e-6:
            (T0, f0), (T1, f1) = hist[-2], hist[-1]
            T = T1 - f1 * (T1 - T0) / (f1 - f0)
        else:
            T += f
        T = clamp(T, -180.0, 180.0)
        turn, body_short = split_turn(T)
    if abs(spine['over']['lat']) > SPINE_MARGIN + 0.05:     # the margin alone is not a hit
        hits.append('torso side bend %.1f beyond the spine\'s %g' % (abs(t.get('bend', 0)), SPINE_CAPS['total'][2]))
    for k_, comp, nm in (('tilt', 'flex', 'lean'), ('yaw', 'axial', 'twist')):
        if abs(spine['over'][comp]) > abs(turn[k_]) + 0.05:
            hits.append('torso %s %g beyond the spine and a %g deg pelvis %s' % (nm, t.get(nm, 0), PELVIS_TURN[k_], k_))
    spine_rep = {j: {k_: round(v_, 1) for k_, v_ in spine[j].items()} for j in ('J1', 'J2', 'J3')}
    spine_rep['pelvis_turn'] = {k_: round(v_, 1) for k_, v_ in turn.items()}
    notes = []
    look_info.pop('_turn_resid', None)
    if look_info and (turn['yaw'] or turn['facing']) and abs(spine['over']['axial']) < 0.05:
        look_info['body_turn'] = {'pelvis_over_feet': round(turn['yaw'], 1),
                                  'feet_pivot': round(FEET_FOLLOW * turn['yaw'], 1), 'facing': round(turn['facing'], 1)}
        notes.append('look past neck %g + trunk %g + eyes %g: the whole body turns %.1f deg (pelvis %.1f over the feet, '
                     'which pivot %.1f%s)' % (NECK['rot'], TORSO['rot'], look_info.get('eye_keep', EYE_COMFORT['yaw']),
                                              turn['yaw'] + turn['facing'],
                                              turn['yaw'], FEET_FOLLOW * turn['yaw'],
                                              '; facing %.1f, feet re-planted' % turn['facing'] if turn['facing'] else ''))
    if body_short:
        hits.append('look needs the whole body turned %.1f deg more (person.facing)' % body_short)
    if 'head' in P:     # never pose silently without it
        hits.append("pose.head is the wooden mannequin's block (look_at, nod_deg, tilt_deg, chin, align); MPFB poses "
                    "the head with look{at | yaw, pitch; tilt, nod, eye_lead} and gaze")
    gaze_info = apply_gaze(P, look_tgt)
    shr = P.get('shrug', 0)
    for side, s in (('left', 'L'), ('right', 'R')):
        v_ = shr.get(side, 0) if isinstance(shr, dict) else shr
        SHRUG[s] = clamp(float(v_), GIRDLE['min_elev'], GIRDLE['max_elev'])
        if abs(SHRUG[s] - float(v_)) > 0.05:
            hits.append('shoulder.%s shrug %g outside %g..%g' % (s, float(v_), GIRDLE['min_elev'], GIRDLE['max_elev']))
    hands = {}
    for side, s in (('left', 'L'), ('right', 'R')):
        hands[side] = setup_hand(s, P.get('hands', {}).get(side, {'shape': 'relaxed'}))
    upd()
    if look_info:
        tol = 1.0
        rr = look_info['neck_r2']
        if max(abs(look_info['neck_yaw']), abs(rr['axial'])) > NECK['rot'] + tol:
            hits.append('neck rotation %.1f > %g' % (max(abs(look_info['neck_yaw']), abs(rr['axial'])), NECK['rot']))
        if max(look_info['neck_pitch'], -rr['flex']) > NECK['ext'] + tol or \
                max(-look_info['neck_pitch'], rr['flex']) > NECK['flex'] + tol:
            hits.append('neck pitch %.1f outside -%g..%g' % (look_info['neck_pitch'], NECK['flex'], NECK['ext']))
        if abs(look_info['neck_tilt']) > NECK['lat'] + tol:
            hits.append('neck lateral flexion %.1f > %g' % (abs(look_info['neck_tilt']), NECK['lat']))
        # Look-at: whatever the neck and torso cannot turn stays with the eyes (checked against the eye range
        # below). Explicit angles: the spec asked for a head direction the neck + torso cannot reach.
        if look_info['mode'] == 'angles' and look_info['head_aim_error_deg'] > tol:
            hits.append('head direction unreachable (aim error %.1f)' % look_info['head_aim_error_deg'])
        if isinstance(P.get('look'), dict) and 'tilt' in P['look']:
            lim_ = NECK['lat'] + TORSO['lat']
            if abs(look_info['eye_line_roll_deg'] - clamp(look_info['tilt_spec'], -lim_, lim_)) > tol:
                hits.append('eye line roll %.1f, spec tilt %g' % (look_info['eye_line_roll_deg'], look_info['tilt_spec']))
        elif abs(look_info['eye_line_slope_deg']) > 10.0:     # the audit's N5 FAIL edge
            # A chest bent far over turns the neck's yaw into a roll of the eye line: with the eyes centred and the
            # face on a target down and to the side, no neck pose inside the caps levels them (P4b0: best -14 deg
            # with 40 of side bend, -23 at the levelling allowance). A glance does: the eyes take the side offset.
            bent = math.degrees(PB['spine01'].matrix.to_3x3().col[1].angle(Vector((0, 0, 1))))
            hint = '; a look past a chest bent %.0f deg over needs look.eye_lead (25: a glance)' % bent \
                if bent > 60 and not look_info.get('eye_lead') else ''
            hits.append('eyes not level: eye line slope %.1f with %g deg of neck side bend for levelling%s'
                        % (look_info['eye_line_slope_deg'], LEVEL_SIDE_BEND, hint))
        if 'warning' in look_info:
            hits.append(look_info['warning'])
        for k_ in ('note', 'nod_note'):
            if k_ in look_info:
                notes.append(look_info[k_])
    for side in hands:
        hits += hands[side].get('limit_hits', [])
        notes += hands[side].get('notes', [])
    if lpr:
        spine_rep['lumbopelvic'] = lpr
    spine_rep['bend_check'], lpr_hit = lpr_check(hip_rep)
    if lpr_hit:
        hits.append(lpr_hit)
    lower['knee_fold'] = knee_fold()
    return {'lower_body': lower, 'hips': hip_rep, 'spine': spine_rep, 'look': look_info, 'gaze': gaze_info,
            'hands': hands, 'limit_hits': hits, 'notes': notes}


# ----------------------------------------------------------------------------------------------- scene

CAMS = []
if __name__ == '__main__':
    for c in SPEC['cameras']:
        cam = bpy.data.objects.new(c['id'], bpy.data.cameras.new(c['id']))
        sc.collection.objects.link(cam)
        cam.location = c['at']
        cam.rotation_euler = (Vector(c['target']) - Vector(c['at'])).to_track_quat('-Z', 'Y').to_euler()
        cam.data.lens = c['lens']
        CAMS.append(cam)

    if SPEC.get('floor', True):
        bpy.ops.mesh.primitive_plane_add(size=20)
        bpy.context.active_object.data.materials.append(principled('floor', (0.35, 0.33, 0.31), 0.8))
        bpy.ops.mesh.primitive_plane_add(size=20, location=(0, 2.5, 5), rotation=(math.radians(90), 0, 0))
        bpy.context.active_object.data.materials.append(principled('wall', (0.55, 0.53, 0.5), 0.9))
        if SPEC.get('side_wall'):
            bpy.ops.mesh.primitive_plane_add(size=20, location=(SPEC['side_wall'], 0, 5), rotation=(0, math.radians(90), 0))
            bpy.context.active_object.data.materials.append(principled('wall2', (0.55, 0.53, 0.5), 0.9))
    key = bpy.data.objects.new('key', bpy.data.lights.new('key', 'AREA'))
    sc.collection.objects.link(key)
    K = SPEC.get('key', {'at': (1.6, -2.0, 2.6), 'power': 450, 'size': 1.2})
    key.location = K['at']
    key.rotation_euler = (Vector((0, 0, 1.3)) - Vector(K['at'])).to_track_quat('-Z', 'Y').to_euler()
    key.data.energy = K['power']
    key.data.size = K['size']
    world = bpy.data.worlds.new('w')
    sc.world = world
    world.use_nodes = True
    wn = world.node_tree
    bgn = wn.nodes['Background']
    env = wn.nodes.new('ShaderNodeTexEnvironment')
    env.image = bpy.data.images.load(os.path.join(bpy.utils.system_resource('DATAFILES', path='studiolights/world'),
                                                  'interior.exr'))
    wn.links.new(env.outputs['Color'], bgn.inputs['Color'])
    bgn.inputs['Strength'].default_value = SPEC.get('fill', 0.6)

    R_ = SPEC['render']
    r = sc.render
    r.engine = R_.get('engine', 'CYCLES')
    if r.engine == 'BLENDER_WORKBENCH':
        sc.display.shading.light = 'STUDIO'
        sc.display.shading.color_type = 'MATERIAL'
    # Cycles on the GPU: Metal on a Mac, else OptiX or CUDA; the CPU, with a one-line warning, only when there is none.
    # GPU denoising and persistent data do not change the look.
    sc.cycles.device = 'CPU'
    cp_ = bpy.context.preferences.addons['cycles'].preferences
    for k_ in ('METAL', 'OPTIX', 'CUDA'):
        try:
            cp_.compute_device_type = k_
        except TypeError:       # not a backend of this Blender build
            continue
        cp_.get_devices()
        if any(d_.type == k_ for d_ in cp_.devices):
            for d_ in cp_.devices:
                d_.use = d_.type == k_
            sc.cycles.device = 'GPU'
            break
    if sc.cycles.device == 'CPU' and r.engine == 'CYCLES':
        print('WARNING no Metal, OptiX or CUDA GPU: Cycles renders on the CPU', file=sys.stderr, flush=True)
    sc.cycles.denoising_use_gpu = True
    r.use_persistent_data = True
    sc.cycles.samples = R_.get('samples', 32)
    sc.cycles.use_denoising = True
    r.resolution_x, r.resolution_y = R_.get('size', (512, 512))
    r.resolution_percentage = 100
    r.image_settings.file_format = 'PNG'
    sc.view_settings.view_transform = 'AgX'
    # No PNG metadata: Blender's stamp fields (date, render time, file, camera, scene) would travel with image 1.
    for k_ in [k_ for k_ in dir(r) if k_.startswith('use_stamp')]:
        if isinstance(getattr(r, k_), bool):
            setattr(r, k_, False)

    # ----------------------------------------------------------------------------------------------- run

    result = {'blender': bpy.app.version_string, 'mpfb': '2.0.17', 'bones': len(B), 'human_verts': len(HUMAN.data.vertices),
              'height_m': PERSON.get('height', 1.75), 'scale': round(SCALE, 4), 'hip_shift_mm': round(HIP_SHIFT * 1000, 1),
              'sc_shift_mm': round(SC_SHIFT * 1000, 1), 'carrying_angle_deg': CARRY, 'shoe_heel_drop_mm': SHOE_HEEL,
              'sock_colour': SOCK_COLOUR,
              'limits': {'neck': NECK, 'torso': TORSO, 'eye_comfort': EYE_COMFORT}, 'neck_rest_moves_mm': NECK_FIX,
              'eye_axis': EYE_AXIS,
              'build_s': round(T_BUILD, 2), 'cases': {},
              'renders': []}
    cases = SPEC.get('cases') or [{'name': '', 'pose': SPEC['pose']}]
    for case in cases:
        t = time.time()
        rep = apply_pose(case['pose'])
        rep['pose_s'] = round(time.time() - t, 2)
        result['cases'][case['name'] or 'main'] = rep
        print('POSED', case['name'], json.dumps(rep), flush=True)
        for job in SPEC['renders']:
            if job.get('pass', 'beauty') != 'beauty':
                continue
            if 'cases' in job and case['name'] not in job['cases']:
                continue
            cam = next(c_ for c_ in CAMS if c_.name == job['camera'])
            sc.camera = cam
            name = (case['name'] + '_' if case['name'] else '') + job['name']
            path = os.path.join(out, name + '.png')
            t = time.time()
            r.filepath = path
            if not SPEC.get('dry', False):
                bpy.ops.render.render(write_still=True)
            result['renders'].append({'name': name, 'camera': cam.name, 'lens': cam.data.lens,
                                      'file': os.path.relpath(path, out), 'seconds': round(time.time() - t, 2)})
            print('RENDERED', name, round(time.time() - t, 2), flush=True)
        if SPEC.get('save_blend'):
            bpy.ops.wm.save_as_mainfile(filepath=os.path.join(out, (case['name'] or 'main') + '.blend'))
    result['total_s'] = round(time.time() - T0, 2)
    result['wardrobe'] = WARDROBE
    result['torso_covered'] = round(COVER, 3)
    HITS = ['%s: %s' % (k_, x_) for k_, v_ in result['cases'].items() for x_ in v_['limit_hits']]
    result['limits_ok'], result['limit_hits'] = not HITS, HITS
    json.dump(result, open(os.path.join(out, 'result.json'), 'w'), indent=1)
    # The pipeline manifest's fields: plausibility verdict per frame.
    json.dump({'source': 'mpfb_pose.py', 'spec': os.path.relpath(spec_path, out), 'limits_ok': not HITS, 'limit_hits': HITS,
               'wardrobe': WARDROBE, 'renders': [x_['file'] for x_ in result['renders']]},
              open(os.path.join(out, 'previs.json'), 'w'), indent=1)
    print('SPIKE_RESULT ' + json.dumps(result))
    if HITS:
        print(('LIMITS_FAIL ' if SPEC.get('dry') else 'LIMITS_WARN ') + json.dumps(HITS), flush=True)
        if SPEC.get('dry'):
            sys.exit(3)       # a dry run is the plausibility gate: an out-of-range pose fails it
