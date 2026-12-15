import * as THREE from "three";
import { markMetal, markSurface, type Surface } from "../../core/Footing";
import { addCrystal, addMachine } from "../../core/AmbientSources";
import RAPIER from "@dimforge/rapier3d-compat";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { physicsManager } from "../../managers/PhysicsManager";
import { renderer } from "../../core/Renderer";
import { getPlanetHeight, getPit } from "./PlanetFactory";
import { basaltMaterial, boulderGeometry, boulderMaterial, crystalGeometry, crystalMaterial, deckMaterial, varyInstances } from "../../core/Surfaces";
import { clone as skeletonClone } from "three/addons/utils/SkeletonUtils.js";
import { assetManager } from "../../managers/AssetManager";
import { fitHelmet } from "./Helmet";
import { wind } from "../systems/WindSystem";
import { decalMaterial, groundDecal } from "./GroundDecal";
import { scorchTexture } from "../../utils/ProceduralTexture";
import { halo } from "./DropshipModel";
import type { Chapter, Site } from "../../campaign/types";

/**
 * Chapter set pieces: a crashed lander, a basalt shelf with a station on
 * top, and the machines on its deck. Built from the chapter's `world.sites`
 * so a chapter places its own landmarks without new factory code.
 *
 * The shelf is a cluster of hexagonal basalt columns, SHELF_HEIGHT above
 * the highest ground under it: past what the jetpack can climb, so the
 * tether is the way up. Creatures are surface-locked to the terrain, so
 * `shelfLift()` raises their ground over the shelf: they climb its walls.
 */

const R = 200;
export const SHELF_HEIGHT = 22;
const SHELF_RADIUS = 13;
const DECK_RADIUS = 9.5;
const COL_R = 2.1; // column circumradius
const UP = new THREE.Vector3(0, 1, 0);

interface Shelf {
  dir: THREE.Vector3;
  /** Deck surface, as a distance from the planet centre. */
  top: number;
  cosInner: number;
  cosOuter: number;
  east: THREE.Vector3;
  north: THREE.Vector3;
}

interface ConsoleVisual {
  screen: THREE.MeshStandardMaterial;
  glow: THREE.MeshStandardMaterial;
  online: boolean;
}

const shelves = new Map<string, Shelf>();
const positions = new Map<string, THREE.Vector3>();
const consoles = new Map<string, ConsoleVisual>();
const blinkers: THREE.MeshStandardMaterial[] = [];
/** Glows round the trail markers' lamps, blinking with them. */
const blinkHalos: THREE.SpriteMaterial[] = [];
/** Tether anchors: up the cliff face to `via`, then across onto the deck. */
const anchors: { at: THREE.Vector3; via: THREE.Vector3; landing: THREE.Vector3 }[] = [];

/** A line that caught an anchor reels the player onto the deck behind it. */
export function tetherLanding(hit: THREE.Vector3): { via: THREE.Vector3; landing: THREE.Vector3 } | null {
  for (const a of anchors) if (a.at.distanceTo(hit) < 3) return a; // the post or the rock it stands on
  return null;
}

let seed = 7;
function rand() {
  seed = (seed * 16807) % 2147483647;
  return (seed - 1) / 2147483646;
}

function smoothstep(a: number, b: number, x: number) {
  const t = THREE.MathUtils.clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
}

/** A tangent basis at `dir`: east and north on the surface. */
function basis(dir: THREE.Vector3) {
  const ref = Math.abs(dir.y) > 0.95 ? new THREE.Vector3(1, 0, 0) : UP;
  const east = new THREE.Vector3().crossVectors(ref, dir).normalize();
  const north = new THREE.Vector3().crossVectors(dir, east).normalize();
  return { east, north };
}

/** The surface direction `metres` east/north of `dir`. */
function offsetDir(dir: THREE.Vector3, east: THREE.Vector3, north: THREE.Vector3, e: number, n: number) {
  return dir
    .clone()
    .addScaledVector(east, e / R)
    .addScaledVector(north, n / R)
    .normalize();
}

/** The walkable ground at `dir`: terrain, or a shelf or floor plate over it. */
function groundAt(dir: THREE.Vector3): number {
  const g = getPlanetHeight(dir, R);
  return g + shelfLift(dir, g);
}

/** Metres the ground at `dir` is raised by a shelf (creature footing). */
export function shelfLift(dir: THREE.Vector3, ground: number): number {
  let lift = 0;
  for (const s of shelves.values()) {
    const d = dir.dot(s.dir);
    if (d <= s.cosOuter) continue;
    lift = Math.max(lift, (s.top - ground) * smoothstep(s.cosOuter, s.cosInner, d));
  }
  return lift;
}

/** Where a site stands (a metre above its floor), or null. */
export function sitePosition(id: string): THREE.Vector3 | null {
  return positions.get(id) ?? null;
}

/** A booting console glows amber with progress; an online one turns cyan. */
export function setConsoleState(id: string, progress: number, online: boolean) {
  const v = consoles.get(id);
  if (!v) return;
  if (online && !v.online) {
    v.online = true;
    v.screen.emissive.setHex(0x22ffcc);
    v.glow.emissive.setHex(0x22ffcc);
    // Lit, not blazing: at 2.5 three restored consoles bloomed a teal
    // haze over the whole deck and the sky behind it
    v.glow.emissiveIntensity = 1.1;
  } else if (!online) {
    v.screen.emissive.setHex(progress > 0 ? 0xffaa33 : 0xaa2222);
    v.glow.emissiveIntensity = 0.3 + progress * 1.2;
  }
}

/** Blink the mast and lander beacons (render tick). */
export function updateSiteVisuals(elapsed: number) {
  const on = Math.sin(elapsed * 3) > 0.2 ? 4 : 0.2;
  for (const m of blinkers) m.emissiveIntensity = on;
  for (const m of blinkHalos) m.opacity = on > 1 ? 0.85 : 0.06;
  // Unread memory crystals breathe; read ones settle
  for (const e of echoes.values()) {
    const k = e.fused ? 0.35 : 1;
    e.mat.emissiveIntensity = (e.read ? 0.12 : 0.45 + Math.sin(elapsed * 2.2 + e.phase) * 0.25) * k;
  }
  const delta = Math.min(0.1, Math.max(0, elapsed - lastSiteTick));
  lastSiteTick = elapsed;
  vasquezMixer?.update(delta);
  updateVent(elapsed, wind.strength);
  updateGhosts(elapsed);
}
let lastSiteTick = 0;

