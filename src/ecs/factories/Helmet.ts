import * as THREE from "three";
import { toCreasedNormals } from "three/addons/utils/BufferGeometryUtils.js";
import { crystalGeometry, crystalMaterial } from "../../core/Surfaces";

/**
 * The suit up close.
 *
 * The astronaut model has no face: its whole helmet dome is one opaque dark
 * surface, so at any distance closer than a few metres the head read as a
 * blank hole. Here the dome is split into a glass visor (in front) and the
 * shell (behind), a face is built inside each helmet, and the suit's flat
 * facets are softened (hard panel edges stay, curved parts go smooth).
 *
 * Shared GLB geometry is processed once and reused by every clone.
 */

export type FaceStyle = "player" | "vasquez" | "renn" | "sol";

/** Faces the planet has grown into: veins, and quartz through one cheek. */
const GROWN = new Set<FaceStyle>(["vasquez", "renn", "sol"]);

/**
 * Head-bone units to "metres" as measured on the player's helmet (the
 * player model is scaled to 1.75 m; Vasquez is the unscaled source, about
 * 8% larger). Everything here is sized in these units, so the cut-outs and
 * the face fit both helmets the same, whichever is built first.
 */
const REF_WS = 92.789;

/** Smoothing above this angle stays a hard edge (panel seams, bevels). */
const CREASE = THREE.MathUtils.degToRad(42);
/** The visor glass curves smoothly: a softer crease. */
const VISOR_CREASE = THREE.MathUtils.degToRad(70);

const creased = new Map<THREE.BufferGeometry, THREE.BufferGeometry>();

/** Soften every mesh of the suit (geometry shared between clones). */
export function smoothSuit(model: THREE.Object3D) {
  model.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    if ((m.material as THREE.Material)?.name === "Grey") return; // the dome: see splitDome
    let g = creased.get(m.geometry);
    if (!g) {
      g = toCreasedNormals(m.geometry, CREASE);
      creased.set(m.geometry, g);
      creased.set(g, g);
    }
    m.geometry = g;
  });
}

/** The head bone and its world scale (FBX centimetres baked into the rig). */
function headOf(model: THREE.Object3D): { bone: THREE.Bone; ws: number } | null {
  let bone: THREE.Bone | null = null;
  model.traverse((o) => {
    if (!bone && (o as THREE.Bone).isBone && o.name === "Head") bone = o as THREE.Bone;
  });
  if (!bone) return null;
  const b = bone as THREE.Bone;
  return { bone: b, ws: b.getWorldScale(new THREE.Vector3()).x || 1 };
}

const domes = new Map<THREE.BufferGeometry, { geometry: THREE.BufferGeometry; visor: THREE.Box3 }>();
const _v = new THREE.Vector3();

/**
 * Split the dark dome into visor (front, group 0) and shell (group 1),
 * reordering triangles so each is one draw range. Classified in head space
 * (metres), so it holds for every pose and every clone.
 */
