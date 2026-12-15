import * as THREE from "three";
import { damageMultiplier } from "../../core/GameSettings";
import { reportLoss } from "../../core/OxygenTelemetry";
import { tetherVelocity } from "./TetherSystem";
import { windAt } from "./WindSystem";
import { wardenPullAt } from "./WardenPull";
import { dodge, DODGE_TIME, DODGE_COOLDOWN } from "./Dodge";
import { fight } from "./WaveDirector";
import { setFooting } from "../../core/Footing";
import { terrainRockAt } from "../factories/PlanetFactory";
import { physicsManager } from "../../managers/PhysicsManager";
import { mantle, tryMantle, stepMantle, mantleProgress, cancelMantle } from "./Mantle";
import RAPIER from "@dimforge/rapier3d-compat";
import { queries } from "../World";
import { inputManager } from "../../managers/InputManager";
import { renderer } from "../../core/Renderer";
import { events } from "../../utils/EventBus";
import { audioManager } from "../../managers/AudioManager";
import { gameState, endRun } from "../../core/GameState";
import { isSimPaused } from "../../core/Pause";
import { updatePlayerRig, HIT_TIME, type PlayerRig } from "../factories/PlayerRig";
import {
  ALL_GROUPS,
  GROUP_DEBRIS,
  GROUP_HITBOX,
  GROUP_PLAYER,
  interactionGroups,
  STATIC_ONLY,
} from "../../core/CollisionGroups";

/**
 * Spherical-gravity kinematic character controller.
 *
 * Runs at a fixed 60Hz inside the simulation loop — never with a render
 * delta — so movement speed, jump arcs and jetpack thrust are identical on
 * every machine. Velocity is tracked in world space and parallel-transported
 * as the local "up" rotates around the planet, which prevents the curvature
 * of the surface from bleeding into vertical speed.
 */

// --- Tuning ---------------------------------------------------------------
const GRAVITY = 22.0; // m/s² toward planet center — the 200m horizon makes slower falls read as moon-bouncy
const TERMINAL_SPEED = 45.0; // max fall speed
const JUMP_SPEED = 8.2; // initial jump velocity — apex height ≈ unchanged (v²/2g), arc timing snappier
const JUMP_BUFFER_TIME = 0.15; // press jump slightly before landing → still jumps
const COYOTE_TIME = 0.12; // jump slightly after walking off a ledge → still jumps
const GROUND_ACCEL_RATE = 12.0; // exponential approach rate toward target velocity
const GROUND_DECEL_RATE = 12.0; // a short plant on release (~0.6 m at a run), not a skid
const MAX_CARRY = 16; // m/s of ground speed carried between ticks (sprint is 12)
const AIR_DRAG_RATE = 0.8; // no input in the air: momentum carries
const AIR_ACCEL_RATE = 6.0; // air control: agile steering to pair with the heavier gravity
const GROUND_STICK_SPEED = 2.5; // constant downward bias to hug slopes
const SLIDE_START = THREE.MathUtils.degToRad(42); // slopes steeper than this start creeping downhill
const SLIDE_FULL = THREE.MathUtils.degToRad(60); // full slide force (KCC force-slides past 65°)
const JETPACK_ACCEL = 34.0; // thrust as acceleration — must beat gravity by the same margin
const JETPACK_MAX_RISE = 6.5; // climb speed ceiling
const LANDING_EVENT_SPEED = 5.0; // min impact speed to fire "player:land"
const FALL_SAFE_SPEED = 26.0; // impact speed of a ~15 m free fall: anything harder hurts
const FALL_DAMAGE = 2.5; // O₂ per m/s past it (a 32 m drop costs ~28)
const JETPACK_DRAIN = 38.0; // fuel per second while thrusting
const JETPACK_REGEN = 30.0; // fuel per second while grounded
const JETPACK_MIN_ENGAGE = 10.0; // don't sputter on an empty tank

// The roll: fast out of the blocks, slowing to a jog by its end
const DODGE_SPEED = 13.5;
const DODGE_END_SPEED = 4.5;

// --- Single-player controller state ----------------------------------------
let jumpBufferTimer = 0;
let dodgeBuffer = 0;
const dodgeDir = new THREE.Vector3();
let coyoteTimer = 0;
let wasJetpacking = false;
/** This flight began with a jump that can still be cut short. */
let jumpCut = false;
const lastNormal = new THREE.Vector3();
let hasLastNormal = false;
// Ground contact normal from the previous tick's KCC collisions (world
// space) — drives slope sliding. One tick of lag is imperceptible at 60Hz.
const groundContactNormal = new THREE.Vector3();
let hasGroundContact = false;
const lastHeading = new THREE.Quaternion();
let hasHeading = false;
const targetOrientation = new THREE.Quaternion();

