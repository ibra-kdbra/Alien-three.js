import * as THREE from "three";
import RAPIER from "@dimforge/rapier3d-compat";
import { world, queries } from "../World";
import { events } from "../../utils/EventBus";
import { physicsManager } from "../../managers/PhysicsManager";
import { interactionGroups, GROUP_WORLD } from "../../core/CollisionGroups";
import { renderer } from "../../core/Renderer";
import { getPlanetHeight } from "./PlanetFactory";
import { BEACON_DIRECTIONS } from "./BeaconFactory";
import { activeChapter } from "../../campaign";

/**
 * Oxygen canisters scattered across the planet. They turn every traverse into
 * a routing decision — detour for air, or push straight for the beacon? —
 * and make survival feel earned instead of just a timer.
 *
 * Seeded RNG: the same canister field generates every run, so routes learned
 * in one attempt stay valid in the next.
 */
function mulberry32(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const PICKUP_COUNT = 26;
const OXYGEN_AMOUNT = 30;

export function createPickups(planetRadius: number) {
  const rand = mulberry32(777);
  const pole = new THREE.Vector3(0, 1, 0);

  // Shared geometry/material across all canisters
  const tankGeo = new THREE.CapsuleGeometry(0.16, 0.42, 4, 10);
  const tankMat = new THREE.MeshStandardMaterial({
    color: 0xe8eef2,
    roughness: 0.35,
    metalness: 0.6,
  });
  const bandGeo = new THREE.CylinderGeometry(0.17, 0.17, 0.1, 10);
  const bandMat = new THREE.MeshStandardMaterial({
    color: 0x33ddff,
    emissive: 0x33ddff,
    emissiveIntensity: 1.6,
    roughness: 0.3,
  });
  const capGeo = new THREE.CylinderGeometry(0.06, 0.09, 0.1, 8);
  const capMat = new THREE.MeshStandardMaterial({
    color: 0x3d434d,
    roughness: 0.5,
    metalness: 0.6,
  });

  let placed = 0;
  while (placed < PICKUP_COUNT) {
    const dir = new THREE.Vector3(
      rand() - 0.5,
      rand() - 0.5,
      rand() - 0.5,
    ).normalize();

    // Keep clear of the landing zone (start with full O2 anyway) and don't
    // stack directly on beacon sites (those already refill).
    if (dir.dot(pole) > 0.9) continue;
    if (BEACON_DIRECTIONS.some((b) => dir.dot(b) > 0.995)) continue;

    const height = getPlanetHeight(dir, planetRadius);
    const pos = dir.clone().multiplyScalar(height + 0.45);

    const group = new THREE.Group();
    group.position.copy(pos);
    group.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);

    const tank = new THREE.Mesh(tankGeo, tankMat);
    tank.castShadow = true;
    group.add(tank);

    const band = new THREE.Mesh(bandGeo, bandMat);
    band.position.y = 0.05;
    group.add(band);

    const cap = new THREE.Mesh(capGeo, capMat);
    cap.position.y = 0.32;
    group.add(cap);

    renderer.scene.add(group);

    world.add({
      name: `O2Canister_${placed}`,
      isPickup: true,
      object3d: group,
      pickup: {
        amount: OXYGEN_AMOUNT,
        collected: false,
        bobPhase: rand() * Math.PI * 2,
        kind: "o2",
      },
    });

    placed++;
  }
}

// O₂ shards: dropped by killed storm-spawn. Aggression sustains the suit.
const SHARD_OXYGEN = 8;
let shardGeo: THREE.OctahedronGeometry | null = null;
let shardMat: THREE.MeshStandardMaterial | null = null;
let shardCounter = 0;

