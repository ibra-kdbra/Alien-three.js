import * as THREE from "three";
import { Object3D } from "three";
import RAPIER from "@dimforge/rapier3d-compat";

// Define all possible components an entity can have
export type Entity = {
  // Identify the entity (optional, but good for debugging)
  name?: string;

  // The 3D Object representing the entity in the Three.js scene
  object3d?: Object3D;

  // The physics body representing the entity in Rapier
  rigidBody?: RAPIER.RigidBody;
  collider?: RAPIER.Collider;
  characterController?: RAPIER.KinematicCharacterController;

  // Tag components (booleans)
  isPlayer?: boolean;
  isDebris?: boolean;
  isVehicle?: boolean;
  isPlanet?: boolean;
  isBeacon?: boolean;
  isHazard?: boolean;
  isDropship?: boolean;
  isPickup?: boolean;
  isCreature?: boolean;

  dropship?: {
    activated: boolean;
    extractionActive: boolean;
    landingPadPos: { x: number; y: number; z: number };
  };

  // Data components
  health?: { current: number; max: number };
  playerControl?: {
    speed: number;
    sprintSpeed: number;
    jumpForce: number;
    grounded: boolean;
    yaw?: number;
    pitch?: number;
    velocity: { x: number; y: number; z: number }; // Used to store momentum for KCC
    cameraMode?: "Explore" | "Focus";
    oxygen: number;
    maxOxygen: number;
    isSprinting?: boolean;
    jetpackFuel?: number;
    maxJetpackFuel?: number;
    isJetpacking?: boolean;
    hasCutter?: boolean; // arc cutter salvaged at the supply cache
    hasTether?: boolean; // tether rig from the pilot's lander (Chapter 2)
    isAiming?: boolean; // fire held with the cutter — combat stance
    isRolling?: boolean; // mid dodge roll
    /** Seconds left of being thrown by a hit: the legs don't steer yet. */
    knocked?: number;
    /** Hauling up over a ledge (Mantle.ts). */
    isMantling?: boolean;
  };

  // Respawn anchor + kill-radius for fell-through-world recovery
  spawnPoint?: { x: number; y: number; z: number; safeRadius: number };

  // Beacon data
  beacon?: {
    collected: boolean;
    signalBoost: number;
    pulsePhase: number;
    booting?: boolean; // arena wave in progress; node comes online when it's cleared
  };

  // Collectible: oxygen canister or a Meridian crew data pad
  pickup?: {
    amount: number; // oxygen restored on collect
    collected: boolean;
    bobPhase: number;
    kind?: "o2" | "datapad";
    loreIndex?: number; // index into the data-pad lore table
    /** Thrown out of a dying creature: its velocity until it lands (world, m/s). */
    toss?: { x: number; y: number; z: number };
    /** Seconds since it was thrown. */
    airborne?: number;
    /** Being drawn in to the suit: its velocity, and for how long. */
    vel?: { x: number; y: number; z: number };
    pull?: number;
  };

  // Storm-spawn: crystalline creatures that drain O₂ on contact (skitter),
  // lob corrosive bolts from range (spitter), or slam in close (brute)
  creature?: {
    kind: "skitter" | "spitter" | "brute" | "stalker" | "burrower" | "mite" | "warden" | "pillar";
    minionsSpawned?: boolean; // brute: called reinforcements at half HP
    hp: number;
    maxHp: number;
    state:
      | "burrow"
      | "hunt"
      | "telegraph"
      | "lunge"
      | "windup"
      | "retreat"
      | "stunned"
      | "dying"
      /** Burrower: moving under the ground; exposed: up after it erupts. */
      | "tunnel"
      | "exposed"
      /** Warden: rooted behind its pillars' shield. */
      | "shielded"
      /** Brute: spent after a slam, rooted, its core open (takes double). */
      | "recover"
      /** Warden, last phase: drawing the air toward it (tell, then pull). */
      | "inhale"
      /** Warden, first phase: rooted, driving a line of crystal through the ground. */
      | "crystal";
    stateTime: number; // seconds in the current state
    speed: number;
    phase: number; // animation phase offset
    lungeDir?: { x: number; y: number; z: number };
    /** Skitter: this lunge has already bitten (once per lunge). */
    bitten?: boolean;
    /** Seconds it has wanted to move and couldn't (wedged in rock). */
    stuckFor?: number;
    /** Knocked back by a hit: seconds left, and which way (world). */
    flinch?: number;
    flinchDir?: { x: number; y: number; z: number };
    hitFlash: number; // seconds of damage flash remaining
    spitCooldown?: number; // spitter: seconds until it can wind up again

    // --- Set by the wave director (WaveDirector.ts) each tick ---
    /** Has it found the player? Unaware creatures search, they don't beeline. */
    engaged?: boolean;
    /** Where it last saw or heard the player (searching heads here). */
    lastKnown?: { x: number; y: number; z: number };
    /** Seconds since it last perceived the player. */
    unseenFor?: number;
    /** Where it should be heading this tick (a surface point). */
    goal?: { x: number; y: number; z: number };
    /** Allowed to close in and attack (at most two skitters at once). */
    token?: boolean;
    /** Seconds before it may take an attack token again. */
    tokenCooldown?: number;
    /** Retreated once already (hurt creatures fall back once). */
    retreated?: boolean;
    /** Spawn group, for the regroup when a wave loses half its number. */
    wave?: number;
    /** The fight it surfaced into (a relay or console boot); see openFightGate. */
    gate?: number;
    /** Brute: this slam is a leap, from and to these points. */
    leap?: boolean;
    leapFrom?: { x: number; y: number; z: number };
    leapTo?: { x: number; y: number; z: number };
    /** Heavy: where the committed slam will land (the locked ring). */
    slamAt?: { x: number; y: number; z: number };
    /** Brute: seconds since its last slam; seconds of its current recovery. */
    sinceSlam?: number;
    recoverFor?: number;
    /** Spitter: the ring angle it is moving to after a shot. */
    perch?: number;
    /** Stunned by the pulse for this long. */
    stunFor?: number;
    /** Stalkers: seconds left forced visible (sonar, hit, stun). */
    revealed?: number;
    /** Stalkers: moving or holding still, and for how long. */
    stalkMoving?: boolean;
    stalkTimer?: number;
    /** Sinks back into the rock without dropping anything (storm's end). */
    vanish?: boolean;
    /** Burrower: where the eruption will come up. */
    tellAt?: { x: number; y: number; z: number };
    /** Warden: the furthest phase reached (1–3), and whether it is shielded. */
    phaseReached?: number;
    shielded?: boolean;
    /** Warden: seconds to its next shockwave (phase 2) and whether it is gathering it; to its next inhale (phase 3). */
    quakeIn?: number;
    quakeTold?: boolean;
    inhaleIn?: number;
    /** Warden: seconds to its next crystal line (phase 1). */
    lineIn?: number;
  };

  // Hazard data
  hazard?: {
    drainRate: number; // oxygen drain per second
    radius: number;
    pulsePhase: number;
  };

  // Animation components
  animation?: {
    mixer: THREE.AnimationMixer;
    actions: Record<string, THREE.AnimationAction>;
    currentAction?: string;
  };

  // Particle emitter
  particles?: {
    emitter: THREE.Points;
    velocities: Float32Array;
    lifetimes: Float32Array;
    maxLifetime: number;
    spawnRate: number;
    active: boolean;
  };
};
