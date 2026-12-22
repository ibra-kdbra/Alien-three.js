import * as THREE from "three";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import { ShaderPass } from "three/addons/postprocessing/ShaderPass.js";
import { FXAAShader } from "three/addons/shaders/FXAAShader.js";
import { GTAOPass } from "three/addons/postprocessing/GTAOPass.js";
import { FinalPass } from "./FinalPass";
import { queries } from "../ecs/World";

export type QualityPreset = "low" | "medium" | "high";

// Point lights that are off or out of range cost nothing: the light
// equation used to run for every lit pixel even at intensity 0 (the visor
// light, the muzzle flash, the relay light and two thrusters are mostly off)
{
  const chunk = THREE.ShaderChunk.lights_fragment_begin;
  const loop = chunk.indexOf("NUM_POINT_LIGHTS; i ++");
  const call = loop >= 0 ? chunk.indexOf("RE_Direct(", loop) : -1;
  if (call >= 0) {
    (THREE.ShaderChunk as Record<string, string>).lights_fragment_begin =
      chunk.slice(0, call) + "if ( directLight.visible ) " + chunk.slice(call);
  }
}

export class Renderer {
  public renderer: THREE.WebGLRenderer;
  public scene: THREE.Scene;
  public camera: THREE.PerspectiveCamera;
  public composer: EffectComposer;

