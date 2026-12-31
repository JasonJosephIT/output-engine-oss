#!/usr/bin/env node
// Previs: turns a scene JSON (named elements, a lighting rig, shots) into a lit grey-box Blender layout
// and renders beauty, depth and line-art passes per shot into <out>/<shot-id>/. Blender does the work
// headless through previs.py next to this file; this script validates, normalizes and records, and
// `approve` stamps a human sign-off on the manifest. `setup` installs MPFB (the people) into a Blender
// profile of its own, and `status` reports on it. People are MPFB humans posed by mpfb_pose.py (the mannequin when
// MPFB is not set up). Prints JSON on stdout; a one-line error on stderr with exit 1, or exit 3 when a pose passes
// a joint limit (the pose gate).
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const USAGE = 'usage: previs.mjs build <scene.json> [--out <dir>] [--blender <path>] [--profile <dir>] [--dry-run]'
  + ' | previs.mjs approve <out-dir> --by <name> | previs.mjs setup [--profile <dir>] [--blender <path>]'
  + ' | previs.mjs status [--profile <dir>] [--blender <path>]';
const PY = path.join(import.meta.dirname, 'previs.py');
const MAC_BLENDER = '/Applications/Blender.app/Contents/MacOS/Blender';
const KINDS = ['set', 'product', 'person'];
// Blender's bundled CC0 studio-light HDRIs (datafiles/studiolights/world/<name>.exr).
const HDRIS = ['city', 'courtyard', 'forest', 'interior', 'night', 'studio', 'sunrise', 'sunset'];
const VIEWS = ['Standard', 'AgX', 'Filmic', 'Khronos PBR Neutral'];
// People: MPFB (posed by mpfb_pose.py) or the primitive mannequin (one fixed pose).
const RIGS = ['mpfb', 'mannequin'];
const BODY = { gender: [0, 1, '0..1 (0 female, 1 male)'], age: [1, 90, '1..90 (years)'], weight: [0, 1, '0..1'], muscle: [0, 1, '0..1'] };
const BODY_DEFAULTS = { gender: 0.5, age: 25, weight: 0.5, muscle: 0.5 };
const OUTFIT_DEFAULTS = { top: [0.36, 0.42, 0.5], bottom: [0.2, 0.22, 0.26], shoes: [0.14, 0.13, 0.12] }; // the engine's
const POSE_FIELDS = ['preset', 'stance', 'look_at', 'gaze', 'hands', 'fingers'];
const SIDES = ['left', 'right'];
const SHAPES = ['open', 'relaxed', 'fist', 'point', 'hold-glass'];

// The audited poses, for the audit's 1.75 m figure at the origin facing -Y.
export const PRESETS = {
  standing: {},   // the engine's default stance; P1 was not adopted as a default (spike README, Limits)
  seated: {       // P5: needs a seat (see SKILL)
    pelvis: { at: [0, 0, 0.55], tilt: -30 },
    legs: { left: { ankle: [0.15, -0.4], foot: { yaw: 8 } }, right: { ankle: [-0.15, -0.4], foot: { yaw: 8 } } },
    torso: { lean: 25, lumbar: 12 },
    look: { at: [0, -1.62, 1.16] },
    hands: { left: { reach: [0.15, -0.22, 0.64], palm: [0, 0, -1], fingers: [0.1, -1, -0.15], shape: 'relaxed' },
             right: { reach: [-0.15, -0.22, 0.64], palm: [0, 0, -1], fingers: [-0.1, -1, -0.15], shape: 'relaxed' } } },
  tall_kneel: {   // P6a
    pelvis: { at: [0, -0.01, 0.45] },
    legs: { left: { ankle: [0.12, 0.42, 0.092], knee: [0, -1, 0], foot: { pitch: 138 } },
            right: { ankle: [-0.12, 0.42, 0.092], knee: [0, -1, 0], foot: { pitch: 138 } } },
    ground: true,
    look: { at: [0, -2.2, 1.2] } },
  seiza: {        // P6b
    pelvis: { at: [0, 0.1, 0.225] },
    legs: { left: { ankle: [0.1, 0.15, 0.085], knee: [0, -1, 0], foot: { pitch: 148 } },
            right: { ankle: [-0.1, 0.15, 0.085], knee: [0, -1, 0], foot: { pitch: 148 } } },
    ground: true,
    look: { at: [0, -2.2, 0.95] },
    hands: { left: { reach: [0.13, -0.14, 0.33], palm: [0, 0, -1], fingers: [0.1, -1, -0.2], shape: 'relaxed' },
             right: { reach: [-0.13, -0.14, 0.33], palm: [0, 0, -1], fingers: [-0.1, -1, -0.2], shape: 'relaxed' } } },
  squat: {        // P8a
    pelvis: { at: [0, 0.15, 0.41], tilt: 15 },
    legs: { left: { ankle: [0.15, -0.02], foot: { yaw: 15 } }, right: { ankle: [-0.15, -0.02], foot: { yaw: 15 } } },
    torso: { lean: 40 },
    look: { at: [0, -2.2, 0.9] },
    hands: { left: { reach: [0.225, -0.603, 0.637], palm: [-1, 0, -0.3], fingers: [0.1, -1, -0.25], shape: 'relaxed' },
             right: { reach: [-0.225, -0.603, 0.637], palm: [1, 0, -0.3], fingers: [-0.1, -1, -0.25], shape: 'relaxed' } } },
};
// standing + stance: P2's contrapposto (weight on the left leg) and its mirror.
export const STANCES = {
  left: { pelvis: { at: [0.065, -0.03, 0.9155], obliquity: 2.2 },
          legs: { left: { ankle: [0.125, -0.03], foot: { yaw: 8 } }, right: { ankle: [-0.125, -0.04], foot: { yaw: 10 } } },
          torso: { bend: 5 } },
  right: { pelvis: { at: [-0.065, -0.03, 0.9155], obliquity: -2.2 },
           legs: { left: { ankle: [0.125, -0.04], foot: { yaw: 10 } }, right: { ankle: [-0.125, -0.03], foot: { yaw: 8 } } },
           torso: { bend: -5 } },
};