function splitDome(mesh: THREE.SkinnedMesh, head: THREE.Bone) {
  const known = domes.get(mesh.geometry);
  if (known) return known;
  mesh.updateMatrixWorld(true);
  const src = toCreasedNormals(mesh.geometry, VISOR_CREASE); // non-indexed
  mesh.geometry = src; // getVertexPosition reads the mesh's own geometry
  const pos = src.attributes.position;
  const tri = pos.count / 3;
  // Head-space position of every vertex (skinned, then into the head bone)
  const hp = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    mesh.getVertexPosition(i, _v);
    _v.applyMatrix4(mesh.matrixWorld);
    head.worldToLocal(_v).multiplyScalar(REF_WS);
    hp[i * 3] = _v.x;
    hp[i * 3 + 1] = _v.y;
    hp[i * 3 + 2] = _v.z;
  }
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const c = new THREE.Vector3();
  const n = new THREE.Vector3();
  const isVisor: boolean[] = [];
  const visorBox = new THREE.Box3();
  for (let t = 0; t < tri; t++) {
    a.fromArray(hp, t * 9);
    b.fromArray(hp, t * 9 + 3);
    c.fromArray(hp, t * 9 + 6);
    n.subVectors(c, b).cross(_v.subVectors(a, b)).normalize();
    const cy = (a.y + b.y + c.y) / 3;
    const cz = (a.z + b.z + c.z) / 3;
    const cx = (a.x + b.x + c.x) / 3;
    // The face window: in front of the head, between chin ring and brow,
    // facing forward (or a little to the side as it wraps round)
    const front = cz > 0.02 && cy > -0.045 && cy < 0.2 && Math.abs(cx) < 0.105 && n.z > 0.2;
    isVisor.push(front);
    if (front) visorBox.expandByPoint(a).expandByPoint(b).expandByPoint(c);
  }
  // Reorder: visor triangles first
  const order = [...Array(tri).keys()].sort((x, y) => Number(isVisor[y]) - Number(isVisor[x]));
  const visorCount = isVisor.filter(Boolean).length;
  const out = new THREE.BufferGeometry();
  for (const name of Object.keys(src.attributes)) {
    const attr = src.attributes[name] as THREE.BufferAttribute;
    const size = attr.itemSize;
    const Ctor = (attr.array as ArrayLike<number>).constructor as new (n: number) => THREE.TypedArray;
    const arr = new Ctor(attr.array.length);
    order.forEach((t, k) => {
      for (let v = 0; v < 3; v++) {
        for (let s = 0; s < size; s++) arr[(k * 3 + v) * size + s] = attr.array[(t * 3 + v) * size + s];
      }
    });
    out.setAttribute(name, new THREE.BufferAttribute(arr, size, attr.normalized));
  }
  out.addGroup(0, visorCount * 3, 0);
  out.addGroup(visorCount * 3, (tri - visorCount) * 3, 1);
  const result = { geometry: out, visor: visorBox };
  domes.set(mesh.geometry, result);
  domes.set(out, result);
  return result;
}

const hollowed = new Map<THREE.BufferGeometry, THREE.BufferGeometry>();
const hiddenMat = new THREE.MeshBasicMaterial({ visible: false });

/**
 * The helmet model fills its dome with a solid inner shape (a white dummy
 * head two centimetres behind the visor) and an inner neck ring. Each part
 * of the helmet is a set of separate pieces; a piece that lies wholly
 * inside the dome moves to a hidden group, so what is behind the glass is
 * the face. The frame, bands, earpieces and respirators are pieces on the
 * outside and stay. (Judging single triangles instead either left the
 * dummy head showing at an angle or bit holes in the frame.)
 */
