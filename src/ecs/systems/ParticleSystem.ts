import * as THREE from "three";
import { renderer } from "../../core/Renderer";
import { queries } from "../World";
import { events } from "../../utils/EventBus";
import type { PlayerRig } from "../factories/PlayerRig";
import { footing } from "../../core/Footing";

/**
 * Particle system managing ambient dust motes, jetpack thruster trails and
 * ground dust bursts (landings, footsteps).
 */

// Ambient floating dust motes
let ambientDust: THREE.Points | null = null;
let dustPositions: Float32Array;
let dustVelocities: Float32Array;
let dustAlphas: Float32Array;
const DUST_COUNT = 300;
const DUST_SPREAD = 40;

// Backpack jetpack thrusters
let jetpackParticles: THREE.Points | null = null;
let jetpackPositions: Float32Array;
let jetpackVelocities: Float32Array;
let jetpackLifetimes: Float32Array;
const JETPACK_COUNT = 200;
let jetpackIndex = 0;

// Ground dust bursts (landing thumps, sprint footfalls)
let burstParticles: THREE.Points | null = null;
let burstPositions: Float32Array;
let burstVelocities: Float32Array;
let burstLifetimes: Float32Array;
const BURST_COUNT = 320;
let burstIndex = 0;

// Shot impacts: sparks off whatever the cutter hits (additive, bright)
let sparkParticles: THREE.Points | null = null;
let sparkPositions: Float32Array;
let sparkVelocities: Float32Array;
let sparkLifetimes: Float32Array;
let sparkColors: Float32Array;
const SPARK_COUNT = 256; // shot sparks, and the dust the Warden breathes in
let sparkIndex = 0;
const _sCol = new THREE.Color();
const _sUp = new THREE.Vector3();
const _sDir = new THREE.Vector3();

/**
 * Sparks where a shot lands: a hot spray back toward the shooter and up,
 * tinted by what was hit (crystal glows its own colour; rock is ember).
 */
export function spawnImpact(at: THREE.Vector3, back: THREE.Vector3, color: number, count = 10, speed = 6) {
  if (!sparkParticles) return;
  _sCol.setHex(color);
  _sUp.copy(at).normalize();
  for (let i = 0; i < count; i++) {
    const idx = sparkIndex;
    sparkIndex = (sparkIndex + 1) % SPARK_COUNT;
    _sDir
      .set(Math.random() * 2 - 1, Math.random() * 2 - 1, Math.random() * 2 - 1)
      .multiplyScalar(0.8)
      .addScaledVector(back, 0.9)
      .addScaledVector(_sUp, 0.6)
      .normalize()
      .multiplyScalar(speed * (0.35 + Math.random() * 0.75));
    sparkPositions[idx * 3] = at.x;
    sparkPositions[idx * 3 + 1] = at.y;
    sparkPositions[idx * 3 + 2] = at.z;
    sparkVelocities[idx * 3] = _sDir.x;
    sparkVelocities[idx * 3 + 1] = _sDir.y;
    sparkVelocities[idx * 3 + 2] = _sDir.z;
    sparkColors[idx * 3] = _sCol.r;
    sparkColors[idx * 3 + 1] = _sCol.g;
    sparkColors[idx * 3 + 2] = _sCol.b;
    sparkLifetimes[idx] = 0.6 + Math.random() * 0.4;
  }
}

/** One mote carried on a current: from `at` at `vel` (m/s), for `life` (0–1, about 0.4 s at 1). */
export function spawnMote(at: THREE.Vector3, vel: THREE.Vector3, color: number, life = 1) {
  if (!sparkParticles) return;
  const idx = sparkIndex;
  sparkIndex = (sparkIndex + 1) % SPARK_COUNT;
  _sCol.setHex(color);
  sparkPositions[idx * 3] = at.x;
  sparkPositions[idx * 3 + 1] = at.y;
  sparkPositions[idx * 3 + 2] = at.z;
  sparkVelocities[idx * 3] = vel.x;
  sparkVelocities[idx * 3 + 1] = vel.y;
  sparkVelocities[idx * 3 + 2] = vel.z;
  sparkColors[idx * 3] = _sCol.r;
  sparkColors[idx * 3 + 1] = _sCol.g;
  sparkColors[idx * 3 + 2] = _sCol.b;
  sparkLifetimes[idx] = life;
}