const isNum = (n) => typeof n === 'number' && Number.isFinite(n);
const isVec = (v) => Array.isArray(v) && v.length === 3 && v.every(isNum);
const isRgb = (v) => isVec(v) && v.every((n) => n >= 0 && n <= 1);
const isObj = (o) => o !== null && typeof o === 'object' && !Array.isArray(o);
const inRange = (lo, hi) => (n) => isNum(n) && n >= lo && n <= hi;
const isKelvin = inRange(1000, 20000);
// Scene and shot ids name output dirs (generated/previs/<id>/<shot-id>), so each stays one plain path segment.
const isId = (v) => typeof v === 'string' && /^[A-Za-z0-9_-][A-Za-z0-9_.-]*$/.test(v) && !v.includes('..');

// null means undecided; a field left out means none or the default. Reports each null by its path and
// returns a copy without them, so the checks below see a null field as left out and report it once.
function undecided(v, at, errs) {
  if (v === null) return void errs.push(`${at} is null (undecided): decide it or leave it out`);
  if (typeof v !== 'object') return v;
  if (Array.isArray(v)) return v.map((x, i) => undecided(x, `${at}[${i}]`, errs));
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, undecided(x, at ? `${at}.${k}` : k, errs)])
    .filter(([, x]) => x !== undefined));
}

// A shot's pose: the person's pose with the shot's override on top, hands and fingers merged by side.
function mergePose(base, over) {
  const b = isObj(base) ? base : {};
  const o = isObj(over) ? over : {};
  const p = { ...b, ...o };
  for (const k of ['hands', 'fingers']) {
    const sides = { ...(isObj(b[k]) && b[k]), ...(isObj(o[k]) && o[k]) };
    if (Object.keys(sides).length) p[k] = sides;
    else delete p[k];
  }
  return p;
}

