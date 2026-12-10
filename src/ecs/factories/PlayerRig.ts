import * as THREE from "three";
import { clone as skeletonClone } from "three/addons/utils/SkeletonUtils.js";
import type { GLTF } from "three/addons/loaders/GLTFLoader.js";
import { assetManager } from "../../managers/AssetManager";
import { fitHelmet } from "./Helmet";
import { DODGE_TIME } from "../systems/Dodge";
import {
  AstronautRig,
  AstronautState,
  buildArcCutter,
  createAstronaut,
  updateAstronautRig,
} from "./AstronautFactory";

/**
 * Player visual dispatch: the CC0 Quaternius astronaut GLB when it loaded,
 * the procedural primitive astronaut otherwise. Both expose the same rig
 * contract the rest of the game consumes:
 *   - `nozzleL` / `nozzleR` world positions (ParticleSystem jetpack trails)
 *   - `cutter` visibility + `cutterTip` world position (WeaponSystem muzzle)
 *   - `thrustLight` (jetpack glow)
 *   - driven per render frame from AstronautState, returning footstep pulses
 */

type ClipKey =
  | "idle"
  | "idleGun"
  | "aim"
  | "shoot"
  | "walk"
  | "run"
  | "runBack"
  | "runShoot"
  | "roll"
  | "hit"
  | "death"
  | "air";

// GLB clip names (FBX2glTF prefixes them with the armature name).
const CLIP_SOURCES: Record<ClipKey, string> = {
  idle: "CharacterArmature|Idle",
  idleGun: "CharacterArmature|Idle_Gun",
  aim: "CharacterArmature|Idle_Gun_Pointing",
  shoot: "CharacterArmature|Idle_Gun_Shoot",
  walk: "CharacterArmature|Walk",
  run: "CharacterArmature|Run",
  runBack: "CharacterArmature|Run_Back",
  runShoot: "CharacterArmature|Run_Shoot",
  roll: "CharacterArmature|Roll",
  hit: "CharacterArmature|HitRecieve",
  death: "CharacterArmature|Death",
  // The pack has no jump: a run stride held still reads as a leap (built
  // from a renamed copy of the run clip, so it gets its own action)
  air: "CharacterArmature|Run",
};
const AIR_POSE = 0.3; // where in the stride the leap is frozen (fraction)
/** How long the hit reaction plays (s); the clip is squeezed into it. */
export const HIT_TIME = 0.4;

export interface GltfAstronautRig {
  kind: "gltf";
  root: THREE.Group;
  mixer: THREE.AnimationMixer;
  actions: Partial<Record<ClipKey, THREE.AnimationAction>>;
  current: ClipKey;
  thrustLight: THREE.PointLight;
  nozzleL: THREE.Object3D;
  nozzleR: THREE.Object3D;
  cutter: THREE.Group;
  cutterTip: THREE.Object3D;
  walkPhase: number;
  lastStepSign: number;
}

export type PlayerRig = AstronautRig | GltfAstronautRig;

const TARGET_HEIGHT = 1.75;
// Rendered height of the source scene (skinned pose), from the asset
// pipeline (`gltf-transform inspect`: scene bbox 1.886m). Box3.setFromObject
// can't measure it here — on a SkinnedMesh it sees the unskinned bind-space
// geometry, which for this FBX-converted rig is wrong by ~35x.
const SOURCE_HEIGHT = 1.886;

/**
 * The source model ships glossy, half-metallic flat colours (every part at
 * roughness 0.42, metalness 0.4): it reads as a painted toy. Give each part
 * what an EVA suit is made of: off-white fabric, matte dark hardware, a sun-
 * faded orange stripe, and a reflective visor.
 */
const SUIT: Record<string, { rgb: [number, number, number]; roughness: number; metalness: number }> = {
  SciFi_Light: { rgb: [0.56, 0.54, 0.5], roughness: 0.82, metalness: 0.0 },
  SciFi_Main: { rgb: [0.15, 0.155, 0.15], roughness: 0.78, metalness: 0.05 },
  SciFi_MainDark: { rgb: [0.035, 0.038, 0.042], roughness: 0.55, metalness: 0.35 },
  SciFi_Light_Accent: { rgb: [0.32, 0.11, 0.035], roughness: 0.74, metalness: 0.0 },
  Grey: { rgb: [0.03, 0.032, 0.035], roughness: 0.12, metalness: 0.7 },
};
function suitMaterial(mat: THREE.MeshStandardMaterial) {
  const look = mat && SUIT[mat.name];
  if (!look || mat.userData.suited) return;
  mat.color.setRGB(...look.rgb);
  mat.roughness = look.roughness;
  mat.metalness = look.metalness;
  mat.envMapIntensity = 1.2;
  mat.userData.suited = true;
}

