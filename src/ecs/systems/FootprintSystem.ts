import * as THREE from "three";
import RAPIER from "@dimforge/rapier3d-compat";
import { queries } from "../World";
import { renderer } from "../../core/Renderer";
import { physicsManager } from "../../managers/PhysicsManager";
import { events } from "../../utils/EventBus";
import { getPlanetHeight } from "../factories/PlanetFactory";
import { PLANET_RADIUS } from "../../core/Constants";
import { GROUP_WORLD, interactionGroups } from "../../core/CollisionGroups";

/**
 * Boot prints in the dust: one per step, left and right, pressed where the
 * foot came down and fading over half a minute. Only on the ground itself
 * (not the deck, a boulder or a floor plate), traced onto the collision
 * surface so a print lies on the slope it was made on.
 */

const MAX_PRINTS = 160;
const LIFETIME = 30; // seconds to fade out
const FEET_BELOW = 0.8; // capsule centre to soles
const STANCE = 0.12; // half the gap between the feet

let mesh: THREE.InstancedMesh | null = null;
let ages: Float32Array;
let ageAttr: THREE.InstancedBufferAttribute;
let next = 0;
let left = false;
let live = 0;

const _pos = new THREE.Vector3();
const _n = new THREE.Vector3();
const _fwd = new THREE.Vector3();
const _right = new THREE.Vector3();
const _m = new THREE.Matrix4();
const _basis = new THREE.Matrix4();
const _ray = new RAPIER.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0 });
const GROUND = interactionGroups(GROUP_WORLD, GROUP_WORLD);

function soleTexture(): THREE.Texture {
  const c = document.createElement("canvas");
  c.width = 64;
  c.height = 128;
  const ctx = c.getContext("2d")!;
  // The pressed sole (ball of the foot and heel, joined at the arch) at
  // half strength, and the deeper tread lugs inside it at full
  ctx.save();
  ctx.beginPath();
  ctx.ellipse(32, 40, 20, 30, 0, 0, Math.PI * 2);
  ctx.ellipse(32, 98, 16, 22, 0, 0, Math.PI * 2);
  ctx.rect(20, 60, 24, 30);
  ctx.clip();
  ctx.fillStyle = "rgba(255,255,255,0.6)";
  ctx.fillRect(0, 0, 64, 128);
  ctx.fillStyle = "#fff";
  for (let y = 14; y < 122; y += 9) ctx.fillRect(8, y, 48, 4);
  ctx.restore();
  const t = new THREE.CanvasTexture(c);
  t.anisotropy = 4;
  return t;
}

function ensure() {
  if (mesh) return;
  const geo = new THREE.PlaneGeometry(0.15, 0.3);
  geo.rotateX(-Math.PI / 2); // lies flat; long side along -Z (the facing)
  ages = new Float32Array(MAX_PRINTS).fill(1);
  ageAttr = new THREE.InstancedBufferAttribute(ages, 1);
  geo.setAttribute("aAge", ageAttr);
  const mat = new THREE.ShaderMaterial({
    uniforms: { uMap: { value: soleTexture() }, uColor: { value: new THREE.Color(0.012, 0.007, 0.004) } },
    vertexShader: `
      attribute float aAge;
      varying vec2 vUv;
      varying float vAge;
      void main() {
        vUv = uv;
        vAge = aAge;
        gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: `
      uniform sampler2D uMap;
      uniform vec3 uColor;
      varying vec2 vUv;
      varying float vAge;
      void main() {
        // Darkens the dust it lies on by about half when fresh
        float a = texture2D(uMap, vUv).a * (1.0 - vAge * vAge) * 0.7;
        if (a < 0.01) discard;
        gl_FragColor = vec4(uColor, a);
      }`,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
    side: THREE.DoubleSide, // the left prints are mirrored, which turns them over
  });
  mesh = new THREE.InstancedMesh(geo, mat, MAX_PRINTS);
  mesh.frustumCulled = false; // spread round the player: the bounds would be stale
  mesh.name = "Footprints";
  for (let i = 0; i < MAX_PRINTS; i++) mesh.setMatrixAt(i, _m.makeScale(0, 0, 0));
  renderer.scene.add(mesh);
}

/** Press one print at the foot that just came down. */
function press(side: number) {
  const p = queries.player.first;
  if (!p?.object3d || !mesh) return;
  const o = p.object3d;
  _n.copy(o.position).normalize();
  _fwd.set(0, 0, -1).applyQuaternion(o.quaternion).projectOnPlane(_n).normalize();
  _right.crossVectors(_fwd, _n).normalize();
  _pos.copy(o.position).addScaledVector(_right, side * STANCE).addScaledVector(_fwd, 0.08);
  // Down onto the ground: the collision surface, from a little above the sole
  const from = _pos.clone().addScaledVector(_n, -FEET_BELOW + 0.4);
  _ray.origin = { x: from.x, y: from.y, z: from.z };
  _ray.dir = { x: -_n.x, y: -_n.y, z: -_n.z };
  const hit = physicsManager.world?.castRayAndGetNormal(_ray, 0.8, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, GROUND, undefined, p.rigidBody);
  if (!hit) return;
  _pos.copy(from).addScaledVector(_n, -hit.timeOfImpact);
  // Dust only: the terrain is where the height field says the ground is;
  // anything standing above it (the deck, a rock, a floor) takes no print
  const ground = getPlanetHeight(_n.clone(), PLANET_RADIUS);
  if (Math.abs(_pos.length() - ground) > 0.25) return;
  const up = new THREE.Vector3(hit.normal.x, hit.normal.y, hit.normal.z);
  if (up.dot(_n) < 0) up.negate();
  const fwd = _fwd.clone().projectOnPlane(up).normalize();
  const right = new THREE.Vector3().crossVectors(fwd, up).normalize();
  _basis.makeBasis(right, up, fwd.clone().negate());
  _m.copy(_basis).setPosition(_pos.addScaledVector(up, 0.012));
  if (side < 0) _m.scale(new THREE.Vector3(-1, 1, 1)); // the left sole is the mirror of the right
  mesh.setMatrixAt(next, _m);
  ages[next] = 0;
  next = (next + 1) % MAX_PRINTS;
  live = Math.min(MAX_PRINTS, live + 1);
  mesh.instanceMatrix.needsUpdate = true;
  ageAttr.needsUpdate = true;
}

events.on("player:footstep", () => {
  ensure();
  left = !left;
  press(left ? -1 : 1);
});
// Landing leaves both feet
events.on("player:land", (speed) => {
  if (speed < 4) return;
  ensure();
  press(-1);
  press(1);
});
events.on("game:start", () => {
  if (!mesh) return;
  ages.fill(1);
  ageAttr.needsUpdate = true;
  live = 0;
});

/** Render tick: age the prints out. */
export function updateFootprints(delta: number) {
  if (!mesh || live === 0) return;
  let alive = 0;
  for (let i = 0; i < MAX_PRINTS; i++) {
    if (ages[i] >= 1) continue;
    ages[i] = Math.min(1, ages[i] + delta / LIFETIME);
    if (ages[i] < 1) alive++;
  }
  live = alive;
  ageAttr.needsUpdate = true;
}
