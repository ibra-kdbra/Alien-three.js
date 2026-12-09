import * as THREE from "three";
import RAPIER from "@dimforge/rapier3d-compat";
import { world, queries } from "../World";
import type { Entity } from "../components";
import { renderer } from "../../core/Renderer";
import { physicsManager } from "../../managers/PhysicsManager";
import { events } from "../../utils/EventBus";
import { snapTransform } from "./PhysicsSystem";
import {
  GROUP_DEBRIS,
  GROUP_WORLD,
  interactionGroups,
} from "../../core/CollisionGroups";
import { getPlanetHeight } from "../factories/PlanetFactory";
import { PLANET_RADIUS } from "../../core/Constants";

/**
 * Pooled dynamic rigid-body debris — the first (and only) dynamic bodies in
 * the game. Strictly visual: nothing gameplay-side ever reads a debris
 * transform, so the deterministic smoke suites are untouched by however the
 * chunks happen to tumble.
 *
 * Physics contract:
 *  - World gravity is {0,0,0}; each awake chunk gets a radial gravity
 *    impulse (m·g·dt toward the planet center) every fixed tick. Sleeping
 *    bodies are left alone or they would never settle.
 *  - Collision groups: member DEBRIS, filter WORLD|DEBRIS. The pair test
 *    fails against the player capsule (filter excludes PLAYER's bit), so
 *    debris can never block the character controller; the camera boom's
 *    shape-cast filters DEBRIS out on its side.
 *  - Pool slots reuse their ECS entity, so the interpolation snapshot map
 *    stays bounded, and every (re)spawn calls snapTransform() — the
 *    documented teleport contract.
 */

const MAX_DEBRIS = 40;
const DEBRIS_GRAVITY = 18.0;
const TTL = 9;
const SLEEP_DESPAWN = 3.0;
const KICK_RANGE = 0.9;
const KICK_MIN_SPEED = 2.0;

interface Slot {
  entity: Entity;
  body: RAPIER.RigidBody;
  mesh: THREE.Mesh;
  mat: THREE.MeshStandardMaterial;
  ttl: number;
  sleepTime: number;
  active: boolean;
}

let pool: Slot[] | null = null;
let chunkGeo: THREE.TetrahedronGeometry | null = null;

