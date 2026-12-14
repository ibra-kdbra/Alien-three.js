import * as THREE from "three";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { queries, world } from "../World";
import { renderer } from "../../core/Renderer";
import { physicsManager } from "../../managers/PhysicsManager";
import { getPlanetHeight } from "./PlanetFactory";
import { consoleScreenTexture, hazardBandTexture, padMarkingsTexture, scorchTexture } from "../../utils/ProceduralTexture";
import { padDeckMaterial } from "../../core/Surfaces";
import { markMetal } from "../../core/Footing";
import { buildDropship, blinkNavLights, halo, type NavLight } from "./DropshipModel";
import { lightShaft } from "./BeaconFactory";
import RAPIER from "@dimforge/rapier3d-compat";

/**
 * The landing site at the North Pole: the pad, the AURA-9 on it, and what
 * a crew sets up round a lander.
 *
 * The pad is a low twelve-sided steel deck let into the levelled mesa: its
 * top 20 cm above the ground at the centre (the planet falls away 16 cm by
 * the rim), its edge a short hazard-striped face, its body buried well
 * below the ground so no light shows under it. On the deck, worn paint
 * (seams and rivets, an edge line and heading ticks, a touchdown ring, a
 * lane out from the ramp, the pad's number) over photographed tread plate;
 * twelve recessed lights at the corners; on the ground round it, the
 * scorch of every landing. Two floodlight masts and a console stand at the
 * edge. Everything you can see is solid, and only that.
 */
/** The deck's top above the mesa at the pad's centre. */
export const PAD_DECK = 0.2;
const PAD_RADIUS = 8.0; // to the corners
const PAD_SIDES = 12;
const PAD_DEPTH = 0.4; // how far the body reaches below the ground
const LAMP_COUNT = PAD_SIDES;

interface PadLamp {
  lens: THREE.MeshBasicMaterial;
  halo: THREE.Sprite;
}
/** What the landing site animates: rim lamps, the masts, the console, the ship's nav lights. */
const site: {
  lamps: PadLamp[];
  floods: THREE.Sprite[];
  status: PadLamp | null;
  lights: NavLight[];
  center: THREE.Vector3;
  /** A warm shaft over the ship while the evacuation is on. */
  beam: THREE.Mesh | null;
} = { lamps: [], floods: [], status: null, lights: [], center: new THREE.Vector3(), beam: null };

const LAMP_COLOR = new THREE.Color(0xffb648);
const STATUS_COLOR = new THREE.Color(0x4dffb0);

/**
 * Render tick: a chase round the rim (fast and all together once the
 * evacuation opens the pad), the console's lamp (racing while it fills a
 * suit), the ship blinking its nav lights.
 */
export function updateLandingSiteVisuals(elapsed: number, extraction: boolean) {
  const n = site.lamps.length;
  for (let i = 0; i < n; i++) {
    const phase = elapsed * (extraction ? 6 : 1.6) - (i / n) * Math.PI * 2;
    const k = Math.max(0, Math.cos(phase)) ** (extraction ? 2 : 10);
    const glow = extraction ? 0.35 + 0.65 * k : 0.18 + 0.82 * k;
    site.lamps[i].lens.color.copy(LAMP_COLOR).multiplyScalar(0.35 + 1.9 * glow);
    site.lamps[i].halo.material.opacity = glow;
  }
  if (site.status) {
    const p = queries.player.first;
    const pc = p?.playerControl;
    const filling = !!p && !!pc && pc.oxygen < pc.maxOxygen && p.object3d.position.distanceTo(site.center) < 10;
    const k = filling ? 0.5 + 0.5 * Math.sin(elapsed * 14) : 0.25 + 0.75 * (Math.sin(elapsed * 1.3) > 0.6 ? 1 : 0);
    site.status.lens.color.copy(STATUS_COLOR).multiplyScalar(0.3 + 1.8 * k);
    site.status.halo.material.opacity = k;
  }
  blinkNavLights(site.lights, elapsed);
  // The way home, drawn in the sky: the run to the ship can be steered by
  // eye instead of only by the arrow on the HUD
  if (site.beam) {
    site.beam.visible = extraction;
    if (extraction) (site.beam.material as THREE.MeshBasicMaterial).opacity = 0.2 + 0.06 * Math.sin(elapsed * 2.2);
  }
}

/** A glow sprite (additive, no lighting cost). */
function glow(color: THREE.ColorRepresentation, size: number): THREE.Sprite {
  const sprite = new THREE.Sprite(
    new THREE.SpriteMaterial({ map: halo(), color, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, fog: false }),
  );
  sprite.scale.setScalar(size);
  return sprite;
}

