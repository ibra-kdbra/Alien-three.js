import * as THREE from "three";
import { world, queries } from "../World";
import { renderer } from "../../core/Renderer";
import { events } from "../../utils/EventBus";
import { gameState } from "../../core/GameState";
import { audioManager } from "../../managers/AudioManager";
import { getPlanetHeight } from "../factories/PlanetFactory";
import { shelfLift } from "../factories/SiteFactory";
import { createO2Shard } from "../factories/PickupFactory";
import { damageMultiplier } from "../../core/GameSettings";
import { reportLoss, reportRate } from "../../core/OxygenTelemetry";
import {
  registerWave,
  onSpitterFired,
  onLungeDone,
  RETREAT_AT,
  RETREAT_TIME,
} from "./WaveDirector";
import type { Entity } from "../components";

/**
 * Storm-spawn: crystalline creatures the planet vents when a relay node
 * boots. They don't claw — they get close and *breathe the O₂ out of your
 * suit*. Killing one shatters it into oxygen shards, so aggression sustains
 * the player while retreat starves them. That's the game's combat identity.
 *
 * No physics bodies: creatures are surface-locked and driven analytically
 * (direction-on-sphere + terrain height), which keeps a full wave cheaper
 * than a single ragdoll.
 */

const PLANET_RADIUS = 200;

// --- Tuning ---
const HP = 100;
const HUNT_SPEED = 5.2; // m/s along the surface (player walks 7, sprints 12)
const LUNGE_SPEED = 13.0;
const LUNGE_RANGE = 4.5; // start telegraph inside this range
const TELEGRAPH_TIME = 0.45; // wind-up — the player's dodge window
const LUNGE_TIME = 0.45;
const BURROW_TIME = 0.9; // rise-from-ground intro
const DIE_TIME = 0.45;
const DRAIN_RANGE = 1.7; // suit drain radius while hunting/lunging
const DRAIN_RATE = 7.0; // O₂ per second on contact
const MAX_ALIVE = 12;

// Brute: the Scar's guardian. Slow, huge, slams an AoE you must not be
// inside of, calls skitter reinforcements at half health. One per run,
// at the final relay.
const BRUTE_HP = 500; // ~15 cutter hits, 2-3 vent cycles
const BRUTE_SPEED = 3.2;
const BRUTE_SLAM_RANGE = 5.5; // starts its telegraph inside this
const BRUTE_TELEGRAPH = 0.9; // long, readable wind-up
const BRUTE_SLAM_RADIUS = 4.0;
const BRUTE_SLAM_DAMAGE = 15; // O₂ if caught in the slam
const BRUTE_SCALE = 2.6;

// Spitter: hangs back and lobs corrosive bolts — punishes standing still,
// forces target-switching while skitters close in.
const SPITTER_HP = 60; // two cutter hits
const SPITTER_RANGE = 13.0; // stops approaching inside this
const SPITTER_WINDUP = 0.8; // flare before the shot — the dodge cue
const SPITTER_COOLDOWN = 2.6;
const BOLT_SPEED = 15.0;
const BOLT_HIT_RADIUS = 1.3;
const BOLT_DAMAGE = 8; // O₂ per hit
const BOLT_LIFE = 3.5;

// Stalker: the storm's ambusher. Invisible while it holds still, a shimmer
// when it moves, three clicks before it strikes. Only exists in the storm.
const STALKER_HP = 80;
const STALKER_SPEED = 7.5;
const STALKER_MOVE_TIME = 1.0; // a burst of movement...
const STALKER_HOLD_MIN = 1.2; // ...then still, and unseen, for 1.2–2.2 s
const STALKER_STRIKE_RANGE = 6.0; // starts its click inside this
const STALKER_CLICK = 0.6; // the tell: clicks, then it comes
const STALKER_STRIKE = 12; // O₂ if the strike lands
const STALKER_HIT_RADIUS = 2.4;

