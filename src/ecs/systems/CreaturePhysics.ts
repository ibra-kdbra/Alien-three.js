import * as THREE from "three";
import RAPIER from "@dimforge/rapier3d-compat";
import { physicsManager } from "../../managers/PhysicsManager";
import { queries } from "../World";
import type { Entity } from "../components";
import { getPlanetHeight } from "../factories/PlanetFactory";
import { shelfLift } from "../factories/SiteFactory";
import {
  GROUP_CREATURE,
  GROUP_DEBRIS,
  GROUP_HITBOX,
  GROUP_PLAYER,
  GROUP_PROP,
  GROUP_WORLD,
  interactionGroups,
} from "../../core/CollisionGroups";
import { PLANET_RADIUS } from "../../core/Constants";

/**
 * Creatures in the physical world.
 *
 * Their movement stays analytic (a direction on the sphere, cheap enough
 * for a full wave), but it now answers to the same world the player does:
 *
 *  - every creature has a kinematic collider shaped to its body, so shots
 *    hit what you see (not a sphere around its core), the player can't walk
 *    through one, and nothing passes through the player;
 *  - they stand on what is actually under them (a ray down onto the
 *    terrain mesh, the landing pad, a rock), not on a height formula that
 *    ignored everything built on the ground;
 *  - a step up taller than they can climb is a wall: they slide along it
 *    instead of wading through boulders, the dropship and the pad;
 *  - they keep their distance from each other and from the player.
 */

type Kind = NonNullable<Entity["creature"]>["kind"];

/** Capsule per kind in body units: radius, half-length of the straight part, centre height. */
const SHAPES: Record<Kind, { r: number; h: number; y: number }> = {
  skitter: { r: 0.5, h: 0.1, y: 0.55 },
  spitter: { r: 0.45, h: 0.5, y: 0.95 },
  brute: { r: 0.6, h: 0.2, y: 0.75 },
  warden: { r: 0.6, h: 0.2, y: 0.75 },
  stalker: { r: 0.35, h: 0.75, y: 1.1 },
  burrower: { r: 0.85, h: 0, y: 0.45 },
  mite: { r: 0.65, h: 0, y: 0.45 },
  pillar: { r: 0.6, h: 1.5, y: 2.1 },
};

const BLOCKS = new Set<Kind>(["brute", "warden", "pillar"]);

/** How tall a step each kind walks up (metres); anything taller is a wall. */
function maxStep(kind: Kind, scale: number): number {
  if (kind === "mite") return 0.5;
  return 0.65 * Math.max(1, scale * 0.8);
}

interface Body {
  body: RAPIER.RigidBody;
  collider: RAPIER.Collider;
  radius: number; // world metres, footprint
}
const bodies = new Map<Entity, Body>();
const byCollider = new Map<number, Entity>();

/** Shots, ground probes: what each query may see. */
// The player's beam: the world and every creature hitbox
export const SHOT_GROUPS = interactionGroups(GROUP_PLAYER, GROUP_WORLD | GROUP_CREATURE | GROUP_HITBOX | GROUP_PROP);
// Feet on the ground: static world only (creatures and debris are not floor)
const GROUND_GROUPS = interactionGroups(GROUP_WORLD, GROUP_WORLD);

function scaleOf(e: Entity): number {
  return (e.object3d?.userData.baseScale as number | undefined) ?? 1;
}

function attach(e: Entity) {
  const c = e.creature;
  if (!c || !e.object3d || bodies.has(e) || !physicsManager.world) return;
  const s = SHAPES[c.kind];
  const k = scaleOf(e);
  const p = e.object3d.position;
  const q = e.object3d.quaternion;
  const body = physicsManager.world.createRigidBody(
    RAPIER.RigidBodyDesc.kinematicPositionBased()
      .setTranslation(p.x, p.y, p.z)
      .setRotation({ x: q.x, y: q.y, z: q.z, w: q.w }),
  );
  const desc = (s.h > 0 ? RAPIER.ColliderDesc.capsule(s.h * k, s.r * k) : RAPIER.ColliderDesc.ball(s.r * k))
    .setTranslation(0, s.y * k, 0)
    // Only the big ones are walls to the player (a brute, the Warden, its
    // pillars). The rest can be shot but never shove: a skitter's lunge
    // used to push a player standing at a console metres off it. They are
    // kept out of the player's space by settleCreatures instead.
    .setCollisionGroups(interactionGroups(BLOCKS.has(c.kind) ? GROUP_CREATURE : GROUP_HITBOX, GROUP_PLAYER | GROUP_DEBRIS | GROUP_PROP));
  const collider = physicsManager.world.createCollider(desc, body);
  bodies.set(e, { body, collider, radius: s.r * k });
  byCollider.set(collider.handle, e);
}

