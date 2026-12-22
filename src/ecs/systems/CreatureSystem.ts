import * as THREE from "three";
import { world, queries } from "../World";
import { renderer } from "../../core/Renderer";
import { events } from "../../utils/EventBus";
import { gameState, endRun } from "../../core/GameState";
import { audioManager } from "../../managers/AudioManager";
import { getPlanetHeight } from "../factories/PlanetFactory";
import { shelfLift } from "../factories/SiteFactory";
import { basaltMaterial } from "../../core/Surfaces";
import { createO2Shard } from "../factories/PickupFactory";
import { damageMultiplier } from "../../core/GameSettings";
import { reportLoss, reportRate, type O2Cause } from "../../core/OxygenTelemetry";
import { hitStop } from "../../core/TimeScale";
import { drawnGroundAt } from "../factories/GroundDecal";
import {
  registerWave,
  onSpitterFired,
  onLungeDone,
  mayAttack,
  RETREAT_AT,
  RETREAT_TIME,
} from "./WaveDirector";
import type { Entity } from "../components";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { groundRadius, walkToward, lungeStep, settleCreatures, segmentHitsWorld, footprint } from "./CreaturePhysics";
import { dodge, playerInvulnerable } from "./Dodge";
import { PLANET_RADIUS } from "../../core/Constants";
import { wardenPull } from "./WardenPull";
import { spawnMote } from "./ParticleSystem";
import { LINE, CrystalLineFx, lineCoords, linePoint } from "./CrystalLine";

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


// --- Tuning ---
const HP = 100;
const HUNT_SPEED = 5.2; // m/s along the surface (player walks 7, sprints 12)
const LUNGE_SPEED = 13.0;
const LUNGE_RANGE = 4.5; // start telegraph inside this range
const TELEGRAPH_TIME = 0.45; // wind-up — the player's dodge window
const LUNGE_TIME = 0.45;
const BURROW_TIME = 0.9; // rise-from-ground intro
const DIE_TIME = 0.45;
const SCALE_POSED = new Set(["hunt", "telegraph", "windup", "retreat", "dying"]);
const WALKERS = new Set(["skitter", "spitter", "brute", "mite"]);
const STUCK_LIMIT = 2.5; // seconds without progress before it goes under

/** Sink a creature and bring it up again 7–11 m from the player. */
function revent(entity: Entity, playerPos: THREE.Vector3) {
  const c = entity.creature!;
  const group = entity.object3d as THREE.Group;
  const dir = scatter(playerPos, 7 + rand() * 4);
  const base = group.userData.baseScale ?? 1;
  surfacePlace(group, dir, 0.9 * base);
  group.quaternion.setFromUnitVectors(UP, dir);
  group.scale.setScalar(base);
  group.userData.detour = 0;
  group.userData.prevPos = undefined;
  group.userData.facing = undefined;
  c.state = "burrow";
  c.stateTime = 0;
  c.stuckFor = 0;
  c.token = false;
}
const FLINCH_TIME = 0.12; // a hit shoves a creature back...
const FLINCH_SPEED = 3.0; // ...this fast (~0.35 m)
const DRAIN_RANGE = 1.7; // suit drain radius while hunting/lunging
const DRAIN_RATE = 3.0; // O₂ per second on contact (the skitter's damage is its bite now)
// A skitter's lunge ends in one bite you can see coming (the crouch) and
// roll through, then it lets go and hops back. (It used to just press in
// and drain, 3.5 O₂ a pass that never registered as a hit.)
const BITE_REACH = 1.3; // centre to centre
const BITE_DAMAGE = 8;
const BITE_HOP = 0.5; // seconds of being knocked back: about 1.5 m
const HEAVY_DRAIN = 4.0; // the big ones' damage belongs to their slams
const MAX_ALIVE = 12;

// Brute: the Scar's guardian. Slow, huge, slams an AoE you must not be
// inside of, calls skitter reinforcements at half health. One per run,
// at the final relay.
const BRUTE_HP = 850; // two punished slams, or a long chip for anyone kiting it
const BRUTE_RECOVER = 1.2; // after a slam: rooted, core open, every hit counts double
// Kiting gets an answer: far off and not slamming lately, it leaps
const LEAP_MIN = 9;
const LEAP_MAX = 18;
const LEAP_EVERY = 3;
const LEAP_WINDUP = 1.1; // the roar; its ring follows the player's feet
const LEAP_TIME = 0.7; // in the air; the ring has locked
const LEAP_RADIUS = 4.5;
const LEAP_RECOVER = 1.6; // the bigger commitment, the bigger opening
const WARDEN_LEAP_RADIUS = 6.0; // the Warden leaps too (not behind its shield): a bigger ring
/** A leap's landing ring, by who is leaping. */
function leapRadius(kind: string): number {
  return kind === "warden" ? WARDEN_LEAP_RADIUS : LEAP_RADIUS;
}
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
// Bolts lead a moving target by this much of its travel during the flight:
// a walk in a straight line no longer outruns one, a sprint (which costs
// air) or a change of direction or a roll still does
const BOLT_LEAD = 0.7;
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

// Burrower (Chapter 3): moves under the ground; a ripple on the surface is
// all you see. Under the player it stops, the ripple quickens for a second,
// then it erupts. Up, it can be shot; then it goes back down.
const BURROWER_HP = 140;
const BURROWER_SPEED = 6.0;
const BURROWER_TELL = 1.1; // the ripple quickens: move
const BURROWER_EXPOSED = 3.5;
const BURROWER_HIT_RADIUS = 2.3;
const BURROWER_DAMAGE = 14;
const BURROWER_THROW = 9; // the eruption throws the player up

// Mites: a swarm. Tiny, fast, fragile; they jam the sonar when close.
const MITE_HP = 8;
const MITE_SPEED = 8.5;
const MITE_DRAIN = 2.2; // O₂ per second each, on contact
export const MITE_JAM_RANGE = 12;

// The Warden (Chapter 3 boss): the antibody grown to full size.
const WARDEN_HP = 2400; // three phases, each long enough to learn its verb
const WARDEN_SCALE = 3.8;
const WARDEN_SPEED = 3.6;
const WARDEN_SLAM_RANGE = 7.5;
const WARDEN_TELEGRAPH = 1.0;
const WARDEN_TELEGRAPH_FAST = 0.7; // phase 3
const WARDEN_SLAM_RADIUS = 6.0;
const WARDEN_SLAM_DAMAGE = 20;
// Phase 2: behind its shield it keeps coming, and shakes the ground: a ring
// that runs out along the surface. Leave the ground (jump) or roll through.
const SHIELD_WALK = 1.8;
const QUAKE_EVERY = 5.5;
const QUAKE_TELL = 0.9;
const QUAKE_SPEED = 9;
const QUAKE_REACH = 16;
const QUAKE_BAND = 0.9; // how thick the front is where it hurts
const QUAKE_DAMAGE = 12;
const QUAKE_SEGMENTS = 64;
// Phase 3: it breathes the air out of the Scar. A tell, then a pull toward
// it and a drain. A pulse or a charged shot while it breathes in chokes it.
const INHALE_EVERY = 11;
const INHALE_TELL = 1.2;
const INHALE_TIME = 2.6;
const INHALE_REACH = 20;
const INHALE_DRAIN = 4; // O₂ per second while it pulls
const CHOKE_TIME = 2.6; // kneeling, core open: every hit counts double
const WARDEN_RECOVER = 1.0; // after a slam, like the brute: the opening it paid for
const PILLAR_HP = 150;
const PILLAR_COOLDOWN = 3.4;
const PILLAR_RISE = 1.6; // the ground marker shows this long before it erupts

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
const _v2 = new THREE.Vector3();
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

type Kind = "skitter" | "spitter" | "brute" | "stalker" | "burrower" | "mite" | "warden" | "pillar";

/** A quartz point one unit tall: a six-sided prism with a pyramid tip. */
let bladeGeo: THREE.BufferGeometry | null = null;
function pillarBlade(): THREE.BufferGeometry {
  if (bladeGeo) return bladeGeo;
  const prism = new THREE.CylinderGeometry(0.42, 0.5, 0.78, 6, 1, true);
  prism.translate(0, 0.39, 0);
  const tip = new THREE.ConeGeometry(0.42, 0.22, 6, 1, true);
  tip.translate(0, 0.89, 0);
  bladeGeo = mergeGeometries([prism.toNonIndexed(), tip.toNonIndexed()])!;
  bladeGeo.computeVertexNormals();
  return bladeGeo;
}

/**
 * Bake a body's static parts (the shard rings, the column, the root
 * collar) into one mesh per material. A skitter was ~19 separate meshes,
 * so a wave of twelve cost ~230 draw calls before the world was drawn;
 * merged it is four. Shapes are deterministic per kind, so the merged
 * geometry is built once and shared.
 */
const mergedBodies = new Map<string, THREE.BufferGeometry>();
function mergeBody(group: THREE.Group, kind: Kind, shardMat: THREE.Material, rootMat: THREE.Material) {
  for (const [mat, tag] of [[shardMat, "shard"], [rootMat, "root"]] as const) {
    const parts = group.children.filter(
      (c): c is THREE.Mesh => c instanceof THREE.Mesh && c.material === mat,
    );
    if (parts.length < 2) continue;
    const key = `${kind}:${tag}`;
    let geo = mergedBodies.get(key);
    if (!geo) {
      geo = mergeGeometries(
        parts.map((m) => {
          m.updateMatrix();
          const g = (m.geometry.index ? m.geometry.toNonIndexed() : m.geometry.clone()).applyMatrix4(m.matrix);
          for (const name of Object.keys(g.attributes)) if (name !== "position" && name !== "normal" && name !== "uv") g.deleteAttribute(name);
          return g;
        }),
      );
      mergedBodies.set(key, geo);
    }
    for (const m of parts) group.remove(m);
    const merged = new THREE.Mesh(geo, mat);
    // The crystals throw a shadow: without one they read as stuck on the
    // ground instead of standing on it
    merged.castShadow = tag === "shard";
    group.add(merged);
  }
}

