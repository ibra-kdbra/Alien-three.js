import * as THREE from "three";
import { queries } from "../World";
import { renderer } from "../../core/Renderer";
import { inputManager } from "../../managers/InputManager";
import { audioManager } from "../../managers/AudioManager";
import { gameState } from "../../core/GameState";
import { gameSettings } from "../../core/GameSettings";
import { events } from "../../utils/EventBus";
import { damageCreature, stunCreature, clearBoltsNear, interruptCreature } from "./CreatureSystem";
import { hitStop } from "../../core/TimeScale";
import RAPIER from "@dimforge/rapier3d-compat";
import { physicsManager } from "../../managers/PhysicsManager";
import { creatureOf, SHOT_GROUPS } from "./CreaturePhysics";
import { spawnImpact } from "./ParticleSystem";
import { playerRolling } from "./Dodge";
import { knockProp, shoveProps } from "./PropSystem";
import type { Entity } from "../components";
import { GROUP_PLAYER, GROUP_WORLD } from "../../core/CollisionGroups";

/**
 * The arc cutter — Vasquez's mining tool, salvaged at the supply cache.
 * Hitscan beam with a heat budget instead of ammo: fire in bursts, vent,
 * fire again. Overheating locks the trigger, so rhythm beats spam.
 */

const FIRE_INTERVAL = 0.16; // ~6 shots/s held
const DAMAGE = 34; // 3 hits per storm-spawn
const RANGE = 70;
// The beam is a thin ball swept down the crosshair ray, hitting creature
// bodies and the world (rock, terrain, structures stop it). A stick gets a
// fatter beam: thumbs can't flick onto a small target like a mouse.
const BEAM_RADIUS = 0.12;
const PAD_BEAM_RADIUS = 0.35;
// Heat: holding the trigger used to lock the cutter for ~65% of a fight
// (12 heat a shot, no cooling while firing, a long vent). Now it sheds heat
// all the time and much faster once you ease off: about five seconds of
// sustained fire before a short vent, and short bursts never lock.
const HEAT_PER_SHOT = 7;
const COOL_FIRING = 16; // per second, even while firing
const COOL_IDLE = 48; // per second after a short pause
const COOL_DELAY = 0.25;
const OVERHEAT_LOCK_UNTIL = 40; // vent down to this before refire

// Charged shot: hold to charge, release at full to pierce every creature on
// the line. Costs a big bite of heat, so it is a choice, not a default. It
// has its own job: it kills the small ones outright, breaks any wind-up it
// hits (a brute's slam never comes), and hits double on a creature the
// pulse has dazed: pulse, then charge.
const CHARGE_TIME = 0.8;
const CHARGE_DAMAGE = 120;
const CHARGE_HEAT = 45;
const CHARGE_BEAM_RADIUS = 0.3;

// Pulse: a short-range shockwave that stuns, shoves and swats bolts.
const PULSE_RADIUS = 6;
const SHOT_KNOCK = 28; // N·s a bolt of the cutter hands to loose cargo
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
let sinceShot = 9;
/**
 * A roll timed through an attack vents the cutter at once and overcharges
 * it for a moment: shots hit half as hard again (a skitter in two) and the
 * beam runs thicker. The roll becomes a way in, not only a way out.
 */
const OVERCHARGE_TIME = 2;
const OVERCHARGE_MULT = 1.5;
let overcharge = 0;
events.on("player:evaded", () => {
  heat = 0;
  overheated = false;
  overcharge = OVERCHARGE_TIME;
});
events.on("game:start", () => (overcharge = 0));
let queuedTap = false;

let beamMesh: THREE.Mesh | null = null;
let beamMat: THREE.MeshBasicMaterial | null = null;

// One light for every flash the cutter makes (a shot, the charged beam, the
// pulse). It is in the scene from the start, dark, so the shaders that see
// it are compiled behind the title and the first shot doesn't hitch.
const flashLight = new THREE.PointLight(0x88ffee, 0, 10, 2);
flashLight.castShadow = false;
renderer.scene.add(flashLight);
let flashLife = 0;
let flashPeak = 0;
let flashTime = 0.08;

