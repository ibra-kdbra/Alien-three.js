import { markSurface } from "../../core/Footing";
import { SUN_DIRECTION } from "../../core/Sun";
import * as THREE from "three";
import RAPIER from "@dimforge/rapier3d-compat";
import { world, queries } from "../World";
import { renderer } from "../../core/Renderer";
import { physicsManager } from "../../managers/PhysicsManager";
import { audioManager } from "../../managers/AudioManager";
import { gameState } from "../../core/GameState";
import { surfaceMaterial } from "../../core/Surfaces";
import { puffTexture, ventCrustTexture } from "../../utils/ProceduralTexture";
import { decalMaterial, drawnGroundAt, groundDecal } from "./GroundDecal";

/**
 * Toxic vents: fumarole fields where the ground breathes poison. Standing in
 * one drains oxygen fast (OxygenSystem reads `hazard.radius`).
 *
 * What you see is the ground itself: a crust of sulphur and pale sinter laid
 * over the terrain (following it, not a flat disc floating over a slope),
 * cracked, thinning out at its edge where the danger ends; two or three
 * squat mounds of crusted rock, solid, each with a dark wet mouth; yellow-
 * green gas rising out of the mouths and a low haze creeping over the crust.
 * Close enough, you hear it hiss. (The vents were a flat green disc with a
 * spinning ring and some pale cylinders: from a distance, a helipad.)
 */

// Where they are and how far each reaches (fixed: the same every run)
const VENTS: { dir: THREE.Vector3; radius: number }[] = [
  { dir: new THREE.Vector3(0.15, 0.8, 0.1), radius: 7.5 },
  { dir: new THREE.Vector3(-0.1, -0.7, -0.15), radius: 8.5 },
  { dir: new THREE.Vector3(-0.5, 0.2, 0.5), radius: 6.5 },
  { dir: new THREE.Vector3(0.5, -0.2, -0.5), radius: 9 },
  { dir: new THREE.Vector3(-0.32, 0.5, -0.8), radius: 7 },
];

const PLUME_PER_MOUTH = 26;
const HAZE = 30;
const GAS = new THREE.Color(0.8, 0.88, 0.42);
const HISS_RANGE = 24;

