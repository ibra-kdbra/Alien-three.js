import * as THREE from "three";
import RAPIER from "@dimforge/rapier3d-compat";
import { physicsManager } from "../../managers/PhysicsManager";
import {
  GROUP_CREATURE,
  GROUP_PLAYER,
  GROUP_PROP,
  GROUP_WORLD,
  interactionGroups,
} from "../../core/CollisionGroups";

/**
 * The mantle: jump at a ledge within reach and the hands find the top. The
 * astronaut hauls up and over in about a third of a second instead of
 * bumping off the face and sliding back down it.
 *
 * Three questions, asked while airborne and pushing toward something:
 *   is there a wall?      a ray ahead at chest height (and one at the soles)
 *   is there a top?       a ray down onto it from above, just past the face:
 *                         flat enough to stand on, between knee height and
 *                         as high as the hands reach
 *   does the body fit?    the capsule, placed on the top, overlaps nothing
 * Only rock, terrain and structures are ledges; a creature or loose cargo
 * on the top means there is no room.
 *
 * It needs the jump (or the jetpack): stepping off an edge and pushing back
 * toward it does not grab it again.
 */

const REACH = 2.05; // the highest top a hand finds, above the soles
const LOWEST = 0.25; // lower than this the landing does it
const FEET = 0.8; // capsule centre to soles
const WALL_REACH = 0.85; // from the centre, ahead
const MIN_UP = Math.cos(THREE.MathUtils.degToRad(42)); // a top you can stand on
const FALL_LIMIT = -9; // falling faster than this, the hands don't catch

const LEDGE = interactionGroups(GROUP_PLAYER, GROUP_WORLD);
const ROOM = interactionGroups(GROUP_PLAYER, GROUP_WORLD | GROUP_CREATURE | GROUP_PROP);

const _ray = new RAPIER.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0 });
const _o = new THREE.Vector3();
const _top = new THREE.Vector3();
const _q = new THREE.Quaternion();
const UP = new THREE.Vector3(0, 1, 0);

export interface MantleMove {
  t: number;
  dur: number;
  /** Start, the point straight above it at the final height, the end. */
  a: THREE.Vector3;
  b: THREE.Vector3;
  c: THREE.Vector3;
  /** Which way it goes over (tangent). */
  dir: THREE.Vector3;
  /** How high the top was above the soles. */
  height: number;
  /** Where it last put the body (anything else moving it ends the mantle). */
  last: THREE.Vector3;
}

export let mantle: MantleMove | null = null;

function ray(from: THREE.Vector3, dir: THREE.Vector3, len: number, body: RAPIER.RigidBody) {
  _ray.origin = { x: from.x, y: from.y, z: from.z };
  _ray.dir = { x: dir.x, y: dir.y, z: dir.z };
  return physicsManager.world?.castRayAndGetNormal(_ray, len, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, LEDGE, undefined, body) ?? null;
}

/**
 * Look for a ledge ahead (`dir`, a unit tangent) of a body centred at `pos`
 * with up `n`; start a mantle onto it if there is one. `vertical` is the
 * speed along `n`. `lowest` is the lowest top worth it: in the air a low
 * one is left to the landing, but stuck on a corner even a short haul
 * frees the body.
 */
export function tryMantle(
  pos: THREE.Vector3,
  n: THREE.Vector3,
  dir: THREE.Vector3,
  vertical: number,
  collider: RAPIER.Collider,
  body: RAPIER.RigidBody,
  lowest = LOWEST,
): boolean {
  if (vertical < FALL_LIMIT) return false;
  const w = physicsManager.world;
  if (!w) return false;

  // A wall ahead, at the chest or at the soles (hung on a corner, the top
  // can be a few centimetres above them)
  let wall = ray(_o.copy(pos).addScaledVector(n, 0.15), dir, WALL_REACH, body);
  if (!wall) wall = ray(_o.copy(pos).addScaledVector(n, 0.03 - FEET), dir, WALL_REACH, body);
  if (!wall) return false;
  const wn = wall.normal;
  if (Math.abs(wn.x * n.x + wn.y * n.y + wn.z * n.z) > 0.6) return false; // a slope, not a face
  // Moving at it, not along it: running beside a wall used to grab it
  if (-(wn.x * dir.x + wn.y * dir.y + wn.z * dir.z) < 0.6) return false;

  // The top: straight down from above the reach, just past the face
  const ahead = wall.timeOfImpact + 0.32;
  _o.copy(pos).addScaledVector(n, REACH - FEET + 0.1).addScaledVector(dir, ahead);
  _top.copy(n).negate();
  const top = ray(_o, _top, REACH + 0.1 - lowest, body);
  if (!top || top.timeOfImpact < 1e-3) return false; // nothing, or the start is inside rock
  const tn = top.normal;
  if (tn.x * n.x + tn.y * n.y + tn.z * n.z < MIN_UP) return false;
  _top.copy(_o).addScaledVector(n, -top.timeOfImpact);
  const height = REACH + 0.1 - top.timeOfImpact;
  if (height < lowest || height > REACH) return false;

  // Room for the body on it (a little further in, a little above)
  const c = _top.clone().addScaledVector(n, FEET + 0.05).addScaledVector(dir, 0.18);
  _q.setFromUnitVectors(UP, n);
  const blocked = w.intersectionWithShape(
    { x: c.x, y: c.y, z: c.z },
    { x: _q.x, y: _q.y, z: _q.z, w: _q.w },
    collider.shape,
    RAPIER.QueryFilterFlags.EXCLUDE_SENSORS,
    ROOM,
    collider,
    body,
  );
  if (blocked) return false;

  const a = pos.clone();
  const b = a.clone().addScaledVector(n, c.clone().sub(a).dot(n));
  mantle = {
    t: 0,
    dur: 0.24 + 0.14 * (height / REACH),
    a,
    b,
    c,
    dir: dir.clone(),
    height,
    last: a.clone(),
  };
  return true;
}

/** Advance the mantle; writes the body's position. False once it is over. */
export function stepMantle(dt: number, out: THREE.Vector3): boolean {
  const m = mantle;
  if (!m) return false;
  m.t = Math.min(m.dur, m.t + dt);
  const s = m.t / m.dur;
  // Up the face (eased out), then over the edge; the two overlap a little
  // so the corner is a curve
  const up = 1 - Math.pow(1 - THREE.MathUtils.clamp(s / 0.62, 0, 1), 2);
  const over = THREE.MathUtils.smoothstep(s, 0.5, 1);
  out.copy(m.a).lerp(m.b, up);
  out.addScaledVector(_o.copy(m.c).sub(m.b), over);
  m.last.copy(out);
  if (m.t >= m.dur) {
    mantle = null;
    return false;
  }
  return true;
}

/** 0–1 through the mantle, or -1 when there is none (the rig's lean). */
export function mantleProgress(): number {
  return mantle ? mantle.t / mantle.dur : -1;
}

export function cancelMantle() {
  mantle = null;
}
