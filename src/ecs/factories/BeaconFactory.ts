import { markMetal } from "../../core/Footing";
import * as THREE from "three";
import { world } from "../World";
import { renderer } from "../../core/Renderer";
import { physicsManager } from "../../managers/PhysicsManager";
import RAPIER from "@dimforge/rapier3d-compat";
import { drawnGroundAt } from "./GroundDecal";
import { halo } from "./DropshipModel";

/**
 * Places beacons on the planet surface in 3 distinct 3D directions.
 * Each beacon is aligned to stand upright along the surface normal.
 *
 * Index 1 sits on the floor of the Scar basin — it is the LAST node in the
 * mission order, so the story's final leg descends into the canyon where
 * the Meridian crew went (Vasquez log 233: "We're going down into the
 * Scar... Last node."). Its 300m beam rises out of the basin like a marker
 * over a grave.
 */
/** The live relay's glow (BeaconSystem moves it to the current relay). */
export const relayLight = new THREE.PointLight(0x00ffcc, 0, 25);
relayLight.castShadow = false;

export const BEACON_DIRECTIONS = [
  new THREE.Vector3(0.5, 0.4, 0.77).normalize(),
  new THREE.Vector3(0.6, -0.17, 0.78).normalize(), // Scar floor
  new THREE.Vector3(0.2, -0.85, 0.49).normalize(),
];

export function createBeacons(
  planetRadius: number,
  getPlanetHeightFn: (dir: THREE.Vector3, radius: number) => number,
) {
  BEACON_DIRECTIONS.forEach((dir, index) => {
    const height = getPlanetHeightFn(dir, planetRadius);
    const pos = dir.clone().multiplyScalar(height);
    createBeacon({ x: pos.x, y: pos.y, z: pos.z }, dir, index);
  });
}

/** A round bar between two points (local space). */
function strut(a: THREE.Vector3, b: THREE.Vector3, r: number, mat: THREE.Material): THREE.Mesh {
  const m = new THREE.Mesh(new THREE.CylinderGeometry(r, r, a.distanceTo(b), 8), mat);
  m.position.copy(a).add(b).multiplyScalar(0.5);
  m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.clone().sub(a).normalize());
  m.castShadow = true;
  return m;
}

// The crystal's states: dead, waiting for you, booting, online
const DEAD = new THREE.Color(0x3a2a4a);
const WAITING = new THREE.Color(0xffa040);
const LIVE = new THREE.Color(0x00ffcc);
const LAMP_OFF = new THREE.Color(0x2a1a10);
const LAMP_ON = new THREE.Color(0x4dff88);

/**
 * A MERIDIAN relay: a mast on three legs, each foot on the ground where it
 * is (on a slope the legs are different lengths, not floating), a junction
 * box with its cable run into the dirt, the signal crystal held in a cage at
 * chest height, and an instrument head with a dish, a whip antenna and a
 * status lamp. It is solid where it shows. Online it stays up, lit.
 */
