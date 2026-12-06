import * as THREE from "three";
import { queries } from "../World";
import { renderer } from "../../core/Renderer";
import { inputManager } from "../../managers/InputManager";
import { audioManager } from "../../managers/AudioManager";
import { gameState } from "../../core/GameState";
import { events } from "../../utils/EventBus";
import { damageCreature, stunCreature, clearBoltsNear } from "./CreatureSystem";

/**
 * The arc cutter — Vasquez's mining tool, salvaged at the supply cache.
 * Hitscan beam with a heat budget instead of ammo: fire in bursts, vent,
 * fire again. Overheating locks the trigger, so rhythm beats spam.
 */

const FIRE_INTERVAL = 0.18; // ~5.5 shots/s held
const DAMAGE = 34; // 3 hits per storm-spawn
const RANGE = 60;
// Aim assist cone: mild forgiveness that grows with distance (~2°). The v8
// tuning halved the original values — the old cone was wide enough that
// shots visibly snapped onto enemies nowhere near the crosshair, which read
// as the gun aiming itself.
const HIT_RADIUS_BASE = 0.5;
const HIT_RADIUS_PER_M = 0.035;
const HIT_RADIUS_MAX = 1.3;
const HEAT_PER_SHOT = 12;
const COOL_RATE = 30; // per second while not firing
const OVERHEAT_LOCK_UNTIL = 35; // vent down to this before refire

// Charged shot: hold to charge, release at full to pierce every creature on
// the line. Costs a big bite of heat, so it is a choice, not a default.
const CHARGE_TIME = 0.8;
const CHARGE_DAMAGE = 90;
const CHARGE_HEAT = 45;
const CHARGE_HIT_RADIUS = 0.9;

// Pulse: a short-range shockwave that stuns, shoves and swats bolts.
const PULSE_RADIUS = 6;
const PULSE_STUN = 1.6;
const PULSE_PUSH = 4;
const PULSE_DAMAGE = 10;
const PULSE_COOLDOWN = 8;

let heat = 0;
let overheated = false;
let charge = 0;
let charging = false;
let pulseCooldown = 0;
let pulseFx: { mesh: THREE.Mesh; life: number } | null = null;
let fireCooldown = 0;
let beamLife = 0;

let beamMesh: THREE.Mesh | null = null;
let beamMat: THREE.MeshBasicMaterial | null = null;

const _origin = new THREE.Vector3();
const _dirV = new THREE.Vector3();
const _muzzle = new THREE.Vector3();
const _toTarget = new THREE.Vector3();
const _hitPoint = new THREE.Vector3();
const _mid = new THREE.Vector3();
const _target = new THREE.Vector3();
const UP = new THREE.Vector3(0, 1, 0);

function ensureBeam() {
  if (beamMesh) return;
  const geo = new THREE.CylinderGeometry(0.03, 0.05, 1, 6, 1, true);
  beamMat = new THREE.MeshBasicMaterial({
    color: 0x88ffee,
    transparent: true,
    opacity: 0,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    fog: false,
  });
  beamMesh = new THREE.Mesh(geo, beamMat);
  beamMesh.visible = false;
  renderer.scene.add(beamMesh);
}


function fire(playerUpDir: THREE.Vector3) {
  renderer.camera.getWorldPosition(_origin);
  renderer.camera.getWorldDirection(_dirV);

  // Nearest creature along the beam
  let best: (typeof queries.creatures.entities)[number] | null = null;
  let bestT = Infinity;
  for (const entity of queries.creatures) {
    if (entity.creature.state === "dying") continue;
    // Aim at the core, wherever the body carries it; big bodies are wider
    if (!entity.object3d.visible) continue; // a burrower underground
    const wide = aimPoint(entity, playerUpDir, _toTarget);
    _toTarget.sub(_origin);
    const t = _toTarget.dot(_dirV);
    if (t < 0.5 || t > RANGE) continue;
    const perpSq = _toTarget.lengthSq() - t * t;
    let allowed = Math.min(HIT_RADIUS_BASE + t * HIT_RADIUS_PER_M, HIT_RADIUS_MAX);
    allowed += wide; // physically wider, not magnetic
    if (perpSq < allowed * allowed && t < bestT) {
      best = entity;
      bestT = t;
    }
  }

  if (best) {
    _hitPoint.copy(_origin).addScaledVector(_dirV, bestT);
    damageCreature(best, DAMAGE);
    // Hit confirm: retrigger the crosshair pulse (class re-add restarts it)
    const ch = document.getElementById("crosshair");
    if (ch) {
      ch.classList.remove("hit");
      void ch.offsetWidth; // reflow so the animation restarts
      ch.classList.add("hit");
    }
  } else {
    _hitPoint.copy(_origin).addScaledVector(_dirV, RANGE);
  }

  // Beam from the cutter's emitter tip (fallback: over-the-shoulder offset)
  ensureBeam();
  const rig = queries.player.first?.object3d?.userData.rig;
  if (rig?.cutterTip) {
    rig.cutterTip.getWorldPosition(_muzzle);
  } else {
    _muzzle.set(0.4, -0.3, -0.6).applyMatrix4(renderer.camera.matrixWorld);
  }
  _mid.copy(_muzzle).add(_hitPoint).multiplyScalar(0.5);
  const len = _muzzle.distanceTo(_hitPoint);
  _target.copy(_hitPoint).sub(_muzzle).normalize();
  beamMesh!.position.copy(_mid);
  beamMesh!.quaternion.setFromUnitVectors(UP, _target);
  beamMesh!.scale.set(1, len, 1);
  beamMesh!.visible = true;
  beamLife = 1;

  audioManager.playArcFire();

  heat += HEAT_PER_SHOT;
  if (heat >= 100) {
    heat = 100;
    overheated = true;
  }
}

