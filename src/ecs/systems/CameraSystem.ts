import * as THREE from "three";
import RAPIER from "@dimforge/rapier3d-compat";
import { queries } from "../World";
import { inputManager } from "../../managers/InputManager";
import { renderer } from "../../core/Renderer";
import { physicsManager } from "../../managers/PhysicsManager";
import { events } from "../../utils/EventBus";
import { cameraSettings, saveCameraSettings, CAMERA_LIMITS } from "../../core/CameraSettings";
import { ALL_GROUPS, STATIC_ONLY, interactionGroups } from "../../core/CollisionGroups";
import { gameState } from "../../core/GameState";
import { getPlanetHeight } from "../factories/PlanetFactory";
import { PLANET_RADIUS } from "../../core/Constants";
import { gameSettings } from "../../core/GameSettings";
import { computeAimAssist } from "./AimAssist";
import { cutterState } from "./WeaponSystem";

/**
 * Third-person spherical camera rig, v2.
 *
 * Runs in the render phase on the player's interpolated position. The rig
 * group keeps its "up" aligned to the planet normal and a pivot applies
 * yaw/pitch. What changed from v1:
 *
 *  - Look input is velocity-smoothed (configurable 0..1), with sensitivity
 *    and invert-Y from the persisted camera settings.
 *  - Two modes: EXPLORE (boom length from settings) and FOCUS (tight
 *    over-the-shoulder). The old Orbit mode — forced 12m boom whose collision
 *    ray hammered the terrain — is gone.
 *  - Collision is a sphere-cast (25cm ball) instead of a ray, so the lens
 *    never clips geometry and small terrain bumps no longer cause pops.
 *  - The look target leads into the movement direction for anticipation.
 */

let cameraRig: THREE.Group | null = null;
let cameraPivot: THREE.Group | null = null;

const _normal = new THREE.Vector3();
const _rigUp = new THREE.Vector3();
const _alignQuat = new THREE.Quaternion();
const _camLocal = new THREE.Vector3();
const _camWorld = new THREE.Vector3();
const _rayOrigin = new THREE.Vector3();
const _rayDir = new THREE.Vector3();
const _lookAt = new THREE.Vector3();
const UP = new THREE.Vector3(0, 1, 0);
const IDENTITY_ROT = { x: 0, y: 0, z: 0, w: 1 };

// The look pivots at the neck (1.0 above the capsule's centre, about 1.8 m
// over the soles); the camera sits a little above it and back along the
// boom. It used to pivot at the capsule's centre with the camera 1.8 m up
// the boom's frame, so looking up swung it into the ground behind: past 35°
// the lens clipped the terrain, past 48° it was under it.
const PIVOT_H = 1.0;
const SOCKET_UP = 0.65;
const MIN_BOOM = 0.8;
const BASE_SENSITIVITY = 0.0022;
// The right stick's turn rate at full push (rad/s at sensitivity 1): what it
// was at 60 fps when it was added up per frame like the mouse
const PAD_TURN = 13 * 60 * BASE_SENSITIVITY;
let padTurnHeld = 0;

// Explore keeps the character a little left of centre, so the crosshair
// sits over the world instead of on the back of the helmet. Focus (and
// aiming) pulls in tight over the shoulder.
const EXPLORE_SHOULDER = 0.45;
const FOCUS_DIST = 2.7;
const FOCUS_SHOULDER = 0.6;
const FOCUS_FOV_DELTA = -8;
const AIM_HOLD = 1.2;
let aimHold = 0;

// Sphere-cast lens radius — keeps a real margin between camera and geometry.
const LENS_RADIUS = 0.25;
const _lensBall = new RAPIER.Ball(LENS_RADIUS);

// --- Feel state ---
// Collision distance is asymmetric: snap in fast so geometry never clips the
// view, ease back out slowly so regaining line-of-sight doesn't "pop".
let smoothedCamDist: number | null = null;
const COLLIDE_OUT_RATE = 3.5;
const _socket = new THREE.Vector3();

/** How much of the way from `a` to `b` the lens can travel before it hits (0–1). */
function boomClear(a: THREE.Vector3, b: THREE.Vector3, self: RAPIER.RigidBody): number {
  const w = physicsManager.world;
  _rayDir.copy(b).sub(a);
  const len = _rayDir.length();
  if (!w || len < 1e-3) return 1;
  _rayDir.divideScalar(len);
  const hit = w.castShape(
    a, IDENTITY_ROT, _rayDir, _lensBall, 0, len, true,
    RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, interactionGroups(ALL_GROUPS, STATIC_ONLY), undefined, self,
  );
  return hit ? hit.time_of_impact / len : 1;
}

