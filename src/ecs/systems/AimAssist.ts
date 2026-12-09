import * as THREE from "three";
import RAPIER from "@dimforge/rapier3d-compat";
import { queries } from "../World";
import { physicsManager } from "../../managers/PhysicsManager";
import { interactionGroups, GROUP_WORLD } from "../../core/CollisionGroups";

/**
 * Aim assist for the stick (a mouse needs none and gets none):
 *
 *   friction  the look slows while the crosshair is on or near a creature,
 *             so a thumb can stop on a target instead of sliding past it
 *   pull      while the player is moving or turning, the view drifts toward
 *             the target nearest the crosshair, a few degrees a second at
 *             most: it follows a strafing skitter, it never snaps, and with
 *             the sticks at rest it does nothing at all
 *
 * Only what is in the open counts: with rock in between there is no help.
 * The size of the help zone is in metres around the creature's core, so a
 * brute is easier to stay on than a mite, as it should be.
 */

const RANGE = 45;
const FRICTION_ZONE = 1.5; // × the target's radius
const PULL_ZONE = 3; // × the target's radius
const MIN_RADIUS_ANGLE = THREE.MathUtils.degToRad(1.6); // far targets stay catchable
const SLOWEST = 0.42; // look speed with the crosshair dead on
const PULL_RATE = 3; // rad/s per rad of error...
const PULL_MAX = 0.32; // ...capped (about 18°/s)

const _cam = new THREE.Vector3();
const _fwd = new THREE.Vector3();
const _core = new THREE.Vector3();
const _v = new THREE.Vector3();
const _n = new THREE.Vector3();
const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _best = new THREE.Vector3();
const _c = new THREE.Vector3();
const _ray = new RAPIER.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0 });
const ROCK = interactionGroups(GROUP_WORLD, GROUP_WORLD);

export const assistState = { slow: 1, yaw: 0, pitch: 0, target: false };

/** Project onto the plane at the player and normalise. */
function flat(v: THREE.Vector3, n: THREE.Vector3, out: THREE.Vector3) {
  return out.copy(v).addScaledVector(n, -v.dot(n)).normalize();
}

/**
 * How much to slow the stick (0–1 multiplier) and how fast to turn the view
 * toward a target (yaw and pitch, rad/s, in the camera's own convention).
 * `engaged` is whether the player is moving or turning (the pull needs it);
 * `lookYaw`/`lookPitch` are which way the stick is turning the view: the
 * pull never works against it, or leaving a target would feel like glue.
 */
export function computeAimAssist(
  camera: THREE.Camera,
  playerPos: THREE.Vector3,
  engaged: boolean,
  lookYaw = 0,
  lookPitch = 0,
) {
  assistState.slow = 1;
  assistState.yaw = 0;
  assistState.pitch = 0;
  assistState.target = false;

  camera.getWorldPosition(_cam);
  camera.getWorldDirection(_fwd);
  let bestScore = Infinity;
  let bestRatio = 0;
  for (const e of queries.creatures) {
    const c = e.creature;
    if (!c || c.state === "dying" || c.state === "burrow" || c.state === "tunnel" || !e.object3d.visible) continue;
    const ud = e.object3d.userData;
    const core = ud.core as THREE.Object3D | undefined;
    if (core) core.getWorldPosition(_core);
    else _core.copy(e.object3d.position).addScaledVector(_n.copy(e.object3d.position).normalize(), 0.4);
    _v.copy(_core).sub(_cam);
    const t = _v.dot(_fwd);
    if (t < 1.5 || t > RANGE) continue;
    const off = Math.sqrt(Math.max(0, _v.lengthSq() - t * t));
    const radius = Math.max(0.55 + ((ud.baseScale ?? 1) - 1) * 0.5 + (ud.extraWidth ?? 0), t * Math.tan(MIN_RADIUS_ANGLE));
    const ratio = off / radius;
    if (ratio > PULL_ZONE || ratio >= bestScore) continue;
    bestScore = ratio;
    bestRatio = ratio;
    _best.copy(_core);
  }
  if (bestScore === Infinity) return assistState;

  // In the open? (a ray to the core that meets rock first doesn't count)
  _v.copy(_best).sub(_cam);
  const dist = _v.length();
  _ray.origin = { x: _cam.x, y: _cam.y, z: _cam.z };
  _ray.dir = { x: _v.x / dist, y: _v.y / dist, z: _v.z / dist };
  const rock = physicsManager.world?.castRay(_ray, dist - 0.6, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, ROCK);
  if (rock) return assistState;

  assistState.target = true;
  if (bestRatio < FRICTION_ZONE) {
    const k = 1 - bestRatio / FRICTION_ZONE; // 1 dead on, 0 at the edge
    assistState.slow = 1 - (1 - SLOWEST) * k;
  }
  if (!engaged) return assistState;

  // Yaw: around the local up at the player; pitch: elevation from it
  _n.copy(playerPos).normalize();
  flat(_fwd, _n, _a);
  flat(_v, _n, _b);
  const yawErr = Math.atan2(_c.crossVectors(_a, _b).dot(_n), _a.dot(_b));
  const elT = Math.asin(THREE.MathUtils.clamp(_v.dot(_n) / dist, -1, 1));
  const elF = Math.asin(THREE.MathUtils.clamp(_fwd.dot(_n), -1, 1));
  const strength = 1 - Math.min(1, bestRatio / PULL_ZONE);
  const rate = (err: number) => THREE.MathUtils.clamp(err * PULL_RATE, -PULL_MAX, PULL_MAX) * strength;
  assistState.yaw = lookYaw * yawErr < 0 ? 0 : rate(yawErr);
  assistState.pitch = lookPitch * (elT - elF) < 0 ? 0 : rate(elT - elF);
  return assistState;
}