function createGltfAstronaut(gltf: GLTF): {
  model: THREE.Group;
  rig: GltfAstronautRig;
} {
  const model = skeletonClone(gltf.scene);
  model.traverse((obj) => {
    if ((obj as THREE.Mesh).isMesh) {
      suitMaterial((obj as THREE.Mesh).material as THREE.MeshStandardMaterial);
      obj.castShadow = true;
      // Skinned bounds live in bind space here (see SOURCE_HEIGHT note);
      // the culler would drop the mesh at some camera angles.
      obj.frustumCulled = false;
    }
  });

  // Normalize: feet at y=0, TARGET_HEIGHT tall, facing -Z (game convention;
  // the source model faces +Z).
  const wrapper = new THREE.Group();
  wrapper.name = "Astronaut";
  const scale = TARGET_HEIGHT / SOURCE_HEIGHT;
  model.scale.setScalar(scale);
  model.rotation.y = Math.PI;
  wrapper.add(model);

  // GLTFLoader sanitizes node names ("Wrist.R" → "WristR").
  const bone = (...names: string[]): THREE.Object3D =>
    names.map((n) => model.getObjectByName(n)).find(Boolean) ?? model;

  // Jetpack nozzle locators: fixed to the wrapper, not a bone — the backpack
  // barely moves relative to the body in any clip, and wrapper space avoids
  // the FBX armature's baked ×100 bone scale entirely.
  const nozzleL = new THREE.Object3D();
  nozzleL.position.set(-0.11, 1.15, 0.28);
  wrapper.add(nozzleL);
  const nozzleR = new THREE.Object3D();
  nozzleR.position.set(0.11, 1.15, 0.28);
  wrapper.add(nozzleR);

  // The procedural arc cutter rides the right hand bone. Bone world scale is
  // huge (FBX cm units compensated in bind matrices), so both the prop's
  // scale and its local offset must be divided by it.
  const hand = bone("WristR", "LowerArmR");
  const { cutter, cutterTip } = buildArcCutter();
  wrapper.updateMatrixWorld(true);
  const ws = hand.getWorldScale(new THREE.Vector3()).x || 1;
  cutter.scale.setScalar(1 / ws);
  cutter.position.set(0, 0.06, 0.02).divideScalar(ws);
  cutter.rotation.set(-Math.PI / 2, 0, 0); // -Y barrel → forward from the palm
  cutter.visible = false;
  hand.add(cutter);

  // A face behind glass, and a suit that isn't cut from paper
  fitHelmet(model, "player");

  const thrustLight = new THREE.PointLight(0xff7733, 0, 5);
  thrustLight.position.set(0, 1.1, 0.35);
  wrapper.add(thrustLight);

  const mixer = new THREE.AnimationMixer(model);
  const actions: Partial<Record<ClipKey, THREE.AnimationAction>> = {};
  for (const key of Object.keys(CLIP_SOURCES) as ClipKey[]) {
    let clip = gltf.animations.find((a) => a.name === CLIP_SOURCES[key]);
    if (clip && key === "air") {
      clip = clip.clone();
      clip.name += "_Air";
    }
    if (clip) actions[key] = mixer.clipAction(clip);
  }
  const idle = actions.idle;
  if (idle) idle.play();

  return {
    model: wrapper,
    rig: {
      kind: "gltf",
      root: wrapper,
      mixer,
      actions,
      current: "idle",
      thrustLight,
      nozzleL,
      nozzleR,
      cutter,
      cutterTip,
      walkPhase: 0,
      lastStepSign: 0,
    },
  };
}

/** GLB astronaut if the asset loaded, procedural fallback otherwise. */
export function createPlayerVisual(): { model: THREE.Group; rig: PlayerRig } {
  const gltf = assetManager.getModel("astronaut");
  if (gltf && gltf.animations.length > 0) {
    return createGltfAstronaut(gltf);
  }
  return createAstronaut();
}

// Above this the body runs (the walk clip covers 1.25 m/s, the run 2.8 m/s:
// past about twice a walk's stride the walk would be a frantic shuffle).
const RUN_FROM = 2.4;

