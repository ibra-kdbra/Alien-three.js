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
import { fitHelmet, type FaceStyle } from "./Helmet";
import { wind } from "../systems/WindSystem";
import { network, nodeLit } from "../../core/Network";
import { decalMaterial, groundDecal } from "./GroundDecal";
import { scorchTexture } from "../../utils/ProceduralTexture";
import { blinkNavLights, buildDropship, halo, type NavLight } from "./DropshipModel";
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
/** Glows round small lamps, faded out close up (they'd fill the view). */
const blinkHalos: { mat: THREE.SpriteMaterial; at: THREE.Vector3 }[] = [];
let landerLights: NavLight[] = [];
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

/** The uplink's node lamps, one per relay. */
const NODES = 3;
const nodeLamps: THREE.MeshBasicMaterial[] = [];
const LAMP_LIT = new THREE.Color(0x22ffcc);
const LAMP_OUT = new THREE.Color(0x0a1412);
function updateNodeLamps(elapsed: number) {
  nodeLamps.forEach((m, k) => {
    if (!nodeLit(k, NODES)) m.color.copy(LAMP_OUT);
    else if (network.mode === "waking") m.color.copy(LAMP_LIT).multiplyScalar(Math.sin(elapsed * 11 + k * 1.7) > 0 ? 2.2 : 0.4);
    else m.color.copy(LAMP_LIT);
  });
}

/** Blink the mast and lander beacons (render tick). */
export function updateSiteVisuals(elapsed: number) {
  const on = Math.sin(elapsed * 3) > 0.2 ? 4 : 0.2;
  for (const m of blinkers) m.emissiveIntensity = on;
  const cam = renderer.camera.getWorldPosition(_camAt);
  for (const h of blinkHalos) {
    const near = THREE.MathUtils.smoothstep(cam.distanceTo(h.at), 5, 14);
    h.mat.opacity = (on > 1 ? 0.85 : 0.06) * near;
  }
  if (landerLights.length) blinkNavLights(landerLights, elapsed);
  // Unread memory crystals breathe; read ones settle
  for (const e of echoes.values()) {
    const k = e.fused ? 0.35 : 1;
    e.mat.emissiveIntensity = (e.read ? 0.12 : 0.45 + Math.sin(elapsed * 2.2 + e.phase) * 0.25) * k;
  }
  const delta = Math.min(0.1, Math.max(0, elapsed - lastSiteTick));
  lastSiteTick = elapsed;
  vasquezMixer?.update(delta);
  updateSeating(delta);
  if (nodeLamps.length) updateNodeLamps(elapsed);
  updateVent(elapsed, wind.strength);
  updateGhosts(elapsed);
}
let lastSiteTick = 0;
const _camAt = new THREE.Vector3();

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
    buildRenn(group, mat, site);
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

// --- Renn, in his column; Sol, who came down and stayed ---

/**
 * Renn stands where the crystal took him, inside a column of memory
 * crystal that has grown over his head; Sol sits with her back against it,
 * facing out, the same crystal growing over her legs. Both face the pit's
 * centre, the way the player comes in.
 */
function buildRenn(group: THREE.Group, mat: THREE.Material, site: Site) {
  group.updateMatrixWorld(true);
  const centre = site.dir.clone().normalize().multiplyScalar(group.position.length());
  const toward = group.worldToLocal(centre);
  const yaw = Math.atan2(toward.x, toward.z); // +Z of `inner` looks at the centre
  const inner = new THREE.Group();
  inner.rotation.y = yaw;
  group.add(inner);

  const blade = crystalGeometry();
  const grow = (into: THREE.Object3D, list: [x: number, z: number, h: number, w: number, tx: number, tz: number, turn: number][], y = -0.1) => {
    for (const [x, z, h, w, tx, tz, turn] of list) {
      const m = new THREE.Mesh(blade, mat);
      m.scale.set(w, h, w);
      m.position.set(x, y, z);
      m.rotation.set(tx, turn, tz);
      m.renderOrder = 2; // over the bodies inside
      into.add(m);
    }
  };

  // Renn: still, head down a little, as if listening to it
  const renn = crewFigure({ face: "renn", stain: 0x2c3033, stainAmount: 0.45, glow: 0x1f6f69, glowIntensity: 0.06 }, (bone) => {
    bend(bone("Neck"), 0.12);
    bend(bone("Head"), 0.22);
  });
  if (renn) {
    renn.model.rotation.y += FIGURE_TURN;
    inner.add(renn.model);
  }
  grow(inner, [
    // The column he stands in, and the points that grew out of it, behind
    [0, 0, 2.55, 1.6, 0, 0, 0.3],
    [0.72, -0.48, 1.95, 0.8, -0.26, -0.34, 0.4],
    [-0.78, -0.36, 1.65, 0.72, -0.2, 0.4, 1.0],
    [0.12, -0.92, 2.25, 0.78, -0.36, 0.05, 0.2],
    [-0.38, -0.88, 1.2, 0.52, -0.42, 0.26, 0.7],
    [0.9, 0.3, 1.05, 0.46, 0.2, -0.46, 0.5],
  ]);

  // Sol: sitting against the column, legs out, head bowed toward him
  const seat = new THREE.Group();
  const out = new THREE.Vector3(-0.83, 0, 0.56).normalize();
  seat.position.copy(out).multiplyScalar(1.02);
  seat.rotation.y = Math.atan2(out.x, out.z); // +Z of `seat` faces out
  inner.add(seat);
  // (head bowed and turned toward him)
  const sol = crewFigure({ face: "sol", stain: 0x2e2a28, stainAmount: 0.45, glow: 0x1f6f69, glowIntensity: 0.05 }, (bone, model) =>
    sitPose(bone, model, 0.4),
  );
  if (sol) {
    sol.model.rotation.y += FIGURE_TURN;
    // Seat her: the hips just off the ground
    sol.model.updateMatrixWorld(true);
    const hips = new THREE.Vector3();
    let hipBone: THREE.Object3D | undefined;
    sol.model.traverse((o) => {
      if (!hipBone && (o as THREE.Bone).isBone && o.name === "Hips") hipBone = o;
    });
    hipBone?.getWorldPosition(hips);
    sol.model.position.y = 0.16 - hips.y;
    seat.add(sol.model);
  }
  grow(seat, [
    // Over her shins, and up both sides of her into the column
    [0.12, 0.45, 0.32, 0.2, 1.1, -0.25, 0.3],
    [-0.1, 0.62, 0.26, 0.17, 1.2, 0.3, 0.9],
    [0.4, 0.05, 0.7, 0.3, 0.1, -0.55, 0.2],
    [-0.42, -0.08, 0.85, 0.34, -0.1, 0.5, 0.6],
  ], -0.05);

  // Solid: the column, and Sol at its foot
  const solAt = seat.position.clone().applyAxisAngle(UP, yaw).setY(0.4);
  group.userData.parts = [
    { shape: RAPIER.ColliderDesc.cylinder(1.25, 1.2), at: new THREE.Vector3(0, 1.25, 0) },
    { shape: RAPIER.ColliderDesc.cuboid(0.38, 0.4, 0.55), at: solAt, q: new THREE.Quaternion().setFromAxisAngle(UP, yaw + seat.rotation.y) },
  ];
}

