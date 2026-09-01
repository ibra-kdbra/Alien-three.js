import * as THREE from "three";
import { renderer } from "./Renderer";

/**
 * Image-based lighting captured from the game's own procedural skybox.
 *
 * The scene has ~30 MeshStandardMaterials with real metalness (visor 0.9,
 * dropship hull 0.7, beacon crystal 0.8) and, without an environment map,
 * metals only catch the two directional lights — they read as black cutouts.
 * Instead of shipping an HDRI, the skybox shader is rendered once into a
 * small cube target and PMREM-convolved: reflections are the actual sky
 * (nebula bands, gas giant, starfield), at zero asset cost.
 *
 * Runs once at boot, before the intro. 128px per face is plenty — PMREM's
 * roughness convolution blurs away anything finer. Failure (headless
 * software GL, ancient drivers) is non-fatal: materials keep the flat
 * analytic-light look the game shipped with before v8.
 */
export function initIBL(): void {
  try {
    const sky = renderer.scene.getObjectByName("Skybox") as THREE.Mesh | null;
    if (!sky) return;

    const cubeRT = new THREE.WebGLCubeRenderTarget(128, {
      type: THREE.HalfFloatType,
      generateMipmaps: false,
    });
    const cubeCam = new THREE.CubeCamera(1, 5000, cubeRT);

    // Render the skybox alone so no world geometry bakes into reflections.
    const skyScene = new THREE.Scene();
    const skyClone = new THREE.Mesh(sky.geometry, sky.material);
    skyScene.add(skyClone);
    cubeCam.update(renderer.renderer, skyScene);

    const pmrem = new THREE.PMREMGenerator(renderer.renderer);
    const envRT = pmrem.fromCubemap(cubeRT.texture);
    renderer.scene.environment = envRT.texture;
    renderer.scene.environmentIntensity = 0.55;

    pmrem.dispose();
    cubeRT.dispose();
  } catch (err) {
    console.warn("[ibl] sky capture failed — flat lighting fallback", err);
  }
}
