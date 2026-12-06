import * as THREE from "three";
import RAPIER from "@dimforge/rapier3d-compat";
import { physicsManager } from "../../managers/PhysicsManager";
import { renderer } from "../../core/Renderer";
import { getPlanetHeight } from "./PlanetFactory";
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
    v.glow.emissiveIntensity = 2.5;
  } else if (!online) {
    v.screen.emissive.setHex(progress > 0 ? 0xffaa33 : 0xaa2222);
    v.glow.emissiveIntensity = 0.3 + progress * 2.5;
  }
}

/** Blink the mast and lander beacons (render tick). */
export function updateSiteVisuals(elapsed: number) {
  const on = Math.sin(elapsed * 3) > 0.2 ? 4 : 0.2;
  for (const m of blinkers) m.emissiveIntensity = on;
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
  basalt = new THREE.MeshStandardMaterial({ color: 0x24202c, roughness: 0.92, metalness: 0.05, flatShading: true });
  metal = new THREE.MeshStandardMaterial({ color: 0x8a909a, roughness: 0.45, metalness: 0.7 });
  darkMetal = new THREE.MeshStandardMaterial({ color: 0x3a3f48, roughness: 0.6, metalness: 0.6 });
}

function blinker(color: number): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ color: 0x110000, emissive: color, emissiveIntensity: 3 });
  blinkers.push(m);
  return m;
}

/** A fixed body at `pos`, oriented so local +Y is `up`. */
function fixedBody(pos: THREE.Vector3, up: THREE.Vector3, quat?: THREE.Quaternion) {
  const q = quat ?? new THREE.Quaternion().setFromUnitVectors(UP, up);
  return physicsManager.world.createRigidBody(
    RAPIER.RigidBodyDesc.fixed().setTranslation(pos.x, pos.y, pos.z).setRotation({ x: q.x, y: q.y, z: q.z, w: q.w }),
  );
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
    physicsManager.world.createCollider(RAPIER.ColliderDesc.cylinder(h / 2, COL_R * 0.92), body);
  });
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  renderer.scene.add(mesh);

  // The deck: a grated disc that makes the top walkable
  const deckCenter = dir.clone().multiplyScalar(top + 0.15);
  const deck = new THREE.Mesh(new THREE.CylinderGeometry(DECK_RADIUS, DECK_RADIUS, 0.3, 32), darkMetal);
  deck.position.copy(deckCenter);
  deck.quaternion.setFromUnitVectors(UP, dir);
  deck.receiveShadow = true;
  renderer.scene.add(deck);
  physicsManager.world.createCollider(RAPIER.ColliderDesc.cylinder(0.15, DECK_RADIUS), fixedBody(deckCenter, dir));

  // Hab dome: the station's heart, and the landmark from the plains
  const domePos = offsetDir(dir, east, north, 0, 1.5).multiplyScalar(top + 0.3);
  const dome = new THREE.Mesh(new THREE.SphereGeometry(3, 24, 12, 0, Math.PI * 2, 0, Math.PI / 2), metal);
  dome.position.copy(domePos);
  dome.quaternion.setFromUnitVectors(UP, dir);
  dome.castShadow = true;
  renderer.scene.add(dome);
  physicsManager.world.createCollider(RAPIER.ColliderDesc.ball(2.9), fixedBody(domePos, dir));

  // Antenna mast with a blinking light, visible across the plains
  const mastPos = offsetDir(dir, east, north, 3.5, -3.5);
  const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.22, 16, 6), metal);
  mast.position.copy(mastPos.clone().multiplyScalar(top + 8));
  mast.quaternion.setFromUnitVectors(UP, mastPos);
  renderer.scene.add(mast);
  const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.35, 8, 6), blinker(0xff3344));
  lamp.position.copy(mastPos.clone().multiplyScalar(top + 16.3));
  renderer.scene.add(lamp);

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
    physicsManager.world.createCollider(RAPIER.ColliderDesc.ball(0.5), fixedBody(at, d));
    positions.set(`${site.id}:anchor${k}`, at);
    const ring = (r: number, h: number) => offsetDir(dir, east, north, Math.cos(a) * r, Math.sin(a) * r).multiplyScalar(top + h);
    anchors.push({ at, via: ring(SHELF_RADIUS + COL_R + 1.3, 2.6), landing: ring(DECK_RADIUS - 2.5, 2.2) });
  });
}