// Dedicated stream so pebble placement can't perturb the planet-gen or
// creature-spawn sequences (determinism).
let seed = 9917;
function rand() {
  seed |= 0;
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

const _v = new THREE.Vector3();
const _up = new THREE.Vector3();

function makeSlot(): Slot {
  const body = physicsManager.world.createRigidBody(
    RAPIER.RigidBodyDesc.dynamic()
      .setLinearDamping(0.2)
      .setAngularDamping(0.7)
      .setCanSleep(true)
      .setEnabled(false),
  );
  physicsManager.world.createCollider(
    RAPIER.ColliderDesc.ball(0.09)
      .setDensity(2.0)
      .setRestitution(0.3)
      .setFriction(0.9)
      .setCollisionGroups(
        interactionGroups(GROUP_DEBRIS, GROUP_WORLD | GROUP_DEBRIS),
      ),
    body,
  );
  const mat = new THREE.MeshStandardMaterial({
    color: 0x8a6a52,
    roughness: 0.85,
    metalness: 0.05,
    flatShading: true,
  });
  const mesh = new THREE.Mesh(chunkGeo!, mat);
  mesh.visible = false;
  mesh.castShadow = false;
  renderer.scene.add(mesh);
  const entity = world.add({
    name: "Debris",
    isDebris: true,
    object3d: mesh,
    rigidBody: body,
  });
  return { entity, body, mesh, mat, ttl: 0, sleepTime: 0, active: false };
}

function ensurePool() {
  if (pool) return;
  chunkGeo = new THREE.TetrahedronGeometry(0.12, 0);
  pool = Array.from({ length: MAX_DEBRIS }, makeSlot);

  events.on("creature:shatter", (pos, kind) => {
    const brute = kind === "brute";
    spawnDebris(
      _v.set(pos.x, pos.y, pos.z),
      brute ? 10 : 5,
      brute ? 0x5a1a2a : kind === "spitter" ? 0x4a3018 : 0x342244,
      brute ? 7 : 4.5,
    );
  });
  events.on("brute:slam", (pos) => {
    spawnDebris(_v.set(pos.x, pos.y, pos.z), 8, 0x4a3a30, 6);
    wakeNear(_v, 6);
  });
}

function acquire(): Slot | null {
  if (!pool) return null;
  let oldest: Slot | null = null;
  for (const s of pool) {
    if (!s.active) return s;
    if (!oldest || s.ttl < oldest.ttl) oldest = s;
  }
  return oldest; // steal the oldest live chunk rather than skipping the burst
}

function release(s: Slot) {
  s.active = false;
  s.mesh.visible = false;
  s.body.setEnabled(false);
}

function wakeNear(center: THREE.Vector3, radius: number) {
  if (!pool) return;
  for (const s of pool) {
    if (!s.active) continue;
    const t = s.body.translation();
    const dx = t.x - center.x;
    const dy = t.y - center.y;
    const dz = t.z - center.z;
    const d2 = dx * dx + dy * dy + dz * dz;
    if (d2 < radius * radius && d2 > 1e-6) {
      const d = Math.sqrt(d2);
      const k = (2.5 * (1 - d / radius)) / d;
      s.body.applyImpulse({ x: dx * k, y: dy * k + 0.8, z: dz * k }, true);
    }
  }
}

/** Burst `count` chunks outward+upward from a world position. */
export function spawnDebris(
  pos: THREE.Vector3,
  count: number,
  color: number,
  speed = 5,
) {
  ensurePool();
  _up.copy(pos).normalize();
  for (let i = 0; i < count; i++) {
    const s = acquire();
    if (!s) return;
    s.body.setEnabled(true);
    s.body.setTranslation({ x: pos.x, y: pos.y + 0.2, z: pos.z }, true);
    _v.set(rand() * 2 - 1, rand() * 2 - 1, rand() * 2 - 1)
      .normalize()
      .addScaledVector(_up, 1.3)
      .normalize()
      .multiplyScalar(speed * (0.6 + rand() * 0.8));
    s.body.setLinvel(_v, true);
    s.body.setAngvel(
      { x: rand() * 8 - 4, y: rand() * 8 - 4, z: rand() * 8 - 4 },
      true,
    );
    const scl = 0.7 + rand() * 0.9;
    s.mesh.scale.setScalar(scl);
    s.mat.color.setHex(color);
    s.mesh.visible = true;
    s.ttl = TTL;
    s.sleepTime = 0;
    s.active = true;
    snapTransform(s.entity);
  }
}

/**
 * Kickable pebbles scattered on the surface around a point (the landing
 * mesa). Spawned asleep so they cost nothing until the player runs through.
 */
export function scatterPebbles(center: THREE.Vector3, count = 10) {
  ensurePool();
  const centerDir = center.clone().normalize();
  for (let i = 0; i < count; i++) {
    const s = acquire();
    if (!s) return;
    // Random tangent offset 10.5-18m from the center point: off the
    // landing pad (its deck reaches 8 m, the masts 9 m), never inside a collider
    _v.set(rand() * 2 - 1, rand() * 2 - 1, rand() * 2 - 1)
      .projectOnPlane(centerDir)
      .normalize()
      .multiplyScalar(10.5 + rand() * 7.5);
    const dir = center.clone().add(_v).normalize();
    const h = getPlanetHeight(dir, PLANET_RADIUS);
    dir.multiplyScalar(h + 0.1);
    s.body.setEnabled(true);
    s.body.setTranslation({ x: dir.x, y: dir.y, z: dir.z }, true);
    s.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
    s.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    s.body.sleep();
    const scl = 0.5 + rand() * 0.5;
    s.mesh.scale.setScalar(scl);
    s.mat.color.setHex(0x7a5f4a);
    s.mesh.visible = true;
    s.ttl = Infinity; // ambient pebbles persist until disturbed
    s.sleepTime = 0;
    s.active = true;
    snapTransform(s.entity);
  }
}

/** Fixed tick: radial gravity, player kick, lifetime. */
export function updateDebrisSystem(dt: number) {
  if (!pool) return;
  const player = queries.player.first;
  const playerPos = player?.object3d?.position ?? null;
  const pv = player?.playerControl?.velocity;
  const playerSpeed = pv ? Math.hypot(pv.x, pv.y, pv.z) : 0;

  for (const s of pool) {
    if (!s.active) continue;

    if (s.ttl !== Infinity) {
      s.ttl -= dt;
      if (s.ttl <= 0) {
        release(s);
        continue;
      }
      // Shrink out over the last half second instead of popping
      if (s.ttl < 0.5) s.mesh.scale.multiplyScalar(Math.max(0.01, s.ttl / 0.5));
    }

    if (s.body.isSleeping()) {
      if (s.ttl !== Infinity) {
        s.sleepTime += dt;
        if (s.sleepTime > SLEEP_DESPAWN) {
          release(s);
          continue;
        }
      }
    } else {
      s.sleepTime = 0;
      const t = s.body.translation();
      const invLen = 1 / Math.hypot(t.x, t.y, t.z);
      const f = DEBRIS_GRAVITY * s.body.mass() * dt;
      s.body.applyImpulse(
        { x: -t.x * invLen * f, y: -t.y * invLen * f, z: -t.z * invLen * f },
        true,
      );
    }

    // Manual kick: debris ignores the player capsule (see collision groups),
    // so a fast player plowing through a chunk shoves it along their motion.
    if (playerPos && pv && playerSpeed > KICK_MIN_SPEED) {
      const t = s.body.translation();
      const dx = t.x - playerPos.x;
      const dy = t.y - playerPos.y;
      const dz = t.z - playerPos.z;
      if (dx * dx + dy * dy + dz * dz < KICK_RANGE * KICK_RANGE) {
        const k = 0.35;
        s.body.applyImpulse(
          { x: pv.x * k, y: pv.y * k + 0.5, z: pv.z * k },
          true,
        );
        if (s.ttl === Infinity) s.ttl = TTL; // disturbed pebbles now expire
      }
    }
  }
}
