import * as THREE from "three";
import RAPIER from "@dimforge/rapier3d-compat";
import { world } from "../World";
import { renderer } from "../../core/Renderer";
import { physicsManager } from "../../managers/PhysicsManager";
import { createPlayerVisual } from "./PlayerRig";

export function createPlayer(position: { x: number; y: number; z: number }) {
  // Container group — holds the mesh with its offset
  const container = new THREE.Group();

  // 1. Visual mesh: the GLB astronaut when the asset loaded, the procedural
  // primitive rig otherwise (same contract either way — see PlayerRig.ts).
  // Root is at the feet; the capsule (half-height 0.5 + radius 0.3) is
  // centered on the container, so the feet sit at -0.8.
  const { model: mesh, rig } = createPlayerVisual();
  mesh.position.y = -0.8;
  container.userData.rig = rig;

  // Soft cool key from the visor side, so the suit reads on the planet's
  // night side. (Every point light is paid for by every lit pixel on
  // screen, so the scene keeps four: this, the jetpack, the live relay and
  // the cutter's flash.)
  // (A metre out and above, not at the glass: that close it washed the face
  // behind the visor out to white.)
  const visorLight = new THREE.PointLight(0x6ab4ff, 1.6, 7);
  visorLight.position.set(0, 2.1, -1.1);
  visorLight.castShadow = false;
  mesh.add(visorLight);

  container.add(mesh);
  renderer.scene.add(container);

  // 2. Setup Kinematic Position-Based Rigidbody
  const rigidBodyDesc = RAPIER.RigidBodyDesc.kinematicPositionBased()
    .setTranslation(position.x, position.y, position.z);

  const rigidBody = physicsManager.world.createRigidBody(rigidBodyDesc);

  // Capsule: half-height 0.5, radius 0.3
  const colliderDesc = RAPIER.ColliderDesc.capsule(0.5, 0.3)
    .setFriction(0.1)
    .setRestitution(0.0);

  const collider = physicsManager.world.createCollider(colliderDesc, rigidBody);

  // 4. Setup Kinematic Character Controller (KCC)
  const characterController = physicsManager.world.createCharacterController(0.02);
  characterController.setSlideEnabled(true);
  characterController.enableAutostep(0.5, 0.2, true);
  characterController.enableSnapToGround(0.5);
  characterController.setMaxSlopeClimbAngle(THREE.MathUtils.degToRad(55));
  characterController.setMinSlopeSlideAngle(THREE.MathUtils.degToRad(65));
  characterController.setApplyImpulsesToDynamicBodies(true);
  // Pushes loose cargo like a suited body would, not like a feather
  characterController.setCharacterMass(85);

  const spawnRadius = Math.sqrt(
    position.x * position.x + position.y * position.y + position.z * position.z,
  );

  return world.add({
    name: "Player",
    isPlayer: true,
    object3d: container,
    rigidBody,
    collider,
    characterController,
    spawnPoint: {
      x: position.x,
      y: position.y,
      z: position.z,
      safeRadius: spawnRadius * 0.55,
    },
    playerControl: {
      speed: 7.0,
      sprintSpeed: 12.0,
      jumpForce: 7.5,
      grounded: false,
      velocity: { x: 0, y: 0, z: 0 },
      oxygen: 100,
      maxOxygen: 100,
      jetpackFuel: 100,
      maxJetpackFuel: 100,
    },
    health: { current: 100, max: 100 },
  });
}