// --- Consoles on a shelf deck ---

function buildConsole(site: Site) {
  materials();
  const shelf = site.on ? shelves.get(site.on) : undefined;
  if (!shelf) return;
  const [e, n] = site.offset ?? [0, 0];
  const d = offsetDir(shelf.dir, shelf.east, shelf.north, e, n);
  const floor = shelf.top + 0.3;
  const q = new THREE.Quaternion().setFromUnitVectors(UP, d);
  // Face the deck's centre: the machine stands on the outside
  const toCenter = shelf.dir.clone().sub(d).projectOnPlane(d).normalize();
  const zNow = new THREE.Vector3(0, 0, 1).applyQuaternion(q);
  const xNow = new THREE.Vector3(1, 0, 0).applyQuaternion(q);
  q.multiply(new THREE.Quaternion().setFromAxisAngle(UP, Math.atan2(toCenter.dot(xNow), toCenter.dot(zNow))));

  const screen = new THREE.MeshStandardMaterial({ color: 0x050505, emissive: 0xaa2222, emissiveIntensity: 1.6 });
  const glow = new THREE.MeshStandardMaterial({ color: 0x111111, emissive: 0x22ffcc, emissiveIntensity: 0.3 });
  const group = new THREE.Group();
  group.position.copy(d.clone().multiplyScalar(floor));
  group.quaternion.copy(q);

  // Pedestal and screen (where the player stands)
  const pedestal = new THREE.Mesh(new THREE.BoxGeometry(0.7, 1.1, 0.45), darkMetal);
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
    const lab = new THREE.Mesh(new THREE.BoxGeometry(3.2, 2.4, 2.4), metal);
    lab.position.set(0, 1.2, -2.1);
    const window = new THREE.Mesh(new THREE.PlaneGeometry(2.2, 0.6), glow);
    window.position.set(0, 1.6, -0.89);
    group.add(lab, window);
  }
  group.traverse((o) => {
    if ((o as THREE.Mesh).isMesh) o.castShadow = true;
  });
  renderer.scene.add(group);

  // One collider for the machine block behind the pedestal
  const back = new THREE.Vector3(0, 1.2, -1.9).applyQuaternion(q).add(group.position);
  physicsManager.world.createCollider(RAPIER.ColliderDesc.cuboid(1.5, 1.2, 1.1), fixedBody(back, d, q));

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

  // Scorched ground
  const scorch = new THREE.Mesh(
    new THREE.CircleGeometry(7, 24),
    new THREE.MeshStandardMaterial({ color: 0x0c0a0c, roughness: 1, transparent: true, opacity: 0.85 }),
  );
  scorch.rotation.x = -Math.PI / 2;
  scorch.position.y = 0.08;
  group.add(scorch);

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

  // Hull collider (a capsule along the fuselage)
  const hullQ = q.clone().multiply(new THREE.Quaternion().setFromEuler(hull.rotation));
  const hullPos = hull.position.clone().applyQuaternion(q).add(group.position);
  physicsManager.world.createCollider(RAPIER.ColliderDesc.capsule(2.3, 1.25), fixedBody(hullPos, dir, hullQ));

  // Reach point: the open cockpit side
  positions.set(site.id, offsetDir(dir, east, north, 2.5, -2).multiplyScalar(ground + 1));
}

/** Build every site in the chapter (shelves first: consoles stand on them). */
export function createSites(chapter: Chapter) {
  const sites = chapter.world.sites ?? [];
  for (const s of sites) if (s.kind === "shelf") buildShelf(s);
  for (const s of sites) if (s.kind === "console") buildConsole(s);
  for (const s of sites) if (s.kind === "lander") buildLander(s);
}