// --- Crystal echoes: memory replayed as a ghost ---

interface Echo {
  mat: THREE.MeshStandardMaterial;
  phase: number;
  read: boolean;
  fused?: boolean;
}
const echoes = new Map<string, Echo>();
interface Ghost {
  group: THREE.Group;
  mat: THREE.MeshBasicMaterial;
  from: THREE.Vector3;
  to: THREE.Vector3;
  start: number;
}
const ghosts: Ghost[] = [];
let lastElapsed = 0;
const GHOST_TIME = 6;

/** Restore: crystals already read stay quiet. */
export function markEchoesRead(ids: string[]) {
  for (const id of ids) {
    const e = echoes.get(id);
    if (e) e.read = true;
  }
}

/** Is this crystal read yet (tests, objectives). */
export function echoRead(id: string): boolean {
  return echoes.get(id)?.read ?? false;
}

/**
 * Replay a memory crystal: a ghost of the crew member stands up at the
 * crystal and walks (or drops) to `toId`, showing the way, then fades.
 */
export function playEcho(id: string, toId?: string) {
  const e = echoes.get(id);
  if (e) e.read = true;
  const from = positions.get(id);
  const to = (toId && positions.get(toId)) || from;
  if (!from || !to) return;
  const mat = new THREE.MeshBasicMaterial({
    color: 0x9ffff0,
    transparent: true,
    opacity: 0,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const group = new THREE.Group();
  const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.32, 0.9, 4, 10), mat);
  body.position.y = 0.85;
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.26, 12, 8), mat);
  head.position.y = 1.75;
  const pack = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.6, 0.25), mat);
  pack.position.set(0, 1.1, -0.3);
  group.add(body, head, pack);
  renderer.scene.add(group);
  ghosts.push({ group, mat, from: from.clone(), to: to.clone(), start: lastElapsed });
}

/** How many ghosts are walking right now (tests). */
export function ghostCount(): number {
  return ghosts.length;
}

function updateGhosts(elapsed: number) {
  lastElapsed = elapsed;
  for (let i = ghosts.length - 1; i >= 0; i--) {
    const g = ghosts[i];
    const t = (elapsed - g.start) / GHOST_TIME;
    if (t >= 1) {
      renderer.scene.remove(g.group);
      ghosts.splice(i, 1);
      continue;
    }
    // Stand up, walk, and where the way drops, drop with it
    const k = THREE.MathUtils.smoothstep(t, 0.15, 0.85);
    const p = g.from.clone().lerp(g.to, k);
    const up = p.clone().normalize();
    const lift = Math.sin(k * Math.PI) * Math.min(4, g.from.distanceTo(g.to) * 0.15);
    g.group.position.copy(p).addScaledVector(up, lift - 1.1);
    g.group.quaternion.setFromUnitVectors(UP, up);
    const flicker = 0.75 + Math.sin(elapsed * 31) * 0.1 + Math.sin(elapsed * 7.3) * 0.15;
    g.mat.opacity = Math.min(1, t * 6, (1 - t) * 5) * 0.55 * flicker;
  }
}

/** A site's direction: its `dir`, moved by its `offset` (metres east/north). */
function siteDir(site: Site): THREE.Vector3 {
  const dir = site.dir.clone().normalize();
  if (!site.offset) return dir;
  const { east, north } = basis(dir);
  return offsetDir(dir, east, north, site.offset[0], site.offset[1]);
}

/** Terrain height just outside the pit's rim, on the side `dir` lies. */
function pitRimHeight(dir: THREE.Vector3): number {
  const pit = getPit();
  if (!pit) return getPlanetHeight(dir, R);
  const t = dir.clone().projectOnPlane(pit.dir);
  if (t.lengthSq() < 1e-8) t.copy(basis(pit.dir).east);
  t.normalize();
  const a = (pit.top + 3) / R;
  return getPlanetHeight(pit.dir.clone().multiplyScalar(Math.cos(a)).addScaledVector(t, Math.sin(a)), R);
}

// --- Pit ledges: small basalt platforms down the sinkhole wall ---

function buildLedge(site: Site) {
  materials();
  const dir = siteDir(site);
  const { east, north } = basis(dir);
  const radius = site.radius ?? 3.6;
  const top = pitRimHeight(dir) - (site.depth ?? 10);
  let minG = getPlanetHeight(dir, R);
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    minG = Math.min(minG, getPlanetHeight(offsetDir(dir, east, north, Math.cos(a) * radius, Math.sin(a) * radius), R));
  }
  const base = Math.min(minG, top) - 4;
  const colR = 1.4;
  const step = colR * Math.sqrt(3);
  const spots: [number, number, number][] = [];
  for (let row = -3; row <= 3; row++) {
    for (let col = -3; col <= 3; col++) {
      const e = col * step + (row % 2 ? step / 2 : 0);
      const n = row * step * 0.866;
      if (Math.hypot(e, n) <= radius) spots.push([e, n, top - (Math.hypot(e, n) > radius - step ? rand() * 0.4 : 0)]);
    }
  }
  const geo = new THREE.CylinderGeometry(colR * 0.94, colR, 1, 6);
  const mesh = new THREE.InstancedMesh(geo, basalt, spots.length);
  const m4 = new THREE.Matrix4();
  spots.forEach(([e, n, topR], i) => {
    const d = offsetDir(dir, east, north, e, n);
    const h = topR - base;
    const center = d.clone().multiplyScalar(base + h / 2);
    const q = new THREE.Quaternion().setFromUnitVectors(UP, d);
    m4.compose(center, q, new THREE.Vector3(1, h, 1));
    mesh.setMatrixAt(i, m4);
    markSurface(physicsManager.world.createCollider(RAPIER.ColliderDesc.cylinder(h / 2, colR * 0.92), fixedBody(center, d, q)), "rock");
  });
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  renderer.scene.add(mesh);
  shelves.set(site.id, {
    dir,
    top,
    cosInner: Math.cos((radius - 0.5) / R),
    cosOuter: Math.cos((radius + 1.5) / R),
    east,
    north,
  });
  positions.set(site.id, dir.clone().multiplyScalar(top + 1.2));
}

// --- Memory crystals ---