// --- Scratch objects (no per-tick allocations) ------------------------------
const _pos = new THREE.Vector3();
// The footing probe: from the capsule's centre (0.8 m above the feet) a
// little past them, against what can be stood on
const _footRay = new RAPIER.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: -1, z: 0 });
const FOOT_PROBE = 1.4;
const FOOT_GROUPS = interactionGroups(ALL_GROUPS, STATIC_ONLY);
const _normal = new THREE.Vector3();
const _vel = new THREE.Vector3();
const _camFwd = new THREE.Vector3();
const _forward = new THREE.Vector3();
const _right = new THREE.Vector3();
const _moveDir = new THREE.Vector3();
const _horizontal = new THREE.Vector3();
const _targetVel = new THREE.Vector3();
const _quat = new THREE.Quaternion();
const _upright = new THREE.Quaternion();
const _matrix = new THREE.Matrix4();
const _basisRight = new THREE.Vector3();
const _basisFwd = new THREE.Vector3();
const UP = new THREE.Vector3(0, 1, 0);
let tetherClimbing = false;
const _wind = new THREE.Vector3();
const _breath = new THREE.Vector3();
const _push = new THREE.Vector3();

// Seconds since the last jump or jetpack burst (a mantle needs one: walking
// off an edge and pushing back at it shouldn't grab it again), and whether
// last tick's walk was stopped by something (perched on an edge, or up
// against a face)
let liftAgo = 9;
let blocked = false;
const _mantlePos = new THREE.Vector3();

// How long since the cutter last fired (drives the recoil clip)
let firedAgo = 9;
events.on("player:fired", () => (firedAgo = 0));
// A real hit (a bolt, a slam, a strike) flinches the body; the slow contact
// drain doesn't. The end of a run drops it where it stands.
let hurtAgo = 9;
let airTime = 0;
/** Grounded on the tick before: an unplanned step into the air starts level. */
let groundedBefore = false;
let downed = false;
events.on("player:damaged", (amount) => {
  if (amount >= 8) hurtAgo = 0;
});
events.on("game:over", () => (downed = true));
events.on("game:start", () => {
  downed = false;
  hurtAgo = 9;
  cancelMantle();
  liftAgo = 9;
  blocked = false;
});

/** Diagnostics for the headless smoke test / debug overlay. */
export const charDiag = {
  ticks: 0,
  desired: { x: 0, y: 0, z: 0 },
  moved: { x: 0, y: 0, z: 0 },
  vertical: 0,
  grounded: false,
  camForward: { x: 0, y: 0, z: 0 },
};

/**
 * Called once per render frame (before the fixed steps) so short key taps
 * are never lost between simulation ticks.
 */
export function pollCharacterInput() {
  const jump = inputManager.consumePressed("jump");
  const roll = inputManager.consumePressed("dodge");
  // Space on a focused menu button is the button's, not a jump on resume
  if (isSimPaused()) return;
  if (jump) jumpBufferTimer = JUMP_BUFFER_TIME;
  // Buffered like the jump: pressed a moment early (landing, mid-cooldown) still rolls
  if (roll) dodgeBuffer = 0.18;
}