// Returns a list of problems; empty means the scene is usable.
export function validate(scene) {
  const errs = [];
  // An optional field is only checked when present.
  const check = (v, ok, msg) => { if (v !== undefined && !ok(v)) errs.push(msg); };
  if (!scene || typeof scene !== 'object') return ['scene must be a JSON object'];
  scene = undecided(scene, '', errs);
  const els = Array.isArray(scene.elements) ? scene.elements : (errs.push('elements must be an array'), []);
  const shots = Array.isArray(scene.shots) && scene.shots.length ? scene.shots : (errs.push('shots must be a non-empty array'), []);
  check(scene.id, isId, 'id must be letters, digits, . _ - and no ..');
  check(scene.floor_color, isRgb, 'floor_color must be [r, g, b] in 0..1');
  const names = new Set();
  for (const [i, e] of els.entries()) {
    const at = `elements[${i}]${e?.name ? ` (${e.name})` : ''}`;
    if (!e?.name || typeof e.name !== 'string') errs.push(`${at}: name is required`);
    else if (names.has(e.name)) errs.push(`${at}: duplicate name`);
    else names.add(e.name);
    if (!KINDS.includes(e?.kind)) errs.push(`${at}: kind must be one of ${KINDS.join(', ')}`);
    if (!isVec(e?.at)) errs.push(`${at}: at must be [x, y, z] in metres`);
    if (e?.facing !== undefined && !isNum(e.facing)) errs.push(`${at}: facing must be degrees`);
    if (e?.kind === 'person') {
      if (e.material !== undefined || e.liquid !== undefined) errs.push(`${at}: material applies to set and product elements`);
      if (e.model !== undefined) errs.push(`${at}: model applies to set and product elements`);
      if (e.height !== undefined) errs.push(`${at}: height is now body.height_m`);
      check(e.rig, (v) => RIGS.includes(v), `${at}: rig must be mpfb or mannequin`);
      const b = e.body;
      if (b?.height_m === undefined) errs.push(`${at}: body.height_m is required`);
      else if (!inRange(0.5, 2.5)(b.height_m)) errs.push(`${at}: body.height_m must be 0.5..2.5`);
      for (const [k, v] of Object.entries(isObj(b) ? b : {})) {
        if (k === 'height_m') continue;
        if (!Object.hasOwn(BODY, k)) errs.push(`${at}: body.${k} is not a body field (gender, age, height_m, weight, muscle)`);
        else if (!inRange(BODY[k][0], BODY[k][1])(v)) errs.push(`${at}: body.${k} must be ${BODY[k][2]}`);
      }
      check(e.outfit, isObj, `${at}: outfit must be an object`);
      for (const [k, v] of Object.entries(isObj(e.outfit) ? e.outfit : {})) {
        if (!Object.hasOwn(OUTFIT_DEFAULTS, k)) errs.push(`${at}: outfit.${k} is not an outfit field (top, bottom, shoes)`);
        else if (!isRgb(v)) errs.push(`${at}: outfit.${k} must be [r, g, b] in 0..1`);
      }
      check(e.colors, isObj, `${at}: colors must be an object`);
      for (const n of ['top', 'bottom']) if (e.colors?.[n] !== undefined) errs.push(`${at}: colors.${n} is now outfit.${n}`);
      for (const n of ['skin', 'hair']) check(e.colors?.[n], isRgb, `${at}: colors.${n} must be [r, g, b] in 0..1`);
      if (e.pose !== undefined && e.rig === 'mannequin') errs.push(`${at}: pose needs rig mpfb`);
    } else if (e?.kind) {
      for (const k of ['rig', 'body', 'outfit', 'pose']) if (e[k] !== undefined) errs.push(`${at}: ${k} applies to person elements`);
      if (!isVec(e.size) || e.size.some((n) => n <= 0)) errs.push(`${at}: size must be [x, y, z] > 0`);
      if (e.shape !== undefined && !['box', 'cylinder'].includes(e.shape)) errs.push(`${at}: shape must be box or cylinder`);
      check(e.color, isRgb, `${at}: color must be [r, g, b] in 0..1`);
      check(e.model, (m) => typeof m === 'string' && m.trim().length > 0 && !m.includes('\0') && /\.(glb|gltf)$/i.test(m),
        `${at}: model must be a .glb or .gltf file path`);
      check(e.material, (m) => ['matte', 'glass'].includes(m), `${at}: material must be matte or glass`);
      // EEVEE does not show the liquid nested inside the glass.
      if (e.material === 'glass' && scene.render?.engine === 'eevee') errs.push(`${at}: glass needs render.engine cycles`);
      if (e.liquid !== undefined) {
        if (e.material !== 'glass') errs.push(`${at}: liquid needs material glass`);
        if (!(isNum(e.liquid?.level) && e.liquid.level > 0 && e.liquid.level <= 1)) errs.push(`${at}: liquid.level must be in (0, 1]`);
        if (!isRgb(e.liquid?.color)) errs.push(`${at}: liquid.color must be [r, g, b] in 0..1`);
      }
    }
  }
  // People's poses, checked once every element name is known. A target is a point, the shot's camera or another
  // element; a grip needs a round glass (the engine's wrap is solved only for a vertical cylinder).
  const byName = Object.fromEntries(els.filter((e) => names.has(e?.name)).map((e) => [e.name, e]));
  const isTarget = (t, self) => isVec(t) || t === 'camera' || (t !== self && names.has(t));
  const isGlass = (e) => ['product', 'set'].includes(e?.kind) && e.material === 'glass' && e.shape === 'cylinder'
    && isVec(e.size) && e.size[0] === e.size[1];
  const checkPose = (p, pre, self) => {
    if (!isObj(p)) return void errs.push(`${pre} must be an object`);
    for (const k of Object.keys(p)) if (!POSE_FIELDS.includes(k)) errs.push(`${pre}.${k} is not a pose field (${POSE_FIELDS.join(', ')})`);
    check(p.preset, (v) => Object.hasOwn(PRESETS, v), `${pre}.preset must be one of ${Object.keys(PRESETS).join(', ')}`);
    check(p.stance, (v) => ['even', 'left', 'right'].includes(v), `${pre}.stance must be even, left or right`);
    for (const k of ['look_at', 'gaze']) check(p[k], (t) => isTarget(t, self), `${pre}.${k} must be [x, y, z], camera, or another element's name`);
    for (const k of ['hands', 'fingers']) {
      check(p[k], (v) => isObj(v) && Object.keys(v).every((s) => SIDES.includes(s)), `${pre}.${k} takes left and right`);
    }
    for (const s of SIDES) {
      const h = isObj(p.hands) ? p.hands[s] : undefined;
      const ks = isObj(h) ? Object.keys(h) : [];
      if (h !== undefined && h !== 'relaxed') {
        if (ks.length !== 1 || !['grip', 'point', 'reach'].includes(ks[0])) errs.push(`${pre}.hands.${s} must be relaxed, {grip}, {point} or {reach}`);
        else if (h.grip !== undefined && !isGlass(byName[h.grip])) {
          errs.push(`${pre}.hands.${s}.grip must name a round glass element (material glass, shape cylinder, size x = y)`);
        } else if (h.point !== undefined && !isTarget(h.point, self)) {
          errs.push(`${pre}.hands.${s}.point must be [x, y, z], camera, or another element's name`);
        } else if (h.reach !== undefined && !isVec(h.reach)) errs.push(`${pre}.hands.${s}.reach must be [x, y, z]`);
      }
      check(isObj(p.fingers) ? p.fingers[s] : undefined, (v) => SHAPES.includes(v), `${pre}.fingers.${s} must be one of ${SHAPES.join(', ')}`);
    }
  };
  for (const [i, e] of els.entries()) {
    if (e?.kind === 'person' && e.pose !== undefined && e.rig !== 'mannequin') checkPose(e.pose, `elements[${i}]${e.name ? ` (${e.name})` : ''}: pose`, e.name);
  }
  const ids = new Set();
  // The window is cut by a world-fixed cutter, so the wall it is cut into may not move.
  const windowWall = scene.lighting?.window?.in;
  for (const [i, s] of shots.entries()) {
    const at = `shots[${i}]${s?.id ? ` (${s.id})` : ''}`;
    if (!isId(s?.id)) errs.push(`${at}: id is required (letters, digits, . _ - and no ..)`);
    else if (ids.has(s.id)) errs.push(`${at}: duplicate id`);
    else ids.add(s.id);
    const c = s?.camera;
    if (!isVec(c?.at)) errs.push(`${at}: camera.at must be [x, y, z]`);
    if (!(isVec(c?.look_at) || names.has(c?.look_at))) errs.push(`${at}: camera.look_at must be [x, y, z] or an element name`);
    if (c?.lens !== undefined && !(isNum(c.lens) && c.lens > 0)) errs.push(`${at}: camera.lens must be mm > 0`);
    for (const [n, m] of Object.entries(s?.moves ?? {})) {
      if (!names.has(n)) errs.push(`${at}: moves names unknown element ${n}`);
      if (n === windowWall) errs.push(`${at}: moves cannot move ${n}: it holds lighting.window`);
      if (m?.at !== undefined && !isVec(m.at)) errs.push(`${at}: moves.${n}.at must be [x, y, z]`);
      if (m?.facing !== undefined && !isNum(m.facing)) errs.push(`${at}: moves.${n}.facing must be degrees`);
      if (m?.pose === undefined || !names.has(n)) continue;
      if (byName[n].kind !== 'person') errs.push(`${at}: moves.${n}.pose needs a person`);
      else if (byName[n].rig === 'mannequin') errs.push(`${at}: moves.${n}.pose needs rig mpfb`);
      else checkPose(m.pose, `${at}: moves.${n}.pose`, n);
    }
  }
  // Each shot's merged pose per MPFB person. A problem the base pose carries is named once, at its first shot.
  const named = new Set();
  for (const [i, s] of shots.entries()) {
    for (const e of els) {
      if (e?.kind !== 'person' || e.rig === 'mannequin' || !names.has(e.name)) continue;
      const p = mergePose(e.pose, s?.moves?.[e.name]?.pose);
      const hands = p.hands ?? {};
      const fingers = p.fingers ?? {};
      const found = [];
      if ((p.stance ?? 'even') !== 'even' && (p.preset ?? 'standing') !== 'standing') found.push('pose.stance needs preset standing');
      for (const side of SIDES) {
        const grip = hands[side]?.grip;
        if (fingers[side] === 'hold-glass' && grip === undefined) found.push(`pose.fingers.${side} hold-glass needs hands.${side} grip`);
        if (grip !== undefined && fingers[side] !== undefined && fingers[side] !== 'hold-glass') found.push(`pose.hands.${side} grip takes fingers hold-glass`);
      }
      if (hands.left?.grip !== undefined && hands.left.grip === hands.right?.grip) found.push(`pose.hands cannot grip ${hands.left.grip} with both hands`);
      for (const msg of found.map((x) => `${e.name}: ${x}`).filter((x) => !named.has(x))) {
        named.add(msg);
        errs.push(`shots[${i}]${s?.id ? ` (${s.id})` : ''}: ${msg}`);
      }
    }
  }
  const res = scene.resolution;
  if (res !== undefined && !(Array.isArray(res) && res.length === 2 && res.every((n) => Number.isInteger(n) && n >= 16))) {
    errs.push('resolution must be [width, height] in pixels');
  }
  if (scene.key_light !== undefined) errs.push('key_light is now lighting.key');
  check(scene.sources, (v) => Array.isArray(v) && v.every((x) => typeof x === 'string'), 'sources must be an array of strings');

  const rn = scene.render ?? {};
  if (!isObj(rn)) errs.push('render must be an object');
  check(rn.engine, (v) => ['cycles', 'eevee'].includes(v), 'render.engine must be cycles or eevee');
  check(rn.samples, (v) => Number.isInteger(v) && v >= 1 && v <= 4096, 'render.samples must be an integer 1..4096');
  check(rn.denoise, (v) => typeof v === 'boolean', 'render.denoise must be true or false');

  const L = scene.lighting ?? {};
  if (!isObj(L)) errs.push('lighting must be an object');
  const k = L.key ?? {};
  if (!isObj(k)) errs.push('lighting.key must be an object');
  check(k.azimuth, isNum, 'lighting.key.azimuth must be degrees');
  check(k.elevation, inRange(-90, 90), 'lighting.key.elevation must be -90..90');
  check(k.strength, (v) => isNum(v) && v > 0, 'lighting.key.strength must be > 0');
  check(k.kelvin, isKelvin, 'lighting.key.kelvin must be 1000..20000');
  check(k.softness, inRange(0, 90), 'lighting.key.softness must be 0..90');
  const w = L.window;
  if (w !== undefined) {
    const wall = els.find((e) => e?.name === w.in);
    if (!(wall?.kind === 'set' && (wall.shape ?? 'box') === 'box' && !wall.model)) errs.push('lighting.window.in must name a set element with shape box');
    if (!isVec(w.at)) errs.push('lighting.window.at must be [x, y, z]');
    if (!(isVec(w.size) && w.size.every((n) => n > 0))) errs.push('lighting.window.size must be [x, y, z] > 0');
  }
  const f = L.fill;
  if (f !== undefined) {
    if ((f?.hdri === undefined) === (f?.color === undefined)) errs.push('lighting.fill needs exactly one of hdri or color');
    check(f?.hdri, (h) => typeof h === 'string' && (HDRIS.includes(h) || h.includes('/') || path.extname(h) !== ''),
      `lighting.fill.hdri must be a file path or one of ${HDRIS.join(', ')}`);
    check(f?.color, isRgb, 'lighting.fill.color must be [r, g, b] in 0..1');
    check(f?.strength, (v) => isNum(v) && v >= 0, 'lighting.fill.strength must be >= 0');
    check(f?.rotation, isNum, 'lighting.fill.rotation must be degrees');
    if (f?.rotation !== undefined && f?.hdri === undefined) errs.push('lighting.fill.rotation needs hdri');
  }
  const ps = L.practicals ?? [];
  if (!Array.isArray(ps)) errs.push('lighting.practicals must be an array');
  else for (const [i, p] of ps.entries()) {
    const at = `lighting.practicals[${i}]`;
    if (!['point', 'area'].includes(p?.type)) errs.push(`${at}.type must be point or area`);
    if (!isVec(p?.at)) errs.push(`${at}.at must be [x, y, z]`);
    if (!(isNum(p?.power) && p.power > 0)) errs.push(`${at}.power must be watts > 0`);
    check(p?.size, (v) => p.type === 'area' && isNum(v) && v > 0, `${at}.size must be > 0 (area only)`);
    check(p?.kelvin, isKelvin, `${at}.kelvin must be 1000..20000`);
    check(p?.look_at, (v) => p.type === 'area' && (isVec(v) || names.has(v)), `${at}.look_at must be [x, y, z] or an element name (area only)`);
  }
  check(L.exposure, isNum, 'lighting.exposure must be a number');
  // Blender's white_balance_temperature stops at 1800 K.
  check(L.white_balance, inRange(1800, 20000), 'lighting.white_balance must be 1800..20000');
  check(L.view_transform, (v) => VIEWS.includes(v), `lighting.view_transform must be one of ${VIEWS.join(', ')}`);
  return errs;
}