function buildEcho(site: Site) {
  materials();
  const ledge = site.on ? shelves.get(site.on) : undefined;
  const dir = ledge ? ledge.dir.clone() : siteDir(site);
  const floor = ledge ? ledge.top : groundAt(dir);
  const q = new THREE.Quaternion().setFromUnitVectors(UP, dir);
  // Glassy memory crystal: reflective facets over a cool inner light
  const mat = new THREE.MeshPhysicalMaterial({
    color: 0x0c2220,
    emissive: 0x6fe8d8,
    emissiveIntensity: 1.0,
    roughness: 0.06,
    clearcoat: 1.0,
    clearcoatRoughness: 0.04,
    ior: 1.55,
    envMapIntensity: 0.6,
    transparent: true,
    depthWrite: false,
    opacity: 1,
    flatShading: true,
  });
  // Clear through the middle, dense at the edges, like looking into glass
  const edgeOpacity = site.fused ? 0.75 : 0.95;
  mat.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace(
      "#include <opaque_fragment>",
      `diffuseColor.a = mix(0.22, ${edgeOpacity.toFixed(2)}, pow(1.0 - abs(dot(normalize(normal), normalize(vViewPosition))), 2.0));
       #include <opaque_fragment>`,
    );
  };
  mat.customProgramCacheKey = () => `echo-${site.fused ? "fused" : "plain"}`;
  const group = new THREE.Group();
  group.position.copy(dir.clone().multiplyScalar(floor));
  group.quaternion.copy(q);
  if (site.fused) {
    // Renn, standing inside a column of crystal
    const column = new THREE.Mesh(new THREE.CylinderGeometry(0.95, 1.2, 4.4, 6), mat);
    column.position.y = 2.2;
    const dark = new THREE.MeshStandardMaterial({ color: 0x0a0d12, roughness: 0.6 });
    const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.3, 0.9, 4, 10), dark);
    body.position.y = 1.1;
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.25, 12, 8), dark);
    head.position.y = 2.0;
    group.add(body, head, column);
    group.userData.parts = [{ shape: RAPIER.ColliderDesc.cylinder(2.2, 1.08), at: new THREE.Vector3(0, 2.2, 0) }];
  } else {
    group.userData.parts = [];
    const spikes: [number, number, number, number][] = [
      [0, 0, 2.8, 0],
      [0.45, 0.2, 1.7, 0.35],
      [-0.4, 0.25, 1.4, -0.3],
      [0.1, -0.45, 1.9, 0.2],
    ];
    for (const [x, z, h, tilt] of spikes) {
      const m = new THREE.Mesh(new THREE.OctahedronGeometry(0.35, 0), mat);
      m.scale.set(1, h / 0.7, 1);
      m.position.set(x, h / 2, z);
      m.rotation.z = tilt;
      group.add(m);
      const hull = hullOf(m);
      if (hull) group.userData.parts.push(hull);
    }
  }
  renderer.scene.add(group);
  solidParts(group, group.userData.parts, "crystal");
  echoes.set(site.id, { mat, phase: rand() * 6, read: false, fused: site.fused });
  positions.set(site.id, dir.clone().multiplyScalar(floor + 1.2));
}

// --- The MERIDIAN beacon ---

function buildBeacon(site: Site) {
  materials();
  const dir = siteDir(site);
  const ground = groundAt(dir);
  const group = new THREE.Group();
  group.position.copy(dir.clone().multiplyScalar(ground));
  group.quaternion.setFromUnitVectors(UP, dir);
  for (let k = 0; k < 3; k++) {
    const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.05, 1.6, 5), darkMetal);
    const a = (k / 3) * Math.PI * 2;
    leg.position.set(Math.cos(a) * 0.35, 0.75, Math.sin(a) * 0.35);
    leg.rotation.set(Math.sin(a) * 0.25, 0, -Math.cos(a) * 0.25);
    group.add(leg);
  }
  const box = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.35, 0.35), metal);
  box.position.y = 1.55;
  const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.14, 8, 6), blinker(0xffaa22));
  lamp.position.y = 1.85;
  // A lamp the size of a fist is gone at twenty metres: a glow round it
  // keeps the marker readable down the trail (it blinks with the lamp)
  const glowMat = new THREE.SpriteMaterial({
    map: halo(),
    color: 0xffaa33,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    transparent: true,
    fog: false,
  });
  blinkHalos.push(glowMat);
  const glow = new THREE.Sprite(glowMat);
  glow.scale.setScalar(2.6);
  glow.position.y = 1.85;
  group.add(box, lamp, glow);
  renderer.scene.add(group);
  solidParts(group, [
    { shape: RAPIER.ColliderDesc.capsule(0.55, 0.36), at: new THREE.Vector3(0, 0.95, 0) },
    { shape: RAPIER.ColliderDesc.cuboid(0.25, 0.18, 0.18), at: box.position.clone() },
  ]);
  positions.set(site.id, dir.clone().multiplyScalar(ground + 1));
}

// --- A forest of crystal on the pit floor (visual only) ---

function buildForest(site: Site) {
  const dir = siteDir(site);
  const { east, north } = basis(dir);
  const count = site.count ?? 30;
  const radius = site.radius ?? 10;
  const geo = crystalGeometry();
  const mat = crystalMaterial("forest", 0x1a1228, 0x6a3cc0, 0.045);
  const mesh = new THREE.InstancedMesh(geo, mat, count);
  const m4 = new THREE.Matrix4();
  for (let i = 0; i < count; i++) {
    // Around the edge of the floor, leaving the middle open (the arena)
    const a = rand() * Math.PI * 2;
    const r = radius * (0.55 + rand() * 0.45);
    const d = offsetDir(dir, east, north, Math.cos(a) * r, Math.sin(a) * r);
    const h = 2 + rand() * 5;
    const q = new THREE.Quaternion().setFromUnitVectors(UP, d);
    q.multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler((rand() - 0.5) * 0.5, rand() * 6, (rand() - 0.5) * 0.5)));
    const girth = 0.5 + rand() * 0.9;
    m4.compose(d.clone().multiplyScalar(groundAt(d) - 0.2), q, new THREE.Vector3(girth, h, girth));
    mesh.setMatrixAt(i, m4);
  }
  varyInstances(mesh, 0.74, 0.4);
  renderer.scene.add(mesh);
  positions.set(site.id, dir.clone().multiplyScalar(groundAt(dir) + 1));
}

/** Restore: machines already brought back show online. */
export function markConsolesOnline(ids: string[]) {
  for (const id of ids) setConsoleState(id, 1, true);
}

// --- Materials ---
let basalt: THREE.MeshStandardMaterial;
let metal: THREE.MeshStandardMaterial;
let darkMetal: THREE.MeshStandardMaterial;