/** One 60Hz simulation tick. */
export function updateCharacterSystem(dt: number) {
  const player = queries.player.first;
  if (!player) return;

  const { playerControl, rigidBody, collider, characterController: kcc } = player;
  if (!rigidBody || !collider || !kcc) return;

  const t = rigidBody.translation();
  _pos.set(t.x, t.y, t.z);

  // Safety net: NaN or fell through the planet → respawn.
  const spawn = player.spawnPoint;
  if (spawn && (!isFinite(_pos.lengthSq()) || _pos.length() < spawn.safeRadius)) {
    rigidBody.setNextKinematicTranslation({ x: spawn.x, y: spawn.y, z: spawn.z });
    playerControl.velocity.x = 0;
    playerControl.velocity.y = 0;
    playerControl.velocity.z = 0;
    hasLastNormal = false;
    return;
  }

  _normal.copy(_pos).normalize();

  // --- Timers ---
  jumpBufferTimer = Math.max(0, jumpBufferTimer - dt);
  coyoteTimer = Math.max(0, coyoteTimer - dt);
  if (playerControl.grounded) coyoteTimer = COYOTE_TIME;

  // --- Velocity: restore and parallel-transport to the new tangent frame ---
  _vel.set(playerControl.velocity.x, playerControl.velocity.y, playerControl.velocity.z);
  if (hasLastNormal) {
    _quat.setFromUnitVectors(lastNormal, _normal);
    _vel.applyQuaternion(_quat);
  }
  lastNormal.copy(_normal);
  hasLastNormal = true;
  liftAgo += dt;

  // --- A mantle in progress owns the body until it is over the edge (unless
  // something else moved it: a checkpoint, a scripted placement) ---
  if (mantle && _pos.distanceTo(mantle.last) > 1) cancelMantle();
  if (mantle) {
    runMantle(dt, playerControl, rigidBody);
    return;
  }

  // --- Input (zeroed when not actively playing) ---
  const playing = gameState.isPlaying;
  const input = playing ? inputManager.getDirection() : { x: 0, z: 0 };
  const holdJump = playing && inputManager.getAction("jump") > 0;
  if (!playing) jumpBufferTimer = 0;

  // Camera-relative tangent basis
  renderer.camera.getWorldDirection(_camFwd);
  _forward.copy(_camFwd).projectOnPlane(_normal);
  if (_forward.lengthSq() < 0.001) {
    // Looking straight along the normal — fall back to the camera's world Y
    // axis (NOT camera.up, which the camera rig keeps equal to the normal)
    _forward.setFromMatrixColumn(renderer.camera.matrixWorld, 1).projectOnPlane(_normal);
  }
  _forward.normalize();
  _right.crossVectors(_forward, _normal).normalize();

  _moveDir.set(0, 0, 0);
  const hasInput = input.x !== 0 || input.z !== 0;
  // How far the stick is pushed (keys are always all the way): a half push
  // walks, a full one runs
  const moveAmount = Math.min(1, Math.hypot(input.x, input.z));
  if (hasInput) {
    _moveDir.addScaledVector(_right, input.x);
    _moveDir.addScaledVector(_forward, -input.z);
    _moveDir.normalize();
  }

  // --- Decompose velocity ---
  let vertical = _vel.dot(_normal);
  _horizontal.copy(_vel).addScaledVector(_normal, -vertical);

  const isSprinting = playing && inputManager.getAction("sprint") > 0 && hasInput && playerControl.oxygen > 0;
  playerControl.isSprinting = isSprinting;
  // Combat stance: holding fire with the cutter. Drives heading (below),
  // the camera's aim handling, and the rig's shooting clips.
  playerControl.isAiming =
    playing && !!playerControl.hasCutter && inputManager.getAction("fire") > 0;
  const targetSpeed = isSprinting ? playerControl.sprintSpeed : playerControl.speed;

  // Frame-rate-independent exponential acceleration toward the target
  // velocity. Releasing input decelerates at a lower rate — a readable skid
  // that preserves momentum instead of stopping on a dime.
  _targetVel.copy(_moveDir).multiplyScalar(targetSpeed * moveAmount);
  // Thrown by a hit: the body carries the throw for a moment before the
  // legs (or the stick) take over again
  const knocked = (playerControl.knocked ?? 0) > 0;
  if (knocked) playerControl.knocked = Math.max(0, playerControl.knocked! - dt);
  // In the air without input the body keeps going (a sprint jump used to
  // stop dead mid-air the moment the stick was let go)
  const accelRate = knocked
    ? 1.5
    : !playerControl.grounded
      ? hasInput
        ? AIR_ACCEL_RATE
        : AIR_DRAG_RATE
      : hasInput
        ? GROUND_ACCEL_RATE
        : GROUND_DECEL_RATE;
  _horizontal.lerp(_targetVel, 1 - Math.exp(-accelRate * dt));

  // --- The roll: the way you're moving, or back if you're standing ---
  dodge.cooldown = Math.max(0, dodge.cooldown - dt);
  dodgeBuffer = Math.max(0, dodgeBuffer - dt);
  if (!playing) dodgeBuffer = 0;
  if (dodgeBuffer > 0 && dodge.left <= 0 && dodge.cooldown <= 0 && playerControl.grounded && !tetherVelocity(_pos)) {
    dodgeBuffer = 0;
    dodge.left = DODGE_TIME;
    dodge.cooldown = DODGE_TIME + DODGE_COOLDOWN;
    if (hasInput) dodgeDir.copy(_moveDir);
    else dodgeDir.copy(_forward).negate();
    events.emit("player:dodge");
  }
  if (dodge.left > 0) {
    dodge.left = Math.max(0, dodge.left - dt);
    const k = 1 - dodge.left / DODGE_TIME;
    const speed = THREE.MathUtils.lerp(DODGE_SPEED, DODGE_END_SPEED, 1 - (1 - k) * (1 - k));
    _horizontal.copy(dodgeDir).projectOnPlane(_normal).normalize().multiplyScalar(speed);
    jumpBufferTimer = 0; // committed: no jumping out of a roll
    playerControl.isSprinting = false;
    playerControl.isAiming = false;
  }
  playerControl.isRolling = dodge.left > 0;

  // --- Mantle: pushing at a ledge within reach, in the air after a jump,
  // or pressing jump at it (or stuck on its edge) from the ground. The
  // capsule's round bottom can catch on the top corner of a face and call
  // that ground, so "grounded" alone can't rule it out ---
  const reaching = playerControl.grounded
    ? jumpBufferTimer > 0 || (liftAgo < 1.5 && blocked)
    : liftAgo < 1.5;
  if (
    playing &&
    reaching &&
    hasInput &&
    dodge.left <= 0 &&
    !tetherVelocity(_pos) &&
    // A jump pressed on the ground climbs only what a jump can't clear (a
    // curb used to turn a hop into a slow haul); stuck on an edge, anything
    tryMantle(_pos, _normal, _moveDir, vertical, collider, rigidBody, playerControl.grounded ? (blocked ? 0.02 : 0.9) : undefined)
  ) {
    events.emit("player:mantle", mantle!.height);
    // Face the way over
    _basisFwd.copy(_moveDir).negate();
    _basisRight.crossVectors(_normal, _basisFwd).normalize();
    _matrix.makeBasis(_basisRight, _normal, _basisFwd);
    targetOrientation.setFromRotationMatrix(_matrix);
    lastHeading.copy(targetOrientation);
    hasHeading = true;
    runMantle(dt, playerControl, rigidBody);
    return;
  }

  // --- Vertical: gravity, jump, jetpack ---
  let isJetpacking = false;
  const grounded = playerControl.grounded;

  if (grounded) {
    vertical = -GROUND_STICK_SPEED;
    // Slope creep: on steep faces (using last tick's KCC contact normal),
    // gravity's tangent component pulls the player downhill, blending in
    // from SLIDE_START and saturating before the KCC's own 65° force-slide.
    if (hasGroundContact) {
      const slopeAngle = Math.acos(
        THREE.MathUtils.clamp(groundContactNormal.dot(_normal), -1, 1),
      );
      const slide = THREE.MathUtils.clamp(
        (slopeAngle - SLIDE_START) / (SLIDE_FULL - SLIDE_START),
        0,
        1,
      );
      if (slide > 0) {
        // Downslope tangent: -normal projected onto the ground plane
        _basisFwd.copy(_normal).negate().projectOnPlane(groundContactNormal);
        if (_basisFwd.lengthSq() > 1e-6) {
          _horizontal.addScaledVector(
            _basisFwd.normalize(),
            GRAVITY * slide * 0.6 * dt,
          );
        }
      }
    }
  } else {
    // Walking off a ledge starts the fall from rest: the downward stick that
    // hugs slopes used to carry over, dropping 0.46 m inside the coyote
    // window instead of 0.16 m and snapping straight into the fall pose
    if (groundedBefore && vertical < 0) vertical = 0;
    vertical -= GRAVITY * dt;
  }
  groundedBefore = grounded;

  const fuel = playerControl.jetpackFuel ?? 0;

  // A held jump stays a jump: the jetpack lights at its top, not partway up
  if (jumpBufferTimer > 0 && (grounded || coyoteTimer > 0)) {
    jumpCut = true;
    vertical = JUMP_SPEED;
    jumpBufferTimer = 0;
    coyoteTimer = 0;
    playerControl.grounded = false;
    liftAgo = 0;
    events.emit("player:jump");
  } else if (
    holdJump &&
    !grounded &&
    fuel > 0 &&
    (wasJetpacking || fuel >= JETPACK_MIN_ENGAGE) &&
    (wasJetpacking || vertical < 1.0)
  ) {
    // Jetpack: hold Space while airborne (engages past the jump's rise).
    // Thrust is an acceleration, so it fights falls before reversing them —
    // catching yourself mid-drop feels like a rocket, not an elevator.
    isJetpacking = true;
    liftAgo = 0;
    vertical = Math.min(vertical + JETPACK_ACCEL * dt, JETPACK_MAX_RISE);
    playerControl.jetpackFuel = Math.max(0, fuel - JETPACK_DRAIN * dt);
  }

  // Fuel regenerates on the ground
  if (grounded && fuel < (playerControl.maxJetpackFuel ?? 100)) {
    playerControl.jetpackFuel = Math.min(playerControl.maxJetpackFuel ?? 100, fuel + JETPACK_REGEN * dt);
  }

  // Let go of jump on the way up: a short hop (the height is in the hand)
  if (jumpCut && !holdJump && !isJetpacking && vertical > 3) {
    vertical *= 0.45;
    jumpCut = false;
  }
  // (the flight's state, not the tick's start: a jump this tick has left the ground)
  if (vertical <= 3 || isJetpacking || playerControl.grounded) jumpCut = false;
  wasJetpacking = isJetpacking;
  playerControl.isJetpacking = isJetpacking;
  audioManager.setJetpackActive(isJetpacking);

  vertical = THREE.MathUtils.clamp(vertical, -TERMINAL_SPEED, TERMINAL_SPEED);

  // The Heart's breath pushes the player along the ground (an extra
  // movement this tick, taken back out of the stored velocity below)
  // ...and the Warden's inhale draws them toward it the same way
  const gust = windAt(_pos, _wind);
  const breath = wardenPullAt(_pos, _breath);
  let push: THREE.Vector3 | null = null;
  if (gust || breath) {
    push = _push.set(0, 0, 0);
    if (gust) push.add(gust);
    if (breath) push.add(breath);
    _horizontal.add(push);
  }

  // The tether reels the player in: it replaces walking, gravity and jumps
  const pull = tetherVelocity(_pos);
  if (pull) {
    _horizontal.copy(pull).projectOnPlane(_normal);
    vertical = pull.dot(_normal);
  }
  // On the line the player can be dragged up a cliff face; on foot the
  // usual slope limits apply
  if (!!pull !== tetherClimbing) {
    tetherClimbing = !!pull;
    kcc.setMaxSlopeClimbAngle(THREE.MathUtils.degToRad(pull ? 89 : 55));
    kcc.setMinSlopeSlideAngle(THREE.MathUtils.degToRad(pull ? 89.5 : 65));
  }

  // --- Move through the kinematic character controller ---
  // On walkable ground the stick-down presses into the ground along its own
  // normal. Pressed straight down instead, it cancelled the uphill part of
  // a step: from a standstill on anything over ~25° the walk could never
  // build up speed again (stopped on a hill, or at the foot of the ramp).
  const stickToSlope =
    grounded && vertical < 0 && !pull && hasGroundContact && groundContactNormal.dot(_normal) > Math.cos(SLIDE_START);
  _vel.copy(_horizontal).addScaledVector(stickToSlope ? groundContactNormal : _normal, vertical);

  kcc.setUp({ x: _normal.x, y: _normal.y, z: _normal.z });
  if (vertical > 0.1) {
    kcc.disableSnapToGround();
  } else {
    kcc.enableSnapToGround(0.5);
  }

  // EXCLUDE_SENSORS is load-bearing: beacon/hazard proximity sensors are big
  // invisible balls — without the filter the KCC treats them as solid walls
  // and the player physically can't reach anything with a trigger radius.
  // The group filter drops debris chunks: a pebble must never be a wall.
  kcc.computeColliderMovement(
    collider,
    {
      x: _vel.x * dt,
      y: _vel.y * dt,
      z: _vel.z * dt,
    },
    RAPIER.QueryFilterFlags.EXCLUDE_SENSORS,
    // Creatures are solid (GROUP_CREATURE stays in), mites and debris not
    interactionGroups(GROUP_PLAYER, ALL_GROUPS & ~GROUP_DEBRIS & ~GROUP_HITBOX),
  );

  // Capture the steepest ground-like contact for next tick's slope creep.
  // The normal's sign convention varies with which side reported it, so
  // orient every candidate to point away from the planet before comparing.
  hasGroundContact = false;
  let bestUp = 1.1;
  for (let i = 0; i < kcc.numComputedCollisions(); i++) {
    const col = kcc.computedCollision(i);
    if (!col || !col.normal1) continue;
    const n = col.normal1;
    let up = n.x * _normal.x + n.y * _normal.y + n.z * _normal.z;
    let sx = n.x;
    let sy = n.y;
    let sz = n.z;
    if (up < 0) {
      up = -up;
      sx = -sx;
      sy = -sy;
      sz = -sz;
    }
    // Ground-like (not a wall), and steeper than what we have
    if (up > 0.15 && up < bestUp) {
      groundContactNormal.set(sx, sy, sz);
      bestUp = up;
      hasGroundContact = true;
    }
  }

  // What is underfoot: the first thing straight down from the body (the
  // controller's contacts include walls and step edges; this is what the
  // feet are over). Off any registered collider the ground is the
  // terrain: rock where it is painted bare rock, dust everywhere else.
  _footRay.origin = { x: _pos.x, y: _pos.y, z: _pos.z };
  _footRay.dir = { x: -_normal.x, y: -_normal.y, z: -_normal.z };
  const under = physicsManager.world.castRay(_footRay, FOOT_PROBE, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, FOOT_GROUPS, undefined, rigidBody);
  setFooting(under ? under.collider.handle : null, () => {
    const slope = hasGroundContact ? 1 - Math.max(0, groundContactNormal.dot(_normal)) : 0;
    return terrainRockAt(_normal, slope) > 0.5 ? "rock" : "dust";
  });
  const moved = kcc.computedMovement();
  // Pushing and not getting there (for the mantle next tick)
  {
    const want = _horizontal.length() * dt;
    const got = Math.sqrt(Math.max(0, moved.x * moved.x + moved.y * moved.y + moved.z * moved.z - (moved.x * _normal.x + moved.y * _normal.y + moved.z * _normal.z) ** 2));
    blocked = hasInput && want > 0.02 && got < want * 0.35;
  }
  // Standing still on walkable ground: no drift. Pressing the ground with
  // the stick-down speed made the controller slide that push along any
  // tilt, the slide was stored as velocity and fed back every tick, and an
  // idle player crept downhill (2.5 m in 10 s on the near-flat pad).
  // Steep faces still creep (the slope code above), and walking is untouched.
  let settled = false;
  if (grounded && kcc.computedGrounded() && !hasInput && !pull && !push && !isJetpacking) {
    const slope = hasGroundContact
      ? Math.acos(THREE.MathUtils.clamp(groundContactNormal.dot(_normal), -1, 1))
      : 0;
    if (slope < SLIDE_START && _horizontal.lengthSq() < 0.6 * 0.6) {
      // Stand still. Only an upward part survives (the controller lifting
      // out of the ground): keeping the downward part of a slide, without
      // its sideways part, pressed the player into the slope a little every
      // tick until they tunnelled through it.
      const along = Math.max(0, moved.x * _normal.x + moved.y * _normal.y + moved.z * _normal.z);
      moved.x = _normal.x * along;
      moved.y = _normal.y * along;
      moved.z = _normal.z * along;
      settled = true;
    }
  }
  rigidBody.setNextKinematicTranslation({
    x: _pos.x + moved.x,
    y: _pos.y + moved.y,
    z: _pos.z + moved.z,
  });
  playerControl.grounded = kcc.computedGrounded();

  // Landing impact: airborne → grounded while falling fast enough.
  // Consumers (camera shake, dust burst, thud SFX) scale with the speed.
  if (!grounded && playerControl.grounded && vertical < -LANDING_EVENT_SPEED) {
    events.emit("player:land", -vertical);
    // A long fall cracks the suit (about 15 m and more); the jetpack brakes it
    if (-vertical > FALL_SAFE_SPEED && gameState.isPlaying) {
      const before = playerControl.oxygen;
      const loss = (-vertical - FALL_SAFE_SPEED) * FALL_DAMAGE * damageMultiplier();
      playerControl.oxygen = Math.max(0, before - loss);
      events.emit("player:oxygen:changed", playerControl.oxygen, playerControl.maxOxygen);
      events.emit("o2:delta", playerControl.oxygen - before);
      reportLoss("fall", before - playerControl.oxygen);
      events.emit("log:message", "HARD LANDING — SUIT DAMAGED", "danger");
      if (playerControl.oxygen <= 0) endRun("THE FALL CRACKED THE SUIT");
    }
  }

  charDiag.ticks++;
  charDiag.desired = { x: _vel.x * dt, y: _vel.y * dt, z: _vel.z * dt };
  charDiag.moved = { x: moved.x, y: moved.y, z: moved.z };
  charDiag.vertical = vertical;
  charDiag.grounded = playerControl.grounded;
  charDiag.camForward = { x: _camFwd.x, y: _camFwd.y, z: _camFwd.z };

  // Keep the physics capsule upright along the surface normal
  _upright.setFromUnitVectors(UP, _normal);
  rigidBody.setNextKinematicRotation(_upright);

  // Store velocity: horizontal from what the KCC actually allowed (so we
  // don't accumulate speed while pushing into a wall), vertical from the sim.
  _vel.set(moved.x / dt, moved.y / dt, moved.z / dt);
  const actualVertical = _vel.dot(_normal);
  _horizontal.copy(_vel).addScaledVector(_normal, -actualVertical);
  if (push && !pull) _horizontal.sub(push); // the wind (or the Warden) moved them; it isn't their speed
  if (settled) _horizontal.set(0, 0, 0);
  // A push out of something (a body landing on the player, a wedge in the
  // rock) is a jump in position, not a speed: never carry more than a
  // sprint and a throw on into the next tick
  if (!pull && _horizontal.lengthSq() > MAX_CARRY * MAX_CARRY) _horizontal.setLength(MAX_CARRY);
  if (playerControl.grounded) vertical = -GROUND_STICK_SPEED;

  playerControl.velocity.x = _horizontal.x + _normal.x * vertical;
  playerControl.velocity.y = _horizontal.y + _normal.y * vertical;
  playerControl.velocity.z = _horizontal.z + _normal.z * vertical;

  // --- Visual heading target (consumed at render time) ---
  // Aiming overrides movement: the character squares up to the camera so the
  // gun points where the shots actually go (the hitscan is camera-driven).
  // Without this you could visibly fire over your own shoulder — the beam
  // left the cutter pointing one way and hit something behind you.
  if (dodge.left > 0) {
    _basisFwd.copy(dodgeDir).projectOnPlane(_normal).normalize().negate();
    _basisRight.crossVectors(_normal, _basisFwd).normalize();
    _matrix.makeBasis(_basisRight, _normal, _basisFwd);
    targetOrientation.setFromRotationMatrix(_matrix);
    lastHeading.copy(targetOrientation);
    hasHeading = true;
  } else if (playerControl.isAiming) {
    _basisFwd.copy(_forward).negate(); // mesh faces -Z; _forward is the tangent camera fwd
    _basisRight.crossVectors(_normal, _basisFwd).normalize();
    _matrix.makeBasis(_basisRight, _normal, _basisFwd);
    targetOrientation.setFromRotationMatrix(_matrix);
    lastHeading.copy(targetOrientation);
    hasHeading = true;
  } else if (hasInput) {
    // The mesh faces -Z internally, so the basis forward is the negated move direction
    _basisFwd.copy(_moveDir).negate();
    _basisRight.crossVectors(_normal, _basisFwd).normalize();
    _matrix.makeBasis(_basisRight, _normal, _basisFwd);
    targetOrientation.setFromRotationMatrix(_matrix);
    lastHeading.copy(targetOrientation);
    hasHeading = true;
  } else if (hasHeading) {
    // Standing still: keep the last heading but re-align it to the current normal
    _basisFwd.set(0, 0, 1).applyQuaternion(lastHeading).projectOnPlane(_normal);
    if (_basisFwd.lengthSq() > 0.001) {
      _basisFwd.normalize();
      _basisRight.crossVectors(_normal, _basisFwd).normalize();
      _matrix.makeBasis(_basisRight, _normal, _basisFwd);
      targetOrientation.setFromRotationMatrix(_matrix);
      lastHeading.copy(targetOrientation);
    } else {
      targetOrientation.copy(_upright);
    }
  } else {
    targetOrientation.copy(_upright);
  }
}