function createBeacon(
  position: { x: number; y: number; z: number },
  normal: THREE.Vector3,
  index: number,
) {
  const group = new THREE.Group();
  group.position.set(position.x, position.y, position.z);
  const uprightQuat = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), normal);
  group.quaternion.copy(uprightQuat);
  group.updateMatrixWorld(true);
  /** The ground under a local (x, z), as a local point. */
  const groundAt = (x: number, z: number) => {
    const w = new THREE.Vector3(x, 0, z).applyMatrix4(group.matrixWorld).normalize();
    w.multiplyScalar(drawnGroundAt(w)); // the feet stand on the terrain as drawn
    return group.worldToLocal(w);
  };

  const paint = new THREE.MeshStandardMaterial({ color: 0x8e9398, roughness: 0.55, metalness: 0.6 });
  const dark = new THREE.MeshStandardMaterial({ color: 0x272b30, roughness: 0.5, metalness: 0.7 });
  const orange = new THREE.MeshStandardMaterial({ color: 0xb4521c, roughness: 0.6, metalness: 0.3 });
  type Part = { shape: RAPIER.ColliderDesc; at: THREE.Vector3; q?: THREE.Quaternion };
  const parts: Part[] = [];
  const capsuleBetween = (a: THREE.Vector3, b: THREE.Vector3, r: number) => {
    const half = Math.max(0.01, a.distanceTo(b) / 2 - r);
    parts.push({
      shape: RAPIER.ColliderDesc.capsule(half, r),
      at: a.clone().add(b).multiplyScalar(0.5),
      q: new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.clone().sub(a).normalize()),
    });
  };

  // Three legs from a collar on the mast to feet on the ground
  const hub = new THREE.Vector3(0, 1.0, 0);
  for (let k = 0; k < 3; k++) {
    const a = (k / 3) * Math.PI * 2 + 0.35;
    const foot = groundAt(Math.cos(a) * 1.05, Math.sin(a) * 1.05);
    group.add(strut(hub, foot, 0.05, paint));
    const pad = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.06, 0.3), dark);
    pad.position.copy(foot).add(new THREE.Vector3(0, 0.02, 0));
    pad.rotation.y = -a;
    pad.receiveShadow = true;
    group.add(pad);
    capsuleBetween(hub, foot, 0.07);
  }
  const collar = new THREE.Mesh(new THREE.CylinderGeometry(0.13, 0.13, 0.14, 12), dark);
  collar.position.copy(hub);
  group.add(collar);

  // The mast
  const mastBase = groundAt(0, 0);
  const mast = strut(mastBase, new THREE.Vector3(0, 3.5, 0), 0.08, paint);
  group.add(mast);
  capsuleBetween(mastBase, new THREE.Vector3(0, 3.5, 0), 0.09);

  // Junction box and its cable into the ground
  const box = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.42, 0.2), dark);
  box.position.set(0, 0.72, 0.17);
  group.add(box);
  const screenMat = new THREE.MeshStandardMaterial({ color: 0x080808, emissive: 0xaa3322, emissiveIntensity: 1.4 });
  const screen = new THREE.Mesh(new THREE.PlaneGeometry(0.22, 0.12), screenMat);
  screen.position.set(0, 0.8, 0.272);
  group.add(screen);
  parts.push({ shape: RAPIER.ColliderDesc.cuboid(0.17, 0.21, 0.1), at: box.position.clone() });
  const cableEnd = groundAt(0.75, 0.9);
  const cable = new THREE.Mesh(
    new THREE.TubeGeometry(
      new THREE.CatmullRomCurve3([
        new THREE.Vector3(0.08, 0.52, 0.2),
        new THREE.Vector3(0.18, 0.25, 0.4),
        cableEnd.clone().lerp(new THREE.Vector3(0.18, 0.1, 0.45), 0.5),
        cableEnd.clone().add(new THREE.Vector3(0, 0.02, 0)),
      ]),
      24,
      0.022,
      6,
    ),
    new THREE.MeshStandardMaterial({ color: 0x141516, roughness: 0.8 }),
  );
  group.add(cable);

  // The cage and the signal crystal in it
  const CY = 1.8;
  for (const y of [CY - 0.45, CY + 0.45]) {
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.36, 0.028, 6, 24), dark);
    ring.rotation.x = Math.PI / 2;
    ring.position.y = y;
    group.add(ring);
  }
  for (let k = 0; k < 4; k++) {
    const a = (k / 4) * Math.PI * 2 + Math.PI / 4;
    const bar = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 0.9, 6), dark);
    bar.position.set(Math.cos(a) * 0.36, CY, Math.sin(a) * 0.36);
    group.add(bar);
  }
  parts.push({ shape: RAPIER.ColliderDesc.cylinder(0.47, 0.4), at: new THREE.Vector3(0, CY, 0) });
  const crystalGeo = new THREE.OctahedronGeometry(0.26, 0);
  crystalGeo.scale(1, 1.75, 1);
  const crystalMat = new THREE.MeshStandardMaterial({
    color: 0x0c1a1a,
    emissive: DEAD.clone(),
    emissiveIntensity: 1.2,
    metalness: 0.3,
    roughness: 0.12,
    transparent: true,
    opacity: 0.92,
  });
  const crystal = new THREE.Mesh(crystalGeo, crystalMat);
  crystal.position.y = CY;
  crystal.castShadow = true;
  group.add(crystal);
  const core = new THREE.Mesh(
    new THREE.SphereGeometry(0.09, 12, 10),
    new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.5 }),
  );
  core.position.y = CY;
  group.add(core);

  // The instrument head: housing, a band, a dish, a whip antenna, a lamp
  const head = new THREE.Mesh(new THREE.BoxGeometry(0.56, 0.32, 0.42), paint);
  head.position.y = 3.6;
  head.castShadow = true;
  group.add(head);
  const band = new THREE.Mesh(new THREE.BoxGeometry(0.57, 0.07, 0.43), orange);
  band.position.y = 3.52;
  group.add(band);
  parts.push({ shape: RAPIER.ColliderDesc.cuboid(0.28, 0.16, 0.21), at: head.position.clone() });
  const dishGeo = new THREE.LatheGeometry(
    [0, 0.06, 0.12, 0.2, 0.28, 0.36, 0.42].map((r) => new THREE.Vector2(r, (r * r) * 0.55)),
    20,
  );
  const dish = new THREE.Mesh(dishGeo, new THREE.MeshStandardMaterial({ color: 0xc9ccce, roughness: 0.4, metalness: 0.5, side: THREE.DoubleSide }));
  dish.position.set(0, 3.95, 0.12);
  dish.rotation.x = 0.85; // tipped toward the sky over one shoulder
  dish.castShadow = true;
  group.add(dish);
  group.add(strut(new THREE.Vector3(0, 3.76, 0), new THREE.Vector3(0, 3.95, 0.12), 0.03, dark));
  group.add(strut(new THREE.Vector3(0.2, 3.76, -0.12), new THREE.Vector3(0.24, 5.0, -0.16), 0.012, dark));
  const lampMat = new THREE.MeshBasicMaterial({ color: LAMP_OFF.clone(), toneMapped: false });
  const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.045, 8, 6), lampMat);
  lamp.position.set(0.24, 5.02, -0.16);
  group.add(lamp);
  const lampHalo = new THREE.Sprite(
    new THREE.SpriteMaterial({ map: halo(), color: LAMP_ON, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, opacity: 0, fog: false }),
  );
  lampHalo.position.copy(lamp.position);
  lampHalo.scale.setScalar(0.6);
  group.add(lampHalo);

  // The glow comes from one shared light that sits on the live relay
  // (relayLight below): a light per relay was paid for on every pixel.
  if (!relayLight.parent) renderer.scene.add(relayLight);

  // Vertical light beam. 300m tall: the horizon on a 200m-radius planet is
  // only ~27m away at eye height, and a beacon half the planet away needs a
  // beam this tall to peek over the curvature and the mountain ranges.
  // This is the player's primary wayfinding tool.
  const beamGeo = new THREE.CylinderGeometry(2.6, 0.45, 300, 12, 1, true); // narrow at the mast
  const beamMat = new THREE.MeshBasicMaterial({
    color: 0x7fe0d0,
    transparent: true,
    opacity: 0.22,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    fog: false,
  });
  lightShaft(beamMat);
  const beam = new THREE.Mesh(beamGeo, beamMat);
  beam.position.y = 150;
  group.add(beam);

  // Bright inner core beam so the column reads even against a lit sky
  const beamCoreGeo = new THREE.CylinderGeometry(0.6, 0.12, 300, 8, 1, true);
  const beamCoreMat = new THREE.MeshBasicMaterial({
    color: 0xd6fff5,
    transparent: true,
    opacity: 0.35,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    fog: false,
  });
  lightShaft(beamCoreMat);
  const beamCore = new THREE.Mesh(beamCoreGeo, beamCoreMat);
  beamCore.position.y = 150;
  group.add(beamCore);

  renderer.scene.add(group);

  // Store references for animation
  group.userData = {
    crystal,
    core,
    light: null,
    beam,
    beamCore,
    crystalMat,
    lampMat,
    lampHalo,
    screenMat,
    crystalY: CY,
    index,
  };

  // The body: solid parts, and a sensor ball for "the player is here"
  const rigidBodyDesc = RAPIER.RigidBodyDesc.fixed()
    .setTranslation(position.x, position.y, position.z)
    .setRotation({ x: uprightQuat.x, y: uprightQuat.y, z: uprightQuat.z, w: uprightQuat.w });
  const rigidBody = physicsManager.world.createRigidBody(rigidBodyDesc);
  for (const p of parts) {
    p.shape.setTranslation(p.at.x, p.at.y, p.at.z);
    if (p.q) p.shape.setRotation({ x: p.q.x, y: p.q.y, z: p.q.z, w: p.q.w });
    markMetal(physicsManager.world.createCollider(p.shape, rigidBody));
  }
  const colliderDesc = RAPIER.ColliderDesc.ball(3.5).setSensor(true);
  const collider = physicsManager.world.createCollider(colliderDesc, rigidBody);
  markMetal(collider);

  return world.add({
    name: `Beacon_${index}`,
    isBeacon: true,
    object3d: group,
    rigidBody,
    collider,
    beacon: {
      collected: false,
      signalBoost: 33.34,
      pulsePhase: index * (Math.PI * 2) / 3, // Offset each beacon's pulse
    },
  });
}