export function createLandingZone(planetRadius: number) {
  const spawnDir = new THREE.Vector3(0, 1, 0); // North Pole
  const height = getPlanetHeight(spawnDir, planetRadius);
  // The group's origin is the ground at the pad's centre; local +Y is the
  // planet's up there
  const position = spawnDir.clone().multiplyScalar(height);
  site.center.copy(position);
  {
    // The evacuation beam (hidden until the storm comes): warm, the ship's
    // colour, unlike the relays' cold teal
    const mat = new THREE.MeshBasicMaterial({
      color: 0xffc27a,
      transparent: true,
      opacity: 0.2,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      fog: false,
    });
    lightShaft(mat);
    const beam = new THREE.Mesh(new THREE.CylinderGeometry(3.2, 0.8, 300, 12, 1, true), mat);
    const up = position.clone().normalize();
    beam.position.copy(position).addScaledVector(up, 150);
    beam.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), up);
    beam.visible = false;
    beam.name = "EvacBeam";
    renderer.scene.add(beam);
    site.beam = beam;
  }
  site.lamps = [];
  site.floods = [];
  /** The ground's height (local Y) under a local (x, z). */
  const groundY = (x: number, z: number) => {
    const dir = new THREE.Vector3(x, position.y, z).normalize();
    return dir.multiplyScalar(getPlanetHeight(dir, planetRadius)).y - position.y;
  };

  const padGroup = new THREE.Group();
  padGroup.position.copy(position);

  // 1. The deck: a twelve-sided prism, its top the photographed plate, its
  // face a worn hazard band; buried PAD_DEPTH below the ground
  const bodyH = PAD_DECK + PAD_DEPTH;
  const padGeo = new THREE.CylinderGeometry(PAD_RADIUS, PAD_RADIUS, bodyH, PAD_SIDES, 1);
  padGeo.translate(0, PAD_DECK - bodyH / 2, 0);
  const band = hazardBandTexture();
  band.repeat.set(16, 1);
  const edgeMat = new THREE.MeshStandardMaterial({ map: band, roughness: 0.7, metalness: 0.35 });
  const padMesh = new THREE.Mesh(padGeo, [edgeMat, padDeckMaterial(), edgeMat]);
  padMesh.receiveShadow = true;
  padMesh.castShadow = true;
  padGroup.add(padMesh);

  // A steel lip round the top edge, so the deck reads as a built thing
  const lipMat = new THREE.MeshStandardMaterial({ color: 0x3a3e44, roughness: 0.5, metalness: 0.7 });
  for (let i = 0; i < PAD_SIDES; i++) {
    const a0 = (i / PAD_SIDES) * Math.PI * 2;
    const a1 = ((i + 1) / PAD_SIDES) * Math.PI * 2;
    const p0 = new THREE.Vector3(Math.sin(a0), 0, Math.cos(a0)).multiplyScalar(PAD_RADIUS - 0.05);
    const p1 = new THREE.Vector3(Math.sin(a1), 0, Math.cos(a1)).multiplyScalar(PAD_RADIUS - 0.05);
    const lip = new THREE.Mesh(new THREE.BoxGeometry(p0.distanceTo(p1) + 0.02, 0.05, 0.12), lipMat);
    lip.position.copy(p0).add(p1).multiplyScalar(0.5).setY(PAD_DECK + 0.02);
    lip.rotation.y = Math.atan2(p1.x - p0.x, p1.z - p0.z) + Math.PI / 2;
    lip.receiveShadow = true;
    padGroup.add(lip);
  }

  // The paint, a hair above the plate
  const paint = new THREE.Mesh(
    new THREE.CircleGeometry(PAD_RADIUS, PAD_SIDES),
    new THREE.MeshStandardMaterial({
      map: padMarkingsTexture(PAD_RADIUS),
      transparent: true,
      depthWrite: false,
      roughness: 0.72,
      metalness: 0.15,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    }),
  );
  paint.rotation.x = -Math.PI / 2; // canvas up is −Z (the ramp), right is +X; corners meet the deck's
  paint.position.y = PAD_DECK + 0.004;
  paint.receiveShadow = true;
  padGroup.add(paint);

  // Engine scorch on the ground all round, following the ground's curve
  {
    const inner = PAD_RADIUS - 0.4;
    const outer = 15;
    const geo = new THREE.RingGeometry(inner, outer, 96, 6);
    geo.rotateX(-Math.PI / 2);
    const pos = geo.getAttribute("position");
    for (let i = 0; i < pos.count; i++) pos.setY(i, groundY(pos.getX(i), pos.getZ(i)) + 0.035);
    geo.computeVertexNormals();
    const scorch = new THREE.Mesh(
      geo,
      new THREE.MeshStandardMaterial({
        map: scorchTexture(inner, outer),
        transparent: true,
        depthWrite: false,
        roughness: 1,
        polygonOffset: true,
        polygonOffsetFactor: -3,
        polygonOffsetUnits: -3,
      }),
    );
    scorch.receiveShadow = true;
    padGroup.add(scorch);
  }

  // Recessed lights at the corners: a dark housing, a lens, a glow
  const housingGeo = new THREE.CylinderGeometry(0.16, 0.19, 0.05, 16);
  const lensGeo = new THREE.CylinderGeometry(0.1, 0.1, 0.02, 16);
  const housingMat = new THREE.MeshStandardMaterial({ color: 0x1c1f23, roughness: 0.45, metalness: 0.7 });
  for (let i = 0; i < LAMP_COUNT; i++) {
    const a = (i / LAMP_COUNT) * Math.PI * 2;
    const x = Math.sin(a) * (PAD_RADIUS - 0.42);
    const z = Math.cos(a) * (PAD_RADIUS - 0.42);
    const housing = new THREE.Mesh(housingGeo, housingMat);
    housing.position.set(x, PAD_DECK + 0.02, z);
    padGroup.add(housing);
    const lens = new THREE.MeshBasicMaterial({ color: LAMP_COLOR.clone(), toneMapped: false });
    const lensMesh = new THREE.Mesh(lensGeo, lens);
    lensMesh.position.set(x, PAD_DECK + 0.05, z);
    padGroup.add(lensMesh);
    const h = glow(LAMP_COLOR, 0.95);
    h.position.set(x, PAD_DECK + 0.14, z);
    padGroup.add(h);
    site.lamps.push({ lens, halo: h });
  }

  // Two floodlight masts at the edge, heads turned on the deck
  const mastMat = new THREE.MeshStandardMaterial({ color: 0x51565c, roughness: 0.55, metalness: 0.65 });
  const darkMat = new THREE.MeshStandardMaterial({ color: 0x1d2024, roughness: 0.5, metalness: 0.6 });
  const masts: THREE.Vector3[] = [];
  for (const a of [(2 * Math.PI) / 3 + 0.12, (5 * Math.PI) / 3 + 0.12]) {
    const x = Math.sin(a) * (PAD_RADIUS + 1.0);
    const z = Math.cos(a) * (PAD_RADIUS + 1.0);
    const g = groundY(x, z);
    const mast = new THREE.Group();
    mast.position.set(x, g, z);
    mast.rotation.y = Math.atan2(-x, -z); // its local +Z faces the pad's centre
    const foot = new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.16, 0.7), darkMat);
    foot.position.y = 0.05;
    mast.add(foot);
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.09, 4.6, 10), mastMat);
    pole.position.y = 2.3;
    pole.castShadow = true;
    mast.add(pole);
    const box = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.34, 0.16), darkMat);
    box.position.set(0, 1.1, 0.12);
    mast.add(box);
    const bar = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.06, 0.06), mastMat);
    bar.position.y = 4.55;
    mast.add(bar);
    for (const sx of [-0.32, 0.32]) {
      const head = new THREE.Group();
      head.position.set(sx, 4.45, 0.08);
      head.rotation.x = 0.55; // tipped down at the deck
      const can = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.2, 0.22), darkMat);
      can.castShadow = true;
      head.add(can);
      const face = new THREE.Mesh(new THREE.PlaneGeometry(0.24, 0.14), new THREE.MeshBasicMaterial({ color: 0xfff1d6, toneMapped: false }));
      face.position.z = 0.112;
      head.add(face);
      const h = glow(0xfff1d6, 1.4);
      h.position.z = 0.2;
      head.add(h);
      site.floods.push(h);
      mast.add(head);
    }
    padGroup.add(mast);
    masts.push(new THREE.Vector3(x, g, z));
  }

  // The pad's console, by the lane out from the ramp
  const consoleAt = new THREE.Vector3(Math.sin(2.55) * 6.7, PAD_DECK, Math.cos(2.55) * 6.7);
  const panel = new THREE.Group();
  panel.position.copy(consoleAt);
  panel.rotation.y = Math.atan2(-consoleAt.x, -consoleAt.z); // faces the centre
  const pedestal = new THREE.Mesh(new RoundedBoxGeometry(0.5, 1.0, 0.32, 2, 0.04), mastMat);
  pedestal.position.y = 0.5;
  pedestal.castShadow = true;
  panel.add(pedestal);
  const hood = new THREE.Mesh(new RoundedBoxGeometry(0.56, 0.36, 0.1, 2, 0.03), darkMat);
  hood.position.set(0, 1.05, 0.06);
  hood.rotation.x = -0.5;
  panel.add(hood);
  const screen = new THREE.Mesh(
    new THREE.PlaneGeometry(0.46, 0.28),
    new THREE.MeshBasicMaterial({ map: consoleScreenTexture(), toneMapped: false }),
  );
  screen.position.set(0, 1.07, 0.115);
  screen.rotation.x = -0.5;
  panel.add(screen);
  const statusLens = new THREE.MeshBasicMaterial({ color: STATUS_COLOR.clone(), toneMapped: false });
  const statusMesh = new THREE.Mesh(new THREE.SphereGeometry(0.035, 10, 8), statusLens);
  statusMesh.position.set(0.19, 1.27, 0.02);
  panel.add(statusMesh);
  const statusHalo = glow(STATUS_COLOR, 0.35);
  statusHalo.position.copy(statusMesh.position);
  panel.add(statusHalo);
  site.status = { lens: statusLens, halo: statusHalo };
  padGroup.add(panel);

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

  // A solid convex prism, exactly the visible deck (a trimesh is hollow:
  // the KCC could catch on its inside edges)
  const padHull = RAPIER.ColliderDesc.convexHull(new Float32Array(padGeo.getAttribute("position").array));
  if (padHull) markMetal(physicsManager.world.createCollider(padHull, rigidBody));

  // The ship is solid: fuselage, pylons, pods, fins and the ramp as convex
  // hulls of their own meshes, the legs as capsules, the fuel tank a box.
  // (Static; by the time the launch moves the visual ship, the player has
  // boarded and the run is over.)
  for (const pts of model.hulls) {
    const lifted = new Float32Array(pts);
    for (let i = 1; i < lifted.length; i += 3) lifted[i] += PAD_DECK;
    const desc = RAPIER.ColliderDesc.convexHull(lifted);
    if (desc) markMetal(physicsManager.world.createCollider(desc, rigidBody));
  }
  const _q = new THREE.Quaternion();
  for (const st of model.struts) {
    const half = st.from.distanceTo(st.to) / 2;
    _q.setFromUnitVectors(new THREE.Vector3(0, 1, 0), st.to.clone().sub(st.from).normalize());
    const mid = st.from.clone().add(st.to).multiplyScalar(0.5);
    markMetal(physicsManager.world.createCollider(
      (st.flat ? RAPIER.ColliderDesc.cylinder(half, st.radius) : RAPIER.ColliderDesc.capsule(half, st.radius))
        .setTranslation(mid.x, mid.y + PAD_DECK, mid.z)
        .setRotation({ x: _q.x, y: _q.y, z: _q.z, w: _q.w }),
      rigidBody,
    ));
  }
  // The masts (pole and foot) and the console
  for (const m of masts) {
    markMetal(physicsManager.world.createCollider(RAPIER.ColliderDesc.capsule(2.2, 0.1).setTranslation(m.x, m.y + 2.4, m.z), rigidBody));
    markMetal(physicsManager.world.createCollider(RAPIER.ColliderDesc.cuboid(0.35, 0.1, 0.35).setTranslation(m.x, m.y + 0.05, m.z), rigidBody));
  }
  _q.setFromEuler(new THREE.Euler(0, panel.rotation.y, 0));
  markMetal(physicsManager.world.createCollider(
    RAPIER.ColliderDesc.cuboid(0.25, 0.62, 0.17)
      .setTranslation(consoleAt.x, consoleAt.y + 0.62, consoleAt.z)
      .setRotation({ x: _q.x, y: _q.y, z: _q.z, w: _q.w }),
    rigidBody,
  ));
  _q.setFromEuler(new THREE.Euler(0, tank.rotation.y, 0));
  markMetal(physicsManager.world.createCollider(
    RAPIER.ColliderDesc.cuboid(0.46, 0.5, 0.36)
      .setTranslation(tank.position.x, tank.position.y, tank.position.z)
      .setRotation({ x: _q.x, y: _q.y, z: _q.z, w: _q.w }),
    rigidBody,
  ));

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
