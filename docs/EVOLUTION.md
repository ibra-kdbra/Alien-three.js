# ASTRA: LOST SIGNAL — Evolution Record

How a spherical-gravity physics demo became a three-act survival-action game,
change by change. The companion knowledge graph — [`evolution.svg`](./evolution.svg) —
shows the same history as seven system lanes crossing six eras; this file is the
written record behind every node in that picture.

**Was:** a monolithic demo with a rigidbody astronaut that sank into terrain, a
camera that flipped upside-down past the equator, an unusable hover rover, stock
textures, no story, no combat, no audio, no tests.

**Now:** a fixed-timestep, ECS-driven, fully procedural survival-action game —
three narrative acts, three creature kinds, a mini-boss guarding a terrain
feature sculpted two eras before it mattered, generative music, gamepad support,
act checkpoints, an assist mode, and a headless browser test suite that walks
the entire win path and the death/retry path in CI on every push.

---

## Era 1 — Prototype ("was")

The first playable: *Implement Alien Physics Game prototype with spherical
gravity and vehicle system*.

- Monolithic `Game` class; variable-timestep loop, so physics behavior changed
  with framerate.
- Dynamic rigidbody astronaut — it could (and did) sink into the terrain.
- Orbit camera with world-space up — tilted diagonally as you walked, inverted
  entirely in the southern hemisphere.
- A hover rover with raycast suspension that the player could never actually
  use, but could collide with.
- GLB/texture assets fetched by a download script; stock textures that read as
  a cheap game.
- A "collect the beacons" objective with no story, acts, or stakes; the pickup
  token itself had a collider that blocked the player.
- Glassmorphism HUD, a loading screen, no audio, no tests.

Every one of these deficiencies was called out in playtesting and became a
target for the rewrites below.

## Era 2 — ECS Foundation (rewrite #1)

The prototype was torn down to managers, factories, and a real entity system.

- **miniplex ECS** world with typed components and queries; `eventemitter3`
  event bus decouples systems from UI.
- Managers (`Asset`, `Input`, `Physics`, `UI`, `Audio`, `Debug`) and factories
  (`Player`, `Environment`, `Beacon`, `Hazard`, `Dropship`).
- **Rapier (WASM)** replaces the ad-hoc physics; global gravity disabled in
  favor of manual spherical gravity.
- Simplex-noise terrain deformation with triplanar PBR shading; atmosphere
  fresnel and starfield/nebula GLSL skybox.
- Jetpack with fuel economy and dual-thruster exhaust trails; sonar scanner
  pings (KeyF); upright spherical movement.
- Beacons and hazards spawn on the sphere surface, aligned to local normals.
- Dropship + landing pad with procedural models, engine flames, and a player
  extraction sequence.
- Solid tactical sci-fi HUD replaces glassmorphism; the WebAudio manager is
  born — from here on, **every sound in the game is synthesized, zero audio
  files shipped**.

## Era 3 — Engine Redesign (rewrite #2)

The engine was rebuilt around determinism and correctness of the core feel.

- **Fixed 60 Hz simulation with render interpolation**: gameplay and physics
  advance in exact 1/60 s increments; the render pass blends the last two
  physics snapshots. The game plays identically at 30, 60, or 240 FPS.
- Physics exposes a single fixed-step API driven by the engine loop; per-step
  transform snapshots feed the interpolator.
- **Kinematic character controller** (KCC) with manual spherical gravity
  replaces the dynamic rigidbody — no more submerging, ever.
- The monolithic `PlayerControlSystem` splits into Character / Camera /
  Scanner systems.
- **Seeded, radius-independent terrain shared by the render mesh and the
  physics trimesh** — what you see is exactly what you collide with, and every
  run generates the identical planet (this later makes headless testing
  deterministic).
- Planet rescaled to a 200 m radius world with pad-relative spawn and clutter
  exclusion zones; the landing pad is seated into the terrain undulation.
- Game state machine: `boot / playing / gameover / won`; oxygen drain gated on
  state; dropship pad becomes a refuel zone.
- Edge-triggered input detection for buffered actions and toggles.
- Screen-space waypoint markers with live distances and edge arrows; jetpack
  fuel gauge; low-oxygen red heartbeat vignette; player-following sun shadow
  frustum.
- The unusable rover and dead props were cut — everything that remains in the
  world serves the run.
- `puppeteer-core` added for headless smoke testing (ad-hoc scripts at first).

## Era 4 — World & Story

The planet became a place and the objective became a mission.

- **Terrain v2**: sculpted biomes, a vertex-color palette — and **the Scar**,
  a basin cut ~175 m deep into the surface. At the time it was scenery; two
  eras later it becomes the finale arena.
- Camera v2: explore/focus modes, smoothed look, a persistent settings store,
  and an in-game settings menu on C.
- **Bug class fixed — invisible walls:** relay proximity sensors were solid to
  the character controller; the KCC now excludes sensors
  (`QueryFilterFlags.EXCLUDE_SENSORS`).
- **Bug class fixed — camera inversion:** `camera.up` copies the planet
  normal before every `lookAt`; the southern hemisphere is indistinguishable
  from the north. The camera boom raycast is sensor-safe; an intro descent
  sequence lands the player.
- **Three-act mission director**: Act I (find the supply cache), Act II (bring
  three relay nodes online, in order, with gating), Act III (evac countdown —
  reach the dropship before the storm closes).
- The Meridian story: datapad transmissions, act title cards, a mission log
  feed, and a debrief screen; hazard glow domes replace point lights.
- Procedural astronaut model with an aim pose; procedural canvas textures for
  hull plating, deck, suit fabric, and stenciled crates; ship hull colliders.
