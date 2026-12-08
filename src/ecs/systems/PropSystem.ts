import * as THREE from "three";
import RAPIER from "@dimforge/rapier3d-compat";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { world, queries } from "../World";
import { renderer } from "../../core/Renderer";
import { physicsManager } from "../../managers/PhysicsManager";
import { audioManager } from "../../managers/AudioManager";
import { events } from "../../utils/EventBus";
import { snapTransform } from "./PhysicsSystem";
import { ALL_GROUPS, GROUP_HITBOX, GROUP_PROP, interactionGroups } from "../../core/CollisionGroups";
import { crateTexture } from "../../utils/ProceduralTexture";

/**
 * Loose cargo: crates and gas canisters unloaded beside the ship. They are
 * real dynamic bodies. The player shoves them by walking into them (the
 * character controller hands its momentum on), a shot knocks them, the
 * pulse and a slam throw them about, creatures barge through them.
 *
 * Like the debris, they fall toward the planet's centre by an impulse each
 * tick while awake, and are left alone asleep so a stack can settle.
 */

const PROP_GRAVITY = 22; // the player's own fall
const CLANK_SPEED = 2.6; // a change of speed this sharp is a knock you hear

interface Prop {
  body: RAPIER.RigidBody;
  mesh: THREE.Mesh;
  lastV: THREE.Vector3;
  quiet: number; // seconds before it may clank again
  /** How far from its centre the player's capsule touches it. */
  reach: number;
}
const props: Prop[] = [];
const byCollider = new Map<number, Prop>();
const _v = new THREE.Vector3();
const _p = new THREE.Vector3();

type Kind = "crate" | "smallCrate" | "canister";
let crateMat: THREE.MeshStandardMaterial | null = null;
let canMat: THREE.MeshStandardMaterial | null = null;
function materials() {
  if (!crateMat) {
    const t = crateTexture({ base: "#4b5348", title: "AURA-9", line: "FIELD KIT // THIS SIDE UP", tag: "LOT 22-C", seed: 77 });
    crateMat = new THREE.MeshStandardMaterial({ map: t.map, bumpMap: t.bump, bumpScale: 0.01, roughness: 0.62, metalness: 0.45 });
    canMat = new THREE.MeshStandardMaterial({ color: 0xd06a28, roughness: 0.45, metalness: 0.5 });
  }
  return { crate: crateMat, can: canMat! };
}

function spawn(kind: Kind, at: THREE.Vector3, q: THREE.Quaternion) {
  const m = materials();
  let mesh: THREE.Mesh;
  let collider: RAPIER.ColliderDesc;
  let reach = 0.4;
  if (kind === "canister") {
    mesh = new THREE.Mesh(new THREE.CylinderGeometry(0.26, 0.26, 0.92, 18), m.can);
    // A dark cap and valve on top
    const cap = new THREE.Mesh(
      new THREE.CylinderGeometry(0.14, 0.2, 0.12, 14),
      new THREE.MeshStandardMaterial({ color: 0x2a2c30, roughness: 0.5, metalness: 0.8 }),
    );
    cap.position.y = 0.52;
    mesh.add(cap);
    collider = RAPIER.ColliderDesc.cylinder(0.46, 0.26).setDensity(55);
    reach = 0.26;
  } else {
    const s = kind === "crate" ? [0.9, 0.7, 0.7] : [0.6, 0.5, 0.55];
    mesh = new THREE.Mesh(new RoundedBoxGeometry(s[0], s[1], s[2], 2, 0.04), m.crate);
    collider = RAPIER.ColliderDesc.cuboid(s[0] / 2, s[1] / 2, s[2] / 2).setDensity(kind === "crate" ? 60 : 45);
    reach = Math.hypot(s[0], s[2]) / 2 - 0.08;
  }
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  renderer.scene.add(mesh);

  const body = physicsManager.world.createRigidBody(
    RAPIER.RigidBodyDesc.dynamic()
      .setTranslation(at.x, at.y, at.z)
      .setRotation({ x: q.x, y: q.y, z: q.z, w: q.w })
      .setLinearDamping(0.25)
      .setAngularDamping(0.7),
  );
  const c = physicsManager.world.createCollider(
    collider
      .setFriction(0.5)
      .setRestitution(0.08)
      .setCollisionGroups(interactionGroups(GROUP_PROP, ALL_GROUPS & ~GROUP_HITBOX)),
    body,
  );
  body.sleep();
  const entity = world.add({ object3d: mesh, rigidBody: body });
  snapTransform(entity);
  const prop: Prop = { body, mesh, lastV: new THREE.Vector3(), quiet: 0, reach };
  props.push(prop);
  byCollider.set(c.handle, prop);
}

/**
 * Unload the cargo on the far side of the ship from where the player wakes
 * up: a stacked pair of crates, singles, and gas canisters, one on its side.
 * `origin` is the deck centre, `up` the pad's normal; the pad is built on
 * world axes at the pole, which is the frame these offsets are written in.
 */