// Deterministic spawn placement (combat stays reproducible run-to-run)
let seed = 4242;
function rand() {
  seed |= 0;
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

// Shared geometry/materials across all storm-spawn
let shardGeo: THREE.ConeGeometry | null = null;
let coreGeo: THREE.OctahedronGeometry | null = null;

const _dir = new THREE.Vector3();
const _playerDir = new THREE.Vector3();
const _axis = new THREE.Vector3();
const _quat = new THREE.Quaternion();
const _upright = new THREE.Quaternion();
const _fwd = new THREE.Vector3();
const _basisRight = new THREE.Vector3();
const _matrix = new THREE.Matrix4();
const UP = new THREE.Vector3(0, 1, 0);

let rootGeo: THREE.TetrahedronGeometry | null = null;
let haloGeo: THREE.OctahedronGeometry | null = null;

/** Ring of leaning crystal shards around the vertical axis. */
function addShardRing(
  group: THREE.Group,
  mat: THREE.Material,
  count: number,
  radius: number,
  y: number,
  scale: { x: number; y: number; z: number },
  tilt: number,
  phase = 0,
) {
  for (let i = 0; i < count; i++) {
    const s = new THREE.Mesh(shardGeo!, mat);
    const a = (i / count) * Math.PI * 2 + phase;
    s.scale.set(scale.x, scale.y * (1 + (i % 2) * 0.25), scale.z);
    s.position.set(Math.cos(a) * radius, y, Math.sin(a) * radius);
    s.rotation.set(Math.sin(a) * tilt, 0, -Math.cos(a) * tilt);
    group.add(s);
  }
}

function buildBody(kind: "skitter" | "spitter" | "brute" | "stalker"): THREE.Group {
  if (!shardGeo) shardGeo = new THREE.ConeGeometry(0.16, 0.85, 5);
  if (!coreGeo) coreGeo = new THREE.OctahedronGeometry(0.22, 0);
  if (!rootGeo) rootGeo = new THREE.TetrahedronGeometry(0.16, 0);
  if (!haloGeo) haloGeo = new THREE.OctahedronGeometry(0.3, 1);

  const group = new THREE.Group();
  const spitter = kind === "spitter";
  const brute = kind === "brute";
  const stalker = kind === "stalker";
  const emissive = brute ? 0xdd2255 : spitter ? 0xcc7722 : stalker ? 0x88ccff : 0x7733cc;

  // Skitter: violet crown. Spitter: amber, taller. Brute: blood-red, huge.
  const shardMat = new THREE.MeshStandardMaterial({
    color: brute ? 0x3d1220 : spitter ? 0x3d2415 : stalker ? 0xcfe6ff : 0x2b1b3d,
    emissive,
    emissiveIntensity: 0.9,
    roughness: 0.25,
    metalness: 0.2,
    flatShading: true,
  });
  const coreMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    emissive: brute ? 0xff4477 : spitter ? 0xffaa33 : stalker ? 0xbbeeff : 0xcc66ff,
    emissiveIntensity: 2.4,
    roughness: 0.1,
    transparent: true, // fades out in the death shatter
  });
  // Dark basalt "root" collar the crystals erupt from — grounds the crown
  // so the creature reads as something breaking out of the planet, not a
  // floating cluster. Non-emissive on purpose.
  const rootMat = new THREE.MeshStandardMaterial({
    color: 0x17110f,
    roughness: 0.9,
    metalness: 0.05,
    flatShading: true,
  });
  // Additive halo around the core: cheap volume glow that bloom picks up.
  const haloMat = new THREE.MeshBasicMaterial({
    color: brute ? 0xff4477 : spitter ? 0xffaa33 : stalker ? 0xbbeeff : 0xcc66ff,
    transparent: true,
    opacity: 0.16,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });

  const addRoots = (radius: number, count: number, scl: number) => {
    for (let i = 0; i < count; i++) {
      const r = new THREE.Mesh(rootGeo!, rootMat);
      const a = (i / count) * Math.PI * 2 + 0.4;
      r.position.set(Math.cos(a) * radius, 0.06, Math.sin(a) * radius);
      r.scale.setScalar(scl * (0.8 + (i % 3) * 0.25));
      r.rotation.set(a * 1.7, a, a * 0.6);
      group.add(r);
    }
  };
  const addCore = (y: number, scl: number) => {
    const core = new THREE.Mesh(coreGeo!, coreMat);
    core.position.y = y;
    core.scale.setScalar(scl);
    group.add(core);
    const halo = new THREE.Mesh(haloGeo!, haloMat);
    halo.position.y = y;
    halo.scale.setScalar(scl * 1.15);
    group.add(halo);
    group.userData.core = core;
  };

  if (brute) {
    // The skitter crown, monstrous: two staggered rings of thick shards over
    // a heavy root collar, towering over the player.
    addShardRing(group, shardMat, 8, 0.32, 0.4, { x: 1.6, y: 1.7, z: 1.6 }, 0.5);
    addShardRing(group, shardMat, 6, 0.52, 0.22, { x: 0.9, y: 0.8, z: 0.9 }, 0.85, 0.4);
    addRoots(0.55, 9, 1.5);
    addCore(0.5, 1.8);
    group.scale.setScalar(BRUTE_SCALE);
  } else if (stalker) {
    // Tall and thin, made of glass: long needles over a narrow core,
    // standing higher than a skitter. Mostly unseen; drawn translucent.
    addShardRing(group, shardMat, 5, 0.2, 0.7, { x: 0.55, y: 2.4, z: 0.55 }, 0.2);
    addShardRing(group, shardMat, 4, 0.12, 0.4, { x: 0.4, y: 1.2, z: 0.4 }, 0.5, 0.8);
    addCore(1.25, 0.8);
    for (const m of [shardMat, coreMat, haloMat]) {
      m.transparent = true;
      m.depthWrite = false;
    }
    group.userData.haloMat = haloMat;
  } else if (spitter) {
    // Tall splayed maw with a low guard ring; the elevated core is the
    // glowing "throat" the bolts flare from.
    addShardRing(group, shardMat, 3, 0.22, 0.55, { x: 1.1, y: 1.9, z: 1.1 }, 0.35);
    addShardRing(group, shardMat, 5, 0.3, 0.18, { x: 0.55, y: 0.5, z: 0.55 }, 0.75, 0.6);
    addRoots(0.32, 6, 0.9);
    addCore(0.85, 1.25);
  } else {
    // A crown of leaning shards around a bright core — the planet's crystal
    // motif turned predatory. Inner counter-tilted ring densifies the
    // silhouette without changing the outline the player learned.
    addShardRing(group, shardMat, 6, 0.28, 0.34, { x: 1, y: 1, z: 1 }, 0.55);
    addShardRing(group, shardMat, 4, 0.16, 0.5, { x: 0.55, y: 0.65, z: 0.55 }, 0.25, 0.5);
    addRoots(0.34, 7, 0.8);
    addCore(0.42, 1);
  }
  group.userData.coreMat = coreMat;
  group.userData.shardMat = shardMat;
  group.userData.emissive = emissive;
  // The state machine animates scale relative to this (brutes are 2.6x)
  group.userData.baseScale = brute ? BRUTE_SCALE : 1;

  return group;
}

