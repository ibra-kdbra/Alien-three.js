import * as THREE from "three";
import { hullTexture } from "../../utils/ProceduralTexture";

/**
 * The AURA-9, built from code: a lofted fuselage with a tapered nose and a
 * glass canopy, swept pylons out to two engine pods, canted tail fins, four
 * splayed landing legs and a ramp let down at the tail. Ship space: +Z is
 * the nose, Y is up from the deck the feet stand on.
 *
 * Besides the meshes it hands back the collision shapes (convex point
 * clouds, in ship space) and the navigation lights the pad blinks.
 */

export interface NavLight {
  mesh: THREE.Mesh;
  halo: THREE.Sprite;
  color: THREE.Color;
  /** "steady" glows, "strobe" double-flashes, "beacon" pulses slowly. */
  kind: "steady" | "strobe" | "beacon";
  phase: number;
}

export interface DropshipModel {
  group: THREE.Group;
  leftNozzle: THREE.Mesh;
  rightNozzle: THREE.Mesh;
  lights: NavLight[];
  /** Convex hulls (flat xyz arrays) for the solid parts. */
  hulls: Float32Array[];
  /** Leg struts as capsules: from, to, radius. */
  /** Round bars (capsules), or with `flat`, cylinders end to end. */
  struts: { from: THREE.Vector3; to: THREE.Vector3; radius: number; flat?: boolean }[];
}

// Fuselage stations, tail to nose: half width, half height, centre height
const STATIONS: [z: number, w: number, h: number, c: number][] = [
  [-2.9, 0.86, 0.64, 1.62],
  [-2.6, 1.2, 0.9, 1.53],
  [-1.8, 1.42, 1.02, 1.46],
  [-0.4, 1.52, 1.08, 1.43],
  [1.0, 1.48, 1.02, 1.39],
  [2.0, 1.28, 0.86, 1.33],
  [2.8, 0.92, 0.6, 1.25],
  [3.4, 0.48, 0.34, 1.17],
  [3.72, 0.1, 0.08, 1.13],
];
const RING = 40;
const SUPER = 2.8; // superellipse exponent: boxy sides, rounded corners

const HULL_WHITE = new THREE.Color(0.86, 0.85, 0.82);
const HULL_ORANGE = new THREE.Color(0.78, 0.36, 0.14);
const HULL_GRIME = new THREE.Color(0.34, 0.31, 0.28);

function superPoint(theta: number, w: number, h: number): [number, number] {
  const c = Math.cos(theta);
  const s = Math.sin(theta);
  return [w * Math.sign(c) * Math.abs(c) ** (2 / SUPER), h * Math.sign(s) * Math.abs(s) ** (2 / SUPER)];
}

/** The hull: superellipse sections lofted along Z, painted by vertex colour. */
function fuselageGeometry(): THREE.BufferGeometry {
  const pos: number[] = [];
  const uv: number[] = [];
  const col: number[] = [];
  const idx: number[] = [];
  const zMin = STATIONS[0][0];
  const zMax = STATIONS[STATIONS.length - 1][0];
  const c = new THREE.Color();
  for (const [z, w, h, cy] of STATIONS) {
    for (let i = 0; i <= RING; i++) {
      // Seam on the belly, where nobody looks
      const theta = -Math.PI / 2 + (i / RING) * Math.PI * 2;
      const [x, y] = superPoint(theta, w, h);
      pos.push(x, cy + y, z);
      uv.push((i / RING) * 4, ((z - zMin) / (zMax - zMin)) * 2.2);
      // Livery: white above, a band of orange along the flank, a scorched belly
      const up = y / h; // -1 belly .. 1 spine
      c.copy(HULL_WHITE);
      const band = Math.abs(up + 0.12) < 0.13 && z < 2.4 && z > -2.75 ? 1 : 0;
      c.lerp(HULL_ORANGE, band);
      c.lerp(HULL_GRIME, THREE.MathUtils.smoothstep(-up, 0.35, 0.95) * 0.75);
      col.push(c.r, c.g, c.b);
    }
  }
  const stride = RING + 1;
  for (let s = 0; s < STATIONS.length - 1; s++) {
    for (let i = 0; i < RING; i++) {
      const a = s * stride + i;
      const b = a + stride;
      idx.push(a, a + 1, b, a + 1, b + 1, b);
    }
  }
  // Nose cap: a point
  const last = (STATIONS.length - 1) * stride;
  const [nz, , , nc] = STATIONS[STATIONS.length - 1];
  const tip = pos.length / 3;
  pos.push(0, nc, nz + 0.05);
  uv.push(0.5, 2.2);
  col.push(HULL_WHITE.r, HULL_WHITE.g, HULL_WHITE.b);
  for (let i = 0; i < RING; i++) idx.push(last + i, last + i + 1, tip);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  geo.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  // The seam's two columns share positions: give them one normal
  const n = geo.attributes.normal as THREE.BufferAttribute;
  for (let s = 0; s < STATIONS.length; s++) {
    const a = s * stride;
    const b = a + RING;
    const nx = n.getX(a) + n.getX(b);
    const ny = n.getY(a) + n.getY(b);
    const nzz = n.getZ(a) + n.getZ(b);
    const l = Math.hypot(nx, ny, nzz) || 1;
    n.setXYZ(a, nx / l, ny / l, nzz / l);
    n.setXYZ(b, nx / l, ny / l, nzz / l);
  }
  return geo;
}