  constructor() {
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color("#0a0a12");

    // Fog is owned by main.ts (matched to the sky horizon color there).

    this.camera = new THREE.PerspectiveCamera(
      72, // matches CAMERA_DEFAULTS.fov so the first frames don't pop
      window.innerWidth / window.innerHeight,
      0.1,
      5000,
    );
    this.camera.position.set(0, 5, 10);
    this.camera.lookAt(0, 0, 0);

    const appElement = document.querySelector("#app");
    if (!appElement) {
      throw new Error("Could not find #app element.");
    }

    // Create the canvas element
    const canvas = document.createElement("canvas");
    appElement.appendChild(canvas);

    // No MSAA: every frame goes through the EffectComposer's render targets,
    // so the canvas multisample buffer costs memory/fill and is never seen —
    // FXAA in the composer chain does the edge smoothing instead.
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: false,
      powerPreference: "high-performance",
    });

    // Count the whole frame (shadows, scene, every post pass): by default
    // each pass's render() resets the counters, which left only the last
    // full-screen quad (1 call, 1 triangle) for the perf probe to read
    this.renderer.info.autoReset = false;

    this.renderer.setSize(window.innerWidth, window.innerHeight);
    // The tier sets the real ratio (see setQuality); 1.0 until then
    this.renderer.setPixelRatio(1);

    // Shadows stay on in every quality tier: switching them off and on
    // recompiles every lit shader, which froze the game mid-run when the
    // auto-detect stepped down. (PCFSoft is deprecated in r182: same cost.)
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;

    // Tone mapping for HDR-like visuals
    // AgX: photographic highlight roll-off (ACES pushed saturated hues to
    // neon and is a large part of why the world read as cartoonish)
    this.renderer.toneMapping = THREE.AgXToneMapping;
    this.renderer.toneMappingExposure = 1.3;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;

    // Post-Processing Pipeline
    this.composer = new EffectComposer(this.renderer);

    const renderPass = new RenderPass(this.scene, this.camera);
    this.composer.addPass(renderPass);

    // Ambient occlusion: contact shadow where things meet the ground and
    // each other. The single biggest step from "objects placed on a
    // surface" to "objects sitting in a world". High quality only.
    this.aoPass = new GTAOPass(this.scene, this.camera, window.innerWidth, window.innerHeight);
    this.aoPass.updateGtaoMaterial({ radius: 1.2, distanceExponent: 1.5, thickness: 2.0, scale: 1.0, samples: 12 });
    this.aoPass.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 6, rings: 2, samples: 12 });
    this.aoPass.blendIntensity = 0.85;
    // The pass draws the scene's normals and depth to find creases; a glow
    // sprite or see-through crystal drawn there turns into a dark square.
    // Leave out everything that doesn't write depth, as it does points and lines.
    const ao = this.aoPass as unknown as { _overrideVisibility: () => void; _visibilityCache: THREE.Object3D[] };
    ao._overrideVisibility = () => {
      this.scene.traverse((o) => {
        if (!o.visible) return;
        const m = (o as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined;
        const seeThrough = !!m && !Array.isArray(m) && m.transparent && !m.depthWrite;
        const x = o as THREE.Object3D & { isPoints?: boolean; isLine?: boolean; isLine2?: boolean; isSprite?: boolean };
        if (x.isPoints || x.isLine || x.isLine2 || x.isSprite || seeThrough) {
          o.visible = false;
          ao._visibilityCache.push(o);
        }
      });
    };
    this.composer.addPass(this.aoPass);

    // Bloom — downscaled to 1/4 resolution for low-end graphics efficiency
    this.bloomPass = new UnrealBloomPass(
      new THREE.Vector2(window.innerWidth / 4, window.innerHeight / 4),
      0.32, // strength: glow, not haze
      0.5,  // radius
      0.95, // threshold — only real light sources (emissives, the sun) bloom
    );
    this.composer.addPass(this.bloomPass);
    // The composer hands every pass the full size; the bloom's mip chain is
    // meant to start at a quarter of it (it was starting at a half)
    const bloomSize = this.bloomPass.setSize.bind(this.bloomPass);
    this.bloomPass.setSize = (w: number, h: number) => bloomSize(Math.max(1, w / 2), Math.max(1, h / 2));

    // Tone mapping, grade and the O₂ warning in one pass, then FXAA on the
    // display-space image (where it is meant to run)
    this.finalPass = new FinalPass();
    this.composer.addPass(this.finalPass);

    const fxaaPass = new ShaderPass(FXAAShader);
    this.fxaaPass = fxaaPass;
    this.composer.addPass(fxaaPass);

    window.addEventListener("resize", this.onResize.bind(this));

    // The player's saved tier, or medium: the auto-detect in main.ts only
    // steps down from there, and only when nothing is stored
    let stored: QualityPreset | null = null;
    try {
      const v = localStorage.getItem("astra.quality");
      if (v === "low" || v === "medium" || v === "high") stored = v;
    } catch {
      /* private browsing */
    }
    this.aoPass.enabled = false;
    // Defer: the sun light doesn't exist yet during construction
    setTimeout(() => this.setQuality(stored ?? "medium", !!stored), 0);
  }

  private bloomPass: UnrealBloomPass;
  private aoPass: GTAOPass;
  private finalPass: FinalPass;
  private fxaaPass: ShaderPass;
  public performanceMode = false; // true when quality === "low" (legacy flag)
  public quality: QualityPreset = "medium";
  private elapsed = 0;

  /**
   * Quality tiers. None of them changes a shader (shadows stay on, the
   * light count is fixed), so switching mid-run never stalls on a
   * recompile; they trade resolution and the full-screen passes:
   *   high:   DPR ≤1.5, ambient occlusion, bloom, 2048² shadows
   *   medium: DPR ≤1.0, bloom, 1024² shadows (the default)
   *   low:    render at 75% resolution, no bloom, 1024² shadows
   */
  public setQuality(preset: QualityPreset, persist = true) {
    this.quality = preset;
    this.performanceMode = preset === "low";

    const dpr = preset === "high" ? Math.min(window.devicePixelRatio, 1.5) : preset === "medium" ? 1.0 : 0.75;
    this.renderer.setPixelRatio(dpr);
    this.composer.setPixelRatio(dpr);
    this.onResize();

    if (this.bloomPass) this.bloomPass.enabled = preset !== "low";
    if (this.aoPass) this.aoPass.enabled = preset === "high";

    const sunLight = this.scene.getObjectByName("SunLight");
    if (sunLight instanceof THREE.DirectionalLight) {
      const size = preset === "high" ? 2048 : 1024;
      if (sunLight.shadow.mapSize.x !== size) {
        sunLight.shadow.mapSize.set(size, size);
        sunLight.shadow.map?.dispose();
        sunLight.shadow.map = null;
      }
    }
    if (persist) {
      try {
        localStorage.setItem("astra.quality", preset);
      } catch {
        /* private browsing */
      }
    }
    console.log(`Quality: ${preset.toUpperCase()}`);
  }

  /** Legacy toggle kept for the HUD button pathway. */
  public setPerformanceMode(enabled: boolean) {
    this.setQuality(enabled ? "low" : "high");
  }

  private onResize() {
    this.camera.aspect = window.innerWidth / window.innerHeight;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.composer.setSize(window.innerWidth, window.innerHeight);
    this.aoPass?.setSize(window.innerWidth, window.innerHeight);

    const pixelRatio = this.renderer.getPixelRatio();
    this.fxaaPass.material.uniforms["resolution"].value.x =
      1 / (window.innerWidth * pixelRatio);
    this.fxaaPass.material.uniforms["resolution"].value.y =
      1 / (window.innerHeight * pixelRatio);
  }

  public render(delta?: number) {
    if (delta) {
      this.elapsed += delta;
    }

    // Low oxygen: a chromatic split and a red heartbeat at the edges
    const f = this.finalPass.uniforms;
    f.uTime.value = this.elapsed;
    const pc = queries.player.entities[0]?.playerControl;
    const o2 = pc ? pc.oxygen / pc.maxOxygen : 1;
    if (o2 < 0.3) {
      const intensity = 1.0 - o2 / 0.3; // 0 at 30%, 1 at 0%
      const pulse = 0.5 + Math.sin(this.elapsed * 10.0) * 0.5;
      f.uOffset.value = intensity * 0.006 * pulse;
      f.uWarn.value = intensity;
    } else {
      f.uOffset.value = 0;
      f.uWarn.value = 0;
    }

    this.renderer.info.reset();
    this.composer.render();
  }
}

export const renderer = new Renderer();
