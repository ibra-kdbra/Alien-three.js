import * as THREE from "three";
import { audioManager, SPACE_OPEN, SPACE_DEEP } from "../managers/AudioManager";
import { pitDepthAt } from "../ecs/factories/PlanetFactory";
import { updateAmbience } from "../ecs/systems/AmbienceSystem";
import { updateAtmosphere } from "./Atmosphere";
import { Time } from "../utils/Time";
import { renderer } from "./Renderer";
import { physicsManager } from "../managers/PhysicsManager";
import { capturePhysicsSnapshot, updatePhysicsSystem } from "../ecs/systems/PhysicsSystem";
import {
  pollCharacterInput,
  updateCharacterSystem,
  updateCharacterVisuals,
} from "../ecs/systems/CharacterSystem";
import { updateCameraSystem } from "../ecs/systems/CameraSystem";
import { updateScannerSystem, updateScannerVisuals } from "../ecs/systems/ScannerSystem";
import { updateWaypointSystem } from "../ecs/systems/WaypointSystem";
import { updateBeaconSystem } from "../ecs/systems/BeaconSystem";
import { updateOxygenSystem } from "../ecs/systems/OxygenSystem";
import { updatePickupSystem, updatePickupVisuals } from "../ecs/systems/PickupSystem";
import { updateHazardVisuals } from "../ecs/factories/HazardFactory";
import { updateParticleSystem } from "../ecs/systems/ParticleSystem";
import { updateDropshipSystem } from "../ecs/systems/DropshipSystem";
import { updateCreatureSystem } from "../ecs/systems/CreatureSystem";
import { updateWaveDirector } from "../ecs/systems/WaveDirector";
import { updateDebrisSystem } from "../ecs/systems/DebrisSystem";
import { updatePropSystem } from "../ecs/systems/PropSystem";
import { updateWeaponSystem, updateWeaponVisuals } from "../ecs/systems/WeaponSystem";
import { updateMissionSystem } from "../managers/MissionManager";
import { updateTetherSystem, updateTetherVisuals } from "../ecs/systems/TetherSystem";
import { updateWindSystem, wind, windFeltAt } from "../ecs/systems/WindSystem";
import { updateSiteVisuals } from "../ecs/factories/SiteFactory";
import { updateLandingSiteVisuals } from "../ecs/factories/DropshipFactory";
import { updateGroundClutter } from "../ecs/factories/GroundClutter";
import { updateFootprints } from "../ecs/systems/FootprintSystem";
import { missionState } from "../managers/MissionManager";
import { inputManager } from "../managers/InputManager";
import { isSimPaused } from "./Pause";
import { simDelta } from "./TimeScale";
import { endTick as endOxygenTick } from "./OxygenTelemetry";
import { debugManager } from "../managers/DebugManager";
import { updateSun } from "./Sun";
import { queries } from "../ecs/World";

/** Where the ears are, for the space they hear. */
const _ear = new THREE.Vector3();

/**
 * Main loop: fixed-timestep simulation with render interpolation.
 *
 *   render frame ─┬─ poll edge-triggered input
 *                 ├─ 0..N fixed ticks (character → gameplay → physics step → snapshot)
 *                 └─ render update (interpolate transforms → camera → visuals → draw)
 *
 * Gameplay and physics always advance in exact 1/60s increments, so the game
 * plays identically at 30, 60 or 240 FPS; the render pass blends between the
 * last two physics states so motion still looks perfectly smooth.
 */
export class Engine {
  private time: Time;
  private isRunning: boolean = false;

  private static readonly FIXED_DT = 1 / 60;
  private static readonly MAX_ACCUMULATED = 0.25; // avoid spiral-of-death after tab stalls
  private accumulator = 0;
  private fixedElapsed = 0;

  private skybox: THREE.Mesh | null = null;

  /** Skip drawing (the shader prewarm holds the frame while it compiles). */
  public holdRender = false;
  /** Frames drawn since the simulation was paused. */
  private pausedFrames = 0;

  // Rolling frame-time stats for the perf probe (window.__astra.getPerf()).
  public frameMs = 0;
  public frameMsMax = 0;
  public frames = 0; // total render frames (test scripts sync on this)
  private frameMsWindow = 0;
  private frameCount = 0;

  constructor() {
    this.time = new Time();
  }

  public async init() {
    await physicsManager.init();
    this.start();
  }

  public start() {
    if (this.isRunning) return;
    this.isRunning = true;
    this.time.current = performance.now();
    this.loop();
  }

  public stop() {
    this.isRunning = false;
  }