/** The model's facing in a figure's frame (checked on screen: they face +Z). */
const FIGURE_TURN = Math.PI;

/**
 * Sitting on the ground: legs out in front, a little apart, knees soft,
 * hands in the lap, back leaning, head bowed (and turned by `look`).
 */
function sitPose(bone: (name: string) => THREE.Object3D | undefined, model: THREE.Object3D, look = 0) {
  // Directions in the model's frame as it stands: its front, its side, down
  const q = model.getWorldQuaternion(new THREE.Quaternion());
  const fwd = new THREE.Vector3(0, 0, 1).applyQuaternion(q);
  const side = new THREE.Vector3(1, 0, 0).applyQuaternion(q);
  const down = new THREE.Vector3(0, -1, 0).applyQuaternion(q);
  const dir = (f: number, s: number, d: number) => fwd.clone().multiplyScalar(f).addScaledVector(side, s).addScaledVector(down, d);
  for (const [s, k] of [["L", 1], ["R", -1]] as const) {
    aimBone(bone(`UpperLeg.${s}`), bone(`LowerLeg.${s}`), dir(1, 0.12 * k, 0.04));
    aimBone(bone(`LowerLeg.${s}`), bone(`Foot.${s}`), dir(1, 0.05 * k, 0.14));
    aimBone(bone(`UpperArm.${s}`), bone(`LowerArm.${s}`), dir(0.45, 0.18 * k, 1));
    aimBone(bone(`LowerArm.${s}`), bone(`Wrist.${s}`), dir(1, -0.25 * k, 0.35));
  }
  turnBone(bone("Abdomen"), side, -0.12);
  turnBone(bone("Neck"), side, 0.25);
  turnBone(bone("Head"), side, 0.3);
  if (look) turnBone(bone("Head"), down.clone().negate(), look);
}

/** Model-space height of a figure's hips (for seating it). */
function hipsHeight(model: THREE.Object3D): number {
  model.updateMatrixWorld(true);
  let hips: THREE.Object3D | undefined;
  model.traverse((o) => {
    if (!hips && (o as THREE.Bone).isBone && o.name === "Hips") hips = o;
  });
  if (!hips) return 0.9;
  const at = hips.getWorldPosition(new THREE.Vector3());
  return model.parent ? model.parent.worldToLocal(at).y : at.y;
}

// --- Figures that move after the world is built (Vasquez sits) ---

interface Seat {
  model: THREE.Object3D;
  /** What moves down with her (the crystal on her back). */
  with: THREE.Object3D[];
  bones: { bone: THREE.Object3D; from: THREE.Quaternion; to: THREE.Quaternion }[];
  drop: number;
  t: number;
}
const seats = new Map<string, { model: THREE.Object3D; with: THREE.Object3D[]; stopIdle: () => void }>();
let seating: Seat | null = null;

/**
 * A figure at a site sits down where it stands, over a couple of seconds
 * (or at once, restoring a checkpoint).
 */