function hollowBehindVisor(mesh: THREE.SkinnedMesh, head: THREE.Bone) {
  const known = hollowed.get(mesh.geometry);
  if (known) return known;
  const src = mesh.geometry.index ? mesh.geometry.toNonIndexed() : mesh.geometry;
  mesh.geometry = src;
  const pos = src.attributes.position;
  const tri = pos.count / 3;
  // Pieces: triangles joined by a shared corner position
  const parent = [...Array(tri).keys()];
  const find = (a: number): number => {
    while (parent[a] !== a) {
      parent[a] = parent[parent[a]];
      a = parent[a];
    }
    return a;
  };
  const seen = new Map<string, number>();
  for (let i = 0; i < pos.count; i++) {
    const key = `${pos.getX(i).toFixed(5)},${pos.getY(i).toFixed(5)},${pos.getZ(i).toFixed(5)}`;
    const t = Math.floor(i / 3);
    const other = seen.get(key);
    if (other === undefined) seen.set(key, t);
    else {
      const ra = find(other);
      const rb = find(t);
      if (ra !== rb) parent[ra] = rb;
    }
  }
  // Each piece's extent in head space
  const boxes = new Map<number, THREE.Box3>();
  const depth = new Float32Array(tri); // each triangle's centre, front to back
  for (let t = 0; t < tri; t++) {
    const r = find(t);
    let box = boxes.get(r);
    if (!box) boxes.set(r, (box = new THREE.Box3()));
    for (let k = 0; k < 3; k++) {
      mesh.getVertexPosition(t * 3 + k, _v);
      _v.applyMatrix4(mesh.matrixWorld);
      box.expandByPoint(head.worldToLocal(_v).multiplyScalar(REF_WS));
      depth[t] += _v.z / 3;
    }
  }
  // Wholly inside the dome: narrower than its walls, behind the glass,
  // in front of its back
  const insideDome = (b: THREE.Box3) =>
    b.min.x > -0.097 && b.max.x < 0.097 && b.max.z < 0.12 && b.min.z > -0.1 && b.max.y < 0.23;
  // ...but what lies behind the face of such a piece stays: the back of the
  // band round the lower head is what closes the helmet at the nape
  const BEHIND_FACE = -0.06;
  const hidden: boolean[] = [];
  for (let t = 0; t < tri; t++) hidden.push(insideDome(boxes.get(find(t))!) && depth[t] > BEHIND_FACE);
  const order = [...Array(tri).keys()].sort((x, y) => Number(hidden[x]) - Number(hidden[y]));
  const keep = hidden.filter((h) => !h).length;
  const out = new THREE.BufferGeometry();
  for (const name of Object.keys(src.attributes)) {
    const attr = src.attributes[name] as THREE.BufferAttribute;
    const size = attr.itemSize;
    const Ctor = (attr.array as ArrayLike<number>).constructor as new (n: number) => THREE.TypedArray;
    const arr = new Ctor(attr.array.length);
    order.forEach((t, k) => {
      for (let v = 0; v < 3; v++) {
        for (let s2 = 0; s2 < size; s2++) arr[(k * 3 + v) * size + s2] = attr.array[(t * 3 + v) * size + s2];
      }
    });
    out.setAttribute(name, new THREE.BufferAttribute(arr, size, attr.normalized));
  }
  out.addGroup(0, keep * 3, 0);
  out.addGroup(keep * 3, (tri - keep) * 3, 1);
  hollowed.set(mesh.geometry, out);
  hollowed.set(out, out);
  return out;
}

/** Debug: paint the visor so the split can be checked on screen. */
export const helmetDebug = { paintVisor: (() => { try { return !!localStorage.getItem("astra.debug.visor"); } catch { return false; } })() };

/** Glass, a face and a soft suit for one astronaut model. */
export function fitHelmet(model: THREE.Object3D, style: FaceStyle) {
  // updateMatrixWorld, not updateWorldMatrix, for the model: only the
  // former refreshes a skinned mesh's bind matrices, and the measurements
  // below are wrong by the model's distance from the origin without it
  model.updateWorldMatrix(true, false);
  model.updateMatrixWorld(true);
  smoothSuit(model);
  const h = headOf(model);
  if (!h) return;
  let dome: THREE.SkinnedMesh | null = null;
  model.traverse((o) => {
    const m = o as THREE.SkinnedMesh;
    if (!dome && m.isSkinnedMesh && (m.material as THREE.Material)?.name === "Grey") dome = m;
  });
  if (!dome) return;
  const d = dome as THREE.SkinnedMesh;
  const shellMat = d.material as THREE.MeshStandardMaterial;
  shellMat.side = THREE.DoubleSide; // the inside of the shell shows round the face
  const split = splitDome(d, h.bone);
  d.geometry = split.geometry;
  const visorMat = helmetDebug.paintVisor ? new THREE.MeshBasicMaterial({ color: 0x00ff66 }) : glassMaterial();
  d.material = [visorMat, shellMat];
  d.renderOrder = 2; // the glass after the face behind it

  // Open the window: the helmet's other parts behind the glass go
  model.traverse((o) => {
    const m = o as THREE.SkinnedMesh;
    if (!m.isSkinnedMesh || m === d || !m.name.startsWith("SpaceSuit_Head")) return;
    if (Array.isArray(m.material)) return; // already done (shared clone)
    const mat = m.material as THREE.Material;
    m.geometry = hollowBehindVisor(m, h.bone);
    m.material = [mat, helmetDebug.paintVisor ? new THREE.MeshBasicMaterial({ color: 0xff00ff }) : hiddenMat];
  });

  // The face lives in the head bone's space, in metres
  const face = buildFace(style);
  face.scale.setScalar(1 / REF_WS);
  h.bone.add(face);
  model.userData.visorBox = split.visor;
}