/** The Scar's guardian — one brute, venting right at the final relay. */
export function spawnBrute(around: THREE.Vector3) {
  const dir = around.clone().normalize();
  const group = buildBody("brute");
  surfacePlace(group, dir, 2.2); // deep under the ground — a long, ominous rise
  group.quaternion.setFromUnitVectors(UP, dir);
  renderer.scene.add(group);

  world.add({
    name: `StormBrute`,
    isCreature: true,
    object3d: group,
    creature: {
      kind: "brute",
      hp: BRUTE_HP,
      maxHp: BRUTE_HP,
      state: "burrow",
      stateTime: 0,
      speed: BRUTE_SPEED,
      phase: 0,
      hitFlash: 0,
      minionsSpawned: false,
    },
  });
  events.emit("log:message", "MASSIVE SEISMIC SIGNATURE — SOMETHING OLD IS RISING", "danger");
  audioManager.playCreatureAlert();
}

// --- Spitter bolts: pooled emissive projectiles, no physics bodies ---
interface Bolt {
  mesh: THREE.Mesh;
  vel: THREE.Vector3;
  life: number;
  /** Where it was fired from, for the damage-direction ring. */
  from: THREE.Vector3;
}
const bolts: Bolt[] = [];
let boltsFired = 0;
let boltGeo: THREE.SphereGeometry | null = null;
let boltMat: THREE.MeshBasicMaterial | null = null;

function fireBolt(from: THREE.Vector3, toward: THREE.Vector3) {
  if (!boltGeo) boltGeo = new THREE.SphereGeometry(0.16, 8, 8);
  if (!boltMat) {
    boltMat = new THREE.MeshBasicMaterial({
      color: 0xffbb44,
      transparent: true,
      opacity: 0.95,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      fog: false,
    });
  }
  const mesh = new THREE.Mesh(boltGeo, boltMat);
  mesh.position.copy(from);
  renderer.scene.add(mesh);
  const vel = toward.clone().sub(from).normalize().multiplyScalar(BOLT_SPEED);
  bolts.push({ mesh, vel, life: BOLT_LIFE, from: from.clone() });
  boltsFired++;
  audioManager.playArcFire(); // reuse the zap, pitched by proximity later if needed
}

function removeBolt(i: number) {
  renderer.scene.remove(bolts[i].mesh);
  bolts.splice(i, 1);
}

/** The live brute's health as 0–1, or null when none is up. */
export function bruteHealth(): number | null {
  for (const e of queries.creatures.entities) {
    const c = e.creature;
    if (c?.kind === "brute" && c.state !== "dying") return Math.max(0, c.hp / c.maxHp);
  }
  return null;
}

/** Test hook: live bolt count. */
export function activeBoltCount(): number {
  return bolts.length;
}

/**
 * Test hook: bolts fired since boot. A bolt is in the air for about a second
 * of sim time, so polling the live count can miss one entirely; the running
 * total cannot.
 */
export function totalBoltsFired(): number {
  return boltsFired;
}

// --- The brute's slam marker: a red ring where the slam will land ---
let slamRing: THREE.Mesh | null = null;
const SLAM_LUNGE_DIST = LUNGE_SPEED * 0.7 * LUNGE_TIME; // how far the brute travels before it lands
const _slamCenter = new THREE.Vector3();

function showSlamRing(center: THREE.Vector3, progress: number) {
  if (!slamRing) {
    slamRing = new THREE.Mesh(
      new THREE.RingGeometry(BRUTE_SLAM_RADIUS - 0.35, BRUTE_SLAM_RADIUS, 64),
      new THREE.MeshBasicMaterial({
        color: 0xff4757,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
        fog: false,
      }),
    );
    slamRing.renderOrder = 5;
  }
  const up = _slamCenter.copy(center).normalize();
  const h = getPlanetHeight(up, PLANET_RADIUS);
  slamRing.position.copy(up).multiplyScalar(h + 0.08);
  slamRing.quaternion.setFromUnitVectors(_zAxis, up);
  (slamRing.material as THREE.MeshBasicMaterial).opacity = 0.35 + 0.6 * progress;
  if (!slamRing.parent) renderer.scene.add(slamRing);
}

function hideSlamRing() {
  if (slamRing?.parent) renderer.scene.remove(slamRing);
}

const _zAxis = new THREE.Vector3(0, 0, 1);
const _goalDir = new THREE.Vector3();
const _stepAxis = new THREE.Vector3();
const _stepQuat = new THREE.Quaternion();

/**
 * Turn the surface direction `dir` toward `goal` by at most `maxArc`
 * radians along the great circle, stopping `stopArc` short.
 */