export function seatFigure(id: string, instant = false) {
  const f = seats.get(id);
  if (!f) return;
  seats.delete(id);
  seated.add(id);
  f.stopIdle();
  const bones = new Map<string, THREE.Object3D>();
  f.model.traverse((o) => {
    if ((o as THREE.Bone).isBone) bones.set(o.name.replace(/[._]/g, ""), o);
  });
  const all = [...bones.values()];
  const from = all.map((b) => b.quaternion.clone());
  const hipsStanding = hipsHeight(f.model);
  sitPose((name) => bones.get(name.replace(/[._]/g, "")), f.model);
  const to = all.map((b) => b.quaternion.clone());
  all.forEach((b, i) => b.quaternion.copy(from[i]));
  seating = {
    model: f.model,
    with: f.with,
    bones: all.map((bone, i) => ({ bone, from: from[i], to: to[i] })),
    drop: 0.16 - hipsStanding,
    t: instant ? 1 : 0,
  };
  updateSeating(0);
}

/** Has the figure at this site sat down (all the way)? */
export function figureSeated(id: string): boolean {
  return seated.has(id) && !seating;
}
const seated = new Set<string>();

function updateSeating(delta: number) {
  const s = seating;
  if (!s) return;
  s.t = Math.min(1, s.t + delta / 2.4);
  const w = THREE.MathUtils.smootherstep(s.t, 0, 1);
  for (const b of s.bones) b.bone.quaternion.slerpQuaternions(b.from, b.to, w);
  s.model.position.y = s.drop * w;
  for (const o of s.with) o.position.y = s.drop * w;
  if (s.t >= 1) seating = null;
}

// --- The MERIDIAN beacon ---

function buildBeacon(site: Site) {
  materials();
  const dir = siteDir(site);
  const ground = groundAt(dir);
  const group = new THREE.Group();
  group.position.copy(dir.clone().multiplyScalar(ground));
  group.quaternion.setFromUnitVectors(UP, dir);
  group.rotateY(0.7); // (not rand(): that would reshuffle the forest built after it)

  // A suit beacon on a survey tripod: three splayed legs on pads, a rugged
  // housing with MERIDIAN's orange band, a mast with a dipole and a whip,
  // and the amber lamp that keys when someone far off presses send
  const orange = new THREE.MeshStandardMaterial({ color: 0xb4521c, roughness: 0.6, metalness: 0.3 });
  const hub = new THREE.Vector3(0, 1.08, 0);
  for (let k = 0; k < 3; k++) {
    const a = (k / 3) * Math.PI * 2 + 0.3;
    const foot = new THREE.Vector3(Math.cos(a) * 0.62, 0.03, Math.sin(a) * 0.62);
    group.add(rod(foot, hub, 0.028, darkMetal));
    const pad = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.08, 0.03, 10), darkMetal);
    pad.position.copy(foot);
    group.add(pad);
    // A little of the floor's crystal has crept up each foot
    const glaze = new THREE.Mesh(crystalGeometry(), crystalMaterial("beacon-glaze", 0x0c2220, 0x6fe8d8, 0.5));
    glaze.scale.set(0.07, 0.16 + k * 0.05, 0.07);
    glaze.position.copy(foot).add(new THREE.Vector3(0.05, -0.02, 0.03));
    glaze.rotation.set(0.3, a, -0.25);
    group.add(glaze);
  }
  const housing = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.17, 0.44, 18), metal);
  housing.position.y = 1.3;
  const band = new THREE.Mesh(new THREE.CylinderGeometry(0.175, 0.175, 0.09, 18), orange);
  band.position.y = 1.22;
  const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.15, 0.06, 18), darkMetal);
  cap.position.y = 1.55;
  group.add(housing, band, cap);
  // Two names, scratched into the casing with something sharp
  const names = new THREE.Mesh(
    new THREE.CylinderGeometry(0.1515, 0.1595, 0.16, 24, 1, true, -0.75, 1.5),
    new THREE.MeshStandardMaterial({ map: scratched("RENN · SOL"), transparent: true, roughness: 0.5, metalness: 0.4, polygonOffset: true, polygonOffsetFactor: -2 }),
  );
  names.position.y = 1.38;
  group.add(names);
  // The mast: a dipole across it, a whip above, the lamp on top
  group.add(rod(new THREE.Vector3(0, 1.58, 0), new THREE.Vector3(0, 2.3, 0), 0.016, darkMetal));
  group.add(rod(new THREE.Vector3(-0.32, 2.02, 0), new THREE.Vector3(0.32, 2.02, 0), 0.009, metal));
  group.add(rod(new THREE.Vector3(0, 2.3, 0), new THREE.Vector3(0.02, 2.95, 0.01), 0.005, darkMetal));
  const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.06, 12, 8), blinker(0xffaa22));
  lamp.position.y = 2.33;
  // A lamp the size of a thumb is gone at twenty metres: a glow round it
  // keeps it readable down the trail (it blinks with the lamp, and fades
  // when you stand at it)
  const glowMat = new THREE.SpriteMaterial({
    map: halo(),
    color: 0xffaa33,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    transparent: true,
    fog: false,
  });
  const glow = new THREE.Sprite(glowMat);
  glow.scale.setScalar(1.8);
  glow.position.y = 2.33;
  group.add(lamp, glow);
  group.traverse((o) => {
    if ((o as THREE.Mesh).isMesh) o.castShadow = true;
  });
  renderer.scene.add(group);
  group.updateMatrixWorld(true);
  blinkHalos.push({ mat: glowMat, at: glow.getWorldPosition(new THREE.Vector3()) });
  solidParts(group, [
    { shape: RAPIER.ColliderDesc.capsule(0.45, 0.3), at: new THREE.Vector3(0, 0.75, 0) },
    { shape: RAPIER.ColliderDesc.cylinder(0.25, 0.18), at: housing.position.clone() },
  ]);
  positions.set(site.id, dir.clone().multiplyScalar(ground + 1));
}