/** The tail: a recessed doorway with the cabin's warm light inside. */
function tailDoor(): THREE.Group {
  const g = new THREE.Group();
  const [z, w, h, cy] = STATIONS[0];
  const shape = new THREE.Shape();
  for (let i = 0; i <= 32; i++) {
    const [x, y] = superPoint((i / 32) * Math.PI * 2, w, h);
    if (i === 0) shape.moveTo(x, y);
    else shape.lineTo(x, y);
  }
  const cap = new THREE.Mesh(
    new THREE.ShapeGeometry(shape, 8),
    new THREE.MeshStandardMaterial({ color: 0x2a2d31, roughness: 0.6, metalness: 0.6, side: THREE.DoubleSide }),
  );
  cap.position.set(0, cy, z);
  g.add(cap);
  // A dark doorway with a strip of cabin light along its head
  const door = new THREE.Mesh(
    new THREE.PlaneGeometry(1.1, 0.95),
    new THREE.MeshStandardMaterial({ color: 0x050607, roughness: 0.95, metalness: 0 }),
  );
  door.position.set(0, cy - 0.12, z - 0.012);
  door.rotation.y = Math.PI;
  g.add(door);
  const strip = new THREE.Mesh(new THREE.PlaneGeometry(0.9, 0.05), new THREE.MeshBasicMaterial({ color: 0xffc890 }));
  strip.position.set(0, cy + 0.3, z - 0.016);
  strip.rotation.y = Math.PI;
  g.add(strip);
  const glow = new THREE.Mesh(
    new THREE.PlaneGeometry(1.05, 0.5),
    new THREE.MeshBasicMaterial({ color: 0x3a2412, transparent: true, opacity: 0.55, blending: THREE.AdditiveBlending, depthWrite: false }),
  );
  glow.position.set(0, cy + 0.1, z - 0.014);
  glow.rotation.y = Math.PI;
  g.add(glow);
  return g;
}

function wingGeometry(side: number): THREE.BufferGeometry {
  // Planform in (x, z): root inside the hull, tip on the pod
  const s = new THREE.Shape();
  const pts: [number, number][] = [
    [1.1, -1.75],
    [2.15, -1.55],
    [2.15, -0.15],
    [1.1, 0.75],
  ];
  pts.forEach(([x, z], i) => (i === 0 ? s.moveTo(x * side, -z) : s.lineTo(x * side, -z)));
  const geo = new THREE.ExtrudeGeometry(s, { depth: 0.16, bevelEnabled: true, bevelThickness: 0.03, bevelSize: 0.03, bevelSegments: 2 });
  geo.rotateX(-Math.PI / 2);
  geo.translate(0, 1.22, 0);
  return geo;
}

function finGeometry(): THREE.BufferGeometry {
  // Side view (z, y): swept back
  const s = new THREE.Shape();
  s.moveTo(-1.6, 0);
  s.lineTo(-2.95, 0);
  s.lineTo(-3.3, 0.95);
  s.lineTo(-2.75, 0.95);
  s.closePath();
  const geo = new THREE.ExtrudeGeometry(s, { depth: 0.08, bevelEnabled: true, bevelThickness: 0.02, bevelSize: 0.02, bevelSegments: 1 });
  geo.rotateY(-Math.PI / 2); // (z, y, thickness) -> (-thickness, y, z)
  geo.translate(0.04, 0, 0);
  return geo;
}