function stepToward(dir: THREE.Vector3, goal: THREE.Vector3, maxArc: number, stopArc = 0.4 / PLANET_RADIUS) {
  const total = dir.angleTo(goal);
  if (total <= stopArc) return;
  _stepAxis.crossVectors(dir, goal);
  if (_stepAxis.lengthSq() < 1e-12) return;
  _stepAxis.normalize();
  _stepQuat.setFromAxisAngle(_stepAxis, Math.min(maxArc, total - stopArc));
  dir.applyQuaternion(_stepQuat);
}

function surfacePlace(group: THREE.Group, dir: THREE.Vector3, sink = 0) {
  const g = getPlanetHeight(dir, PLANET_RADIUS);
  // Shelves raise the ground: creatures climb the columns
  group.position.copy(dir).multiplyScalar(g + shelfLift(dir, g) - sink);
}

export function aliveCreatureCount(): number {
  let n = 0;
  for (const c of queries.creatures) {
    if (c.creature.state !== "dying") n++;
  }
  return n;
}

/**
 * Vent a wave of storm-spawn from the ground around a world position,
 * scattered 8–16m out so they converge instead of dog-piling.
 * `spitters` of the count come up as ranged spitters (default 0).
 * With `behind`, the wave surfaces behind the player (reinforcements and
 * storm pursuers): the off-screen warning chevrons announce it.
 */
export function spawnWave(
  count: number,
  around: THREE.Vector3,
  spitters = 0,
  opts: { behind?: boolean } = {},
) {
  const capacity = Math.max(0, MAX_ALIVE - aliveCreatureCount());
  const n = Math.min(count, capacity);
  if (n <= 0) return;

  const center = around.clone().normalize();
  if (opts.behind) {
    // Ten metres behind where the camera looks, along the surface
    const back = new THREE.Vector3();
    renderer.camera.getWorldDirection(back);
    back.projectOnPlane(center).normalize().multiplyScalar(-10 / PLANET_RADIUS);
    center.add(back).normalize();
  }
  const waveId = registerWave(n);
  const known = { x: around.x, y: around.y, z: around.z };
  // A tangent pair for scattering around the center direction
  _axis.set(0, 1, 0);
  if (Math.abs(center.dot(_axis)) > 0.9) _axis.set(1, 0, 0);
  const t1 = new THREE.Vector3().crossVectors(center, _axis).normalize();
  const t2 = new THREE.Vector3().crossVectors(center, t1).normalize();

  for (let i = 0; i < n; i++) {
    // Spitters vent farther out — they never intend to close the distance
    const isSpitter = i < spitters;
    const angle = rand() * Math.PI * 2;
    const arcMeters = isSpitter ? 12 + rand() * 6 : 8 + rand() * 8;
    const arc = arcMeters / PLANET_RADIUS;
    const dir = center
      .clone()
      .multiplyScalar(Math.cos(arc))
      .addScaledVector(t1, Math.sin(arc) * Math.cos(angle))
      .addScaledVector(t2, Math.sin(arc) * Math.sin(angle))
      .normalize();

    const kind = isSpitter ? "spitter" : "skitter";
    const group = buildBody(kind);
    surfacePlace(group, dir, 0.9); // start sunk into the ground
    group.quaternion.setFromUnitVectors(UP, dir);
    renderer.scene.add(group);

    world.add({
      name: `StormSpawn`,
      isCreature: true,
      object3d: group,
      creature: {
        kind,
        hp: isSpitter ? SPITTER_HP : HP,
        maxHp: isSpitter ? SPITTER_HP : HP,
        state: "burrow",
        stateTime: 0,
        speed: HUNT_SPEED * (0.9 + rand() * 0.25) * (isSpitter ? 0.7 : 1),
        phase: rand() * Math.PI * 2,
        hitFlash: 0,
        spitCooldown: 1.2 + rand(),
        wave: waveId,
        lastKnown: { ...known },
      },
    });
  }

  audioManager.playCreatureAlert();
  events.emit("log:message", "STORM-SPAWN SURFACING", "danger");
}

/** Damage from the arc cutter. Returns true if this hit killed it. */
function telegraphFor(kind: string): number {
  return kind === "brute" ? BRUTE_TELEGRAPH : kind === "stalker" ? STALKER_CLICK : TELEGRAPH_TIME;
}

/**
 * Stalker hunting: bursts of movement toward the player (or where it last
 * knew them to be), then stillness, when it is unseen. Close enough and
 * still, it clicks, then strikes.
 */
function stalk(c: NonNullable<Entity["creature"]>, group: THREE.Group, dt: number, playerPos: THREE.Vector3, dist: number) {
  c.stalkTimer = (c.stalkTimer ?? 0) - dt;
  if (c.stalkTimer <= 0) {
    c.stalkMoving = !c.stalkMoving;
    c.stalkTimer = c.stalkMoving ? STALKER_MOVE_TIME : STALKER_HOLD_MIN + rand();
  }
  _dir.copy(group.position).normalize();
  if (c.stalkMoving) {
    const k = c.engaged ? playerPos : c.lastKnown;
    if (k) {
      _goalDir.set(k.x, k.y, k.z).normalize();
      // Stop short: it strikes from a few metres, never walks into you
      stepToward(_dir, _goalDir, (STALKER_SPEED * dt) / PLANET_RADIUS, 3.5 / PLANET_RADIUS);
    }
  } else if (c.engaged && dist < STALKER_STRIKE_RANGE) {
    c.state = "telegraph";
    c.stateTime = 0;
    audioManager.playStalkerClick();
  }
  surfacePlace(group, _dir);
}