// Light colour for a colour temperature: Tanner Helland's blackbody fit (sRGB 0..255), made linear
// (c ** 2.2) and scaled so the brightest channel is 1.
export function kelvinToRgb(k) {
  const t = k / 100;
  const r = t <= 66 ? 255 : 329.698727446 * (t - 60) ** -0.1332047592;
  const g = t <= 66 ? 99.4708025861 * Math.log(t) - 161.1195681661 : 288.1221695283 * (t - 60) ** -0.0755148492;
  const b = t >= 66 ? 255 : t <= 19 ? 0 : 138.5177312231 * Math.log(t - 10) - 305.0447927307;
  const lin = [r, g, b].map((c) => (Math.min(255, Math.max(0, c)) / 255) ** 2.2);
  const top = Math.max(...lin);
  return lin.map((c) => Math.round((c / top) * 1e4) / 1e4);
}

// Height of an element's look-at point above its base: product/set centre, a person's upper chest.
const aim = (e) => (e.kind === 'person' ? 0.8 * e.body.height_m : e.size[2] / 2);

const withRgb = (light) => ({ ...light, rgb: kelvinToRgb(light.kelvin) });

const r4 = (n) => Math.round(n * 1e4) / 1e4 + 0; // + 0 turns -0 into 0
// MakeHuman's age macro: 1 year -> 0, 25 -> 0.5, 90 -> 1.
const ageMacro = (y) => r4(y < 25 ? (y - 1) / 48 : 0.5 + (y - 25) / 130);