/** Release at full charge: one heavy beam through everything on the line. */
function fireCharged(playerUpDir: THREE.Vector3) {
  renderer.camera.getWorldPosition(_origin);
  renderer.camera.getWorldDirection(_dirV);

  let farthest = 0;
  let hits = 0;
  for (const entity of [...queries.creatures.entities]) {
    if (entity.creature.state === "dying") continue;
    if (!entity.object3d.visible) continue;
    const wide = aimPoint(entity, playerUpDir, _toTarget);
    _toTarget.sub(_origin);
    const t = _toTarget.dot(_dirV);
    if (t < 0.5 || t > RANGE) continue;
    const perpSq = _toTarget.lengthSq() - t * t;
    const allowed = CHARGE_HIT_RADIUS + wide;
    if (perpSq < allowed * allowed) {
      damageCreature(entity, CHARGE_DAMAGE);
      hits++;
      farthest = Math.max(farthest, t);
    }
  }
  _hitPoint.copy(_origin).addScaledVector(_dirV, hits ? Math.max(farthest + 2, 12) : RANGE);

  ensureBeam();
  const rig = queries.player.first?.object3d?.userData.rig;
  if (rig?.cutterTip) rig.cutterTip.getWorldPosition(_muzzle);
  else _muzzle.set(0.4, -0.3, -0.6).applyMatrix4(renderer.camera.matrixWorld);
  _mid.copy(_muzzle).add(_hitPoint).multiplyScalar(0.5);
  const len = _muzzle.distanceTo(_hitPoint);
  _target.copy(_hitPoint).sub(_muzzle).normalize();
  beamMesh!.position.copy(_mid);
  beamMesh!.quaternion.setFromUnitVectors(UP, _target);
  beamMesh!.scale.set(4, len, 4); // a thick beam reads as the heavy shot
  beamMesh!.visible = true;
  beamLife = 2.2;

  audioManager.playChargeShot();
  events.emit("tool:used", "charge");
  lastPierced = hits;
  heat = Math.min(100, heat + CHARGE_HEAT);
  if (heat >= 100) overheated = true;
  if (hits) {
    const ch = document.getElementById("crosshair");
    ch?.classList.remove("hit");
    void ch?.offsetWidth;
    ch?.classList.add("hit");
  }
}

let lastPierced = 0;

/** Stun, shove and hurt everything close; swat bolts out of the air. */
function firePulse(at: THREE.Vector3) {
  let stunned = 0;
  for (const entity of [...queries.creatures.entities]) {
    if (entity.object3d.position.distanceTo(at) > PULSE_RADIUS) continue;
    if (stunCreature(entity, PULSE_STUN, at, PULSE_PUSH)) {
      stunned++;
      damageCreature(entity, PULSE_DAMAGE);
    }
  }
  clearBoltsNear(at, PULSE_RADIUS);
  audioManager.playPulse();
  events.emit("player:fired"); // camera kick
  events.emit("tool:used", "pulse");

  // Expanding ring on the ground
  if (!pulseFx) {
    const mesh = new THREE.Mesh(
      new THREE.RingGeometry(0.85, 1, 48),
      new THREE.MeshBasicMaterial({
        color: 0x88ffee,
        transparent: true,
        opacity: 0.8,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
        fog: false,
      }),
    );
    pulseFx = { mesh, life: 0 };
  }
  const up = at.clone().normalize();
  pulseFx.mesh.position.copy(at).addScaledVector(up, -0.6);
  pulseFx.mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), up);
  pulseFx.mesh.scale.setScalar(0.5);
  pulseFx.life = 1;
  renderer.scene.add(pulseFx.mesh);
  return stunned;
}

