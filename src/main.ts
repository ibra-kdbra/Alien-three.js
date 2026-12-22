import { engine } from "./core/Engine";
import { markSurface } from "./core/Footing";
import { addCrystal } from "./core/AmbientSources";
import { ALL_GROUPS, STATIC_ONLY, interactionGroups } from "./core/CollisionGroups";
import { createPlayer } from "./ecs/factories/PlayerFactory";
import { createPlanet, getPlanetHeight } from "./ecs/factories/PlanetFactory";
import { createBeacons, BEACON_DIRECTIONS } from "./ecs/factories/BeaconFactory";
import { createHazards } from "./ecs/factories/HazardFactory";
import { createLandingZone, PAD_DECK } from "./ecs/factories/DropshipFactory";
import { unloadCargo } from "./ecs/systems/PropSystem";
import { scatterGroundClutter } from "./ecs/factories/GroundClutter";
import { createPickups, createDataPads } from "./ecs/factories/PickupFactory";
import { createSupplyCache } from "./ecs/factories/CacheFactory";
import { createSites } from "./ecs/factories/SiteFactory";
import { setPit } from "./ecs/factories/PlanetFactory";
import { activeChapter } from "./campaign";
import { missionManager, missionState } from "./managers/MissionManager";
import { initParticleSystem } from "./ecs/systems/ParticleSystem";
import { scatterPebbles } from "./ecs/systems/DebrisSystem";
import { snapTransform } from "./ecs/systems/PhysicsSystem";
import * as THREE from "three";
import { renderer } from "./core/Renderer";
import { initIBL } from "./core/EnvironmentIBL";
import { createSun } from "./core/Sun";
import { initAtmosphere, setSkyUp } from "./core/Atmosphere";
import { boulderGeometry, boulderMaterial, crystalGeometry, crystalMaterial, varyInstances } from "./core/Surfaces";
import { uiManager } from "./managers/UIManager";
import { codexManager } from "./managers/CodexManager";
import { assetManager } from "./managers/AssetManager";
import { physicsManager } from "./managers/PhysicsManager";
import { debugManager } from "./managers/DebugManager";
import RAPIER from "@dimforge/rapier3d-compat";

// Errors: say so in a corner panel the player can close. A full-screen red
// wall for any error ended the session over things that don't matter (a
// pointer-lock request refused, a sound that failed to decode).
function reportError(title: string, detail: unknown) {
  const stack = detail instanceof Error ? detail.stack ?? detail.message : String(detail);
  let panel = document.getElementById("error-panel");
  if (!panel) {
    panel = document.createElement("div");
    panel.id = "error-panel";
    panel.setAttribute("role", "alert");
    panel.style.cssText =
      "position:fixed;right:12px;bottom:12px;z-index:9999;max-width:min(560px,calc(100vw - 24px));" +
      "max-height:40vh;overflow:auto;background:rgba(40,8,8,.92);color:#ffd9d0;border:1px solid #ff6a4a;" +
      "padding:10px 36px 10px 12px;font:12px/1.4 monospace;white-space:pre-wrap;border-radius:4px;";
    const close = document.createElement("button");
    close.type = "button";
    close.textContent = "×";
    close.setAttribute("aria-label", "Dismiss");
    close.style.cssText =
      "position:absolute;top:4px;right:6px;background:none;border:0;color:#ffd9d0;font:18px monospace;cursor:pointer;";
    close.addEventListener("click", () => panel?.remove());
    panel.appendChild(close);
    document.body.appendChild(panel);
  }
  const entry = document.createElement("div");
  entry.textContent = `${title}: ${stack}`;
  panel.appendChild(entry);
}
window.addEventListener("error", (e) => reportError("Error", e.error ?? e.message));
window.addEventListener("unhandledrejection", (e) => {
  // A refused pointer lock is the browser asking for another click, not a fault
  if (e.reason instanceof DOMException && e.reason.name === "NotAllowedError") return;
  reportError("Unhandled rejection", e.reason);
});

import "./styles/style.css";
import "./ui/Captions";

import skyboxVertexShader from "./shaders/skybox.vertex.glsl?raw";
import skyboxFragmentShader from "./shaders/skybox.fragment.glsl?raw";
import { PLANET_RADIUS } from "./core/Constants";

/**
 * Scatter rock formations across the spherical surface.
 * Keeps the landing zone and beacon sites clear.
 */