/** A console's readout: rows of status, a frame, a bar (lit by the state colour). */
let readoutTex: THREE.Texture | null = null;
function readout(): THREE.Texture {
  if (readoutTex) return readoutTex;
  const c = document.createElement("canvas");
  c.width = 256;
  c.height = 160;
  const ctx = c.getContext("2d")!;
  ctx.fillStyle = "#1a1a1a";
  ctx.fillRect(0, 0, 256, 160);
  ctx.strokeStyle = "#bbb";
  ctx.lineWidth = 3;
  ctx.strokeRect(8, 8, 240, 144);
  ctx.fillStyle = "#fff";
  ctx.fillRect(18, 18, 120, 12);
  ctx.fillStyle = "#999";
  for (let r = 0; r < 6; r++) ctx.fillRect(18, 42 + r * 14, 60 + ((r * 37) % 110), 6);
  ctx.fillStyle = "#ddd";
  ctx.fillRect(18, 132, 220, 8);
  ctx.fillStyle = "#666";
  for (let k = 0; k < 5; k++) ctx.fillRect(190, 42 + k * 16, 40, 8);
  readoutTex = new THREE.CanvasTexture(c);
  readoutTex.colorSpace = THREE.SRGBColorSpace;
  return readoutTex;
}

/** An airlock door: grey plate, a black-and-yellow border, a viewport. */
function hazardDoor(): THREE.Texture {
  const c = document.createElement("canvas");
  c.width = 128;
  c.height = 256;
  const ctx = c.getContext("2d")!;
  ctx.fillStyle = "#6c7076";
  ctx.fillRect(0, 0, 128, 256);
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, 128, 256);
  ctx.rect(14, 14, 100, 228);
  ctx.clip("evenodd");
  for (let k = -16; k < 30; k++) {
    ctx.fillStyle = k % 2 ? "#d9a21c" : "#1b1b1b";
    ctx.beginPath();
    ctx.moveTo(k * 16, 0);
    ctx.lineTo(k * 16 + 16, 0);
    ctx.lineTo(k * 16 + 16 - 256, 256);
    ctx.lineTo(k * 16 - 256, 256);
    ctx.fill();
  }
  ctx.restore();
  ctx.fillStyle = "#0b1014";
  ctx.beginPath();
  ctx.arc(64, 70, 22, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#44484e";
  ctx.fillRect(84, 130, 18, 40);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** A stencilled name plate. */
function plate(text: string): THREE.Texture {
  const c = document.createElement("canvas");
  c.width = 512;
  c.height = 128;
  const ctx = c.getContext("2d")!;
  ctx.fillStyle = "rgba(30,34,40,0.9)";
  ctx.fillRect(0, 0, 512, 128);
  ctx.fillStyle = "#d8d4c8";
  ctx.font = "bold 54px monospace";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(text, 256, 66);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

/** A round bar from a to b. */
function rod(a: THREE.Vector3, b: THREE.Vector3, r: number, mat: THREE.Material): THREE.Mesh {
  const len = a.distanceTo(b);
  const m = new THREE.Mesh(new THREE.CylinderGeometry(r, r, len, 8), mat);
  m.position.copy(a).add(b).multiplyScalar(0.5);
  m.quaternion.setFromUnitVectors(UP, b.clone().sub(a).normalize());
  return m;
}

/** Letters scratched into painted metal: bright, broken strokes, a few slips. */
function scratched(text: string): THREE.Texture {
  const c = document.createElement("canvas");
  c.width = 512;
  c.height = 128;
  const ctx = c.getContext("2d")!;
  ctx.font = "bold 70px monospace";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.lineWidth = 2.2;
  // Several unsteady passes: a scratch is gone over, never written once
  let s = 11;
  const r = () => ((s = (s * 16807) % 2147483647) / 2147483647) - 0.5;
  for (let pass = 0; pass < 4; pass++) {
    ctx.strokeStyle = `rgba(${215 + pass * 8}, ${212 + pass * 8}, 205, ${0.55 - pass * 0.08})`;
    ctx.strokeText(text, 256 + r() * 4, 64 + r() * 3);
  }
  for (let k = 0; k < 7; k++) {
    ctx.strokeStyle = "rgba(220, 218, 210, 0.35)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    const x = 60 + (r() + 0.5) * 390;
    const y = 30 + (r() + 0.5) * 70;
    ctx.moveTo(x, y);
    ctx.lineTo(x + r() * 60, y + r() * 20);
    ctx.stroke();
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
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
  // A clearing round Renn's column, so he and Sol can be seen (the draws
  // still happen, so the rest of the forest stays where it was)
  const keepClear = [...echoes.entries()].filter(([, e]) => e.fused).map(([id]) => positions.get(id)!).filter(Boolean);
  for (let i = 0; i < count; i++) {
    // Around the edge of the floor, leaving the middle open (the arena)
    const a = rand() * Math.PI * 2;
    const r = radius * (0.55 + rand() * 0.45);
    const d = offsetDir(dir, east, north, Math.cos(a) * r, Math.sin(a) * r);
    const h = 2 + rand() * 5;
    const q = new THREE.Quaternion().setFromUnitVectors(UP, d);
    q.multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler((rand() - 0.5) * 0.5, rand() * 6, (rand() - 0.5) * 0.5)));
    const girth = 0.5 + rand() * 0.9;
    const base = d.clone().multiplyScalar(groundAt(d) - 0.2);
    const cleared = keepClear.some((p) => p.distanceTo(base) < 3.4 + girth * 0.5);
    m4.compose(base, q, cleared ? new THREE.Vector3(0, 0, 0) : new THREE.Vector3(girth, h, girth));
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

  // The screen's light is its readout (lines of status, a frame) tinted by
  // the machine's state: red dead, amber booting, teal online
  const screen = new THREE.MeshStandardMaterial({ color: 0x050505, emissive: 0xaa2222, emissiveIntensity: 1.6, emissiveMap: readout() });
  const glow = new THREE.MeshStandardMaterial({ color: 0x111111, emissive: 0x22ffcc, emissiveIntensity: 0.3 });
  const orange = new THREE.MeshStandardMaterial({ color: 0xb4521c, roughness: 0.6, metalness: 0.3 });
  const group = new THREE.Group();
  group.position.copy(d.clone().multiplyScalar(floor));
  group.quaternion.copy(q);

  // The terminal you stand at: a pedestal with a raked desk, the screen set
  // into a hood, a vent low on the front
  const pedestal = new THREE.Mesh(new RoundedBoxGeometry(0.7, 0.95, 0.45, 2, 0.05), darkMetal);
  pedestal.position.y = 0.475;
  const desk = new THREE.Mesh(new RoundedBoxGeometry(0.78, 0.08, 0.5, 2, 0.03), metal);
  desk.position.set(0, 0.98, 0.06);
  desk.rotation.x = 0.38;
  const hood = new THREE.Mesh(new RoundedBoxGeometry(0.74, 0.5, 0.1, 2, 0.03), darkMetal);
  hood.position.set(0, 1.25, -0.16);
  hood.rotation.x = -0.18;
  const panel = new THREE.Mesh(new THREE.PlaneGeometry(0.62, 0.38), screen);
  panel.position.set(0, 1.26, -0.105);
  panel.rotation.x = -0.18;
  const vent = new THREE.Mesh(new THREE.PlaneGeometry(0.46, 0.14), glow);
  vent.position.set(0, 0.28, 0.226);
  const stripe = new THREE.Mesh(new THREE.BoxGeometry(0.72, 0.05, 0.47), orange);
  stripe.position.y = 0.06;
  group.add(pedestal, desk, hood, panel, vent, stripe);

  // The machine behind it
  const parts: { shape: RAPIER.ColliderDesc; at: THREE.Vector3; q?: THREE.Quaternion }[] = [
    { shape: RAPIER.ColliderDesc.cuboid(0.35, 0.55, 0.225), at: new THREE.Vector3(0, 0.55, 0) },
  ];
  const cable = (a: THREE.Vector3, b: THREE.Vector3) => group.add(rod(a, b, 0.035, darkMetal));
  if (site.label === "GENERATOR") {
    // A drum on a skid, two exhaust stacks, the field ring that glows when it runs
    const skid = new THREE.Mesh(new RoundedBoxGeometry(3.0, 0.25, 2.8, 2, 0.04), darkMetal);
    skid.position.set(0, 0.125, -1.8);
    const drum = new THREE.Mesh(new THREE.CylinderGeometry(1.15, 1.15, 2.0, 24), metal);
    drum.position.set(0, 1.25, -1.8);
    const capTop = new THREE.Mesh(new THREE.CylinderGeometry(0.95, 1.15, 0.22, 24), darkMetal);
    capTop.position.set(0, 2.36, -1.8);
    const ring = new THREE.Mesh(new THREE.TorusGeometry(1.2, 0.1, 8, 32), glow);
    ring.position.set(0, 1.25, -1.8);
    ring.rotation.x = Math.PI / 2;
    const band = new THREE.Mesh(new THREE.CylinderGeometry(1.17, 1.17, 0.14, 24), orange);
    band.position.set(0, 0.55, -1.8);
    group.add(skid, drum, capTop, ring, band);
    for (const sx of [-0.55, 0.55]) {
      const stack = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.14, 1.0, 10), darkMetal);
      stack.position.set(sx, 2.9, -2.2);
      group.add(stack);
    }
    cable(new THREE.Vector3(0.2, 0.2, -0.2), new THREE.Vector3(0.6, 0.3, -0.75));
    parts.push({ shape: RAPIER.ColliderDesc.cylinder(1.2, 1.18), at: new THREE.Vector3(0, 1.25, -1.8) });
  } else if (site.label === "SCRUBBERS") {
    // Three tanks on a manifold, the intake pipe overhead
    for (let k = -1; k <= 1; k++) {
      const tank = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.45, 2.3, 18), metal);
      tank.position.set(k * 1.1, 1.35, -1.6);
      const dome = new THREE.Mesh(new THREE.SphereGeometry(0.45, 18, 8, 0, Math.PI * 2, 0, Math.PI / 2), metal);
      dome.position.set(k * 1.1, 2.5, -1.6);
      const band = new THREE.Mesh(new THREE.TorusGeometry(0.47, 0.05, 6, 20), glow);
      band.position.set(k * 1.1, 1.8, -1.6);
      band.rotation.x = Math.PI / 2;
      const foot = new THREE.Mesh(new THREE.CylinderGeometry(0.5, 0.55, 0.2, 18), darkMetal);
      foot.position.set(k * 1.1, 0.1, -1.6);
      group.add(tank, dome, band, foot);
      group.add(rod(new THREE.Vector3(k * 1.1, 2.75, -1.6), new THREE.Vector3(k * 1.1, 3.05, -1.6), 0.09, darkMetal));
    }
    group.add(rod(new THREE.Vector3(-1.5, 3.05, -1.6), new THREE.Vector3(1.5, 3.05, -1.6), 0.12, darkMetal));
    group.add(rod(new THREE.Vector3(-1.6, 0.45, -1.15), new THREE.Vector3(1.6, 0.45, -1.15), 0.08, orange));
    cable(new THREE.Vector3(-0.2, 0.2, -0.2), new THREE.Vector3(-0.6, 0.45, -1.1));
    for (let k = -1; k <= 1; k++) parts.push({ shape: RAPIER.ColliderDesc.cylinder(1.25, 0.46), at: new THREE.Vector3(k * 1.1, 1.35, -1.6) });
  } else if (site.label === "UPLINK") {
    // The network's ear: a dish on a slewing mount over an equipment
    // cabinet, its feed pointed at the sky the storms come from
    const cabinet = new THREE.Mesh(new RoundedBoxGeometry(1.6, 1.0, 1.2, 2, 0.06), darkMetal);
    cabinet.position.set(0, 0.5, -1.9);
    const stripeC = new THREE.Mesh(new THREE.BoxGeometry(1.62, 0.08, 1.22), orange);
    stripeC.position.set(0, 0.92, -1.9);
    const mount = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.32, 1.7, 14), metal);
    mount.position.set(0, 1.85, -1.9);
    const yoke = new THREE.Group();
    yoke.position.set(0, 2.7, -1.9);
    yoke.rotation.x = -0.75; // looking up and away
    yoke.scale.setScalar(1.45); // a dish you can see across the Heart
    const dish = new THREE.Mesh(
      new THREE.SphereGeometry(1.5, 32, 10, 0, Math.PI * 2, 0, 0.62),
      new THREE.MeshStandardMaterial({ color: 0xc9c8c2, roughness: 0.45, metalness: 0.35, side: THREE.DoubleSide }),
    );
    dish.rotation.x = Math.PI; // the bowl opens upward along the yoke
    dish.position.y = 1.5;
    const rim = new THREE.Mesh(new THREE.TorusGeometry(Math.sin(0.62) * 1.5, 0.035, 6, 40), darkMetal);
    rim.rotation.x = Math.PI / 2;
    rim.position.y = 1.5 - Math.cos(0.62) * 1.5;
    yoke.add(dish, rim);
    // The feed, held over the bowl on three spars
    const feedAt = new THREE.Vector3(0, 1.05, 0);
    const feed = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.1, 0.22, 10), glow);
    feed.position.copy(feedAt);
    yoke.add(feed);
    for (let k = 0; k < 3; k++) {
      const a = (k / 3) * Math.PI * 2;
      yoke.add(rod(new THREE.Vector3(Math.cos(a) * 0.85, 0.2, Math.sin(a) * 0.85), feedAt, 0.018, darkMetal));
    }
    group.add(cabinet, stripeC, mount, yoke);
    // A lamp for each node of the network, on a plate on the mast above the
    // terminal: they say what the console is doing to it (all racing in a
    // broadcast; going out one by one in a shutdown)
    const plateN = new THREE.Mesh(new RoundedBoxGeometry(0.95, 0.3, 0.08, 2, 0.02), darkMetal);
    plateN.position.set(0, 1.85, -1.55);
    group.add(plateN);
    for (let k = 0; k < NODES; k++) {
      const mat = new THREE.MeshBasicMaterial({ color: 0x22ffcc, toneMapped: false });
      const lampK = new THREE.Mesh(new THREE.SphereGeometry(0.07, 12, 8), mat);
      lampK.position.set((k - (NODES - 1) / 2) * 0.3, 1.85, -1.49);
      const rim = new THREE.Mesh(new THREE.TorusGeometry(0.085, 0.018, 6, 16), metal);
      rim.position.copy(lampK.position);
      group.add(lampK, rim);
      nodeLamps.push(mat);
    }
    cable(new THREE.Vector3(0, 0.15, -0.2), new THREE.Vector3(0, 0.15, -1.3));
    parts.push({ shape: RAPIER.ColliderDesc.cuboid(0.8, 0.5, 0.6), at: new THREE.Vector3(0, 0.5, -1.9) });
    parts.push({ shape: RAPIER.ColliderDesc.cylinder(0.85, 0.3), at: new THREE.Vector3(0, 1.85, -1.9) });
  } else {
    // Sol's lab: a sealed module with an airlock facing the deck, a lit
    // window, roof plant, and her name on the door
    const lab = new THREE.Mesh(new RoundedBoxGeometry(3.2, 2.4, 2.4, 3, 0.12), metal);
    lab.position.set(0, 1.2, -2.1);
    const plinth = new THREE.Mesh(new RoundedBoxGeometry(3.3, 0.18, 2.5, 2, 0.04), darkMetal);
    plinth.position.set(0, 0.09, -2.1);
    const window = new THREE.Mesh(new THREE.PlaneGeometry(1.0, 0.5), glow);
    window.position.set(0.85, 1.6, -0.89);
    const frame = new THREE.Mesh(new RoundedBoxGeometry(1.0, 2.0, 0.16, 2, 0.04), darkMetal);
    frame.position.set(-0.55, 1.05, -0.86);
    const door = new THREE.Mesh(new THREE.PlaneGeometry(0.78, 1.82), new THREE.MeshStandardMaterial({ map: hazardDoor(), roughness: 0.6, metalness: 0.4 }));
    door.position.set(-0.55, 1.03, -0.775);
    const sign = new THREE.Mesh(
      new THREE.PlaneGeometry(0.9, 0.22),
      new THREE.MeshStandardMaterial({ map: plate("LAB 2 · DR. A. SOL"), transparent: true, roughness: 0.6, polygonOffset: true, polygonOffsetFactor: -2 }),
    );
    sign.position.set(0.85, 2.05, -0.889);
    const unit = new THREE.Mesh(new RoundedBoxGeometry(1.2, 0.45, 0.9, 2, 0.05), darkMetal);
    unit.position.set(0.6, 2.62, -2.4);
    const fan = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.3, 0.06, 16), metal);
    fan.position.set(0.6, 2.86, -2.4);
    group.add(lab, plinth, window, frame, door, sign, unit, fan);
    group.add(rod(new THREE.Vector3(-1.2, 2.4, -2.9), new THREE.Vector3(-1.2, 3.5, -2.9), 0.02, darkMetal));
    cable(new THREE.Vector3(0.2, 0.2, -0.2), new THREE.Vector3(0.4, 0.2, -0.85));
    parts.push({ shape: RAPIER.ColliderDesc.cuboid(1.6, 1.2, 1.2), at: new THREE.Vector3(0, 1.2, -2.1) });
  }
  group.traverse((o) => {
    if ((o as THREE.Mesh).isMesh) o.castShadow = true;
  });
  renderer.scene.add(group);

  // Solid as drawn: the terminal you stand at, and the machine behind it
  solidParts(group, parts);

  consoles.set(site.id, { screen, glow, online: false });
  positions.set(site.id, d.clone().multiplyScalar(floor + 1));
}