/**
 * Where a shot connects with a creature: its core, wherever its body
 * carries it (high on a stalker or a pillar, chest-high on a brute).
 * Writes the point to `out` and returns how much wider than a skitter it is.
 */
function aimPoint(entity: { object3d: THREE.Object3D }, up: THREE.Vector3, out: THREE.Vector3): number {
  const ud = entity.object3d.userData;
  const core = ud.core as THREE.Object3D | undefined;
  if (core) {
    entity.object3d.updateMatrixWorld(true);
    core.getWorldPosition(out);
  } else out.copy(entity.object3d.position).addScaledVector(up, 0.4);
  return Math.max(0, ((ud.baseScale ?? 1) - 1) * 0.38) + (ud.extraWidth ?? 0);
}

/** Fixed tick: trigger, heat, hitscan. */
export function updateWeaponSystem(dt: number) {
  const player = queries.player.first;
  if (!player?.playerControl?.hasCutter) return;

  fireCooldown = Math.max(0, fireCooldown - dt);
  pulseCooldown = Math.max(0, pulseCooldown - dt);

  // Pulse
  if (inputManager.consumePressed("pulse") && gameState.isPlaying && pulseCooldown <= 0) {
    firePulse(player.object3d.position);
    pulseCooldown = PULSE_COOLDOWN;
  }

  // Charge: holding it takes over the trigger; releasing at full fires
  const holdingCharge = gameState.isPlaying && inputManager.getAction("charge") > 0 && !overheated;
  if (holdingCharge) {
    charging = true;
    charge = Math.min(1, charge + dt / CHARGE_TIME);
    return;
  }
  if (charging) {
    charging = false;
    if (charge >= 1 && gameState.isPlaying) {
      fireCharged(player.object3d.position.clone().normalize());
      events.emit("player:fired");
    }
    charge = 0;
  }

  const wantsFire =
    gameState.isPlaying && inputManager.getAction("fire") > 0 && !overheated;

  if (wantsFire && fireCooldown <= 0) {
    const upDir = player.object3d.position.clone().normalize();
    fire(upDir);
    fireCooldown = FIRE_INTERVAL;
    events.emit("player:fired"); // camera kick (render side)
  } else if (!wantsFire || overheated) {
    heat = Math.max(0, heat - COOL_RATE * dt);
    if (overheated && heat <= OVERHEAT_LOCK_UNTIL) overheated = false;
  }

}

/** Test-only: set the heat (and the lock) to capture the reticle states. */
export function debugSetHeat(value: number, lock = false) {
  heat = Math.max(0, Math.min(100, value));
  overheated = lock;
}

/** The cutter for the reticle: heat, lock, charge 0–1, pulse cooldown left. */
export function cutterState(): {
  heat: number;
  overheated: boolean;
  charge: number;
  pulseCooldown: number;
  pulseCooldownTotal: number;
} {
  return { heat, overheated, charge: charging ? charge : 0, pulseCooldown, pulseCooldownTotal: PULSE_COOLDOWN };
}

/** Test-only: fire a full-charge shot along the camera, return how many it hit. */
export function debugFireCharged(): number {
  const p = queries.player.first;
  if (!p?.object3d) return 0;
  fireCharged(p.object3d.position.clone().normalize());
  return lastPierced;
}

/** Test-only: pulse right now, ignoring the cooldown; returns how many it stunned. */
export function debugPulse(): number {
  const p = queries.player.first;
  if (!p?.object3d) return 0;
  pulseCooldown = PULSE_COOLDOWN;
  return firePulse(p.object3d.position);
}

/** Test/debug snapshot of the heat state. */
export function weaponDebug() {
  return {
    heat,
    overheated,
    fire: inputManager.getAction("fire"),
    locked: inputManager.pointerLocked,
    playing: gameState.isPlaying,
    hasCutter: !!queries.player.first?.playerControl?.hasCutter,
  };
}

/** Render tick: beam flash decay. */
export function updateWeaponVisuals(delta: number) {
  if (pulseFx && pulseFx.life > 0) {
    pulseFx.life = Math.max(0, pulseFx.life - delta / 0.45);
    const p = 1 - pulseFx.life;
    pulseFx.mesh.scale.setScalar(0.5 + p * (PULSE_RADIUS - 0.5));
    (pulseFx.mesh.material as THREE.MeshBasicMaterial).opacity = 0.8 * pulseFx.life;
    if (pulseFx.life <= 0) renderer.scene.remove(pulseFx.mesh);
  }
  if (!beamMesh || !beamMat) return;
  if (beamLife > 0) {
    beamLife = Math.max(0, beamLife - delta / 0.09);
    beamMat.opacity = Math.min(1, beamLife) * 0.9;
    if (beamLife <= 0) {
      beamMesh.visible = false;
      beamMesh.scale.x = beamMesh.scale.z = 1;
    }
  }
}