function detach(e: Entity) {
  const b = bodies.get(e);
  if (!b) return;
  byCollider.delete(b.collider.handle);
  physicsManager.world?.removeRigidBody(b.body);
  bodies.delete(e);
}

queries.creatures.onEntityAdded.subscribe(attach);
queries.creatures.onEntityRemoved.subscribe(detach);

/** The creature a collider belongs to, if any. */
export function creatureOf(collider: RAPIER.Collider | null | undefined): Entity | null {
  return collider ? byCollider.get(collider.handle) ?? null : null;
}

/** A creature's footprint radius (for spacing and contact). */
export function footprint(e: Entity): number {
  return bodies.get(e)?.radius ?? 0.5 * scaleOf(e);
}

const _ray = new RAPIER.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0 });
const PROBE_ABOVE = 4;

/**
 * Radius of whatever the ground is at a unit direction: the first static
 * surface under a point a few metres up (terrain mesh, pad, rock, deck).
 */
export function groundRadius(dir: THREE.Vector3): number {
  const g = getPlanetHeight(dir, PLANET_RADIUS);
  const base = g + shelfLift(dir, g);
  const w = physicsManager.world;
  if (!w) return base;
  const top = base + PROBE_ABOVE;
  _ray.origin = { x: dir.x * top, y: dir.y * top, z: dir.z * top };
  _ray.dir = { x: -dir.x, y: -dir.y, z: -dir.z };
  const player = queries.player.first?.rigidBody;
  const hit = w.castRay(_ray, PROBE_ABOVE + 2, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, GROUND_GROUPS, undefined, player);
  return hit ? top - hit.timeOfImpact : base;
}

const _axis = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _cand = new THREE.Vector3();
const _toGoal = new THREE.Vector3();
const _heading = new THREE.Vector3();
// Headings to try when the straight line is blocked: the side it is
// already going round first, then wider, then the other way
const DETOURS = [0, 0.7, 1.4, 2.1, -0.7, -1.4, -2.1];

/**
 * Walk `dir` (unit, in place) up to `metres` along the surface toward
 * `goal`, stopping `stopMetres` short. When the straight step climbs more
 * than the creature can, try headings to either side (it slides along the
 * rock); when every one is blocked it stays put. `side` (±1) picks which
 * way it prefers to go round. Returns the ground radius where it ends up.
 */
export function walkToward(
  e: Entity,
  dir: THREE.Vector3,
  goal: THREE.Vector3,
  metres: number,
  stopMetres = 0.4,
  preferSide = 1,
): number {
  // Round an obstacle the way it started going (no dithering at a wall)
  const side = (e.object3d?.userData.detour as number | undefined) || preferSide;
  const here = groundRadius(dir);
  const total = dir.angleTo(goal) * PLANET_RADIUS;
  const step = Math.min(metres, total - stopMetres);
  if (step <= 1e-4) return here;
  _toGoal.copy(goal).sub(dir).projectOnPlane(dir);
  if (_toGoal.lengthSq() < 1e-12) return here;
  _toGoal.normalize();
  const climb = maxStep(e.creature!.kind, scaleOf(e));
  for (const turn of DETOURS) {
    _heading.copy(_toGoal).applyAxisAngle(dir, turn * side);
    _axis.crossVectors(dir, _heading).normalize();
    _q.setFromAxisAngle(_axis, step / PLANET_RADIUS);
    _cand.copy(dir).applyQuaternion(_q);
    const there = groundRadius(_cand);
    // A shelf's columns are climbable (the station's creatures come up
    // them): on the ramp around a shelf no step is too tall
    if (there - here <= climb || onShelfRamp(_cand)) {
      dir.copy(_cand);
      if (e.object3d) e.object3d.userData.detour = turn === 0 ? 0 : Math.sign(turn * side);
      return there;
    }
  }
  return here;
}

function onShelfRamp(dir: THREE.Vector3): boolean {
  return shelfLift(dir, getPlanetHeight(dir, PLANET_RADIUS)) > 0.01;
}

