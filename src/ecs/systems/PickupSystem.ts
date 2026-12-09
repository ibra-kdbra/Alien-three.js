import * as THREE from "three";
import RAPIER from "@dimforge/rapier3d-compat";
import { queries, world } from "../World";
import { events } from "../../utils/EventBus";
import { renderer } from "../../core/Renderer";
import { gameState } from "../../core/GameState";
import { physicsManager } from "../../managers/PhysicsManager";
import { interactionGroups, GROUP_WORLD } from "../../core/CollisionGroups";
import { spawnImpact } from "./ParticleSystem";
import type { Entity } from "../components";

/**
 * Pickups (fixed tick) and their idle animation (render tick).
 * Two kinds: oxygen (canisters on the ground, shards from kills) and
 * Meridian data pads (lore, routed to the MissionManager via
 * datapad:collected).
 *
 * Oxygen comes to the suit: inside a few metres a canister or a shard
 * lifts and flies in, faster and faster, and is taken when it reaches the
 * chest. A shard is thrown out of the creature that dies, bounces once and
 * lies there glowing until you come close. Data pads you pick up yourself:
 * they are something a person left, not loot.
 */

const COLLECT_RADIUS = 2.0; // walking right over one
const TAKE_RADIUS = 0.9; // a pulled one is taken when it reaches the chest
const MAGNET_CANISTER = 4.5;
const MAGNET_SHARD = 7;
const PULL_ACCEL = 46; // m/s²
const PULL_MAX = 24; // faster than a sprint: it always catches you
const PULL_LIFT = 3.2; // the little hop as it lets go of the ground
const CHEST = 0.3; // above the capsule's centre
const TOSS_GRAVITY = 22;
const SETTLE_HEIGHT = 0.35; // a shard's centre above the ground it lies on
const LAND_GRACE = 0.6; // seconds in the air before the magnet may take it

const GROUND = interactionGroups(GROUP_WORLD, GROUP_WORLD);
const _ray = new RAPIER.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0 });
const _n = new THREE.Vector3();
const _chest = new THREE.Vector3();
const _to = new THREE.Vector3();
const _v = new THREE.Vector3();
const _tan = new THREE.Vector3();

type Pickup = NonNullable<Entity["pickup"]>;
const isShard = (e: Entity) => !!e.name?.startsWith("O2Shard");

/** The pickup's simulated position (moving ones are interpolated for drawing). */
function simPos(e: Entity): THREE.Vector3 {
  const ud = e.object3d!.userData;
  return (ud.sim as THREE.Vector3 | undefined) ?? e.object3d!.position;
}

/** Start simulating it: the drawn position follows from here on. */
function track(e: Entity): THREE.Vector3 {
  const ud = e.object3d!.userData;
  if (!ud.sim) {
    ud.sim = e.object3d!.position.clone();
    ud.prev = e.object3d!.position.clone();
  }
  return ud.sim as THREE.Vector3;
}

/** A tossed shard falls under gravity, bounces once and settles. */
function fly(e: Entity, p: Pickup, dt: number) {
  const pos = track(e);
  const vel = _v.set(p.toss!.x, p.toss!.y, p.toss!.z);
  _n.copy(pos).normalize();
  if (!p.airborne) {
    // Killed on its way up out of the rock: the shard starts at the surface
    _ray.origin = { x: pos.x + _n.x * 4, y: pos.y + _n.y * 4, z: pos.z + _n.z * 4 };
    _ray.dir = { x: -_n.x, y: -_n.y, z: -_n.z };
    const top = physicsManager.world?.castRay(_ray, 8, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, GROUND);
    const floor = top ? pos.length() + 4 - top.timeOfImpact + 0.2 : 0;
    if (top && pos.length() < floor) pos.addScaledVector(_n, floor - pos.length());
  }
  vel.addScaledVector(_n, -TOSS_GRAVITY * dt);
  pos.addScaledVector(vel, dt);
  p.airborne = (p.airborne ?? 0) + dt;

  // The ground under it (terrain, a shelf, a deck: whatever is solid)
  _n.copy(pos).normalize();
  _ray.origin = { x: pos.x + _n.x * 1.5, y: pos.y + _n.y * 1.5, z: pos.z + _n.z * 1.5 };
  _ray.dir = { x: -_n.x, y: -_n.y, z: -_n.z };
  const hit = physicsManager.world?.castRay(_ray, 4, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, GROUND);
  const rest = hit ? pos.length() + 1.5 - hit.timeOfImpact + SETTLE_HEIGHT : null;
  const up = vel.dot(_n);
  if (rest !== null && pos.length() <= rest && up < 0) {
    pos.addScaledVector(_n, rest - pos.length());
    _tan.copy(vel).addScaledVector(_n, -up).multiplyScalar(0.45);
    if (-up > 3) {
      vel.copy(_tan).addScaledVector(_n, -up * 0.3); // one small bounce
    } else {
      p.toss = undefined; // lies where it fell
      return;
    }
  } else if (p.airborne > 3) {
    p.toss = undefined; // fell somewhere odd: stop where it is
    return;
  }
  p.toss!.x = vel.x;
  p.toss!.y = vel.y;
  p.toss!.z = vel.z;
}