// A preset (for 1.75 m at the origin facing -Y) placed on a person standing at `at`, turned by `facing` and scaled by
// k = height / 1.75: points become at + R(k p) (a 2-element ankle stays x, y), directions R(v); angles stay.
function place(preset, { at, facing }, k) {
  const f = (facing * Math.PI) / 180;
  const R = ([x, y, ...z]) => [x * Math.cos(f) - y * Math.sin(f), x * Math.sin(f) + y * Math.cos(f), ...z];
  const pt = (p) => R(p.map((n) => n * k)).map((n, i) => r4(n + at[i]));
  const dir = (v) => R(v).map(r4);
  const p = structuredClone(preset);
  if (p.pelvis) p.pelvis.at = pt(p.pelvis.at);
  for (const l of Object.values(p.legs ?? {})) {
    l.ankle &&= pt(l.ankle);
    l.knee &&= dir(l.knee);
  }
  if (p.look) p.look.at = pt(p.look.at);
  for (const h of Object.values(p.hands ?? {})) Object.assign(h, { reach: pt(h.reach), palm: dir(h.palm), fingers: dir(h.fingers) });
  return p;
}

// The engine pose for person e in shot s, from the shot's merged pose p (see the skill's pose vocabulary).
function enginePose(p, e, s, byName) {
  // A target: [x, y, z], the shot's camera, a person's eyes, or 0.6 of another element's height (the engine's rule).
  const point = (t) => {
    if (Array.isArray(t)) return t;
    if (t === 'camera') return s.camera.at;
    const [x, y, z] = s.state[t].at;
    return [x, y, z + (byName[t].kind === 'person' ? 0.93 * byName[t].body.height_m : 0.6 * byName[t].size[2])];
  };
  const st = s.state[e.name];
  const k = e.body.height_m / 1.75;
  const preset = place(PRESETS[p.preset ?? 'standing'], st, k);
  const lower = (p.preset ?? 'standing') === 'standing' && (p.stance ?? 'even') !== 'even' ? place(STANCES[p.stance], st, k) : preset;
  const out = {};
  for (const key of ['pelvis', 'legs', 'ground', 'torso']) if (lower[key] !== undefined) out[key] = lower[key];
  const look = p.look_at !== undefined ? { at: point(p.look_at) } : preset.look;
  if (look) out.look = look;
  if (p.gaze !== undefined) out.gaze = point(p.gaze);
  const hands = {};
  for (const side of SIDES) {
    const h = p.hands?.[side];
    const F = p.fingers?.[side];
    if (h === 'relaxed') hands[side] = { shape: F ?? 'relaxed' };
    else if (h?.grip !== undefined) hands[side] = { grip: { object: h.grip, height: 0.45 }, shape: 'hold-glass' };
    else if (h?.point !== undefined) hands[side] = { point_at: point(h.point), shape: F ?? 'point' };
    else if (h?.reach !== undefined) hands[side] = { reach: h.reach, shape: F ?? 'relaxed' };
    else if (preset.hands?.[side]) hands[side] = { ...preset.hands[side], ...(F && { shape: F }) };
    else if (F) hands[side] = { shape: F }; // the engine's hanging arm, with these fingers
  }
  if (Object.keys(hands).length) out.hands = hands;
  return out;
}

// Fills defaults and resolves each shot to absolute element states and a camera target point. The
// lighting rig is world-fixed: an area practical aimed at an element aims at its base placement.
// A person is posed by MPFB when its rig is mpfb (the default) and `mpfb` says MPFB is ready; otherwise it is drawn
// as the mannequin, and `warnings` says so for an mpfb rig.
export function normalize(scene, { mpfb = false } = {}) {
  const warnings = [];
  const elements = scene.elements.map((e) => {
    const n = { shape: 'box', facing: 0, material: 'matte', ...e };
    if (e.kind !== 'person') return n;
    const rig = (e.rig ?? 'mpfb') === 'mpfb' && mpfb ? 'mpfb' : 'mannequin';
    if (rig !== (e.rig ?? 'mpfb')) warnings.push(`${e.name}: MPFB is not set up (run previs.mjs setup); drawn as the mannequin without its pose`);
    return { ...n, rig, body: { ...BODY_DEFAULTS, ...e.body } };
  });
  const byName = Object.fromEntries(elements.map((e) => [e.name, e]));
  // A point stays as given; an element name aims at its look-at point where `places` puts it.
  const target = (la, places) => (Array.isArray(la) ? la : [places[la].at[0], places[la].at[1], places[la].at[2] + aim(byName[la])]);
  const shots = scene.shots.map((s) => {
    const state = Object.fromEntries(elements.map((e) => [e.name, {
      at: s.moves?.[e.name]?.at ?? e.at,
      facing: s.moves?.[e.name]?.facing ?? e.facing,
    }]));
    return { ...s, camera: { lens: 35, ...s.camera, target: target(s.camera.look_at, state) }, state };
  });
  // MPFB people: the engine's person spec, one built human per distinct mark (placement), and each shot's pose.
  const people = elements.filter((e) => e.kind === 'person' && e.rig === 'mpfb');
  for (const e of people) {
    const { gender, age, weight, muscle } = e.body;
    const o = { ...OUTFIT_DEFAULTS, ...e.outfit };
    e.mpfb = {
      height: e.body.height_m,
      body: { gender, age: ageMacro(age), weight, muscle },
      clothes: [{ name: gender < 0.5 ? 'female_casualsuit01' : 'male_casualsuit02', top: o.top, bottom: o.bottom }, { name: 'shoes01', color: o.shoes }],
      ...(e.colors?.skin && { color: e.colors.skin }),
    };
    e.placements = [];
    for (const { at, facing } of shots.map((s) => s.state[e.name])) {
      if (!e.placements.some((pl) => JSON.stringify(pl) === JSON.stringify({ at, facing }))) e.placements.push({ at, facing });
    }
  }
  for (const s of shots) {
    s.poses = Object.fromEntries(people.map((e) => [e.name, {
      placement: e.placements.findIndex((pl) => JSON.stringify(pl) === JSON.stringify(s.state[e.name])),
      pose: enginePose(mergePose(e.pose, s.moves?.[e.name]?.pose), e, s, byName),
    }]));
  }
  const L = scene.lighting ?? {};
  const fill = L.fill;
  return {
    id: scene.id ?? 'previs',
    resolution: scene.resolution ?? [1024, 576],
    floor: scene.floor ?? true,
    floor_color: scene.floor_color ?? null,
    sources: scene.sources ?? [],
    render: { engine: 'cycles', samples: 64, denoise: true, ...scene.render },
    // No window and no white balance stay left out: null means undecided, never none.
    lighting: {
      key: withRgb({ azimuth: 50, elevation: 40, strength: 3, kelvin: 5600, softness: 3, ...L.key }),
      ...(L.window !== undefined && { window: L.window }),
      fill: fill
        ? { strength: 1, ...(fill.hdri !== undefined && { rotation: 0 }), ...fill }
        : { color: [0.317, 0.317, 0.317], strength: 1 }, // sRGB; ≈ the old linear 0.08 grey-box world
      // A practical without kelvin is neutral white (6500 K). Its target comes from look_at alone.
      practicals: (L.practicals ?? []).map(({ target: _, ...p }) => withRgb({
        kelvin: 6500, ...p, ...(p.look_at !== undefined && { target: target(p.look_at, byName) }),
      })),
      exposure: L.exposure ?? 0,
      ...(L.white_balance !== undefined && { white_balance: L.white_balance }),
      view_transform: L.view_transform ?? 'Standard',
    },
    elements,
    shots,
    warnings,
  };
}