export function unloadCargo(origin: THREE.Vector3, up: THREE.Vector3, deck: number) {
  const lay: [Kind, number, number, number, number, number][] = [
    // kind, x, z, lift above the deck, yaw, roll
    ["crate", -4.9, 1.2, 0.35, 0.2, 0],
    ["crate", -5.0, 1.25, 1.06, -0.15, 0],
    ["crate", -5.95, 0.05, 0.35, 0.6, 0],
    ["smallCrate", -4.5, -0.35, 0.25, 1.1, 0],
    ["canister", -5.6, -1.45, 0.47, 0, 0],
    ["canister", -5.05, -1.8, 0.47, 0.8, 0],
    ["canister", -3.95, 2.75, 0.27, 0.4, Math.PI / 2],
  ];
  const q = new THREE.Quaternion();
  const e = new THREE.Euler();
  const align = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), up);
  for (const [kind, x, z, lift, yaw, roll] of lay) {
    _p.set(x, deck + lift, z).applyQuaternion(align).add(origin);
    e.set(0, yaw, roll, "YXZ");
    q.setFromEuler(e).premultiply(align);
    spawn(kind, _p, q);
  }
}

/** The prop a collider belongs to, if it is one. */
function propOf(collider: RAPIER.Collider): Prop | undefined {
  return byCollider.get(collider.handle);
}

/** A shot struck something: if it was cargo, knock it along the beam. */
export function knockProp(collider: RAPIER.Collider, dir: THREE.Vector3, at: THREE.Vector3, impulse: number): boolean {
  const p = propOf(collider);
  if (!p) return false;
  p.body.applyImpulseAtPoint({ x: dir.x * impulse, y: dir.y * impulse, z: dir.z * impulse }, { x: at.x, y: at.y, z: at.z }, true);
  return true;
}

/** Throw every prop within `radius` of `from` outward (and a little up). */
export function shoveProps(from: THREE.Vector3, radius: number, impulse: number) {
  const up = _v.copy(from).normalize();
  for (const p of props) {
    const t = p.body.translation();
    _p.set(t.x - from.x, t.y - from.y, t.z - from.z);
    const d = _p.length();
    if (d > radius) continue;
    const k = impulse * (1 - d / radius) * p.body.mass();
    _p.normalize().addScaledVector(up, 0.6).normalize().multiplyScalar(k);
    p.body.applyImpulse({ x: _p.x, y: _p.y, z: _p.z }, true);
    p.body.applyTorqueImpulse({ x: (Math.random() - 0.5) * k * 0.2, y: 0, z: (Math.random() - 0.5) * k * 0.2 }, true);
  }
}

events.on("brute:slam", (pos) => shoveProps(_v.set(pos.x, pos.y, pos.z).clone(), 7, 6));

const PLAYER_RADIUS = 0.4;
const PUSH_SHARE = 0.85; // a pushed crate moves at this share of the walk
const _up = new THREE.Vector3();
const _pv = new THREE.Vector3();

/**
 * Walking into cargo pushes it ahead of you. The character controller
 * hands some momentum on by itself, but against deck friction in this
 * gravity that left a crate creeping a few centimetres while the player
 * slid round it; leaning on it should move it at nearly walking pace.
 */
function pushFromPlayer(p: Prop, player: THREE.Vector3, vel: { x: number; y: number; z: number }) {
  const t = p.body.translation();
  _up.copy(player).normalize();
  _pv.set(vel.x, vel.y, vel.z);
  _pv.addScaledVector(_up, -_pv.dot(_up)); // along the ground
  const speed = _pv.length();
  if (speed < 0.8) return;
  _p.set(t.x - player.x, t.y - player.y, t.z - player.z);
  const along = _p.dot(_up);
  if (along < -1.2 || along > 1.0) return; // above or below the player
  _p.addScaledVector(_up, -along);
  const d = _p.length();
  if (d > p.reach + PLAYER_RADIUS + 0.12 || d < 1e-3) return;
  _p.divideScalar(d);
  const into = _pv.dot(_p) / speed;
  if (into < 0.35) return; // walking past it, not into it
  const v = p.body.linvel();
  const now = v.x * _p.x + v.y * _p.y + v.z * _p.z;
  const want = speed * into * PUSH_SHARE;
  if (now >= want) return;
  const k = (want - now) * p.body.mass();
  p.body.applyImpulse({ x: _p.x * k, y: _p.y * k, z: _p.z * k }, true);
}

/** Fixed tick: radial gravity for the awake ones, the push, and the knocks you hear. */
export function updatePropSystem(dt: number) {
  const playerEntity = queries.player.first;
  const player = playerEntity?.object3d?.position;
  const vel = playerEntity?.playerControl?.velocity;
  for (const p of props) {
    if (player && vel) pushFromPlayer(p, player, vel);
    if (p.body.isSleeping()) continue;
    const t = p.body.translation();
    const inv = 1 / Math.hypot(t.x, t.y, t.z);
    const f = PROP_GRAVITY * p.body.mass() * dt;
    p.body.applyImpulse({ x: -t.x * inv * f, y: -t.y * inv * f, z: -t.z * inv * f }, true);

    const v = p.body.linvel();
    const dv = Math.hypot(v.x - p.lastV.x, v.y - p.lastV.y, v.z - p.lastV.z);
    p.lastV.set(v.x, v.y, v.z);
    p.quiet = Math.max(0, p.quiet - dt);
    if (dv > CLANK_SPEED && p.quiet <= 0 && player) {
      const near = 1 - Math.min(1, _p.set(t.x, t.y, t.z).distanceTo(player) / 30);
      if (near > 0) audioManager.playClank(Math.min(1, dv / 10) * near);
      p.quiet = 0.12;
    }
  }
}

/** How many props, and how many are awake (tests). */
export function propState() {
  return {
    count: props.length,
    awake: props.filter((p) => !p.body.isSleeping()).length,
    positions: props.map((p) => {
      const t = p.body.translation();
      return { x: t.x, y: t.y, z: t.z };
    }),
  };
}