/** One tick of a mantle: the body follows its path, nothing else moves it. */
function runMantle(
  dt: number,
  playerControl: NonNullable<ReturnType<typeof getPlayer>>["playerControl"],
  rigidBody: RAPIER.RigidBody,
) {
  const m = mantle!;
  const going = stepMantle(dt, _mantlePos);
  rigidBody.setNextKinematicTranslation({ x: _mantlePos.x, y: _mantlePos.y, z: _mantlePos.z });
  _upright.setFromUnitVectors(UP, _normal);
  rigidBody.setNextKinematicRotation(_upright);
  jumpBufferTimer = 0;
  wasJetpacking = false;
  playerControl.isSprinting = false;
  playerControl.isAiming = false;
  playerControl.isJetpacking = false;
  playerControl.isMantling = going;
  audioManager.setJetpackActive(false);
  if (going) {
    playerControl.velocity.x = playerControl.velocity.y = playerControl.velocity.z = 0;
    playerControl.grounded = false;
    return;
  }
  // Over the edge: walk on with a little of the haul's momentum
  _normal.copy(_mantlePos).normalize();
  _horizontal.copy(m.dir).projectOnPlane(_normal).normalize().multiplyScalar(2.4);
  playerControl.velocity.x = _horizontal.x - _normal.x * GROUND_STICK_SPEED;
  playerControl.velocity.y = _horizontal.y - _normal.y * GROUND_STICK_SPEED;
  playerControl.velocity.z = _horizontal.z - _normal.z * GROUND_STICK_SPEED;
  playerControl.grounded = true;
  liftAgo = 9;
  blocked = false;
  events.emit("player:land", 4);
}