/**
 * The crystal's look for where the relay stands: dead, waiting (the current
 * target), booting (its wave is up), online. `t` drives the pulses.
 */
export function paintRelay(group: THREE.Object3D, state: RelayLook, t: number) {
  paintState(group, state, t);
  // A sonar wave just passed: the crystal flares and fades over a second
  const ud = group.userData;
  const flash = ud.pingFlash ?? 0;
  if (flash <= 0) return;
  const mat = ud.crystalMat as THREE.MeshStandardMaterial | undefined;
  if (mat) mat.emissiveIntensity += 6 * flash * flash;
  const coreMat = (ud.core as THREE.Mesh | undefined)?.material as THREE.MeshBasicMaterial | undefined;
  if (coreMat) coreMat.opacity = Math.max(coreMat.opacity, flash);
}

type RelayLook = "dead" | "waiting" | "booting" | "online";

function paintState(group: THREE.Object3D, state: RelayLook, t: number) {
  const ud = group.userData;
  const mat = ud.crystalMat as THREE.MeshStandardMaterial | undefined;
  if (!mat) return;
  const core = ud.core as THREE.Mesh | undefined;
  const coreMat = core?.material as THREE.MeshBasicMaterial | undefined;
  if (state === "online") {
    mat.emissive.copy(LIVE);
    mat.emissiveIntensity = 2.4;
    if (coreMat) coreMat.opacity = 0.9;
    (ud.lampMat as THREE.MeshBasicMaterial).color.copy(LAMP_ON).multiplyScalar(0.6 + 1.6 * (Math.sin(t * 2.4) > 0.2 ? 1 : 0.2));
    (ud.lampHalo as THREE.Sprite).material.opacity = Math.sin(t * 2.4) > 0.2 ? 0.9 : 0.15;
    (ud.screenMat as THREE.MeshStandardMaterial).emissive.setHex(0x22ffaa);
    return;
  }
  if (state === "booting") {
    const flick = 0.5 + 0.5 * Math.sin(t * 23) * Math.sin(t * 7.3);
    mat.emissive.copy(WAITING).lerp(LIVE, 0.5 + 0.5 * flick);
    mat.emissiveIntensity = 1.2 + 1.6 * flick;
    if (coreMat) coreMat.opacity = 0.4 + 0.5 * flick;
    (ud.screenMat as THREE.MeshStandardMaterial).emissive.setHex(0xffaa33);
    return;
  }
  if (state === "waiting") {
    const pulse = 0.5 + 0.5 * Math.sin(t * 3);
    mat.emissive.copy(WAITING);
    mat.emissiveIntensity = 0.9 + 1.4 * pulse;
    if (coreMat) coreMat.opacity = 0.25 + 0.4 * pulse;
    return;
  }
  mat.emissive.copy(DEAD);
  mat.emissiveIntensity = 0.8;
  if (coreMat) coreMat.opacity = 0.1;
}

/**
 * Make a cylinder read as a shaft of light rather than a tube: brightest
 * where you look through its middle, no hard edge at its sides, and fading
 * out as it climbs. The material's own opacity still sets its strength.
 */
export function lightShaft(mat: THREE.MeshBasicMaterial) {
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nvarying float vShaftH;\nvarying float vShaftFacing;")
      .replace(
        "#include <project_vertex>",
        `#include <project_vertex>
         vShaftH = uv.y;
         vec3 shaftN = normalize(normalMatrix * normal);
         vShaftFacing = abs(dot(shaftN, normalize(-mvPosition.xyz)));`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nvarying float vShaftH;\nvarying float vShaftFacing;")
      .replace(
        "#include <alphamap_fragment>",
        `#include <alphamap_fragment>
         diffuseColor.a *= pow(vShaftFacing, 2.5) * pow(1.0 - vShaftH, 1.6) * smoothstep(0.0, 0.03, vShaftH);`,
      );
  };
}