function materials() {
  if (basalt) return;
  // Photo-textured basalt (falls back to a flat colour without textures)
  basalt = basaltMaterial();
  metal = new THREE.MeshStandardMaterial({ color: 0x8a909a, roughness: 0.5, metalness: 0.7 });
  darkMetal = new THREE.MeshStandardMaterial({ color: 0x3a3f48, roughness: 0.6, metalness: 0.6 });
}

function blinker(color: number): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ color: 0x110000, emissive: color, emissiveIntensity: 3 });
  blinkers.push(m);
  return m;
}

/** A fixed body at `pos`, oriented so local +Y is `up`. */
/**
 * Solid parts of a placed group: each shape at a point in the group's own
 * frame (and turned by `q` in it), on one fixed body that carries the
 * group's transform. What is drawn is what blocks.
 */
function solidParts(
  group: THREE.Object3D,
  parts: { shape: RAPIER.ColliderDesc; at: THREE.Vector3; q?: THREE.Quaternion }[],
  surface: Surface = "steel",
) {
  group.updateMatrixWorld(true);
  const body = physicsManager.world.createRigidBody(
    RAPIER.RigidBodyDesc.fixed()
      .setTranslation(group.position.x, group.position.y, group.position.z)
      .setRotation({ x: group.quaternion.x, y: group.quaternion.y, z: group.quaternion.z, w: group.quaternion.w }),
  );
  for (const p of parts) {
    p.shape.setTranslation(p.at.x, p.at.y, p.at.z);
    if (p.q) p.shape.setRotation({ x: p.q.x, y: p.q.y, z: p.q.z, w: p.q.w });
    markSurface(physicsManager.world.createCollider(p.shape, body), surface);
  }
  return body;
}

/** A convex hull of a mesh's own points, placed as the mesh is within its group. */
function hullOf(mesh: THREE.Mesh): { shape: RAPIER.ColliderDesc; at: THREE.Vector3; q: THREE.Quaternion } | null {
  mesh.updateMatrix();
  const src = mesh.geometry.getAttribute("position");
  const pts = new Float32Array(src.count * 3);
  const v = new THREE.Vector3();
  const s = mesh.scale;
  for (let i = 0; i < src.count; i++) {
    v.fromBufferAttribute(src, i).multiply(s);
    pts[i * 3] = v.x;
    pts[i * 3 + 1] = v.y;
    pts[i * 3 + 2] = v.z;
  }
  const shape = RAPIER.ColliderDesc.convexHull(pts);
  return shape ? { shape, at: mesh.position.clone(), q: mesh.quaternion.clone() } : null;
}

function fixedBody(pos: THREE.Vector3, up: THREE.Vector3, quat?: THREE.Quaternion) {
  const q = quat ?? new THREE.Quaternion().setFromUnitVectors(UP, up);
  return physicsManager.world.createRigidBody(
    RAPIER.RigidBodyDesc.fixed().setTranslation(pos.x, pos.y, pos.z).setRotation({ x: q.x, y: q.y, z: q.z, w: q.w }),
  );
}

/**
 * A disc that follows the planet's curve: every point sits at `topR` from
 * the centre, so "level" is level everywhere on it. A flat plate tilts away
 * from local up toward its rim, and a player standing on it slowly slides
 * to the middle. Returns the mesh, and a trimesh collider is added for it.
 */