function flash(at: THREE.Vector3, peak: number, color: number, time: number) {
  flashLight.position.copy(at);
  flashLight.color.setHex(color);
  // Six shots a second is a strobe: reduced motion keeps it to a glow
  flashPeak = gameSettings.reduceMotion ? peak * 0.3 : peak;
  flashLife = 1;
  flashTime = time;
}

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


const IDENT = { x: 0, y: 0, z: 0, w: 1 };
/**
 * The weak point: a spitter's (or a pillar's) core while it flares to fire.
 * A beam into the flare does double and breaks the shot; at other times
 * the throat is just crystal. Reading the tell becomes a way to attack as
 * well as a cue to move.
 */
const CORE_MULT = 2;
/** Slack beyond the core and the beam (m): the flare is bigger than its mesh. */
const CORE_SLACK = 0.08;
const _core = new THREE.Vector3();
const _toCore = new THREE.Vector3();
const _coreScale = new THREE.Vector3();
/** Flared cores hit this run (tests and the hints). */
export let coreHits = 0;

const _ball = new RAPIER.Ball(BEAM_RADIUS);
const _padBall = new RAPIER.Ball(PAD_BEAM_RADIUS);
const _chargeBall = new RAPIER.Ball(CHARGE_BEAM_RADIUS);
const _head = new THREE.Vector3();
const _back = new THREE.Vector3();
const _ray = new RAPIER.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0 });

/**
 * The aim ray, from the camera through the crosshair. It starts level with
 * the player, so nothing between the lens and the character can eat a shot.
 */
function aimRay() {
  renderer.camera.getWorldPosition(_origin);
  renderer.camera.getWorldDirection(_dirV);
  const p = queries.player.first?.object3d?.position;
  if (p) {
    _head.copy(p).addScaledVector(_toTarget.copy(p).normalize(), 1.4);
    const skip = _head.sub(_origin).dot(_dirV) - 0.8;
    if (skip > 0) _origin.addScaledVector(_dirV, skip);
  }
}

/** What a beam swept down the aim ray hits first: a creature, the world, or nothing. */
function traceShot(ball: RAPIER.Ball): { creature: Entity | null; dist: number; world: boolean; collider?: RAPIER.Collider } {
  const w = physicsManager.world;
  const body = queries.player.first?.rigidBody;
  const hit = w?.castShape(
    _origin, IDENT, _dirV, ball, 0, RANGE, true,
    RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, SHOT_GROUPS, undefined, body,
  );
  if (!hit) return { creature: null, dist: RANGE, world: false };
  const creature = creatureOf(hit.collider);
  return { creature, dist: hit.time_of_impact, world: !creature, collider: hit.collider };
}

/** Whether the aim line passes through `e`'s core while it flares to fire. */
function flaringCoreHit(e: Entity, beam: number): boolean {
  const c = e.creature;
  const core = e.object3d?.userData.core as THREE.Object3D | undefined;
  if (!c || !core || c.state !== "windup" || (c.kind !== "spitter" && c.kind !== "pillar")) return false;
  core.getWorldPosition(_core);
  _toCore.copy(_core).sub(_origin);
  const along = _toCore.dot(_dirV);
  if (along < 0) return false;
  const off = _toCore.addScaledVector(_dirV, -along).length();
  return off < 0.22 * core.getWorldScale(_coreScale).x + beam + CORE_SLACK;
}

/** The flare cracks: the shot it was gathering never comes. */
function coreBroken(e: Entity, killed: boolean) {
  coreHits++;
  if (!killed) interruptCreature(e);
  spawnImpact(_hitPoint, _back.copy(_dirV).negate(), 0xff5fb8, 26, 9);
  audioManager.playCoreCrack(_hitPoint);
  hitStop(0.05);
  const ch = document.getElementById("crosshair");
  if (ch) {
    ch.classList.remove("hit", "kill", "crit");
    void ch.offsetWidth;
    ch.classList.add("crit");
  }
  events.emit("creature:corehit", e.creature?.kind ?? "spitter");
}