// --- The visor: glass you see through head-on and that mirrors at an angle ---

let glass: THREE.MeshPhysicalMaterial | null = null;
function glassMaterial(): THREE.MeshPhysicalMaterial {
  if (glass) return glass;
  const m = new THREE.MeshPhysicalMaterial({
    name: "VisorGlass",
    color: 0x0b1014,
    roughness: 0.04,
    metalness: 0,
    clearcoat: 1,
    clearcoatRoughness: 0.02,
    ior: 1.5,
    specularIntensity: 1,
    envMapIntensity: 1.6,
    transparent: true,
    depthWrite: false,
    // Reflections are added at full strength and what is behind is only
    // dimmed by the glass's own opacity (premultiplied "over")
    blending: THREE.CustomBlending,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneMinusSrcAlphaFactor,
  });
  m.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace(
      "#include <premultiplied_alpha_fragment>",
      `// Fresnel: nearly clear head-on, a mirror at grazing angles
       float visorFres = pow(1.0 - clamp(abs(dot(normalize(normal), normalize(vViewPosition))), 0.0, 1.0), 2.2);
       gl_FragColor.a = mix(0.16, 0.9, visorFres);`,
    );
  };
  m.customProgramCacheKey = () => "visor-glass";
  glass = m;
  return m;
}

// --- The face -------------------------------------------------------------

const g2 = (x: number, y: number, cx: number, cy: number, sx: number, sy: number) =>
  Math.exp(-(((x - cx) / sx) ** 2 + ((y - cy) / sy) ** 2));
const sstep = (e0: number, e1: number, x: number) => {
  const t = THREE.MathUtils.clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
};

// Head proportions (metres, head-bone space: +Z out through the visor)
const HEAD_C = new THREE.Vector3(0, 0.085, -0.004);
const HEAD_R = new THREE.Vector3(0.071, 0.122, 0.094);
const EYE_Y = 0.086;
const EYE_X = 0.031;

interface Skin {
  base: THREE.Color;
  lip: THREE.Color;
  flush: THREE.Color;
  iris: THREE.Color;
  brow: THREE.Color;
}
const srgb = (r: number, g: number, b: number) => new THREE.Color().setRGB(r, g, b, THREE.SRGBColorSpace);
const SKINS: Record<FaceStyle, Skin> = {
  player: {
    base: srgb(0.78, 0.6, 0.5),
    lip: srgb(0.66, 0.4, 0.38),
    flush: srgb(0.82, 0.55, 0.48),
    iris: srgb(0.28, 0.42, 0.48),
    brow: srgb(0.24, 0.17, 0.12),
  },
  vasquez: {
    // Olive, gone grey and pale under the crystal
    base: srgb(0.64, 0.52, 0.45),
    lip: srgb(0.5, 0.36, 0.38),
    flush: srgb(0.62, 0.48, 0.46),
    iris: srgb(0.3, 0.2, 0.12),
    brow: srgb(0.1, 0.07, 0.06),
  },
  renn: {
    // Deep brown, three years under the crystal
    base: srgb(0.4, 0.28, 0.22),
    lip: srgb(0.34, 0.21, 0.2),
    flush: srgb(0.44, 0.29, 0.24),
    iris: srgb(0.12, 0.08, 0.05),
    brow: srgb(0.05, 0.04, 0.03),
  },
  sol: {
    // Fair and lined, the brows gone grey
    base: srgb(0.8, 0.66, 0.6),
    lip: srgb(0.66, 0.44, 0.43),
    flush: srgb(0.84, 0.6, 0.55),
    iris: srgb(0.34, 0.42, 0.36),
    brow: srgb(0.5, 0.45, 0.4),
  },
};

