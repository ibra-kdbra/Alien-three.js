/**
 * The Warden's first verb: it drives a line of crystal through the ground
 * at the player. A crack runs out along the ground first and brightens
 * (the tell); then spikes burst up from the Warden outward, faster than a
 * player can run, and stand a moment before they shatter. The line is
 * aimed where the player stood when the crack began: step off it.
 *
 * The geometry (where a point lies against the line) and the look live
 * here; the hit, the timing and the sound are the creature system's.
 */
import * as THREE from "three";

export const LINE = {
  /** Seconds between lines. */
  every: 7,
  /** The crack's tell before the spikes. */
  tell: 0.9,
  /** Cast between these distances (metres). */
  min: 6,
  max: 20,
  /** The spikes' width across the line. */
  width: 1.6,
  /** How fast the eruption runs out along it (m/s). */
  speed: 28,
  damage: 16,
  /** How long the spikes stand before they shatter. */
  hold: 0.9,
  /** Feet this high over the ground clear it (a jetpack, not a hop). */
  clear: 1.6,
};

const SPACING = 0.5;
const MAX_SPIKES = 40;

/** Where a point lies against a line on the sphere: metres along it from its start, and to its side. */
export function lineCoords(from: THREE.Vector3, tangent: THREE.Vector3, p: THREE.Vector3, radius: number) {
  const d = _d.copy(p).normalize();
  const side = _s.crossVectors(from, tangent).normalize();
  const sd = THREE.MathUtils.clamp(d.dot(side), -1, 1);
  const lateral = Math.asin(sd) * radius;
  const inPlane = d.addScaledVector(side, -sd).normalize();
  const along = Math.atan2(inPlane.dot(tangent), inPlane.dot(from)) * radius;
  return { along, lateral };
}

/** The direction `s` metres along the line from its start (a unit vector). */
export function linePoint(from: THREE.Vector3, tangent: THREE.Vector3, s: number, radius: number, out: THREE.Vector3) {
  const th = s / radius;
  return out.copy(from).multiplyScalar(Math.cos(th)).addScaledVector(tangent, Math.sin(th)).normalize();
}

/** The line's own forward direction `s` metres along it. */
function lineTangent(from: THREE.Vector3, tangent: THREE.Vector3, s: number, radius: number, out: THREE.Vector3) {
  const th = s / radius;
  return out.copy(tangent).multiplyScalar(Math.cos(th)).addScaledVector(from, -Math.sin(th)).normalize();
}