  private fixedUpdate(dt: number) {
    this.fixedElapsed += dt;

    // 1. Character movement (kinematic controller, spherical gravity)
    updateWindSystem(dt);
    updateTetherSystem(dt); // a pull overrides the controller this tick
    updateCharacterSystem(dt);

    // 2. Gameplay systems
    updateScannerSystem(dt);
    updateBeaconSystem(dt, this.fixedElapsed);
    updateOxygenSystem(dt);
    updatePickupSystem(dt);
    updateDropshipSystem(dt, this.fixedElapsed);
    updateWaveDirector(dt);
    updateCreatureSystem(dt, this.fixedElapsed);
    updateWeaponSystem(dt);
    updateMissionSystem(dt);
    updateDebrisSystem(dt);
    updatePropSystem(dt);
    endOxygenTick(dt);

    // 3. Physics step + transform snapshot for render interpolation
    physicsManager.stepOnce();
    capturePhysicsSnapshot();
  }

  private renderUpdate(delta: number, alpha: number, elapsed: number) {
    // 1. Blend physics transforms into the scene graph
    updatePhysicsSystem(alpha);

    // 2. Camera rig (uses the interpolated player position)
    updateCameraSystem(delta);
    // The ears ride with the camera: world sounds pan by where they are
    const m = renderer.camera.matrixWorld.elements;
    audioManager.setListener(m[12], m[13], m[14], m[0], m[1], m[2]);
    // ...and hear the space they are in: a pit's walls ring
    _ear.set(m[12], m[13], m[14]);
    audioManager.setSpace(THREE.MathUtils.lerp(SPACE_OPEN, SPACE_DEEP, pitDepthAt(_ear)));
    // ...and, where the Heart breathes, its wind
    if (wind.enabled) {
      const me = queries.player.first?.object3d?.position;
      if (me) audioManager.setBreath(windFeltAt(me), wind.strength, wind.phase);
    }
    // ...and what kind of place it is
    updateAmbience(delta);

    // 3. Visual-only systems
    updateCharacterVisuals(delta);
    updateScannerVisuals();
    updateWaypointSystem();
    updateHazardVisuals(delta, elapsed);
    updatePickupVisuals(delta, elapsed, alpha);
    updateWeaponVisuals(delta);
    updateTetherVisuals(delta);
    updateSiteVisuals(elapsed);
    updateLandingSiteVisuals(elapsed, missionState.extractionOpen);
    updateGroundClutter();
    updateFootprints(delta);
    updateParticleSystem(delta, elapsed);

    // 4. Player-following sun shadows
    const player = queries.player.first;
    if (player?.object3d) {
      updateSun(player.object3d.position);
      updateAtmosphere(player.object3d.position);
    }

    // 5. Skybox time uniform
    if (!this.skybox) {
      const found = renderer.scene.getObjectByName("Skybox");
      if (found instanceof THREE.Mesh) this.skybox = found;
    }
    if (this.skybox && this.skybox.material instanceof THREE.ShaderMaterial) {
      this.skybox.material.uniforms.uTime.value = elapsed;
    }

    debugManager.update();
    // Paused, the world is a still: draw it a few times a second (a
    // setting changed behind the menu still shows) instead of every frame
    const still = isSimPaused();
    this.pausedFrames = still ? this.pausedFrames + 1 : 0;
    if (!this.holdRender && (!still || this.pausedFrames % 8 === 1)) renderer.render(delta);
  }

  private loop = () => {
    if (!this.isRunning) return;

    const frameStart = performance.now();
    this.time.update();
    const delta = this.time.delta;
    const elapsed = this.time.elapsed;

    // Edge-triggered input is sampled per render frame so taps between
    // physics ticks are never dropped. Gamepads are poll-only APIs.
    inputManager.pollGamepad();
    pollCharacterInput();

    // Real pause: the pause menu (and the deploy screen after a retry)
    // freezes the simulation — O₂, creatures, countdowns — while the render
    // loop keeps drawing the frozen world.
    if (isSimPaused()) {
      this.accumulator = 0;
    } else {
      // Hit-stop and slow motion scale what the world gets, not the frame
      this.accumulator = Math.min(this.accumulator + simDelta(delta), Engine.MAX_ACCUMULATED);
      while (this.accumulator >= Engine.FIXED_DT) {
        this.fixedUpdate(Engine.FIXED_DT);
        this.accumulator -= Engine.FIXED_DT;
      }
    }

    const alpha = this.accumulator / Engine.FIXED_DT;
    this.renderUpdate(delta, alpha, elapsed);
    this.frames++;

    inputManager.resetMouseDelta();

    // Average main-thread cost over 30-frame windows (CPU + submitted GPU work;
    // actual GPU time is not observable from JS, but this tracks regressions).
    const cost = performance.now() - frameStart;
    this.frameMsWindow += cost;
    this.frameMsMax = Math.max(this.frameMsMax, cost);
    if (++this.frameCount >= 30) {
      this.frameMs = this.frameMsWindow / this.frameCount;
      this.frameMsWindow = 0;
      this.frameCount = 0;
      this.frameMsMax = cost;
    }

    requestAnimationFrame(this.loop);
  };
}

export const engine = new Engine();