/** A shard at `position`; with `toss` it is thrown (world velocity) and lands on its own. */
export function createO2Shard(position: THREE.Vector3, toss?: THREE.Vector3) {
  if (!shardGeo) shardGeo = new THREE.OctahedronGeometry(0.18, 0);
  if (!shardMat) {
    shardMat = new THREE.MeshStandardMaterial({
      color: 0x66eeff,
      emissive: 0x33ddff,
      emissiveIntensity: 2.2,
      roughness: 0.15,
    });
  }

  const dir = position.clone().normalize();
  const group = new THREE.Group();
  group.position.copy(position).addScaledVector(dir, toss ? 0 : 0.4);
  group.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);

  const shard = new THREE.Mesh(shardGeo, shardMat);
  shard.scale.y = 1.6;
  group.add(shard);

  renderer.scene.add(group);

  world.add({
    name: `O2Shard_${shardCounter++}`,
    isPickup: true,
    object3d: group,
    pickup: {
      amount: SHARD_OXYGEN,
      collected: false,
      bobPhase: (shardCounter * 1.7) % (Math.PI * 2),
      kind: "o2",
      toss: toss ? { x: toss.x, y: toss.y, z: toss.z } : undefined,
    },
  });
}

const DATAPAD_OXYGEN = 10;

/**
 * Meridian crew data pads — optional lore drops at fixed landmarks. Each one
 * plays a transmission and tops up a little oxygen, so curiosity pays.
 */
export function createDataPads(planetRadius: number) {
  const slabGeo = new THREE.BoxGeometry(0.34, 0.05, 0.48);
  const slabMat = new THREE.MeshStandardMaterial({
    color: 0x2a2f38,
    roughness: 0.4,
    metalness: 0.7,
  });
  const screenGeo = new THREE.PlaneGeometry(0.26, 0.38);
  const screenMat = new THREE.MeshStandardMaterial({
    color: 0xffaa44,
    emissive: 0xffaa44,
    emissiveIntensity: 1.8,
    side: THREE.DoubleSide,
  });

  activeChapter().world.dataPads.forEach((pad, i) => {
    const dir = pad.dir.clone();
    const height = getPlanetHeight(dir, planetRadius);
    const pos = dir.clone().multiplyScalar(height + 0.5);

    const group = new THREE.Group();
    group.position.copy(pos);
    group.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);

    const slab = new THREE.Mesh(slabGeo, slabMat);
    slab.rotation.x = -0.45; // tilted, like it was dropped
    slab.castShadow = true;
    group.add(slab);

    const screen = new THREE.Mesh(screenGeo, screenMat);
    screen.rotation.x = -Math.PI / 2;
    screen.position.y = 0.03;
    slab.add(screen);

    renderer.scene.add(group);

    world.add({
      name: `DataPad_${i}`,
      isPickup: true,
      object3d: group,
      pickup: {
        amount: DATAPAD_OXYGEN,
        collected: false,
        bobPhase: i * 1.3,
        kind: "datapad",
        loreIndex: i,
      },
    });
  });
}

/**
 * Seat each data pad on whatever is solid under it: a shelf, a floor plate,
 * a deck. Placed by terrain height alone, two sat inside built rock where
 * nobody could reach them and their DATA marker pointed into a cliff. A ray
 * only sees colliders once the physics world has stepped, so this waits for
 * the world to be ready.
 */
const _padRay = new RAPIER.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: -1, z: 0 });
const SOLID = interactionGroups(GROUP_WORLD, GROUP_WORLD);
events.on("world:ready", () => {
  const w = physicsManager.world;
  if (!w) return;
  for (const e of queries.pickups) {
    if (e.pickup.kind !== "datapad" || e.pickup.collected) continue;
    const at = e.object3d.position;
    const n = at.clone().normalize();
    // From a little above: high enough to find a floor plate built over the
    // terrain, low enough not to land on top of a crystal spire
    const from = at.clone().addScaledVector(n, 3.5);
    _padRay.origin = { x: from.x, y: from.y, z: from.z };
    _padRay.dir = { x: -n.x, y: -n.y, z: -n.z };
    const hit = w.castRay(_padRay, 8, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, SOLID);
    if (hit) at.copy(from).addScaledVector(n, 0.4 - hit.timeOfImpact);
  }
});
