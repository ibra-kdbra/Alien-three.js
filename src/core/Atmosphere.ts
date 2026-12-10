import * as THREE from "three";
import { renderer } from "./Renderer";
import { SUN_DIRECTION } from "./Sun";
import { wind, windGusting } from "../ecs/systems/WindSystem";

/**
 * The air between the player and everything else. One "daylight" value,
 * from the sun's height above the player's own horizon, drives the sky
 * shader, the fog colour and density, the sun and sky lights and the
 * strength of the environment lighting, so they always agree: the haze on
 * the terrain is the haze on the horizon, and the night side is night.
 * Storms (set by the mission director) blend over all of it.
 */

/** Haze at the horizon by day and by night (linear, as the sky shader). */
const HAZE_DAY = new THREE.Color().setRGB(0.4, 0.255, 0.155); // the sky's horizon
const HAZE_NIGHT = new THREE.Color().setRGB(0.02, 0.025, 0.035);
const STORM = new THREE.Color().setRGB(0.17, 0.095, 0.055); // a dust storm is ochre, not a rain cloud
const FOG_CLEAR = 0.0032;
const FOG_STORM = 0.012;

const SUN_DAY = new THREE.Color(0xfff1e0);
const SUN_LOW = new THREE.Color(0xffb27a);
const SKY_DAY = new THREE.Color(0xa07a5e); // dust-coloured: thin dusty air scatters the ground's colour
const SKY_NIGHT = new THREE.Color(0x4a5e80); // starlight and the gas giant: cool, and enough to read by

export const atmosphere = {
  /** 0 night, 1 full day, at the player. */
  day: 1,
  /** 0–1 storm, set by the mission director. */
  storm: 0,
};

let sky: THREE.ShaderMaterial | null = null;
let sun: THREE.DirectionalLight | null = null;
let hemi: THREE.HemisphereLight | null = null;
const _up = new THREE.Vector3(0, 1, 0);

export function initAtmosphere(skyMaterial: THREE.ShaderMaterial, hemiLight: THREE.HemisphereLight) {
  sky = skyMaterial;
  hemi = hemiLight;
  sky.uniforms.uUp = { value: new THREE.Vector3(0, 1, 0) };
  sky.uniforms.uSunDir = { value: SUN_DIRECTION.clone() };
  sky.uniforms.uStorm = { value: 0 };
  sky.uniforms.uStormColor = { value: STORM.clone() };
}

/** Point the sky at a position (boot, before the environment capture). */
export function setSkyUp(at: THREE.Vector3) {
  if (sky) sky.uniforms.uUp.value.copy(at).normalize();
}

function smoothstep(a: number, b: number, x: number) {
  const t = THREE.MathUtils.clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
}

/** Render tick: follow the player around the planet. */
export function updateAtmosphere(playerPos: THREE.Vector3) {
  _up.copy(playerPos).normalize();
  const sunElev = SUN_DIRECTION.dot(_up);
  const day = smoothstep(-0.16, 0.22, sunElev);
  atmosphere.day = day;
  // A gust from the Heart closes the haze in like a storm, briefly
  const storm = Math.max(atmosphere.storm, windGusting() || wind.strength > 0 ? wind.strength * 0.7 : 0);

  if (sky) {
    sky.uniforms.uUp.value.copy(_up);
    sky.uniforms.uStorm.value = storm * 0.85;
  }

  const fog = renderer.scene.fog as THREE.FogExp2 | null;
  if (fog) {
    fog.color.copy(HAZE_NIGHT).lerp(HAZE_DAY, day).lerp(STORM, storm);
    fog.density = THREE.MathUtils.lerp(FOG_CLEAR, FOG_STORM, storm);
  }

  // The sun only lights what it is above; low, it reddens; storms dim it
  sun ??= renderer.scene.getObjectByName("SunLight") as THREE.DirectionalLight | null;
  if (sun) {
    sun.intensity = 4.2 * smoothstep(-0.05, 0.12, sunElev) * (1 - 0.65 * storm);
    sun.color.copy(SUN_LOW).lerp(SUN_DAY, smoothstep(0.05, 0.4, sunElev));
  }
  if (hemi) {
    // Sky light comes from the local sky: a hemisphere light's "up" is its
    // position, which sat at world +Y, so away from the north pole flat
    // ground got half its light from the ground colour, and on the far
    // side of the planet the sky lit things from underneath
    hemi.position.copy(_up);
    hemi.color.copy(SKY_NIGHT).lerp(SKY_DAY, day);
    hemi.intensity = THREE.MathUtils.lerp(3.0, 0.3, day) * (1 - 0.3 * storm);
  }
  // The sky was captured by day: at night its reflection is a maroon cast,
  // so the night leans on the cool sky light instead
  renderer.scene.environmentIntensity = THREE.MathUtils.lerp(0.06, 0.45, day) * (1 - 0.4 * storm);
  // Eyes adjust: the night side is exposed up so it reads as night, not as
  // a black screen (its median brightness was 2% of white)
  renderer.renderer.toneMappingExposure = THREE.MathUtils.lerp(2.0, 1.45, day);
}