// --- The pilot's lander ---

function buildLander(site: Site) {
  materials();
  const dir = site.dir.clone().normalize();
  const ground = getPlanetHeight(dir, R);
  const q = new THREE.Quaternion().setFromUnitVectors(UP, dir);

  const group = new THREE.Group();
  group.position.copy(dir.clone().multiplyScalar(ground));
  group.quaternion.copy(q);

  // Scorched ground, lying on the ground (a flat disc floated over the
  // downhill side of the slope it crashed on)
  const scorch = groundDecal(group.position, 7.5, decalMaterial(scorchTexture(0.4, 7.5)));
  renderer.scene.add(scorch);

  // MERIDIAN's lander: the same class of ship as yours, nose-down in the
  // dirt, slewed and rolled onto its port side, burned dark. The tail door
  // hangs open over the cargo bay where the tether rig was.
  const model = buildDropship({ reg: "MSV-2", wreck: true });
  const ship = model.group;
  ship.rotation.set(0.24, 0.9, 0.15);
  ship.position.y = -0.7;
  group.add(ship);
  landerLights = model.lights;
  group.traverse((o) => {
    if ((o as THREE.Mesh).isMesh && o !== scorch) o.castShadow = true;
  });
  renderer.scene.add(group);

  // Solid as drawn: the hull's own convex parts and the legs it has left,
  // carried into the lander's frame
  ship.updateMatrix();
  const parts: { shape: RAPIER.ColliderDesc; at: THREE.Vector3; q?: THREE.Quaternion }[] = [];
  const v = new THREE.Vector3();
  for (const pts of model.hulls) {
    const moved = new Float32Array(pts.length);
    for (let i = 0; i < pts.length; i += 3) {
      v.set(pts[i], pts[i + 1], pts[i + 2]).applyMatrix4(ship.matrix);
      moved[i] = v.x;
      moved[i + 1] = v.y;
      moved[i + 2] = v.z;
    }
    const desc = RAPIER.ColliderDesc.convexHull(moved);
    if (desc) parts.push({ shape: desc, at: new THREE.Vector3() });
  }
  for (const st of model.struts) {
    const a = st.from.clone().applyMatrix4(ship.matrix);
    const b = st.to.clone().applyMatrix4(ship.matrix);
    const half = a.distanceTo(b) / 2;
    parts.push({
      shape: RAPIER.ColliderDesc.capsule(half, st.radius),
      at: a.clone().add(b).multiplyScalar(0.5),
      q: new THREE.Quaternion().setFromUnitVectors(UP, b.clone().sub(a).normalize()),
    });
  }
  solidParts(group, parts);

  // Reach point: behind the open tail, at the cargo bay
  const bay = new THREE.Vector3(0, 0.6, -5.4).applyMatrix4(ship.matrix);
  group.updateMatrixWorld(true);
  const bayDir = group.localToWorld(bay).normalize();
  positions.set(site.id, bayDir.multiplyScalar(groundAt(bayDir) + 1));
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

// --- MERIDIAN's crew, as the planet kept them ---

interface CrewLook {
  face: FaceStyle;
  /** What the suit has faded toward, and how far. */
  stain: number;
  stainAmount: number;
  /** A glow in the weave: the crystal inside. */
  glow: number;
  glowIntensity: number;
}

/**
 * One of the crew in the player's own suit, worn by years out here.
 * "live" idles (and returns its mixer); otherwise the idle is set once and
 * `pose` bends the bones from there (a body that doesn't move again).
 */
function crewFigure(
  look: CrewLook,
  pose: "live" | ((bone: (name: string) => THREE.Object3D | undefined, model: THREE.Object3D) => void),
): { model: THREE.Group; mixer: THREE.AnimationMixer | null } | null {
  const gltf = assetManager.getModel("astronaut");
  if (!gltf) return null;
  const model = skeletonClone(gltf.scene) as THREE.Group;
  const worn = new Map<THREE.Material, THREE.Material>();
  const stain = new THREE.Color(look.stain);
  model.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    m.castShadow = true;
    m.frustumCulled = false;
    const src = m.material as THREE.MeshStandardMaterial;
    let w = worn.get(src);
    if (!w) {
      const c = src.clone();
      c.color.lerp(stain, look.stainAmount);
      c.roughness = Math.min(1, c.roughness + 0.15);
      c.metalness = 0.05;
      c.emissive = new THREE.Color(look.glow);
      c.emissiveIntensity = look.glowIntensity;
      worn.set(src, c);
      w = c;
    }
    m.material = w;
  });
  // The source model is ~1.9 m tall facing +Z; the game faces -Z
  model.rotation.y = Math.PI;
  const idle = gltf.animations.find((a) => /Idle_Neutral/i.test(a.name)) ?? gltf.animations.find((a) => /Idle/i.test(a.name));
  let mixer: THREE.AnimationMixer | null = null;
  if (idle) {
    mixer = new THREE.AnimationMixer(model);
    mixer.clipAction(idle).play();
    mixer.update(pose === "live" ? 0 : 0.6);
  }
  if (pose !== "live") {
    const bones = new Map<string, THREE.Object3D>();
    model.traverse((o) => {
      if ((o as THREE.Bone).isBone) bones.set(o.name.replace(/[._]/g, ""), o);
    });
    model.updateMatrixWorld(true);
    // (The loader drops the dots from the rig's names: "Foot.L" is "FootL")
    pose((name) => bones.get(name.replace(/[._]/g, "")), model);
    mixer = null; // set once: nothing moves it again
  }
  fitHelmet(model, look.face);
  return { model, mixer };
}