// A manifest path: relative to the working directory (the project folder) when inside it, else absolute.
const rel = (p) => {
  const r = path.relative(process.cwd(), path.resolve(p));
  return r && r !== '..' && !r.startsWith(`..${path.sep}`) && !path.isAbsolute(r) ? r : path.resolve(p);
};

export function findBlender(flag) {
  if (flag) return flag;
  if (process.env.BLENDER) return process.env.BLENDER;
  if (fs.existsSync(MAC_BLENDER)) return MAC_BLENDER;
  return 'blender';
}

// ------------------------------------------------------------------------------------- the MPFB profile

export const MPFB_VERSION = '2.0.17';
// Pinned downloads: the extension first, then the CC0 asset pack.
export const MPFB_FILES = [
  { name: 'add-on-mpfb-v2.0.17.zip', bytes: 45031536,
    url: 'https://extensions.blender.org/download/sha256:4f0a879d64a39bf646fbf5f53601ac678855da329d650617dca5737548239a87/add-on-mpfb-v2.0.17.zip',
    sha256: '4f0a879d64a39bf646fbf5f53601ac678855da329d650617dca5737548239a87' },
  { name: 'makehuman_system_assets_cc0.zip', bytes: 280737770,
    url: 'https://files.makehumancommunity.org/asset_packs/makehuman_system_assets/makehuman_system_assets_cc0.zip',
    sha256: 'b542127a8e25547c7c29c19f2d1d2adb9a664c80396ecd694095dbc8028a0107' },
];
// Pack files the engine loads; all present = assets installed.
const MPFB_ASSETS = ['clothes/female_casualsuit01/female_casualsuit01.mhclo', 'clothes/male_casualsuit02/male_casualsuit02.mhclo',
  'clothes/shoes01/shoes01.mhclo', 'eyebrows/eyebrow001/eyebrow001.mhclo', 'eyelashes/eyelashes01/eyelashes01.mhclo'];
const extDir = (p) => path.join(p, 'extensions', 'user_default', 'mpfb');               // module bl_ext.user_default.mpfb
const dataDir = (p) => path.join(p, 'extensions', '.user', 'user_default', 'mpfb', 'data'); // = MPFB's load_pack target
const hasAssets = (p) => MPFB_ASSETS.every((f) => fs.existsSync(path.join(dataDir(p), f)));

// True when `p` is `dir` or inside it, compared without case: macOS folders are case-insensitive.
const within = (dir, p) => {
  const r = path.relative(dir.toLowerCase(), p.toLowerCase());
  return r !== '..' && !r.startsWith(`..${path.sep}`) && !path.isAbsolute(r);
};

// The Blender profile MPFB lives in: --profile, else OE_BLENDER_PROFILE, else ~/.output-engine/blender-mpfb. Never
// the home folder or one above it, and never the user's own Blender profile.
export function profileDir(flag) {
  const p = path.resolve(flag || process.env.OE_BLENDER_PROFILE || path.join(os.homedir(), '.output-engine', 'blender-mpfb'));
  if (within(p, os.homedir())) throw new Error(`refusing to use the home folder or a folder above it as the profile: ${p}`);
  for (const own of [path.join(os.homedir(), 'Library', 'Application Support', 'Blender'), path.join(os.homedir(), '.config', 'blender')]) {
    if (within(own, p)) throw new Error(`refusing to use the user's own Blender profile: ${p}`);
  }
  return p;
}

export function profileEnv(p) {
  return {
    BLENDER_USER_RESOURCES: p, BLENDER_USER_CONFIG: path.join(p, 'config'), BLENDER_USER_SCRIPTS: path.join(p, 'scripts'),
    BLENDER_USER_EXTENSIONS: path.join(p, 'extensions'), BLENDER_USER_DATAFILES: path.join(p, 'datafiles'),
  };
}

export function mpfbVersion(p) {
  let toml;
  try { toml = fs.readFileSync(path.join(extDir(p), 'blender_manifest.toml'), 'utf8'); } catch { return null; }
  return toml.match(/^version\s*=\s*"([^"]+)"/m)?.[1] ?? null;
}