function pickClip(rig: GltfAstronautRig, state: AstronautState): ClipKey {
  if (state.dead && rig.actions.death) return "death";
  if (state.rolling && rig.actions.roll) return "roll";
  if (state.mantling) return "air"; // the leap pose, leaned over the edge
  if (state.hurt && state.grounded && rig.actions.hit) return "hit";
  const aiming = state.isAiming && state.hasCutter;
  // Short hops over bumps stay on the feet; a real jump or fall leaps, and
  // stays leaping through the slow top of its arc (it used to run in mid-air
  // for the quarter second either side of the apex)
  if (
    !state.grounded &&
    ((state.airTime ?? 0) > 0.15 || Math.abs(state.verticalSpeed) > 2.5 || state.isJetpacking)
  )
    return "air";
  if (aiming && state.horizontalSpeed > 0.5) {
    // Facing is camera-locked while aiming: pick the locomotion clip that
    // matches how the body actually moves relative to that facing.
    if (state.backpedaling && rig.actions.runBack) return "runBack";
    if (rig.actions.runShoot) return "runShoot";
  }
  // A little hysteresis so a speed near the line doesn't flicker the legs
  if (state.horizontalSpeed > (rig.current === "run" ? RUN_FROM - 0.4 : RUN_FROM)) return "run";
  if (state.horizontalSpeed > 0.5) return "walk";
  if (aiming && state.firing && rig.actions.shoot) return "shoot";
  if (aiming && rig.actions.aim) return "aim";
  if (state.hasCutter && rig.actions.idleGun) return "idleGun";
  return "idle";
}

function damp(current: number, target: number, rate: number, delta: number) {
  return THREE.MathUtils.lerp(current, target, 1 - Math.exp(-rate * delta));
}

/**
 * Drive whichever rig the player has. Render phase, render delta — the
 * AnimationMixer must never tick inside the fixed loop (sim-time dilation
 * under software rendering would double-advance it).
 */
export function updatePlayerRig(
  rig: PlayerRig,
  state: AstronautState,
  delta: number,
): boolean {
  if (rig.kind !== "gltf") return updateAstronautRig(rig, state, delta);

  rig.cutter.visible = state.hasCutter;

  const next = pickClip(rig, state);
  if (next !== rig.current) {
    const from = rig.actions[rig.current];
    const to = rig.actions[next];
    if (to) {
      to.reset().play();
      if (next === "air") to.time = to.getClip().duration * AIR_POSE;
      // One-shots: play through once and hold the last frame
      if (next === "roll" || next === "hit" || next === "death") to.setLoop(THREE.LoopOnce, 1).clampWhenFinished = true;
      // Into and out of the air, a roll or a hit fast: a slow blend read as floating
      const snappy = (k: ClipKey) => k === "air" || k === "roll" || k === "hit";
      const fade = next === "roll" || next === "hit" ? 0.05 : snappy(next) || snappy(rig.current) ? 0.1 : 0.18;
      if (from && from !== to) from.crossFadeTo(to, fade, false);
    }
    rig.current = next;
  }

  // Feet track the ground: loop speed follows actual horizontal velocity.
  const act = rig.actions[rig.current];
  if (act) {
    // The clips were measured: the walk covers 1.25 m/s, the run 2.8 m/s.
    // They used to be played as if they covered 2.4 and 8, so the feet slid
    // three times their stride; the run is capped where it would turn frantic.
    if (rig.current === "walk") act.timeScale = THREE.MathUtils.clamp(state.horizontalSpeed / 1.25, 0.6, 1.7);
    else if (
      rig.current === "run" ||
      rig.current === "runShoot" ||
      rig.current === "runBack"
    )
      act.timeScale = THREE.MathUtils.clamp(0.55 + 0.1 * state.horizontalSpeed, 0.8, 1.75);
    else if (rig.current === "air") act.timeScale = 0; // the held leap
    else if (rig.current === "roll") act.timeScale = act.getClip().duration / (DODGE_TIME * 1.05); // the whole roll in the roll
    else if (rig.current === "hit") act.timeScale = act.getClip().duration / HIT_TIME; // a flinch, not a stagger
    else act.timeScale = 1.0;
  }
  rig.mixer.update(delta);

  // Footstep pulses: same speed-driven phase accumulator as the procedural
  // rig, so SFX cadence is identical and independent of clip length.
  let footstep = false;
  if (state.grounded && state.horizontalSpeed > 0.5) {
    rig.walkPhase += delta * (2.0 + state.horizontalSpeed * 1.35);
    const sign = Math.sign(Math.sin(rig.walkPhase));
    if (sign !== 0 && rig.lastStepSign !== 0 && sign !== rig.lastStepSign) {
      footstep = true;
    }
    if (sign !== 0) rig.lastStepSign = sign;
  } else {
    rig.walkPhase = 0;
    rig.lastStepSign = 0;
  }

  const glowTarget = state.isJetpacking ? 1.0 : 0.0;
  rig.thrustLight.intensity = damp(
    rig.thrustLight.intensity,
    glowTarget * 5.0,
    10,
    delta,
  );

  return footstep;
}
