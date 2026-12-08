import * as THREE from "three";
import { renderer } from "./Renderer";
import { engine } from "./Engine";
import { prewarmBodies } from "../ecs/systems/CreatureSystem";
import { queries } from "../ecs/World";

/**
 * Compile every shader the run will need before it starts.
 *
 * WebGL compiles a program the first time a material is drawn, and on
 * Windows (ANGLE → D3D) that is tens to hundreds of milliseconds on the
 * main thread: the first creature wave, the first shot, the first death
 * shatter each froze the game for a moment, right when the player needed
 * it most. Here everything is shown once, compiled in parallel where the
 * driver allows it (KHR_parallel_shader_compile), and hidden again while
 * the title screen is up.
 */
const looks: THREE.Material[] = [];

export async function prewarmShaders(): Promise<void> {
  const extra = new THREE.Group();
  extra.name = "Prewarm";
  for (const body of prewarmBodies()) extra.add(body);

  // Look-alikes of the effects that build their materials lazily: same
  // material type and flags compile to the same program
  const g = new THREE.SphereGeometry(0.2, 6, 4);
  const additive = { transparent: true, blending: THREE.AdditiveBlending, depthWrite: false };
  // (Kept alive: disposing a material releases its program, which would
  // undo the point of compiling it.)
  looks.push(
    new THREE.MeshBasicMaterial({ ...additive, fog: false }), // beam, bolts
    new THREE.MeshBasicMaterial({ ...additive, fog: false, side: THREE.DoubleSide }), // rings
    new THREE.MeshBasicMaterial({ ...additive }), // tether line, halos
    new THREE.MeshBasicMaterial({ transparent: true, wireframe: true, side: THREE.DoubleSide }), // sonar
    new THREE.MeshStandardMaterial({ emissive: 0x33ddff, emissiveIntensity: 2, roughness: 0.15 }), // O₂ shards
  );
  for (const m of looks) extra.add(new THREE.Mesh(g, m));

  // At the player: inside the sun's shadow frustum, so the shadow pass
  // compiles its depth variants for every caster too
  const at = queries.player.first?.object3d?.position;
  if (at) extra.position.copy(at);
  extra.traverse((o) => {
    o.frustumCulled = false;
    if (o instanceof THREE.Mesh) o.castShadow = true;
  });
  renderer.scene.add(extra);

  // Hidden things (shields, beams, markers) compile too
  const hidden: THREE.Object3D[] = [];
  renderer.scene.traverse((o) => {
    if (!o.visible) {
      hidden.push(o);
      o.visible = true;
    }
  });
  engine.holdRender = true;
  const target = new THREE.WebGLRenderTarget(64, 64);
  try {
    await renderer.renderer.compileAsync(renderer.scene, renderer.camera);
    // compileAsync skips the shadow pass: draw one frame off screen
    const r = renderer.renderer;
    const prev = r.getRenderTarget();
    r.setRenderTarget(target);
    r.render(renderer.scene, renderer.camera);
    r.setRenderTarget(prev);
  } catch {
    /* a failed prewarm only means the old first-use hitch */
  } finally {
    for (const o of hidden) o.visible = false;
    renderer.scene.remove(extra);
    engine.holdRender = false;
    target.dispose();
  }
}