/** Sculpt the head from a fine sphere: brow, sockets, nose, cheekbones, mouth, chin. */
function headGeometry(skin: Skin): THREE.BufferGeometry {
  const geo = new THREE.SphereGeometry(1, 96, 72);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const colors = new Float32Array(pos.count * 3);
  const p = new THREE.Vector3();
  const c = new THREE.Color();
  for (let i = 0; i < pos.count; i++) {
    p.fromBufferAttribute(pos, i); // unit sphere
    const front = sstep(0.15, 0.55, p.z);
    // Ellipsoid, then a narrower jaw and a flatter face
    const x0 = HEAD_C.x + p.x * HEAD_R.x;
    let y = HEAD_C.y + p.y * HEAD_R.y;
    // The nape tucks in: the full egg poked out under the helmet's back rim
    const nape = 1 - 0.35 * sstep(0.3, -0.4, p.y) * sstep(0, -0.5, p.z);
    let z = HEAD_C.z + p.z * HEAD_R.z * nape;
    const jaw = sstep(0.04, -0.035, y);
    let x = x0 * (1 - 0.3 * jaw);
    z -= front * 0.01 * (1 - g2(x, y, 0, 0.06, 0.05, 0.08)); // flatter cheeks than an egg
    z -= jaw * (1 - front) * 0.012;
    // Features, along +Z on the front of the head
    const nose =
      0.017 * g2(x, 0, 0, 0, 0.0075, 1) * sstep(0.092, 0.04, y) * sstep(0.022, 0.04, y) +
      0.007 * g2(x, y, 0, 0.037, 0.009, 0.008) +
      0.005 * g2(Math.abs(x), y, 0.012, 0.034, 0.006, 0.006);
    const sockets = -0.011 * g2(Math.abs(x), y, EYE_X, EYE_Y, 0.016, 0.012);
    const brow = 0.004 * g2(Math.abs(x), y, 0.03, EYE_Y + 0.019, 0.022, 0.008);
    const cheeks = 0.005 * g2(Math.abs(x), y, 0.045, 0.055, 0.018, 0.018);
    const upperLip = 0.0035 * g2(x, y, 0, 0.012, 0.016, 0.004);
    const lowerLip = 0.0045 * g2(x, y, 0, 0.0005, 0.014, 0.0045);
    const mouthLine = -0.0028 * g2(x, y, 0, 0.0065, 0.017, 0.0016);
    const chin = 0.008 * g2(x, y, 0, -0.028, 0.02, 0.014);
    const relief = nose + sockets + brow + cheeks + upperLip + lowerLip + mouthLine + chin;
    z += relief * front;
    if (Math.abs(x) > 0.03) y += 0; // (ears are under the cap)
    pos.setXYZ(i, x, y, z);

    // Skin: flush on the cheeks and nose, lips, shade in the sockets and creases
    c.copy(skin.base);
    c.lerp(skin.flush, 0.45 * front * (g2(Math.abs(x), y, 0.042, 0.05, 0.02, 0.016) + 0.6 * g2(x, y, 0, 0.04, 0.01, 0.012)));
    const lips = front * Math.max(g2(x, y, 0, 0.012, 0.016, 0.0045), g2(x, y, 0, 0.0005, 0.014, 0.0052));
    c.lerp(skin.lip, Math.min(1, lips * 1.6));
    // Folds from the nose wings to the mouth corners, under the nose, the
    // mouth line, the sockets
    const ax = Math.abs(x);
    const t = THREE.MathUtils.clamp((0.03 - y) / 0.032, 0, 1);
    const foldX = THREE.MathUtils.lerp(0.016, 0.024, t);
    const fold = y < 0.032 && y > -0.004 ? Math.exp(-(((ax - foldX) / 0.0028) ** 2)) : 0;
    const shade =
      0.42 * g2(ax, y, EYE_X, EYE_Y + 0.003, 0.014, 0.011) +
      0.3 * g2(x, y, 0, 0.03, 0.016, 0.005) +
      0.5 * g2(x, y, 0, 0.0065, 0.016, 0.0014) +
      0.22 * fold +
      0.12 * g2(x, y, 0, 0.021, 0.004, 0.006); // philtrum
    c.multiplyScalar(1 - Math.min(0.6, shade * front));
    // Skin is never one flat colour
    const grain = Math.sin(x * 900 + y * 400) * Math.sin(y * 700 - z * 500) * 0.025;
    c.multiplyScalar(1 + grain);
    colors[i * 3] = c.r;
    colors[i * 3 + 1] = c.g;
    colors[i * 3 + 2] = c.b;
  }
  geo.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  geo.computeVertexNormals();
  return geo;
}