const _bNormal = new THREE.Vector3();
const _bFeet = new THREE.Vector3();
const _bTangentA = new THREE.Vector3();
const _bTangentB = new THREE.Vector3();

/**
 * Kick a ring of dust out along the surface: from the player's feet, or
 * from `at` (a point on the ground). `lift` is how much it rises vs spreads.
 */
function spawnGroundBurst(count: number, speed: number, at?: { x: number; y: number; z: number }, lift = 0.5) {
  if (!burstParticles) return;
  if (at) {
    _bFeet.set(at.x, at.y, at.z);
    _bNormal.copy(_bFeet).normalize();
  } else {
    const player = queries.player.first;
    if (!player) return;
    _bNormal.copy(player.object3d.position).normalize();
    _bFeet.copy(player.object3d.position).addScaledVector(_bNormal, -0.75);
  }

  // Tangent basis on the sphere surface
  _bTangentA.set(0, 0, 1).cross(_bNormal);
  if (_bTangentA.lengthSq() < 0.01) _bTangentA.set(1, 0, 0).cross(_bNormal);
  _bTangentA.normalize();
  _bTangentB.crossVectors(_bNormal, _bTangentA);

  for (let i = 0; i < count; i++) {
    const idx = burstIndex;
    burstIndex = (burstIndex + 1) % BURST_COUNT;

    const angle = Math.random() * Math.PI * 2;
    const outSpeed = speed * (0.4 + Math.random() * 0.6);

    burstPositions[idx * 3] = _bFeet.x;
    burstPositions[idx * 3 + 1] = _bFeet.y;
    burstPositions[idx * 3 + 2] = _bFeet.z;

    burstVelocities[idx * 3] =
      (_bTangentA.x * Math.cos(angle) + _bTangentB.x * Math.sin(angle)) * outSpeed +
      _bNormal.x * outSpeed * lift;
    burstVelocities[idx * 3 + 1] =
      (_bTangentA.y * Math.cos(angle) + _bTangentB.y * Math.sin(angle)) * outSpeed +
      _bNormal.y * outSpeed * lift;
    burstVelocities[idx * 3 + 2] =
      (_bTangentA.z * Math.cos(angle) + _bTangentB.z * Math.sin(angle)) * outSpeed +
      _bNormal.z * outSpeed * lift;

    burstLifetimes[idx] = 0.7 + Math.random() * 0.3;
  }
}