/** Sparks, sound and the crosshair for a beam landing at _hitPoint. */
function impact(creature: Entity | null, world: boolean, killed: boolean) {
  _back.copy(_dirV).negate();
  if (creature) {
    const color = (creature.object3d?.userData.emissive as number | undefined) ?? 0xcc66ff;
    spawnImpact(_hitPoint, _back, color, killed ? 22 : 10, killed ? 8 : 6);
    audioManager.playShotImpact("crystal", killed, _hitPoint);
    const ch = document.getElementById("crosshair");
    if (ch) {
      ch.classList.remove("hit", "kill");
      void ch.offsetWidth; // reflow so the animation restarts
      ch.classList.add(killed ? "kill" : "hit");
    }
  } else if (world) {
    spawnImpact(_hitPoint, _back, 0xffa860, 6, 4.5);
    audioManager.playShotImpact("rock", false, _hitPoint);
  }
}

function drawBeam(thick: number, life: number) {
  ensureBeam();
  const rig = queries.player.first?.object3d?.userData.rig;
  if (rig?.cutterTip) rig.cutterTip.getWorldPosition(_muzzle);
  else _muzzle.set(0.4, -0.3, -0.6).applyMatrix4(renderer.camera.matrixWorld);
  _mid.copy(_muzzle).add(_hitPoint).multiplyScalar(0.5);
  const len = _muzzle.distanceTo(_hitPoint);
  _target.copy(_hitPoint).sub(_muzzle).normalize();
  beamMesh!.position.copy(_mid);
  beamMesh!.quaternion.setFromUnitVectors(UP, _target);
  beamMesh!.scale.set(thick, len, thick);
  beamMesh!.visible = true;
  beamLife = life;
  // The muzzle lights up what is around it, the heavy beam more
  _mid.copy(_target).multiplyScalar(0.4).add(_muzzle);
  flash(_mid, thick > 1 ? 46 : 16, 0x88ffee, thick > 1 ? 0.16 : 0.07);
}

/** The cutter locked hot: it spits sparks and hisses. */
function onOverheat() {
  audioManager.playVent();
  const tip = queries.player.first?.object3d?.userData.rig?.cutterTip as THREE.Object3D | undefined;
  if (!tip) return;
  tip.getWorldPosition(_mid);
  spawnImpact(_mid, _back.copy(_mid).normalize(), 0xff8a3a, 14, 2.6);
}

/** Test-only: trace a shot down the crosshair without firing it. */
export function debugTrace() {
  aimRay();
  const w = physicsManager.world;
  const body = queries.player.first?.rigidBody;
  const hit = w?.castShape(
    _origin, IDENT, _dirV, _ball, 0, RANGE, true,
    RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, SHOT_GROUPS, undefined, body,
  );
  return {
    origin: { x: _origin.x, y: _origin.y, z: _origin.z },
    toi: hit?.time_of_impact ?? null,
    creature: hit ? !!creatureOf(hit.collider) : null,
    shape: hit?.collider.shape.type ?? null,
    bodyType: hit?.collider.parent()?.bodyType() ?? null,
    groups: hit?.collider.collisionGroups() ?? null,
    w1: hit ? hit.witness1 : null,
  };
}

/** What shots have hit this run (tests and the debug overlay). */
export const shotStats = { creature: 0, world: 0, miss: 0 };

function fire() {
  aimRay();
  shoot(inputManager.lastDevice === "gamepad");
}

/** One cutter shot down the aim ray (_origin, _dirV). */
function shoot(pad: boolean) {
  const { creature, dist, world, collider } = traceShot(pad ? _padBall : _ball);
  shotStats[creature ? "creature" : world ? "world" : "miss"]++;
  _hitPoint.copy(_origin).addScaledVector(_dirV, dist);
  if (!creature && collider) knockProp(collider, _dirV, _hitPoint, SHOT_KNOCK);
  let killed = false;
  let weak = false;
  if (creature) {
    weak = flaringCoreHit(creature, pad ? PAD_BEAM_RADIUS : BEAM_RADIUS);
    if (weak) (creature.object3d!.userData.core as THREE.Object3D).getWorldPosition(_hitPoint);
    const hot = overcharge > 0 ? OVERCHARGE_MULT : 1;
    killed = damageCreature(creature, (weak ? DAMAGE * CORE_MULT : DAMAGE) * hot, false, _dirV);
  }
  impact(creature, world, killed);
  if (creature && weak) coreBroken(creature, killed);
  drawBeam(overcharge > 0 ? 1.6 : 1, 1);

  audioManager.playArcFire(heat / 100);
  heat += HEAT_PER_SHOT;
  sinceShot = 0;
  if (heat >= 100) {
    heat = 100;
    overheated = true;
    onOverheat();
  }
}