/** An eyeball looking out through the visor: sclera, iris, pupil. */
function eyeGeometry(iris: THREE.Color): THREE.BufferGeometry {
  const geo = new THREE.SphereGeometry(0.0118, 40, 28);
  geo.rotateX(Math.PI / 2); // poles on ±Z: the pupil looks out along +Z
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const colors = new Float32Array(pos.count * 3);
  const p = new THREE.Vector3();
  const c = new THREE.Color();
  const sclera = srgb(0.9, 0.87, 0.83);
  const ring = iris.clone().multiplyScalar(0.45);
  for (let i = 0; i < pos.count; i++) {
    p.fromBufferAttribute(pos, i).normalize();
    const a = Math.acos(THREE.MathUtils.clamp(p.z, -1, 1));
    if (a < 0.2) c.setRGB(0.02, 0.02, 0.02);
    else if (a < 0.48) c.copy(iris).lerp(ring, sstep(0.36, 0.48, a));
    else c.copy(sclera).lerp(srgb(0.8, 0.66, 0.64), sstep(0.9, 1.6, a));
    colors[i * 3] = c.r;
    colors[i * 3 + 1] = c.g;
    colors[i * 3 + 2] = c.b;
  }
  geo.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  return geo;
}

/** An eyelid: a cap of skin over the eyeball, its edge darkened into a lash line. */
function lidGeometry(skin: THREE.Color, upper: boolean): THREE.BufferGeometry {
  const r = upper ? 0.0128 : 0.0126;
  const geo = upper
    ? new THREE.SphereGeometry(r, 28, 12, 0, Math.PI * 2, 0, Math.PI * 0.36)
    : new THREE.SphereGeometry(r, 28, 8, 0, Math.PI * 2, Math.PI * 0.8, Math.PI * 0.2);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const colors = new Float32Array(pos.count * 3);
  const c = new THREE.Color();
  const lash = srgb(0.08, 0.06, 0.05);
  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i) / r; // +1 at the top pole, cos(0.36π)≈0.43 at the upper lid's edge
    const edge = upper ? sstep(0.62, 0.45, y) : sstep(-0.86, -0.8, y);
    c.copy(skin).multiplyScalar(upper ? 0.92 : 0.95).lerp(lash, edge * (upper ? 0.92 : 0.45));
    colors[i * 3] = c.r;
    colors[i * 3 + 1] = c.g;
    colors[i * 3 + 2] = c.b;
  }
  geo.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  return geo;
}

/** A point on the head's surface in a direction from its centre (for placing things on it). */
function onHead(geo: THREE.BufferGeometry, dir: THREE.Vector3, out: THREE.Vector3, normal: THREE.Vector3) {
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const nrm = geo.attributes.normal as THREE.BufferAttribute;
  let best = -1;
  let bestDot = -2;
  const v = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i).sub(HEAD_C).normalize();
    const dd = v.dot(dir);
    if (dd > bestDot) {
      bestDot = dd;
      best = i;
    }
  }
  out.fromBufferAttribute(pos, best);
  normal.fromBufferAttribute(nrm, best);
}

