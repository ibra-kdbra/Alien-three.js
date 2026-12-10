import * as THREE from "three";
import { renderer } from "../../core/Renderer";
import { boulderMaterial } from "../../core/Surfaces";
import { getPlanetHeight } from "./PlanetFactory";

/**
 * Stones underfoot: thousands of small rocks over the whole planet, most of
 * them in loose patches the way scree gathers, the rest strewn singly.
 * Visual only (no colliders: the boulders are the rocks you can lean on).
 *
 * The planet is cut into regions, one instanced mesh each, so the half of
 * the world behind the camera is culled instead of drawn. On the low preset
 * each region draws only part of its stones.
 */

const REGIONS = 32;
const STONES = 11000;
const LOW_SHARE = 0.4;

const regions: THREE.InstancedMesh[] = [];
const fullCounts: number[] = [];
let shownQuality: string | null = null;

/** A lumpy stone: an icosahedron pushed about, flattened to lie on the ground. */
function stoneGeometry(): THREE.BufferGeometry {
  const geo = new THREE.IcosahedronGeometry(1, 0);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  // The same corner appears in several faces: move every copy alike
  const moved = new Map<string, [number, number, number]>();
  let s = 77;
  const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < pos.count; i++) {
    const key = `${pos.getX(i).toFixed(3)},${pos.getY(i).toFixed(3)},${pos.getZ(i).toFixed(3)}`;
    let k = moved.get(key);
    if (!k) moved.set(key, (k = [0.75 + rnd() * 0.5, 0.75 + rnd() * 0.5, 0.75 + rnd() * 0.5]));
    pos.setXYZ(i, pos.getX(i) * k[0], pos.getY(i) * k[1] * 0.55, pos.getZ(i) * k[2]);
  }
  geo.computeVertexNormals();
  return geo;
}

/**
 * Scatter the stones. `clear(dir)` says whether ground in that direction
 * may have any (pads, structures and sites keep theirs swept).
 */
export function scatterGroundClutter(planetRadius: number, clear: (dir: THREE.Vector3) => boolean) {
  let seed = 90210;
  const rnd = () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  // Region centres spread evenly (a Fibonacci sphere)
  const centres: THREE.Vector3[] = [];
  for (let i = 0; i < REGIONS; i++) {
    const y = 1 - ((i + 0.5) / REGIONS) * 2;
    const r = Math.sqrt(1 - y * y);
    const a = i * Math.PI * (3 - Math.sqrt(5));
    centres.push(new THREE.Vector3(Math.cos(a) * r, y, Math.sin(a) * r));
  }
  const buckets: THREE.Matrix4[][] = centres.map(() => []);

  const dummy = new THREE.Object3D();
  const dir = new THREE.Vector3();
  const tangent = new THREE.Vector3();
  const place = (d: THREE.Vector3, size: number) => {
    if (!clear(d)) return;
    const h = getPlanetHeight(d, planetRadius);
    dummy.position.copy(d).multiplyScalar(h - size * 0.25); // bedded in, not perched
    dummy.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), d);
    dummy.rotateY(rnd() * Math.PI * 2);
    dummy.rotateX((rnd() - 0.5) * 0.5);
    dummy.scale.set(size * (0.8 + rnd() * 0.5), size, size * (0.8 + rnd() * 0.5));
    dummy.updateMatrix();
    let best = 0;
    let bestDot = -2;
    for (let c = 0; c < REGIONS; c++) {
      const dt = centres[c].dot(d);
      if (dt > bestDot) {
        bestDot = dt;
        best = c;
      }
    }
    buckets[best].push(dummy.matrix.clone());
  };

  let made = 0;
  while (made < STONES) {
    dir.set(rnd() - 0.5, rnd() - 0.5, rnd() - 0.5).normalize();
    if (rnd() < 0.35) {
      // A single stone, any size from grit to a fist
      place(dir, 0.05 + rnd() ** 2 * 0.22);
      made++;
    } else {
      // A patch of scree: many small, a few larger, within a few metres
      const n = 10 + Math.floor(rnd() * 26);
      const spread = (1.5 + rnd() * 3.5) / planetRadius;
      for (let k = 0; k < n && made < STONES; k++) {
        tangent.set(rnd() - 0.5, rnd() - 0.5, rnd() - 0.5).projectOnPlane(dir);
        const d = dir.clone().addScaledVector(tangent, spread * rnd() * 2).normalize();
        place(d, 0.04 + rnd() ** 3 * 0.3);
        made++;
      }
    }
  }

  const geo = stoneGeometry();
  const mat = boulderMaterial();
  const c = new THREE.Color();
  buckets.forEach((mats) => {
    if (mats.length === 0) return;
    const mesh = new THREE.InstancedMesh(geo, mat, mats.length);
    mats.forEach((m, i) => {
      mesh.setMatrixAt(i, m);
      // Each stone its own shade: dust-pale to dark basalt
      const l = 0.55 + rnd() * 0.5;
      c.setRGB(l, l * (0.93 + rnd() * 0.06), l * (0.86 + rnd() * 0.1));
      mesh.setColorAt(i, c);
    });
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.computeBoundingSphere(); // per region, so it is culled with the view
    mesh.receiveShadow = true;
    mesh.castShadow = false; // too small to matter, too many to pay for
    mesh.name = "GroundClutter";
    renderer.scene.add(mesh);
    regions.push(mesh);
    fullCounts.push(mats.length);
  });
  updateGroundClutter();
}

/** Follow the quality preset: the low one draws fewer stones. */
const _cam = new THREE.Vector3();
/** Regions whose nearest stone is this far from the camera are skipped. */
const DRAW_BEYOND_EDGE = 55;

export function updateGroundClutter() {
  // Stones are a few centimetres across: past a few dozen metres they are
  // below a pixel, so a region beyond that is not drawn at all
  renderer.camera.getWorldPosition(_cam);
  for (const m of regions) {
    const s = m.boundingSphere;
    if (s) m.visible = _cam.distanceTo(s.center) < s.radius + DRAW_BEYOND_EDGE;
  }
  if (shownQuality === renderer.quality) return;
  shownQuality = renderer.quality;
  const share = renderer.quality === "low" ? LOW_SHARE : 1;
  regions.forEach((m, i) => (m.count = Math.max(1, Math.floor(fullCounts[i] * share))));
}
