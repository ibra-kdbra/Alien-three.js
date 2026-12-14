import * as THREE from "three";

/**
 * The Warden's inhale (its last phase): while `on`, the player is drawn
 * along the ground toward `center`, hardest close in and half as hard at
 * the edge of its reach, until they are a body length away. Set by the
 * creature system each tick, read by the character controller like a gust
 * of wind.
 */
export const wardenPull = { on: false, center: new THREE.Vector3(), speed: 3.2, reach: 20, stopAt: 3.5 };

const _up = new THREE.Vector3();

/** The pull at `pos` (m/s along the ground), or null if there is none. */
export function wardenPullAt(pos: THREE.Vector3, out: THREE.Vector3): THREE.Vector3 | null {
  if (!wardenPull.on) return null;
  const d = pos.distanceTo(wardenPull.center);
  if (d > wardenPull.reach || d < wardenPull.stopAt) return null;
  _up.copy(pos).normalize();
  out.copy(wardenPull.center).sub(pos).projectOnPlane(_up);
  if (out.lengthSq() < 1e-6) return null;
  // Strongest close in, half as strong at the edge of its reach
  return out.normalize().multiplyScalar(wardenPull.speed * (1 - 0.5 * (d / wardenPull.reach)));
}