/** The comm cap astronauts wear under the helmet: crown, sides, earcups, a mic. */
function commCap(): THREE.Group {
  const cap = new THREE.Group();
  const geo = new THREE.SphereGeometry(1, 64, 40, 0, Math.PI * 2, 0, Math.PI * 0.62);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const colors = new Float32Array(pos.count * 3);
  const p = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    p.fromBufferAttribute(pos, i);
    const x = HEAD_C.x + p.x * HEAD_R.x * 1.08;
    const y = HEAD_C.y + p.y * HEAD_R.y * 1.05 + 0.004;
    const z = HEAD_C.z + p.z * HEAD_R.z * 1.08;
    pos.setXYZ(i, x, y, z);
    // White crown panel over the top, dark sides (the classic two-tone cap)
    const crown = Math.abs(p.x) < 0.38 ? 1 : 0;
    const v = crown ? 0.78 : 0.07;
    colors[i * 3] = v;
    colors[i * 3 + 1] = v;
    colors[i * 3 + 2] = v * (crown ? 0.97 : 1.1);
  }
  // Open the face: drop triangles in front below the forehead line
  const idx = geo.index!;
  const keep: number[] = [];
  const a = new THREE.Vector3();
  for (let t = 0; t < idx.count; t += 3) {
    a.set(0, 0, 0);
    for (let k = 0; k < 3; k++) a.add(new THREE.Vector3().fromBufferAttribute(pos, idx.getX(t + k)));
    a.divideScalar(3);
    const inFace = a.z > HEAD_C.z + 0.035 && a.y < EYE_Y + 0.042 && Math.abs(a.x) < 0.058;
    if (!inFace) keep.push(idx.getX(t), idx.getX(t + 1), idx.getX(t + 2));
  }
  geo.setIndex(keep);
  geo.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  geo.computeVertexNormals();
  const fabric = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.92, side: THREE.DoubleSide });
  cap.add(new THREE.Mesh(geo, fabric));

  // Earcups and a mic boom to the mouth
  const cupMat = new THREE.MeshStandardMaterial({ color: 0x101214, roughness: 0.55, metalness: 0.2 });
  for (const sx of [-1, 1]) {
    const cup = new THREE.Mesh(new THREE.CylinderGeometry(0.024, 0.026, 0.016, 24), cupMat);
    cup.rotation.z = Math.PI / 2;
    cup.position.set(sx * (HEAD_R.x * 1.08 + 0.004), EYE_Y - 0.012, HEAD_C.z - 0.004);
    cap.add(cup);
  }
  const boom = new THREE.CatmullRomCurve3([
    new THREE.Vector3(HEAD_R.x * 1.08 + 0.01, EYE_Y - 0.02, HEAD_C.z + 0.01),
    new THREE.Vector3(0.07, 0.02, 0.06),
    new THREE.Vector3(0.035, 0.0, 0.098),
    new THREE.Vector3(0.012, 0.004, 0.106),
  ]);
  cap.add(new THREE.Mesh(new THREE.TubeGeometry(boom, 24, 0.0022, 6), cupMat));
  const mic = new THREE.Mesh(new THREE.CapsuleGeometry(0.0045, 0.008, 4, 8), cupMat);
  mic.rotation.z = Math.PI / 2;
  mic.position.set(0.01, 0.004, 0.107);
  cap.add(mic);
  return cap;
}

const faceCache = new Map<
  FaceStyle,
  { head: THREE.BufferGeometry; eye: THREE.BufferGeometry; upperLid: THREE.BufferGeometry; lowerLid: THREE.BufferGeometry }
>();