/** Drawn in to the chest, faster and faster, homing as the player moves. */
function pull(e: Entity, p: Pickup, dt: number, chest: THREE.Vector3): boolean {
  const pos = track(e);
  if (!p.vel) {
    _n.copy(pos).normalize();
    p.vel = { x: _n.x * PULL_LIFT, y: _n.y * PULL_LIFT, z: _n.z * PULL_LIFT };
    p.pull = 0;
  }
  p.pull = (p.pull ?? 0) + dt;
  const vel = _v.set(p.vel.x, p.vel.y, p.vel.z);
  _to.copy(chest).sub(pos);
  const dist = _to.length();
  if (dist < TAKE_RADIUS || dist < vel.length() * dt) return true;
  _to.divideScalar(dist);
  vel.addScaledVector(_to, PULL_ACCEL * dt);
  // Steer the speed it has onto the line, so it comes in rather than orbits
  const speed = Math.min(PULL_MAX, vel.length());
  vel.lerp(_tan.copy(_to).multiplyScalar(speed), 1 - Math.exp(-10 * dt));
  vel.clampLength(0, PULL_MAX);
  pos.addScaledVector(vel, dt);
  p.vel.x = vel.x;
  p.vel.y = vel.y;
  p.vel.z = vel.z;
  // Never more than a second and a half in the air
  return p.pull > 1.5;
}

function collect(entity: Entity) {
  const player = queries.player.first!;
  const pc = player.playerControl;
  const { pickup, object3d } = entity;
  if (!pickup || !object3d) return;
  pickup.collected = true;

  const before = pc.oxygen;
  pc.oxygen = Math.min(pc.maxOxygen, pc.oxygen + pickup.amount);
  events.emit("player:oxygen:changed", pc.oxygen, pc.maxOxygen);
  if (pc.oxygen > before) events.emit("o2:delta", pc.oxygen - before);

  // A little burst where it went in
  const at = simPos(entity);
  _n.copy(at).normalize();
  const datapad = pickup.kind === "datapad";
  spawnImpact(at, _n, datapad ? 0xffaa44 : 0x66eeff, datapad ? 10 : 7, 2.4);

  if (datapad) {
    events.emit("datapad:collected", pickup.loreIndex ?? 0);
    events.emit("log:message", "MERIDIAN DATA PAD RECOVERED", "success");
  } else {
    events.emit("pickup:collected", pickup.amount);
    if (isShard(entity)) events.emit("shard:collected");
  }

  renderer.scene.remove(object3d);
  world.remove(entity);
}

/** Fixed tick: tossed shards fly, nearby oxygen is drawn in, contact collects. */
export function updatePickupSystem(dt: number) {
  const player = queries.player.first;
  if (!player) return;
  const playerPos = player.object3d.position;
  _chest.copy(playerPos).normalize().multiplyScalar(CHEST).add(playerPos);
  const playing = gameState.isPlaying;

  for (const entity of [...queries.pickups.entities]) {
    const { pickup, object3d } = entity;
    if (!pickup || !object3d || pickup.collected) continue;
    const ud = object3d.userData;
    if (ud.prev) (ud.prev as THREE.Vector3).copy(ud.sim as THREE.Vector3);

    if (pickup.toss) {
      fly(entity, pickup, dt);
      if ((pickup.airborne ?? 0) < LAND_GRACE) continue;
    }
    if (!playing) continue;

    const pos = simPos(entity);
    const dist = pos.distanceTo(playerPos);
    const magnet = pickup.kind === "datapad" ? 0 : isShard(entity) ? MAGNET_SHARD : MAGNET_CANISTER;
    if (pickup.vel || dist < magnet) {
      pickup.toss = undefined;
      if (pull(entity, pickup, dt, _chest)) collect(entity);
    } else if (dist < COLLECT_RADIUS) {
      collect(entity);
    }
  }
}

/** Render tick: moving pickups drawn between ticks; resting ones bob and spin. */
export function updatePickupVisuals(delta: number, elapsed: number, alpha = 1) {
  for (const entity of queries.pickups) {
    const { pickup, object3d } = entity;
    if (pickup.collected) continue;
    const ud = object3d.userData;
    if (ud.sim) object3d.position.lerpVectors(ud.prev as THREE.Vector3, ud.sim as THREE.Vector3, alpha);

    // In flight it tumbles and stops bobbing; on the ground it bobs along
    // the local up (the group is aligned to the surface normal)
    const flying = !!(pickup.toss || pickup.vel);
    const t = elapsed * 1.8 + pickup.bobPhase;
    const bob = flying ? 0 : Math.sin(t) * 0.12;
    for (const child of object3d.children) {
      if (child.userData.baseY === undefined) child.userData.baseY = child.position.y;
      child.position.y = child.userData.baseY + bob;
    }
    object3d.rotateY((flying ? 9 : 0.8) * delta);
    // Shrinks into the suit over the last stretch
    if (pickup.vel) {
      const d = object3d.position.distanceTo(_chest);
      object3d.scale.setScalar(THREE.MathUtils.clamp(d / 2.5, 0.35, 1));
    }
  }
}
