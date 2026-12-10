import * as THREE from "three";
import RAPIER from "@dimforge/rapier3d-compat";
import { getPlanetHeight } from "./PlanetFactory";
import { PLANET_RADIUS } from "../../core/Constants";
import { queries } from "../World";

const _ray = new RAPIER.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0 });

/**
 * The ground's radius along `dir` as drawn: the terrain mesh is triangles
 * ~4.4 m across, and on hollow ground they sit above the smooth height
 * field by tens of centimetres, enough to bury a decal laid on the field.
 * The planet's collider is that same mesh, so ask it.
 *
 * Asked of the collider itself, not the physics world: the world's ray
 * query only sees colliders after a step, and the decals are built in the
 * same moment as the planet (a world query found nothing and every decal
 * quietly fell back to the smooth field).
 */
export function drawnGroundAt(dir: THREE.Vector3): number {
  const d = dir.clone().normalize();
  const planet = queries.planets.first?.collider;
  if (planet) {
    const from = d.clone().multiplyScalar(PLANET_RADIUS * 1.4);
    _ray.origin = { x: from.x, y: from.y, z: from.z };
    _ray.dir = { x: -d.x, y: -d.y, z: -d.z };
    const toi = planet.castRay(_ray, PLANET_RADIUS, true);
    if (toi >= 0) return PLANET_RADIUS * 1.4 - toi;
  }
  return getPlanetHeight(d, PLANET_RADIUS);
}

/**
 * Markings on the ground that lie on it: a disc (or a ring, with `inner`)
 * whose every vertex is set on the drawn terrain under it, a few
 * centimetres up.
 * A flat disc laid on a hillside floats over the downhill side and sinks
 * into the uphill one; this one follows the ground wherever it is put.
 *
 * Built in world space (the mesh has no transform). UVs are planar over
 * the disc's square, the same as three's CircleGeometry and RingGeometry:
 * u along east, v along north, (0.5, 0.5) at the centre, so a texture
 * painted for a disc of radius `outer` lines up.
 */
export function groundDecal(
  center: THREE.Vector3,
  outer: number,
  material: THREE.Material,
  opts: { inner?: number; lift?: number; segments?: number; rings?: number } = {},
): THREE.Mesh {
  const inner = opts.inner ?? 0;
  const lift = opts.lift ?? 0.04;
  const segments = opts.segments ?? 64;
  const rings = opts.rings ?? Math.max(4, Math.round((outer - inner) / 0.75));
  const n = center.clone().normalize();
  const east = new THREE.Vector3(0, 1, 0).cross(n);
  if (east.lengthSq() < 1e-6) east.set(1, 0, 0).cross(n);
  east.normalize();
  const north = new THREE.Vector3().crossVectors(n, east);

  const pos: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  const base = center.length();
  const point = (x: number, y: number) => {
    const d = n.clone().multiplyScalar(base).addScaledVector(east, x).addScaledVector(north, y).normalize();
    const p = d.multiplyScalar(drawnGroundAt(d) + lift);
    pos.push(p.x, p.y, p.z);
    uv.push((x / outer + 1) / 2, (y / outer + 1) / 2);
  };
  const r0 = inner > 0 ? 0 : 1;
  if (inner <= 0) point(0, 0); // the centre
  for (let r = r0; r <= rings; r++) {
    const rad = inner + ((outer - inner) * r) / rings;
    for (let s = 0; s < segments; s++) {
      const a = (s / segments) * Math.PI * 2;
      point(Math.cos(a) * rad, Math.sin(a) * rad);
    }
  }
  const at = (r: number, s: number) => (inner <= 0 ? 1 + (r - 1) * segments : r * segments) + (s % segments);
  if (inner <= 0) for (let s = 0; s < segments; s++) idx.push(0, at(1, s), at(1, s + 1));
  for (let r = inner <= 0 ? 1 : 0; r < rings; r++) {
    for (let s = 0; s < segments; s++) {
      const a = at(r, s), b = at(r, s + 1), c = at(r + 1, s), d = at(r + 1, s + 1);
      idx.push(a, c, d, a, d, b);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  // Counter-clockwise seen from above (east × north = up): faces point up
  const mesh = new THREE.Mesh(geo, material);
  mesh.receiveShadow = true;
  return mesh;
}

/** A decal material: drawn over the ground, never fighting it. */
export function decalMaterial(map: THREE.Texture, extra: THREE.MeshStandardMaterialParameters = {}): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({
    map,
    transparent: true,
    depthWrite: false,
    roughness: 0.95,
    metalness: 0,
    polygonOffset: true,
    polygonOffsetFactor: -3,
    polygonOffsetUnits: -3,
    ...extra,
  });
}
