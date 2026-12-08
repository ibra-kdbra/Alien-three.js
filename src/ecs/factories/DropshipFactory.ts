import * as THREE from "three";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { world } from "../World";
import { renderer } from "../../core/Renderer";
import { physicsManager } from "../../managers/PhysicsManager";
import { getPlanetHeight } from "./PlanetFactory";
import { deckTexture } from "../../utils/ProceduralTexture";
import { buildDropship, blinkNavLights, type NavLight } from "./DropshipModel";
import RAPIER from "@dimforge/rapier3d-compat";

/**
 * Creates the Sci-Fi Landing Pad and the procedurally constructed Dropship at the North Pole.
 */
/** The deck stands this far above the mesa: a platform you step up onto. */
export const PAD_DECK = 0.45;
const PAD_RADIUS = 8.0;
const PAD_FOOT = 9.6; // the skirt's radius where it meets the ground
const LAMP_COUNT = 12;

/** What the landing site animates: the rim lamps and the ship's nav lights. */
const site: { lamps: THREE.MeshStandardMaterial[]; lights: NavLight[] } = { lamps: [], lights: [] };

/**
 * Render tick: a chase round the rim (fast and all together once the
 * evacuation opens the pad), the ship blinking its nav lights.
 */
export function updateLandingSiteVisuals(elapsed: number, extraction: boolean) {
  const n = site.lamps.length;
  for (let i = 0; i < n; i++) {
    const phase = elapsed * (extraction ? 6 : 1.6) - (i / n) * Math.PI * 2;
    const k = Math.max(0, Math.cos(phase)) ** (extraction ? 2 : 10);
    site.lamps[i].emissiveIntensity = extraction ? 0.6 + 2.4 * k : 0.35 + 1.6 * k;
  }
  blinkNavLights(site.lights, elapsed);
}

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

  // Landing lights round the rim: emissive only (no PointLights), each its
  // own material so a slow chase can run round the ring
  const lampGeo = new THREE.SphereGeometry(0.14, 8, 8);
  for (let i = 0; i < LAMP_COUNT; i++) {
    const angle = (i / LAMP_COUNT) * Math.PI * 2;
    const mat = new THREE.MeshStandardMaterial({ color: 0x1a1812, emissive: 0xffcc55, emissiveIntensity: 0.5, roughness: 0.25 });
    const lamp = new THREE.Mesh(lampGeo, mat);
    lamp.position.set(Math.cos(angle) * 7.4, PAD_DECK + 0.07, Math.sin(angle) * 7.4);
    padGroup.add(lamp);
    site.lamps.push(mat);
  }

  // 2. The ship
  const model = buildDropship();
  const shipGroup = model.group;
  shipGroup.position.y = PAD_DECK; // stands on the deck
  padGroup.add(shipGroup);
  site.lights = model.lights;

  // A fuel line snaking across the deck from a tank at the rim to the port pod
  const tank = new THREE.Mesh(
    new RoundedBoxGeometry(0.9, 1.0, 0.7, 2, 0.06),
    new THREE.MeshStandardMaterial({ color: 0x5b6168, roughness: 0.6, metalness: 0.6 }),
  );
  tank.position.set(-6.3, PAD_DECK + 0.5, -3.6);
  tank.rotation.y = 0.5;
  tank.castShadow = true;
  padGroup.add(tank);
  const stripe = new THREE.Mesh(
    new THREE.BoxGeometry(0.92, 0.12, 0.72),
    new THREE.MeshStandardMaterial({ color: 0xc8641e, roughness: 0.5 }),
  );
  stripe.position.copy(tank.position).setY(PAD_DECK + 0.82);
  stripe.rotation.y = tank.rotation.y;
  padGroup.add(stripe);
  const hose = new THREE.CatmullRomCurve3([
    new THREE.Vector3(-5.9, PAD_DECK + 0.35, -3.3),
    new THREE.Vector3(-5.2, PAD_DECK + 0.06, -2.6),
    new THREE.Vector3(-4.0, PAD_DECK + 0.06, -2.9),
    new THREE.Vector3(-3.0, PAD_DECK + 0.07, -2.3),
    new THREE.Vector3(-2.4, PAD_DECK + 0.35, -1.9),
    new THREE.Vector3(-2.2, PAD_DECK + 0.62, -1.6),
  ]);
  const hoseMesh = new THREE.Mesh(
    new THREE.TubeGeometry(hose, 40, 0.055, 8),
    new THREE.MeshStandardMaterial({ color: 0x1b1c1e, roughness: 0.85 }),
  );
  hoseMesh.castShadow = true;
  padGroup.add(hoseMesh);

  renderer.scene.add(padGroup);

  // Store references for the extraction (the engines glow through the
  // nozzle material: point lights here would cost every lit pixel)
  shipGroup.userData = {
    leftNozzle: model.leftNozzle,
    rightNozzle: model.rightNozzle,
  };
  padGroup.userData.ship = shipGroup;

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

  // The ship is solid: fuselage, pylons, pods, fins and the ramp as convex
  // hulls of their own meshes, the legs as capsules, the fuel tank a box.
  // (Static; by the time the launch moves the visual ship, the player has
  // boarded and the run is over.)
  for (const pts of model.hulls) {
    const lifted = new Float32Array(pts);
    for (let i = 1; i < lifted.length; i += 3) lifted[i] += PAD_DECK;
    const desc = RAPIER.ColliderDesc.convexHull(lifted);
    if (desc) physicsManager.world.createCollider(desc, rigidBody);
  }
  const _q = new THREE.Quaternion();
  for (const st of model.struts) {
    const half = st.from.distanceTo(st.to) / 2;
    _q.setFromUnitVectors(new THREE.Vector3(0, 1, 0), st.to.clone().sub(st.from).normalize());
    const mid = st.from.clone().add(st.to).multiplyScalar(0.5);
    physicsManager.world.createCollider(
      RAPIER.ColliderDesc.capsule(half, st.radius)
        .setTranslation(mid.x, mid.y + PAD_DECK, mid.z)
        .setRotation({ x: _q.x, y: _q.y, z: _q.z, w: _q.w }),
      rigidBody,
    );
  }
  _q.setFromEuler(new THREE.Euler(0, tank.rotation.y, 0));
  physicsManager.world.createCollider(
    RAPIER.ColliderDesc.cuboid(0.45, 0.5, 0.35)
      .setTranslation(tank.position.x, tank.position.y, tank.position.z)
      .setRotation({ x: _q.x, y: _q.y, z: _q.z, w: _q.w }),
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