// The rig's height above the planet's centre, sprung (see rig placement)
let rigR: number | null = null;
let rigRVel = 0;
const RIG_W = 12;

// Velocity-smoothed mouse look.
let lookVelYaw = 0;
let lookVelPitch = 0;

// Shoulder offset eases in/out on mode switches.
let smoothedShoulder = 0;

// Landing shake: a decaying wobble kicked by the impact speed.
let shakeAmp = 0;
let shakeTime = 0;

// Landing dip: a spring-damped crouch on impact — reads as knees bending,
// distinct from the high-frequency wobble above.
let dipOffset = 0;
let dipVel = 0;
const DIP_K = 90;
const DIP_C = 14;

events.on("player:land", (impactSpeed) => {
  // Every landing bends the knees (a dip you can see); only a hard one
  // shakes the view. It used to shake on every hop and dip by a centimetre.
  const trauma = THREE.MathUtils.clamp((impactSpeed - 12) / 16, 0, 1);
  shakeAmp = Math.max(shakeAmp, 0.3 * trauma * trauma);
  dipVel -= THREE.MathUtils.clamp(impactSpeed * 0.08, 0.3, 1.6);
});
// The roll ducks the camera with the body, then it springs back up
events.on("player:dodge", () => {
  dipVel -= 0.32;
});

// Kills and slams kick the lens: a short tighten of the FOV (the punch) and,
// for the heavy ones, a jolt that falls off with distance
let fovPunch = 0;
let smoothedFov: number | null = null;
const _ev = new THREE.Vector3();
function nearPlayer(pos: { x: number; y: number; z: number }): number {
  const p = queries.player.first?.object3d?.position;
  if (!p) return 0;
  const d = _ev.set(pos.x, pos.y, pos.z).distanceTo(p);
  return THREE.MathUtils.clamp(1 - d / 30, 0, 1);
}
events.on("creature:shatter", (pos, kind) => {
  const big = kind === "brute" || kind === "warden" || kind === "pillar";
  const near = nearPlayer(pos);
  fovPunch = Math.min(fovPunch, -(big ? 3.2 : 1.4) * (0.4 + 0.6 * near));
  if (big) shakeAmp = Math.max(shakeAmp, 0.22 * near);
});
events.on("brute:slam", (pos) => {
  shakeAmp = Math.max(shakeAmp, 0.3 * nearPlayer(pos));
});
// A real hit on the suit jolts the view, harder the bigger it is
events.on("player:hit", (amount) => {
  shakeAmp = Math.max(shakeAmp, Math.min(0.3, 0.08 + amount * 0.007));
  fovPunch = Math.min(fovPunch, -1.2);
});

// Head bob (speed-driven) and weapon-fire kick.
let bobPhase = 0;
let bobAmp = 0;
let kickPitch = 0;
// Turning the view to a point (a chapter's start), a frame or two at most
let faceTarget: THREE.Vector3 | null = null;
let faceTries = 0;
const _faceF = new THREE.Vector3();
const _faceT = new THREE.Vector3();
const _faceX = new THREE.Vector3();

/**
 * Turn the view toward `point` over the next frames. The rig's heading is
 * carried along the sphere from frame to frame, so there is no fixed yaw
 * for a direction: each frame turns by what is left until it lines up.
 */
export function faceToward(point: THREE.Vector3) {
  faceTarget = point.clone();
  faceTries = 12;
}
events.on("player:fired", () => {
  kickPitch = Math.min(kickPitch + 0.006, 0.03);
});

// The opening: behind the title the camera circles the landing site; BEGIN
// carries that same camera down onto the shoulder in one move, so the game
// starts where the title was looking. A retry drops in from above instead.
const INTRO_FRESH = 3.6;
const INTRO_RETRY = 1.8;
let introDuration = INTRO_FRESH;
let introRemaining = 0;
let introFromSet = false;
const introFrom = new THREE.Vector3();
const introFromTarget = new THREE.Vector3();
events.on("game:start", (opts) => {
  introDuration = opts?.resume ? INTRO_RETRY : INTRO_FRESH;
  introRemaining = introDuration;
  // A fresh start leaves from where the title camera is; a retry is placed
  // on the first frame, once the player stands at the checkpoint
  introFromSet = !opts?.resume && titleShotLive;
  if (introFromSet) {
    renderer.camera.getWorldPosition(introFrom);
    introFromTarget.copy(titleTarget);
  }
});