const getPlayer = () => queries.player.first;

/**
 * Render-phase visuals: smooth mesh rotation toward the heading and drive
 * the astronaut pose rig. Runs with the render delta for smoothness.
 */
export function updateCharacterVisuals(delta: number) {
  const player = queries.player.first;
  if (!player) return;

  const { playerControl, object3d } = player;
  if (!object3d) return;

  // Aiming snaps the turn-to-camera faster than the walk heading blends —
  // a slow 180° while firing read as the gun lagging the crosshair.
  const aiming = !!playerControl.isAiming;
  const rolling = !!playerControl.isRolling;
  object3d.quaternion.slerp(
    targetOrientation,
    1 - Math.exp(-(aiming || rolling ? 26 : 14) * delta),
  );

  const rig = object3d.userData.rig as PlayerRig | undefined;
  if (!rig) return;

  // Derive pose state from simulation velocity
  _vel.set(playerControl.velocity.x, playerControl.velocity.y, playerControl.velocity.z);
  _normal.copy(object3d.position).normalize();
  const verticalSpeed = _vel.dot(_normal);
  _horizontal.copy(_vel).addScaledVector(_normal, -verticalSpeed);
  const horizontalSpeed = _horizontal.length();

  // Backpedaling: moving against the facing (only meaningful while aiming,
  // when facing is camera-locked) — selects the Run_Back clip.
  _basisFwd.set(0, 0, -1).applyQuaternion(object3d.quaternion);
  const backpedaling =
    aiming && horizontalSpeed > 0.5 && _horizontal.dot(_basisFwd) < -0.3 * horizontalSpeed;

  firedAgo += delta;
  hurtAgo += delta;
  airTime = playerControl.grounded ? 0 : airTime + delta;
  // The music's fight layer, and low air closing in on the sound
  const live = gameState.isPlaying && !isSimPaused();
  const air = playerControl.oxygen / (playerControl.maxOxygen || 100);
  audioManager.updateLayers(delta, fight.intensity, air, live, fight.on, gameState.isPlaying && isSimPaused());
  // Breathing: how hard the body is working, and the air left
  if (live) {
    const effort = rolling || playerControl.isSprinting
      ? 1
      : playerControl.isJetpacking
        ? 0.75
        : horizontalSpeed > 0.5
          ? 0.3
          : aiming
            ? 0.25
            : 0;
    audioManager.breathe(delta, effort, air);
  }
  const footstep = updatePlayerRig(
    rig,
    {
      horizontalSpeed,
      verticalSpeed,
      grounded: playerControl.grounded,
      isSprinting: !!playerControl.isSprinting,
      isJetpacking: !!playerControl.isJetpacking,
      hasCutter: !!playerControl.hasCutter,
      isAiming: aiming,
      backpedaling,
      firing: firedAgo < 0.3,
      rolling,
      hurt: hurtAgo < HIT_TIME,
      dead: downed,
      mantling: mantleProgress() >= 0,
      airTime,
    },
    delta,
  );
  // Hauling over an edge: the body leans in over it and straightens up
  const mp = mantleProgress();
  rig.root.rotation.x = mp >= 0 ? -0.42 * Math.sin(Math.PI * Math.min(1, mp * 1.15)) : 0;
  if (footstep) events.emit("player:footstep", horizontalSpeed);
}