- Relay gating (out-of-order relays refuse to boot), beam dimming, supply
  cache prop, dropship liftoff sequence the camera watches.
- Renderer perf pass: MSAA dropped behind the composer, device-pixel-ratio cap.
- Testing practice hardened: **reachability is proven by walking, not
  teleporting** — teleports land inside sensor volumes and mask exactly the
  bug class above.

## Era 5 — Combat Identity

The "Doom replicate, not a copy" mandate: pressure, pace, and a reason to aim —
with its own identity: **oxygen is health, ammo is heat, kills are breath**.

- **Storm-spawn creatures**: surface-locked hunters with burrow/hunt/lunge
  states, great-circle pursuit on the sphere, O₂ drain on contact, and shard
  drops on death. No physics bodies — pure surface math, cheap enough for
  packs.
- **Arc cutter**: hitscan weapon earned at the supply cache; heat build-up
  and venting instead of ammo; a distance-scaled aim-assist cone.
- **The economy**: creatures drain O₂, kills drop O₂ shards — health and
  ammo are one meter, and fighting is how you keep breathing.
- Relay boots become **arena defenses**: waves of 3 / 5 / 8 creatures.
- Act III spawns pursuit packs on a timer; kill stats surface in the debrief.
- Quality tiers (high/medium/low: DPR, bloom, chromatic aberration, shadow
  size) with FPS-based auto step-down — the game holds up on 2012 integrated
  GPUs; a quality cycle button with a label that stays in sync.
- Combat SFX: arc fire, creature alert, shatter; cutter heat bar; LMB hint.
- `__astra` test probe grows combat hooks: mission state, creature counts,
  bolt telemetry, `killWave`, `teleport`, perf counters.

## Era 6 — Survival Complete ("now")

Playability, fairness, payoff, and verification.

- **Creature kinds**: *skitter* (melee rush), *spitter* (ranged bolts from a
  pooled projectile system, windup telegraph), and the **brute** — a 2.6×
  mini-boss with 500 HP, a telegraphed AoE slam, and a half-health call that
  summons minions.
- **The Scar pays off**: the final relay was moved into the Scar basin
  (surface radius ≈ 191 m vs. 200 m nominal), so Act II ends with a descent
  into the terrain feature sculpted in Era 4 — guarded by the brute.
- **Act checkpoints**: dying in Act III no longer means starting over. Progress
  (cache found, relays online) survives the one-click retry via
  `sessionStorage`; the retry resumes at the start of the reached act with a
  recharged suit, repositioned at the last objective.
- **Quick restart flow**: game-over and mission-complete screens are one-click
  retries — reload, skip the start screen and intro, re-arm pointer lock and
  audio on first click.
- **Assist mode** (settings menu): 0.6× incoming damage and +60 s on the evac
  clock — persisted, honest, and labeled.
- **True pause**: the settings menu freezes the simulation (O₂, creatures,
  countdowns) by zeroing the fixed-step accumulator; the world renders frozen.
- **Gamepad support** (standard mapping, poll-based): analog walk with
  magnitude preserved, right-stick look through the same accumulator as the
  mouse, RT fire, A jump, LT/L3 sprint, X interact, Y camera, Select scanner.
- **Generative music**: a lookahead scheduler improvises over an A-minor
  pentatonic scale; note density tightens per act (2.4 s → 1.5 s → 0.9 s
  intervals, Act III up an octave) over per-act drone tones and a storm-wind
  layer. Still zero audio files.
- Hit feedback: damage vignette, throttled damage alarm, "play again" prompt.
- **In-repo test suite** (`npm test`): boots Vite, drives headless Chrome
  (SwiftShader) through
  - the **full win path** — relay gating refusal, cache→cutter, three arena
    legs with expected spitter counts and bolts in flight, brute present at
    the final relay, player radial distance < 197 m proving the Scar descent,
    Act III countdown ticking, liftoff ascending — and
  - the **death/retry path** — storm death, game-over screen, one-click
    retry, checkpoint restore to Act III, pointer-lock re-engage —
  polling live game state (never sleeping fixed durations, never hardcoding
  positions) so sim-time dilation under software rendering can't flake it.
- **GitHub Actions CI**: type-check + production build + the full headless
  suite on every push and PR.
- **Bug class fixed — teleport sweep:** hard-setting a rigidbody's translation
  left the visual/interpolated position stale for a tick and swept it along
  the old→new chord for a frame, which could trip proximity triggers
  (instant extraction on checkpoint restore). `snapTransform()` now hard-cuts
  the object and its interpolation snapshot on every scripted reposition.

---

## Engineering lessons the history encodes

1. **Fixed timestep + seeded procgen = testable game.** Determinism was built
   for feel (identical play at any FPS) but is what makes a browser game
   verifiable in CI with software rendering at 1–5 FPS.
2. **Prove reachability by walking.** Teleport-based tests land inside sensor
   volumes and skip the exact collision bugs players hit.
3. **Sensors are a bug class.** Both the character controller and the camera
   boom must explicitly exclude sensor colliders.
4. **On a sphere, `up` is a variable.** Every camera and character operation
   derives up from the planet normal, never from world Y.
5. **Scripted repositions must snap the whole transform stack** — body,
   visual, and interpolation history — or one stale tick can end the game.
6. **Pay off your terrain.** The Scar existed for two eras as scenery; moving
   the finale into it turned topology into narrative for free.

## Stack

Three.js · Rapier (WASM) · miniplex ECS · eventemitter3 · WebAudio (all sound
synthesized) · Vite · TypeScript · puppeteer-core + headless Chrome ·
GitHub Actions. Planet radius 200 m; simulation locked at 60 Hz; 285+ commits.