/** How much of a stalker shows: almost nothing unless it moves or is found. */
function stalkerVisibility(c: NonNullable<Entity["creature"]>, ud: Record<string, any>, dt: number, elapsed: number) {
  c.revealed = Math.max(0, (c.revealed ?? 0) - dt);
  let alpha = 0.04;
  if (c.state === "hunt" && c.stalkMoving) alpha = 0.22 + Math.abs(Math.sin(elapsed * 17 + c.phase)) * 0.18;
  if (c.state === "telegraph" || c.state === "lunge") alpha = 0.6;
  if (c.state === "retreat") alpha = 0.15;
  if (c.revealed > 0 || c.hitFlash > 0 || c.state === "stunned") alpha = 0.92;
  if (c.state === "burrow") alpha = 0;
  if (c.state === "dying") alpha = Math.max(0, 0.6 * (1 - c.stateTime / DIE_TIME));
  const a = (ud.alpha = THREE.MathUtils.lerp(ud.alpha ?? 0, alpha, 1 - Math.exp(-14 * dt)));
  if (ud.shardMat) ud.shardMat.opacity = a;
  if (ud.coreMat) ud.coreMat.opacity = Math.min(1, a * 1.1);
  if (ud.haloMat) ud.haloMat.opacity = a * 0.2;
}

/** The storm brings stalkers: they come out of the weather around the player. */
export function spawnStalkers(count: number, around: THREE.Vector3) {
  const capacity = Math.max(0, MAX_ALIVE - aliveCreatureCount());
  const n = Math.min(count, capacity);
  if (n <= 0) return;
  const center = around.clone().normalize();
  const waveId = registerWave(n);
  _axis.set(0, 1, 0);
  if (Math.abs(center.dot(_axis)) > 0.9) _axis.set(1, 0, 0);
  const t1 = new THREE.Vector3().crossVectors(center, _axis).normalize();
  const t2 = new THREE.Vector3().crossVectors(center, t1).normalize();
  for (let i = 0; i < n; i++) {
    const angle = rand() * Math.PI * 2;
    const arc = (16 + rand() * 6) / PLANET_RADIUS;
    const dir = center
      .clone()
      .multiplyScalar(Math.cos(arc))
      .addScaledVector(t1, Math.sin(arc) * Math.cos(angle))
      .addScaledVector(t2, Math.sin(arc) * Math.sin(angle))
      .normalize();
    const group = buildBody("stalker");
    surfacePlace(group, dir, 0.9);
    group.quaternion.setFromUnitVectors(UP, dir);
    renderer.scene.add(group);
    world.add({
      name: "Stalker",
      isCreature: true,
      object3d: group,
      creature: {
        kind: "stalker",
        hp: STALKER_HP,
        maxHp: STALKER_HP,
        state: "burrow",
        stateTime: 0,
        speed: STALKER_SPEED,
        phase: rand() * Math.PI * 2,
        hitFlash: 0,
        wave: waveId,
        lastKnown: { x: around.x, y: around.y, z: around.z },
        stalkMoving: true,
        stalkTimer: STALKER_MOVE_TIME,
      },
    });
  }
}

/** The storm has passed: every stalker sinks back into the rock. */
export function dissolveStalkers() {
  for (const e of queries.creatures.entities) {
    const c = e.creature;
    if (c?.kind !== "stalker" || c.state === "dying") continue;
    c.vanish = true;
    c.state = "dying";
    c.stateTime = 0;
  }
}

// Sonar shows what the storm hides
events.on("scanner:ping", () => {
  const p = queries.player.first?.object3d?.position;
  if (!p) return;
  for (const e of queries.creatures.entities) {
    if (e.creature?.kind === "stalker" && e.object3d.position.distanceTo(p) < 45) e.creature.revealed = 4;
  }
});

export function damageCreature(entity: Entity, amount: number): boolean {
  const c = entity.creature;
  if (!c || c.state === "dying") return false;
  c.hp -= amount;
  c.hitFlash = 0.12;
  c.engaged = true;
  if (
    c.hp > 0 &&
    c.kind !== "brute" &&
    !c.retreated &&
    c.hp < c.maxHp * RETREAT_AT &&
    (c.state === "hunt" || c.state === "telegraph" || c.state === "windup")
  ) {
    c.retreated = true;
    c.token = false;
    c.state = "retreat";
    c.stateTime = 0;
  }
  if (c.hp <= 0) {
    c.state = "dying";
    c.stateTime = 0;
    events.emit("creature:killed");
    if (entity.object3d) {
      const p = entity.object3d.position;
      events.emit("creature:shatter", { x: p.x, y: p.y, z: p.z }, c.kind);
    }
    audioManager.playCreatureDeath();
    return true;
  }
  return false;
}

/**
 * The pulse: stun for `seconds` and shove `push` metres away from `from`.
 * Brutes are only staggered (half as long, no shove). Returns whether it took.
 */