function createWorldClutter(planetRadius: number) {
  const count = 160;
  // Seeded: the same rocks in the same places every run (a solid boulder
  // is part of the level now, not set dressing that moved on each load)
  let seed = 4242;
  const rnd = () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  // Clear ground where the play happens: the cache and every chapter site
  const world = activeChapter().world;
  const keepClear = [
    ...(world.cacheDir ? [world.cacheDir.clone().normalize()] : []),
    ...(world.sites ?? []).map((x) => x.dir.clone().normalize()),
  ];

  // Weathered boulders (noise-shaped, smooth-shaded, photo-textured)
  // instead of faceted polyhedra
  const geometries = [boulderGeometry(1.3), boulderGeometry(4.7), boulderGeometry(8.1)];
  const material = boulderMaterial();

  const rocksPerType = Math.floor(count / geometries.length);
  const dummy = new THREE.Object3D();
  const pole = new THREE.Vector3(0, 1, 0);

  const isClearOf = (dir: THREE.Vector3) => {
    if (dir.dot(pole) > 0.95) return false; // landing zone
    for (const beaconDir of BEACON_DIRECTIONS) {
      if (dir.dot(beaconDir) > 0.997) return false; // ~15m around each beacon
    }
    for (const site of keepClear) {
      if (dir.dot(site) > 0.9955) return false; // ~19 m around the cache and sites
    }
    return true;
  };

  // Collision shape per boulder type: the same noise sampled more coarsely
  // (42 points instead of 642), close enough to the drawn rock
  const hullPoints = new Map<THREE.BufferGeometry, Float32Array>();
  [1.3, 4.7, 8.1].forEach((seed, i) => {
    const coarse = boulderGeometry(seed, 1);
    hullPoints.set(geometries[i], new Float32Array(coarse.getAttribute("position").array));
    coarse.dispose();
  });

  geometries.forEach((geo) => {
    const mesh = new THREE.InstancedMesh(geo, material, rocksPerType);

    for (let i = 0; i < rocksPerType; i++) {
      let dir;
      do {
        dir = new THREE.Vector3(
          rnd() - 0.5,
          rnd() - 0.5,
          rnd() - 0.5
        ).normalize();
      } while (!isClearOf(dir));

      const height = getPlanetHeight(dir, planetRadius);
      const pos = dir.clone().multiplyScalar(height);

      dummy.position.set(pos.x, pos.y, pos.z);

      const uprightQuat = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
      dummy.quaternion.copy(uprightQuat);

      dummy.rotateY(rnd() * Math.PI * 2);
      dummy.rotateX((rnd() - 0.5) * 0.3);
      dummy.rotateZ((rnd() - 0.5) * 0.3);

      const scale = 0.4 + rnd() * 1.8;
      dummy.scale.setScalar(scale);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);

      // The rock's own shape as its collider: a convex hull of the boulder,
      // scaled and turned exactly like the instance. (It used to be a ball
      // of 0.75 × scale for every size of boulder: you walked into the big
      // ones and floated over the small ones.)
      const rockBody = physicsManager.world.createRigidBody(
        RAPIER.RigidBodyDesc.fixed()
          .setTranslation(pos.x, pos.y, pos.z)
          .setRotation(dummy.quaternion),
      );
      const pts = hullPoints.get(geo)!;
      const scaled = new Float32Array(pts.length);
      for (let k = 0; k < pts.length; k++) scaled[k] = pts[k] * scale;
      const hull = RAPIER.ColliderDesc.convexHull(scaled) ?? RAPIER.ColliderDesc.ball(scale * 0.75);
      markSurface(physicsManager.world.createCollider(hull, rockBody), "rock");
    }

    mesh.castShadow = true;
    mesh.receiveShadow = true;
    renderer.scene.add(mesh);
  });

  // Emissive crystal clusters — night-side landmarks. Each shard is solid
  // (a cylinder along it): walking through glowing rock read as scenery
  // painted on the ground.
  const crystalGeo = crystalGeometry();
  const crystalMat = crystalMaterial("amethyst", 0x22152f, 0x7a4ac0, 0.07);

  const clusterCount = 22;
  const crystalsPerCluster = 5;
  const crystalMesh = new THREE.InstancedMesh(
    crystalGeo,
    crystalMat,
    clusterCount * crystalsPerCluster,
  );

  let ci = 0;
  for (let c = 0; c < clusterCount; c++) {
    let dir;
    do {
      dir = new THREE.Vector3(
        rnd() - 0.5,
        rnd() - 0.5,
        rnd() - 0.5,
      ).normalize();
    } while (!isClearOf(dir));

    addCrystal(dir.clone().multiplyScalar(getPlanetHeight(dir, planetRadius) + 1));

    const clusterUpright = new THREE.Quaternion().setFromUnitVectors(
      new THREE.Vector3(0, 1, 0),
      dir,
    );

    for (let k = 0; k < crystalsPerCluster; k++) {
      // Jitter each shard around the cluster center along the surface
      const jitter = dir
        .clone()
        .add(
          new THREE.Vector3(
            (rnd() - 0.5) * 0.012,
            (rnd() - 0.5) * 0.012,
            (rnd() - 0.5) * 0.012,
          ),
        )
        .normalize();
      const height = getPlanetHeight(jitter, planetRadius);
      const pos = jitter.clone().multiplyScalar(height - 0.12); // bedded in

      dummy.position.copy(pos);
      dummy.quaternion.copy(clusterUpright);
      dummy.rotateX((rnd() - 0.5) * 0.9);
      dummy.rotateZ((rnd() - 0.5) * 0.9);
      const girth = 0.3 + rnd() * 0.28;
      const tall = 0.8 + rnd() * 1.8;
      dummy.scale.set(girth, tall, girth);
      dummy.updateMatrix();
      crystalMesh.setMatrixAt(ci++, dummy.matrix);

      // The geometry's base is at y=0 and it is ~1 tall, ~0.5 radius
      const mid = new THREE.Vector3(0, tall * 0.45, 0).applyQuaternion(dummy.quaternion).add(pos);
      const shard = physicsManager.world.createCollider(
        RAPIER.ColliderDesc.cylinder(tall * 0.45, girth * 0.5),
        physicsManager.world.createRigidBody(
          RAPIER.RigidBodyDesc.fixed().setTranslation(mid.x, mid.y, mid.z).setRotation(dummy.quaternion),
        ),
      );
      markSurface(shard, "crystal");
    }
  }
  varyInstances(crystalMesh, 0.76, 0.35);
  crystalMesh.castShadow = true;
  renderer.scene.add(crystalMesh);
}