function curvedDisc(dir: THREE.Vector3, radius: number, topR: number, mat: THREE.Material, surface: Surface): THREE.Mesh {
  const { east, north } = basis(dir);
  const rings = 10;
  const segs = 40;
  const verts: number[] = [];
  const idx: number[] = [];
  const at = (e: number, n: number) => offsetDir(dir, east, north, e, n).multiplyScalar(topR);
  const c = at(0, 0);
  verts.push(c.x, c.y, c.z);
  for (let r = 1; r <= rings; r++) {
    const rr = (r / rings) * radius;
    for (let k = 0; k < segs; k++) {
      const a = (k / segs) * Math.PI * 2;
      const v = at(Math.cos(a) * rr, Math.sin(a) * rr);
      verts.push(v.x, v.y, v.z);
    }
  }
  const ring = (r: number, k: number) => (r === 0 ? 0 : 1 + (r - 1) * segs + (k % segs));
  // Counter-clockwise seen from above (east × north = up), so the top faces up
  for (let k = 0; k < segs; k++) idx.push(0, ring(1, k), ring(1, k + 1));
  for (let r = 1; r < rings; r++) {
    for (let k = 0; k < segs; k++) {
      const a = ring(r, k), b = ring(r, k + 1), c2 = ring(r + 1, k), d = ring(r + 1, k + 1);
      idx.push(a, d, b, a, c2, d);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(verts, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  const mesh = new THREE.Mesh(geo, mat);
  mesh.receiveShadow = true;
  renderer.scene.add(mesh);
  markSurface(
    physicsManager.world.createCollider(
      RAPIER.ColliderDesc.trimesh(new Float32Array(verts), new Uint32Array(idx)),
      physicsManager.world.createRigidBody(RAPIER.RigidBodyDesc.fixed()),
    ),
    surface,
  );
  return mesh;
}

// --- The basalt shelf and its station deck ---

function buildShelf(site: Site) {
  materials();
  const dir = site.dir.clone().normalize();
  const { east, north } = basis(dir);

  // Deck height: SHELF_HEIGHT over the highest ground under the footprint
  let maxG = getPlanetHeight(dir, R);
  let minG = maxG;
  for (let i = 0; i < 16; i++) {
    const a = (i / 16) * Math.PI * 2;
    const g = getPlanetHeight(offsetDir(dir, east, north, Math.cos(a) * (SHELF_RADIUS + 3), Math.sin(a) * (SHELF_RADIUS + 3)), R);
    maxG = Math.max(maxG, g);
    minG = Math.min(minG, g);
  }
  const top = maxG + SHELF_HEIGHT;
  const base = minG - 3;
  shelves.set(site.id, {
    dir,
    top,
    cosInner: Math.cos((SHELF_RADIUS - 1) / R),
    cosOuter: Math.cos((SHELF_RADIUS + 3) / R),
    east,
    north,
  });

  // Hexagonal columns on a hex grid; the rim ragged, an apron of short
  // broken columns around the foot
  const colGeo = new THREE.CylinderGeometry(COL_R * 0.94, COL_R, 1, 6);
  const placements: { e: number; n: number; topR: number }[] = [];
  const step = COL_R * Math.sqrt(3);
  for (let row = -6; row <= 6; row++) {
    for (let col = -6; col <= 6; col++) {
      const e = col * step + (row % 2 ? step / 2 : 0);
      const n = row * step * 0.866;
      const r = Math.hypot(e, n);
      if (r <= SHELF_RADIUS) {
        const rim = r > SHELF_RADIUS - step;
        placements.push({ e, n, topR: top - (rim ? rand() * 0.8 : 0) });
      } else if (r <= SHELF_RADIUS + 5 && rand() < 0.45) {
        const g = getPlanetHeight(offsetDir(dir, east, north, e, n), R);
        placements.push({ e, n, topR: g + 1.5 + rand() * 4 });
      }
    }
  }
  const mesh = new THREE.InstancedMesh(colGeo, basalt, placements.length);
  const m4 = new THREE.Matrix4();
  placements.forEach((p, i) => {
    const d = offsetDir(dir, east, north, p.e, p.n);
    const h = p.topR - base;
    const center = d.clone().multiplyScalar(base + h / 2);
    const q = new THREE.Quaternion().setFromUnitVectors(UP, d);
    q.multiply(new THREE.Quaternion().setFromAxisAngle(UP, rand() * 0.5));
    m4.compose(center, q, new THREE.Vector3(1, h, 1));
    mesh.setMatrixAt(i, m4);
    const body = fixedBody(center, d, q);
    markSurface(physicsManager.world.createCollider(RAPIER.ColliderDesc.cylinder(h / 2, COL_R * 0.92), body), "rock");
  });
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  renderer.scene.add(mesh);

  // The deck: a grated disc that makes the top walkable, curved with the
  // planet so it is level all the way across; a thin skirt shows its edge
  curvedDisc(dir, DECK_RADIUS, top + 0.3, deckMaterial(), "steel");
  const skirtCenter = dir.clone().multiplyScalar(top + 0.12);
  const skirt = new THREE.Mesh(new THREE.CylinderGeometry(DECK_RADIUS, DECK_RADIUS, 0.3, 32, 1, true), darkMetal);
  skirt.position.copy(skirtCenter);
  skirt.quaternion.setFromUnitVectors(UP, dir);
  renderer.scene.add(skirt);

  // Hab dome: the station's heart, and the landmark from the plains
  const domePos = offsetDir(dir, east, north, 0, 1.5).multiplyScalar(top + 0.3);
  // Painted composite shell: panel seams, and three years of dust banked
  // against its foot
  const domeMat = new THREE.MeshStandardMaterial({ color: 0x9a958c, roughness: 0.66, metalness: 0.1 });
  domeMat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vDomeP;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvDomeP = position;");
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vDomeP;")
      .replace(
        "#include <color_fragment>",
        `#include <color_fragment>
         float az = fract(atan(vDomeP.z, vDomeP.x) * 1.91);
         float ring = fract(vDomeP.y * 2.0);
         float seam = max(1.0 - smoothstep(0.0, 0.015, min(az, 1.0 - az)), 1.0 - smoothstep(0.0, 0.03, min(ring, 1.0 - ring)));
         diffuseColor.rgb *= 1.0 - 0.3 * seam;
         diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.42, 0.29, 0.23), smoothstep(1.2, 0.0, vDomeP.y) * 0.7);`,
      );
  };
  const dome = new THREE.Mesh(new THREE.SphereGeometry(3, 32, 16, 0, Math.PI * 2, 0, Math.PI / 2), domeMat);
  dome.position.copy(domePos);
  dome.quaternion.setFromUnitVectors(UP, dir);
  dome.castShadow = true;
  renderer.scene.add(dome);
  markMetal(physicsManager.world.createCollider(RAPIER.ColliderDesc.ball(2.9), fixedBody(domePos, dir)));

  // Antenna mast with a blinking light, visible across the plains
  const mastPos = offsetDir(dir, east, north, 3.5, -3.5);
  const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.22, 16, 6), metal);
  mast.position.copy(mastPos.clone().multiplyScalar(top + 8));
  mast.quaternion.setFromUnitVectors(UP, mastPos);
  renderer.scene.add(mast);
  const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.35, 8, 6), blinker(0xff3344));
  lamp.position.copy(mastPos.clone().multiplyScalar(top + 16.3));
  renderer.scene.add(lamp);
  markMetal(physicsManager.world.createCollider(RAPIER.ColliderDesc.capsule(7.8, 0.22), fixedBody(mast.position, mastPos, mast.quaternion)));

  positions.set(site.id, dir.clone().multiplyScalar(top + 1.2));

  // Tether anchors: two glowing posts on the rim facing the approach from
  // the pad, so the first climb has an obvious target
  const toPad = UP.clone().projectOnPlane(dir).normalize();
  const anchorMat = new THREE.MeshStandardMaterial({ color: 0x002222, emissive: 0x33ffee, emissiveIntensity: 2.2 });
  [-0.35, 0.35].forEach((da, k) => {
    const a = Math.atan2(toPad.dot(north), toPad.dot(east)) + da;
    const d = offsetDir(dir, east, north, Math.cos(a) * (DECK_RADIUS + 0.6), Math.sin(a) * (DECK_RADIUS + 0.6));
    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.18, 1.4, 8), anchorMat);
    post.position.copy(d.clone().multiplyScalar(top + 0.7));
    post.quaternion.setFromUnitVectors(UP, d);
    renderer.scene.add(post);
    // Solid, so a line aimed at a post always catches
    const at = d.clone().multiplyScalar(top + 0.9);
    markMetal(physicsManager.world.createCollider(RAPIER.ColliderDesc.ball(0.5), fixedBody(at, d)));
    positions.set(`${site.id}:anchor${k}`, at);
    const ring = (r: number, h: number) => offsetDir(dir, east, north, Math.cos(a) * r, Math.sin(a) * r).multiplyScalar(top + h);
    anchors.push({ at, via: ring(SHELF_RADIUS + COL_R + 1.3, 2.6), landing: ring(DECK_RADIUS - 3.5, 2.2) });
  });
}

// --- Consoles on a shelf deck ---