/** Turn a bone about its own axes (radians), after whatever pose it holds. */
function bend(b: THREE.Object3D | undefined, x: number, y = 0, z = 0) {
  if (!b) return;
  b.quaternion.multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(x, y, z)));
}

/**
 * Swing a bone so it points from itself toward its child along `want`
 * (model space), whatever its own axes are: the rig's local axes are not
 * the same from bone to bone, so poses are set by where limbs point.
 */
function aimBone(bone: THREE.Object3D | undefined, child: THREE.Object3D | undefined, want: THREE.Vector3) {
  if (!bone || !child || !bone.parent) return;
  bone.updateWorldMatrix(true, true);
  const from = bone.getWorldPosition(new THREE.Vector3());
  const now = child.getWorldPosition(new THREE.Vector3()).sub(from).normalize();
  const swing = new THREE.Quaternion().setFromUnitVectors(now, want.clone().normalize());
  const world = swing.multiply(bone.getWorldQuaternion(new THREE.Quaternion()));
  bone.quaternion.copy(bone.parent.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(world));
  bone.updateWorldMatrix(false, true);
}

/** Turn a bone about a model-space axis (radians). */
function turnBone(bone: THREE.Object3D | undefined, axis: THREE.Vector3, angle: number) {
  if (!bone || !bone.parent) return;
  bone.updateWorldMatrix(true, true);
  const world = new THREE.Quaternion().setFromAxisAngle(axis.clone().normalize(), angle).multiply(bone.getWorldQuaternion(new THREE.Quaternion()));
  bone.quaternion.copy(bone.parent.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(world));
  bone.updateWorldMatrix(false, true);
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

  // Faded, dust-stained, a little crystal-violet in the weave; her face
  // behind cracked glass, half grown over with crystal. She idles.
  const her = crewFigure({ face: "vasquez", stain: 0x2e262b, stainAmount: 0.55, glow: 0x3a1f5a, glowIntensity: 0.15 }, "live");
  if (her) {
    group.add(her.model);
    vasquezMixer = her.mixer;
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
  if (her) seats.set(site.id, { model: her.model, with: [quartz], stopIdle: () => (vasquezMixer = null) });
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