/** Engine pod: a lathe along Z, intake lip at the front, a flared bell at the back. */
function podGeometry(): THREE.BufferGeometry {
  // Open at both ends: the fan shows in the intake, the glow in the bell
  const profile = [
    [0.5, 0.95],
    [0.54, 1.22],
    [0.62, 1.3],
    [0.69, 1.18],
    [0.71, 0.9],
    [0.71, -0.6],
    [0.66, -1.05],
    [0.56, -1.18],
    [0.62, -1.44],
    [0.55, -1.46],
    [0.44, -1.2],
  ].map(([r, y]) => new THREE.Vector2(r, y));
  const geo = new THREE.LatheGeometry(profile, 28);
  geo.rotateX(Math.PI / 2); // lathe axis Y -> Z (front at +Z)
  return geo;
}

function strutBetween(a: THREE.Vector3, b: THREE.Vector3, r: number, mat: THREE.Material): THREE.Mesh {
  const len = a.distanceTo(b);
  const m = new THREE.Mesh(new THREE.CylinderGeometry(r, r, len, 10), mat);
  m.position.copy(a).add(b).multiplyScalar(0.5);
  m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.clone().sub(a).normalize());
  m.castShadow = true;
  return m;
}

let haloTexture: THREE.Texture | null = null;
/** A soft round glow for light sprites (shared by the ship and its pad). */
export function halo(): THREE.Texture {
  if (haloTexture) return haloTexture;
  const c = document.createElement("canvas");
  c.width = c.height = 64;
  const ctx = c.getContext("2d")!;
  const g = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
  g.addColorStop(0, "rgba(255,255,255,1)");
  g.addColorStop(0.12, "rgba(255,255,255,0.55)");
  g.addColorStop(0.4, "rgba(255,255,255,0.08)");
  g.addColorStop(1, "rgba(255,255,255,0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 64);
  haloTexture = new THREE.CanvasTexture(c);
  haloTexture.colorSpace = THREE.SRGBColorSpace;
  return haloTexture;
}

function navLight(group: THREE.Group, at: THREE.Vector3, hex: number, kind: NavLight["kind"], phase = 0, size = 0.55): NavLight {
  const color = new THREE.Color(hex);
  const mesh = new THREE.Mesh(
    new THREE.SphereGeometry(0.065, 10, 8),
    new THREE.MeshBasicMaterial({ color, toneMapped: false }),
  );
  mesh.position.copy(at);
  group.add(mesh);
  const sprite = new THREE.Sprite(
    new THREE.SpriteMaterial({ map: halo(), color, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, fog: false }),
  );
  sprite.position.copy(at);
  sprite.scale.setScalar(size);
  group.add(sprite);
  return { mesh, halo: sprite, color, kind, phase };
}

/** A registration stencil for the flanks. */
function stencil(text: string): THREE.Texture {
  const c = document.createElement("canvas");
  c.width = 512;
  c.height = 128;
  const ctx = c.getContext("2d")!;
  ctx.fillStyle = "rgba(24,28,34,0.85)";
  ctx.font = "bold 74px monospace";
  ctx.textBaseline = "middle";
  ctx.fillText(text, 18, 64);
  ctx.fillStyle = "rgba(24,28,34,0.6)";
  ctx.font = "bold 22px monospace";
  ctx.fillText("SURVEY LANDER // NO STEP", 300, 104);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

/**
 * The ship. `wreck`: MERIDIAN's lander as Hale left it, the same class of
 * hull burned dark, its front legs gone, no lights but the black box's.
 */
export function buildDropship({ reg: regText = "AURA-9", wreck = false }: { reg?: string; wreck?: boolean } = {}): DropshipModel {
  const group = new THREE.Group();
  group.name = regText;
  const hull = hullTexture("#9c9d9b");
  const hullMat = new THREE.MeshStandardMaterial({
    map: hull.map,
    bumpMap: hull.bump,
    bumpScale: 0.012,
    vertexColors: true,
    roughness: 0.5,
    metalness: 0.45,
  });
  const darkMetal = new THREE.MeshStandardMaterial({ color: 0x353a42, roughness: 0.55, metalness: 0.8 });
  const paintedMetal = new THREE.MeshStandardMaterial({
    map: hull.map,
    bumpMap: hull.bump,
    bumpScale: 0.012,
    color: 0xb8b7b2,
    roughness: 0.5,
    metalness: 0.5,
  });
  const podMat = paintedMetal.clone();
  podMat.side = THREE.DoubleSide; // open ends: the inside of the lip shows
  const orange = new THREE.MeshStandardMaterial({ color: 0xb4521c, roughness: 0.55, metalness: 0.35 });
  const hulls: Float32Array[] = [];
  const struts: DropshipModel["struts"] = [];

  // Fuselage
  const fuseGeo = fuselageGeometry();
  const fuselage = new THREE.Mesh(fuseGeo, hullMat);
  fuselage.castShadow = true;
  fuselage.receiveShadow = true;
  group.add(fuselage);
  hulls.push(new Float32Array(fuseGeo.attributes.position.array));
  group.add(tailDoor());

  // Canopy: smoked glass over a lit dash
  const canopyGeo = new THREE.SphereGeometry(1, 36, 18, 0, Math.PI * 2, 0, Math.PI / 2);
  const canopy = new THREE.Mesh(
    canopyGeo,
    new THREE.MeshPhysicalMaterial({
      color: 0x0c1218,
      roughness: 0.04,
      metalness: 0.1,
      clearcoat: 1,
      clearcoatRoughness: 0.03,
      envMapIntensity: 2.4,
      transparent: true,
      opacity: 0.82,
    }),
  );
  // Set forward, so it wraps over the falling nose like a cockpit window
  canopy.scale.set(0.8, 0.62, 1.25);
  canopy.position.set(0, 1.95, 1.9);
  canopy.rotation.x = 0.06;
  canopy.renderOrder = 2;
  group.add(canopy);
  // Solid like the rest (a jetpack into the glass used to pass through it)
  canopy.updateMatrix();
  {
    const pts = new Float32Array(canopyGeo.attributes.position.array);
    const v = new THREE.Vector3();
    for (let i = 0; i < pts.length; i += 3) {
      v.fromArray(pts, i).applyMatrix4(canopy.matrix).toArray(pts, i);
    }
    hulls.push(pts);
  }
  const dash = new THREE.Mesh(
    new THREE.BoxGeometry(0.95, 0.07, 0.3),
    new THREE.MeshStandardMaterial({ color: 0x0d1114, emissive: 0x2fb8c8, emissiveIntensity: 0.9, roughness: 0.7 }),
  );
  dash.position.set(0, 2.0, 2.62);
  dash.rotation.x = -0.4;
  group.add(dash);
  // Two seat backs, dark shapes behind the glass
  for (const sx of [-0.3, 0.3]) {
    const seat = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.5, 0.12), darkMetal);
    seat.position.set(sx, 2.22, 1.62);
    group.add(seat);
  }

  // Pylons and engine pods
  const podGeo = podGeometry();
  const nozzleMats: THREE.MeshBasicMaterial[] = [];
  const nozzles: THREE.Mesh[] = [];
  for (const side of [-1, 1]) {
    const wing = new THREE.Mesh(wingGeometry(side), paintedMetal);
    wing.castShadow = true;
    group.add(wing);
    hulls.push(new Float32Array(wing.geometry.attributes.position.array));

    const pod = new THREE.Mesh(podGeo, podMat);
    pod.position.set(2.15 * side, 1.3, -0.9);
    pod.castShadow = true;
    group.add(pod);
    // A cylinder down the pod's axis, nozzle to intake lip: the hull of the
    // lathe stood up to half a metre proud of the body, a capsule's round
    // ends fell short of its flat ones
    struts.push({
      from: new THREE.Vector3(pod.position.x, pod.position.y, pod.position.z - 1.46),
      to: new THREE.Vector3(pod.position.x, pod.position.y, pod.position.z + 1.3),
      radius: 0.7,
      flat: true,
    });
    // A band of livery round the pod, the intake fan, the nozzle's throat
    const band = new THREE.Mesh(new THREE.CylinderGeometry(0.722, 0.722, 0.28, 28, 1, true), orange);
    band.rotation.x = Math.PI / 2;
    band.position.set(pod.position.x, 1.3, -0.35);
    group.add(band);
    const fan = new THREE.Mesh(new THREE.CircleGeometry(0.5, 20), darkMetal);
    fan.position.set(pod.position.x, 1.3, -0.9 + 0.95);
    group.add(fan);
    const hub = new THREE.Mesh(new THREE.ConeGeometry(0.15, 0.32, 14), paintedMetal);
    hub.rotation.x = Math.PI / 2;
    hub.position.set(pod.position.x, 1.3, -0.9 + 1.1);
    group.add(hub);
    const nm = new THREE.MeshBasicMaterial({ color: 0x081216 }); // cold until the evacuation
    nozzleMats.push(nm);
    const nozzle = new THREE.Mesh(new THREE.CircleGeometry(0.46, 24), nm);
    nozzle.position.set(pod.position.x, 1.3, -0.9 - 1.2);
    nozzle.rotation.y = Math.PI;
    group.add(nozzle);
    nozzles.push(nozzle);
  }

  // Tail fins, canted out
  const finGeo = finGeometry();
  for (const side of [-1, 1]) {
    const fin = new THREE.Mesh(finGeo, paintedMetal);
    fin.position.set(0.5 * side, 2.2, 0);
    fin.rotation.z = -0.36 * side;
    fin.castShadow = true;
    group.add(fin);
    hulls.push(
      new Float32Array(
        [
          [0, 0, -1.6],
          [0, 0, -2.95],
          [0, 0.95, -3.3],
          [0, 0.95, -2.75],
        ].flatMap(([x, y, z]) => new THREE.Vector3(x, y, z).applyEuler(fin.rotation).add(fin.position).toArray()),
      ),
    );
  }

  // Landing legs: splayed struts on round feet, braced back to the belly
  const legMat = darkMetal;
  const footGeo = new THREE.CylinderGeometry(0.27, 0.32, 0.08, 18);
  for (const [lx, lz] of [
    [-1.0, 1.7],
    [1.0, 1.7],
    [-1.1, -1.85],
    [1.1, -1.85],
  ]) {
    if (wreck && lz > 0) continue; // sheared off on the ridge
    const top = new THREE.Vector3(lx, 0.62, lz);
    const foot = new THREE.Vector3(lx * 1.45, 0.08, lz + Math.sign(lz) * 0.2);
    group.add(strutBetween(top, foot, 0.075, legMat));
    // The damper sleeve on the upper half
    const mid = top.clone().lerp(foot, 0.45);
    group.add(strutBetween(top, mid, 0.11, paintedMetal));
    const brace = new THREE.Vector3(lx * 0.55, 0.5, lz - Math.sign(lz) * 0.7);
    group.add(strutBetween(foot.clone().lerp(top, 0.3), brace, 0.045, legMat));
    const pad = new THREE.Mesh(footGeo, legMat);
    pad.position.set(foot.x, 0.04, foot.z);
    pad.receiveShadow = true;
    pad.castShadow = true;
    group.add(pad);
    struts.push({ from: top, to: foot, radius: 0.12 });
  }

  // The ramp, let down from the door to the deck
  const hingeY = STATIONS[0][3] - STATIONS[0][2] + 0.02;
  const rampLen = Math.hypot(1.7, hingeY - 0.02);
  const rampAngle = Math.atan2(hingeY - 0.02, 1.7);
  const ramp = new THREE.Group();
  ramp.position.set(0, hingeY, STATIONS[0][0] + 0.02);
  ramp.rotation.x = -rampAngle; // the far end down on the deck
  const plate = new THREE.Mesh(new THREE.BoxGeometry(1.24, 0.07, rampLen), paintedMetal);
  plate.position.z = -rampLen / 2;
  plate.castShadow = true;
  plate.receiveShadow = true;
  ramp.add(plate);
  // Treads and the side rails
  for (let i = 1; i < 7; i++) {
    const tread = new THREE.Mesh(new THREE.BoxGeometry(1.1, 0.03, 0.05), darkMetal);
    tread.position.set(0, 0.05, -(i / 7) * rampLen);
    ramp.add(tread);
  }
  for (const sx of [-1, 1]) {
    const rail = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.12, rampLen), orange);
    rail.position.set(sx * 0.62, 0.05, -rampLen / 2);
    ramp.add(rail);
  }
  group.add(ramp);
  ramp.updateMatrix();
  // Its collider is a solid wedge under the walking surface, run out onto
  // the deck at the foot: a thin plate's edge is a step too steep to take
  const rampPts: number[] = [];
  const head = new THREE.Vector3(0, 0.035, 0).applyMatrix4(ramp.matrix);
  const foot = new THREE.Vector3(0, 0.035, -rampLen).applyMatrix4(ramp.matrix);
  for (const x of [-0.65, 0.65]) {
    rampPts.push(x, head.y, head.z, x, 0, head.z); // the top at the door, and the deck below it
    rampPts.push(x, 0, foot.z - 0.25); // the toe, flush with the deck
  }
  hulls.push(new Float32Array(rampPts));

  // Spine details: a sensor mast and a dish
  const mast = strutBetween(new THREE.Vector3(0.35, 2.4, -0.9), new THREE.Vector3(0.35, 3.0, -0.95), 0.025, darkMetal);
  group.add(mast);
  const dish = new THREE.Mesh(new THREE.SphereGeometry(0.3, 18, 8, 0, Math.PI * 2, 0, Math.PI / 3), paintedMetal);
  dish.material = paintedMetal.clone();
  (dish.material as THREE.MeshStandardMaterial).side = THREE.DoubleSide;
  dish.position.set(-0.4, 2.45, -1.6);
  dish.rotation.set(-0.6, 0.4, 0);
  group.add(dish);

  // Registration on both flanks
  const reg = new THREE.MeshStandardMaterial({
    map: stencil(regText),
    transparent: true,
    roughness: 0.6,
    polygonOffset: true,
    polygonOffsetFactor: -2,
  });
  for (const side of [-1, 1]) {
    // Ahead of the pods, where it can be read from the side
    const d = new THREE.Mesh(new THREE.PlaneGeometry(1.2, 0.3), reg);
    d.position.set(side * 1.468, 1.6, 1.05);
    d.rotation.y = (side * Math.PI) / 2;
    group.add(d);
  }

  // Navigation lights: red to port, green to starboard, white strobes on
  // the fins, an amber beacon on the spine
  const lights: NavLight[] = wreck
    ? [navLight(group, new THREE.Vector3(0, 2.52, 0.2), 0xffa020, "beacon", 0, 0.7)] // the black box, still pinging
    : [
        navLight(group, new THREE.Vector3(-2.88, 1.3, -0.4), 0xff2a1a, "steady"),
        navLight(group, new THREE.Vector3(2.88, 1.3, -0.4), 0x1aff5a, "steady"),
        navLight(group, new THREE.Vector3(-0.85, 3.05, -3.1), 0xffffff, "strobe", 0, 0.8),
        navLight(group, new THREE.Vector3(0.85, 3.05, -3.1), 0xffffff, "strobe", 0.12, 0.8),
        navLight(group, new THREE.Vector3(0, 2.52, 0.2), 0xffa020, "beacon", 0, 0.7),
      ];

  if (wreck) {
    // Burned: every surface darker and duller, soot toward the nose
    const burned = new Map<THREE.Material, THREE.Material>();
    group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh || lights.some((l) => l.mesh === m)) return;
      const src = m.material as THREE.MeshStandardMaterial;
      if (!src || !(src as THREE.MeshStandardMaterial).isMeshStandardMaterial) return;
      let b = burned.get(src);
      if (!b) {
        const c = src.clone();
        if (src.transparent && src.opacity < 1) c.opacity = Math.min(1, src.opacity + 0.1); // the canopy, smoked
        else c.color.multiply(new THREE.Color(0.64, 0.6, 0.56));
        c.roughness = Math.min(1, c.roughness + 0.25);
        if (c.metalness > 0.3) c.metalness *= 0.7;
        burned.set(src, c);
        b = c;
      }
      m.material = b;
    });
  }

  return { group, leftNozzle: nozzles[0], rightNozzle: nozzles[1], lights, hulls, struts };
}

/** Blink the navigation lights (render time). */
export function blinkNavLights(lights: NavLight[], t: number) {
  for (const l of lights) {
    let k = 1;
    if (l.kind === "strobe") {
      // A double flash every 1.6 s
      const p = (t + l.phase) % 1.6;
      k = p < 0.06 || (p > 0.18 && p < 0.24) ? 1 : 0.04;
    } else if (l.kind === "beacon") {
      k = 0.15 + 0.85 * Math.max(0, Math.sin(t * Math.PI * 1.1)) ** 3;
    } else {
      k = 0.85 + 0.15 * Math.sin(t * 2.1);
    }
    (l.mesh.material as THREE.MeshBasicMaterial).color.copy(l.color).multiplyScalar(0.25 + 2.2 * k);
    l.halo.material.opacity = k;
    l.halo.visible = k > 0.05;
  }
}