// Never starts Blender.
export function mpfbReady(p) {
  return mpfbVersion(p) === MPFB_VERSION && hasAssets(p);
}

export function blenderVersion(bin) {
  const r = spawnSync(bin, ['-b', '--version'], { encoding: 'utf8', timeout: 60_000 });
  return (!r.error && r.status === 0 && String(r.stdout).match(/Blender (\d+(?:\.\d+)+)/)?.[1]) || null;
}

export function status({ profile, blender } = {}) {
  const p = profileDir(profile);
  const bin = findBlender(blender);
  const version = blenderVersion(bin);
  const mpfb = mpfbVersion(p);
  const assets = hasAssets(p);
  return {
    blender: { path: bin, version },
    profile: p,
    mpfb: { installed: mpfb !== null, version: mpfb, wanted: MPFB_VERSION },
    assets,
    ready: version !== null && mpfb === MPFB_VERSION && assets,
  };
}

// Last non-empty output line of a spawnSync run, for a one-line error.
const lastLine = (r) => `${r.stdout ?? ''}\n${r.stderr ?? ''}`.split('\n').map((l) => l.trim()).filter(Boolean).pop()
  ?? r.error?.message ?? `exit ${r.status}`;

const sha256 = async (file) => {
  const h = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) h.update(chunk);
  return h.digest('hex');
};

// Puts a verified <dir>/<f.name> in place, reusing one already there; says whether it was fetched.
async function fetchPinned(f, dir) {
  const file = path.join(dir, f.name);
  if (fs.existsSync(file) && (await sha256(file)) === f.sha256) return { file, fetched: false };
  fs.mkdirSync(dir, { recursive: true });
  const part = `${file}.part`;
  try {
    if (f.url.startsWith('file:')) fs.copyFileSync(fileURLToPath(f.url), part);
    else {
      let res;
      try {
        res = await fetch(f.url);
        if (res.ok) await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(part));
      } catch (e) { throw new Error(`download failed for ${f.name}: ${e.cause?.message ?? e.message}`); }
      if (!res.ok) throw new Error(`download failed for ${f.name}: HTTP ${res.status}`);
    }
    const got = await sha256(part);
    if (got !== f.sha256) throw new Error(`sha256 mismatch for ${f.name}: got ${got}, want ${f.sha256}`);
    fs.renameSync(part, file);
  } finally { fs.rmSync(part, { force: true }); }
  return { file, fetched: true };
}

// Installs the pinned MPFB extension and asset pack into the profile; each step is skipped when already done.
export async function setup({ profile, blender, files = MPFB_FILES } = {}) {
  const p = profileDir(profile);
  const bin = findBlender(blender);
  if (blenderVersion(bin) === null) throw new Error(`Blender not found at ${bin}; pass --blender <path> or set BLENDER`);
  const had = mpfbVersion(p);
  if (had !== null && had !== MPFB_VERSION) throw new Error(`MPFB ${had} is installed in ${p}; remove ${extDir(p)} or use another --profile`);
  const dl = path.join(p, 'mpfb-downloads');
  const downloaded = [];
  const get = async (f) => {
    const { file, fetched } = await fetchPinned(f, dl);
    if (fetched) downloaded.push(f.name);
    return file;
  };
  const installed = had !== MPFB_VERSION;
  if (installed) {
    const zip = await get(files[0]);
    const r = spawnSync(bin, ['--command', 'extension', 'install-file', '-r', 'user_default', '-e', zip],
      { encoding: 'utf8', env: { ...process.env, ...profileEnv(p) }, timeout: 300_000 });
    if (mpfbVersion(p) !== MPFB_VERSION) throw new Error(`MPFB install failed: ${lastLine(r)}`);
  }
  const unpacked = !hasAssets(p);
  if (unpacked) {
    const zip = await get(files[1]);
    fs.mkdirSync(dataDir(p), { recursive: true });
    const r = spawnSync('unzip', ['-q', '-o', zip, '-d', dataDir(p)], { encoding: 'utf8' });
    if (r.error?.code === 'ENOENT') throw new Error('unzip not found; install unzip and run setup again');
    if (!hasAssets(p)) throw new Error(`asset pack unzip failed: ${lastLine(r)}`);
  }
  // A failed run leaves its verified zips behind, so a retry does not download them again. Only the pinned zips are
  // removed, then the folder if that left it empty: nothing setup did not put there is ever deleted.
  for (const f of files) fs.rmSync(path.join(dl, f.name), { force: true });
  try { fs.rmdirSync(dl); } catch {}
  return { ...status({ profile: p, blender: bin }), downloaded, installed, unpacked };
}