export function initParticleSystem() {
  // 1. Ambient floating dust setup
  const dustGeometry = new THREE.BufferGeometry();
  dustPositions = new Float32Array(DUST_COUNT * 3);
  dustVelocities = new Float32Array(DUST_COUNT * 3);
  dustAlphas = new Float32Array(DUST_COUNT);

  for (let i = 0; i < DUST_COUNT; i++) {
    dustPositions[i * 3] = (Math.random() - 0.5) * DUST_SPREAD;
    dustPositions[i * 3 + 1] = Math.random() * 15;
    dustPositions[i * 3 + 2] = (Math.random() - 0.5) * DUST_SPREAD;

    dustVelocities[i * 3] = (Math.random() - 0.5) * 0.3;
    dustVelocities[i * 3 + 1] = Math.random() * 0.15 + 0.05;
    dustVelocities[i * 3 + 2] = (Math.random() - 0.5) * 0.3;

    dustAlphas[i] = Math.random();
  }

  dustGeometry.setAttribute("position", new THREE.BufferAttribute(dustPositions, 3));
  dustGeometry.setAttribute("alpha", new THREE.BufferAttribute(dustAlphas, 1));

  const dustMaterial = new THREE.ShaderMaterial({
    uniforms: {
      uColor: { value: new THREE.Color(0xd8c6b0) },
      uTime: { value: 0 },
    },
    vertexShader: `
      attribute float alpha;
      varying float vAlpha;
      uniform float uTime;
      void main() {
        vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
        float d = -mvPosition.z;
        // Real motes are millimetres across: a pixel or two, never a blob.
        // Too close to focus on, they fade out instead of filling the lens.
        gl_PointSize = clamp(18.0 / d, 1.0, 2.5);
        vAlpha = alpha * smoothstep(1.2, 3.5, d) * (1.0 - smoothstep(18.0, 30.0, d));
        gl_Position = projectionMatrix * mvPosition;
      }
    `,
    fragmentShader: `
      uniform vec3 uColor;
      varying float vAlpha;
      void main() {
        float dist = length(gl_PointCoord - vec2(0.5));
        if (dist > 0.5) discard;
        float fade = smoothstep(0.5, 0.0, dist);
        gl_FragColor = vec4(uColor, vAlpha * fade * 0.55);
      }
    `,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });

  ambientDust = new THREE.Points(dustGeometry, dustMaterial);
  ambientDust.frustumCulled = false;
  renderer.scene.add(ambientDust);

  // 2. Jetpack thruster trail setup
  const jetpackGeometry = new THREE.BufferGeometry();
  jetpackPositions = new Float32Array(JETPACK_COUNT * 3);
  jetpackVelocities = new Float32Array(JETPACK_COUNT * 3);
  jetpackLifetimes = new Float32Array(JETPACK_COUNT);

  for (let i = 0; i < JETPACK_COUNT; i++) {
    jetpackPositions[i * 3] = 0;
    jetpackPositions[i * 3 + 1] = 0;
    jetpackPositions[i * 3 + 2] = 0;
    jetpackLifetimes[i] = 0; // Starts dead
  }

  jetpackGeometry.setAttribute("position", new THREE.BufferAttribute(jetpackPositions, 3));
  jetpackGeometry.setAttribute("lifetime", new THREE.BufferAttribute(jetpackLifetimes, 1));

  const jetpackMaterial = new THREE.ShaderMaterial({
    uniforms: {
      uStartColor: { value: new THREE.Color(0x88ddff) }, // hot blue-white core
      uEndColor: { value: new THREE.Color(0xff6622) },   // cooling ember
    },
    vertexShader: `
      attribute float lifetime;
      varying float vLifetime;
      void main() {
        vLifetime = lifetime;
        vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
        // Small, tight exhaust — oversized points wash out the whole screen
        gl_PointSize = clamp((7.0 * lifetime) * (180.0 / -mvPosition.z), 1.0, 42.0);
        gl_Position = projectionMatrix * mvPosition;
      }
    `,
    fragmentShader: `
      uniform vec3 uStartColor;
      uniform vec3 uEndColor;
      varying float vLifetime;
      void main() {
        if (vLifetime <= 0.0) discard;
        float dist = length(gl_PointCoord - vec2(0.5));
        if (dist > 0.5) discard;
        float fade = smoothstep(0.5, 0.0, dist);

        // Color transition based on lifetime
        vec3 color = mix(uEndColor, uStartColor, vLifetime);
        gl_FragColor = vec4(color, vLifetime * fade * 0.55);
      }
    `,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });

  jetpackParticles = new THREE.Points(jetpackGeometry, jetpackMaterial);
  jetpackParticles.frustumCulled = false;
  renderer.scene.add(jetpackParticles);

  // 3. Ground dust burst pool
  const burstGeometry = new THREE.BufferGeometry();
  burstPositions = new Float32Array(BURST_COUNT * 3);
  burstVelocities = new Float32Array(BURST_COUNT * 3);
  burstLifetimes = new Float32Array(BURST_COUNT);

  burstGeometry.setAttribute("position", new THREE.BufferAttribute(burstPositions, 3));
  burstGeometry.setAttribute("lifetime", new THREE.BufferAttribute(burstLifetimes, 1));

  const burstMaterial = new THREE.ShaderMaterial({
    uniforms: {
      uColor: { value: new THREE.Color(0xb08560) }, // kicked-up regolith
    },
    vertexShader: `
      attribute float lifetime;
      varying float vLifetime;
      void main() {
        vLifetime = lifetime;
        vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
        gl_PointSize = clamp((9.0 * lifetime) * (120.0 / -mvPosition.z), 1.0, 32.0);
        gl_Position = projectionMatrix * mvPosition;
      }
    `,
    fragmentShader: `
      uniform vec3 uColor;
      varying float vLifetime;
      void main() {
        if (vLifetime <= 0.0) discard;
        float dist = length(gl_PointCoord - vec2(0.5));
        if (dist > 0.5) discard;
        float fade = smoothstep(0.5, 0.0, dist);
        gl_FragColor = vec4(uColor, vLifetime * fade * 0.5);
      }
    `,
    transparent: true,
    depthWrite: false,
    blending: THREE.NormalBlending, // opaque dust, not glow
  });

  burstParticles = new THREE.Points(burstGeometry, burstMaterial);
  burstParticles.frustumCulled = false;
  renderer.scene.add(burstParticles);

  // 4. Shot impact sparks
  const sparkGeometry = new THREE.BufferGeometry();
  sparkPositions = new Float32Array(SPARK_COUNT * 3);
  sparkVelocities = new Float32Array(SPARK_COUNT * 3);
  sparkLifetimes = new Float32Array(SPARK_COUNT);
  sparkColors = new Float32Array(SPARK_COUNT * 3);
  sparkGeometry.setAttribute("position", new THREE.BufferAttribute(sparkPositions, 3));
  sparkGeometry.setAttribute("lifetime", new THREE.BufferAttribute(sparkLifetimes, 1));
  sparkGeometry.setAttribute("tint", new THREE.BufferAttribute(sparkColors, 3));
  const sparkMaterial = new THREE.ShaderMaterial({
    vertexShader: `
      attribute float lifetime;
      attribute vec3 tint;
      varying float vLife;
      varying vec3 vTint;
      void main() {
        vLife = lifetime;
        vTint = tint;
        vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
        gl_PointSize = clamp((2.0 + 5.0 * lifetime) * (60.0 / -mvPosition.z), 1.0, 14.0);
        gl_Position = projectionMatrix * mvPosition;
      }
    `,
    fragmentShader: `
      varying float vLife;
      varying vec3 vTint;
      void main() {
        if (vLife <= 0.0) discard;
        float d = length(gl_PointCoord - vec2(0.5));
        if (d > 0.5) discard;
        float core = smoothstep(0.5, 0.0, d);
        // White-hot when fresh, cooling to its tint
        vec3 c = mix(vTint, vec3(1.0), clamp(vLife - 0.55, 0.0, 1.0)) * 2.4;
        gl_FragColor = vec4(c * core * vLife, 1.0);
      }
    `,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  sparkParticles = new THREE.Points(sparkGeometry, sparkMaterial);
  sparkParticles.frustumCulled = false;
  renderer.scene.add(sparkParticles);

  // Feel events → dust
  // Dust comes off the regolith, not off a steel deck
  events.on("player:land", (impactSpeed) => {
    if (footing.metal) return;
    spawnGroundBurst(
      Math.min(40, Math.round(impactSpeed * 2.5)),
      Math.min(6, 1.5 + impactSpeed * 0.25),
    );
  });
  events.on("player:footstep", () => {
    const player = queries.player.first;
    // Only sprinting kicks visible dust — walking stays clean
    if (player?.playerControl?.isSprinting && !footing.metal) spawnGroundBurst(3, 1.2);
  });
  events.on("player:jump", () => !footing.metal && spawnGroundBurst(8, 2.0));
  events.on("player:dodge", () => !footing.metal && spawnGroundBurst(16, 2.6));
  // Things coming up out of the ground, and heavy things landing on it
  events.on("creature:surface", (pos, kind) => {
    const big = kind === "brute" || kind === "warden" || kind === "pillar";
    spawnGroundBurst(big ? 40 : kind === "mite" ? 8 : 18, big ? 4.5 : 2.6, pos, 0.9);
  });
  events.on("brute:slam", (pos) => spawnGroundBurst(36, 5.5, pos, 0.6));
}

export function updateParticleSystem(delta: number, elapsed: number) {
  // --- 1. Update Ambient Dust ---
  if (ambientDust) {
    let playerPos = new THREE.Vector3(0, 5, 0);
    if (queries.player.entities.length > 0) {
      playerPos = queries.player.entities[0].object3d.position.clone();
    }

    const posAttr = ambientDust.geometry.getAttribute("position") as THREE.BufferAttribute;
    const alphaAttr = ambientDust.geometry.getAttribute("alpha") as THREE.BufferAttribute;

    for (let i = 0; i < DUST_COUNT; i++) {
      dustPositions[i * 3] += dustVelocities[i * 3] * delta;
      dustPositions[i * 3 + 1] += dustVelocities[i * 3 + 1] * delta;
      dustPositions[i * 3 + 2] += dustVelocities[i * 3 + 2] * delta;

      const dx = dustPositions[i * 3] - playerPos.x;
      const dy = dustPositions[i * 3 + 1] - playerPos.y;
      const dz = dustPositions[i * 3 + 2] - playerPos.z;

      if (Math.abs(dx) > DUST_SPREAD / 2) {
        dustPositions[i * 3] = playerPos.x + (Math.random() - 0.5) * DUST_SPREAD;
        dustPositions[i * 3 + 1] = playerPos.y + Math.random() * 15;
        dustPositions[i * 3 + 2] = playerPos.z + (Math.random() - 0.5) * DUST_SPREAD;
      }
      if (Math.abs(dz) > DUST_SPREAD / 2) {
        dustPositions[i * 3] = playerPos.x + (Math.random() - 0.5) * DUST_SPREAD;
        dustPositions[i * 3 + 2] = playerPos.z + (Math.random() - 0.5) * DUST_SPREAD;
      }
      if (dy > 15) {
        dustPositions[i * 3 + 1] = playerPos.y + Math.random() * 2;
      }

      dustAlphas[i] = 0.3 + Math.sin(elapsed * 2 + i * 0.5) * 0.3;
    }

    posAttr.needsUpdate = true;
    alphaAttr.needsUpdate = true;
    (ambientDust.material as THREE.ShaderMaterial).uniforms.uTime.value = elapsed;
  }

  // --- 2. Update Jetpack Thrusters ---
  if (jetpackParticles) {
    const jetPosAttr = jetpackParticles.geometry.getAttribute("position") as THREE.BufferAttribute;
    const jetLifeAttr = jetpackParticles.geometry.getAttribute("lifetime") as THREE.BufferAttribute;

    // Age and move existing particles
    for (let i = 0; i < JETPACK_COUNT; i++) {
      if (jetpackLifetimes[i] > 0) {
        jetpackLifetimes[i] -= 3.0 * delta; // Decay lifetime
        if (jetpackLifetimes[i] < 0) jetpackLifetimes[i] = 0;

        jetpackPositions[i * 3] += jetpackVelocities[i * 3] * delta;
        jetpackPositions[i * 3 + 1] += jetpackVelocities[i * 3 + 1] * delta;
        jetpackPositions[i * 3 + 2] += jetpackVelocities[i * 3 + 2] * delta;
      }
    }

    // Spawn new particles if player is currently jetpacking
    const playerEntity = queries.player.entities[0];
    if (playerEntity && playerEntity.playerControl?.isJetpacking) {
      const playerObj = playerEntity.object3d;
      const normal = playerObj.position.clone().normalize();
      // Kinematic bodies report zero linvel — use the controller's velocity
      const velocity = playerEntity.playerControl.velocity;
      const velVec = new THREE.Vector3(velocity.x, velocity.y, velocity.z);

      // Anchor exhaust to the rig's actual backpack nozzles so the trail
      // stays glued to the suit through every pose
      const rig = playerObj.userData.rig as PlayerRig | undefined;
      const leftNozzle = rig
        ? rig.nozzleL.getWorldPosition(new THREE.Vector3())
        : new THREE.Vector3(-0.1, 0.1, 0.3).applyMatrix4(playerObj.matrixWorld);
      const rightNozzle = rig
        ? rig.nozzleR.getWorldPosition(new THREE.Vector3())
        : new THREE.Vector3(0.1, 0.1, 0.3).applyMatrix4(playerObj.matrixWorld);

      for (let t = 0; t < 2; t++) {
        const pos = t === 0 ? leftNozzle : rightNozzle;
        const idx = jetpackIndex;
        jetpackIndex = (jetpackIndex + 1) % JETPACK_COUNT;

        jetpackPositions[idx * 3] = pos.x;
        jetpackPositions[idx * 3 + 1] = pos.y;
        jetpackPositions[idx * 3 + 2] = pos.z;

        // Propel exhaust opposite to local surface normal (towards planet center) with some random spread
        const exhaustDir = normal.clone().negate();
        const spread = new THREE.Vector3(
          (Math.random() - 0.5) * 0.5,
          (Math.random() - 0.5) * 0.5,
          (Math.random() - 0.5) * 0.5
        );
        const pVelocity = exhaustDir.multiplyScalar(6.5).add(spread).add(velVec);

        jetpackVelocities[idx * 3] = pVelocity.x;
        jetpackVelocities[idx * 3 + 1] = pVelocity.y;
        jetpackVelocities[idx * 3 + 2] = pVelocity.z;

        jetpackLifetimes[idx] = 1.0;
      }
    }

    jetPosAttr.needsUpdate = true;
    jetLifeAttr.needsUpdate = true;
  }

  // --- 3. Update ground dust bursts ---
  if (burstParticles) {
    const posAttr = burstParticles.geometry.getAttribute("position") as THREE.BufferAttribute;
    const lifeAttr = burstParticles.geometry.getAttribute("lifetime") as THREE.BufferAttribute;

    const drag = Math.exp(-3.0 * delta);
    for (let i = 0; i < BURST_COUNT; i++) {
      if (burstLifetimes[i] > 0) {
        burstLifetimes[i] = Math.max(0, burstLifetimes[i] - 1.6 * delta);

        burstVelocities[i * 3] *= drag;
        burstVelocities[i * 3 + 1] *= drag;
        burstVelocities[i * 3 + 2] *= drag;

        burstPositions[i * 3] += burstVelocities[i * 3] * delta;
        burstPositions[i * 3 + 1] += burstVelocities[i * 3 + 1] * delta;
        burstPositions[i * 3 + 2] += burstVelocities[i * 3 + 2] * delta;
      }
    }

    posAttr.needsUpdate = true;
    lifeAttr.needsUpdate = true;
  }

  // --- 4. Sparks: fly, fall toward the planet, cool ---
  if (sparkParticles) {
    let any = false;
    for (let i = 0; i < SPARK_COUNT; i++) {
      if (sparkLifetimes[i] <= 0) continue;
      any = true;
      sparkLifetimes[i] = Math.max(0, sparkLifetimes[i] - 2.6 * delta);
      const px = sparkPositions[i * 3];
      const py = sparkPositions[i * 3 + 1];
      const pz = sparkPositions[i * 3 + 2];
      const inv = 1 / Math.hypot(px, py, pz);
      const g = 14 * delta;
      sparkVelocities[i * 3] -= px * inv * g;
      sparkVelocities[i * 3 + 1] -= py * inv * g;
      sparkVelocities[i * 3 + 2] -= pz * inv * g;
      sparkPositions[i * 3] += sparkVelocities[i * 3] * delta;
      sparkPositions[i * 3 + 1] += sparkVelocities[i * 3 + 1] * delta;
      sparkPositions[i * 3 + 2] += sparkVelocities[i * 3 + 2] * delta;
    }
    if (any || sparkDirty) {
      sparkDirty = any;
      sparkParticles.geometry.getAttribute("position").needsUpdate = true;
      sparkParticles.geometry.getAttribute("lifetime").needsUpdate = true;
      sparkParticles.geometry.getAttribute("tint").needsUpdate = true;
    }
  }
}
let sparkDirty = false;