/** A fixed, even scatter (the same line always looks the same). */
function hash(i: number): number {
  const x = Math.sin(i * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
}

const _d = new THREE.Vector3();
const _s = new THREE.Vector3();
const _t = new THREE.Vector3();
const _side = new THREE.Vector3();
const _m = new THREE.Matrix4();
const _q2 = new THREE.Quaternion();
const _sc = new THREE.Vector3();
const Y = new THREE.Vector3(0, 1, 0);

interface Spike {
  s: number;
  pos: THREE.Vector3;
  quat: THREE.Quaternion;
  height: number;
  up: THREE.Vector3;
}

/**
 * The ground's height along the line, every 20 cm. It follows the ground
 * down and up a slope, but not up a post or a column (a step of more than
 * half a metre): the crack runs on under it, as a crack would.
 */
function groundProfile(from: THREE.Vector3, tangent: THREE.Vector3, len: number, radius: number, ground: (d: THREE.Vector3) => number) {
  const n = Math.ceil(len / 0.2) + 1;
  const h = new Float32Array(n);
  const dir = new THREE.Vector3();
  for (let i = 0; i < n; i++) {
    const g = ground(linePoint(from, tangent, Math.min(len, i * 0.2), radius, dir));
    h[i] = i > 0 && g - h[i - 1] > 0.5 ? h[i - 1] : g;
  }
  return (s: number) => {
    const x = THREE.MathUtils.clamp(s / 0.2, 0, n - 1);
    const i = Math.min(n - 2, Math.floor(x));
    return h[i] + (h[i + 1] - h[i]) * (x - i);
  };
}

/**
 * A crack along the ground: one jagged ribbon that wanders either side of
 * the line, a little wider here and narrower there, tapering at its ends.
 * `widthMul` makes the dark split under the glow.
 */
function crackRibbon(from: THREE.Vector3, tangent: THREE.Vector3, len: number, radius: number, heightAt: (s: number) => number, widthMul: number, lift: number) {
  const step = 0.2;
  const n = Math.max(2, Math.ceil(len / step) + 1);
  const pos = new Float32Array(n * 2 * 3);
  const sAttr = new Float32Array(n * 2);
  const edge = new Float32Array(n * 2);
  const idx: number[] = [];
  const dir = new THREE.Vector3();
  const fwd = new THREE.Vector3();
  const side = new THREE.Vector3();
  const c = new THREE.Vector3();
  for (let i = 0; i < n; i++) {
    const s = Math.min(len, i * step);
    linePoint(from, tangent, s, radius, dir);
    lineTangent(from, tangent, s, radius, fwd);
    side.crossVectors(dir, fwd).normalize();
    // A wander that never repeats over the line's length
    const wander = 0.13 * Math.sin(1.7 * s + 0.6) + 0.07 * Math.sin(4.3 * s + 2.1) + 0.035 * Math.sin(9.7 * s + 4.4);
    const taper = Math.min(1, s / 0.8, (len - s) / 0.8);
    const w = (0.06 + 0.04 * (0.5 + 0.5 * Math.sin(2.3 * s + 1.3))) * widthMul * Math.max(0.15, taper);
    c.copy(dir).multiplyScalar(heightAt(s) + lift).addScaledVector(side, wander);
    for (const k of [-1, 1]) {
      const j = i * 2 + (k > 0 ? 1 : 0);
      pos[j * 3] = c.x + side.x * w * k;
      pos[j * 3 + 1] = c.y + side.y * w * k;
      pos[j * 3 + 2] = c.z + side.z * w * k;
      sAttr[j] = s;
      edge[j] = k;
    }
    if (i < n - 1) {
      const a = i * 2;
      idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  g.setAttribute("aS", new THREE.BufferAttribute(sAttr, 1));
  g.setAttribute("aEdge", new THREE.BufferAttribute(edge, 1));
  g.setIndex(idx);
  return g;
}

const CRACK_VERT = /* glsl */ `
attribute float aS;
attribute float aEdge;
varying float vS;
varying float vEdge;
void main() {
  vS = aS;
  vEdge = aEdge;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

// The glow: runs out along the crack over its first third of a second,
// brightens through the tell with pulses running down it, then dies
const CRACK_FRAG = /* glsl */ `
uniform float uT;
uniform float uTell;
uniform float uLen;
uniform float uDark;
varying float vS;
varying float vEdge;
void main() {
  float reach = clamp(uT / 0.35, 0.0, 1.0) * uLen;
  if (vS > reach) discard;
  float core = 1.0 - vEdge * vEdge;
  if (uDark > 0.5) {
    gl_FragColor = vec4(0.05, 0.015, 0.02, 0.8 * core);
    return;
  }
  float grow = clamp(uT / uTell, 0.0, 1.0);
  float fade = uT > uTell ? max(0.0, 1.0 - (uT - uTell) / 0.5) : 1.0;
  float wave = mod(uT * 26.0, uLen + 6.0) - 3.0;
  float b = (0.3 + 0.9 * grow + 1.6 * exp(-(vS - wave) * (vS - wave) / 1.5)) * fade;
  gl_FragColor = vec4(vec3(1.0, 0.2, 0.28) * b * core * core, 1.0);
}`;

/** The crack, the split under it and the spikes; laid out once per line. */
export class CrystalLineFx {
  private crack: THREE.Mesh;
  private fissure: THREE.Mesh;
  private spikes: THREE.InstancedMesh;
  private glow: THREE.ShaderMaterial;
  private dark: THREE.ShaderMaterial;
  private placed: Spike[] = [];
  private len = 0;

  constructor(scene: THREE.Scene) {
    const uniforms = () => ({ uT: { value: 0 }, uTell: { value: LINE.tell }, uLen: { value: 1 }, uDark: { value: 0 } });
    this.glow = new THREE.ShaderMaterial({
      uniforms: uniforms(),
      vertexShader: CRACK_VERT,
      fragmentShader: CRACK_FRAG,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.dark = new THREE.ShaderMaterial({ uniforms: uniforms(), vertexShader: CRACK_VERT, fragmentShader: CRACK_FRAG, transparent: true, depthWrite: false, side: THREE.DoubleSide });
    this.dark.uniforms.uDark.value = 1;
    this.crack = new THREE.Mesh(new THREE.BufferGeometry(), this.glow);
    this.crack.frustumCulled = false;
    this.crack.renderOrder = 4;
    this.crack.visible = false;
    this.fissure = new THREE.Mesh(new THREE.BufferGeometry(), this.dark);
    this.fissure.frustumCulled = false;
    this.fissure.renderOrder = 3;
    this.fissure.visible = false;
    const cone = new THREE.ConeGeometry(0.2, 1, 5, 1);
    cone.translate(0, 0.5, 0);
    this.spikes = new THREE.InstancedMesh(
      cone,
      new THREE.MeshStandardMaterial({ color: 0x3a0a14, emissive: 0xff2a4a, emissiveIntensity: 1.5, roughness: 0.32, metalness: 0.05, flatShading: true }),
      MAX_SPIKES,
    );
    this.spikes.frustumCulled = false;
    this.spikes.visible = false;
    scene.add(this.fissure, this.crack, this.spikes);
  }

  /** Lay a new line along the ground (`ground(dir)` is the surface radius there). */
  lay(from: THREE.Vector3, tangent: THREE.Vector3, len: number, radius: number, ground: (dir: THREE.Vector3) => number) {
    this.len = len;
    this.placed = [];
    this.crack.geometry.dispose();
    this.fissure.geometry.dispose();
    const heightAt = groundProfile(from, tangent, len, radius, ground);
    this.crack.geometry = crackRibbon(from, tangent, len, radius, heightAt, 1, 0.045);
    this.fissure.geometry = crackRibbon(from, tangent, len, radius, heightAt, 3.2, 0.03);
    for (const m of [this.glow, this.dark]) {
      m.uniforms.uLen.value = len;
      m.uniforms.uT.value = 0;
    }
    // The spikes: two staggered rows, leaning out from the line
    for (let i = 0; i < MAX_SPIKES; i++) {
      const s = 0.4 + i * SPACING;
      if (s > len) break;
      const dir = linePoint(from, tangent, s, radius, new THREE.Vector3());
      const fwd = lineTangent(from, tangent, s, radius, _t);
      const side = _side.crossVectors(dir, fwd).normalize();
      const row = i % 2 ? 1 : -1;
      const off = row * (0.28 + 0.12 * hash(i + 3));
      const pos = dir.clone().multiplyScalar(heightAt(s) - 0.15).addScaledVector(side, off);
      const lean = row * (0.12 + 0.14 * hash(i + 7));
      const up = dir.clone().applyAxisAngle(fwd, -lean).applyAxisAngle(side, (hash(i + 11) - 0.5) * 0.2).normalize();
      const quat = new THREE.Quaternion().setFromUnitVectors(Y, up);
      quat.premultiply(_q2.setFromAxisAngle(up, hash(i + 13) * Math.PI * 2));
      this.placed.push({ s, pos, quat, height: 1.15 + 0.95 * hash(i + 17), up });
    }
    this.fissure.visible = true;
    this.spikes.count = this.placed.length;
    this.crack.visible = true;
    this.spikes.visible = true;
  }

  /** Draw the line `t` seconds after it began. Returns the indices of spikes that broke ground this frame. */
  draw(t: number, prevT: number): number[] {
    const { tell, speed, hold } = LINE;
    const end = tell + this.len / speed + hold;
    // The crack (its shader): brightens through the tell, then dies as the spikes stand
    this.glow.uniforms.uT.value = t;
    this.dark.uniforms.uT.value = Math.min(t, end);
    // The spikes: burst up (a little past full height, then settle), stand, then sink and break
    const broke: number[] = [];
    this.placed.forEach((sp, i) => {
      const te = tell + sp.s / speed;
      const prevUp = prevT >= te;
      let h = 0;
      if (t >= te) {
        if (!prevUp) broke.push(i);
        const k = (t - te) / 0.09;
        h = k < 1 ? k * 1.15 : 1 + 0.15 * Math.max(0, 1 - (k - 1) / 2);
        if (t > end) h *= Math.max(0, 1 - (t - end) / 0.35);
      }
      _sc.set(1, Math.max(0.001, h * sp.height), 1);
      _m.compose(sp.pos, sp.quat, _sc);
      this.spikes.setMatrixAt(i, _m);
    });
    this.spikes.instanceMatrix.needsUpdate = true;
    return broke;
  }

  /** Where spike `i` stands (for dust as it breaks ground). */
  spikeAt(i: number): THREE.Vector3 | null {
    return this.placed[i]?.pos ?? null;
  }

  /** Seconds from the start until the last spike has gone. */
  get lifetime(): number {
    return LINE.tell + this.len / LINE.speed + LINE.hold + 0.4;
  }

  hide() {
    this.fissure.visible = false;
    this.crack.visible = false;
    this.spikes.visible = false;
  }
}