function buildBody(kind: Kind): THREE.Group {
  if (!shardGeo) shardGeo = new THREE.ConeGeometry(0.16, 0.85, 5);
  if (!coreGeo) coreGeo = new THREE.OctahedronGeometry(0.22, 0);
  if (!rootGeo) rootGeo = new THREE.TetrahedronGeometry(0.16, 0);
  if (!haloGeo) haloGeo = new THREE.OctahedronGeometry(0.3, 1);

  const group = new THREE.Group();
  const spitter = kind === "spitter";
  const warden = kind === "warden";
  const brute = kind === "brute" || warden;
  const stalker = kind === "stalker";
  const burrower = kind === "burrower";
  const mite = kind === "mite";
  const pillar = kind === "pillar";
  const emissive = warden
    ? 0xff2a4a
    : brute || pillar
      ? 0xdd2255
      : spitter
        ? 0xc0388f
        : stalker
          ? 0xb9a8ff
          : burrower
            ? 0x9b2fd6
            : mite
              ? 0xe070ff
              : 0x7733cc;

  // One family for the planet, violet to crimson: teal is human, amber is
  // the objective, so nothing of the planet's glows amber (a spitter's
  // flare used to be the same colour as "go here").
  // Skitter: violet crown. Spitter: magenta, taller. Brute: blood-red, huge.
  // Glassy, faceted crystal: lit by what it reflects, a dim glow inside.
  // (Flat neon colour is what made them read as toys.)
  const shardMat = new THREE.MeshPhysicalMaterial({
    color: brute || pillar ? 0x2a0c14 : spitter ? 0x2a0e1f : stalker ? 0x9a94b8 : burrower ? 0x1e0c2a : mite ? 0x24102e : 0x1e1230,
    emissive,
    emissiveIntensity: 0.25,
    roughness: 0.12,
    metalness: 0.0,
    clearcoat: 1.0,
    clearcoatRoughness: 0.08,
    ior: 1.55,
    envMapIntensity: 0.5,
    flatShading: true,
  });
  // A rim of its own glow where the crystal turns away from you: the
  // silhouette reads at range in daylight (it was a dark bush on the sand)
  shardMat.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace(
      "#include <emissivemap_fragment>",
      `#include <emissivemap_fragment>
       totalEmissiveRadiance += emissive * pow(1.0 - abs(dot(normalize(normal), normalize(vViewPosition))), 3.0) * 2.0;`,
    );
  };
  const coreMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    emissive: brute ? 0xff4477 : spitter ? 0xff5fb8 : stalker ? 0xd8ccff : 0xcc66ff,
    emissiveIntensity: 2.4,
    roughness: 0.1,
    transparent: true, // fades out in the death shatter
  });
  // Dark basalt "root" collar the crystals erupt from — grounds the crown
  // so the creature reads as something breaking out of the planet, not a
  // floating cluster. Non-emissive on purpose.
  // Rooted in the planet's own rock, not black cut-outs
  const rootMat = basaltMaterial();
  // Additive halo around the core: cheap volume glow that bloom picks up.
  const haloMat = new THREE.MeshBasicMaterial({
    color: brute ? 0xff4477 : spitter ? 0xff5fb8 : stalker ? 0xd8ccff : 0xcc66ff,
    transparent: true,
    opacity: 0.07,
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

  if (pillar) {
    // A cluster of red quartz, one tall point among leaning younger ones,
    // with a bright core in its tip: the Warden's shield draws on it, and
    // it fires like a spitter. (A single hex column read as a red slab.)
    const blades: [x: number, z: number, h: number, w: number, tiltX: number, tiltZ: number, turn: number][] = [
      [0, 0, 4.3, 0.95, 0, 0.04, 0],
      [0.62, 0.18, 2.9, 0.6, 0.06, -0.3, 0.5],
      [-0.55, 0.32, 2.2, 0.5, 0.18, 0.34, 1.1],
      [0.12, -0.66, 1.7, 0.42, -0.36, 0.05, 0.3],
      [-0.42, -0.48, 1.2, 0.34, -0.3, 0.3, 0.8],
      [0.5, -0.4, 0.9, 0.3, -0.25, -0.35, 0.2],
    ];
    for (const [x, z, h, w, tx, tz, turn] of blades) {
      const s = new THREE.Mesh(pillarBlade(), shardMat);
      s.scale.set(w, h, w);
      s.position.set(x, -0.15, z);
      s.rotation.set(tx, turn, tz);
      group.add(s);
    }
    addRoots(0.7, 8, 1.15);
    addCore(4.05, 1.25);
    group.userData.muzzle = 4.05;
  } else if (burrower) {
    // Low and wide: a ring of blades around a mouth, built for coming up
    addShardRing(group, shardMat, 7, 0.45, 0.25, { x: 1.2, y: 1.1, z: 1.2 }, 0.9);
    addRoots(0.5, 8, 1.2);
    addCore(0.35, 1.2);
    group.userData.extraWidth = 0.6;
  } else if (mite) {
    addShardRing(group, shardMat, 4, 0.12, 0.3, { x: 0.6, y: 0.6, z: 0.6 }, 0.4);
    addCore(0.18, 0.55);
    group.scale.setScalar(0.45);
  } else if (brute) {
    // The skitter crown, monstrous: two staggered rings of thick shards over
    // a heavy root collar, towering over the player.
    addShardRing(group, shardMat, 8, 0.32, 0.4, { x: 1.6, y: 1.7, z: 1.6 }, 0.5);
    addShardRing(group, shardMat, 6, 0.52, 0.22, { x: 0.9, y: 0.8, z: 0.9 }, 0.85, 0.4);
    addRoots(0.55, 9, 1.5);
    addCore(0.5, 1.8);
    group.scale.setScalar(warden ? WARDEN_SCALE : BRUTE_SCALE);
    if (warden) {
      // Its shield while the pillars stand
      const shield = new THREE.Mesh(
        new THREE.SphereGeometry(1.25, 24, 16),
        new THREE.MeshBasicMaterial({
          color: 0xff8899,
          transparent: true,
          opacity: 0.25,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        }),
      );
      shield.position.y = 0.6;
      shield.visible = false;
      group.add(shield);
      group.userData.shield = shield;
    }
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
  mergeBody(group, kind, shardMat, rootMat);
  // The state machine animates scale relative to this (brutes are 2.6x)
  group.userData.baseScale = warden ? WARDEN_SCALE : brute ? BRUTE_SCALE : mite ? 0.45 : 1;

  return group;
}

/** One body of every kind, for the shader prewarm (src/core/Prewarm.ts). */
export function prewarmBodies(): THREE.Object3D[] {
  const kinds: Kind[] = ["skitter", "spitter", "brute", "stalker", "burrower", "mite", "warden", "pillar"];
  return kinds.map((k) => buildBody(k));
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
  events.emit("log:message", "THE GROUND IS MOVING — SOMETHING OLD IS RISING", "danger");
  audioManager.playCreatureAlert(group.position);
  events.emit("sound:caption", "Something vast, moving underground", group.position);
}

// --- Spitter bolts: pooled emissive projectiles, no physics bodies ---
interface Bolt {
  mesh: THREE.Mesh;
  vel: THREE.Vector3;
  life: number;
  /** Where it was fired from, for the damage-direction ring. */
  from: THREE.Vector3;
  /** Already rolled through once: it flies on past. */
  evaded?: boolean;
}
const bolts: Bolt[] = [];
let boltsFired = 0;
let boltGeo: THREE.SphereGeometry | null = null;
let boltMat: THREE.MeshBasicMaterial | null = null;

function fireBolt(from: THREE.Vector3, toward: THREE.Vector3) {
  if (!boltGeo) boltGeo = new THREE.SphereGeometry(0.16, 8, 8);
  if (!boltMat) {
    boltMat = new THREE.MeshBasicMaterial({
      color: 0xff6fc8,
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
  audioManager.playSpit(from);
}

function removeBolt(i: number) {
  renderer.scene.remove(bolts[i].mesh);
  bolts.splice(i, 1);
}

/** The live brute's health as 0–1, or null when none is up. */
export function bruteHealth(): number | null {
  for (const e of queries.creatures.entities) {
    const c = e.creature;
    if ((c?.kind === "brute" || c?.kind === "warden") && c.state !== "dying") return Math.max(0, c.hp / c.maxHp);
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

// --- The slam marker: where a heavy will land, and when ---
// An edge, a faint floor, and an inner ring that grows from the centre: the
// slam lands the moment the inner ring meets the edge. The edge flashes
// white when the spot locks.
let slamRing: THREE.Group | null = null;
let slamEdgeMat: THREE.MeshBasicMaterial | null = null;
let slamFloorMat: THREE.MeshBasicMaterial | null = null;
let slamFill: THREE.Mesh | null = null;
const SLAM_LUNGE_DIST = LUNGE_SPEED * 0.7 * LUNGE_TIME; // how far the brute travels before it lands
const _slamCenter = new THREE.Vector3();
const _slamAt = new THREE.Vector3();
const _bite = new THREE.Vector3();
const _lead = new THREE.Vector3();
const SLAM_RED = new THREE.Color(0xff4757);
const SLAM_WHITE = new THREE.Color(0xffffff);

function showSlamRing(center: THREE.Vector3, fill: number, radius = BRUTE_SLAM_RADIUS, flash = false) {
  if (!slamRing) {
    const mat = (opacity: number) =>
      new THREE.MeshBasicMaterial({
        color: 0xff4757,
        transparent: true,
        opacity,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
        fog: false,
      });
    slamEdgeMat = mat(0.9);
    slamFloorMat = mat(0.12);
    slamRing = new THREE.Group();
    const edge = new THREE.Mesh(new THREE.RingGeometry(0.91, 1, 64), slamEdgeMat);
    const floor = new THREE.Mesh(new THREE.CircleGeometry(1, 64), slamFloorMat);
    slamFill = new THREE.Mesh(new THREE.RingGeometry(0.86, 1, 64), mat(0.55));
    slamRing.add(floor, slamFill, edge);
    for (const m of slamRing.children) m.renderOrder = 5;
  }
  const up = _slamCenter.copy(center).normalize();
  slamRing.position.copy(up).multiplyScalar(drawnGroundAt(up) + 0.1);
  slamRing.quaternion.setFromUnitVectors(_zAxis, up);
  slamRing.scale.setScalar(radius);
  const f = THREE.MathUtils.clamp(fill, 0, 1);
  slamFill!.scale.setScalar(Math.max(0.02, f));
  slamEdgeMat!.color.copy(flash ? SLAM_WHITE : SLAM_RED);
  slamEdgeMat!.opacity = flash ? 1 : 0.45 + 0.5 * f;
  slamFloorMat!.opacity = 0.06 + 0.12 * f;
  if (!slamRing.parent) renderer.scene.add(slamRing);
}

function hideSlamRing() {
  if (slamRing?.parent) renderer.scene.remove(slamRing);
}

const _zAxis = new THREE.Vector3(0, 0, 1);
const _euler = new THREE.Euler();
const _tilt = new THREE.Quaternion();
const _boltFrom = new THREE.Vector3();
const _goalDir = new THREE.Vector3();
const _stepAxis = new THREE.Vector3();
const _stepQuat = new THREE.Quaternion();

/**
 * Turn the surface direction `dir` toward `goal` by at most `maxArc`
 * radians along the great circle, stopping `stopArc` short.
 */
// The creature being updated: its moves go through the physical world
let current: Entity | null = null;

function stepToward(dir: THREE.Vector3, goal: THREE.Vector3, maxArc: number, stopArc = 0.4 / PLANET_RADIUS) {
  if (current?.creature && current.creature.state !== "tunnel") {
    // On the surface: walls and steps apply, and it goes round them
    const side = current.creature.phase > Math.PI ? 1 : -1;
    walkToward(current, dir, goal, maxArc * PLANET_RADIUS, stopArc * PLANET_RADIUS, side);
    return;
  }
  const total = dir.angleTo(goal);
  if (total <= stopArc) return;
  _stepAxis.crossVectors(dir, goal);
  if (_stepAxis.lengthSq() < 1e-12) return;
  _stepAxis.normalize();
  _stepQuat.setFromAxisAngle(_stepAxis, Math.min(maxArc, total - stopArc));
  dir.applyQuaternion(_stepQuat);
}

function surfacePlace(group: THREE.Group, dir: THREE.Vector3, sink = 0) {
  // Whatever is really underfoot: terrain, the pad, a rock, a shelf deck
  group.position.copy(dir).multiplyScalar(groundRadius(dir) - sink);
}

/**
 * A fight that holds up progress: a relay or a console booting. What
 * surfaces while it is open belongs to it and must be cleared; a stalker
 * roaming the storm, or something stuck across the map from an earlier
 * fight, does not hold the relay hostage.
 */
let openGate = 0;
let gateSeq = 0;
queries.creatures.onEntityAdded.subscribe((e) => {
  if (openGate && e.creature.kind !== "stalker") e.creature.gate = openGate;
});
export function openFightGate(): number {
  openGate = ++gateSeq;
  return openGate;
}
export function closeFightGate(id: number) {
  if (openGate === id) openGate = 0;
}
/** Creatures still standing in a gated fight. */
export function gateAlive(id: number): number {
  let n = 0;
  for (const c of queries.creatures) {
    if (c.creature.gate === id && c.creature.state !== "dying") n++;
  }
  return n;
}

/** What the player must still clear: the open fight's creatures, else all. */
export function fightLeft(): number {
  return openGate ? gateAlive(openGate) + fightPending : aliveCreatureCount();
}

/** Still to come in the open fight (its later stages), counted in what is left. */
let fightPending = 0;
export function setFightPending(n: number) {
  fightPending = n;
}
/** More of the open fight is still to come up. */
export function moreToCome(): boolean {
  return fightPending > 0;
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

  audioManager.playCreatureAlert(around);
  events.emit("sound:caption", "Shrieks, surfacing", around);
  events.emit("log:message", "STORM-SPAWN SURFACING", "danger");
}

/** Damage from the arc cutter. Returns true if this hit killed it. */
function telegraphFor(kind: string, fast = false): number {
  if (kind === "warden") return fast ? WARDEN_TELEGRAPH_FAST : WARDEN_TELEGRAPH;
  return kind === "brute" ? BRUTE_TELEGRAPH : kind === "stalker" ? STALKER_CLICK : TELEGRAPH_TIME;
}

/** The big ones: slams, rings, no shove, no fall-back. */
function heavy(kind: string): boolean {
  return kind === "brute" || kind === "warden";
}

function slamRadius(kind: string): number {
  return kind === "warden" ? WARDEN_SLAM_RADIUS : BRUTE_SLAM_RADIUS;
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
  } else if (c.engaged && dist < STALKER_STRIKE_RANGE && mayAttack("stalker")) {
    c.state = "telegraph";
    c.stateTime = 0;
    audioManager.playStalkerClick(group.position); // the click says where it is
    events.emit("sound:caption", "Stalker clicking", group.position);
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

/** A creature of `kind` coming up at `dir` (spawn helpers share this). */
function addCreature(kind: Kind, dir: THREE.Vector3, hp: number, speed: number, extra: Partial<NonNullable<Entity["creature"]>> = {}) {
  const group = buildBody(kind);
  surfacePlace(group, dir, kind === "burrower" ? 0 : 0.9 * (group.userData.baseScale ?? 1));
  group.quaternion.setFromUnitVectors(UP, dir);
  renderer.scene.add(group);
  return world.add({
    name: kind,
    isCreature: true,
    object3d: group,
    creature: {
      kind,
      hp,
      maxHp: hp,
      state: "burrow",
      stateTime: 0,
      speed,
      phase: rand() * Math.PI * 2,
      hitFlash: 0,
      ...extra,
    },
  });
}

/** A direction `metres` from `center` at a random bearing. */
function scatter(center: THREE.Vector3, metres: number): THREE.Vector3 {
  const c = center.clone().normalize();
  _axis.set(0, 1, 0);
  if (Math.abs(c.dot(_axis)) > 0.9) _axis.set(1, 0, 0);
  const t1 = new THREE.Vector3().crossVectors(c, _axis).normalize();
  const t2 = new THREE.Vector3().crossVectors(c, t1).normalize();
  const a = rand() * Math.PI * 2;
  const arc = metres / PLANET_RADIUS;
  return c
    .multiplyScalar(Math.cos(arc))
    .addScaledVector(t1, Math.sin(arc) * Math.cos(a))
    .addScaledVector(t2, Math.sin(arc) * Math.sin(a))
    .normalize();
}

/** Burrowers start under the ground some way off and come for the player. */
export function spawnBurrowers(count: number, around: THREE.Vector3) {
  const n = Math.min(count, Math.max(0, MAX_ALIVE - aliveCreatureCount()));
  if (n <= 0) return;
  const waveId = registerWave(n);
  for (let i = 0; i < n; i++) {
    const e = addCreature("burrower", scatter(around, 16 + rand() * 6), BURROWER_HP, BURROWER_SPEED, {
      wave: waveId,
      engaged: true,
      lastKnown: { x: around.x, y: around.y, z: around.z },
    });
    e.creature!.state = "tunnel";
    e.object3d!.visible = false;
  }
}

/** A cloud of mites: they hiss in from close by and jam the sonar. */
export function spawnMites(count: number, around: THREE.Vector3) {
  const n = Math.min(count, Math.max(0, MAX_ALIVE + 6 - aliveCreatureCount()));
  if (n <= 0) return;
  const waveId = registerWave(n);
  const center = scatter(around, 12);
  for (let i = 0; i < n; i++) {
    addCreature("mite", scatter(center.clone().multiplyScalar(PLANET_RADIUS), 2 + rand() * 2.5), MITE_HP, MITE_SPEED, {
      wave: waveId,
      engaged: true,
    });
  }
  audioManager.playMiteHiss(around);
  events.emit("sound:caption", "Mites hissing", around);
  // Taught once a run; after that the hiss and the swarm say it
  if (!mitesTaught) events.emit("log:message", "MITES — THE SONAR WILL JAM. PULSE THEM ({pulse})", "danger");
  mitesTaught = true;
}

let mitesTaught = false;

/** The Warden rises at `at`, slowly. */
export function spawnWarden(at: THREE.Vector3) {
  addCreature("warden", at.clone().normalize(), WARDEN_HP, WARDEN_SPEED, { engaged: true, phaseReached: 1 });
}

/** Three pillars erupt around `center`, each marked on the ground first. */
function spawnPillars(center: THREE.Vector3) {
  for (let k = 0; k < 3; k++) {
    const c = center.clone().normalize();
    const dir = scatter(c.clone().multiplyScalar(PLANET_RADIUS), 7 + k * 0.4);
    // Spread them around the arena rather than at random bearings
    _axis.set(0, 1, 0);
    const t1 = new THREE.Vector3().crossVectors(c, _axis).normalize();
    const t2 = new THREE.Vector3().crossVectors(c, t1).normalize();
    const a = (k / 3) * Math.PI * 2 + rand() * 0.4;
    dir.copy(c).multiplyScalar(Math.cos(7.5 / PLANET_RADIUS))
      .addScaledVector(t1, Math.sin(7.5 / PLANET_RADIUS) * Math.cos(a))
      .addScaledVector(t2, Math.sin(7.5 / PLANET_RADIUS) * Math.sin(a))
      .normalize();
    addCreature("pillar", dir, PILLAR_HP, 0, { engaged: true, spitCooldown: 1.5 + k });
  }
}

export function wardenAlive(): boolean {
  return queries.creatures.entities.some((e) => e.creature?.kind === "warden" && e.creature.state !== "dying");
}

export function wardenShielded(): boolean {
  return queries.creatures.entities.some((e) => e.creature?.kind === "warden" && !!e.creature.shielded);
}

/** Mites within `radius` of `at` (they jam the sonar). */
export function mitesNear(at: THREE.Vector3, radius: number): number {
  let n = 0;
  for (const e of queries.creatures.entities) {
    if (e.creature?.kind === "mite" && e.creature.state !== "dying" && e.object3d!.position.distanceTo(at) < radius) n++;
  }
  return n;
}

/** The Warden's phases: pillars and a shield at two thirds, the storm at one third. */
function wardenPhases(c: NonNullable<Entity["creature"]>, group: THREE.Group) {
  const f = c.hp / c.maxHp;
  if ((c.phaseReached ?? 1) < 2 && f < 0.66) {
    c.phaseReached = 2;
    c.shielded = true;
    c.state = "shielded";
    c.stateTime = 0;
    hideSlamRing();
    spawnPillars(group.position);
    c.quakeIn = 2.5;
    c.quakeTold = false;
    events.emit("warden:phase", 2);
    events.emit("log:message", "IT RAISES CRYSTAL PILLARS — BREAK THEM TO DROP ITS SHIELD", "danger");
    audioManager.playPhaseStinger();
  } else if ((c.phaseReached ?? 1) < 3 && f < 0.33) {
    c.phaseReached = 3;
    c.speed = WARDEN_SPEED * 1.3;
    c.inhaleIn = 3;
    audioManager.playPhaseStinger();
    events.emit("warden:phase", 3);
  }
}

// --- Ripples: the ground marker for burrowers and rising pillars ---

let rippleGeo: THREE.RingGeometry | null = null;
function showRipple(group: THREE.Group, dir: THREE.Vector3, radius: number, speed: number, strength: number) {
  let ring = group.userData.ripple as THREE.Mesh | undefined;
  if (!ring) {
    rippleGeo ??= new THREE.RingGeometry(0.75, 1, 32);
    ring = new THREE.Mesh(
      rippleGeo,
      new THREE.MeshBasicMaterial({
        color: 0xffb070,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
        fog: false,
      }),
    );
    ring.renderOrder = 5;
    group.userData.ripple = ring;
  }
  if (!ring.parent) renderer.scene.add(ring);
  const g = getPlanetHeight(dir, PLANET_RADIUS);
  ring.position.copy(dir).multiplyScalar(g + shelfLift(dir, g) + 0.08);
  ring.quaternion.setFromUnitVectors(_zAxis, dir);
  const pulse = 0.5 + 0.5 * Math.sin(speed);
  ring.scale.setScalar(radius * (0.7 + pulse * 0.5));
  (ring.material as THREE.MeshBasicMaterial).opacity = Math.min(1, 0.25 + strength * 0.6) * (0.5 + pulse * 0.5);
}

function hideRipple(group: THREE.Group) {
  const ring = group.userData.ripple as THREE.Mesh | undefined;
  if (ring?.parent) renderer.scene.remove(ring);
}

/** Burrower: tunnel toward the player, tell, erupt, stay up a while, go down. */
function updateBurrower(
  c: NonNullable<Entity["creature"]>,
  group: THREE.Group,
  dt: number,
  elapsed: number,
  playerPos: THREE.Vector3,
  pc: NonNullable<Entity["playerControl"]>,
  playing: boolean,
) {
  if (c.state === "tunnel") {
    group.visible = false;
    if (!playing) return;
    const target = c.engaged ? playerPos : c.lastKnown;
    if (target) {
      _goalDir.set(target.x, target.y, target.z).normalize();
      stepToward(_dir, _goalDir, (BURROWER_SPEED * dt) / PLANET_RADIUS, 0.3 / PLANET_RADIUS);
    }
    surfacePlace(group, _dir);
    showRipple(group, _dir, 1.3, elapsed * 4, 0.2);
    // Under the player: lock on and tell
    if (c.engaged && group.position.distanceTo(playerPos) < 2.2 && c.stateTime > 1.5) {
      c.state = "telegraph";
      c.stateTime = 0;
      const p = group.position;
      c.tellAt = { x: p.x, y: p.y, z: p.z };
      audioManager.playBurrowerRumble(p);
      events.emit("sound:caption", "Rumbling underfoot", p);
    }
    return;
  }
  // exposed: up and vulnerable, then back down
  group.visible = true;
  surfacePlace(group, _dir);
  hideRipple(group);
  const rise = Math.min(1, c.stateTime / 0.25);
  group.scale.setScalar(rise);
  if (c.stateTime >= BURROWER_EXPOSED) {
    c.state = "tunnel";
    c.stateTime = 0;
    group.scale.setScalar(1);
  }
  void pc;
}

/** The burrower's tell: the ripple quickens where it will come up. */
function burrowerTell(c: NonNullable<Entity["creature"]>, group: THREE.Group, elapsed: number, playerPos: THREE.Vector3, pc: NonNullable<Entity["playerControl"]>, playing: boolean) {
  const t = c.tellAt!;
  _v2.set(t.x, t.y, t.z);
  const dir = _v2.clone().normalize();
  showRipple(group, dir, 1.6 + c.stateTime, elapsed * 22, 1);
  if (c.stateTime < BURROWER_TELL) return;
  // Erupt
  group.position.copy(_v2);
  group.visible = true;
  hideRipple(group);
  events.emit("brute:slam", { x: t.x, y: t.y, z: t.z });
  if (playing && playerPos.distanceTo(_v2) < BURROWER_HIT_RADIUS && !evaded(_v2)) {
    if (hurtPlayer(pc, BURROWER_DAMAGE, _v2, "burrower", "TAKEN FROM BELOW")) {
      // Thrown up into the air
      const up = playerPos.clone().normalize().multiplyScalar(BURROWER_THROW);
      pc.velocity = { x: pc.velocity.x + up.x, y: pc.velocity.y + up.y, z: pc.velocity.z + up.z };
      pc.grounded = false;
    }
  }
  c.state = "exposed";
  c.stateTime = 0;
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
export function dissolveStalkers(everything = false) {
  for (const e of queries.creatures.entities) {
    const c = e.creature;
    if (!c || (!everything && c.kind !== "stalker") || c.state === "dying") continue;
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

export function damageCreature(entity: Entity, amount: number, force = false, push?: THREE.Vector3): boolean {
  const c = entity.creature;
  if (!c || c.state === "dying") return false;
  c.hitFlash = 0.12;
  c.engaged = true;
  if (entity.object3d) entity.object3d.userData.punch = 1;
  // The cutter shoves the small ones back a step: hits you can see land
  if (push && !heavy(c.kind) && c.kind !== "pillar" && c.state !== "tunnel") {
    c.flinch = FLINCH_TIME;
    c.flinchDir = { x: push.x, y: push.y, z: push.z };
  }
  if (c.shielded && !force) return false; // the pillars hold its shield up
  if (c.state === "tunnel" && !force) return false; // under the ground
  if (c.state === "recover") amount *= 2; // the opening a slam leaves
  c.hp -= amount;
  if (
    c.hp > 0 &&
    (c.kind === "skitter" || c.kind === "spitter" || c.kind === "stalker") &&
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
    audioManager.playCreatureDeath(entity.object3d?.position);
    return true;
  }
  return false;
}

/**
 * The pulse: stun for `seconds` and shove `push` metres away from `from`.
 * Brutes are only staggered (half as long, no shove). Returns whether it took.
 */
/**
 * The charged shot breaks a wind-up: a small one is knocked out of it for
 * a moment, a heavy staggers and its slam never comes. True if it did.
 */
export function interruptCreature(entity: Entity): boolean {
  const c = entity.creature;
  if (c?.state === "inhale") return choke(entity);
  if (!c || (c.state !== "telegraph" && c.state !== "windup")) return false;
  if (c.kind === "burrower" || c.kind === "pillar" || c.shielded) return false;
  if (heavy(c.kind)) {
    hideSlamRing();
    c.leap = false;
    c.slamAt = undefined;
  }
  if (c.token) onLungeDone(c);
  c.token = false;
  c.state = "stunned";
  c.stateTime = 0;
  c.stunFor = heavy(c.kind) ? 0.4 : 0.6;
  return true;
}

export function stunCreature(entity: Entity, seconds: number, from: THREE.Vector3, push: number): boolean {
  const c = entity.creature;
  const body = entity.object3d;
  if (!c || !body || c.state === "dying" || c.state === "burrow") return false;
  if (c.state === "inhale") return choke(entity);
  if (c.shielded || c.kind === "pillar") return false; // rooted
  const brute = heavy(c.kind);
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
  quake = null;
  if (quakeMesh) quakeMesh.visible = false;
  crystal = null;
  crystalFx?.hide();
  wardenPull.on = false;
  audioManager.stopInhale();
  for (const entity of [...queries.creatures.entities]) {
    if (entity.object3d) renderer.scene.remove(entity.object3d);
    world.remove(entity);
  }
  for (let i = bolts.length - 1; i >= 0; i--) removeBolt(i);
}

/** Fixed-tick: AI, movement, contact drain. */
export function updateCreatureSystem(dt: number, elapsed: number) {
  tickDamageCooldown(dt);
  // The drain is heard as air pulled out through the suit, as fast as it goes
  audioManager.drainLeak(gameState.isPlaying ? drainNow / DRAIN_RATE : 0);
  drainNow = 0;
  wardenPull.on = false; // an inhale in progress sets it again below
  // Bolts and shockwaves can outlive what made them: keep ticking while any run
  if (queries.creatures.entities.length === 0 && bolts.length === 0 && !quake && !crystal) return;

  const player = queries.player.first;
  if (!player?.object3d || !player.playerControl) return;
  const playerPos = player.object3d.position;
  _playerDir.copy(playerPos).normalize();

  const playing = gameState.isPlaying;

  for (const entity of [...queries.creatures.entities]) {
    const { creature: c, object3d: group } = entity;
    current = entity;
    c.stateTime += dt;
    if (heavy(c.kind)) c.sinceSlam = (c.sinceSlam ?? 9) + dt;
    c.hitFlash = Math.max(0, c.hitFlash - dt);

    const ud = group.userData;
    // Damage flash + core pulse
    if (ud.coreMat) {
      ud.coreMat.emissiveIntensity =
        c.hitFlash > 0 ? 5.0 : 1.4 + Math.sin(elapsed * 6 + c.phase) * 0.4;
    }
    if (ud.shardMat) {
      ud.shardMat.emissive.setHex(c.hitFlash > 0 ? 0xffffff : (ud.emissive ?? 0x7733cc));
      ud.shardMat.emissiveIntensity = c.hitFlash > 0 ? 2.2 : 0.25;
    }

    // Knocked back by the last hit
    if (c.flinch && c.flinch > 0 && c.flinchDir && c.state !== "dying") {
      c.flinch = Math.max(0, c.flinch - dt);
      _fwd.set(c.flinchDir.x, c.flinchDir.y, c.flinchDir.z).projectOnPlane(_v2.copy(group.position).normalize());
      if (_fwd.lengthSq() > 1e-6) lungeStep(entity, group.position, _fwd.normalize().multiplyScalar(FLINCH_SPEED * dt));
    }

    _dir.copy(group.position).normalize();
    const distToPlayer = group.position.distanceTo(playerPos);

    // The Warden's breath comes due whatever it is doing (it slams back to
    // back up close); it draws it at its next chance
    if (c.kind === "warden" && (c.phaseReached ?? 1) >= 3 && c.state !== "inhale") c.inhaleIn = (c.inhaleIn ?? INHALE_EVERY) - dt;
    // Its first phase's line comes round on its own clock too (from when it is out of the ground)
    if (c.kind === "warden" && (c.phaseReached ?? 1) === 1 && c.state !== "crystal" && c.state !== "burrow") c.lineIn = (c.lineIn ?? 1.5) - dt;
    switch (c.state) {
      case "burrow": {
        // Rise out of the ground (the brute takes its time — let it loom)
        const burrowTime = heavy(c.kind) ? 2.4 : c.kind === "pillar" ? PILLAR_RISE : BURROW_TIME;
        if (c.kind === "pillar") showRipple(group as THREE.Group, _dir, 1.6, c.stateTime * 10, 0.5 + c.stateTime);
        const depth = 0.9 * (ud.baseScale ?? 1);
        const p = Math.min(1, c.stateTime / burrowTime);
        surfacePlace(group as THREE.Group, _dir, depth * (1 - p));
        // Breaking the crust: the burst as it comes through
        const before = (c.stateTime - dt) / burrowTime;
        if (before < 0.35 && p >= 0.35) {
          const q = group.position;
          events.emit("creature:surface", { x: q.x, y: q.y, z: q.z }, c.kind);
        }
        if (p >= 1) {
          c.state = "hunt";
          c.stateTime = 0;
          hideRipple(group as THREE.Group);
          if (c.kind === "pillar") events.emit("brute:slam", { x: group.position.x, y: group.position.y, z: group.position.z });
        }
        break;
      }

      case "tunnel":
      case "exposed": {
        updateBurrower(c, group as THREE.Group, dt, elapsed, playerPos, player.playerControl, playing);
        break;
      }

      case "shielded": {
        // Behind its pillars' shield it keeps coming, slowly, and shakes the
        // ground; the shield drops when the last pillar breaks
        let gathering = false;
        if (playing) {
          if (distToPlayer > WARDEN_SLAM_RANGE) {
            _goalDir.copy(playerPos).normalize();
            stepToward(_dir, _goalDir, (SHIELD_WALK * dt) / PLANET_RADIUS);
          }
          c.quakeIn = (c.quakeIn ?? 2.5) - dt;
          if (!c.quakeTold && c.quakeIn <= QUAKE_TELL) {
            c.quakeTold = true;
            audioManager.playSlamWindup(group.position, QUAKE_TELL);
            events.emit("sound:caption", "Warden gathering a shockwave", group.position);
          }
          gathering = !!c.quakeTold;
          if (c.quakeIn <= 0) {
            c.quakeIn = QUAKE_EVERY;
            c.quakeTold = false;
            startQuake(group.position);
          }
        }
        surfacePlace(group as THREE.Group, _dir);
        const shield = ud.shield as THREE.Mesh | undefined;
        if (shield) {
          shield.visible = true;
          // It flares as the shockwave gathers
          (shield.material as THREE.MeshBasicMaterial).opacity = gathering
            ? 0.45 + Math.abs(Math.sin(elapsed * 14)) * 0.25
            : 0.2 + Math.abs(Math.sin(elapsed * 3)) * 0.15;
        }
        if (!queries.creatures.entities.some((e) => e.creature?.kind === "pillar" && e.creature.state !== "dying")) {
          c.shielded = false;
          if (shield) shield.visible = false;
          c.state = "hunt";
          c.stateTime = 0;
          events.emit("log:message", "THE SHIELD BREAKS — CUT INTO IT", "success");
        }
        break;
      }

      case "hunt": {
        if (!playing) break;
        if (c.kind === "stalker") {
          stalk(c, group as THREE.Group, dt, playerPos, distToPlayer);
          break;
        }
        if (c.kind === "burrower") {
          // Back under (after a stun or a fall-back)
          c.state = "tunnel";
          c.stateTime = 0;
          break;
        }
        if (c.kind === "mite") {
          // Straight at the player, jittering: a cloud, not a formation
          _goalDir.copy(playerPos).normalize();
          stepToward(_dir, _goalDir, (MITE_SPEED * dt) / PLANET_RADIUS, 0.5 / PLANET_RADIUS);
          _dir.x += Math.sin(elapsed * 11 + c.phase) * 0.00012;
          _dir.z += Math.cos(elapsed * 13 + c.phase) * 0.00012;
          _dir.normalize();
          surfacePlace(group as THREE.Group, _dir);
          group.position.addScaledVector(_dir, Math.abs(Math.sin(elapsed * 17 + c.phase)) * 0.1);
          break;
        }
        if (c.kind === "warden") wardenPhases(c, group as THREE.Group);
        if (c.state !== "hunt") break;
        if (c.kind === "warden" && startInhale(c, group as THREE.Group, distToPlayer, playing)) break;
        if (c.kind === "warden" && startCrystalLine(entity, distToPlayer, playerPos, playing)) break;
        c.spitCooldown = Math.max(0, (c.spitCooldown ?? 0) - dt);

        // Head for the wave director's goal (a ring slot, a perch, the
        // player for an attacker, or where it last knew the player to be)
        // along the great circle — surface-locked movement.
        if (c.goal && c.kind !== "pillar") {
          _goalDir.set(c.goal.x, c.goal.y, c.goal.z).normalize();
          stepToward(_dir, _goalDir, (c.speed * dt) / PLANET_RADIUS);
        }
        surfacePlace(group as THREE.Group, _dir);
        // Skitter bob (pillars stand still)
        if (c.kind !== "pillar") group.position.addScaledVector(_dir, Math.abs(Math.sin(elapsed * 9 + c.phase)) * 0.16);

        if (!c.engaged) break;
        if (c.kind === "spitter" || c.kind === "pillar") {
          if (distToPlayer < SPITTER_RANGE + (c.kind === "pillar" ? 16 : 8) && c.spitCooldown <= 0 && mayAttack(c.kind)) {
            c.state = "windup";
            c.stateTime = 0;
            if (playing) {
              audioManager.playSpitWindup(group.position, SPITTER_WINDUP);
              events.emit("sound:caption", c.kind === "pillar" ? "Pillar charging" : "Spitter charging", group.position);
            }
          }
        } else if (
          (c.kind === "brute" || (c.kind === "warden" && !c.shielded)) &&
          playing &&
          distToPlayer > LEAP_MIN &&
          distToPlayer < LEAP_MAX &&
          (c.sinceSlam ?? 9) > LEAP_EVERY
        ) {
          // Kept at arm's length: it gathers and leaps
          c.state = "telegraph";
          c.stateTime = 0;
          c.leap = true;
          audioManager.playSlamWindup(group.position, LEAP_WINDUP);
          events.emit("sound:caption", c.kind === "warden" ? "Warden gathering to leap" : "Brute gathering to leap", group.position);
        } else if (
          (heavy(c.kind) || c.token) &&
          distToPlayer < (c.kind === "warden" ? WARDEN_SLAM_RANGE : c.kind === "brute" ? BRUTE_SLAM_RANGE : LUNGE_RANGE) &&
          mayAttack(c.kind)
        ) {
          c.state = "telegraph";
          c.stateTime = 0;
          if (heavy(c.kind) && playing) {
            audioManager.playSlamWindup(group.position, telegraphFor(c.kind, (c.phaseReached ?? 1) >= 3));
            events.emit("sound:caption", c.kind === "warden" ? "Warden rearing to slam" : "Brute rearing to slam", group.position);
          }
        }

        // Half-health brute calls skitter reinforcements, once
        if (c.kind === "brute" && !c.minionsSpawned && c.hp < c.maxHp / 2) {
          c.minionsSpawned = true;
          spawnWave(2, playerPos, 0, { behind: true });
          events.emit("log:message", "IT'S CALLING FOR OTHERS — BEHIND YOU", "danger");
        }
        break;
      }

      case "crystal": {
        // Rooted while it drives the line; its core burns as the crack runs out
        surfacePlace(group as THREE.Group, _dir);
        if (ud.coreMat) ud.coreMat.emissiveIntensity = 2 + 4 * Math.min(1, c.stateTime / LINE.tell);
        if (c.stateTime >= LINE.tell + 0.35) {
          c.state = "hunt";
          c.stateTime = 0;
        }
        break;
      }

      case "windup": {
        // Flare bright, then loose a bolt at the player's chest
        if (ud.coreMat) {
          ud.coreMat.emissiveIntensity = 2.4 + (c.stateTime / SPITTER_WINDUP) * 5;
        }
        if (c.stateTime >= SPITTER_WINDUP) {
          const from = group.position.clone().addScaledVector(_dir, ud.muzzle ?? 0.9);
          const target = playerPos.clone().addScaledVector(_playerDir, 1.2);
          const pv = player.playerControl.velocity;
          _lead.set(pv.x, pv.y, pv.z).projectOnPlane(_playerDir);
          target.addScaledVector(_lead, (from.distanceTo(target) / BOLT_SPEED) * BOLT_LEAD);
          if (playing) fireBolt(from, target);
          c.spitCooldown = c.kind === "pillar" ? PILLAR_COOLDOWN : SPITTER_COOLDOWN;
          if (c.kind === "spitter") onSpitterFired(c, rand); // move to a new perch before the next shot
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
        if (heavy(c.kind)) hideSlamRing();
        group.visible = true; // a stunned burrower is forced up
        hideRipple(group as THREE.Group);
        if (c.stateTime >= (c.stunFor ?? 1.5)) {
          c.state = "hunt";
          c.stateTime = 0;
        }
        break;
      }

      case "telegraph": {
        if (c.kind === "burrower") {
          burrowerTell(c, group as THREE.Group, elapsed, playerPos, player.playerControl, playing);
          break;
        }
        // Wind up: crouch and flare. This is the dodge window.
        const telegraphTime = c.leap ? LEAP_WINDUP : telegraphFor(c.kind, (c.phaseReached ?? 1) >= 3);
        if (heavy(c.kind)) {
          // The ring fills toward its edge: impact is the moment it meets it
          const total = telegraphTime + (c.leap ? LEAP_TIME : LUNGE_TIME);
          if (c.leap) {
            // A leap's ring follows the player's feet until it jumps
            showSlamRing(playerPos, c.stateTime / total, leapRadius(c.kind));
          } else {
            // A slam's lands a lunge's length toward the player
            const toPlayer = playerPos.clone().sub(group.position);
            const reach = Math.min(SLAM_LUNGE_DIST, toPlayer.length());
            showSlamRing(group.position.clone().addScaledVector(toPlayer.normalize(), reach), c.stateTime / total, slamRadius(c.kind));
          }
        }
        if (c.stateTime >= telegraphTime) {
          c.state = "lunge";
          c.stateTime = 0;
          c.bitten = false;
          const lunge = playerPos.clone().sub(group.position).normalize();
          c.lungeDir = { x: lunge.x, y: lunge.y, z: lunge.z };
          if (heavy(c.kind)) {
            // Committed: the ring locks where it will land, with a crack
            const at = c.leap
              ? playerPos.clone()
              : group.position.clone().addScaledVector(lunge, Math.min(SLAM_LUNGE_DIST, distToPlayer));
            c.slamAt = { x: at.x, y: at.y, z: at.z };
            if (c.leap) {
              c.leapFrom = { x: group.position.x, y: group.position.y, z: group.position.z };
              // It comes down just short of the ring's centre, its body in
              // front of the player rather than on them (the slam still
              // covers the whole ring)
              const short = at.clone().addScaledVector(lunge, -(footprint(entity) + 0.7));
              c.leapTo = { x: short.x, y: short.y, z: short.z };
            }
            audioManager.playSlamLock(at);
          }
        }
        break;
      }

      case "lunge": {
        if (c.leap && c.leapFrom && c.leapTo && c.slamAt) {
          // Up and over: an arc from where it stood to the locked ring
          const t = Math.min(1, c.stateTime / LEAP_TIME);
          _v2.set(c.leapFrom.x, c.leapFrom.y, c.leapFrom.z).normalize();
          _goalDir.set(c.leapTo.x, c.leapTo.y, c.leapTo.z).normalize();
          _dir.copy(_v2).lerp(_goalDir, t).normalize();
          surfacePlace(group as THREE.Group, _dir);
          group.position.addScaledVector(_dir, Math.sin(Math.PI * t) * 3.5);
          _slamAt.set(c.slamAt.x, c.slamAt.y, c.slamAt.z);
          showSlamRing(_slamAt, (LEAP_WINDUP + c.stateTime) / (LEAP_WINDUP + LEAP_TIME), leapRadius(c.kind), c.stateTime < 0.08);
          if (t < 1) break;
          const p = group.position;
          events.emit("brute:slam", { x: p.x, y: p.y, z: p.z });
          hideSlamRing();
          if (playing && _slamAt.distanceTo(playerPos) < leapRadius(c.kind) && !evaded(_slamAt)) {
            const pc = player.playerControl;
            const warden = c.kind === "warden";
            const hit = hurtPlayer(
              pc,
              warden ? WARDEN_SLAM_DAMAGE : BRUTE_SLAM_DAMAGE,
              p,
              "slam",
              warden ? "THE WARDEN CAME DOWN ON YOU" : "CRUSHED BY THE SCAR'S GUARDIAN",
            );
            if (hit) knockback(pc, playerPos, p);
          }
          c.leap = false;
          c.leapFrom = c.leapTo = c.slamAt = undefined;
          c.sinceSlam = 0;
          c.state = "recover";
          c.stateTime = 0;
          c.recoverFor = LEAP_RECOVER;
          break;
        }
        const lungeSpeed = heavy(c.kind) ? LUNGE_SPEED * 0.7 : LUNGE_SPEED;
        if (heavy(c.kind) && c.slamAt) {
          _slamAt.set(c.slamAt.x, c.slamAt.y, c.slamAt.z);
          const tt = telegraphFor(c.kind, (c.phaseReached ?? 1) >= 3);
          showSlamRing(_slamAt, (tt + c.stateTime) / (tt + LUNGE_TIME), slamRadius(c.kind), c.stateTime < 0.08);
        }
        if (c.lungeDir) {
          _fwd.set(c.lungeDir.x, c.lungeDir.y, c.lungeDir.z).multiplyScalar(lungeSpeed * dt);
          // A lunge into rock stops at the rock
          if (!lungeStep(entity, group.position, _fwd)) c.lungeDir = undefined;
          // Keep clamped to the surface
          _dir.copy(group.position).normalize();
          surfacePlace(group as THREE.Group, _dir);
        }
        if (c.kind === "skitter" && !c.bitten && playing && group.position.distanceTo(playerPos) < BITE_REACH) {
          c.bitten = true;
          if (!evaded(group.position)) {
            hurtPlayer(player.playerControl, BITE_DAMAGE, group.position, "contact", "SUIT BREACHED BY STORM-SPAWN");
          }
          // It lets go and hops back out of reach
          c.lungeDir = undefined;
          _bite.copy(group.position).sub(playerPos);
          c.flinch = BITE_HOP;
          c.flinchDir = { x: _bite.x, y: _bite.y, z: _bite.z };
        }
        if (c.stateTime >= LUNGE_TIME) {
          // Brute slam lands as an AoE — being inside the radius when it
          // hits the ground is the mistake the telegraph warned about
          if (heavy(c.kind)) {
            const p = group.position;
            events.emit("brute:slam", { x: p.x, y: p.y, z: p.z });
            hideSlamRing();
            c.slamAt = undefined;
          }
          if (heavy(c.kind) && playing && distToPlayer < slamRadius(c.kind) && !evaded(group.position)) {
            const slamDamage = c.kind === "warden" ? WARDEN_SLAM_DAMAGE : BRUTE_SLAM_DAMAGE;
            const pc = player.playerControl;
            const reason = c.kind === "warden" ? "THE WARDEN CRUSHED YOU" : "CRUSHED BY THE SCAR'S GUARDIAN";
            if (hurtPlayer(pc, slamDamage, group.position, "slam", reason)) knockback(pc, playerPos, group.position);
          }
          if (c.kind === "stalker") {
            if (playing && distToPlayer < STALKER_HIT_RADIUS && !evaded(group.position)) {
              hurtPlayer(player.playerControl, STALKER_STRIKE, group.position, "stalker", "TAKEN BY A STALKER IN THE STORM");
            }
            // Strike and fade: back off into the storm before the next one
            c.state = "retreat";
            c.stateTime = 0;
            break;
          }
          onLungeDone(c); // the next skitter gets its turn
          if (c.kind === "brute" || c.kind === "warden") {
            // Spent: the opening the slam paid for
            c.sinceSlam = 0;
            c.state = "recover";
            c.stateTime = 0;
            c.recoverFor = c.kind === "warden" ? WARDEN_RECOVER : BRUTE_RECOVER;
            break;
          }
          c.state = "hunt";
          c.stateTime = 0;
        }
        break;
      }

      case "inhale": {
        // It draws breath (the tell), then pulls the air and the player in
        surfacePlace(group as THREE.Group, _dir);
        const pulling = c.stateTime >= INHALE_TELL;
        const base = ud.baseScale ?? 1;
        const k = pulling ? 1 : c.stateTime / INHALE_TELL;
        group.scale.setScalar(base * (1 + 0.07 * k)); // the chest swells
        if (ud.coreMat) ud.coreMat.emissiveIntensity = pulling ? 6 + Math.sin(elapsed * 30) : 2.4 + k * 3.6;
        if (pulling) inhaleDust(group as THREE.Group);
        if (pulling && playing) {
          wardenPull.on = true;
          wardenPull.center.copy(group.position);
          wardenPull.reach = INHALE_REACH;
          wardenPull.stopAt = footprint(entity) + 1.2;
          if (distToPlayer < INHALE_REACH && !playerInvulnerable()) {
            const pc = player.playerControl;
            const before = pc.oxygen;
            drainNow += INHALE_DRAIN;
            pc.oxygen = Math.max(0, pc.oxygen - INHALE_DRAIN * damageMultiplier() * dt);
            events.emit("player:oxygen:changed", pc.oxygen, pc.maxOxygen);
            reportRate("contact", INHALE_DRAIN * damageMultiplier());
            reportLoss("contact", before - pc.oxygen);
            damageFeedback(INHALE_DRAIN * dt, group.position);
            if (pc.oxygen <= 0) endRun("THE WARDEN BREATHED YOUR AIR");
          }
        }
        if (c.stateTime >= INHALE_TELL + INHALE_TIME) {
          group.scale.setScalar(base);
          c.inhaleIn = INHALE_EVERY;
          c.state = "hunt";
          c.stateTime = 0;
        }
        break;
      }

      case "recover": {
        // Rooted and slumped, the core open and blazing: every hit counts
        // double until it gathers itself
        if (ud.coreMat) ud.coreMat.emissiveIntensity = 5 + Math.sin(elapsed * 18) * 1.5;
        surfacePlace(group as THREE.Group, _dir);
        const base = ud.baseScale ?? 1;
        group.scale.set(1.08 * base, 0.86 * base, 1.08 * base);
        if (c.stateTime >= (c.recoverFor ?? BRUTE_RECOVER)) {
          c.state = "hunt";
          c.stateTime = 0;
          group.scale.setScalar(base);
        }
        break;
      }

      case "dying": {
        if (heavy(c.kind)) hideSlamRing();
        hideRipple(group as THREE.Group);
        group.visible = true;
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
          // They are thrown out of the body, each its own way, and land
          const drops = c.vanish || c.kind === "mite" ? 0 : c.kind === "warden" ? 6 : heavy(c.kind) ? 3 : 1;
          const up = group.position.clone().normalize();
          const from = group.position.clone().addScaledVector(up, 0.6 * (ud.baseScale ?? 1));
          const t1 = new THREE.Vector3(0, 1, 0).cross(up);
          if (t1.lengthSq() < 1e-4) t1.set(1, 0, 0).cross(up);
          t1.normalize();
          const t2 = new THREE.Vector3().crossVectors(up, t1);
          for (let k = 0; k < drops; k++) {
            const a = c.phase * 3.7 + k * 2.4;
            const out = 2.2 + ((k * 0.37 + c.phase) % 1) * 1.6;
            const toss = new THREE.Vector3()
              .addScaledVector(t1, Math.cos(a) * out)
              .addScaledVector(t2, Math.sin(a) * out)
              .addScaledVector(up, 5.6 + (k % 3) * 0.6);
            createO2Shard(from, toss);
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
        const facing = (ud.facing ??= group.quaternion.clone()) as THREE.Quaternion;
        facing.slerp(_quat, 1 - Math.exp(-10 * dt));
        // Gait: lean into the run and sway with each stride, so they
        // scuttle instead of sliding across the ground like pucks
        let speed = 0;
        if (ud.prevPos) speed = _v2.copy(group.position).sub(ud.prevPos).projectOnPlane(_dir).length() / dt;
        const gait = (ud.gait = THREE.MathUtils.lerp(ud.gait ?? 0, Math.min(1, speed / 5), 1 - Math.exp(-8 * dt)));
        const heavyBody = heavy(c.kind) || c.kind === "pillar";
        const sway = Math.sin(elapsed * (heavyBody ? 5 : 15) + c.phase) * (heavyBody ? 0.05 : 0.11) * gait;
        _euler.set(-0.2 * gait, 0, sway);
        group.quaternion.copy(facing).multiply(_tilt.setFromEuler(_euler));
      }
      // Telegraph crouch (relative to the kind's base scale)
      const base = ud.baseScale ?? 1;
      if (c.state === "telegraph") {
        const telegraphTime = telegraphFor(c.kind, (c.phaseReached ?? 1) >= 3);
        const s = 1 - 0.25 * Math.sin((c.stateTime / telegraphTime) * Math.PI);
        group.scale.set(1.15 * base, s * base, 1.15 * base);
      } else {
        group.scale.setScalar(base);
      }
    }
    // Hit punch: a quick swell that settles, on top of whatever pose (the
    // states that don't pose the scale each tick start from the base)
    if (ud.punch > 0.01 && c.kind !== "burrower") {
      const posed = SCALE_POSED.has(c.state);
      if (!posed) group.scale.setScalar(ud.baseScale ?? 1);
      group.scale.multiplyScalar(1 + 0.14 * ud.punch);
      ud.punch *= Math.exp(-dt / 0.05);
      if (ud.punch <= 0.01 && !posed) group.scale.setScalar(ud.baseScale ?? 1);
    }

    // Wedged: it wants to get somewhere and the rock won't let it. A
    // crystal creature can go under: it sinks and vents again near the
    // player. (A wave whose last creature was stuck never ended, and the
    // relay it guarded never came online.)
    if ((c.state === "hunt" || c.state === "retreat") && c.goal && WALKERS.has(c.kind)) {
      _v2.set(c.goal.x, c.goal.y, c.goal.z);
      const wants = _v2.distanceTo(group.position) > 2.5;
      let moved = c.speed * dt;
      if (ud.prevPos) {
        _fwd.copy(group.position).sub(ud.prevPos);
        moved = _fwd.projectOnPlane(_dir).length();
      }
      if (wants && moved < c.speed * dt * 0.25) c.stuckFor = (c.stuckFor ?? 0) + dt;
      else c.stuckFor = Math.max(0, (c.stuckFor ?? 0) - dt * 2);
      if (c.stuckFor > STUCK_LIMIT) revent(entity, playerPos);
    }
    (ud.prevPos ??= new THREE.Vector3()).copy(group.position);

    if (c.kind === "stalker") stalkerVisibility(c, ud, dt, elapsed);

    // Contact drain: the storm-spawn breathes your O₂ out of the suit
    if (
      playing &&
      c.engaged &&
      c.kind !== "stalker" &&
      c.kind !== "burrower" &&
      c.kind !== "pillar" &&
      (c.state === "hunt" || c.state === "lunge" || c.state === "telegraph") &&
      // Touching the body, not an invisible aura round it (a brute's used
      // to reach 4.4 m, nearly three metres past its skin)
      distToPlayer < Math.min(DRAIN_RANGE * (ud.baseScale ?? 1), footprint(entity) + 1.0) &&
      !playerInvulnerable() // rolled through the swarm, nothing gets a grip
    ) {
      const pc = player.playerControl;
      const before = pc.oxygen;
      const rate = (c.kind === "mite" ? MITE_DRAIN : heavy(c.kind) ? HEAVY_DRAIN : DRAIN_RATE) * (mercy > 0 ? 0.5 : 1);
      drainNow += rate;
      pc.oxygen = Math.max(0, pc.oxygen - rate * damageMultiplier() * dt);
      events.emit("player:oxygen:changed", pc.oxygen, pc.maxOxygen);
      reportRate("contact", rate * damageMultiplier());
      reportLoss("contact", before - pc.oxygen);
      damageFeedback(rate * dt, group.position);
      if (pc.oxygen <= 0) {
        endRun("SUIT BREACHED BY STORM-SPAWN");
      }
    }
  }

  current = null;
  // Spread out, keep out of the player, and move the bodies to match
  settleCreatures(playing ? playerPos : null, (e) => {
    _dir.copy(e.object3d!.position).normalize();
    surfacePlace(e.object3d as THREE.Group, _dir);
  });

  // --- Bolts: integrate, collide with player or ground, expire ---
  for (let i = bolts.length - 1; i >= 0; i--) {
    const b = bolts[i];
    b.life -= dt;
    _boltFrom.copy(b.mesh.position);
    b.mesh.position.addScaledVector(b.vel, dt);

    if (b.life <= 0) {
      removeBolt(i);
      continue;
    }
    // Ground and anything built on it: a rock or the pad stops a bolt
    _dir.copy(b.mesh.position).normalize();
    const groundR = getPlanetHeight(_dir, PLANET_RADIUS);
    if (b.mesh.position.length() <= groundR + 0.15 || segmentHitsWorld(_boltFrom, b.mesh.position)) {
      removeBolt(i);
      continue;
    }
    // Player hit; a bolt rolled under flies on past
    if (playing && !b.evaded && b.mesh.position.distanceTo(playerPos) < BOLT_HIT_RADIUS) {
      if (evaded(b.mesh.position)) {
        b.evaded = true;
        continue;
      }
      hurtPlayer(player.playerControl, BOLT_DAMAGE, b.from, "bolt", "SUIT BREACHED BY STORM-SPAWN");
      removeBolt(i);
    }
  }

  updateQuake(dt, player.playerControl, playerPos, playing);
  updateCrystalLine(dt, player.playerControl, playerPos, playing);
}

// --- The Warden's first verb: the crystal line (phase 1) ---

let crystal: { from: THREE.Vector3; tangent: THREE.Vector3; len: number; t: number; resolved: boolean; bursts: number; shattered: boolean } | null = null;
let crystalFx: CrystalLineFx | null = null;
/** Crystal lines cast this run, and how each one came out (tests). */
export const crystalStats = { lines: 0, hits: 0, misses: 0, last: null as null | { along: number; lateral: number; feet: number; on: boolean } };
const _cl = new THREE.Vector3();
const _clV = new THREE.Vector3();

/** Test-only: the ground point a fraction of the way along the line now running. */
export function debugCrystalPoint(f: number): { x: number; y: number; z: number } | null {
  if (!crystal) return null;
  const p = linePoint(crystal.from, crystal.tangent, f * crystal.len, PLANET_RADIUS, new THREE.Vector3());
  p.multiplyScalar(groundRadius(p));
  return { x: p.x, y: p.y, z: p.z };
}

/** In reach and its line due: it roots and drives one at where the player stands. */
function startCrystalLine(entity: Entity, distToPlayer: number, playerPos: THREE.Vector3, playing: boolean): boolean {
  const c = entity.creature!;
  const group = entity.object3d as THREE.Group;
  if (!playing || (c.phaseReached ?? 1) !== 1 || c.shielded || crystal) return false;
  if ((c.lineIn ?? 1.5) > 0 || distToPlayer < LINE.min || distToPlayer > LINE.max) return false;
  const centre = group.position.clone().normalize();
  const toward = playerPos.clone().normalize().sub(centre).projectOnPlane(centre);
  if (toward.lengthSq() < 1e-10) return false;
  toward.normalize();
  // It starts at the Warden's feet and runs a little past the player
  const start = footprint(entity) + 0.6;
  const from = linePoint(centre, toward, start, PLANET_RADIUS, new THREE.Vector3());
  const th = start / PLANET_RADIUS;
  const tangent = toward.clone().multiplyScalar(Math.cos(th)).addScaledVector(centre, -Math.sin(th)).normalize();
  const len = THREE.MathUtils.clamp(distToPlayer - start + 3, 8, 16);
  crystal = { from, tangent, len, t: 0, resolved: false, bursts: 0, shattered: false };
  crystalFx ??= new CrystalLineFx(renderer.scene);
  crystalFx.lay(from, tangent, len, PLANET_RADIUS, groundRadius);
  crystalStats.lines++;
  c.state = "crystal";
  c.stateTime = 0;
  c.lineIn = LINE.every;
  audioManager.playCrystalLineTell(group.position, LINE.tell);
  events.emit("sound:caption", "Warden driving crystal through the ground", group.position);
  return true;
}

/** Run the line: the crack, the spikes bursting up along it, the hit where it meets the player, the shatter. */
function updateCrystalLine(dt: number, pc: NonNullable<Entity["playerControl"]>, playerPos: THREE.Vector3, playing: boolean) {
  if (!crystal || !crystalFx) return;
  const L = crystal;
  const prev = L.t;
  L.t += dt;
  const front = (L.t - LINE.tell) * LINE.speed;
  // Heard where the front is: as it leaves the Warden, half way, at the end
  const marks = [0, L.len * 0.5, L.len];
  while (L.bursts < marks.length && front >= marks[L.bursts]) {
    linePoint(L.from, L.tangent, marks[L.bursts], PLANET_RADIUS, _cl);
    _cl.multiplyScalar(groundRadius(_cl));
    audioManager.playCrystalBurst(_cl, L.bursts);
    L.bursts++;
  }
  // The hit: decided as the front passes where the player is along it
  if (!L.resolved && front >= 0) {
    const { along, lateral } = lineCoords(L.from, L.tangent, playerPos, PLANET_RADIUS);
    if (front >= THREE.MathUtils.clamp(along, 0, L.len)) {
      L.resolved = true;
      _cl.copy(playerPos).normalize();
      const feet = playerPos.length() - 0.8 - groundRadius(_cl);
      const on = along >= -0.3 && along <= L.len + 0.3 && Math.abs(lateral) < LINE.width / 2 + 0.3 && feet < LINE.clear;
      crystalStats.last = { along: +along.toFixed(2), lateral: +lateral.toFixed(2), feet: +feet.toFixed(2), on };
      linePoint(L.from, L.tangent, THREE.MathUtils.clamp(along, 0, L.len), PLANET_RADIUS, _clV);
      _clV.multiplyScalar(groundRadius(_clV));
      if (playing && on && !evaded(_clV)) {
        if (hurtPlayer(pc, LINE.damage, _clV, "slam", "IMPALED ON THE WARDEN'S CRYSTAL")) {
          knockback(pc, playerPos, _clV);
          crystalStats.hits++;
        } else crystalStats.misses++;
      } else crystalStats.misses++;
    }
  }
  // Dust and splinters where each spike breaks the ground
  for (const i of crystalFx.draw(L.t, prev)) {
    const at = crystalFx.spikeAt(i);
    if (!at || i % 2) continue;
    _clV.copy(at).normalize().multiplyScalar(4 + Math.random() * 3);
    spawnMote(at, _clV, i % 4 ? 0x8a6a50 : 0xff5a70, 0.8);
  }
  if (!L.shattered && L.t > crystalFx.lifetime - 0.45) {
    L.shattered = true;
    linePoint(L.from, L.tangent, L.len * 0.5, PLANET_RADIUS, _cl);
    audioManager.playCrystalShatter(_cl.multiplyScalar(groundRadius(_cl)));
  }
  if (L.t > crystalFx.lifetime) {
    crystal = null;
    crystalFx.hide();
  }
}

// --- The Warden's verbs: the shockwave (phase 2) and the inhale (phase 3) ---

/** The shockwave running out along the ground, if one is. */
let quake: { center: THREE.Vector3; t1: THREE.Vector3; t2: THREE.Vector3; r: number; hit: boolean } | null = null;
let quakeMesh: THREE.InstancedMesh | null = null;
/** Shockwaves loosed this run (tests). */
export let quakeCount = 0;
const _qDir = new THREE.Vector3();
const _qX = new THREE.Vector3();
const _qZ = new THREE.Vector3();
const _qM = new THREE.Matrix4();
const _qS = new THREE.Vector3();
const _qP = new THREE.Vector3();
const _qQ = new THREE.Quaternion();

function startQuake(at: THREE.Vector3) {
  const center = at.clone().normalize();
  const ref = Math.abs(center.y) > 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0);
  const t1 = new THREE.Vector3().crossVectors(center, ref).normalize();
  const t2 = new THREE.Vector3().crossVectors(center, t1).normalize();
  quake = { center, t1, t2, r: 2, hit: false };
  quakeCount++;
  audioManager.playSlam(at, 1.6);
  events.emit("warden:quake");
  if (!quakeMesh) {
    quakeMesh = new THREE.InstancedMesh(
      new THREE.BoxGeometry(1, 1, 1),
      new THREE.MeshBasicMaterial({
        color: 0xff2a4a,
        transparent: true,
        opacity: 0.6,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }),
      QUAKE_SEGMENTS,
    );
    quakeMesh.frustumCulled = false;
    quakeMesh.renderOrder = 3;
    renderer.scene.add(quakeMesh);
  }
  quakeMesh.visible = true;
}

/** Run the ring out over the ground, and throw the player if it meets them on it. */
function updateQuake(dt: number, pc: NonNullable<Entity["playerControl"]>, playerPos: THREE.Vector3, playing: boolean) {
  if (!quake || !quakeMesh) return;
  const q = quake;
  const prevR = q.r;
  q.r += QUAKE_SPEED * dt;
  if (q.r >= QUAKE_REACH) {
    quake = null;
    quakeMesh.visible = false;
    return;
  }
  // Where the player stands from its centre, along the ground
  _qDir.copy(playerPos).normalize();
  const d = Math.acos(THREE.MathUtils.clamp(_qDir.dot(q.center), -1, 1)) * PLANET_RADIUS;
  if (playing && !q.hit && d >= prevR - QUAKE_BAND * 0.5 && d < q.r + QUAKE_BAND * 0.5) {
    q.hit = true;
    if (!pc.grounded) {
      events.emit("warden:quakecleared"); // jumped it
    } else if (evaded(playerPos)) {
      events.emit("warden:quakecleared"); // rolled through it
    } else {
      _qP.copy(q.center).multiplyScalar(PLANET_RADIUS);
      if (hurtPlayer(pc, QUAKE_DAMAGE, _qP, "slam", "THE WARDEN'S SHOCKWAVE THREW YOU")) knockback(pc, playerPos, _qP);
    }
  }
  // The ring hugs the ground: each segment set on the surface under it
  const theta = q.r / PLANET_RADIUS;
  const seg = ((2 * Math.PI * q.r) / QUAKE_SEGMENTS) * 1.15;
  const fade = 1 - q.r / QUAKE_REACH;
  (quakeMesh.material as THREE.MeshBasicMaterial).opacity = 0.65 * fade;
  for (let i = 0; i < QUAKE_SEGMENTS; i++) {
    const a = (i / QUAKE_SEGMENTS) * Math.PI * 2;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    _qDir
      .copy(q.center)
      .multiplyScalar(Math.cos(theta))
      .addScaledVector(q.t1, ca * Math.sin(theta))
      .addScaledVector(q.t2, sa * Math.sin(theta))
      .normalize();
    const h = groundRadius(_qDir);
    _qP.copy(_qDir).multiplyScalar(h + 0.35);
    // Along the ring, up, and out from the centre
    _qX.copy(q.t1).multiplyScalar(-sa).addScaledVector(q.t2, ca).projectOnPlane(_qDir).normalize();
    _qZ.crossVectors(_qX, _qDir);
    _qM.makeBasis(_qX, _qDir, _qZ);
    _qQ.setFromRotationMatrix(_qM);
    _qS.set(seg, 0.7 + 0.5 * fade, 0.3);
    _qM.compose(_qP, _qQ, _qS);
    quakeMesh.setMatrixAt(i, _qM);
  }
  quakeMesh.instanceMatrix.needsUpdate = true;
}

/** Dust drawn in from all round it toward its core, so the pull can be seen. */
const _mote = new THREE.Vector3();
const _moteV = new THREE.Vector3();
const _moteCore = new THREE.Vector3();
function inhaleDust(group: THREE.Group) {
  // (Math.random: the seeded rand() keeps spawns reproducible; dust must not use it up)
  const core = group.userData.core as THREE.Object3D | undefined;
  if (core) core.getWorldPosition(_moteCore);
  else _moteCore.copy(group.position);
  const up = _qDir.copy(group.position).normalize();
  const t1 = _qX.set(0, 1, 0).cross(up);
  if (t1.lengthSq() < 1e-6) t1.set(1, 0, 0).cross(up);
  t1.normalize();
  const t2 = _qZ.crossVectors(up, t1);
  for (let i = 0; i < 3; i++) {
    const a = Math.random() * Math.PI * 2;
    const r = 4 + Math.random() * 10;
    _mote
      .copy(group.position)
      .addScaledVector(t1, Math.cos(a) * r)
      .addScaledVector(t2, Math.sin(a) * r)
      .addScaledVector(up, 0.3 + Math.random() * 2.2);
    _moteV.copy(_moteCore).sub(_mote).normalize().multiplyScalar(13).addScaledVector(up, 2.2);
    spawnMote(_mote, _moteV, 0x8a6a50, 1);
  }
}

/** Last phase: when its breath is due and the player in reach, it starts to draw it. */
function startInhale(c: NonNullable<Entity["creature"]>, group: THREE.Group, distToPlayer: number, playing: boolean): boolean {
  if ((c.phaseReached ?? 1) < 3 || !playing) return false;
  if ((c.inhaleIn ?? INHALE_EVERY) > 0 || distToPlayer > INHALE_REACH) return false;
  c.state = "inhale";
  c.stateTime = 0;
  hideSlamRing();
  audioManager.playInhale(group.position, INHALE_TELL, INHALE_TIME);
  events.emit("sound:caption", "The Warden drawing breath", group.position);
  events.emit("warden:inhale");
  return true;
}

/** A pulse or a charged shot into its breath: it chokes, kneels, and opens. */
function choke(entity: Entity): boolean {
  const c = entity.creature!;
  const group = entity.object3d as THREE.Group;
  group.scale.setScalar(group.userData.baseScale ?? 1);
  c.state = "recover";
  c.stateTime = 0;
  c.recoverFor = CHOKE_TIME;
  c.inhaleIn = INHALE_EVERY;
  audioManager.stopInhale();
  audioManager.playCoreCrack(group.position);
  events.emit("warden:choke");
  events.emit("log:message", "IT CHOKES ON ITS OWN BREATH — CUT INTO IT", "success");
  return true;
}

/** Test-only: the shockwaves loosed, whether it pulls, and how far the player is from it. */
export function wardenDebug() {
  const w = queries.creatures.entities.find((e) => e.creature?.kind === "warden" && e.creature.state !== "dying");
  const p = queries.player.first?.object3d?.position;
  return {
    quakes: quakeCount,
    lines: crystalStats.lines,
    lineHits: crystalStats.hits,
    lineMisses: crystalStats.misses,
    lineActive: !!crystal,
    lineLast: crystalStats.last,
    lineNow: crystal && p ? { ...lineCoords(crystal.from, crystal.tangent, p, PLANET_RADIUS), t: +crystal.t.toFixed(2) } : null,
    pulling: wardenPull.on,
    state: w?.creature?.state ?? null,
    dist: w && p ? +w.object3d!.position.distanceTo(p).toFixed(2) : null,
  };
}

/** Test-only: the pulse lands on the Warden (wherever the player is). */
export function debugPulseWarden(): string | null {
  const w = queries.creatures.entities.find((e) => e.creature?.kind === "warden" && e.creature.state !== "dying");
  const p = queries.player.first?.object3d?.position;
  if (!w || !p) return null;
  stunCreature(w, 1.5, p, 0);
  return w.creature!.state;
}

/** A hit that lands inside the roll's invulnerable window misses: counted, and felt. */
function evaded(from: THREE.Vector3): boolean {
  if (!playerInvulnerable()) return false;
  dodge.evaded++;
  events.emit("player:evaded", { x: from.x, y: from.y, z: from.z });
  return true;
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
  mercy = Math.max(0, mercy - dt);
}

/**
 * After a real hit the suit has a moment's grace: no second hit lands and
 * the drain halves. A slam, two bolts and the drain used to all land in
 * the same second, and the player never knew which one killed them.
 */
const MERCY_TIME = 0.5;
let mercy = 0;
/** O₂ per second the bodies touching the player pulled out this tick. */
let drainNow = 0;

/**
 * One hit on the suit (a slam, a strike, a bolt, an eruption). Returns
 * false if the grace window turned it away. A real hit stops the world for
 * a beat, shakes the view and thuds through the suit.
 */
function hurtPlayer(
  pc: NonNullable<Entity["playerControl"]>,
  amount: number,
  from: THREE.Vector3,
  cause: O2Cause,
  death: string,
): boolean {
  if (mercy > 0) return false;
  const before = pc.oxygen;
  pc.oxygen = Math.max(0, pc.oxygen - amount * damageMultiplier());
  events.emit("player:oxygen:changed", pc.oxygen, pc.maxOxygen);
  reportLoss(cause, before - pc.oxygen);
  events.emit("o2:delta", pc.oxygen - before);
  damageFeedback(amount, from, true);
  if (amount >= 8) {
    mercy = MERCY_TIME;
    hitStop(0.07);
    events.emit("player:hit", amount, { x: from.x, y: from.y, z: from.z });
    audioManager.playPlayerHit(amount, from);
  }
  if (pc.oxygen <= 0) endRun(death);
  return true;
}

/** A slam throws the player out of it: out along the ground and up a little. */
const _kbUp = new THREE.Vector3();
const _kbAway = new THREE.Vector3();
function knockback(pc: NonNullable<Entity["playerControl"]>, playerPos: THREE.Vector3, from: THREE.Vector3) {
  const up = _kbUp.copy(playerPos).normalize();
  const away = _kbAway.copy(playerPos).sub(from).projectOnPlane(up);
  if (away.lengthSq() < 1e-4) away.set(1, 0, 0).projectOnPlane(up);
  // Replace the vertical part (the downward ground stick would cancel the
  // lift and the throw would die on the ground in half a metre)
  const v = pc.velocity;
  const vUp = v.x * up.x + v.y * up.y + v.z * up.z;
  away.normalize().multiplyScalar(10).addScaledVector(up, 4 - vUp);
  pc.velocity = { x: v.x + away.x, y: v.y + away.y, z: v.z + away.z };
  pc.grounded = false;
  pc.knocked = 0.3;
}