export function stunCreature(entity: Entity, seconds: number, from: THREE.Vector3, push: number): boolean {
  const c = entity.creature;
  const body = entity.object3d;
  if (!c || !body || c.state === "dying" || c.state === "burrow") return false;
  const brute = c.kind === "brute";
  c.state = "stunned";
  c.stateTime = 0;
  c.stunFor = brute ? seconds * 0.5 : seconds;
  c.token = false;
  c.engaged = true;
  if (!brute && push > 0) {
    const dir = body.position.clone().normalize();
    const away = body.position.clone().sub(from).projectOnPlane(dir);
    if (away.lengthSq() > 1e-6) {
      away.normalize().multiplyScalar(push / PLANET_RADIUS);
      dir.add(away).normalize();
      surfacePlace(body as THREE.Group, dir);
    }
  }
  return true;
}

/** Remove every bolt within `radius` of `at` (the pulse swats them). */
export function clearBoltsNear(at: THREE.Vector3, radius: number): number {
  let n = 0;
  for (let i = bolts.length - 1; i >= 0; i--) {
    if (bolts[i].mesh.position.distanceTo(at) < radius) {
      removeBolt(i);
      n++;
    }
  }
  return n;
}

/** Remove every living creature and bolt (game over / mission complete). */
export function clearCreatures() {
  hideSlamRing();
  for (const entity of [...queries.creatures.entities]) {
    if (entity.object3d) renderer.scene.remove(entity.object3d);
    world.remove(entity);
  }
  for (let i = bolts.length - 1; i >= 0; i--) removeBolt(i);
}

