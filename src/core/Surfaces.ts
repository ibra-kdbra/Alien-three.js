import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { assetManager } from "../managers/AssetManager";

/**
 * Photo-textured surfaces for built and scattered things: basalt columns,
 * boulders, the station's deck plate. Textures are projected in world space
 * from three axes (triplanar), so any mesh can wear them without UVs —
 * instanced columns, the curved deck, displaced rocks — and the pattern
 * never stretches on a vertical face. If a texture failed to load the
 * material is the plain tinted colour, as before.
 */

export interface SurfaceOptions {
  color: string;
  normal: string;
  rough?: string;
  /** Texture repeats per metre. */
  scale: number;
  /** Multiplies the photo's colour (keep near white to show the photo). */
  tint?: THREE.ColorRepresentation;
  roughness?: number;
  metalness?: number;
  normalStrength?: number;
  /** Keep hard facets (hexagonal basalt columns). */
  flat?: boolean;
  /** 0 grey .. 1 the photo's own colour (a rusty plate made plain steel). */
  saturation?: number;
}

const cache = new Map<string, THREE.MeshStandardMaterial>();

export function surfaceMaterial(key: string, o: SurfaceOptions): THREE.MeshStandardMaterial {
  const hit = cache.get(key);
  if (hit) return hit;
  const color = assetManager.getTexture(o.color);
  const normal = assetManager.getTexture(o.normal);
  const rough = o.rough ? assetManager.getTexture(o.rough) : null;
  const mat = new THREE.MeshStandardMaterial({
    color: o.tint ?? 0xffffff,
    roughness: o.roughness ?? 0.9,
    metalness: o.metalness ?? 0,
    flatShading: o.flat ?? false,
  });
  if (color && normal) {
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uTriC = { value: color };
      shader.uniforms.uTriN = { value: normal };
      shader.uniforms.uTriR = { value: rough };
      shader.uniforms.uTriScale = { value: o.scale };
      shader.uniforms.uTriNormal = { value: o.normalStrength ?? 0.8 };
      shader.uniforms.uTriSat = { value: o.saturation ?? 1 };
      if (rough) shader.defines = { ...shader.defines, TRI_ROUGH: "" };
      shader.vertexShader = shader.vertexShader
        .replace(
          "#include <common>",
          `#include <common>
           varying vec3 vTriPos;
           varying vec3 vTriNormal;`,
        )
        .replace(
          "#include <worldpos_vertex>",
          `#include <worldpos_vertex>
           {
             mat4 triModel = modelMatrix;
             #ifdef USE_INSTANCING
               triModel = modelMatrix * instanceMatrix;
             #endif
             vTriPos = (triModel * vec4(transformed, 1.0)).xyz;
             vTriNormal = normalize(mat3(triModel) * objectNormal);
           }`,
        );
      shader.fragmentShader = shader.fragmentShader
        .replace(
          "#include <common>",
          `#include <common>
           varying vec3 vTriPos;
           varying vec3 vTriNormal;
           uniform sampler2D uTriC;
           uniform sampler2D uTriN;
           uniform sampler2D uTriR;
           uniform float uTriScale;
           uniform float uTriNormal;
           uniform float uTriSat;
           vec3 triWeights() {
             vec3 w = pow(abs(normalize(vTriNormal)), vec3(4.0));
             return w / (w.x + w.y + w.z);
           }
           vec4 triTex(sampler2D t, vec3 w) {
             return texture2D(t, vTriPos.zy * uTriScale) * w.x
                  + texture2D(t, vTriPos.xz * uTriScale) * w.y
                  + texture2D(t, vTriPos.xy * uTriScale) * w.z;
           }`,
        )
        .replace(
          "#include <map_fragment>",
          `#include <map_fragment>
           vec3 triW = triWeights();
           vec3 triC = triTex(uTriC, triW).rgb;
           triC = mix(vec3(dot(triC, vec3(0.299, 0.587, 0.114))), triC, uTriSat);
           diffuseColor.rgb *= triC;`,
        )
        .replace(
          "#include <roughnessmap_fragment>",
          `#include <roughnessmap_fragment>
           #ifdef TRI_ROUGH
             roughnessFactor *= 0.4 + triTex(uTriR, triW).g * 1.2;
           #endif`,
        )
        .replace(
          "#include <normal_fragment_maps>",
          `#include <normal_fragment_maps>
           {
             vec3 nx = texture2D(uTriN, vTriPos.zy * uTriScale).xyz * 2.0 - 1.0;
             vec3 ny = texture2D(uTriN, vTriPos.xz * uTriScale).xyz * 2.0 - 1.0;
             vec3 nz = texture2D(uTriN, vTriPos.xy * uTriScale).xyz * 2.0 - 1.0;
             vec3 dW = vec3(0.0, nx.y, nx.x) * triW.x + vec3(ny.x, 0.0, ny.y) * triW.y + vec3(nz.x, nz.y, 0.0) * triW.z;
             normal = normalize(normal + mat3(viewMatrix) * dW * uTriNormal);
           }`,
        );
    };
    mat.customProgramCacheKey = () => `surface-${key}`;
  }
  cache.set(key, mat);
  return mat;
}