/** Move `dir` (unit) by a straight 3D step, unless that climbs a wall. */
export function lungeStep(e: Entity, pos: THREE.Vector3, delta: THREE.Vector3): boolean {
  const here = groundRadius(_cand.copy(pos).normalize());
  _cand.copy(pos).add(delta).normalize();
  const there = groundRadius(_cand);
  if (there - here > maxStep(e.creature!.kind, scaleOf(e)) * 1.5 && !onShelfRamp(_cand)) return false;
  pos.add(delta);
  return true;
}

const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _n = new THREE.Vector3();
const PLAYER_RADIUS = 0.4;

function solid(e: Entity): boolean {
  const c = e.creature;
  if (!c || !e.object3d?.visible) return false;
  // A brute in the air is not a wall: its body coming down on the player
  // used to shove them out of it at a hundred metres a second
  if (c.leap && c.state === "lunge") return false;
  return c.state !== "dying" && c.state !== "burrow" && c.state !== "tunnel";
}

/**
 * After the creatures have moved: push overlapping creatures apart and
 * out of the player, then put each body where its creature now stands.
 * `place` re-seats a creature on the ground after it was pushed.
 */
const _player = new THREE.Vector3();

export function settleCreatures(playerPos: THREE.Vector3 | null, place: (e: Entity) => void) {
  const list = queries.creatures.entities;
  // The body, not the drawn (interpolated) position: that lags a tick
  const body = queries.player.first?.rigidBody;
  if (playerPos && body) {
    const t = body.translation();
    playerPos = _player.set(t.x, t.y, t.z);
  }
  for (let i = 0; i < list.length; i++) {
    const a = list[i];
    if (!solid(a)) continue;
    const ra = footprint(a);
    const heavyA = a.creature!.kind === "brute" || a.creature!.kind === "warden" || a.creature!.kind === "pillar";
    let moved = false;
    // Never inside the player (the player's capsule is solid to them)
    if (playerPos && a.creature!.kind !== "mite") {
      _n.copy(a.object3d!.position).normalize();
      _a.copy(a.object3d!.position).sub(playerPos).projectOnPlane(_n);
      const d = _a.length();
      const min = ra + PLAYER_RADIUS;
      if (d < min && d > 1e-4) {
        a.object3d!.position.addScaledVector(_a, (min - d) / d);
        moved = true;
      }
    }
    for (let j = i + 1; j < list.length; j++) {
      const b = list[j];
      if (!solid(b)) continue;
      const rb = footprint(b);
      _n.copy(a.object3d!.position).normalize();
      _b.copy(b.object3d!.position).sub(a.object3d!.position).projectOnPlane(_n);
      const d = _b.length();
      const min = (ra + rb) * 0.9;
      if (d >= min || d < 1e-4) continue;
      const heavyB = b.creature!.kind === "brute" || b.creature!.kind === "warden" || b.creature!.kind === "pillar";
      // The big ones shoulder the small ones aside and are not moved
      const shareA = heavyA && !heavyB ? 0 : heavyB && !heavyA ? 1 : 0.5;
      const push = (min - d) / d;
      if (shareA > 0) {
        a.object3d!.position.addScaledVector(_b, -push * shareA);
        moved = true;
      }
      if (shareA < 1) {
        b.object3d!.position.addScaledVector(_b, push * (1 - shareA));
        place(b);
      }
    }
    if (moved) place(a);
  }

  // Bodies follow the creatures (they take effect at this tick's step)
  for (const [e, b] of bodies) {
    const on = solid(e);
    if (b.body.isEnabled() !== on) b.body.setEnabled(on);
    if (!on) continue;
    const p = e.object3d!.position;
    const q = e.object3d!.quaternion;
    b.body.setNextKinematicTranslation({ x: p.x, y: p.y, z: p.z });
    b.body.setNextKinematicRotation({ x: q.x, y: q.y, z: q.z, w: q.w });
  }
}

const _seg = new RAPIER.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0 });
/** Does the segment from→to pass through static world geometry? (bolts) */
export function segmentHitsWorld(from: THREE.Vector3, to: THREE.Vector3): boolean {
  const w = physicsManager.world;
  if (!w) return false;
  _a.copy(to).sub(from);
  const len = _a.length();
  if (len < 1e-5) return false;
  _a.divideScalar(len);
  _seg.origin = { x: from.x, y: from.y, z: from.z };
  _seg.dir = { x: _a.x, y: _a.y, z: _a.z };
  const player = queries.player.first?.rigidBody;
  return !!w.castRay(_seg, len, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, GROUND_GROUPS, undefined, player);
}