function seeded(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Gas {
  points: THREE.Points;
  pos: Float32Array;
  size: Float32Array;
  alpha: Float32Array;
  /** Per particle: age 0–1, life (s), start (vent-local x, y, z), rise (m/s), haze? */
  age: Float32Array;
  life: Float32Array;
  start: Float32Array;
  rise: Float32Array;
  haze: Uint8Array;
  mouths: THREE.Vector3[]; // vent-local
  center: THREE.Vector3;
  e: THREE.Vector3;
  n: THREE.Vector3;
  f: THREE.Vector3;
  drift: THREE.Vector2;
  radius: number;
  rand: () => number;
}
const gases: Gas[] = [];
let gasMat: THREE.ShaderMaterial | null = null;

function gasMaterial(): THREE.ShaderMaterial {
  if (gasMat) return gasMat;
  gasMat = new THREE.ShaderMaterial({
    uniforms: { uMap: { value: puffTexture() }, uColor: { value: GAS }, uScale: { value: 400 }, uSun: { value: SUN_DIRECTION } },
    vertexShader: `
      attribute float aSize;
      attribute float aAlpha;
      uniform float uScale;
      uniform vec3 uSun;
      varying float vAlpha;
      varying float vLight;
      void main() {
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        // Lit like the ground under it: bright by day, near dark at night
        // (unlit, the gas glowed like a lamp on the night side)
        vec3 wp = (modelMatrix * vec4(position, 1.0)).xyz;
        vLight = 0.1 + 0.9 * smoothstep(-0.12, 0.3, dot(normalize(wp), uSun));
        float d = -mv.z;
        // Up close a puff would cover the screen at full cost: fade it out
        // and cap its size
        gl_PointSize = min(aSize * uScale / max(0.5, d), 256.0);
        vAlpha = aAlpha * smoothstep(0.8, 3.0, d);
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: `
      uniform sampler2D uMap;
      uniform vec3 uColor;
      varying float vAlpha;
      varying float vLight;
      void main() {
        float a = texture2D(uMap, gl_PointCoord).a * vAlpha;
        if (a < 0.004) discard;
        gl_FragColor = vec4(uColor * vLight, a);
      }`,
    transparent: true,
    depthWrite: false,
  });
  return gasMat;
}

/** A squat mound of crusted rock with a crater, slightly rough. */
function moundGeometry(base: number, height: number, rand: () => number): THREE.BufferGeometry {
  // Bottom up, so the faces point out (a lathe's winding follows its profile)
  const profile = [
    [base * 1.08, -0.35],
    [base, 0.02],
    [base * 0.72, height * 0.32],
    [0.6, height * 0.82],
    [0.38, height],
    [0.3, height - 0.05],
    [0.16, height - 0.3],
    [0.0, height - 0.32],
  ].map(([r, y]) => new THREE.Vector2(r, y));
  const geo = new THREE.LatheGeometry(profile, 16);
  const p = geo.getAttribute("position");
  const v = new THREE.Vector3();
  // Lumpy: each ring pushed in and out a little, more low down
  const lumps = Array.from({ length: 16 }, () => 0.85 + rand() * 0.3);
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i);
    const a = Math.atan2(v.z, v.x);
    const k = lumps[((Math.round((a / (Math.PI * 2)) * 16) % 16) + 16) % 16];
    const r = Math.hypot(v.x, v.z);
    if (r > 0.45) {
      v.x *= k;
      v.z *= k;
    }
    p.setXYZ(i, v.x, v.y, v.z);
  }
  geo.computeVertexNormals();
  return geo;
}

export function createHazards(
  planetRadius: number,
  getPlanetHeightFn: (dir: THREE.Vector3, radius: number) => number,
) {
  VENTS.forEach(({ dir: d, radius }, index) => {
    const dir = d.clone().normalize();
    const height = getPlanetHeightFn(dir, planetRadius);
    const pos = dir.clone().multiplyScalar(height);
    createHazard(pos, dir, radius, index);
  });
}

function createHazard(
  position: THREE.Vector3,
  normal: THREE.Vector3,
  radius: number,
  index: number,
) {
  const rand = seeded(9100 + index * 77);
  const group = new THREE.Group();
  group.position.copy(position);
  group.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), normal);

  // A tangent frame at the vent
  const e = new THREE.Vector3(0, 1, 0).cross(normal);
  if (e.lengthSq() < 1e-6) e.set(1, 0, 0).cross(normal);
  e.normalize();
  const f = new THREE.Vector3().crossVectors(normal, e); // "north"
  const onGround = (x: number, z: number, lift = 0) => {
    const dd = position.clone().addScaledVector(e, x).addScaledVector(f, z).normalize();
    return dd.multiplyScalar(drawnGroundAt(dd) + lift); // the crust lies on the same ground
  };

  // The mounds: where the vent actually breathes
  const count = 2 + (index % 2);
  const mouths: THREE.Vector3[] = [];
  const mouthUV: [number, number][] = [];
  const rockMat = surfaceMaterial("vent-rock", {
    color: "rock_color",
    normal: "rock_normal",
    scale: 0.55,
    tint: 0xc9a982,
    saturation: 0.45,
    roughness: 0.95,
    normalStrength: 1.1,
  });
  const mouthMat = new THREE.MeshBasicMaterial({ color: 0x14110a });
  for (let k = 0; k < count; k++) {
    const a = (k / count) * Math.PI * 2 + rand() * 1.2;
    const r = radius * (0.12 + rand() * 0.22);
    const x = Math.cos(a) * r;
    const z = Math.sin(a) * r;
    const base = 0.95 + rand() * 0.6;
    const h = 0.8 + rand() * 0.7;
    const at = onGround(x, z, -0.12);
    const up = at.clone().normalize();
    const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), up);
    q.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), rand() * 6));
    const geo = moundGeometry(base, h, rand);
    const mound = new THREE.Mesh(geo, rockMat);
    mound.position.copy(at);
    mound.quaternion.copy(q);
    mound.castShadow = true;
    mound.receiveShadow = true;
    renderer.scene.add(mound);
    const mouth = new THREE.Mesh(new THREE.CircleGeometry(0.2, 12), mouthMat);
    mouth.rotation.x = -Math.PI / 2;
    mouth.position.y = h - 0.3;
    mound.add(mouth);
    // Solid: its own shape as a hull
    const body = physicsManager.world.createRigidBody(
      RAPIER.RigidBodyDesc.fixed().setTranslation(at.x, at.y, at.z).setRotation({ x: q.x, y: q.y, z: q.z, w: q.w }),
    );
    const hull = RAPIER.ColliderDesc.convexHull(new Float32Array(geo.getAttribute("position").array));
    if (hull) markSurface(physicsManager.world.createCollider(hull, body), "rock"); // the vent's crust
    // Where the gas comes out, in the vent's own frame
    const mouthWorld = at.clone().addScaledVector(up, h - 0.25);
    const rel = mouthWorld.sub(position);
    mouths.push(new THREE.Vector3(rel.dot(e), rel.dot(normal), rel.dot(f)));
    mouthUV.push([x / (radius * 1.1), z / (radius * 1.1)]);
  }

  // The crust, following the ground out to the edge of the danger
  const crust = groundDecal(position, radius * 1.1, decalMaterial(ventCrustTexture(4100 + index, mouthUV)), { segments: 48 });
  renderer.scene.add(crust);

  // The gas
  const n = mouths.length * PLUME_PER_MOUTH + HAZE;
  const geo = new THREE.BufferGeometry();
  const pos = new Float32Array(n * 3);
  const size = new Float32Array(n);
  const alpha = new Float32Array(n);
  geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  geo.setAttribute("aSize", new THREE.BufferAttribute(size, 1));
  geo.setAttribute("aAlpha", new THREE.BufferAttribute(alpha, 1));
  geo.boundingSphere = new THREE.Sphere(position.clone().addScaledVector(normal, 4), radius + 10);
  const points = new THREE.Points(geo, gasMaterial());
  points.renderOrder = 3;
  renderer.scene.add(points);
  const gas: Gas = {
    points,
    pos,
    size,
    alpha,
    age: new Float32Array(n),
    life: new Float32Array(n),
    start: new Float32Array(n * 3),
    rise: new Float32Array(n),
    haze: new Uint8Array(n),
    mouths,
    center: position.clone(),
    e,
    n: normal.clone(),
    f,
    drift: new THREE.Vector2(rand() - 0.5, rand() - 0.5).normalize().multiplyScalar(0.35),
    radius,
    rand,
  };
  for (let i = 0; i < n; i++) {
    gas.haze[i] = i >= mouths.length * PLUME_PER_MOUTH ? 1 : 0;
    respawn(gas, i);
    gas.age[i] = rand(); // already going when you arrive
  }
  gases.push(gas);

  renderer.scene.add(group);
  return world.add({
    name: `Hazard_${index}`,
    isHazard: true,
    object3d: group,
    hazard: {
      drainRate: 5.0,
      radius,
      pulsePhase: index * 1.2,
    },
  });
}

/** A puff starts again: at a mouth (a plume), or low anywhere on the crust (haze). */
function respawn(g: Gas, i: number) {
  const r = g.rand;
  g.age[i] = 0;
  if (g.haze[i]) {
    const a = r() * Math.PI * 2;
    const d = Math.sqrt(r()) * g.radius * 0.9;
    g.start[i * 3] = Math.cos(a) * d;
    g.start[i * 3 + 1] = 0.2;
    g.start[i * 3 + 2] = Math.sin(a) * d;
    g.life[i] = 6 + r() * 5;
    g.rise[i] = 0.12 + r() * 0.15;
  } else {
    const m = g.mouths[Math.floor(i / PLUME_PER_MOUTH) % g.mouths.length];
    g.start[i * 3] = m.x + (r() - 0.5) * 0.25;
    g.start[i * 3 + 1] = m.y;
    g.start[i * 3 + 2] = m.z + (r() - 0.5) * 0.25;
    g.life[i] = 3 + r() * 2.5;
    g.rise[i] = 0.9 + r() * 0.8;
  }
}

const _p = new THREE.Vector3();

/** Render tick: the gas rises and spreads; the nearest vent hisses. */
export function updateHazardVisuals(delta: number, _elapsed: number) {
  const mat = gasMaterial();
  // World metres to pixels at distance 1 (as three's size attenuation)
  const cam = renderer.camera as THREE.PerspectiveCamera;
  const h = renderer.renderer.domElement.height;
  mat.uniforms.uScale.value = h / (2 * Math.tan(THREE.MathUtils.degToRad(cam.fov) / 2));

  const player = queries.player.first?.object3d?.position;
  let hiss = 0;
  for (const g of gases) {
    if (player) hiss = Math.max(hiss, 1 - g.center.distanceTo(player) / HISS_RANGE);
    const n = g.age.length;
    for (let i = 0; i < n; i++) {
      g.age[i] += delta / g.life[i];
      if (g.age[i] >= 1) respawn(g, i);
      const t = g.age[i];
      const s = t * g.life[i]; // seconds in the air
      const haze = g.haze[i] === 1;
      // Rises, slowing as it spreads; drifts on the breeze
      const up = g.rise[i] * s * (haze ? 1 : 1 - 0.35 * t);
      const x = g.start[i * 3] + g.drift.x * s * (haze ? 0.6 : 1.4);
      const z = g.start[i * 3 + 2] + g.drift.y * s * (haze ? 0.6 : 1.4);
      _p.copy(g.center)
        .addScaledVector(g.e, x)
        .addScaledVector(g.f, z)
        .addScaledVector(g.n, g.start[i * 3 + 1] + up);
      g.pos[i * 3] = _p.x;
      g.pos[i * 3 + 1] = _p.y;
      g.pos[i * 3 + 2] = _p.z;
      const env = Math.sin(Math.PI * Math.min(1, t * 1.15)) * (1 - t * 0.3);
      g.size[i] = haze ? 1.5 + 1.4 * t : 0.5 + 2.6 * t;
      g.alpha[i] = Math.max(0, env) * (haze ? 0.13 : 0.42);
    }
    const geo = g.points.geometry;
    (geo.getAttribute("position") as THREE.BufferAttribute).needsUpdate = true;
    (geo.getAttribute("aSize") as THREE.BufferAttribute).needsUpdate = true;
    (geo.getAttribute("aAlpha") as THREE.BufferAttribute).needsUpdate = true;
  }
  audioManager.ventHiss(gameState.isPlaying ? Math.max(0, hiss) : 0);
}