function buildConsole(site: Site) {
  materials();
  const shelf = site.on ? shelves.get(site.on) : undefined;
  if (site.on && !shelf) return;
  // On a shelf's deck, or on the ground (the Heart's floor)
  const [e, n] = site.offset ?? [0, 0];
  const centre = shelf ? shelf.dir : site.dir.clone().normalize();
  const d = shelf ? offsetDir(shelf.dir, shelf.east, shelf.north, e, n) : siteDir(site);
  const floor = shelf ? shelf.top + 0.3 : groundAt(d);
  const q = new THREE.Quaternion().setFromUnitVectors(UP, d);
  // Face the centre: the machine stands on the outside
  const toCenter = centre.clone().sub(d).projectOnPlane(d).normalize();
  const zNow = new THREE.Vector3(0, 0, 1).applyQuaternion(q);
  const xNow = new THREE.Vector3(1, 0, 0).applyQuaternion(q);
  q.multiply(new THREE.Quaternion().setFromAxisAngle(UP, Math.atan2(toCenter.dot(xNow), toCenter.dot(zNow))));

  const screen = new THREE.MeshStandardMaterial({ color: 0x050505, emissive: 0xaa2222, emissiveIntensity: 1.6 });
  const glow = new THREE.MeshStandardMaterial({ color: 0x111111, emissive: 0x22ffcc, emissiveIntensity: 0.3 });
  const group = new THREE.Group();
  group.position.copy(d.clone().multiplyScalar(floor));
  group.quaternion.copy(q);

  // Pedestal and screen (where the player stands)
  const pedestal = new THREE.Mesh(new RoundedBoxGeometry(0.7, 1.1, 0.45, 2, 0.06), darkMetal);
  pedestal.position.y = 0.55;
  const panel = new THREE.Mesh(new THREE.PlaneGeometry(0.6, 0.4), screen);
  panel.position.set(0, 1.0, 0.24);
  panel.rotation.x = -0.4;
  group.add(pedestal, panel);

  // The machine behind it
  if (site.label === "GENERATOR") {
    const drum = new THREE.Mesh(new THREE.CylinderGeometry(1.2, 1.2, 2.2, 16), metal);
    drum.position.set(0, 1.1, -1.8);
    const ring = new THREE.Mesh(new THREE.TorusGeometry(1.25, 0.12, 6, 24), glow);
    ring.position.set(0, 1.1, -1.8);
    ring.rotation.x = Math.PI / 2;
    group.add(drum, ring);
  } else if (site.label === "SCRUBBERS") {
    for (let k = -1; k <= 1; k++) {
      const tank = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.45, 2.6, 12), metal);
      tank.position.set(k * 1.1, 1.3, -1.6);
      const band = new THREE.Mesh(new THREE.TorusGeometry(0.47, 0.06, 6, 16), glow);
      band.position.set(k * 1.1, 1.8, -1.6);
      band.rotation.x = Math.PI / 2;
      group.add(tank, band);
    }
  } else {
    const lab = new THREE.Mesh(new RoundedBoxGeometry(3.2, 2.4, 2.4, 3, 0.1), metal);
    lab.position.set(0, 1.2, -2.1);
    const window = new THREE.Mesh(new THREE.PlaneGeometry(2.2, 0.6), glow);
    window.position.set(0, 1.6, -0.89);
    group.add(lab, window);
  }
  group.traverse((o) => {
    if ((o as THREE.Mesh).isMesh) o.castShadow = true;
  });
  renderer.scene.add(group);

  // Solid as drawn: the pedestal you stand at, and the machine behind it
  // (one box stood in for all three: the generator's drum and the
  // scrubbers' tanks stuck out of it, the pedestal was a ghost)
  const parts: { shape: RAPIER.ColliderDesc; at: THREE.Vector3 }[] = [
    { shape: RAPIER.ColliderDesc.cuboid(0.35, 0.55, 0.225), at: new THREE.Vector3(0, 0.55, 0) },
  ];
  if (site.label === "GENERATOR") {
    parts.push({ shape: RAPIER.ColliderDesc.cylinder(1.1, 1.22), at: new THREE.Vector3(0, 1.1, -1.8) });
  } else if (site.label === "SCRUBBERS") {
    for (let k = -1; k <= 1; k++) parts.push({ shape: RAPIER.ColliderDesc.cylinder(1.3, 0.46), at: new THREE.Vector3(k * 1.1, 1.3, -1.6) });
  } else {
    parts.push({ shape: RAPIER.ColliderDesc.cuboid(1.6, 1.2, 1.2), at: new THREE.Vector3(0, 1.2, -2.1) });
  }
  solidParts(group, parts);

  consoles.set(site.id, { screen, glow, online: false });
  positions.set(site.id, d.clone().multiplyScalar(floor + 1));
}

// --- The pilot's lander ---

function buildLander(site: Site) {
  materials();
  const dir = site.dir.clone().normalize();
  const { east, north } = basis(dir);
  const ground = getPlanetHeight(dir, R);
  const q = new THREE.Quaternion().setFromUnitVectors(UP, dir);

  const group = new THREE.Group();
  group.position.copy(dir.clone().multiplyScalar(ground));
  group.quaternion.copy(q);

  // Scorched ground, lying on the ground (a flat disc floated over the
  // downhill side of the slope it crashed on)
  const scorch = groundDecal(group.position, 7.5, decalMaterial(scorchTexture(0.4, 7.5)));
  renderer.scene.add(scorch);

  // Fuselage nose-down in the dirt, one wing torn off beside it
  const hull = new THREE.Mesh(new THREE.CapsuleGeometry(1.3, 4.6, 6, 12), metal);
  hull.rotation.set(0.5, 0.3, 1.25);
  hull.position.set(0, 1.2, 0);
  const wing = new THREE.Mesh(new THREE.BoxGeometry(5, 0.18, 1.6), darkMetal);
  wing.rotation.set(0.15, 0.8, 0.35);
  wing.position.set(4.2, 0.5, 2.5);
  const fin = new THREE.Mesh(new THREE.BoxGeometry(0.15, 1.8, 1.4), darkMetal);
  fin.position.set(-2.2, 2.4, -0.8);
  fin.rotation.set(0.2, 0.3, 0.5);
  const beacon = new THREE.Mesh(new THREE.SphereGeometry(0.22, 8, 6), blinker(0xffaa22));
  beacon.position.set(-1.6, 2.9, -0.3);
  group.add(hull, wing, fin, beacon);
  group.traverse((o) => {
    if ((o as THREE.Mesh).isMesh && o !== scorch) o.castShadow = true;
  });
  renderer.scene.add(group);

  // Solid as drawn: the hull (a capsule along the fuselage), the torn wing
  // and the fin (you used to walk through both)
  solidParts(group, [
    { shape: RAPIER.ColliderDesc.capsule(2.3, 1.25), at: hull.position.clone(), q: hull.quaternion.clone() },
    { shape: RAPIER.ColliderDesc.cuboid(2.5, 0.09, 0.8), at: wing.position.clone(), q: wing.quaternion.clone() },
    { shape: RAPIER.ColliderDesc.cuboid(0.075, 0.9, 0.7), at: fin.position.clone(), q: fin.quaternion.clone() },
  ]);

  // Reach point: the open cockpit side
  positions.set(site.id, offsetDir(dir, east, north, 2.5, -2).multiplyScalar(ground + 1));
}