// Title orbit: slow, high enough to see the pad and the land round it,
// kept clear of the hills it passes over
const TITLE_RADIUS = 15.5;
const TITLE_HEIGHT = 3.8;
const TITLE_SPEED = 0.045; // rad/s
let titleAngle = 2.2;
const titleWide = window.matchMedia("(min-width: 900px) and (min-height: 500px)");
let titleShotLive = false;
const titleTarget = new THREE.Vector3();
const _tA = new THREE.Vector3();
const _tB = new THREE.Vector3();
const _tPos = new THREE.Vector3();
const _tDir = new THREE.Vector3();

function placeCamera(worldPos: THREE.Vector3, target: THREE.Vector3, up: THREE.Vector3) {
  const cam = renderer.camera;
  cam.position.copy(cam.parent ? cam.parent.worldToLocal(_tPos.copy(worldPos)) : worldPos);
  cam.up.copy(up);
  cam.lookAt(target);
}

function titleShot(delta: number, center: THREE.Vector3, up: THREE.Vector3) {
  titleAngle += delta * TITLE_SPEED;
  _tA.set(0, 0, 1).cross(up);
  if (_tA.lengthSq() < 0.01) _tA.set(1, 0, 0).cross(up);
  _tA.normalize();
  _tB.crossVectors(up, _tA);
  _tDir.copy(_tA).multiplyScalar(Math.cos(titleAngle)).addScaledVector(_tB, Math.sin(titleAngle));
  const pos = _tPos.copy(center).addScaledVector(_tDir, TITLE_RADIUS);
  // Over a rise, climb with it
  const ground = getPlanetHeight(_tA.copy(pos).normalize(), PLANET_RADIUS);
  const above = pos.length() - ground;
  pos.addScaledVector(up, TITLE_HEIGHT + Math.max(0, 3 - above));
  titleTarget.copy(center).addScaledVector(up, 3.4); // over the pad, to take in the sky
  // On a wide screen the title text takes the left: aim left of the pad so
  // the pad sits in the open right half
  if (titleWide.matches) {
    _tDir.subVectors(titleTarget, pos).normalize().cross(up).normalize(); // camera right
    titleTarget.addScaledVector(_tDir, -6.5);
  }
  placeCamera(_tB.copy(pos), titleTarget, up);
  titleShotLive = true;
}

