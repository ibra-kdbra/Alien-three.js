import * as THREE from "three";
import RAPIER from "@dimforge/rapier3d-compat";
import { world } from "../World";
import { renderer } from "../../core/Renderer";
import { assetManager } from "../../managers/AssetManager";
import { physicsManager } from "../../managers/PhysicsManager";
import { mergeVertices } from "three/addons/utils/BufferGeometryUtils.js";
import { createNoise3D } from "simplex-noise";

import atmosphereVertexShader from "../../shaders/atmosphere.vertex.glsl?raw";
import atmosphereFragmentShader from "../../shaders/atmosphere.fragment.glsl?raw";

// Deterministic seed: the same planet generates on every load, so beacon
// routes, spawn safety and terrain tuning are reproducible.
function mulberry32(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const noise3D = createNoise3D(mulberry32(1337));

/**
 * Terrain v2 — a sculpted place instead of uniform fractal noise.
 *
 * The surface is composed of purposeful regions:
 *  - PLAINS   — gentle dune swells covering most of the planet. Near-flat, so
 *               traversal is readable and the horizon shows real landmarks.
 *  - RANGES   — two ridged mountain arcs, masked by continent noise. These are
 *               the silhouettes you navigate by.
 *  - THE SCAR — a deep canyon basin carved around a fixed direction, with a
 *               raised rim. A destination, not decoration.
 *  - THE MESA — a flattened polar rise where the dropship landed.
 */

// Where the Scar basin is carved (unit direction from planet center).
export const SCAR_DIR = new THREE.Vector3(0.62, -0.15, 0.77).normalize();

// Mesh resolution: 20 * detail² triangles. 48 → ~46k triangles. The plains
// are smooth by design, so the density that 64 spent on noise bumps is free
// to give back; the same mesh doubles as the Rapier trimesh.
const MESH_DETAIL = 48;

// Maximum relative displacement (fraction of radius), used by shading.
const MAX_H = 0.09;

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = THREE.MathUtils.clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

interface TerrainSample {
  /** Relative height as a fraction of the base radius. */
  h: number;
  /** 0..1 mountain-range mask (continent band × ridge). */
  mount: number;
  /** 0..1 how deep inside the Scar basin this point is. */
  scar: number;
  /** 0..1 polar landing-mesa blend. */
  mesa: number;
}

/**
 * A chapter can open a sinkhole in the terrain (Chapter 3: the Scar floor
 * has fallen in). Set before the planet is built; it shapes the mesh, the
 * physics trimesh and everything placed with getPlanetHeight().
 */
interface Pit {
  dir: THREE.Vector3;
  /** Radius at the rim and of the flat floor, and the depth (metres). */
  top: number;
  floor: number;
  depth: number;
}
let pit: Pit | null = null;
let pitCosTop = 1;
let pitCosFloor = 1;
export function setPit(p: Pit | null) {
  pit = p ? { ...p, dir: p.dir.clone().normalize() } : null;
  if (pit) {
    pitCosTop = Math.cos(pit.top / 200);
    pitCosFloor = Math.cos(pit.floor / 200);
  }
}
export function getPit(): Pit | null {
  return pit;
}

const _pitAt = new THREE.Vector3();
/**
 * How far down into this chapter's pit a point is: 0 at or outside the
 * rim, 1 over the flat floor (by distance in from the rim).
 */
export function pitDepthAt(pos: THREE.Vector3): number {
  if (!pit) return 0;
  _pitAt.copy(pos).normalize();
  const dot = _pitAt.dot(pit.dir);
  if (dot <= pitCosTop) return 0;
  const metres = Math.acos(Math.min(1, dot)) * 200;
  return THREE.MathUtils.clamp((pit.top - metres) / (pit.top - pit.floor), 0, 1);
}

/**
 * How much the ground at `dir` is bare rock (0 dust … 1 rock), by the
 * same rule that paints it: steep faces, the ranges, the Scar. `slope` is
 * 1 − (ground normal · up). Footsteps use it, so you hear rock exactly
 * where you see it.
 */
export function terrainRockAt(dir: THREE.Vector3, slope: number): number {
  const len = dir.length();
  const x = dir.x / len;
  const y = dir.y / len;
  const z = dir.z / len;
  const s = sampleTerrain(x, y, z);
  const mottle = smoothstep(-0.2, 0.6, noise3D(x * 4.3 + 11.7, y * 4.3 - 5.1, z * 4.3 + 2.9));
  return Math.min(1, smoothstep(0.12 + 0.12 * mottle, 0.42, slope) + 0.4 * smoothstep(0.3, 0.7, s.mount) + s.scar * 0.6);
}

/** All terrain layers for a unit direction. Single source of truth. */
function sampleTerrain(x: number, y: number, z: number): TerrainSample {
  // Plains: long-wavelength dune swells, ±0.9% of radius (±1.8m at R=200)
  const plains =
    noise3D(x * 2.0, y * 2.0, z * 2.0) * 0.6 +
    noise3D(x * 5.5, y * 5.5, z * 5.5) * 0.28 +
    noise3D(x * 14.0, y * 14.0, z * 14.0) * 0.12;
  let h = plains * 0.009;

  // Mountain arcs: sharp ridges confined to continent bands so they read as
  // two distinct ranges on the horizon instead of planet-wide roughness.
  const ridgeSample = noise3D(x * 3.0, y * 3.0, z * 3.0);
  const ridge = (1.0 - Math.abs(ridgeSample)) ** 2.4;
  const bandSample = noise3D(x * 1.15 + 7.1, y * 1.15 - 3.2, z * 1.15 + 1.8);
  const band = smoothstep(0.18, 0.75, bandSample);
  const mount = ridge * band;
  // Foothill lift makes ranges rise out of the plains instead of spiking up.
  h += mount * 0.075 + band * 0.012;

  // The Scar: a bowl carved around SCAR_DIR with a raised rim. Angular radius
  // ~12.6° (≈44m of surface), depth 4.5% of radius (9m), rim lift 1%.
  const scarDot = x * SCAR_DIR.x + y * SCAR_DIR.y + z * SCAR_DIR.z;
  const scar = smoothstep(0.976, 0.994, scarDot);
  const rim = smoothstep(0.968, 0.977, scarDot) * (1.0 - smoothstep(0.977, 0.986, scarDot));
  // The basin flattens whatever terrain it cuts through.
  h = h * (1.0 - scar * 0.85) - scar * 0.045 + rim * 0.01;

  if (pit) {
    const d = x * pit.dir.x + y * pit.dir.y + z * pit.dir.z;
    h -= (pit.depth / 200) * smoothstep(pitCosTop, pitCosFloor, d);
  }

  // Polar mesa: blend everything toward a fixed gentle rise near the pole so
  // the landing pad sits on believable, flat ground.
  const mesa = smoothstep(0.985, 0.9965, y); // y == dot(dir, POLE) on unit sphere
  h = THREE.MathUtils.lerp(h, 0.008, mesa);

  return { h, mount, scar, mesa };
}

/**
 * Surface distance from the planet center in a given direction.
 * Sampled on the unit sphere so terrain shape is independent of radius;
 * shared by rendering, physics and entity placement so they always agree.
 */
export function getPlanetHeight(direction: THREE.Vector3, baseRadius: number): number {
  const len = direction.length();
  const s = sampleTerrain(direction.x / len, direction.y / len, direction.z / len);
  return baseRadius * (1 + s.h);
}

// --- Biome palette (vertex colors) -----------------------------------------
// Art-directed color zones painted per vertex. Since v8 these act as the TINT
// over the triplanar PBR textures (recentered ×2.2 in the shader); with the
// textures missing they are the albedo directly, as before.
// Values are deliberately dark (~0.1–0.25): total scene illumination is
// ~1.9x, so anything brighter tone-maps to washed-out beige.
const COL_PLAINS = new THREE.Color(0.25, 0.14, 0.13); // dusty mauve-rose
const COL_PLAINS_DARK = new THREE.Color(0.15, 0.09, 0.11); // mottled patches
const COL_ROCK = new THREE.Color(0.14, 0.095, 0.09); // range rock
const COL_PEAK = new THREE.Color(0.44, 0.36, 0.31); // pale ash caps
const COL_CLIFF = new THREE.Color(0.1, 0.075, 0.075); // steep faces
const COL_SCAR = new THREE.Color(0.1, 0.085, 0.16); // basin slate-violet
const COL_SCAR_FLOOR = new THREE.Color(0.07, 0.1, 0.12); // cold canyon floor
const COL_MESA = new THREE.Color(0.19, 0.14, 0.125); // landing mesa

export function createPlanet(
  position: { x: number; y: number; z: number },
  radius: number,
) {
  // 1. Procedural terrain geometry (single source of truth for visuals AND physics)
  let geometry: THREE.BufferGeometry = new THREE.IcosahedronGeometry(radius, MESH_DETAIL);
  geometry = mergeVertices(geometry);

  const posAttr = geometry.getAttribute("position");
  const vertex = new THREE.Vector3();
  const dir = new THREE.Vector3();

  // Keep each vertex's terrain sample for the paint pass below.
  const samples: TerrainSample[] = new Array(posAttr.count);

  for (let i = 0; i < posAttr.count; i++) {
    vertex.fromBufferAttribute(posAttr, i);
    dir.copy(vertex).normalize();
    const s = sampleTerrain(dir.x, dir.y, dir.z);
    samples[i] = s;
    vertex.copy(dir).multiplyScalar(radius * (1 + s.h));
    posAttr.setXYZ(i, vertex.x, vertex.y, vertex.z);
  }
  geometry.computeVertexNormals();

  // 2. Paint pass: biome color from height, slope and region masks.
  const normalAttr = geometry.getAttribute("normal");
  const colors = new Float32Array(posAttr.count * 3);
  // Per-vertex rock/ground blend driver for the triplanar texture pass:
  // 1 where the surface should read as bare rock (ranges, cliffs, the Scar).
  const rockW = new Float32Array(posAttr.count);
  const nrm = new THREE.Vector3();
  const col = new THREE.Color();
  const mottleNoise = (d: THREE.Vector3) =>
    noise3D(d.x * 4.3 + 11.7, d.y * 4.3 - 5.1, d.z * 4.3 + 2.9);

  for (let i = 0; i < posAttr.count; i++) {
    vertex.fromBufferAttribute(posAttr, i);
    nrm.fromBufferAttribute(normalAttr, i);
    dir.copy(vertex).normalize();
    const s = samples[i];

    const slope = 1.0 - Math.max(0, nrm.dot(dir));
    const hNorm = THREE.MathUtils.clamp(s.h / MAX_H, -1, 1);

    // Plains base with large mottled patches so flat ground isn't one flat color
    const mottle = smoothstep(-0.2, 0.6, mottleNoise(dir));
    col.copy(COL_PLAINS).lerp(COL_PLAINS_DARK, mottle * 0.55);

    // Mountain rock takes over where ranges rise. (No pale caps: on a dusty
    // world flat ground keeps the dust and steep faces shed it; height-
    // painted caps followed the contour lines like flour.)
    col.lerp(COL_ROCK, smoothstep(0.1, 0.5, s.mount));
    void hNorm;
    void COL_PEAK;

    // Steep faces read as bare cliff regardless of biome
    col.lerp(COL_CLIFF, smoothstep(0.18, 0.5, slope));

    // Scar basin: cold slate walls, darker floor at full depth
    col.lerp(COL_SCAR, s.scar * 0.9);
    col.lerp(COL_SCAR_FLOOR, smoothstep(0.75, 1.0, s.scar));

    // Landing mesa: clean, uniform ground around the pad
    col.lerp(COL_MESA, s.mesa * 0.8);

    colors[i * 3] = col.r;
    colors[i * 3 + 1] = col.g;
    colors[i * 3 + 2] = col.b;

    // Bare rock where it is steep (a little earlier in mottled patches),
    // partly on the ranges, and in the Scar; dust everywhere else
    rockW[i] = Math.min(
      1,
      smoothstep(0.12 + 0.12 * mottle, 0.42, slope) +
        0.4 * smoothstep(0.3, 0.7, s.mount) +
        s.scar * 0.6,
    );
  }
  geometry.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  geometry.setAttribute("aRock", new THREE.BufferAttribute(rockW, 1));

  // 3. Material: triplanar PBR textures blended by the per-vertex rock mask,
  // tinted by the biome vertex colors, plus a two-scale hash grain that breaks
  // both color banding and texture tiling. If any texture failed to load the
  // shader compiles to the pre-v8 vertex-color + grain look — the geometry,
  // noise and physics are identical either way.
  const rockC = assetManager.getTexture("rock_color");
  const rockN = assetManager.getTexture("rock_normal");
  const groundC = assetManager.getTexture("ground_color");
  const groundN = assetManager.getTexture("ground_normal");
  const hasTex = !!(rockC && rockN && groundC && groundN);

  const material = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.95,
    metalness: 0.0,
  });

  material.onBeforeCompile = (shader) => {
    if (hasTex) {
      shader.defines = { ...shader.defines, ASTRA_TRIPLANAR: "" };
      shader.uniforms.uRockC = { value: rockC };
      shader.uniforms.uRockN = { value: rockN };
      shader.uniforms.uGroundC = { value: groundC };
      shader.uniforms.uGroundN = { value: groundN };
      // ~5.5m tiles: big enough that the pattern doesn't strobe while
      // walking, small enough to show detail at boot-camera distance.
      shader.uniforms.uTexScale = { value: 0.18 };
    }

    shader.vertexShader = shader.vertexShader.replace(
      "#include <common>",
      `#include <common>
       varying vec3 vGrainPos;
       varying vec3 vWNormal;
       attribute float aRock;
       varying float vRock;`,
    );
    shader.vertexShader = shader.vertexShader.replace(
      "#include <begin_vertex>",
      `#include <begin_vertex>
       vGrainPos = (modelMatrix * vec4(position, 1.0)).xyz;
       vWNormal = normalize(mat3(modelMatrix) * normal);
       vRock = aRock;`,
    );

    shader.fragmentShader = shader.fragmentShader.replace(
      "#include <common>",
      `#include <common>
       varying vec3 vGrainPos;
       varying vec3 vWNormal;
       varying float vRock;
       #ifdef ASTRA_TRIPLANAR
       uniform sampler2D uRockC;
       uniform sampler2D uRockN;
       uniform sampler2D uGroundC;
       uniform sampler2D uGroundN;
       uniform float uTexScale;
       vec3 triW;
       vec4 triSample(sampler2D t) {
         return texture2D(t, vGrainPos.zy * uTexScale) * triW.x
              + texture2D(t, vGrainPos.xz * uTexScale) * triW.y
              + texture2D(t, vGrainPos.xy * uTexScale) * triW.z;
       }
       // A second reading of the same texture, turned and scaled, for the
       // places the noise below picks: the eye stops finding the tile grid
       vec4 triSampleTurned(sampler2D t) {
         float k = uTexScale * 0.77;
         mat2 r = mat2(0.6, -0.8, 0.8, 0.6);
         return texture2D(t, r * vGrainPos.zy * k + 0.37) * triW.x
              + texture2D(t, r * vGrainPos.xz * k + 0.61) * triW.y
              + texture2D(t, r * vGrainPos.xy * k + 0.13) * triW.z;
       }
       // ...and ~5x coarser, for ground far off where one tile is a pixel or two
       vec4 triSampleCoarse(sampler2D t) {
         float k = uTexScale * 0.2;
         return texture2D(t, vGrainPos.zy * k) * triW.x
              + texture2D(t, vGrainPos.xz * k) * triW.y
              + texture2D(t, vGrainPos.xy * k) * triW.z;
       }
       // The same textures ~4x finer: grit and pebbles underfoot
       vec4 triSampleFine(sampler2D t) {
         float k = uTexScale * 4.1;
         return texture2D(t, vGrainPos.zy * k) * triW.x
              + texture2D(t, vGrainPos.xz * k) * triW.y
              + texture2D(t, vGrainPos.xy * k) * triW.z;
       }
       #endif
       float astraHash(vec3 p) {
         return fract(sin(dot(p, vec3(12.9898, 78.233, 37.719))) * 43758.5453);
       }
       // Smooth value noise: blotches of ground tens of metres across
       float astraNoise(vec3 p) {
         vec3 i = floor(p);
         vec3 f = fract(p);
         f = f * f * (3.0 - 2.0 * f);
         float a = mix(astraHash(i), astraHash(i + vec3(1, 0, 0)), f.x);
         float b = mix(astraHash(i + vec3(0, 1, 0)), astraHash(i + vec3(1, 1, 0)), f.x);
         float c = mix(astraHash(i + vec3(0, 0, 1)), astraHash(i + vec3(1, 0, 1)), f.x);
         float d = mix(astraHash(i + vec3(0, 1, 1)), astraHash(i + vec3(1, 1, 1)), f.x);
         return mix(mix(a, b, f.y), mix(c, d, f.y), f.z);
       }`,
    );
    shader.fragmentShader = shader.fragmentShader.replace(
      "#include <color_fragment>",
      `#include <color_fragment>
       #ifdef ASTRA_TRIPLANAR
       triW = pow(abs(normalize(vWNormal)), vec3(4.0));
       triW /= (triW.x + triW.y + triW.z);
       vec3 triAlbedo = mix(triSample(uGroundC).rgb, triSample(uRockC).rgb, vRock);
       float camDist = length(vGrainPos - cameraPosition);
       // Tiling breakers: a turned second reading where the noise says,
       // and the coarse reading taking over with distance
       float turn = smoothstep(0.35, 0.65, astraNoise(vGrainPos * 0.06));
       vec3 turned = mix(triSampleTurned(uGroundC).rgb, triSampleTurned(uRockC).rgb, vRock);
       triAlbedo = mix(triAlbedo, turned, turn);
       vec3 coarse = mix(triSampleCoarse(uGroundC).rgb, triSampleCoarse(uRockC).rgb, vRock);
       triAlbedo = mix(triAlbedo, coarse, 0.65 * smoothstep(30.0, 110.0, camDist));
       // Fine layer fades in close to the camera (it would only shimmer far away)
       vec3 fine = mix(triSampleFine(uGroundC).rgb, triSampleFine(uRockC).rgb, vRock);
       float nearK = 1.0 - smoothstep(6.0, 30.0, camDist);
       triAlbedo *= mix(vec3(1.0), fine / max(dot(fine, vec3(0.333)), 0.05) * 0.5 + 0.5, 0.45 * nearK);
       // The biome palette tints the photo rather than dyeing it: keep its
       // light and dark, soften its hue so the ground reads as rock and dust
       float tintL = dot(diffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722));
       diffuseColor.rgb = mix(vec3(tintL), diffuseColor.rgb, 0.5);
       // The biome palette is deliberately dark (~0.1-0.25) because it used
       // to BE the albedo; as a tint over a ~0.45-average texture it needs
       // recentering so the lit ground lands at the same tone-mapped value.
       diffuseColor.rgb *= triAlbedo * 2.2;
       #endif
       // Two grain scales: ~35cm speckle underfoot, ~1m patching at range —
       // also breaks the texture tiling repetition at distance.
       float g1 = astraHash(floor(vGrainPos * 3.0));
       float g2 = astraHash(floor(vGrainPos * 1.1) + 31.0);
       diffuseColor.rgb *= 0.95 + 0.06 * g1 + 0.03 * g2;
       // Weathering at two sizes, ~40 m and ~12 m: lighter wind-scoured
       // patches and darker damp-looking hollows, a touch warmer or cooler
       float m1 = astraNoise(vGrainPos * 0.025 + 7.0);
       float m2 = astraNoise(vGrainPos * 0.085 + 19.0);
       float macroK = (m1 - 0.5) * 0.32 + (m2 - 0.5) * 0.14;
       diffuseColor.rgb *= 1.0 + macroK;
       diffuseColor.rgb *= mix(vec3(1.03, 0.99, 0.95), vec3(0.97, 1.0, 1.04), m1);`,
    );
    shader.fragmentShader = shader.fragmentShader.replace(
      "#include <normal_fragment_maps>",
      `#ifdef ASTRA_TRIPLANAR
       {
         // UDN-style triplanar normal blend, world space, then rotated into
         // view space (three.js lights in view space).
         vec3 tnx = triNormalSample(uRockN, uGroundN, vGrainPos.zy);
         vec3 tny = triNormalSample(uRockN, uGroundN, vGrainPos.xz);
         vec3 tnz = triNormalSample(uRockN, uGroundN, vGrainPos.xy);
         vec3 deltaW = vec3(0.0, tnx.y, tnx.x) * triW.x
                     + vec3(tny.x, 0.0, tny.y) * triW.y
                     + vec3(tnz.x, tnz.y, 0.0) * triW.z;
         // Fine relief close up
         float k4 = 4.1;
         vec3 fx = triNormalSample(uRockN, uGroundN, vGrainPos.zy * k4);
         vec3 fy = triNormalSample(uRockN, uGroundN, vGrainPos.xz * k4);
         vec3 fz = triNormalSample(uRockN, uGroundN, vGrainPos.xy * k4);
         vec3 fineW = vec3(0.0, fx.y, fx.x) * triW.x + vec3(fy.x, 0.0, fy.y) * triW.y + vec3(fz.x, fz.y, 0.0) * triW.z;
         float nearN = 1.0 - smoothstep(5.0, 25.0, length(vGrainPos - cameraPosition));
         normal = normalize(normal + mat3(viewMatrix) * (deltaW * 0.75 + fineW * 0.45 * nearN));
       }
       #else
       #include <normal_fragment_maps>
       #endif`,
    );
    // Helper used above; declared after common so it sees the uniforms.
    shader.fragmentShader = shader.fragmentShader.replace(
      "float astraHash(vec3 p) {",
      `#ifdef ASTRA_TRIPLANAR
       vec3 triNormalSample(sampler2D rockN, sampler2D groundN, vec2 uv) {
         vec3 nr = texture2D(rockN, uv * uTexScale).xyz * 2.0 - 1.0;
         vec3 ng = texture2D(groundN, uv * uTexScale).xyz * 2.0 - 1.0;
         return mix(ng, nr, vRock);
       }
       #endif
       float astraHash(vec3 p) {`,
    );
  };

  const mesh = new THREE.Mesh(geometry, material);
  mesh.position.set(position.x, position.y, position.z);
  mesh.receiveShadow = true;
  // The planet never casts: feeding 46k triangles into the shadow map every
  // frame bought almost nothing visually (the sun frustum is a 50m box around
  // the player) and cost a full extra planet render.
  mesh.castShadow = false;

  // 4. Atmosphere shell. The player walks *inside* this shell, so the fresnel
  // coefficient stays low — at 0.85 it washed the whole screen in haze.
  const atmosphereGeometry = new THREE.SphereGeometry(radius * 1.1, 48, 32);
  const atmosphereMaterial = new THREE.ShaderMaterial({
    uniforms: {
      glowColor: { value: new THREE.Color(0xb59a86) }, // the dust haze, not a cyan rim
      coefficient: { value: 0.45 },
      power: { value: 5.0 },
    },
    vertexShader: atmosphereVertexShader,
    fragmentShader: atmosphereFragmentShader,
    blending: THREE.AdditiveBlending,
    side: THREE.BackSide,
    transparent: true,
    depthWrite: false,
  });
  mesh.add(new THREE.Mesh(atmosphereGeometry, atmosphereMaterial));

  renderer.scene.add(mesh);

  // 5. Physics trimesh — built from the exact render geometry, so what you
  // see is precisely what you collide with.
  const rigidBodyDesc = RAPIER.RigidBodyDesc.fixed().setTranslation(
    position.x,
    position.y,
    position.z,
  );
  const rigidBody = physicsManager.world.createRigidBody(rigidBodyDesc);

  const vertices = new Float32Array(posAttr.array);
  const indices = new Uint32Array(geometry.getIndex()!.array);
  const colliderDesc = RAPIER.ColliderDesc.trimesh(vertices, indices);
  const collider = physicsManager.world.createCollider(colliderDesc, rigidBody);

  return world.add({
    name: "Planet",
    isPlanet: true,
    object3d: mesh,
    rigidBody,
    collider,
  });
}