/** Dark weathered basalt: columns, ledges, boulders. */
export function basaltMaterial(): THREE.MeshStandardMaterial {
  return surfaceMaterial("basalt", {
    color: "basalt_color",
    normal: "basalt_normal",
    scale: 0.35,
    tint: 0xb8b4bc,
    roughness: 0.88,
    normalStrength: 1.0,
    flat: true,
  });
}

/** Lighter weathered rock for scattered boulders on the plains. */
export function boulderMaterial(): THREE.MeshStandardMaterial {
  return surfaceMaterial("boulder", {
    color: "rock_color",
    normal: "rock_normal",
    scale: 0.4,
    tint: 0xa89a92,
    roughness: 0.92,
    normalStrength: 1.1,
  });
}

/** The landing pad's deck: the same plate, plain grey steel, bigger tread. */
export function padDeckMaterial(): THREE.MeshStandardMaterial {
  return surfaceMaterial("pad-deck", {
    color: "metal_color",
    normal: "metal_normal",
    rough: "metal_rough",
    scale: 0.75,
    tint: 0xa9adb2,
    saturation: 0.22,
    roughness: 0.62,
    metalness: 0.7,
    normalStrength: 0.75,
  });
}

/** Worn diamond plate: the station deck. */
export function deckMaterial(): THREE.MeshStandardMaterial {
  return surfaceMaterial("deck", {
    color: "metal_color",
    normal: "metal_normal",
    rough: "metal_rough",
    scale: 0.9,
    tint: 0x9aa0a6,
    roughness: 0.55,
    metalness: 0.75,
    normalStrength: 0.9,
  });
}

/**
 * Crystal: glassy and faceted, lit mostly by what it reflects, with a dim
 * inner glow. Flat shading keeps the facets; low roughness and clearcoat
 * make each facet catch the sky differently, which is what reads as real
 * mineral rather than painted plastic.
 */