// Writes <out>/scene.json and runs Blender on it; returns the manifest (also written to previs.json). Blender runs
// with the MPFB profile's env when that folder exists, and always with --factory-startup.
export function build(scenePath, { out, blender, dryRun = false, profile } = {}) {
  let scene;
  try { scene = JSON.parse(fs.readFileSync(scenePath, 'utf8')); } catch (e) { throw new Error(`cannot read ${scenePath}: ${e.message}`); }
  // An approval belongs to one render. As soon as the output dir is known (--out, or a valid scene id, or no
  // id), its previs.json is deleted, before validating, so every build attempt drops the approval: a dry run,
  // an invalid scene, a failed render. A scene JSON that does not parse (or an invalid id without --out)
  // leaves the dir unknown, so nothing is deleted and an existing previs.json stays as it is.
  const id = isObj(scene) && (scene.id === undefined ? 'previs' : scene.id);
  const outDir = out !== undefined ? path.resolve(out) : isId(id) ? path.resolve('generated', 'previs', id) : null;
  if (outDir) fs.rmSync(path.join(outDir, 'previs.json'), { force: true });
  const prof = profileDir(profile);
  const env = fs.statSync(prof, { throwIfNoEntry: false })?.isDirectory() ? { ...process.env, ...profileEnv(prof) } : undefined;
  const errs = validate(scene);
  if (errs.length) throw new Error(`invalid scene: ${errs.join('; ')}`);
  const norm = normalize(scene, { mpfb: mpfbReady(prof) });
  const fill = norm.lighting.fill;
  // A bundled HDRI stays a name (previs.py finds it); anything else is a file next to the scene.
  if (fill.hdri !== undefined && !HDRIS.includes(fill.hdri)) {
    fill.hdri = path.resolve(path.dirname(scenePath), fill.hdri);
    if (!fs.statSync(fill.hdri, { throwIfNoEntry: false })?.isFile()) throw new Error(`fill.hdri file not found: ${fill.hdri}`);
  }
  for (const e of norm.elements) {
    if (e.model !== undefined) {
      e.model = path.resolve(path.dirname(scenePath), e.model);
      if (!fs.statSync(e.model, { throwIfNoEntry: false })?.isFile()) throw new Error(`element ${e.name}: model file not found: ${e.model}`);
    }
  }
  fs.mkdirSync(outDir, { recursive: true });
  const sceneOut = path.join(outDir, 'scene.json');
  fs.writeFileSync(sceneOut, `${JSON.stringify(norm, null, 2)}\n`);
  const bin = findBlender(blender);
  const args = ['-b', '--factory-startup', '--python-exit-code', '1', '-P', PY, '--', sceneOut, outDir];
  if (dryRun) {
    return { dry_run: true, scene: sceneOut, command: [bin, ...args], profile: env ? prof : null, mpfb: mpfbReady(prof), warnings: norm.warnings };
  }

  const started = Date.now();
  const r = spawnSync(bin, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, env });
  if (r.error?.code === 'ENOENT') throw new Error(`Blender not found at ${bin}; pass --blender <path> or set BLENDER`);
  if (r.error) throw r.error;
  // The pose gate: previs.py poses every person in every shot before rendering, and exits 3 on any limit hit.
  const limits = String(r.stdout).split('\n').find((l) => l.startsWith('PREVIS_LIMITS '));
  if (r.status === 3 && limits) {
    const hits = JSON.parse(limits.slice('PREVIS_LIMITS '.length));
    throw Object.assign(new Error(`pose limits hit (${hits.length}): ${hits.join('; ')}`), { exitCode: 3 });
  }
  const line = String(r.stdout).split('\n').find((l) => l.startsWith('PREVIS_RESULT '));
  if (r.status !== 0 || !line) {
    const why = `${r.stdout}\n${r.stderr}`.split('\n').filter((l) => /error|Traceback/i.test(l)).slice(-3).join(' | ');
    throw new Error(`Blender failed (exit ${r.status}): ${why || 'no PREVIS_RESULT line'}`);
  }
  const res = JSON.parse(line.slice('PREVIS_RESULT '.length));
  const manifest = {
    id: norm.id,
    tool: 'blender',
    version: res.blender,
    source: rel(scenePath),
    scene: rel(sceneOut),
    blend: rel(res.blend),
    created: new Date().toISOString(),
    seconds: Math.round((Date.now() - started) / 100) / 10,
    sources: norm.sources,
    render: norm.render,
    lighting: norm.lighting,
    persons: Object.fromEntries(norm.elements.filter((e) => e.kind === 'person')
      .map((e) => [e.name, { rig: e.rig, body: e.body, ...(e.rig === 'mpfb' && { mpfb: MPFB_VERSION }) }])),
    // Fallbacks to the mannequin, and previs.py's own (a CPU render when there is no GPU).
    warnings: [...norm.warnings, ...(res.warnings ?? [])],
    shots: norm.shots.map((s, i) => ({
      id: s.id,
      prompt_id: s.prompt_id ?? null,
      framing: s.framing ?? null,
      action: s.action ?? null,
      lens: s.camera.lens,
      depth_range: res.shots[i].depth_range,
      files: Object.fromEntries(Object.entries(res.shots[i].files).map(([k, f]) => [k, rel(f)])),
      // Each MPFB person's solved look split (neck, chest, eyes, body turn) and the engine's notes.
      poses: res.shots[i].poses ?? {},
    })),
  };
  fs.writeFileSync(path.join(outDir, 'previs.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  return manifest;
}

// Records a human sign-off on <dir>/previs.json and returns the manifest.
export function approve(dir, by) {
  const file = path.join(dir, 'previs.json');
  if (!fs.existsSync(file)) throw new Error(`no previs.json in ${dir}; run build first`);
  let manifest;
  try { manifest = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { throw new Error(`cannot read ${file}: ${e.message}`); }
  if (!isObj(manifest)) throw new Error(`${file} is not a previs manifest`);
  manifest.approved = { by, at: new Date().toISOString() };
  fs.writeFileSync(file, `${JSON.stringify(manifest, null, 2)}\n`);
  return manifest;
}

async function cli() {
  let a;
  try {
    a = parseArgs({ allowPositionals: true, options: {
      out: { type: 'string' }, blender: { type: 'string' }, profile: { type: 'string' }, 'dry-run': { type: 'boolean' }, by: { type: 'string' },
    } });
  } catch (e) { return fail(`${e.message}. ${USAGE}`); }
  const [cmd, target] = a.positionals;
  const { profile, blender } = a.values;
  const ok = ['setup', 'status'].includes(cmd) ? !target : target && (cmd === 'build' || (cmd === 'approve' && a.values.by));
  if (!ok) return fail(USAGE);
  try {
    const m = cmd === 'approve' ? approve(target, a.values.by)
      : cmd === 'setup' ? await setup({ profile, blender })
        : cmd === 'status' ? status({ profile, blender })
          : build(target, { out: a.values.out, blender, dryRun: a.values['dry-run'], profile });
    process.stdout.write(`${JSON.stringify(m, null, 2)}\n`);
  } catch (e) { fail(e.message, e.exitCode); }
}

// One line, even when a JSON.parse message quotes a multi-line snippet. Exit 1, or 3 for the pose gate.
function fail(msg, code = 1) {
  process.stderr.write(`${msg.replace(/\s*\n\s*/g, ' ')}\n`);
  process.exitCode = code;
}

// realpath: node runs a symlinked script from its real path, which is what import.meta.url holds.
if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) cli();