/**
 * The pit's floor: a flat plate of dead rock. The terrain mesh is too
 * coarse (~4.6 m between vertices) to keep a 32 m sinkhole's floor level, so
 * without it the bottom tilts and the player slides. Creatures stand on it
 * too (it counts as a shelf for their footing).
 */
function buildPitFloor() {
  const pit = getPit();
  if (!pit) return;
  materials();
  const dir = pit.dir.clone();
  const { east, north } = basis(dir);
  const radius = pit.floor + 1.5;
  let top = -Infinity;
  for (let e = -radius; e <= radius; e += 1.5) {
    for (let n = -radius; n <= radius; n += 1.5) {
      if (Math.hypot(e, n) > radius) continue;
      top = Math.max(top, getPlanetHeight(offsetDir(dir, east, north, e, n), R));
    }
  }
  top += 0.05;
  curvedDisc(dir, radius, top, basalt, "rock");
  shelves.set("pit-floor", {
    dir,
    top,
    cosInner: Math.cos((radius - 0.5) / R),
    cosOuter: Math.cos((radius + 0.5) / R),
    east,
    north,
  });
}

// --- Chapter 4: windbreaks, the vent, Vasquez ---

const windbreaks: THREE.Vector3[] = [];
/** Where the windbreak rocks stand (the wind is cut in their lee). */
export function windbreakPositions(): THREE.Vector3[] {
  return windbreaks;
}

/** A cluster of big boulders: shelter from the Heart's gusts. */
function buildWindbreak(site: Site) {
  const dir = siteDir(site);
  const { east, north } = basis(dir);
  const mat = boulderMaterial();
  const parts: [number, number, number][] = [
    [0, 0, 2.6],
    [1.9, 0.8, 1.8],
    [-1.7, 0.5, 1.6],
  ];
  parts.forEach(([e, n, size], k) => {
    const d = offsetDir(dir, east, north, e, n);
    const g = groundAt(d);
    const rock = new THREE.Mesh(boulderGeometry(11 + k * 3.7 + windbreaks.length * 5.1), mat);
    rock.position.copy(d.clone().multiplyScalar(g + size * 0.35));
    rock.quaternion.setFromUnitVectors(UP, d);
    rock.rotateY(rand() * 6);
    rock.scale.set(size, size * 1.3, size);
    rock.castShadow = true;
    rock.receiveShadow = true;
    renderer.scene.add(rock);
    // Its own shape (coarser), scaled and turned like the rock; a ball of
    // 0.85 × size stood off a rock 1.3 × as tall as it is wide
    const coarse = boulderGeometry(11 + k * 3.7 + windbreaks.length * 5.1, 1);
    const pts = new Float32Array(coarse.getAttribute("position").array);
    coarse.dispose();
    for (let i = 0; i < pts.length; i += 3) {
      pts[i] *= size;
      pts[i + 1] *= size * 1.3;
      pts[i + 2] *= size;
    }
    const hull = RAPIER.ColliderDesc.convexHull(pts) ?? RAPIER.ColliderDesc.ball(size * 0.85);
    markSurface(physicsManager.world.createCollider(hull, fixedBody(rock.position, d, rock.quaternion)), "rock");
  });
  windbreaks.push(dir.clone().multiplyScalar(groundAt(dir)));
  positions.set(site.id, dir.clone().multiplyScalar(groundAt(dir) + 1));
}