/** Fixed-tick: AI, movement, contact drain. */
export function updateCreatureSystem(dt: number, elapsed: number) {
  tickDamageCooldown(dt);
  // Bolts can outlive their spitter — keep ticking while any are in flight
  if (queries.creatures.entities.length === 0 && bolts.length === 0) return;

  const player = queries.player.first;
  if (!player?.object3d || !player.playerControl) return;
  const playerPos = player.object3d.position;
  _playerDir.copy(playerPos).normalize();

  const playing = gameState.isPlaying;

  for (const entity of [...queries.creatures.entities]) {
    const { creature: c, object3d: group } = entity;
    c.stateTime += dt;
    c.hitFlash = Math.max(0, c.hitFlash - dt);

    const ud = group.userData;
    // Damage flash + core pulse
    if (ud.coreMat) {
      ud.coreMat.emissiveIntensity =
        c.hitFlash > 0 ? 6.0 : 2.0 + Math.sin(elapsed * 6 + c.phase) * 0.6;
    }
    if (ud.shardMat) {
      ud.shardMat.emissive.setHex(c.hitFlash > 0 ? 0xffffff : (ud.emissive ?? 0x7733cc));
    }

    _dir.copy(group.position).normalize();
    const distToPlayer = group.position.distanceTo(playerPos);

    switch (c.state) {
      case "burrow": {
        // Rise out of the ground (the brute takes its time — let it loom)
        const burrowTime = c.kind === "brute" ? 2.4 : BURROW_TIME;
        const depth = 0.9 * (ud.baseScale ?? 1);
        const p = Math.min(1, c.stateTime / burrowTime);
        surfacePlace(group as THREE.Group, _dir, depth * (1 - p));
        if (p >= 1) {
          c.state = "hunt";
          c.stateTime = 0;
        }
        break;
      }

      case "hunt": {
        if (!playing) break;
        if (c.kind === "stalker") {
          stalk(c, group as THREE.Group, dt, playerPos, distToPlayer);
          break;
        }
        c.spitCooldown = Math.max(0, (c.spitCooldown ?? 0) - dt);

        // Head for the wave director's goal (a ring slot, a perch, the
        // player for an attacker, or where it last knew the player to be)
        // along the great circle — surface-locked movement.
        if (c.goal) {
          _goalDir.set(c.goal.x, c.goal.y, c.goal.z).normalize();
          stepToward(_dir, _goalDir, (c.speed * dt) / PLANET_RADIUS);
        }
        surfacePlace(group as THREE.Group, _dir);
        // Skitter bob
        group.position.addScaledVector(_dir, Math.abs(Math.sin(elapsed * 9 + c.phase)) * 0.16);

        if (!c.engaged) break;
        if (c.kind === "spitter") {
          if (distToPlayer < SPITTER_RANGE + 8 && c.spitCooldown <= 0) {
            c.state = "windup";
            c.stateTime = 0;
          }
        } else if (
          (c.kind === "brute" || c.token) &&
          distToPlayer < (c.kind === "brute" ? BRUTE_SLAM_RANGE : LUNGE_RANGE)
        ) {
          c.state = "telegraph";
          c.stateTime = 0;
        }

        // Half-health brute calls skitter reinforcements, once
        if (c.kind === "brute" && !c.minionsSpawned && c.hp < c.maxHp / 2) {
          c.minionsSpawned = true;
          spawnWave(2, playerPos, 0, { behind: true });
          events.emit("log:message", "IT'S CALLING FOR OTHERS — BEHIND YOU", "danger");
        }
        break;
      }

      case "windup": {
        // Flare bright, then loose a bolt at the player's chest
        if (ud.coreMat) {
          ud.coreMat.emissiveIntensity = 2.4 + (c.stateTime / SPITTER_WINDUP) * 5;
        }
        if (c.stateTime >= SPITTER_WINDUP) {
          const from = group.position.clone().addScaledVector(_dir, 0.9);
          const target = playerPos.clone().addScaledVector(_playerDir, 1.2);
          if (playing) fireBolt(from, target);
          c.spitCooldown = SPITTER_COOLDOWN;
          onSpitterFired(c, rand); // move to a new perch before the next shot
          c.state = "hunt";
          c.stateTime = 0;
        }
        break;
      }

      case "retreat": {
        // Fall back, then come again
        if (!playing) break;
        if (c.goal) {
          _goalDir.set(c.goal.x, c.goal.y, c.goal.z).normalize();
          stepToward(_dir, _goalDir, (c.speed * 1.1 * dt) / PLANET_RADIUS);
        }
        surfacePlace(group as THREE.Group, _dir);
        if (c.stateTime >= RETREAT_TIME) {
          c.state = "hunt";
          c.stateTime = 0;
        }
        break;
      }

      case "stunned": {
        // Dazed by the pulse: core gutters, no attacks
        if (ud.coreMat) ud.coreMat.emissiveIntensity = 0.5 + Math.abs(Math.sin(elapsed * 23)) * 0.8;
        surfacePlace(group as THREE.Group, _dir);
        if (c.kind === "brute") hideSlamRing();
        if (c.stateTime >= (c.stunFor ?? 1.5)) {
          c.state = "hunt";
          c.stateTime = 0;
        }
        break;
      }

      case "telegraph": {
        // Wind up: crouch and flare. This is the dodge window.
        const telegraphTime = telegraphFor(c.kind);
        if (c.kind === "brute") {
          // Mark where the slam will land: a lunge's length toward the player
          const toPlayer = playerPos.clone().sub(group.position);
          const reach = Math.min(SLAM_LUNGE_DIST, toPlayer.length());
          showSlamRing(group.position.clone().addScaledVector(toPlayer.normalize(), reach), c.stateTime / telegraphTime);
        }
        if (c.stateTime >= telegraphTime) {
          c.state = "lunge";
          c.stateTime = 0;
          const lunge = playerPos.clone().sub(group.position).normalize();
          c.lungeDir = { x: lunge.x, y: lunge.y, z: lunge.z };
        }
        break;
      }

      case "lunge": {
        const lungeSpeed = c.kind === "brute" ? LUNGE_SPEED * 0.7 : LUNGE_SPEED;
        if (c.kind === "brute" && c.lungeDir && c.stateTime <= dt * 1.5) {
          // Committed: the ring locks where it will land
          _fwd.set(c.lungeDir.x, c.lungeDir.y, c.lungeDir.z);
          showSlamRing(group.position.clone().addScaledVector(_fwd, SLAM_LUNGE_DIST), 1);
        }
        if (c.lungeDir) {
          group.position.addScaledVector(
            _fwd.set(c.lungeDir.x, c.lungeDir.y, c.lungeDir.z),
            lungeSpeed * dt,
          );
          // Keep clamped to the surface
          _dir.copy(group.position).normalize();
          surfacePlace(group as THREE.Group, _dir);
        }
        if (c.stateTime >= LUNGE_TIME) {
          // Brute slam lands as an AoE — being inside the radius when it
          // hits the ground is the mistake the telegraph warned about
          if (c.kind === "brute") {
            const p = group.position;
            events.emit("brute:slam", { x: p.x, y: p.y, z: p.z });
            hideSlamRing();
          }
          if (c.kind === "brute" && playing && distToPlayer < BRUTE_SLAM_RADIUS) {
            const pc = player.playerControl;
            const before = pc.oxygen;
            pc.oxygen = Math.max(0, pc.oxygen - BRUTE_SLAM_DAMAGE * damageMultiplier());
            events.emit("player:oxygen:changed", pc.oxygen, pc.maxOxygen);
            reportLoss("slam", before - pc.oxygen);
            events.emit("o2:delta", pc.oxygen - before);
            damageFeedback(BRUTE_SLAM_DAMAGE, group.position, true);
            if (pc.oxygen <= 0) events.emit("game:over", "CRUSHED BY THE SCAR'S GUARDIAN");
          }
          if (c.kind === "stalker") {
            if (playing && distToPlayer < STALKER_HIT_RADIUS) {
              const pc = player.playerControl;
              const before = pc.oxygen;
              pc.oxygen = Math.max(0, pc.oxygen - STALKER_STRIKE * damageMultiplier());
              events.emit("player:oxygen:changed", pc.oxygen, pc.maxOxygen);
              reportLoss("stalker", before - pc.oxygen);
              events.emit("o2:delta", pc.oxygen - before);
              damageFeedback(STALKER_STRIKE, group.position, true);
              if (pc.oxygen <= 0) events.emit("game:over", "TAKEN BY A STALKER IN THE STORM");
            }
            // Strike and fade: back off into the storm before the next one
            c.state = "retreat";
            c.stateTime = 0;
            break;
          }
          onLungeDone(c); // the next skitter gets its turn
          c.state = "hunt";
          c.stateTime = 0;
        }
        break;
      }

      case "dying": {
        if (c.kind === "brute") hideSlamRing();
        // Shatter: fly apart and shrink
        const base = ud.baseScale ?? 1;
        const p = Math.min(1, c.stateTime / DIE_TIME);
        group.scale.setScalar((1 + p * 1.6) * base);
        group.children.forEach((child, i) => {
          child.position.y += dt * (1.5 + (i % 3));
          child.rotation.x += dt * 6;
        });
        if (ud.coreMat) ud.coreMat.opacity = 1 - p;
        if (p >= 1) {
          // Death pays out: O₂ shards where it fell (a brute pays triple);
          // one that sinks back into the rock at the storm's end does not
          const drops = c.vanish ? 0 : c.kind === "brute" ? 3 : 1;
          for (let k = 0; k < drops; k++) {
            const off = new THREE.Vector3(
              Math.sin(k * 2.1) * 1.2,
              0,
              Math.cos(k * 2.1) * 1.2,
            );
            createO2Shard(group.position.clone().add(off));
          }
          renderer.scene.remove(group);
          world.remove(entity);
          continue;
        }
        break;
      }
    }

    // Face the player (hunt/telegraph/windup) or the lunge direction
    if (c.state === "hunt" || c.state === "telegraph" || c.state === "windup" || c.state === "retreat") {
      _upright.setFromUnitVectors(UP, _dir);
      _fwd.copy(playerPos).sub(group.position).projectOnPlane(_dir);
      if (_fwd.lengthSq() > 1e-4) {
        _fwd.normalize();
        _basisRight.crossVectors(_dir, _fwd).normalize();
        _matrix.makeBasis(_basisRight, _dir, _fwd.negate());
        _quat.setFromRotationMatrix(_matrix);
        group.quaternion.slerp(_quat, 1 - Math.exp(-10 * dt));
      }
      // Telegraph crouch (relative to the kind's base scale)
      const base = ud.baseScale ?? 1;
      if (c.state === "telegraph") {
        const telegraphTime = telegraphFor(c.kind);
        const s = 1 - 0.25 * Math.sin((c.stateTime / telegraphTime) * Math.PI);
        group.scale.set(1.15 * base, s * base, 1.15 * base);
      } else {
        group.scale.setScalar(base);
      }
    }

    if (c.kind === "stalker") stalkerVisibility(c, ud, dt, elapsed);

    // Contact drain: the storm-spawn breathes your O₂ out of the suit
    if (
      playing &&
      c.engaged &&
      c.kind !== "stalker" &&
      (c.state === "hunt" || c.state === "lunge" || c.state === "telegraph") &&
      distToPlayer < DRAIN_RANGE * (ud.baseScale ?? 1)
    ) {
      const pc = player.playerControl;
      const before = pc.oxygen;
      pc.oxygen = Math.max(0, pc.oxygen - DRAIN_RATE * damageMultiplier() * dt);
      events.emit("player:oxygen:changed", pc.oxygen, pc.maxOxygen);
      reportRate("contact", DRAIN_RATE * damageMultiplier());
      reportLoss("contact", before - pc.oxygen);
      damageFeedback(DRAIN_RATE * dt, group.position);
      if (pc.oxygen <= 0) {
        events.emit("game:over", "SUIT BREACHED BY STORM-SPAWN");
      }
    }
  }

  // --- Bolts: integrate, collide with player or ground, expire ---
  for (let i = bolts.length - 1; i >= 0; i--) {
    const b = bolts[i];
    b.life -= dt;
    b.mesh.position.addScaledVector(b.vel, dt);

    if (b.life <= 0) {
      removeBolt(i);
      continue;
    }
    // Ground impact (spherical surface)
    _dir.copy(b.mesh.position).normalize();
    const groundR = getPlanetHeight(_dir, PLANET_RADIUS);
    if (b.mesh.position.length() <= groundR + 0.15) {
      removeBolt(i);
      continue;
    }
    // Player hit
    if (playing && b.mesh.position.distanceTo(playerPos) < BOLT_HIT_RADIUS) {
      const pc = player.playerControl;
      const before = pc.oxygen;
      pc.oxygen = Math.max(0, pc.oxygen - BOLT_DAMAGE * damageMultiplier());
      events.emit("player:oxygen:changed", pc.oxygen, pc.maxOxygen);
      reportLoss("bolt", before - pc.oxygen);
      events.emit("o2:delta", pc.oxygen - before);
      damageFeedback(BOLT_DAMAGE, b.from, true);
      if (pc.oxygen <= 0) {
        events.emit("game:over", "SUIT BREACHED BY STORM-SPAWN");
      }
      removeBolt(i);
    }
  }
}

// Throttle the damage event so per-tick contact drain doesn't spam the
// vignette/alarm — one pulse per 0.7s of continuous damage. Discrete hits
// (bolts, slams) always get through.
let damageEventCooldown = 0;
function damageFeedback(amount: number, source: THREE.Vector3, discrete = false) {
  if (damageEventCooldown > 0 && !discrete) return;
  damageEventCooldown = 0.7;
  events.emit("player:damaged", amount, { x: source.x, y: source.y, z: source.z });
}
export function tickDamageCooldown(dt: number) {
  damageEventCooldown = Math.max(0, damageEventCooldown - dt);
}