function easeOutCubic(t: number) {
  return 1 - Math.pow(1 - t, 3);
}
function easeInOutCubic(t: number) {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

/** The opening descent is still playing (the HUD stays out of the shot). */
export function introPlaying(): boolean {
  return introRemaining > 0;
}

/** Cut the intro short (used by tests; harmless mid-game). */
export function skipIntro() {
  introRemaining = 0;
}

const _velV = new THREE.Vector3();
const _horiz = new THREE.Vector3();

export function updateCameraSystem(delta: number) {
  const player = queries.player.first;
  if (!player) return;

  const { playerControl, object3d, rigidBody } = player;
  if (!object3d) return;

  // --- Lazy init ---
  if (playerControl.yaw === undefined) playerControl.yaw = 0;
  if (playerControl.pitch === undefined) playerControl.pitch = -0.2;
  if (!playerControl.cameraMode) playerControl.cameraMode = "Explore";

  if (!cameraRig || !cameraPivot) {
    cameraRig = new THREE.Group();
    cameraPivot = new THREE.Group();
    renderer.scene.add(cameraRig);
    cameraRig.add(cameraPivot);
    cameraPivot.add(renderer.camera);
    cameraPivot.position.set(0, PIVOT_H, 0);
    renderer.camera.position.set(0, SOCKET_UP, cameraSettings.distance);
  }

  // --- Mode toggle (V) ---
  if (inputManager.consumePressed("camera_mode")) {
    playerControl.cameraMode = playerControl.cameraMode === "Explore" ? "Focus" : "Explore";
    events.emit("log:message", `CAMERA: ${playerControl.cameraMode.toUpperCase()}`, "info");
  }

  // --- Mouse look: velocity smoothing ---
  // Deltas are converted to angular velocity, damped toward the target, then
  // integrated — smoothing 0 is 1:1 raw, 1 is a heavy cinematic lag.
  // Aiming floors the damp rate: cinematic look-lag is fine for exploring,
  // but during a firefight it read as the camera fighting the mouse.
  const isAiming = !!playerControl.isAiming;
  const sens = BASE_SENSITIVITY * cameraSettings.sensitivity;
  const invert = cameraSettings.invertY ? -1 : 1;
  const dt = Math.max(delta, 1e-4);
  let targetVelYaw = (-inputManager.mouseDelta.x * sens) / dt;
  let targetVelPitch = (-inputManager.mouseDelta.y * sens * invert) / dt;

  // The right stick is a turn rate. Held hard over to the side for a
  // moment it speeds up (turning round shouldn't take two seconds); over a
  // creature it slows, and while moving it follows it a little (AimAssist)
  const pad = inputManager.padLook;
  const padOn = pad.x !== 0 || pad.y !== 0;
  padTurnHeld = Math.abs(pad.x) > 0.9 ? padTurnHeld + dt : 0;
  const boost = 1 + 0.8 * THREE.MathUtils.smoothstep(padTurnHeld, 0.25, 0.55);
  const onPad = inputManager.lastDevice === "gamepad";
  const assist =
    onPad && gameSettings.aimAssist && playerControl.hasCutter && gameState.isPlaying
      ? computeAimAssist(
          renderer.camera,
          player.object3d.position,
          // Only with intent to look: walking alone used to steer the view
          // (and so the path) toward creatures
          padOn || isAiming,
          -pad.x,
          -pad.y * invert,
        )
      : null;
  const slow = assist?.slow ?? 1;
  if (padOn) {
    const rate = PAD_TURN * cameraSettings.sensitivity * slow;
    targetVelYaw += -pad.x * rate * boost;
    targetVelPitch += -pad.y * rate * 0.75 * invert;
  }
  if (assist) {
    targetVelYaw += assist.yaw;
    targetVelPitch += assist.pitch;
  }

  if (cameraSettings.smoothing < 0.02) {
    lookVelYaw = targetVelYaw;
    lookVelPitch = targetVelPitch;
  } else {
    let rate = THREE.MathUtils.lerp(45, 9, cameraSettings.smoothing);
    if (isAiming) rate = Math.max(rate, 30);
    const k = 1 - Math.exp(-rate * dt);
    lookVelYaw += (targetVelYaw - lookVelYaw) * k;
    lookVelPitch += (targetVelPitch - lookVelPitch) * k;
  }

  playerControl.yaw += lookVelYaw * dt;
  playerControl.pitch = THREE.MathUtils.clamp(
    playerControl.pitch + lookVelPitch * dt,
    -1.25,
    1.15,
  );

  // --- Scroll zoom (persists as the Explore boom length) ---
  if (inputManager.scrollDelta !== 0) {
    cameraSettings.distance = THREE.MathUtils.clamp(
      cameraSettings.distance + inputManager.scrollDelta * 0.005,
      CAMERA_LIMITS.distance.min,
      CAMERA_LIMITS.distance.max,
    );
    saveCameraSettings();
  }

  // --- Mode parameters ---
  // Aiming eases into a soft combat stance without requiring the V toggle:
  // over the shoulder, boom pulled in a touch — the crosshair stays readable
  // against the target instead of floating over the character's head.
  // The stance holds a moment past the last shot: tap-firing used to pump
  // the boom and the zoom in and out
  aimHold = isAiming ? AIM_HOLD : Math.max(0, aimHold - delta);
  const inStance = isAiming || aimHold > 0;
  const isFocus = playerControl.cameraMode === "Focus" || inStance;
  const targetCamDist = isFocus
    ? Math.min(FOCUS_DIST + (inStance ? 1.1 : 0), cameraSettings.distance)
    : cameraSettings.distance;
  let camFov = cameraSettings.fov + (isFocus ? FOCUS_FOV_DELTA : 0);
  smoothedShoulder = THREE.MathUtils.lerp(
    smoothedShoulder,
    isFocus ? FOCUS_SHOULDER : EXPLORE_SHOULDER,
    1 - Math.exp(-10 * delta),
  );

  // --- Speed FOV kick: sprinting and jetpacking widen the lens for a sense
  // of velocity; walking stays at the base FOV.
  _velV.set(playerControl.velocity.x, playerControl.velocity.y, playerControl.velocity.z);
  _normal.copy(object3d.position).normalize();
  const vertSpeed = _velV.dot(_normal);
  _horiz.copy(_velV).addScaledVector(_normal, -vertSpeed);
  const speedKick = THREE.MathUtils.clamp((_horiz.length() - 7.0) / 5.0, 0, 1) * 6.0;
  const jetKick = playerControl.isJetpacking ? 4.0 : 0;
  // A charge narrows the lens as it builds: the world leans in on the shot
  const ch = cutterState().charge;
  camFov += speedKick + jetKick - 5 * ch * ch;

  // Into the stance fast (the zoom lagged the boom by a third of a second),
  // back out at the old pace
  const fovRate = smoothedFov !== null && camFov < smoothedFov ? 12 : 5;
  smoothedFov = THREE.MathUtils.lerp(smoothedFov ?? camFov, camFov, 1 - Math.exp(-fovRate * delta));
  fovPunch *= Math.exp(-10 * delta);
  renderer.camera.fov = smoothedFov + (cameraSettings.shake ? fovPunch : 0);
  renderer.camera.updateProjectionMatrix();

  // --- Rig placement: follow interpolated player position ---
  // Sideways exactly; up and down through a critically damped spring, so a
  // half-metre autostep or a mantle doesn't pop the view (a teleport snaps)
  const playerPos = object3d.position;
  _normal.copy(playerPos).normalize();
  const radius = playerPos.length();
  if (rigR === null || Math.abs(radius - rigR) > 5) {
    rigR = radius;
    rigRVel = 0;
  } else {
    for (let left = delta; left > 1e-6; left -= 1 / 120) {
      const h = Math.min(left, 1 / 120);
      rigRVel += (-2 * RIG_W * rigRVel - RIG_W * RIG_W * (rigR - radius)) * h;
      rigR += rigRVel * h;
    }
  }
  cameraRig.position.copy(_normal).multiplyScalar(rigR);

  // Smoothly align rig up with the planet normal (prevents pole flips)
  _rigUp.copy(UP).applyQuaternion(cameraRig.quaternion);
  _alignQuat.setFromUnitVectors(_rigUp, _normal);
  cameraRig.quaternion.premultiply(_alignQuat);

  // Weapon-fire kick: a small decaying pitch-up on each cutter shot
  kickPitch *= Math.exp(-12 * delta);
  const appliedKick = cameraSettings.shake ? kickPitch : 0;
  cameraPivot.rotation.set(
    playerControl.pitch + appliedKick,
    playerControl.yaw,
    0,
    "YXZ",
  );
  cameraRig.updateMatrixWorld(true);

  if (faceTarget && faceTries > 0) {
    faceTries--;
    renderer.camera.getWorldDirection(_faceF).projectOnPlane(_normal);
    _faceT.copy(faceTarget).sub(object3d.position).projectOnPlane(_normal);
    if (_faceF.lengthSq() > 1e-8 && _faceT.lengthSq() > 1e-8) {
      _faceF.normalize();
      _faceT.normalize();
      const turn = Math.atan2(_faceX.crossVectors(_faceF, _faceT).dot(_normal), _faceF.dot(_faceT));
      playerControl.yaw += turn;
      lookVelYaw = 0;
      if (Math.abs(turn) < 0.005) faceTarget = null;
    }
  }

  // --- Camera collision, along the camera's real path: from the neck out
  // to the shoulder socket, then back along the boom. Each leg stops at
  // what it hits, so a wall at the side pulls the shoulder in as well.
  // Ignores debris and creatures: a chunk rolling or a skitter running
  // behind the player must not yank the boom in.
  cameraPivot.getWorldPosition(_rayOrigin);
  _camLocal.set(smoothedShoulder, SOCKET_UP, 0);
  _socket.copy(_camLocal).applyMatrix4(cameraPivot.matrixWorld);
  const socketFrac = boomClear(_rayOrigin, _socket, rigidBody);
  _socket.lerpVectors(_rayOrigin, _socket, socketFrac);
  _camLocal.set(smoothedShoulder * socketFrac, SOCKET_UP * socketFrac, targetCamDist);
  _camWorld.copy(_camLocal).applyMatrix4(cameraPivot.matrixWorld);
  const desiredDist = Math.max(MIN_BOOM, boomClear(_socket, _camWorld, rigidBody) * targetCamDist);

  // In at once (easing in showed rock for a few frames when backing into a
  // wall), out gently so regaining the view doesn't pop
  if (smoothedCamDist === null || desiredDist < smoothedCamDist) smoothedCamDist = desiredDist;
  else smoothedCamDist = THREE.MathUtils.lerp(smoothedCamDist, desiredDist, 1 - Math.exp(-COLLIDE_OUT_RATE * delta));

  // --- Landing shake (decays exponentially; can be disabled in settings) ---
  let shakeX = 0;
  let shakeY = 0;
  if (shakeAmp > 0.002) {
    shakeTime += delta;
    shakeAmp *= Math.exp(-6 * delta);
    if (cameraSettings.shake) {
      shakeX = Math.sin(shakeTime * 45) * shakeAmp;
      shakeY = Math.cos(shakeTime * 38) * shakeAmp * 0.7;
    }
  }

  // --- Head bob: speed-driven sway, grounded only, eased in and out so it
  // fades instead of snapping when movement starts/stops.
  const horizSpeed = _horiz.length();
  const bobbing = cameraSettings.bob && playerControl.grounded;
  let bobTarget = !bobbing
    ? 0
    : horizSpeed > 8
      ? 0.03
      : horizSpeed > 0.5
        ? 0.018
        : 0;
  // Aiming steadies the sway — full bob under the crosshair hurt tracking
  if (isAiming) bobTarget *= 0.35;
  bobAmp = THREE.MathUtils.lerp(bobAmp, bobTarget, 1 - Math.exp(-6 * delta));
  if (bobAmp > 0.001) {
    bobPhase += horizSpeed * 1.35 * delta;
    shakeY += Math.sin(bobPhase * 2) * bobAmp;
    shakeX += Math.sin(bobPhase) * bobAmp * 0.6;
  } else {
    bobPhase = 0;
  }

  // --- Landing dip spring (gated with shake — it's an impact effect) ---
  dipVel += (-DIP_K * dipOffset - DIP_C * dipVel) * delta;
  dipOffset += dipVel * delta;
  const appliedDip = cameraSettings.shake ? dipOffset : 0;

  renderer.camera.position.set(
    smoothedShoulder * socketFrac + shakeX,
    SOCKET_UP * socketFrac + shakeY + appliedDip,
    smoothedCamDist,
  );

  // --- Look target: the head, straight down the boom. (A look-ahead into
  // the movement direction used to drift the view off the mouse whenever
  // the player moved: the crosshair stopped being where the hand put it.)
  _lookAt.set(smoothedShoulder * socketFrac + shakeX * 0.5, SOCKET_UP * socketFrac + shakeY * 0.5, 0);
  cameraPivot.localToWorld(_lookAt);

  // lookAt() orients the roll axis toward camera.up, which defaults to world
  // +Y. On a spherical planet that inverts the view in the southern
  // hemisphere — the up hint must be the local planet normal every frame.
  renderer.camera.up.copy(_normal);
  renderer.camera.lookAt(_lookAt);

  // --- Title: the orbit replaces the rig while the menu is up ---
  if (gameState.phase === "boot") {
    titleShot(delta, object3d.position, _normal);
    return;
  }
  titleShotLive = false;

  // --- Intro: carry the camera from where it was onto the shoulder ---
  if (introRemaining > 0) {
    if (!introFromSet) {
      // From above and behind: a drop back in
      renderer.camera.getWorldPosition(introFrom);
      introFrom.addScaledVector(_normal, 22);
      introFromTarget.copy(object3d.position);
      introFromSet = true;
    }
    introRemaining = Math.max(0, introRemaining - delta);
    const t = 1 - introRemaining / introDuration;
    const e = easeInOutCubic(t);
    const rigPos = renderer.camera.getWorldPosition(_tA);
    // An arc, not a straight line: up and over what is between
    _tB.lerpVectors(introFrom, rigPos, e).addScaledVector(_normal, Math.sin(Math.PI * t) * 4);
    _tDir.lerpVectors(introFromTarget, _lookAt, easeOutCubic(t));
    placeCamera(_tB, _tDir, _normal);
  }

}