// The column of storm rising out of the Heart
let ventMat: THREE.ShaderMaterial | null = null;
function buildVent(site: Site) {
  const dir = site.dir.clone().normalize();
  const base = groundAt(dir);
  const geo = new THREE.CylinderGeometry(30, 6, 240, 40, 1, true);
  geo.translate(0, 120, 0);
  ventMat = new THREE.ShaderMaterial({
    uniforms: { uTime: { value: 0 }, uStrength: { value: 0.3 }, uColor: { value: new THREE.Color(0.45, 0.38, 0.33) } },
    vertexShader: `
      varying vec2 vUv;
      varying vec3 vN;
      varying vec3 vV;
      void main() {
        vUv = uv;
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vN = normalize(normalMatrix * normal);
        vV = normalize(-mv.xyz);
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: `
      uniform float uTime;
      uniform float uStrength;
      uniform vec3 uColor;
      varying vec2 vUv;
      varying vec3 vN;
      varying vec3 vV;
      float h(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
      float n2(vec2 p) {
        vec2 i = floor(p), f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        return mix(mix(h(i), h(i + vec2(1, 0)), f.x), mix(h(i + vec2(0, 1)), h(i + vec2(1, 1)), f.x), f.y);
      }
      void main() {
        // Dust rising and twisting up the column, densest low and at its core
        vec2 p = vec2(vUv.x * 7.0 + vUv.y * 2.5, vUv.y * 3.0 - uTime * 0.18);
        float d = n2(p * 2.0) * 0.6 + n2(p * 5.0 + 3.1) * 0.3 + n2(p * 11.0) * 0.1;
        float core = pow(abs(dot(vN, vV)), 1.5);
        float a = smoothstep(0.35, 0.85, d) * core * (1.0 - vUv.y) * smoothstep(0.0, 0.05, vUv.y);
        a *= 0.08 + 0.32 * uStrength;
        gl_FragColor = vec4(uColor * (0.6 + 0.6 * d), a);
      }`,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const column = new THREE.Mesh(geo, ventMat);
  column.position.copy(dir.clone().multiplyScalar(base - 1));
  column.quaternion.setFromUnitVectors(UP, dir);
  column.frustumCulled = false;
  renderer.scene.add(column);
  positions.set(site.id, dir.clone().multiplyScalar(base + 1));
}

/** Vent column animation: denser when the Heart breathes out. */
export function updateVent(elapsed: number, strength: number) {
  if (!ventMat) return;
  ventMat.uniforms.uTime.value = elapsed;
  ventMat.uniforms.uStrength.value = THREE.MathUtils.lerp(ventMat.uniforms.uStrength.value, 0.25 + 0.75 * strength, 0.05);
}

// Vasquez: the commander, three years in the Heart, the crystal grown
// through her suit. The same suit as the player's, worn to the bone, with
// quartz breaking out of the shoulders and back. She idles; she doesn't fight.
let vasquezMixer: THREE.AnimationMixer | null = null;
function buildVasquez(site: Site) {
  const dir = siteDir(site);
  const ground = groundAt(dir);
  const group = new THREE.Group();
  group.position.copy(dir.clone().multiplyScalar(ground));
  group.quaternion.setFromUnitVectors(UP, dir);
  // Face the Heart's centre
  const toCentre = site.dir.clone().normalize().sub(dir).projectOnPlane(dir).normalize();
  const zNow = new THREE.Vector3(0, 0, 1).applyQuaternion(group.quaternion);
  const xNow = new THREE.Vector3(1, 0, 0).applyQuaternion(group.quaternion);
  group.rotateY(Math.atan2(toCentre.dot(xNow), toCentre.dot(zNow)));

  const gltf = assetManager.getModel("astronaut");
  if (gltf) {
    const model = skeletonClone(gltf.scene) as THREE.Group;
    const worn = new Map<THREE.Material, THREE.Material>();
    model.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      m.castShadow = true;
      m.frustumCulled = false;
      const src = m.material as THREE.MeshStandardMaterial;
      let w = worn.get(src);
      if (!w) {
        const c = src.clone();
        // Faded, dust-stained, a little crystal-violet in the weave
        c.color.lerp(new THREE.Color(0.18, 0.15, 0.17), 0.55);
        c.roughness = Math.min(1, c.roughness + 0.15);
        c.metalness = 0.05;
        c.emissive = new THREE.Color(0x3a1f5a);
        c.emissiveIntensity = 0.15;
        worn.set(src, c);
        w = c;
      }
      m.material = w;
    });
    // The source model is ~1.9 m tall facing +Z; the game faces -Z
    model.rotation.y = Math.PI;
    group.add(model);
    // Her face, behind cracked glass, half grown over with crystal
    fitHelmet(model, "vasquez");
    const idle = gltf.animations.find((a) => /Idle_Neutral/i.test(a.name)) ?? gltf.animations.find((a) => /Idle/i.test(a.name));
    if (idle) {
      vasquezMixer = new THREE.AnimationMixer(model);
      vasquezMixer.clipAction(idle).play();
    }
  } else {
    const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.32, 0.95, 4, 10), new THREE.MeshStandardMaterial({ color: 0x4a4246, roughness: 0.85 }));
    body.position.y = 0.95;
    group.add(body);
  }
  // Crystal breaking out of her shoulders and back: clusters of small
  // shards growing out of the suit, not a few big blades (which read as
  // wings at any distance)
  const spots: [number, number, number, number, number][] = [
    // position (x, y, z), length, girth
    [0.2, 1.47, -0.16, 0.24, 0.07],
    [0.15, 1.42, -0.22, 0.17, 0.05],
    [0.25, 1.4, -0.08, 0.13, 0.045],
    [0.12, 1.5, -0.12, 0.11, 0.035],
    [-0.17, 1.48, -0.18, 0.2, 0.06],
    [-0.22, 1.42, -0.1, 0.14, 0.045],
    [-0.12, 1.44, -0.24, 0.12, 0.04],
    [0.02, 1.3, -0.27, 0.28, 0.08],
    [0.08, 1.22, -0.26, 0.16, 0.05],
    [-0.06, 1.18, -0.26, 0.19, 0.055],
    [0.05, 1.02, -0.24, 0.12, 0.04],
    [-0.09, 1.07, -0.24, 0.1, 0.035],
  ];
  const quartz = new THREE.InstancedMesh(crystalGeometry(), crystalMaterial("vasquez", 0x1a1128, 0x7a4cc0, 0.16), spots.length);
  const m4 = new THREE.Matrix4();
  spots.forEach(([x, y, z, len, girth], i) => {
    // Out of the body and a little up, each at its own angle
    const out = new THREE.Vector3(x, 0, z).normalize();
    const q = new THREE.Quaternion().setFromUnitVectors(
      new THREE.Vector3(0, 1, 0),
      out.multiplyScalar(0.85).add(new THREE.Vector3((rand() - 0.5) * 0.4, 0.45 + rand() * 0.3, (rand() - 0.5) * 0.4)).normalize(),
    );
    m4.compose(new THREE.Vector3(x, y, z), q, new THREE.Vector3(girth, len, girth));
    quartz.setMatrixAt(i, m4);
  });
  group.add(quartz);
  renderer.scene.add(group);
  solidParts(group, [{ shape: RAPIER.ColliderDesc.capsule(0.6, 0.34), at: new THREE.Vector3(0, 0.95, 0) }], "crystal");
  positions.set(site.id, dir.clone().multiplyScalar(ground + 1));
}

/** Build every site in the chapter (shelves first: consoles stand on them). */
export function createSites(chapter: Chapter) {
  buildPitFloor();
  const sites = chapter.world.sites ?? [];
  for (const s of sites) if (s.kind === "shelf") buildShelf(s);
  for (const s of sites) if (s.kind === "console") buildConsole(s);
  for (const s of sites) if (s.kind === "lander") buildLander(s);
  for (const s of sites) if (s.kind === "ledge") buildLedge(s);
  for (const s of sites) if (s.kind === "echo") buildEcho(s);
  for (const s of sites) if (s.kind === "beacon") buildBeacon(s);
  for (const s of sites) if (s.kind === "forest") buildForest(s);
  for (const s of sites) if (s.kind === "windbreak") buildWindbreak(s);
  for (const s of sites) if (s.kind === "vent") buildVent(s);
  for (const s of sites) if (s.kind === "vasquez") buildVasquez(s);

  // What these places sound like: a console hums once it is back on (the
  // station comes alive by ear as you restore it); memory crystals, the
  // crystal forest and the crystal over Vasquez shimmer
  for (const s of sites) {
    const at = positions.get(s.id);
    if (!at) continue;
    if (s.kind === "console") addMachine(at, 1, () => !!consoles.get(s.id)?.online);
    if (s.kind === "echo" || s.kind === "forest" || s.kind === "vasquez") addCrystal(at);
  }
}