export function crystalMaterial(
  key: string,
  body: THREE.ColorRepresentation,
  glow: THREE.ColorRepresentation,
  glowIntensity = 0.3,
): THREE.MeshPhysicalMaterial {
  const hit = crystalCache.get(key);
  if (hit) return hit;
  const mat = new THREE.MeshPhysicalMaterial({
    color: body,
    emissive: glow,
    emissiveIntensity: glowIntensity,
    roughness: 0.12,
    metalness: 0.0,
    clearcoat: 0.9,
    clearcoatRoughness: 0.06,
    ior: 1.55,
    specularIntensity: 1.0,
    // A uniform dusty sky reflected on every facet washes crystal out to
    // flat lavender: keep reflections to glints and let the inner light read
    envMapIntensity: 0.3,
    flatShading: true,
  });
  // Light inside the crystal: brightest at the root where it grows from the
  // ground, fading toward the tip, and a rim where you look through it at a
  // grazing angle. Reads as translucent mineral, not painted plastic.
  const glowColor = new THREE.Color(glow);
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uRim = { value: glowColor };
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nvarying float vCrystalH;\nvarying vec3 vCrystalN;\nvarying vec3 vCrystalP;")
      .replace(
        "#include <begin_vertex>",
        "#include <begin_vertex>\nvCrystalH = clamp(position.y, 0.0, 1.0);\nvCrystalN = normal;\nvCrystalP = position;",
      );
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nvarying float vCrystalH;\nvarying vec3 vCrystalN;\nvarying vec3 vCrystalP;\nuniform vec3 uRim;")
      .replace(
        "#include <color_fragment>",
        `#include <color_fragment>
         // Every facet catches the light its own way (no two read the same)
         float facet = fract(sin(dot(floor(normalize(vCrystalN) * 3.0 + 0.5), vec3(12.9898, 78.233, 37.719))) * 43758.5453);
         // Growth bands through the body and a cloudy inclusion here and there
         float band = 0.5 + 0.5 * sin(vCrystalH * 41.0 + vCrystalP.x * 13.0 + vCrystalP.z * 7.0);
         float cloud = smoothstep(0.55, 0.95, sin(vCrystalP.x * 9.0 + vCrystalH * 5.0) * sin(vCrystalP.z * 11.0 - vCrystalH * 3.0) + 0.5);
         diffuseColor.rgb *= mix(0.3, 1.15, vCrystalH) * (0.7 + 0.6 * facet) * (0.96 + 0.06 * band);
         // Milky at the tip, as quartz is
         diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.62, 0.56, 0.7), smoothstep(0.75, 1.0, vCrystalH) * 0.25 + cloud * 0.06);`,
      )
      .replace(
        "#include <emissivemap_fragment>",
        `#include <emissivemap_fragment>
         totalEmissiveRadiance *= mix(1.8, 0.3, vCrystalH) * (0.95 + 0.1 * band);`,
      )
      .replace(
        "#include <opaque_fragment>",
        `float crystalRim = pow(1.0 - clamp(abs(dot(normalize(normal), normalize(vViewPosition))), 0.0, 1.0), 3.0);
         outgoingLight += uRim * crystalRim * 0.22;
         #include <opaque_fragment>`,
      );
  };
  mat.customProgramCacheKey = () => `crystal-${key}`;
  crystalCache.set(key, mat);
  return mat;
}
const crystalCache = new Map<string, THREE.MeshPhysicalMaterial>();

/** A boulder: a sphere pushed about by noise and flattened, smooth-shaded. */
export function boulderGeometry(seed: number, detail = 3): THREE.BufferGeometry {
  const geo = new THREE.IcosahedronGeometry(1, detail);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const v = new THREE.Vector3();
  const n = (x: number, y: number, z: number) =>
    Math.sin(x * 1.7 + seed) * Math.cos(y * 2.3 + seed * 1.3) * Math.sin(z * 1.9 + seed * 0.7) +
    0.5 * Math.sin(x * 4.1 + seed * 2.1) * Math.sin(y * 3.7) * Math.cos(z * 4.3 + seed) +
    0.25 * Math.sin(x * 9.0 + y * 7.0 + z * 8.0 + seed * 3.0);
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    const k = 1 + 0.28 * n(v.x, v.y, v.z);
    v.multiplyScalar(k);
    v.y *= 0.62; // boulders settle: wider than tall
    if (v.y < -0.25) v.y = -0.25 + (v.y + 0.25) * 0.3; // a flatter underside, bedded in
    pos.setXYZ(i, v.x, v.y, v.z);
  }
  geo.computeVertexNormals();
  return geo;
}

/**
 * A quartz-like crystal: a hexagonal prism with a pointed six-faced tip,
 * base at y=0, height 1, radius ~0.5 (scale per instance). A cone was the
 * cartoon version of a crystal; this is the shape minerals grow in.
 */
export function crystalGeometry(): THREE.BufferGeometry {
  if (quartz) return quartz;
  const prism = new THREE.CylinderGeometry(0.5, 0.56, 0.72, 6, 1, true);
  prism.translate(0, 0.36, 0);
  const tip = new THREE.ConeGeometry(0.5, 0.28, 6, 1, true);
  tip.translate(0, 0.72 + 0.14, 0);
  const merged = mergeGeometries([prism.toNonIndexed(), tip.toNonIndexed()]);
  merged.computeVertexNormals();
  quartz = merged;
  return merged;
}
let quartz: THREE.BufferGeometry | null = null;

/**
 * Per-instance colour variation around a hue (0–1), so a cluster isn't one
 * colour: a little hue drift, some saturation, and brightness spread.
 */
export function varyInstances(mesh: THREE.InstancedMesh, hue: number, spread = 0.3) {
  const c = new THREE.Color();
  for (let i = 0; i < mesh.count; i++) {
    c.setHSL(
      (hue + (Math.random() - 0.5) * 0.08 + 1) % 1,
      0.15 + Math.random() * 0.25,
      0.85 - Math.random() * spread * 0.5,
    );
    mesh.setColorAt(i, c);
  }
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
}