/** Release at full charge: one heavy beam through every creature on the line, stopped by rock. */
function fireCharged() {
  aimRay();
  const w = physicsManager.world;
  const body = queries.player.first?.rigidBody;
  // Where the world stops it
  const wall = w?.castShape(
    _origin, IDENT, _dirV, _chargeBall, 0, RANGE, true,
    RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, interactionGroupsWorld, undefined, body,
  );
  const stop = wall ? wall.time_of_impact : RANGE;
  // Every creature before that point
  const struck = new Set<Entity>();
  _ray.origin = { x: _origin.x, y: _origin.y, z: _origin.z };
  _ray.dir = { x: _dirV.x, y: _dirV.y, z: _dirV.z };
  w?.intersectionsWithRay(_ray, stop, true, (h) => {
    const e = creatureOf(h.collider);
    if (e) struck.add(e);
    return true;
  }, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, SHOT_GROUPS, undefined, body);
  // ...and the ones the thick beam grazes
  for (const e of queries.creatures) {
    if (struck.has(e) || e.creature.state === "dying" || !e.object3d.visible) continue;
    const wide = aimPoint(e as { object3d: THREE.Object3D }, e.object3d.position.clone().normalize(), _toTarget);
    _toTarget.sub(_origin);
    const t = _toTarget.dot(_dirV);
    if (t < 0.5 || t > stop) continue;
    const allowed = 0.6 + CHARGE_BEAM_RADIUS + wide;
    if (_toTarget.lengthSq() - t * t < allowed * allowed) struck.add(e);
  }
  let hits = 0;
  for (const e of struck) {
    const c = e.creature!;
    const dazed = c.state === "stunned" || c.state === "exposed";
    const killed = damageCreature(e, CHARGE_DAMAGE * (dazed ? 2 : 1), false, _dirV);
    if (!killed) interruptCreature(e);
    hits++;
    aimPoint(e as { object3d: THREE.Object3D }, e.object3d!.position.clone().normalize(), _hitPoint);
    impact(e, false, killed);
  }
  _hitPoint.copy(_origin).addScaledVector(_dirV, stop);
  if (wall) impact(null, true, false);
  drawBeam(4, 2.2); // a thick beam reads as the heavy shot
  if (hits > 0) hitStop(0.06); // the heavy shot lands with weight

  audioManager.playChargeShot();
  events.emit("tool:used", "charge");
  lastPierced = hits;
  heat = Math.min(100, heat + CHARGE_HEAT);
  sinceShot = 0;
  if (heat >= 100) {
    overheated = true;
    onOverheat();
  }
}