async function bootstrap() {
  // Boot stages, as performance marks (Performance panel; the load tests read them)
  performance.mark("astra:boot");
  // Initialize Managers
  uiManager;
  codexManager;
  missionManager;
  debugManager;

  // Assets download while the physics engine starts (they used to wait
  // for it: the WASM compile and the model and textures are independent)
  assetManager.anisotropy = renderer.renderer.capabilities.getMaxAnisotropy();
  const assets = assetManager.loadAllAssets().then(() => performance.mark("astra:assets"));
  await engine.init();
  performance.mark("astra:physics");
  await assets;

  // --- Lighting Setup ---
  // The IBL capture below supplies most of the ambient term now; the
  // hemisphere/ambient lights are kept as a weaker directional-tint layer
  // (and as the whole ambient term when the IBL capture fails).

  // Sky and ground bounce; the atmosphere sets its colour and strength
  // from the time of day where the player stands
  const hemiLight = new THREE.HemisphereLight(0x7f8ea6, 0x4a3b31, 0.55);
  renderer.scene.add(hemiLight);

  // Sun with a player-following shadow frustum (the tier sizes its map)
  createSun(renderer.scene);
  renderer.setQuality(renderer.quality, false);

  // Haze; its colour and density follow the sky (src/core/Atmosphere.ts)
  renderer.scene.fog = new THREE.FogExp2(0x403530, 0.0032);

  // Generate Procedural Skybox
  const skyboxGeo = new THREE.SphereGeometry(4000, 48, 48);
  const skyboxMat = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
    },
    vertexShader: skyboxVertexShader,
    fragmentShader: skyboxFragmentShader,
    side: THREE.BackSide,
    depthWrite: false,
  });
  const skybox = new THREE.Mesh(skyboxGeo, skyboxMat);
  skybox.name = "Skybox";
  // After the opaque world (three sorts opaques by material before depth,
  // and the sky's material is made early): the depth test then skips the
  // sky under terrain instead of shading it first
  skybox.renderOrder = 1;
  renderer.scene.add(skybox);
  initAtmosphere(skyboxMat, hemiLight);
  // The environment capture sees the sky from where the run starts
  setSkyUp(new THREE.Vector3(0.02, 1, 0));

  // Capture the sky into scene.environment so metals have something to
  // reflect (see EnvironmentIBL.ts).
  initIBL();

  // --- World Generation (Spherical Planet) ---
  const pit = activeChapter().world.pit;
  if (pit) setPit(pit); // shapes the terrain: before the planet is built
  createPlanet({ x: 0, y: 0, z: 0 }, PLANET_RADIUS);
  const pad = createLandingZone(PLANET_RADIUS);
  // Cargo off the ship, on the deck by the port engine (real bodies)
  const padAt = pad.dropship!.landingPadPos;
  unloadCargo(new THREE.Vector3(padAt.x, padAt.y, padAt.z), new THREE.Vector3(0, 1, 0), PAD_DECK);
  createWorldClutter(PLANET_RADIUS);
  // Stones underfoot everywhere but the deck, the relays and the sites
  {
    const w = activeChapter().world;
    const swept = [
      ...(w.cacheDir ? [w.cacheDir.clone().normalize()] : []),
      ...(w.sites ?? []).map((x) => x.dir.clone().normalize()),
    ];
    const pole = new THREE.Vector3(0, 1, 0);
    scatterGroundClutter(PLANET_RADIUS, (dir) =>
      dir.dot(pole) < Math.cos(11 / PLANET_RADIUS) &&
      BEACON_DIRECTIONS.every((b) => dir.dot(b) < Math.cos(9 / PLANET_RADIUS)) &&
      swept.every((sd) => dir.dot(sd) < Math.cos(16 / PLANET_RADIUS)),
    );
  }

  // Gameplay entities
  createBeacons(PLANET_RADIUS, getPlanetHeight);
  createHazards(PLANET_RADIUS, getPlanetHeight);
  createPickups(PLANET_RADIUS);
  createSupplyCache(PLANET_RADIUS);
  createSites(activeChapter());
  createDataPads(PLANET_RADIUS);

  // Initialize particles
  initParticleSystem();

  // Kickable pebbles around the landing mesa (dynamic bodies, visual-only)
  scatterPebbles(new THREE.Vector3(0, PLANET_RADIUS, 0), 10);

  // Spawn the player on the deck by its starboard edge, clear of the ship,
  // facing the first place to go (the camera behind them has open deck,
  // not an engine pod, to sit in). Height comes from the pole's ground
  // (the deck stands PAD_DECK above it), not the noise field under the
  // spawn point, so the capsule always drops cleanly onto the deck.
  const poleHeight = getPlanetHeight(new THREE.Vector3(0, 1, 0), PLANET_RADIUS);
  const SPAWN_AT = { x: 6.6, z: 2.4 }; // metres from the pad's centre (at the pole, local = world)
  const spawnDir = new THREE.Vector3(SPAWN_AT.x, poleHeight, SPAWN_AT.z).normalize();
  const spawnPos = spawnDir.clone().multiplyScalar(poleHeight + 1.5);
  const player = createPlayer({ x: spawnPos.x, y: spawnPos.y, z: spawnPos.z });
  {
    // Look toward the chapter's first destination (the cache, else outward)
    const goal = activeChapter().world.cacheDir?.clone().normalize().multiplyScalar(poleHeight);
    const fx = goal ? goal.x - spawnPos.x : SPAWN_AT.x;
    const fz = goal ? goal.z - spawnPos.z : SPAWN_AT.z;
    // At the pole the camera rig is unrotated: yaw 0 looks down −Z
    if (player?.playerControl) player.playerControl.yaw = Math.atan2(-fx, -fz);
  }

  console.log("ASTRA: LOST SIGNAL — Game initialized");
  performance.mark("astra:world");

  // Compile every shader now, behind the title, not mid-fight
  const { prewarmShaders } = await import("./core/Prewarm");
  await prewarmShaders();

  // Only now may a run start: the title held any press until here
  const { events } = await import("./utils/EventBus");
  performance.mark("astra:ready");
  events.emit("world:ready");

  // Auto quality: if the player never chose a tier, measure real frame cost
  // after the intro settles and step down until the machine keeps up.
  let storedQuality: string | null = null;
  try {
    storedQuality = localStorage.getItem("astra.quality");
  } catch {
    /* private browsing */
  }
  if (!storedQuality) {
    events.on("game:start", () => {
      // Measure REAL frames per second (frame-counter deltas) — main-thread
      // frameMs misses GPU-bound stalls, which is exactly what weak
      // integrated GPUs produce. A GPU-bound browser also queues frames, so
      // a slow frame rate is felt as input lag long before it looks choppy.
      // Tiers never recompile shaders, so stepping down mid-run is smooth.
      const fpsOver = (seconds: number): Promise<number> =>
        new Promise((resolve) => {
          const f0 = engine.frames;
          window.setTimeout(() => resolve((engine.frames - f0) / seconds), seconds * 1000);
        });
      const lower = { high: "medium", medium: "low", low: null } as const;
      window.setTimeout(async () => {
        for (let i = 0; i < 2; i++) {
          if (document.hidden) return; // backgrounded tabs throttle rAF
          const fps = await fpsOver(4);
          const to = lower[renderer.quality];
          if (fps >= 50 || document.hidden || !to) return;
          renderer.setQuality(to);
          console.info(`ASTRA: render quality auto-set to ${to}`);
        }
      }, 3000);
    });
  }

  // Debug/testing handle (harmless in production; used by the smoke test)
  const { queries } = await import("./ecs/World");
  const { gameState } = await import("./core/GameState");
  const { charDiag } = await import("./ecs/systems/CharacterSystem");
  // The test handle (teleports, kills, O₂ on demand) exists in development
  // and with ?test in the address, not in a normal run of the game
  if (import.meta.env.DEV || new URLSearchParams(location.search).has("test")) (window as any).__astra = {
    getDiag: () => JSON.parse(JSON.stringify(charDiag)),
    getMission: () => ({ ...missionState, stats: missionManager.getStats() }),
    // Test-only: drive the HUD into states that are hard to reach by script
    setOxygen(value: number) {
      const pc = queries.player.first?.playerControl;
      if (!pc) return;
      pc.oxygen = value;
      events.emit("player:oxygen:changed", pc.oxygen, pc.maxOxygen);
    },
    emit(name: string, ...args: unknown[]) {
      (events.emit as (n: string, ...a: unknown[]) => boolean)(name, ...args);
    },
    async cutter() {
      const { cutterState } = await import("./ecs/systems/WeaponSystem");
      return cutterState();
    },
    async setHeat(value: number, lock = false) {
      const { debugSetHeat } = await import("./ecs/systems/WeaponSystem");
      debugSetHeat(value, lock);
    },
    // Test-only: the save file and the transmission panel
    async getSave() {
      const { saves } = await import("./managers/SaveManager");
      return JSON.parse(JSON.stringify(saves.data));
    },
    async playTransmission(line: { header: string; body: string; channel?: "log" | "radio" }) {
      const { transmissions } = await import("./managers/TransmissionManager");
      transmissions.play(line);
    },
    // Test-only: fast-forward the Act III countdown.
    setEvacRemaining(seconds: number) {
      missionState.evacRemaining = seconds;
    },
    // --- Chapter 2 ---
    async seated(id: string) {
      const { figureSeated } = await import("./ecs/factories/SiteFactory");
      return figureSeated(id);
    },
    async sitePos(id: string) {
      const { sitePosition } = await import("./ecs/factories/SiteFactory");
      const p = sitePosition(id);
      return p ? { x: p.x, y: p.y, z: p.z } : null;
    },
    /** Fire the tether from the player toward a world point. */
    async tetherAt(target: { x: number; y: number; z: number }) {
      const { debugTetherAt } = await import("./ecs/systems/TetherSystem");
      return debugTetherAt(target);
    },
    /** Test-only: fire the tether at a creature's core, aimed and fired in one step. */
    // Test-only: where a creature's core is (what the tether and the cutter aim at)
    creatureCore(kind: string) {
      const e = queries.creatures.entities.find((c) => c.creature.kind === kind && c.creature.state !== "dying");
      const core = e?.object3d.userData.core as THREE.Object3D | undefined;
      if (!core) return null;
      const p = core.getWorldPosition(new THREE.Vector3());
      return { x: p.x, y: p.y, z: p.z };
    },
    /** Fire at a creature's core; with `onlyIfClear`, "blocked" if rock is in the way now. */
    async tetherAtCreature(kind: string, onlyIfClear = false) {
      const { debugTetherAt } = await import("./ecs/systems/TetherSystem");
      const e = queries.creatures.entities.find((c) => c.creature.kind === kind && c.creature.state !== "dying");
      const core = e?.object3d.userData.core as THREE.Object3D | undefined;
      if (!core) return "none";
      const p = core.getWorldPosition(new THREE.Vector3());
      return debugTetherAt({ x: p.x, y: p.y, z: p.z }, onlyIfClear);
    },
    async tetherState() {
      const { tetherState } = await import("./ecs/systems/TetherSystem");
      return tetherState();
    },
    giveTether() {
      const pc = queries.player.first?.playerControl;
      if (pc) pc.hasTether = true;
    },
    // --- Chapter 4 ---
    async choose(id: string) {
      const { choiceUI } = await import("./ui/Choice");
      choiceUI.choose(id);
      return choiceUI.open;
    },
    async choiceOpen() {
      const { choiceUI } = await import("./ui/Choice");
      return choiceUI.open;
    },
    async windState() {
      const { wind } = await import("./ecs/systems/WindSystem");
      return { phase: wind.phase, strength: wind.strength, toGust: wind.toGust, calm: wind.calm };
    },
    async setWindTime(seconds: number) {
      const { setWindTime } = await import("./ecs/systems/WindSystem");
      setWindTime(seconds);
    },
    async spawnBurrowers(count: number) {
      const { spawnBurrowers } = await import("./ecs/systems/CreatureSystem");
      const p = queries.player.first?.object3d?.position;
      if (p) spawnBurrowers(count, p);
    },
    async spawnMites(count: number) {
      const { spawnMites } = await import("./ecs/systems/CreatureSystem");
      const p = queries.player.first?.object3d?.position;
      if (p) spawnMites(count, p);
    },
    async scannerJams() {
      return (await import("./ecs/systems/ScannerSystem")).jamCount;
    },
    async scannerPings() {
      return (await import("./ecs/systems/ScannerSystem")).pingCount;
    },
    async echoState(id: string) {
      const { echoRead, ghostCount } = await import("./ecs/factories/SiteFactory");
      return { read: echoRead(id), ghosts: ghostCount() };
    },
    /** The Warden's health (0–1), phase and shield. */
    warden() {
      const w = queries.creatures.entities.find((e) => e.creature?.kind === "warden" && e.creature.state !== "dying");
      const c = w?.creature;
      return c ? { hp: c.hp / c.maxHp, phase: c.phaseReached ?? 1, shielded: !!c.shielded, state: c.state } : null;
    },
    /** The Warden's verbs: shockwaves loosed, whether it pulls, the player's distance. */
    async wardenVerbs() {
      const { wardenDebug } = await import("./ecs/systems/CreatureSystem");
      return wardenDebug();
    },
    /** The pulse lands on the Warden; returns its state after. */
    async pulseWarden() {
      const { debugPulseWarden } = await import("./ecs/systems/CreatureSystem");
      return debugPulseWarden();
    },
    /** Stand `metres` from the Warden, along the line to where the player is now. */
    async standFromWarden(metres: number) {
      const { groundRadius } = await import("./ecs/systems/CreaturePhysics");
      const w = queries.creatures.entities.find((e) => e.creature?.kind === "warden" && e.creature.state !== "dying");
      const player = queries.player.first;
      if (!w?.object3d || !player?.rigidBody || !player.object3d) return;
      const c = w.object3d.position.clone().normalize();
      const toward = player.object3d.position.clone().normalize().sub(c).projectOnPlane(c);
      if (toward.lengthSq() < 1e-8) toward.set(1, 0, 0).projectOnPlane(c);
      toward.normalize();
      const th = metres / PLANET_RADIUS;
      const dir = c.multiplyScalar(Math.cos(th)).addScaledVector(toward, Math.sin(th)).normalize();
      // The real ground there (a shelf, a deck), not just the terrain
      const pos = dir.multiplyScalar(groundRadius(dir) + 1.5);
      player.rigidBody.setTranslation({ x: pos.x, y: pos.y, z: pos.z }, true);
      if (player.playerControl) player.playerControl.velocity = { x: 0, y: 0, z: 0 };
      snapTransform(player);
    },
    /** Stand on the Warden's running crystal line, `f` of the way along it. */
    async standOnCrystal(f: number) {
      const { debugCrystalPoint } = await import("./ecs/systems/CreatureSystem");
      const at = debugCrystalPoint(f);
      const player = queries.player.first;
      if (!at || !player?.rigidBody) return false;
      const up = new THREE.Vector3(at.x, at.y, at.z).normalize();
      const pos = new THREE.Vector3(at.x, at.y, at.z).addScaledVector(up, 1.0);
      player.rigidBody.setTranslation({ x: pos.x, y: pos.y, z: pos.z }, true);
      if (player.playerControl) player.playerControl.velocity = { x: 0, y: 0, z: 0 };
      snapTransform(player);
      return true;
    },
    /** Step `metres` sideways, across the line from the Warden to the player. */
    async stepAside(metres: number) {
      const { groundRadius } = await import("./ecs/systems/CreaturePhysics");
      const w = queries.creatures.entities.find((e) => e.creature?.kind === "warden" && e.creature.state !== "dying");
      const player = queries.player.first;
      if (!w?.object3d || !player?.rigidBody || !player.object3d) return;
      const p = player.object3d.position.clone().normalize();
      const toward = p.clone().sub(w.object3d.position.clone().normalize()).projectOnPlane(p).normalize();
      const side = new THREE.Vector3().crossVectors(p, toward).normalize();
      const dir = p.addScaledVector(side, metres / PLANET_RADIUS).normalize();
      const pos = dir.multiplyScalar(groundRadius(dir) + 1.5);
      player.rigidBody.setTranslation({ x: pos.x, y: pos.y, z: pos.z }, true);
      if (player.playerControl) player.playerControl.velocity = { x: 0, y: 0, z: 0 };
      snapTransform(player);
    },
    /** Hurt the Warden to a fraction of its health (through its phases). */
    async hurtWarden(fraction: number) {
      const { damageCreature } = await import("./ecs/systems/CreatureSystem");
      const w = queries.creatures.entities.find((e) => e.creature?.kind === "warden" && e.creature.state !== "dying");
      const c = w?.creature;
      if (!w || !c) return;
      // Exactly to that fraction: a recovering heavy takes double
      damageCreature(w, Math.max(0, c.hp - fraction * c.maxHp) / (c.state === "recover" ? 2 : 1));
    },
    async killKind(kind: string) {
      const { damageCreature } = await import("./ecs/systems/CreatureSystem");
      for (const e of [...queries.creatures.entities]) if (e.creature?.kind === kind) damageCreature(e, 99999, true);
    },
    async spawnStalkers(count: number) {
      const { spawnStalkers } = await import("./ecs/systems/CreatureSystem");
      const p = queries.player.first?.object3d?.position;
      if (p) spawnStalkers(count, p);
    },
    /** Put the player on the ground `metres` from a site, facing it. */
    async standNear(id: string, metres: number) {
      const { sitePosition } = await import("./ecs/factories/SiteFactory");
      const at = sitePosition(id);
      const player = queries.player.first;
      if (!at || !player?.rigidBody) return;
      const up = at.clone().normalize();
      const ref = Math.abs(up.y) > 0.95 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0);
      const side = ref.projectOnPlane(up).normalize();
      const dir = up.clone().addScaledVector(side, metres / PLANET_RADIUS).normalize();
      const pos = dir.multiplyScalar(getPlanetHeight(dir, PLANET_RADIUS) + 1.5);
      player.rigidBody.setTranslation({ x: pos.x, y: pos.y, z: pos.z }, true);
      if (player.playerControl) player.playerControl.velocity = { x: 0, y: 0, z: 0 };
      snapTransform(player);
    },
    async skipIntro() {
      const { skipIntro } = await import("./ecs/systems/CameraSystem");
      skipIntro();
    },
    // Test-only: arena state + a legit way to resolve a wave in scripts.
    async getCombat() {
      const { aliveCreatureCount, activeBoltCount, totalBoltsFired } = await import(
        "./ecs/systems/CreatureSystem"
      );
      const { queries: q } = await import("./ecs/World");
      const { weaponDebug } = await import("./ecs/systems/WeaponSystem");
      const positions = q.creatures.entities
        .filter((c) => c.creature.state !== "dying")
        .map((c) => {
          const p = c.object3d.position;
          return {
            x: p.x,
            y: p.y,
            z: p.z,
            kind: c.creature.kind,
            state: c.creature.state,
            hp: c.creature.hp,
            maxHp: c.creature.maxHp,
            engaged: !!c.creature.engaged,
            token: !!c.creature.token,
            perch: c.creature.perch ?? null,
          };
        });
      return {
        alive: aliveCreatureCount(),
        bolts: activeBoltCount(),
        boltsFired: totalBoltsFired(),
        positions,
        weapon: weaponDebug(),
      };
    },
    // Test-only: combat (M2)
    async spawnCreatures(count: number, spitters = 0, metresAhead = 0) {
      const { spawnWave } = await import("./ecs/systems/CreatureSystem");
      const p = queries.player.first?.object3d?.position;
      if (!p) return;
      const at = p.clone();
      if (metresAhead) {
        const fwd = new THREE.Vector3();
        renderer.camera.getWorldDirection(fwd);
        fwd.projectOnPlane(p.clone().normalize()).normalize();
        at.addScaledVector(fwd, metresAhead).normalize().multiplyScalar(PLANET_RADIUS);
      }
      spawnWave(count, at, spitters);
    },
    async spawnBrute(metresAhead = 10) {
      const { spawnBrute } = await import("./ecs/systems/CreatureSystem");
      const p = queries.player.first?.object3d?.position;
      if (!p) return;
      const fwd = new THREE.Vector3();
      renderer.camera.getWorldDirection(fwd);
      fwd.projectOnPlane(p.clone().normalize()).normalize();
      spawnBrute(p.clone().addScaledVector(fwd, metresAhead).normalize().multiplyScalar(PLANET_RADIUS));
    },
    /**
     * Wound a hunting skitter and report its state, in one step: picked in
     * one call and hit in the next, it could be mid-lunge by then (or the
     * index could name another creature).
     */
    async woundHunter(amount: number) {
      const { damageCreature } = await import("./ecs/systems/CreatureSystem");
      const e = queries.creatures.entities.find((c) => c.creature.kind === "skitter" && c.creature.state === "hunt");
      if (!e) return null;
      damageCreature(e, amount);
      return e.creature.state;
    },
    async damageCreature(index: number, amount: number) {
      const { damageCreature } = await import("./ecs/systems/CreatureSystem");
      const alive = queries.creatures.entities.filter((c) => c.creature.state !== "dying");
      if (alive[index]) damageCreature(alive[index], amount);
    },
    /** Put creature `index` with its core on the camera ray, `metres` out. */
    placeOnView(index: number, metres: number) {
      const alive = queries.creatures.entities.filter((c) => c.creature.state !== "dying");
      const e = alive[index];
      if (!e) return;
      const cam = new THREE.Vector3();
      const dir = new THREE.Vector3();
      renderer.camera.getWorldPosition(cam);
      renderer.camera.getWorldDirection(dir);
      const at = cam.addScaledVector(dir, metres);
      // The cutter aims at the core, 0.4 m above the creature's origin
      e.object3d.position.copy(at).addScaledVector(at.clone().normalize(), -0.4);
      e.creature.state = "hunt";
      e.creature.stateTime = 0;
      e.creature.goal = undefined;
    },
    /** Put a creature on the ground `metres` ahead of the player, unaware. */
    placeAhead(which: number | string, metres: number) {
      const alive = queries.creatures.entities.filter((c) => c.creature.state !== "dying");
      // By index, or by kind (another creature, a storm's stalker, may be first)
      const e = typeof which === "string" ? alive.find((c) => c.creature.kind === which) : alive[which];
      const p = queries.player.first?.object3d?.position;
      if (!e || !p) return;
      const fwd = new THREE.Vector3();
      renderer.camera.getWorldDirection(fwd);
      fwd.projectOnPlane(p.clone().normalize()).normalize();
      const at = p.clone().addScaledVector(fwd, metres).normalize().multiplyScalar(PLANET_RADIUS);
      e.object3d.position.copy(at);
      Object.assign(e.creature, {
        state: "hunt",
        stateTime: 0,
        goal: undefined,
        engaged: false,
        unseenFor: 0,
        lastKnown: { x: at.x, y: at.y, z: at.z },
      });
    },
    creaturePos(index: number) {
      const alive = queries.creatures.entities.filter((c) => c.creature.state !== "dying");
      const p = alive[index]?.object3d.position;
      return p ? { x: p.x, y: p.y, z: p.z } : null;
    },
    /**
     * Fire a full-charge shot. `placements` ([creature index, metres along the
     * camera ray]) are applied after the import, in the same frame as the shot,
     * so no tick moves them in between.
     */
    /** Place creatures on the view ray and fire a charged shot in the same
     *  frame; returns the hits and the heat straight after (it vents fast). */
    /** A cutter shot from the lens into a spitter's core as it flares (its HP set first). */
    async coreShot(hp = 60) {
      const { debugCoreShot } = await import("./ecs/systems/WeaponSystem");
      const alive = queries.creatures.entities.filter((c) => c.creature.state !== "dying");
      const i = alive.findIndex((e) => e.creature.kind === "spitter");
      if (i < 0) return null;
      (window as any).__astra.placeOnView(i, 9);
      const e = alive[i];
      e.creature.hp = e.creature.maxHp = hp;
      // Its hitbox follows it at the next physics step: let a few ticks run
      await new Promise((r) => setTimeout(r, 150));
      return debugCoreShot(e);
    },
    async fireCharged(placements: [number, number][] = []) {
      const { debugFireCharged, cutterState } = await import("./ecs/systems/WeaponSystem");
      for (const [i, m] of placements) (window as any).__astra.placeOnView(i, m);
      const hits = debugFireCharged();
      return { hits, heat: cutterState().heat };
    },
    async pulse() {
      const { debugPulse } = await import("./ecs/systems/WeaponSystem");
      return debugPulse();
    },
    async getDirector() {
      const { directorDebug } = await import("./ecs/systems/WaveDirector");
      return directorDebug();
    },
    async killWave() {
      const { damageCreature } = await import("./ecs/systems/CreatureSystem");
      const { queries: q } = await import("./ecs/World");
      for (const c of [...q.creatures.entities]) damageCreature(c, 9999, true);
    },
    // Test-only: dropship altitude above its pad (verifies the launch anim).
    getShipY() {
      const d = queries.dropships.first;
      const ship = d?.object3d?.children.find((c) => c instanceof THREE.Group);
      return ship ? ship.position.y : null;
    },
    // Test-only: steer the camera so scripted runs can walk toward targets.
    addYaw(rad: number) {
      const p = queries.player.first;
      if (p?.playerControl) p.playerControl.yaw = (p.playerControl.yaw ?? 0) + rad;
    },
    // Test-only: aim the camera ray (which passes through the player's head)
    // at a world point — steers yaw AND pitch. Returns the residual angle
    // before the correction; call until it reports ~0.
    aimAt(x: number, y: number, z: number) {
      const player = queries.player.first;
      if (!player?.playerControl || !player.object3d) return null;
      const pc = player.playerControl;
      const n = player.object3d.position.clone().normalize();
      const camPos = new THREE.Vector3();
      renderer.camera.getWorldPosition(camPos);
      const f = new THREE.Vector3();
      renderer.camera.getWorldDirection(f);
      // From the lens, not the player: the crosshair is the camera ray, and
      // the camera rides over the shoulder
      const d = new THREE.Vector3(x, y, z).sub(camPos);
      const dT = d.clone().projectOnPlane(n);
      let yawErr = 0;
      if (dT.lengthSq() > 1e-6) {
        dT.normalize();
        const fT = f.clone().projectOnPlane(n).normalize();
        yawErr = Math.atan2(fT.clone().cross(dT).dot(n), fT.dot(dT));
        pc.yaw = (pc.yaw ?? 0) + yawErr;
      }
      const elTarget = Math.asin(THREE.MathUtils.clamp(d.normalize().dot(n), -1, 1));
      const elBeam = Math.asin(THREE.MathUtils.clamp(f.dot(n), -1, 1));
      const pitchErr = elTarget - elBeam;
      pc.pitch = THREE.MathUtils.clamp((pc.pitch ?? 0) + pitchErr, -1.25, 1.15);
      return Math.max(Math.abs(yawErr), Math.abs(pitchErr));
    },
    getBeaconPos(index: number) {
      for (const b of queries.beacons) {
        if (b.object3d?.userData.index === index) {
          const p = b.object3d.position;
          return { x: p.x, y: p.y, z: p.z };
        }
      }
      return null;
    },
    getDropshipPos() {
      const p = queries.dropships.first?.object3d?.position;
      return p ? { x: p.x, y: p.y, z: p.z } : null;
    },
    getPerf: () => ({
      frameMs: engine.frameMs,
      frameMsMax: engine.frameMsMax,
      frames: engine.frames,
      drawCalls: renderer.renderer.info.render.calls,
      triangles: renderer.renderer.info.render.triangles,
    }),
    // Test-only: drop the player onto the surface point in direction (x,y,z).
    teleport(x: number, y: number, z: number) {
      const player = queries.player.first;
      if (!player) return;
      const dir = new THREE.Vector3(x, y, z).normalize();
      const h = getPlanetHeight(dir, PLANET_RADIUS);
      const pos = dir.multiplyScalar(h + 1.5);
      player.rigidBody.setTranslation({ x: pos.x, y: pos.y, z: pos.z }, true);
      player.playerControl.velocity = { x: 0, y: 0, z: 0 };
      snapTransform(player);
    },
    /** Put the player at an exact world position (decks, ledges). */
    placeAt(x: number, y: number, z: number) {
      const player = queries.player.first;
      if (!player?.rigidBody) return;
      player.rigidBody.setTranslation({ x, y, z }, true);
      if (player.playerControl) player.playerControl.velocity = { x: 0, y: 0, z: 0 };
      snapTransform(player);
    },
    /**
     * Test-only: what static geometry a line between two points hits first
     * (what the tether's line stops at: not creatures, cargo or debris, so a
     * line into a creature's core isn't "blocked" by the creature itself).
     */
    rayProbe(from: { x: number; y: number; z: number }, to: { x: number; y: number; z: number }) {
      const a = new THREE.Vector3(from.x, from.y, from.z);
      const d = new THREE.Vector3(to.x, to.y, to.z).sub(a);
      const len = d.length();
      d.normalize();
      const hit = physicsManager.world.castRay(
        new RAPIER.Ray(a, d),
        len,
        true,
        RAPIER.QueryFilterFlags.EXCLUDE_SENSORS,
        interactionGroups(ALL_GROUPS, STATIC_ONLY),
        undefined,
        queries.player.first?.rigidBody,
      );
      if (!hit) return null;
      const c = hit.collider;
      const t = c.translation();
      return {
        at: +hit.timeOfImpact.toFixed(2),
        of: +len.toFixed(2),
        shape: c.shape.type,
        body: c.parent()?.bodyType(),
        groups: c.collisionGroups(),
        centre: { x: +t.x.toFixed(1), y: +t.y.toFixed(1), z: +t.z.toFixed(1) },
      };
    },
    getPlayerState() {
      const player = queries.player.first;
      if (!player) return null;
      const p = player.object3d.position;
      return {
        phase: gameState.phase,
        position: { x: p.x, y: p.y, z: p.z },
        radialDistance: p.length(),
        grounded: player.playerControl.grounded,
        oxygen: player.playerControl.oxygen,
        fuel: player.playerControl.jetpackFuel,
        velocity: { ...player.playerControl.velocity },
        hasCutter: !!player.playerControl.hasCutter,
        hasTether: !!player.playerControl.hasTether,
      };
    },
  };
}

bootstrap().catch(console.error);
