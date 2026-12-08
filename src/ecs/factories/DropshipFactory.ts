import * as THREE from "three";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { world } from "../World";
import { renderer } from "../../core/Renderer";
import { physicsManager } from "../../managers/PhysicsManager";
import { getPlanetHeight } from "./PlanetFactory";
import { hullTexture, deckTexture } from "../../utils/ProceduralTexture";
import RAPIER from "@dimforge/rapier3d-compat";

/**
 * Creates the Sci-Fi Landing Pad and the procedurally constructed Dropship at the North Pole.
 */
/** The deck stands this far above the mesa: a platform you step up onto. */
export const PAD_DECK = 0.45;
const PAD_RADIUS = 8.0;
const PAD_FOOT = 9.6; // the skirt's radius where it meets the ground

export function createLandingZone(planetRadius: number) {
  const spawnDir = new THREE.Vector3(0, 1, 0); // North Pole
  const height = getPlanetHeight(spawnDir, planetRadius);
  // The group's origin is the ground at the pad's centre. The old pad sat
  // 5 cm BELOW the terrain there, so the ground showed through the middle
  // of the deck and the player walked on dirt, not on the pad.
  const position = spawnDir.clone().multiplyScalar(height);

  const padGroup = new THREE.Group();
  padGroup.position.copy(position);

  // 1. A raised deck on a sloped skirt that beds into the ground: the
  // planet curves away under a flat pad, so the skirt reaches 0.45 m below
  // the ground to meet it all round (the edge drops ~16 cm over 8 m).
  const skirtH = PAD_DECK + 0.45;
  const padGeo = new THREE.CylinderGeometry(PAD_RADIUS, PAD_FOOT, skirtH, 48);
  padGeo.translate(0, PAD_DECK - skirtH / 2, 0);
  const deck = deckTexture();
  const padTopMat = new THREE.MeshStandardMaterial({
    map: deck.map,
    bumpMap: deck.bump,
    bumpScale: 0.02,
    color: 0x8c8a84, // weathered: the painted markings sun-faded, not fresh
    roughness: 0.78,
    metalness: 0.4,
  });
  const padSideMat = new THREE.MeshStandardMaterial({
    color: 0x39404a,
    roughness: 0.75,
    metalness: 0.5,
  });
  const padMesh = new THREE.Mesh(padGeo, [padSideMat, padTopMat, padSideMat]);
  padMesh.receiveShadow = true;
  padMesh.castShadow = true;
  padGroup.add(padMesh);

  // Neon glowing ring around the pad
  const ringGeo = new THREE.TorusGeometry(7.8, 0.08, 8, 48);
  const ringMat = new THREE.MeshBasicMaterial({
    color: 0x2c6a62, // a dim guide strip, not a neon ring
    transparent: true,
    opacity: 0.6,
  });
  const ring = new THREE.Mesh(ringGeo, ringMat);
  ring.rotation.x = -Math.PI / 2;
  ring.position.y = PAD_DECK + 0.01;
  padGroup.add(ring);

  // Landing lights around the pad rim — emissive only (no PointLights), so
  // the pad reads from any distance/side without lighting cost.
  const lampGeo = new THREE.SphereGeometry(0.14, 8, 8);
  const lampMat = new THREE.MeshStandardMaterial({ color: 0x1a1812, emissive: 0xffcc55, emissiveIntensity: 0.5, roughness: 0.25 });
  for (let i = 0; i < 8; i++) {
    const angle = (i / 8) * Math.PI * 2;
    const lamp = new THREE.Mesh(lampGeo, lampMat);
    lamp.position.set(Math.cos(angle) * 7.4, PAD_DECK + 0.07, Math.sin(angle) * 7.4);
    padGroup.add(lamp);
  }

  // 2. Procedural Dropship Model Group
  const shipGroup = new THREE.Group();
  shipGroup.position.y = PAD_DECK; // stands on the deck

  // Cabin — riveted hull plating
  const hull = hullTexture();
  const cabinGeo = new RoundedBoxGeometry(3.0, 2.0, 5.0, 3, 0.12); // no razor edges
  const cabinMat = new THREE.MeshStandardMaterial({
    map: hull.map,
    bumpMap: hull.bump,
    bumpScale: 0.015,
    color: 0xa9aaa6,
    roughness: 0.55,
    metalness: 0.6,
  });
  const cabin = new THREE.Mesh(cabinGeo, cabinMat);
  cabin.position.y = 1.0;
  cabin.castShadow = true;
  shipGroup.add(cabin);

  // Smoked cockpit glass: it reflects the sky rather than glowing blue
  const visorGeo = new THREE.BoxGeometry(2.4, 0.8, 1.2);
  const visorMat = new THREE.MeshPhysicalMaterial({
    color: 0x0a0e12,
    roughness: 0.04,
    metalness: 0.0,
    clearcoat: 1.0,
    clearcoatRoughness: 0.03,
    envMapIntensity: 2.2,
  });
  const visor = new THREE.Mesh(visorGeo, visorMat);
  visor.position.set(0, 1.2, 2.0);
  visor.castShadow = true;
  shipGroup.add(visor);

  // Left & Right Wings — same plating, darker tint
  const wingGeo = new RoundedBoxGeometry(1.2, 0.6, 3.5, 3, 0.08);
  const wingMat = new THREE.MeshStandardMaterial({
    map: hull.map,
    bumpMap: hull.bump,
    bumpScale: 0.015,
    color: 0x9aa3b2,
    roughness: 0.5,
    metalness: 0.7,
  });
  const leftWing = new THREE.Mesh(wingGeo, wingMat);
  leftWing.position.set(-2.0, 0.8, -0.5);
  leftWing.castShadow = true;
  shipGroup.add(leftWing);

  const rightWing = leftWing.clone();
  rightWing.position.x = 2.0;
  shipGroup.add(rightWing);

  // Left & Right Engine Boosters
  const engGeo = new THREE.CylinderGeometry(0.7, 0.7, 2.2, 16);
  const engMat = new THREE.MeshStandardMaterial({
    color: 0x3d4652,
    roughness: 0.55,
    metalness: 0.85,
  });
  const leftEng = new THREE.Mesh(engGeo, engMat);
  leftEng.rotation.x = -Math.PI / 2;
  leftEng.position.set(-2.0, 0.8, -1.8);
  leftEng.castShadow = true;
  shipGroup.add(leftEng);

  const rightEng = leftEng.clone();
  rightEng.position.x = 2.0;
  shipGroup.add(rightEng);

  // Rocket Nozzles
  const nozzleGeo = new THREE.CylinderGeometry(0.5, 0.4, 0.4, 16);
  const nozzleMat = new THREE.MeshBasicMaterial({
    color: 0x0f3b4c, // Dim blue at start (off)
  });
  const leftNozzle = new THREE.Mesh(nozzleGeo, nozzleMat);
  leftNozzle.rotation.x = -Math.PI / 2;
  leftNozzle.position.set(-2.0, 0.8, -3.0);
  shipGroup.add(leftNozzle);

  const rightNozzle = leftNozzle.clone();
  rightNozzle.position.x = 2.0;
  shipGroup.add(rightNozzle);

  padGroup.add(shipGroup);
  renderer.scene.add(padGroup);

  // Store references in userData for animation / activation checks
  // (The engines glow through the nozzle material: point lights here cost
  // every lit pixel on screen, even switched off.)
  shipGroup.userData = {
    leftNozzle,
    rightNozzle,
  };

  // 3. Fixed physical collider for the landing pad
  const rigidBodyDesc = RAPIER.RigidBodyDesc.fixed().setTranslation(
    position.x,
    position.y,
    position.z,
  );
  const rigidBody = physicsManager.world.createRigidBody(rigidBodyDesc);

  // A solid convex frustum, exactly the visible deck and skirt (a
  // trimesh is hollow: the KCC could catch on its inside edges)
  const padHull = RAPIER.ColliderDesc.convexHull(new Float32Array(padGeo.getAttribute("position").array));
  if (padHull) physicsManager.world.createCollider(padHull, rigidBody);

  // Solid hull for the ship itself — without these the player wades straight
  // through the cabin. (Static; by the time the launch animation moves the
  // visual ship, the player has boarded and the run is over.)
  const shipY = PAD_DECK; // shipGroup offset above the pad origin
  physicsManager.world.createCollider(
    RAPIER.ColliderDesc.cuboid(1.5, 1.0, 2.5).setTranslation(0, shipY + 1.0, 0),
    rigidBody,
  );
  physicsManager.world.createCollider(
    RAPIER.ColliderDesc.cuboid(0.6, 0.35, 1.9).setTranslation(-2.0, shipY + 0.8, -0.9),
    rigidBody,
  );
  physicsManager.world.createCollider(
    RAPIER.ColliderDesc.cuboid(0.6, 0.35, 1.9).setTranslation(2.0, shipY + 0.8, -0.9),
    rigidBody,
  );

  return world.add({
    name: "Dropship",
    isDropship: true,
    object3d: padGroup,
    rigidBody,
    dropship: {
      activated: false,
      extractionActive: false,
      landingPadPos: { x: position.x, y: position.y, z: position.z },
    },
  });
}