let lastPierced = 0;
// The charged beam's wall test: static world only
const interactionGroupsWorld = (GROUP_PLAYER << 16) | GROUP_WORLD;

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
  shoveProps(at, PULSE_RADIUS, 9);
  audioManager.playPulse();
  _mid.copy(at).normalize().multiplyScalar(0.6).add(at);
  flash(_mid, 30, 0x88ffee, 0.22);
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
  // Presses are taken every tick: a click before the cutter was in hand
  // used to wait in the queue and fire the moment it was granted
  const pulsed = inputManager.consumePressed("pulse");
  const tapped = inputManager.consumePressed("fire");
  const player = queries.player.first;
  if (!player?.playerControl?.hasCutter) return;

  fireCooldown = Math.max(0, fireCooldown - dt);
  pulseCooldown = Math.max(0, pulseCooldown - dt);

  // Heat sheds all the time (holding a charge too), faster once the trigger rests
  sinceShot += dt;
  overcharge = Math.max(0, overcharge - dt);
  heat = Math.max(0, heat - (sinceShot > COOL_DELAY ? COOL_IDLE : COOL_FIRING) * dt);
  if (overheated && heat <= OVERHEAT_LOCK_UNTIL) {
    overheated = false;
    audioManager.playCutterReady();
  }

  // Pulse
  if (pulsed && gameState.isPlaying && pulseCooldown <= 0) {
    firePulse(player.object3d.position);
    pulseCooldown = PULSE_COOLDOWN;
  }

  // Charge: holding it takes over the trigger; releasing at full fires
  const holdingCharge = gameState.isPlaying && inputManager.getAction("charge") > 0 && !overheated;
  if (holdingCharge) {
    charging = true;
    charge = Math.min(1, charge + dt / CHARGE_TIME);
    audioManager.chargeHum(charge);
    return;
  }
  if (charging) {
    charging = false;
    audioManager.chargeHum(0);
    if (charge >= 1 && gameState.isPlaying) {
      fireCharged();
      events.emit("player:fired");
    }
    charge = 0;
  }

  // A click always fires, however short (a tap between two ticks used to
  // be lost: only the held state was read)
  if (tapped && fireCooldown <= 0.05) queuedTap = true;
  const wantsFire =
    gameState.isPlaying && (inputManager.getAction("fire") > 0 || queuedTap) && !overheated;

  // Mid-roll the cutter is tucked in; a click then fires on the way out
  if (wantsFire && fireCooldown <= 0 && !playerRolling()) {
    fire();
    queuedTap = false;
    fireCooldown = FIRE_INTERVAL;
    events.emit("player:fired"); // camera kick (render side)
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
  /** Seconds of overcharge left (a roll through an attack). */
  overcharge: number;
} {
  return { heat, overheated, charge: charging ? charge : 0, pulseCooldown, pulseCooldownTotal: PULSE_COOLDOWN, overcharge };
}

/** Test-only: fire a full-charge shot along the camera, return how many it hit. */
/**
 * Test-only: `e` flares, and one cutter shot goes from the lens through its
 * core, down the real shot path.
 */
export function debugCoreShot(e: Entity) {
  const c = e.creature;
  const core = e.object3d?.userData.core as THREE.Object3D | undefined;
  if (!c || !core) return null;
  c.state = "windup";
  c.stateTime = 0;
  aimRay();
  core.getWorldPosition(_core);
  _dirV.copy(_core).sub(_origin).normalize();
  const before = coreHits;
  shoot(false);
  return { weak: coreHits > before, hp: c.hp, state: c.state as string };
}

export function debugFireCharged(): number {
  const p = queries.player.first;
  if (!p?.object3d) return 0;
  fireCharged();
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

const TIP_COLD = new THREE.Color(0x88ffee);
const TIP_VENTING = new THREE.Color(0xff5a22);
let ventClock = 0;

/** Render tick: beam flash decay, the muzzle light, the barrel's heat. */
export function updateWeaponVisuals(delta: number) {
  if (flashLife > 0) {
    flashLife = Math.max(0, flashLife - delta / flashTime);
    flashLight.intensity = flashPeak * flashLife * flashLife;
  }
  // The barrel glows as it heats (hard only near the top), and flickers
  // while it vents; the tip swells as a charge builds and turns red when
  // the cutter is locked
  const cutter = queries.player.first?.object3d?.userData.rig?.cutter as THREE.Object3D | undefined;
  const heatMat = cutter?.userData.heat as THREE.MeshStandardMaterial | undefined;
  if (heatMat) {
    ventClock += delta;
    const h = heat / 100;
    heatMat.emissiveIntensity = overheated ? 2.2 + Math.sin(ventClock * 38) * 0.7 : 3 * h * h * h;
  }
  const tip = queries.player.first?.object3d?.userData.rig?.cutterTip as THREE.Mesh | undefined;
  if (tip) {
    const c = charging ? charge : 0;
    const full = c >= 1 ? 1 + Math.sin(ventClock * 30) * 0.15 : 1;
    tip.scale.setScalar((1 + 1.7 * c * c) * full);
    const mat = tip.material as THREE.MeshBasicMaterial | undefined;
    mat?.color?.copy(overheated ? TIP_VENTING : TIP_COLD);
  }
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