function buildFace(style: FaceStyle): THREE.Group {
  const skin = SKINS[style];
  let geos = faceCache.get(style);
  if (!geos) {
    geos = {
      head: headGeometry(skin),
      eye: eyeGeometry(skin.iris),
      upperLid: lidGeometry(skin.base, true),
      lowerLid: lidGeometry(skin.base, false),
    };
    faceCache.set(style, geos);
  }
  const face = new THREE.Group();
  face.name = "Face";

  const skinMat = new THREE.MeshPhysicalMaterial({
    vertexColors: true,
    roughness: 0.52,
    sheen: 0.5,
    sheenRoughness: 0.55,
    sheenColor: new THREE.Color(0.9, 0.55, 0.45),
    clearcoat: 0.12,
    clearcoatRoughness: 0.5,
    // Light that has been through skin: never quite black inside a dark helmet
    emissive: skin.base.clone().multiplyScalar(0.06),
  });
  if (GROWN.has(style)) veins(skinMat);
  const head = new THREE.Mesh(geos.head, skinMat);
  face.add(head);

  // Eyes, set in the sockets, with lids over their tops
  const eyeMat = new THREE.MeshPhysicalMaterial({ vertexColors: true, roughness: 0.08, clearcoat: 1, clearcoatRoughness: 0.02 });
  const lidMat = skinMat;
  for (const sx of [-1, 1]) {
    const infected = GROWN.has(style) && sx > 0;
    const eye = new THREE.Mesh(
      geos.eye,
      infected
        ? new THREE.MeshPhysicalMaterial({ vertexColors: true, roughness: 0.08, clearcoat: 1, emissive: 0x9a5cff, emissiveIntensity: 0.9 })
        : eyeMat,
    );
    eye.position.set(sx * EYE_X, EYE_Y, 0.0705);
    eye.rotation.y = -sx * 0.06; // a touch of convergence
    face.add(eye);
    const lid = new THREE.Mesh(geos.upperLid, lidMat);
    lid.position.copy(eye.position);
    lid.rotation.x = 0.32; // tipped forward over the iris top
    face.add(lid);
    const lower = new THREE.Mesh(geos.lowerLid, lidMat);
    lower.position.copy(eye.position);
    lower.rotation.x = -0.6;
    face.add(lower);
    const brow = new THREE.Mesh(
      new THREE.CapsuleGeometry(0.0028, 0.022, 4, 8),
      new THREE.MeshStandardMaterial({ color: skin.brow, roughness: 0.95 }),
    );
    brow.rotation.z = Math.PI / 2 + sx * 0.12;
    brow.position.set(sx * (EYE_X + 0.001), EYE_Y + 0.02, 0.0845);
    face.add(brow);
  }

  face.add(commCap());

  if (GROWN.has(style)) {
    // Crystal breaking through the cheek, temple and jaw on one side
    const quartz = crystalGeometry();
    const mat = crystalMaterial("vasquez-face", 0x241636, 0x9a5cff, 0.45);
    const spots: [number, number, number, number, number][] = [
      // direction from the head centre (x, y, z), length, girth
      [0.62, -0.12, 0.78, 0.03, 0.01], // the cheek
      [0.5, -0.32, 0.8, 0.022, 0.008],
      [0.7, -0.4, 0.6, 0.028, 0.009], // the jaw
      [0.58, 0.32, 0.75, 0.018, 0.006], // the temple, by the eye
      [0.78, 0.12, 0.62, 0.034, 0.011],
      [0.42, -0.5, 0.76, 0.014, 0.005],
      [0.85, -0.15, 0.5, 0.036, 0.012],
      [0.68, 0.05, 0.73, 0.016, 0.006],
    ];
    const at = new THREE.Vector3();
    const n = new THREE.Vector3();
    for (const [dx, dy, dz, len, girth] of spots) {
      onHead(geos.head, new THREE.Vector3(dx, dy, dz).normalize(), at, n);
      const shard = new THREE.Mesh(quartz, mat);
      shard.position.copy(at).addScaledVector(n, -0.004);
      shard.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), n);
      shard.rotateZ((dy - 0.1) * 0.6);
      shard.scale.set(girth, len, girth);
      face.add(shard);
    }
  }

  face.traverse((o) => {
    o.castShadow = false;
    o.receiveShadow = false; // the helmet's own shadow would black the face out
  });
  return face;
}

/**
 * Vasquez: violet veins spreading over her face from the crystal side,
 * denser and brighter near the growth.
 */
function veins(mat: THREE.MeshPhysicalMaterial) {
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vHeadPos;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvHeadPos = position;");
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vHeadPos;")
      .replace(
        "#include <color_fragment>",
        `#include <color_fragment>
         float spread = smoothstep(-0.01, 0.06, vHeadPos.x);
         float w1 = abs(sin(vHeadPos.y * 260.0 + sin(vHeadPos.z * 180.0) * 2.0 + vHeadPos.x * 90.0));
         float w2 = abs(sin(vHeadPos.z * 230.0 - sin(vHeadPos.y * 150.0) * 2.5 + vHeadPos.x * 70.0));
         float vein = (1.0 - smoothstep(0.0, 0.14, min(w1, w2))) * spread;
         diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.24, 0.12, 0.4), vein * 0.9);
         diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(0.8, 0.82, 0.95), spread * 0.5);`,
      )
      .replace(
        "#include <emissivemap_fragment>",
        `#include <emissivemap_fragment>
         totalEmissiveRadiance += vec3(0.45, 0.22, 0.8) * vein * 0.6;`,
      );
  };
  mat.customProgramCacheKey = () => "vasquez-skin";
}
