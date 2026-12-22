# ASTRA: LOST SIGNAL — Evolution Record

How a spherical-gravity physics demo became a chaptered survival-action campaign,
change by change. The companion knowledge graph — [`evolution.svg`](./evolution.svg) —
shows the same history as seven system lanes crossing the eras; this file is the
written record behind every node in that picture.

**Was:** a monolithic demo with a rigidbody astronaut that sank into terrain, a
camera that flipped upside-down past the equator, an unusable hover rover, stock
textures, no story, no combat, no audio, no tests.

**Now:** a fixed-timestep, ECS-driven survival-action game — three narrative
acts, three creature kinds, a mini-boss guarding a terrain feature sculpted
eras before it mattered, generative music, gamepad support, act checkpoints, an
assist mode, a headless browser test suite that walks the entire win path and
the death/retry path in CI on every push — and, since the v8 presentation
overhaul, a rigged CC0 astronaut with skeletal animation, PBR-textured terrain
under image-based lighting captured from its own procedural sky, dynamic
rigid-body debris, and a camera that bobs, dips, leans and kicks.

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

## Era 7 — Presentation Overhaul (v8)

The game was mechanically complete but presented like a prototype: untextured
primitives, no environment lighting (metals rendered black), a vertex-color
terrain, and a UI with inline-style leaks. v8 attacked presentation on every
axis at once — without moving a single gameplay number the test suite checks.

- **Asset pipeline reborn**: the vestigial prototype loader (14 MB of orphaned
  Khronos sample files fetched at boot and thrown away) was deleted and
  replaced by a manifest-driven, failure-tolerant AssetManager — every asset
  is optional, a missing file logs a warning and falls back to the procedural
  version, and `assets:loaded` always fires. CI can never wedge on an asset.
- **GLB astronaut**: the CC0 Quaternius armored-EVA astronaut (rigged, 20.7k
  verts) replaces the primitive rig, with an AnimationMixer state machine
  (idle/idle-gun/aim/walk/run/run-shoot) whose loop speed tracks actual
  velocity. The procedural arc cutter rides the hand bone; nozzle locators
  keep the jetpack trails glued on. The old procedural astronaut remains as
  the load-failure fallback behind the same rig contract. Gotchas encoded:
  GLTFLoader sanitizes bone names (`Wrist.R` → `WristR`), `Box3.setFromObject`
  measures skinned meshes in bind space (wrong by ~35×), and FBX armatures
  carry a baked ×100 bone scale that bone-space attachments must divide out.
- **Creatures upgraded, deliberately not replaced**: every open-licensed
  rigged creature surveyed was cartoonish — swapping them in would have cost
  the game its crystalline storm-spawn identity. Instead the procedural bodies
  gained staggered double shard rings, dark basalt root collars, and additive
  core halos.
- **Terrain textures**: ambientCG rock + cracked-ground PBR sets (CC0, 1K)
  blended per-fragment by a per-vertex rock mask (ranges, cliffs, the Scar)
  through world-space triplanar projection — the biome vertex colors became
  the tint layer, the hash grain now also breaks tiling. Geometry, noise and
  the physics trimesh are untouched: determinism bit-for-bit.
- **IBL from the game's own sky**: the procedural skybox is rendered once at
  boot into a 128px cube target and PMREM-convolved into `scene.environment`
  — visors, hulls and beacon crystals finally reflect the actual nebula, at
  zero asset cost.
- **First dynamic rigid bodies**: a pooled 40-slot debris system with manual
  radial gravity (impulses skip sleeping bodies so chunks settle). Creature
  deaths burst chunks, the brute's slam scatters a ring and wakes nearby
  debris, kickable pebbles dot the landing mesa. Strictly visual — collision
  groups keep debris out of the character controller and the camera boom, so
  the deterministic suites never see it.
- **Feel pass**: gravity 18→22 with jump speed rebalanced to keep the apex
  (falls read planetary, not moon-bouncy), split accel/decel for a momentum
  skid, stronger air control, slope-slide creep above 42° from the KCC's real
  contact normals; camera head bob, spring-damped landing dip, strafe lean,
  and a per-shot weapon kick — every one behind a settings toggle.
- **UI redesign**: translucent blurred panels, bar state classes replacing
  JS-inline gradients, the quality button and crosshair brought into the token
  system (`currentColor`), SVG waypoint icons replacing platform-dependent
  Unicode glyphs, a crosshair hit-confirm pulse, `prefers-reduced-motion`
  support, and real responsive coverage.

## Era 8 — Campaign Foundation (M1)

The single mission becomes the first chapter of a campaign
([`DESIGN.md`](./DESIGN.md)). This era changes how the game is built, not how
Chapter 1 plays: the headless suites run the same win and death paths before
and after.

- **The story as data**: `src/campaign` describes a chapter as acts of
  objectives — *reach* a place, bring a *relay* online, *evacuate* before the
  storm — each with an outcome (transmissions, O₂, the cutter, log lines). The
  mission director runs whatever chapter is active instead of hard-coding three
  acts. Relay waves, the evac countdown and its pursuit packs moved from
  constants in systems into the chapter.
- **Chapter 1 ported as-is**: every string, position, wave size and timing
  carried over and checked against the old `MissionData.ts`; the out-of-order
  path (a relay reached before the cache skips Act I) is kept as a rule, not
  a special case.
- **Transmissions** got their own manager and a second channel: recorded logs
  (amber) and live radio (cyan, LIVE marker), which the next chapter's
  story needs.
- **Saves**: the retry checkpoint moved from sessionStorage to a versioned
  save in localStorage, written after every objective. The title screen
  offers CONTINUE and NEW RUN (a stray click can't wipe a save), and a
  chapter list with best times once a chapter is won. A checkpoint in the old
  format is carried over.
- **Bug class fixed — sampled assertions:** the mission suite looked for a
  spitter bolt in flight every few hundred milliseconds and gave up after a
  minute of wall clock. A bolt lives about a second of sim time, and
  SwiftShader runs the sim several times slower than real time, so it failed
  at random legs. It now counts bolts fired and budgets in sim seconds.
- **A third suite**, `smoke-save`, covers saving, CONTINUE, NEW RUN, the
  chapter list, a corrupt save and the migration.

## Era 9 — Interface Redesign

The owner's verdict on the old HUD: unreadable. Three reviews (UX
architecture, visual design, game design), each run with an
[agency-agents](https://github.com/msitarzewski/agency-agents) persona over
captures of every screen, agreed on why: four always-on corner panels at
equal weight, every message in one 11px log, an O₂ percentage that was never
on screen (clipped by its own container), and no information during fights.
Their merged spec was then built and checked by a fourth, finish-gate review.

- **Three things win the screen**: O₂ (a 32px number, a cell bar with the
  30/15 thresholds marked, how fast it is falling and why — SPRINT, VENT,
  CONTACT, UPLINK — and time left at that rate), what to do now (one
  objective banner whose distance matches the marker), and what is hurting
  you (damage-direction arcs around the crosshair).
- **Removed**: the OS panel, the permanent control list, the quality button,
  the signal bar (relay pips instead), the suit row, the sprint row, and the
  mission log (an event feed of short-lived toasts instead).
- **Fights explain themselves**: the banner switches to "CLEAR THE
  STORM-SPAWN · N LEFT" with the guardian's health when it is up; the old
  text said "hold the area", which was never the rule. Cutter heat is an arc
  on the reticle, with VENTING when it locks.
- **Every message has one home**: story in the transmission panel (▶ REC /
  ● LIVE, a read-time bar, the queue count), news in the feed, damage and
  O₂ changes in the vitals and reticle, the storm countdown in the banner,
  debug lines in the console. One text block in the centre at a time: act
  cards hold transmissions, toasts and prompts.
- **Teaching in context**: one prompt at a time below the crosshair, on cue,
  gone once done, remembered in the save, labelled for the last device used.
- **A real pause**: Esc, C, Start or losing the pointer freezes the
  simulation behind a menu (resume, restart from checkpoint, quit; camera,
  comfort, gameplay, display and a controls table). A retry waits behind
  "click to deploy" instead of running while the pointer is free.
- **Ends that teach and reward**: death says what killed you, a tip for that
  cause, where the O₂ went in the last minute and where the retry resumes;
  the win hides the HUD for the lift-off, then debriefs with a best time.
  Both wait a second before taking input.
- **A visual system**: one token set where each colour means one thing, a
  type scale with nothing below 12px, one panel style, square controls,
  responsive rules for small screens, reduced-motion support. Glitch layers
  take the text's own colour instead of a fixed cyan and purple.

---

## Era 10 — Combat (M2)

Fights used to be a crowd running straight at the player: every skitter
lunged at once, spitters fired from wherever they stood, and nothing on
screen said what was about to happen. M2 gives the storm-spawn a director and
the player two new tools, and every behaviour is checked in a new headless
suite.

- **Perception.** Creatures surface unaware. They see 24 m (15 m in a storm)
  and hear the cutter at 32 m, a sprint at 14 m and the jetpack at 20 m; they
  lose you after 4 s out of contact and search your last known position.
  Being hit always engages them.
- **A wave director.** At most two skitters hold attack tokens; only a token
  holder may crouch and lunge, and it hands the token back after the lunge.
  The rest hold a ring at 6.5 m in slots that turn slowly around the player,
  assigned so nobody crosses the circle. Spitters keep a 13 m ring and move to
  a new perch after every shot.
- **Morale.** A creature below 35% health falls back once, then returns. A
  wave that loses half its number regroups ("THEY'RE FALLING BACK").
  Reinforcements, evacuation packs and the guardian's summons come up behind
  the player, and the feed says so.
- **Charge shot.** Hold right mouse or LB for 0.8 s, release: a thick beam
  that pierces everything in line for 90 damage and 45 heat. The reticle arc
  fills, then reads CHARGED · RELEASE.
- **Pulse.** Q or RB: stuns everything within 6 m for 1.6 s (half for the
  guardian), shoves it 4 m, swats bolts out of the air; 8 s cooldown, shown
  under the O₂ bar. A prompt teaches it the first time three creatures crowd
  in, and the charge during the first big wave.
- **Readable threats.** The guardian's slam draws a red ring where it will
  land, tracking during the crouch and locking at the jump. Wind-ups and
  creatures surfacing off screen show as arrows on the screen edge.
- **Codex and journal.** Sonar pings unlock field notes on what they find
  (skitter, spitter, guardian, relay, vent), as do the first shard and the
  cutter. The pause menu gains a JOURNAL tab with the codex (locked entries
  say how to find them) and every transmission heard, newest first, kept in
  the save.
- **Relay uplink.** A relay that is booting no longer refuels the suit, so a
  defence is a real trade between air and holding ground.

---

## Era 11 — The Rim Station (M3)

The campaign's second chapter, and the first ending rewritten to lead into
it. Chapter 2 is new data on the same planet; the engine work it needed
(two objective kinds, set pieces, a tool, a creature) is general.

- **Chapter 1 ends sheltering.** AURA can't lift off through the storm:
  reaching the pad seals the hatch, the ship shudders on the pad, and the
  call goes out. Rescue is forty days out, and what answers first is a
  MERIDIAN beacon, live, from deep inside the Scar. The debrief shows that
  transmission, keeps it in the journal, and offers CONTINUE · CHAPTER 2.
- **The dropship only takes you aboard during an evacuation.** It used to
  open whenever every relay was online, which in a later chapter (relays
  already up) would have ended the run at the pad.
- **Chapter 2 — The Rim Station.** From AURA past the pilot's crashed
  lander (the fourth name on the roster) to MERIDIAN's forward base on a
  shelf of basalt columns at the Scar's rim, 22 m up: higher than the
  jetpack climbs. Restore the generator, the scrubbers and Sol's lab, then
  hold the station through a storm. Sol's research says what the storm-spawn
  are; her last entry asks why she went down into the Scar.
- **The tether.** E or X fires a line where the camera looks. On rock or
  steel it reels the player in and pops them over the lip; on the shelf's
  anchor posts it carries them up the cliff face and across onto the deck.
  On a creature it drags it to the player's feet, stunned: a spitter on the
  cliff wall comes off its perch. While the line pulls, the character
  controller may slide up walls it would refuse on foot.
- **The stalker.** Only in the storm. Almost invisible while still, a
  shimmer when it moves in bursts, three clicks before it strikes for 12 O₂,
  then it backs off into the weather. A sonar ping, a hit or a pulse shows
  it; when the storm passes, every stalker sinks back into the rock.
- **New objective kinds.** *Activate*: stand at a machine while it boots;
  its hum vents a wave that climbs the columns, and it comes online once the
  boot is done and the wave is dead. *Survive*: hold out while the storm
  rolls in and out, with stalker packs. A restored station becomes a refuge
  that refills the suit across its deck.
- **Set pieces from data.** A chapter lists its sites (lander, shelf,
  consoles); one factory builds them, with colliders, and creatures are
  given a raised ground over a shelf so they climb it.
- **Codex.** The lander, the tether, the station, the immune response and
  the stalker.

---

## Era 12 — Into the Scar (M4)

Chapter 3, and the first boss. The chapter is data again; what it needed
from the engine (terrain shaped per chapter, two objective kinds, three
creatures) is general.

- **The open floor.** A chapter can now shape the terrain before the
  planet is built: Chapter 3 opens a sinkhole 32 m deep in the Scar floor.
  Old basalt ledges step down its wall. The run starts on the rim station
  deck, where Chapter 2 left the player, with the station still running.
- **Falls hurt.** Landing faster than a ~15 m free fall costs O₂ (a 30 m
  drop costs about 28); holding the jetpack while falling brakes it, and a
  prompt teaches that the first time. The descent is ledge by ledge, with
  the jetpack or the tether for the gaps.
- **Crystal echoes.** A sonar ping beside a memory crystal replays what it
  kept: Renn's ghost stands up and walks the way he went, down to the next
  ledge. Three echoes lead to the floor, where Renn himself stands fused
  into a column of crystal. His last echo says what the planet is.
- **Burrower.** Travels under the ground, seen only as a ripple. Under the
  player it stops and the ripple quickens for a second (with a rumble),
  then it erupts for 14 O₂ and throws the player up. Up, it can be shot;
  then it goes back down. A pulse forces it up.
- **Mites.** A hissing swarm, tiny and fast, draining a little on contact.
  Close by, they jam the sonar ("SONAR JAMMED"), so a crystal can't be read
  until they're gone. A pulse kills them outright.
- **The Warden.** The antibody grown to full size, in three phases: slams
  with a 6 m ring on the ground before each; at two thirds it roots and
  raises three crystal pillars (each marked on the ground before it
  erupts, each firing like a spitter) that hold a shield over it until
  they break; at one third the storm pours into the Scar with stalkers
  and mites, and it slams faster. When it dies, Vasquez speaks, live.
- **Aiming at real cores.** The cutter and the charged shot used to aim
  0.4 m above every creature but the brute, which missed tall bodies; they
  now aim at each body's own core, and big bodies are wider targets.
- **New objective kinds.** *Echo* (ping a crystal in range) and *boss*;
  objectives can also start an ambush.
- **Level where it should be.** The terrain mesh has ~4.6 m between
  vertices, too coarse to keep a sinkhole's floor level: the player slid
  across it. The pit floor and the station deck are now discs that follow
  the planet's curve, with matching colliders, so standing still means
  standing still (a flat plate tilts away from local up at its edge).

---

## Era 13 — Realism Pass

The owner's verdict: the game looked cartoonish. A capture rig takes the
same eight views (pad, plains, Scar, creatures, shelf, deck, sinkhole rim
and floor) before and after every change, so each step was judged on
pictures rather than on settings.

- **Dust, not bokeh.** Ambient dust was drawn at 600 ÷ distance pixels: a
  mote a metre from the lens filled the screen. Motes are now one to two
  and a half pixels, dust-coloured, and fade out before the camera.
- **A sky with air in it.** The sky is computed against the player's own
  horizon and the sun's height there: a dark slate zenith over a warm dusty
  horizon, forward-scattered glare around a real sun disc, faint wisps in
  the upper air, stars and the galaxy only where the air is thin or the
  sun is down. The gas giant is a lit sphere in muted bands whose phase
  follows the sun. Fog takes the haze's colour, so distant ground melts
  into the horizon; the sun, sky light and reflections all follow the same
  day/night value, and storms blend over it.
- **Photographic ground.** New CC0 photo textures (Poly Haven) for dust and
  rock, a second finer texture scale near the camera, and the biome palette
  turned from a dye into a tint.
- **Real materials.** Basalt columns, ledges and the pit floor wear a dark
  rock photo texture; boulders are noise-shaped and smooth instead of
  faceted polyhedra; the deck is worn diamond plate; the suit is off-white
  fabric and matte hardware instead of glossy plastic; the cockpit is
  smoked glass; the pad's neon ring and fresh paint are dimmed and worn.
- **Crystal, not neon.** Crystals and storm-spawn are glassy and faceted,
  quartz-shaped, lit mostly by what they reflect with a faint glow at the
  root. A test that switched each lighting term off in turn found that the
  flat violet came from the inner glow, so it was turned right down.
- **A camera, not a viewport.** AgX tone mapping (ACES had pushed saturated
  hues to neon), ambient occlusion on high quality, softer bloom, and a
  final grade: gentle contrast, a little less saturation, cool shadows and
  warm highlights, a light vignette and fine film grain.
- **A second opinion.** A technical-art review of the before/after
  captures (an [agency-agents](https://github.com/msitarzewski/agency-agents)
  persona) found it no longer cartoonish but still sterile CG, and its
  fixes went in: a hard sun with weak, dust-coloured fill instead of a blue
  sky light; dust kept on flat ground and shed by steep faces (height-
  painted pale caps had followed the contours like flour); crystals milky
  at the root and clear at the tip, the memory columns clear through the
  middle and dense at the edges; panel seams and banked dust on the
  station dome, rounded edges on boxes; creatures rooted in basalt; and
  no CRT scanline overlay over the world.
- **Found on the way.** The station deck and pit floor had been invisible
  from above (their triangles faced down; the two-sided colliders hid it).
  A pointer-lock request without a fresh click threw an unhandled rejection
  that covered the screen with an error overlay; it is now caught.

---

## Era 14 — The Breathing Heart (M5): the campaign is complete

The last chapter, the final choice and both endings. Four chapters now play
end to end, each loading the next from its debrief.

- **The storm as terrain.** The Heart, a vent a hundred metres past the
  rim station, breathes: a lull, then a gust that blows outward across the
  plains for six seconds, pushes the player, closes the haze and hides what
  moves in it (creatures see less in a gust). Boulder clusters along the
  trail are shelter: in their lee the wind falls to a tenth. The banner
  carries the clock: "THE HEART BREATHES OUT IN 0:08", then "GUST — GET IN
  THE LEE OF ROCK". The push is an extra movement each tick, not a force in
  the player's velocity, so it pushes steadily instead of building speed.
- **Vasquez.** At the bottom of the Heart, in its quiet eye, the commander
  stands in the player's own suit, worn and dust-stained, crystal breaking
  out of her shoulders and back. She says what the network costs.
- **The choice.** At MERIDIAN's master uplink, a decision panel: the world
  is paused behind it, each answer states its cost, and nothing closes it
  but an answer (mouse, keys 1 and 2, or a controller's A and X). It only
  opens once her lines have played.
- **Branches.** An objective can belong to a branch; choosing marks the
  other branch's objectives skipped, and the branch is saved with the
  checkpoint, so a retry resumes on the same side of the decision.
  *Broadcast*: the planet wakes, hold on at the uplink through the storm
  until the rescue lock holds; "SIGNAL HOME", with Vasquez cut off
  mid-sentence. *Silence*: shut the network down, the wind stops breathing,
  sit with her; "SILENCE", day one of forty. The save keeps every ending
  reached, and the chapter list shows them.

## Era 15 — The Playtest: making it play

The campaign was complete and the screenshots looked right, but it played at
one or two out of ten. This era is what playing it showed, measured instead
of guessed: a harness that stops the game's own loop and steps it at exactly
1/60 s with real keyboard and mouse events between frames (so software
rendering's 1 fps doesn't stretch the simulation or drop clicks), and a bot
that plays Chapter 1 with inputs only — mouse to look and aim, WASD, the
trigger, the pulse — no teleports.

- **Latency.** Mouse look was smoothed by default: a flick reached 42% on
  the first frame and settled after nine (150 ms). It is now 1:1, in one
  frame; the camera's look-ahead (which drifted the view off the mouse while moving)
  and its mouse-driven roll are gone. A click shorter than a tick now always
  fires.
- **Hitches.** WebGL compiles a shader the first time something is drawn:
  the first wave, the first shot, the first shatter each stalled a frame
  mid-fight. Every shader, including the shadow pass's, now compiles behind
  the title screen; a full fight with every creature kind compiles none.
  The quality tiers no longer switch shadows (that recompiled every lit
  shader when the auto-detect stepped down nine seconds into the first run).
- **GPU cost.** Seven full-screen passes became four (tone mapping, grade
  and the O₂ warning are one pass; FXAA moved after it, where it belongs);
  eight point lights became three (every lit pixel paid for all eight, five
  of them dark); creature bodies are merged into four meshes each instead of
  ~19, so a full fight draws 129 calls instead of 188. First runs start on
  Medium; ambient occlusion is High only.
- **Collision.** The landing pad sat 5 cm *under* the terrain at its centre:
  the ground showed through the deck and the player walked on dirt. It is a
  raised deck on a sloped skirt with a solid convex collider. Every rock had
  a ball collider of 0.75 × its random scale whatever its size — you sank
  into big boulders and floated over small ones; each rock now collides as a
  convex hull of its own shape. Crystal shards are solid.
- **Shooting.** The beam was a cone test around each creature's core that
  ignored the world: it shot through rock, the ship and the ground, and
  missed a body it visibly crossed. It is now a thin shape cast down the
  crosshair against creature colliders and the world, with sparks and a
  sound for what it hits (crystal or rock), a knock-back, a hit punch and a
  red kill marker. Holding the trigger locked the cutter for 56–68% of a
  fight; heat now sheds while firing and fast once you ease off, so bursts
  never lock and a held trigger lasts about five seconds. Same fight, same
  aim: 7.7 s and 29 O₂ before, 3.2 s and 1 O₂ after.
- **Creatures.** They had no bodies: they slid through rocks, the pad, the
  ship and the player. Each now has a kinematic collider the beam hits,
  stands on whatever a ray down finds, treats a step taller than it can
  climb as a wall and goes round it (a shelf's columns stay climbable),
  keeps its distance from the others and from the player, leans and sways as
  it runs, and a creature wedged in rock for 2.5 s sinks and vents again
  near the player — the bot found a relay whose last creature was stuck, so
  the wave never ended. Only the big ones (a brute, the Warden, its pillars)
  are walls to the player: when every skitter was solid, a lunge that
  overlapped the capsule by a few centimetres shoved a player standing at a
  console six metres off it.
- **Movement.** The default 7 m/s played the *walk* clip at 2.2× (a frantic
  shuffle); it runs now. Jumps hold a leaping stride instead of a slow idle,
  standing fire plays the recoil clip, and a release plants in 0.4 m instead
  of skidding a metre. Standing still no longer slides you downhill: the push
  that keeps the feet on the ground was slid along every tilt by the
  controller, stored as velocity and fed back each tick. An idle player went
  9.8 m in ten seconds down an 18° hill and 30 m down a 27° one; now none,
  on anything walkable (steeper faces still creep, as designed).
- **Bugs.** Chapter 4's decision panel frees the pointer to be clicked; the
  pause menu read that as Esc, opened behind the panel, and the world stayed
  paused under it after the answer. Dying mid-fight cleared the creatures,
  which counted as the wave beaten: the relay came online after the death and the checkpoint saved it,
  so a retry skipped the fight just lost. A run now ends once (two things
  emptying the suit in one tick each announced a game over), and nothing
  completes or checkpoints after it.

## Era 16 — Faces behind glass

Up close the astronauts had no faces. The whole helmet dome was one opaque
dark surface, and behind it the model carried a solid white dummy head, so
the visor read as a blank hole on the player and on Vasquez alike.

- **The dome is split.** The front of the dark dome (its face window,
  found in the head bone's own space, so it holds for every pose and both
  clones) is now glass: nearly clear head-on, a mirror at grazing angles,
  its reflections added at full strength while what is behind is only
  dimmed. The rest stays the opaque shell.
- **The dummy head is gone.** Each helmet part is a set of separate
  pieces; the ones that lie wholly inside the dome (the dummy head and an
  inner neck ring) are hidden. Judging single triangles instead either
  left the dummy head showing at an angle or bit holes in the frame.
- **A face inside.** Sculpted from a fine sphere in the helmet's frame:
  brow ridge, eye sockets, nose, cheekbones, lips, chin and a narrower jaw,
  skin with flush, creases and grain, eyeballs with iris and pupil under
  lids with a lash line, brows, and the two-tone comm cap astronauts wear
  under the helmet, with earcups and a mic at the mouth. Vasquez's olive
  skin has gone pale and grey; crystal breaks through her cheek, jaw and
  temple, violet veins spread from it, and one eye glows.
- **The suit softened.** Every part of the suit takes creased normals:
  curved parts shade smooth, panel edges and bevels stay crisp.
- **Crystal that reads as mineral.** Each facet catches the light its own
  way, faint growth bands run through the body and the tips go milky;
  Vasquez's shoulders grow clusters of small shards, not a few big blades.
- **The suit lamp moved** a metre out and above: at the glass it washed
  the face behind the visor out to white.

Two bugs found on the way: the helmet's skinned meshes were measured
before their bind matrices were refreshed (updateWorldMatrix does not do
it; updateMatrixWorld does), so a model built away from the origin, like
Vasquez, was measured 167 m off; and the eyelids shared the skin's
vertex-coloured material without colours of their own, so they drew black.

---

## Era 17 — Polish: the things nobody asks for

A pass over everything that is felt rather than listed: how a fight
lands, the first ten seconds, the ship you arrive in, the ground under
your boots.

- **A dodge roll** (`X`, B). A quick burst along the way you are moving
  (or back, standing still) that eases into a walk over 0.42 s. Its first
  0.3 s are a clean miss: a slam, a stalker's strike, a burrower coming up
  and a spitter's bolt all pass through, the bolt flying on, and the world
  slows for a breath so you see it. The cutter is tucked in mid-roll; the
  roll animation, dust, a cloth swish and a dip of the camera sell it. A
  prompt teaches it the first time something really hits you.
- **Kills land.** The world holds still for a moment on each kill, longer
  for bigger things (20 ms for a mite, 200 ms for the Warden) while
  sparks, dust and the camera carry on in real time; the lens tightens
  for an instant; slams and big deaths shake it, by distance. Creatures
  throw up dust as they break the surface. The suit flinches when a real
  hit lands and the body falls when the run ends (the model's own hit
  and death animations).
- **The first ten seconds.** The title used to be text on black; the game
  then opened on a drop from 330 m where the small planet read as a lump,
  with a waypoint already floating in the shot. Now the title is the
  world, the camera slowly circling the landing site under the gas giant,
  the text on the left and the pad in the open right half; BEGIN carries
  that same camera down onto the shoulder in 3.6 s. Markers come in with
  the HUD. A retry drops in from above instead.
- **The AURA-9.** The lander was a box with two cylinders. It is now
  lofted from superellipse sections (a tapered nose, a canopy over a lit
  dash and two seats, swept pylons out to engine pods with open intakes,
  fans and nozzle bells, canted fins, four splayed legs on pads, a ramp let
  down from a lit doorway), painted by vertex colour (white, an orange
  band, a scorched belly) with its name on the flanks. Red and green nav
  lights, white strobes double-flashing on the fins, an amber beacon; the
  pad's rim lamps chase round, fast once the evacuation opens it. A fuel
  line runs across the deck from a tank. It is solid the way it looks: a
  convex hull per part, capsules for the legs, and the ramp walkable.
- **Cargo you can push.** Crates and gas canisters unloaded by the port
  engine are real rigid bodies: walking into one slides it ahead of you,
  a shot knocks it, the pulse and a slam throw it about, creatures barge
  through, and a knock you can hear clanks.
- **Ground.** About 11,000 stones over the whole planet, most in loose
  patches of scree, drawn in 32 regions so the far side is culled (fewer
  on Low). The terrain's texture no longer shows its tile grid from a
  distance: a turned second reading where a noise picks, a coarse reading
  far off, and wind-scoured and darker patches at two sizes. Boot prints
  are pressed into the dust where each foot comes down (not on the deck or
  rock) and fade over half a minute.
- **Breathing.** Inside the helmet you hear yourself: slow at rest,
  climbing fast when you sprint, roll or burn the jetpack and staying
  heavy a while after, short and ragged on a low tank.

**A movement bug under it all.** Standing on a slope steeper than about
25°, the player could not walk uphill again. The stick-down that keeps
the controller on the ground pressed straight down, and against a slope
it cancelled the uphill part of each step; the stored speed was what the
controller allowed, so from a standstill the walk never built up. Going
down, the same press added speed past a walk. It showed at the foot of
the new ramp. On walkable ground the press now follows the ground's own
normal: up and down a slope take the same time, and standing still still
does not drift.

**Also:** the back of the helmet had a gap at the nape since the faces
went in: a band round the lower head was hidden with the dummy head
because its front lies behind the visor; its back half is kept now. The
planet radius lives in one module instead of five.

---

## Era 18 — Gameplay: the fight, the tools, the climb, the pad

A second pass on feel, this time on the minutes in between: picking
things up, the cutter in the hand, what a fight sounds like, a stick in
place of a mouse, and the rock face in the way.

- **Oxygen comes to you.** Canisters and shards are drawn into the suit
  from a few metres (seven for a shard), lifting off the ground with a
  little hop and coming in faster and faster, homing as you move. A kill
  throws its shards out of the body; they bounce once and lie glowing
  until you come close. Pickups taken close together climb in pitch, so
  sweeping up a brute's three sounds like a run. Data pads stay where they
  are: you pick those up yourself.
- **A fight has a shape.** The wave director now says when a fight is on
  (an engaged creature within 34 m; over after three and a half calm
  seconds) and how hot it is. A recorded log on screen when one starts
  steps back into the queue with the time it had left and plays when it
  is over: the panel sits low in the middle, where the creatures come
  from. Live radio still plays. The music gains a pulse under the melody,
  kick, a bass line on the drone's root and hats when it is hot, that
  comes in with the fight and fades for a few seconds after it.
- **The cutter is a machine.** The emitter barrel glows as it heats, hard
  only near the top; overheating knocks a valve shut, hisses and spits
  sparks, and two dry ticks say it fires again. Each zap climbs a little
  with the heat. Holding a charge hums upward, pings when it is full,
  swells the tip into a bright bead and narrows the lens. Every flash (a
  shot, the heavy beam, the pulse) lights the ground and the creatures
  around it from one light kept in the scene from the start, so the first
  shot does not compile a shader; reduced motion keeps it to a glow.
- **Low air closes in.** Under 30 % a heartbeat starts and quickens as the
  tank empties; under 15 % the world goes muffled behind a closing
  low-pass, while what is inside the helmet (breath, heartbeat, the suit's
  alarms) stays clear.
- **A stick that aims.** The right stick was added to the mouse's pixel
  count once per frame, so the view turned faster the higher the frame
  rate (2.4× at 144 Hz). It is a turn rate now, with a radial dead zone, a
  curve for fine aim, and a boost after a moment held hard over (180° in
  about a second). Aim assist (on by default, in Settings) slows the stick
  over a creature and, while you move, follows it a little: never against
  the stick, never with the sticks at rest, and not through rock.
- **The mantle.** Jump at a ledge within reach, about two metres above
  the soles, and the astronaut hauls up onto it in a third of a second,
  leaning over the edge with a scrape and a breath out. Pressing jump at a
  ledge from the ground does it too. It needs the jump: stepping off an
  edge and pushing back at it does not grab it again. The rays only count
  rock and structures as ledges, and a creature or a crate on the top
  means there is no room.

**The landing pad, done again.** The pad the game opens on was a flat
dark disc with a teal ring, standing 45 cm proud of the ground on a wide
grey cone, its rim lamps dull blobs that read as pebbles, its deck a
painted pattern; the player spawned with an engine pod filling half the
view. It is now a low twelve-sided steel deck let into the levelled mesa,
20 cm up at the centre: photographed tread plate turned plain steel, a
steel lip, a worn hazard-striped edge, and paint over it all (plate seams
with rivets, an edge line and heading ticks, a dashed touchdown ring, a
centre mark, a lane with chevrons out from the ramp, LZ-1 by the nose,
soot under the ship, chips worn through where cargo is dragged, regolith
blown in at the rim). Twelve recessed corner lights glow and chase; two
floodlight masts lean their heads over the deck; a console by the lane
shows the lander's state and races its lamp while it refills a suit; the
ground round it is scorched by every landing. Everything that can be seen
is solid: an audit cast rays down and across the whole site and compared
what is drawn with what blocks, which found the canopy had no collider
(the jetpack went through the glass) and the engine pods' hulls stood half
a metre proud of them; they are fitted now, the pods as cylinders. The
deck is steel underfoot: boots ring on it and land with a clang, and no
regolith dust comes off it (the controller notes what it stands on each
tick; the pad, the ship and the station deck are registered as metal).
The player starts at the starboard edge, facing the supply cache across
the mesa.

**The corner the capsule hangs on.** The first version looked for a top
at least 45 cm above the soles, leaving lower ones to the landing. On a
box just out of the jump's reach the landing never came: the capsule's
round bottom caught the top corner, the controller called that ground,
and the player hung there in the air with the top 9 cm above the soles,
below every ray. Now a top only 25 cm up is climbed in the air, a body
pushing and stuck after a jump looks for one at its soles, and hanging on
a corner turns into a short haul over it.

---

## Era 19 — The places: vents, relays, and solid where it shows

A report of "a green helipad, placed wrong, that physics ignores and that
looks poor" was first read as the landing pad, which got rebuilt in Era 18.
It was the toxic vents: a flat translucent green disc six to ten metres
across with a spinning ring, a dome and a few pale cylinders, laid flat on
whatever slope was there, its downhill edge floating up to a metre and a
half over the ground, a random size every load, and nothing about it solid.
The first one stands forty-five metres from where the game starts.

- **Vents are fumarole fields.** A crust of pale sinter, ochre and sulphur
  lies on the ground (on it: every vertex is set on the drawn terrain),
  cracked into plates, wet and dark round each mouth, thinning out at its
  ragged edge where the danger ends. Two or three squat mounds of crusted
  rock stand in it, solid, each with a dark mouth; gas rises from the
  mouths and spreads, and a low haze creeps over the crust. Close enough,
  you hear it hiss. Each is the same size every run.
- **Relays are machines.** A relay was a crystal standing on its point over
  two flat rings, with nothing solid about it, and bringing it online made
  it balloon to four times its size and vanish. Now it is a mast on three
  legs, each foot set on the ground where it is, a junction box with its
  cable run into the dirt, the signal crystal held in a cage at chest
  height, and an instrument head with a dish, a whip antenna and a lamp.
  The crystal says where the relay stands: dark when dead, amber and
  pulsing when it is the one to go to, flickering while it boots, cyan
  once it is up, its lamp blinking green. It stays up, and in the later
  chapters the network you brought online stands across the planet, lit.
  The guardian rises behind the relay instead of up through its mast.
- **Solid where it shows.** A harness cast rays through every site in every
  chapter, straight down on a grid and inward in rings at five heights,
  and compared what is drawn with what blocks. Besides the vents and
  relays it found: the console pedestals you stand at were ghosts and one
  box stood in for each machine behind them (the generator's drum and the
  scrubbers' tanks stuck out of it); the crashed lander's wing and fin
  could be walked through; the trail beacons, the memory crystals, the
  column of crystal round Renn and Vasquez herself had no body at all; the
  windbreak boulders were balls round rocks a third again as tall as they
  are wide; the station's sixteen-metre mast had nothing; the supply
  cache's open lid stood above its box. All fitted now.
- **Decals lie on the drawn ground.** The terrain is drawn in triangles
  about four and a half metres across; on hollow ground they sit above the
  smooth height field the game places things with, by tens of centimetres,
  enough to bury a marking laid on the field. Ground markings now take
  their heights from the planet's own collider, which is that same mesh.
- **Volume.** Master, music and effects sliders in Settings. Music is the
  drone, the melody and the beat that comes in with a fight; effects are
  everything else, the helmet's own sounds included. Halfway on a slider
  is about half as loud to the ear, not half the signal.

## Era 20 — Ten reviews, and what they found wrong

Ten reviews went over the game at once (code, feel, combat, audio, art,
world, writing, interface, performance, and a search for what the best
browser games do), each reading the source and writing up what a player
would hit. They agreed on more than expected; the bugs went first.

- **A run can't start before its world.** BEGIN, CONTINUE and a retry
  could all start the run while the planet was still being built. A
  chapter continued from the debrief started on the landing pad instead
  of the rim station, with no refuge and the consoles dark; a retry in
  the later chapters lost the station's air for the rest of the run. The
  title now holds a press until the world is ready, then starts.
- **The story keeps the game's time.** The pause between acts ran on the
  wall clock, so dying in the three seconds after a relay opened the next
  act on the death screen (card, music, ambush and all), and an act
  started behind the pause menu was never seen. Acts now wait out pauses
  and die with the run. A checkpoint is put back at once, so the world
  behind "click to deploy" is already the one you'll play.
- **Nothing pressed on a menu happens in play.** Space on the focused
  Resume button jumped on resume; a key held while alt-tabbing walked the
  astronaut on its own afterwards; a click before the cutter was in hand
  fired the moment it was; F on the pause menu sent a sonar ping that
  completed an objective under a frozen world. Held keys and queued
  presses are dropped whenever focus or pause changes, every press is
  taken whether or not it can act, and the sonar runs on the game's
  clock. A ping now makes the relay's crystal flare as it passes (that
  highlight had been dead since the relays were rebuilt).
- **The decision hears the controller.** Two readers polled the same A
  press, one of them twenty times a second, so the Chapter 4 choice saw
  about one press in three. One reader now hands it over.
- **A fight is over when its own creatures are.** A relay or a console
  finished only when nothing at all was alive on the planet, so a stalker
  in the storm or something stuck across the map held the objective
  hostage. What surfaces for a fight now belongs to it, and the banner
  counts those.
- **The station's air in a storm.** The restored deck refilled the suit at
  30 a second through Chapter 2's storm, faster than anything in it could
  hurt, which made the chapter's climax unlosable on the deck it tells you
  to hold. In a storm the scrubbers now only trickle.
- **The evacuation is a chase.** It gave 180 seconds for a 50-second walk,
  and the pursuers, slower than a walk, came from behind. Now 125 seconds,
  and every other pack surfaces ahead and to one side of the run.
- **Things lie where they are drawn.** The physics world's rays see a
  collider only after a step, and the ground markings are built in the
  same moment as the planet, so every decal had quietly fallen back to
  the smooth height field. They ask the planet's collider directly now,
  and the vent mounds and relay feet stand on the same ground. Two data
  pads sat inside built rock (under the shelf's columns, under the
  sinkhole's floor plate), their markers pointing into stone; each pad is
  now set on the first solid thing under it once the world is up.
- **Smaller things.** The stick's push is speed (a half push walks; it was
  full speed or nothing, snapped to the axes). Walking off a ledge starts
  the fall from rest. The leap pose holds through the top of a jump
  instead of running in mid-air. The cutter cools while charging. The
  storm's clock in Chapter 4 starts at BEGIN, not when the page loaded.
  A harmless error shows in a corner panel instead of ending the session
  under a red screen. A stored setting must have the right type and range
  (a bad volume used to throw on every frame), and a save from a newer
  build is never written over. The perf probe counts the whole frame; it
  had been reading the last full-screen pass, one draw call.

## Era 21 — Combat you can read, and hear

The combat review's verdict was that the fights were fair on paper and
unreadable in play. The tells existed, but nothing said exactly when; a
hit on the suit arrived as a number and a red edge, with no weight and no
sound; and the Chapter 1 guardian could only be stood in (and died in) or
walked away from (and never caught you).

- **A hit is felt.** Any real hit on the suit (a slam, a strike, a bolt,
  an eruption) now stops the world for a beat, jolts the view, thuds
  through the suit with a tick on the visor and a short hiss of air from
  the side it came from. Then half a second of grace: no second hit lands
  and the drain halves. A slam, two bolts and the drain used to all land
  in the same second, and nobody could say what had killed them.
- **A slam throws you out of it.** Ten metres a second out along the
  ground and a little up, and for a moment the legs don't steer. The
  upward part used to be cancelled by the controller's own downward hold
  on the ground, and the throw died in half a metre.
- **The drain is the body, not an aura.** Contact drain reached nearly
  three metres past a brute's skin, invisibly. Now it is touching the
  body, the big ones drain less (their damage is the slam), and the drain
  is heard: air pulled out through the suit, as loud as it is fast.
- **The guardian has an opening.** After every slam it stays down for a
  moment, rooted, its core blazing, and every hit counts double. It has
  more health to match: two punished slams kill it; chipping at it from
  range takes a long time. Kept at a distance, it gathers itself and
  leaps: a roar while its ring follows your feet, then the ring locks with
  a crack and it comes down where you stood. In the air it is not a wall
  (its body landing on the player used to fling them across the map).
- **The ring says when.** The slam marker is now an edge, a faint floor,
  and an inner ring that grows from the centre: the slam lands the moment
  the two meet. It flashes white when the spot locks. The wind-up has a
  sound that rises for exactly as long as the dodge window lasts.
- **The charged shot has a job.** It kills the small ones outright, breaks
  any wind-up it passes through (a brute staggers and its slam never
  comes), and hits double on anything the pulse has dazed. Pulse, then
  charge.
- **The spitters sound like themselves.** A spitter used to fire with the
  player's own cutter sound at full level wherever it was. It now gurgles
  as it swells and spits wet; every world sound is panned by where it is
  in view and quieter with distance.
- **The mix.** A compressor, a limiter and a soft clip at the end of the
  chain, so a fight's pile-up never clips, and the levels the audio
  review measured brought together: footsteps, the jump and calm
  breathing up from inaudible, the cutter and its hits up, the sonar ping
  and the mites' hiss down, the low-air warning a sine instead of a
  square.

## Era 22 — Cheaper frames, measured

The performance review's first finding was that the frame counter was
wrong: every pass of the post chain reset the renderer's counters, so the
probe read the last full-screen quad, one draw call. With that fixed (Era
20), each change here was measured at three fixed views (the pad, open
ground, inside a vent), in draws, triangles and frame time, with the GPU
drained before and after each frame so the time is the shading and not the
queue.

- **The sky after the world.** Three sorts opaque objects by material
  before depth, and the sky's material is made early, so the sky was
  shaded under every pixel of terrain and then painted over. Drawn last,
  the depth test throws those pixels away.
- **Bloom at the resolution it was meant to run at.** The composer hands
  every pass the full size, and the bloom's chain started at half of it;
  it starts at a quarter now.
- **Stones nobody can see are not drawn.** The scatter of pebbles is cut
  into regions; a region whose nearest stone is more than fifty-five
  metres away (well below a pixel on a planet whose horizon is
  twenty-seven metres off) is skipped.
- **A gas puff at the lens.** Standing in a vent, a puff could cover the
  screen at full cost; it now fades out up close and its size is capped.
- **Lights that are off cost nothing.** The visor light, the muzzle flash,
  the relay light and two thrusters are mostly dark, but their light
  equation ran on every lit pixel; it is skipped where a light is off or
  out of range.
- **A paused world is a still.** Behind the pause menu the frame is drawn
  a few times a second (a setting changed there still shows), not every
  frame.

Measured in the software renderer the tests use, at 960×540: the pad view
from 985 to 912 ms a frame, open ground from 700 to 623, inside a vent from
752 to 726; triangles down from 276k to 233k, 253k to 227k and 262k to
218k.

## Era 23 — The camera and the body

The feel review's top bug was the camera: it pivoted at the middle of the
body with the lens 1.8 m up its own frame, so looking up swung the lens
round and down behind the player. Past 35° it clipped the terrain, past
48° it was under it, and with a wall behind it showed through the wall.

- **The look pivots at the neck.** The camera sits a little above it and
  back along the boom. Collision follows the camera's real path: from the
  neck out to the shoulder, then back along the boom, each leg stopping at
  what it meets, so a wall at the side pulls the shoulder in too. It pulls
  in at once (easing in showed rock for a few frames) and eases back out.
- **The view doesn't pop.** Up and down, the camera follows the body
  through a critically damped spring: a half-metre autostep, a mantle or a
  hop no longer jolts the frame.
- **Landing.** Every landing bends the knees in a dip you can see; only a
  hard one shakes the view. It used to shake on every hop and dip by a
  centimetre.
- **The stance holds.** After the last shot the aim camera stays a moment,
  so tap-firing no longer pumps the boom and the zoom in and out; the zoom
  into the stance keeps up with the boom.
- **Aim assist only when looking.** Walking past creatures with a
  controller used to steer the view, and with it the path, toward them.
- **A narrower default lens.** 72° vertical was 104° across a widescreen
  monitor; the default is 64° (95° across). Saved settings keep theirs.
- **Jump and jetpack are two things.** The jetpack waited only until the
  jump had slowed to half its speed, so every held jump lit it a fifth of
  a second in. It now lights at the top of a held jump. Let go of jump on the way up
  for a short hop: a tap rises 0.6 m, a full jump 1.5 m.
- **Momentum in the air.** Letting go of the stick mid-air stopped a
  sprint jump dead; the body now carries on (2.3 m of flight became 6.6 m).
- **Legs that match the ground.** The walk and run clips were played as if
  they covered three times the ground they do; the feet slid. They play at
  their measured strides now (the run capped before it turns frantic), and
  the body runs from 2.4 m/s instead of 4.

## Era 24 — Menus for every hand, and words that hold together

- **A controller works every menu.** The title advertised a controller,
  but A only pressed the focused button and nothing moved the focus:
  settings (with assist mode and reduced motion in it), the journal,
  restart and quit were out of reach. Now the D-pad or the left stick
  moves the focus through every screen (wrapping, repeating while held),
  left and right step a slider, B backs out of the pause menu, the
  bumpers change tab, and the focus is always outlined while a
  controller is in use.
- **Resume only with a camera.** After Esc the browser refuses to give the
  pointer back straight away, and the world used to resume while the
  camera couldn't turn. If the pointer doesn't come back, the run now
  waits behind "click to resume" (Enter or Space work too), and ends the
  wait by itself if the pointer returns.
- **Nothing over the aim point.** A marker near the crosshair fades to its
  mark; its label and distance come back when it moves away.

The writing review read every line in the game against the story it
tells, and its ranked rewrites are in:

- **Renn's last echo**, the emotional peak, was a thesis that named the
  player. It is a survey note now, and a warning to Sol.
- **The choice** said "home today" and "forty days" without saying why
  both were true. Chapter 1's last transmission now plants the rule (no
  descent through storm cover without a ground lock; the next clear
  window in forty days), and each answer says what it costs.
- **Vasquez** turns in her last log instead of announcing it, knows the
  player's name because the ship keeps saying it, and at the Heart pays
  off what she carries: Sol, who sat down beside Renn, and Hale, the
  pilot she left on a ridge. "The fourth name" is Hale's, and the roster
  shows it.
- **The beacon** at the bottom of the Scar was found with fresh prints
  leading away, which Chapter 4 then contradicted. It is a grave marker
  now: RENN. SOL. scratched into its casing, the old prints glazed with
  crystal.
- **The endings** end on words, not static: the broadcast on Vasquez
  logging her crew, commander last; silence on forty days of mornings at
  the Heart.
- **The act cards** say what is at stake in numbers ("Nine days of cabin
  air") instead of taglines, and the Scar's floor, Renn's descent and
  Sol's warning about healed things now agree on when the ground opened.

## Era 25 — A sky with a key

The art review measured the frame: a grey sky that read as overcast Earth,
a haze on the land that didn't match the haze on the horizon, a grade that
took colour away after the tone curve had already taken some, and a vent
crust that was the brightest thing on screen.

- **Butterscotch by day, blue round the sun.** The thin dusty air scatters
  red, so the sky is a warm tan over a dark umber zenith, and round the
  sun fine dust turns it blue, the way a Martian sky does. The haze on the
  land is the same colour as the horizon, and below the horizon there is
  no band any more, only the same air.
- **A dust storm is ochre.** It used to be the grey of a rain cloud.
- **AgX with a look.** The tone curve now has a little more contrast and
  its colour back, and the grade no longer desaturates after it.
- **Vents at the ground's value.** The crust is about two thirds as bright
  and the mounds a warmer, darker rock.
- **The network in the sky.** A relay's beam is narrow at the mast and
  wide in the sky instead of swallowing the mast, and a relay brought
  online keeps a thin line to the sky, so the network you rebuilt is
  drawn across the horizon.
- **Sky light from the local sky.** The light that fills shadows with the
  sky's colour took its "up" from the world, not the planet: away from the
  north pole flat ground got half of it from the ground colour, and on the
  far side the sky lit things from underneath. It follows the player now.
- **A night you can read.** The night side's median brightness was 2% of
  white, with a maroon cast from a sky captured by day. Night is now a
  cool blue sky light, eyes that adjust (the exposure rises after dark),
  and the vent gas lit like the ground under it instead of glowing like a
  lamp.

## Era 26 — Places you can find by eye

The world review's point was that the planet worked as a lobby between
arenas: the routes were navigated by the arrow on the HUD, and the game's
best mechanic, the Heart's breath, was used about once.

- **The way home is in the sky.** While the evacuation is on, a warm
  shaft stands over the ship, the colour of its lamps rather than the
  relays' teal, so the run to the pad can be steered by eye across the
  Scar and over the crown.
- **MERIDIAN's trail.** Chapter 2's first act is called the trail and had
  none. Three of the crew's markers now lead from the pad to the lander
  and on toward the rim, each standing where it can be seen from the one
  before (found by casting sight lines over the terrain: the first spot
  tried was hidden behind a rise), and each lamp has a glow that carries
  down the trail; a fist-sized lamp alone was gone at twenty metres.
- **The breath matters.** Chapter 4's gusts are stronger than a sprint and
  come twice as often: in the open you lose ground, so the crossing is
  shelter to shelter, timed to the Heart's breathing. (The test that
  checks a gust pushes in the open now takes the gust's time from the
  wind itself instead of a fixed second.)

## Era 27 — One family for the planet, and a cleaner engine room

- **Colour means one thing.** Teal is human, amber is the objective, and
  the planet is violet to crimson. A spitter's flare used to be the same
  amber as "go here", the mites were lime and the burrower orange: about
  ten hue families for three meanings. The spitter, its bolts and the
  mites now glow magenta and violet with the rest of the storm-spawn, and
  the stalker's shimmer is a pale lilac. (The codex and the death tips say
  "flares magenta" now.)
- **Silhouettes in daylight.** The crystal bodies have a rim of their own
  glow where they turn away from you, so a skitter reads at range instead
  of as a dark bush on the sand.
- **The engine room.** The model and textures download while the physics
  engine starts, instead of after it. The test handle (teleports, kills,
  oxygen on demand) exists in development and with `?test` in the
  address, not in a normal run. An event announced the jetpack's fuel
  every tick to nobody; it is gone.

## Era 28 — Heard from where it is, and a climb only when it's one

- **Creatures are heard where they are.** The alert as a wave surfaces,
  the stalker's click before it strikes, the burrower's rumble, the mites'
  hiss, every death and every hit of the cutter now come from their place
  in the world, panned by where it is in view and quieter with distance.
  A click on the left is on the left; "they come up behind you" can be
  heard before it is seen.
- **The mantle.** A jump pressed beside a ledge a jump can clear (under
  0.9 m) now jumps onto it instead of turning into a slow haul up a curb,
  and the hands only take a wall you are moving at: running alongside one
  no longer grabs it. Measured against boxes: tops 1.0 to 1.5 m above the
  feet are jumped onto, 2.0 and 2.4 m are climbed.
- **A steadier test.** The combat test picked a hunting skitter in one
  call and wounded it in the next; in between it could have started a
  lunge (and lunging creatures don't fall back). One hook now does both.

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
7. **Assets are optional, always.** Every external file degrades to a
   procedural fallback with a warning, never an error — so the presentation
   can grow without ever holding the boot path or CI hostage.
8. **Match found art to your identity, not the other way round.** The one GLB
   that fit (the astronaut) went in; the creatures that didn't stay
   procedural. A worse-fitting "real" model is a downgrade.
9. **Play it before you call it done, and measure what you feel.** Seven
   green suites and good screenshots hid a pad under the ground, colliders a
   fraction of their rocks, a beam that went through walls and a trigger
   locked two thirds of the time. A stepped harness with real input and a
   bot that only uses the controls found every one of them in an afternoon.
10. **New content is a probe.** A ramp, the first steep step built on
    purpose, found a slope bug that open terrain had hidden for many eras:
    gentle hills always let the walk keep its speed into the steep part.
11. **Measure input per second, not per frame.** Anything added up per
    rendered frame (a stick's deflection, a decay, a timer) is a frame-rate
    setting in disguise; it reads right on the machine it was tuned on.
12. **Audit drawn against solid, everywhere, by machine.** Two eras of
    "solid where it shows" fixes came from one harness that casts rays
    through each site and compares the renderer's hits with the physics
    engine's. Eyes find what looks wrong; only that finds what is a ghost.
13. **Gameplay runs on the game's clock, nowhere else.** Every bug of the
    review's worst cluster (acts on the death screen, a sonar under the
    pause menu, a jump queued on a menu) was something timed or read
    outside the fixed tick: a wall-clock timer, the render delta, an input
    edge left waiting. The rule is now: decide in the tick, draw in the
    frame, and take every press whether or not it can act.
14. **A physics query sees the world as of the last step.** Anything built
    and queried in the same moment (a decal asking for the ground, a pickup
    looking for its floor) gets nothing from the world's ray cast and
    silently falls back; ask the one collider directly, or wait a step.

## Stack

Three.js · Rapier (WASM) · miniplex ECS · eventemitter3 · WebAudio (all sound
synthesized) · Vite · TypeScript · puppeteer-core + headless Chrome ·
GitHub Actions · CC0 assets (Quaternius, ambientCG) listed in
README_ASSETS.md. Planet radius 200 m; simulation locked at 60 Hz; 300+
commits.

## Era 29 — A voice per chapter

- **The music has a key for each place.** Chapter 1 is A minor (Aeolian),
  plain and lost; Chapter 2 D Dorian, work with a little hope in its
  raised sixth; Chapter 3 E Phrygian, the flat second of going down;
  Chapter 4 D Lydian, the raised fourth of wonder at the Heart. The drone
  sits on the chapter's root and stays there; the acts change its colour,
  not its note (retuning it under the melody used to grind a semitone
  against it). The fight bass follows the drone instead of playing A over
  everything.
- **Phrases, not chimes.** The melody was a note picked at random from
  five, forever. It is now phrases of three to six notes that move mostly
  by step (a leap is answered by a step back), come to rest on a chord
  tone, and breathe: four to ten seconds of quiet between them when calm,
  less as an act tightens. The voice is a glass bell (FM, the strike
  fading out of the tone over a second), brighter in Chapter 4, duller in
  the dark of Chapter 3.
- **The Signal.** Four notes (the fifth, up to the octave, down a step,
  down to the fourth) stand for the relays, AURA and the call home. They
  come back every minute or two in the chapter's mode, open each act over
  a low boom, and play quickly when an objective is done. The music
  scheduler also starts from now after a stalled tab, instead of firing
  every missed note at once.

## Era 30 — Seen as well as heard

- **Sound captions** (Settings → Accessibility, off by default). The
  sounds that warn get a line under the crosshair: a stalker clicking, a
  spitter or a pillar charging, a brute gathering to leap or rearing to
  slam, the Warden, ground rumbling underfoot, mites hissing, the sonar's
  static, shrieks as storm-spawn surface, the wind rising from the Heart.
  Each has an arrow that points where the sound came from and keeps
  pointing there as you turn (up is ahead). A repeat refreshes its line
  instead of stacking; three at most.
- **Interface size** (S, M, L, XL). The HUD already grew with the window;
  this multiplies it, and scales the menus too. At XL on a 720p screen the
  pause menu still fits, with its settings scrolling inside it.
- **Measured, not done: boulder culling.** The 160 boulders are 44% of
  the triangles drawn (about 100k of 230k), but hiding them all changes a
  software-rendered frame by 2–7%, within noise at the vent. Batching and
  culling them is left until a frame budget asks for it.

## Era 31 — The flare is an opening

- **A spitter's throat is a weak point while it flares.** The magenta
  flare before it spits was only a cue to move. Now a cutter beam into the
  flare cracks it: double damage (a full-health spitter dies to it) and,
  if it lives, the shot it was gathering never comes. The same goes for a
  pillar's core in the Warden fight, though a pillar cannot be stopped.
  A hit lands with a glassy crack and a falling ping, a burst in the
  core's colour, a short hit-stop and a larger crosshair flash, so it
  feels different from a body shot. Reading the tell is now a choice: dodge
  the bolt, or stand and put a beam down its throat.
- A one-time prompt teaches it the first time a spitter flares near you
  with the cutter in hand, and Sol's codex note says what Renn found.

## Era 32 — A verb for each phase of the Warden

- **Phase 2 no longer stops the fight.** Behind its pillars' shield the
  Warden used to stand still and wait. Now it keeps walking toward you,
  slowly, and every five and a half seconds its shield flares and it
  shakes the ground: a red ring runs out from it along the surface (set
  on the terrain under it, not a flat disc), 9 m/s out to 16 m. On the
  ground when it passes, it throws you (12 O₂); in the air, or mid-roll,
  it passes under you. Break the pillars while jumping its waves.
- **Phase 3 breathes.** Every eleven seconds it draws breath: a 1.2 s
  tell (the body swells, the core brightens, air rushes toward it), then
  2.6 s in which dust streams in toward it, it pulls you in along the
  ground and drains your air (4 O₂/s within 20 m). Sprint out of it, or answer it: a pulse or a
  charged shot while it breathes in makes it choke and kneel for 2.6 s
  with its core open, taking double. Oxygen was always the player's
  health; now it is the boss's weapon too.
- **An opening after every slam.** Like the brute, it now stays down for
  a second after it slams, taking double. Before, up close, it slammed
  back to back with no gap at all.
- **More of it to learn.** 2400 HP instead of 1500, so each phase lasts
  long enough to meet its verb. One-time prompts teach the jump and the
  choke; the codex entry says both.

## Era 33 — The walls ring

- **Space.** The world's sounds and the music now send into one reverb,
  a soft two-and-a-half-second tail of stereo noise generated at start
  (nothing loaded). On the open plain it is a trace; walk down into the
  Scar's sinkhole or the Heart's crater and it rises with every metre in
  from the rim, so the cutter, a slam and the bells ring off the walls
  there. Only the mids go in: the kick and the drone stay dry and tight,
  and what happens inside the helmet (breath, the suit's voice) is never
  reverberated.

## Era 34 — One budget for every attack

- **Fewer hits landing at once.** Only skitters took turns before: at
  most two lunging, the rest circling. Spitters, pillars and stalkers
  attacked whenever they were ready, so a slam, two lunges and two bolts
  could land in the same second. Now every attack draws on one budget of
  three points (a lunge, a bolt or an eruption costs one; a stalker's
  strike or a heavy's slam two), and nothing winds up unless its points
  are free. A brute's or the Warden's slam always comes, but it holds its
  two points, so in a guardian fight the rest wait for it: watch the
  slam, clean up between them. Waiting spitters keep their perches and
  waiting skitters their place in the ring. The idea is the attack token
  from DOOM's combat AI, applied to every kind instead of one.

## Era 35 — The bite, and the roll as a way in

- **Skitters bite.** A skitter's lunge used to end in nothing you could
  feel: it pressed against you and the suit lost air, about 3.5 O₂ a
  pass, under every threshold that shows a hit. Now the lunge ends in one
  bite (8 O₂, the hit flash and thud, once per lunge) and the skitter
  lets go and hops back a metre and a half. Its crouch is the tell; a
  roll through the bite takes nothing. The slow drain of something
  pressed against you is down from 7 to 3 O₂ a second.
- **Overcharge.** A roll that passes through an attack (a bite, a bolt,
  a slam) now vents the cutter on the spot, clears an overheat lock and
  overcharges it for two seconds: shots hit half as hard again (two take
  a skitter), the beam runs thicker, the crosshair glows and says so. The
  slow motion on a perfect roll is shorter (0.2 s), since the overcharge
  is the reward. The roll becomes a way in as well as a way out, the way
  Returnal's Overload and Gears' active reload turn a defensive beat into
  an offensive one.

## Era 36 — No free immunities

- **Bolts lead.** A spitter aimed at where you were: with almost a second
  of flight, walking in a straight line was enough to never be hit. Its
  bolts now lead you by most of the way you will travel while they fly.
  Walking straight gets clipped; a sprint (which costs air), a change of
  direction or a roll still clears it.
- **The tether's yank is a pick, not a lock.** It shared the climbing
  pull's half-second cooldown, so one creature could be yanked and
  stunned over and over. A yank now has its own four-second cooldown and
  stuns for a second (down from 1.4); a creature caught while it
  recharges stops the line with a dull click, instead of the tether
  passing through it and pulling you into the fight behind. The combo is
  still there: yank, then a charged shot does double on the stunned.

## Era 37 — Where to breathe

- **Low on air, the way to air.** Below 30% O₂ a teal AIR marker points
  to the nearest place the suit can refill: a relay not yet taken (and
  not booting), the dropship's pad, or the restored station's deck when
  the storm isn't in its scrubbers. It stays away when that place is
  already the objective, or when you are standing in it. The O₂ panel
  said how long the air would last; now the screen also says where to go
  to get more.

## Era 38 — Checked in half a second

- **Unit tests.** The game has been tested end to end in a real browser
  with real input (eight suites, about forty minutes). It now also has 62
  unit tests that run in Node in under a second (`npm run test:unit`, or
  `npm run check` with the typecheck):
  - stored settings are trusted key by key (wrong types, NaN, out of
    range);
  - the music: every degree of every chapter's mode lands in tune on a
    note of that mode, the walk stays in range and answers a leap with a
    step back, every phrase rests on a chord tone, the Signal fits;
  - the Warden's pull: toward it, flat to the ground, strongest close in,
    letting go a body length away and past its reach;
  - the O₂ telemetry the HUD and the death screen read;
  - the campaign as data, every chapter read the way the director will:
    unique objective ids, every target, deck, refuge and codex entry
    exists, every choice has its ending, every countdown's warnings fall
    inside it, only the `{n}`/`{total}` placeholders are used.
- The music's theory (modes, degrees, the walk, cadences) moved out of
  the audio code into its own module so it could be tested on its own.

## Era 39 — A fight with a shape

- **Relay fights come in stages.** Bringing a relay up used to raise its
  whole wave at once; the last one put eight creatures and the brute on
  the field together. Now each comes as the last is nearly down (two or
  fewer left): the skitters first, then two more behind you with the
  spitters, then the guardian alone, rising behind the relay. Each relay
  fight has a rise to it, the spitters arrive when you are already
  turned toward the skitters, and the brute gets the stage a set piece
  needs. The objective's count says how many are left in all, the stages
  still to come included.

## Era 40 — AURA in the pit

- **The Warden's new moves are spoken, not only prompted.** The first
  time it shakes the floor, AURA comes on the radio: it is drawing on the
  pillars and driving shock through the ground, so be off the ground when
  it lights up. The first time it breathes in: it is pulling the air out
  of the pit and the suit's with it; break its breath with the pulse or a
  charged shot. Once each, live, in the voice that has been talking the
  player down the sinkhole all chapter. The lines are chapter data (a
  boss objective's `lines`), not code.

## Era 41 — Nowhere safe from it

- **The Warden leaps.** Outside its shield, kept at nine to eighteen
  metres it gathers (a roar, a ring following your feet) and comes down
  on you: a six-metre ring, the force of its slam, and a long opening
  after, at double damage, as with the brute. Standing off and chipping
  at it from range used to be safe; now distance is a choice with a cost,
  the same one the brute has made since its own leap.

## Era 42 — Your keys

- **Rebinding.** The Controls tab's keyboard column is now a row of keys
  you can click: click one, press its new key. A key already in use swaps
  places, so nothing is ever left unbound; Esc cancels; pause (Esc, C)
  and confirm (Enter) stay where they are. Bindings are kept with the
  settings, and RESET KEYS brings back the defaults.
- **Every prompt says your key.** The one-time prompts ("Q pulse", "X
  roll", "E tether"...), the pulse key on the vitals and the Controls
  tab all read the key from the bindings, so what the screen says is
  what the key does.
- Unit tests cover the bindings: stored ones trusted only when valid,
  swaps that leave no key on two actions, reserved keys refused, key
  names as printed.

## Era 43 — Opening on the way on

- **Chapters 3 and 4 open facing where to go.** Both start on the rim
  station's deck, from its centre, facing whichever way the player had
  been facing: in Chapter 3 that put the camera against one console,
  squeezed to two metres so the player faded out, staring at another.
  Now a chapter that starts at a site opens four metres from its centre
  toward the first objective, turned to face it, with open deck behind
  the camera: the player in view, the way on ahead.
- **The station's consoles are lit, not blazing.** Three restored consoles
  at full glow bloomed a teal haze across the whole deck and the sky; at
  less than half that, the screens still read as live and the deck is
  metal again.

## Era 44 — The Heart is heard

- **The breath has a sound.** Chapter 4 is built around the Heart
  breathing out, and its gusts were silent: a haze, a push, a countdown.
  Now the wind is a voice of its own. Silence in the lull; as it draws,
  a sub swell you feel more than hear; then a body of wind that follows
  exactly what reaches you (louder in the open, dropping away in a
  windbreak's lee, a distant roar of the gust still behind it), and at
  full strength a whistle riding on top.
- **One sound per alarm.** The O₂ warning beep also announced relays
  booting into a fight, consoles doing the same, the Warden's arrival,
  its phase change and every mark of the storm's countdown, so the sound
  that should mean "you are suffocating" meant five things. Now a machine
  waking into a fight sounds a klaxon at the machine, the Warden's
  arrival a klaxon, its phases a low boom under a tritone, the storm's
  marks a siren; the beep means O₂ again.

## Era 45 — Held breath, and the end

- **Pause holds its breath.** The pause menu used to sit over a world
  still roaring: the jetpack, the charge hum, the Heart's wind. Now the
  effects fall silent under it and the music drops by half behind a
  low-pass, and both come back as you resume. The volume sliders are
  untouched by it (the snapshot sits after them).
- **Death stays down.** Running out of air muffles the world; on death
  it used to open straight back up. Now it stays closed while the debrief
  comes up, and the chapter's bells fall away under it, fifth, third,
  root, an octave down. The next run opens it again.

## Era 46 — A voice on the radio

- **Radio and recordings sound different coming in.** Every transmission
  opened with the menu's click. A live voice on the suit radio now breaks
  squelch (a burst of band-passed static, then the carrier's tone); a
  recording starts with the knock of a deck and a breath of tape hiss. You
  know before reading it whether someone is out there now or speaking
  from three years ago.
- **A data pad sounds like data.** Reading one used to make the O₂ shard
  chime; it now chirps, a quick rising run of tones in the helmet.

## Era 47 — Underfoot

- **The ground sounds like what it is.** Footsteps knew two surfaces,
  steel and everything else. Now there are four. Regolith crunches, with
  grit at the toe and a scuff when you sprint; basalt (boulders, the
  columns, the ledges, the sinkhole's floor, cliff faces) clicks and
  knocks with no give in it; crystal ticks and rings like glass; steel
  rings as before. Every step is a heel and then a toe, each a little
  different, and a sprint lands harder. Landings follow suit: a crack on
  stone, a crack and a scatter of rings on crystal.
- **You hear rock where you see it.** The terrain counts as rock by the
  same rule that paints it bare rock (steep faces, the ranges, the Scar),
  so the sound changes where the texture does.
- The sinkhole's basalt floor had been counted as steel (it shares the
  station deck's builder); it is rock now, and kicks up no dust. Dust only
  comes off dust.


## Era 48 — Places that sound like places

- **Each kind of place has its own sound under everything else.** The
  open plain has a low wind that gusts on its own slow wander rather than
  a steady pulse. Climb and it strengthens; well up, on a ridge or the
  station's shelf, a thin whistle rides on it. Down in the sinkhole or the
  Heart's crater the wind falls away and the rock itself resonates, two
  close low tones beating under a rumble, and now and then something in
  the walls creaks.
- **Machines are heard where they stand.** The dropship idles on its pad
  with a hum you hear from its side. The station's consoles are silent
  while the station is dead, and hum once you bring each one back, so in
  Chapter 2 you hear it come alive.
- **Crystal shimmers.** Near a crystal cluster, the memory crystals, the
  forest or the crystal over Vasquez, glassy rings come off it now and
  then, more often the closer you are.
- All of it sits on the effects bus: the effects slider sets it, the
  pause menu silences it, the reverb in the pits takes it.

## Era 49 — An orchestra for the fights

- **The fight music is played by real instruments.** The old fight layer
  was a sine kick, a sawtooth bass and noise hats repeating at 112 bpm.
  It is now an orchestra: recordings of real players from the VS Chamber
  Orchestra 2 Community Edition (CC0), from spiccato cellos to stopped
  horns, timpani and gongs.
- **It is written music, a cue per chapter.** Each cue has its own key,
  metre and tempo, a progression, an ostinato, and a brass theme built on
  the Signal motif:
  - Chapter 1, A minor in 4/4: i, VI, iv, then the major V pulling home.
  - Chapter 2, D Dorian in 7/8 (2+2+3), with anvil and brake drum: the
    storm and the station's iron, with the Dorian's major IV as the hope
    in it.
  - Chapter 3, E Phrygian in 6/8: low brass and gongs, and every phrase
    closing on the flat second falling to the tonic.
  - Chapter 4, D Lydian at 126 in 3+3+2: E major over a D pedal, and the
    horns leaning on the raised fourth.
  - Each cue has three sections: a statement, a section where the brass
    states the theme, and a breakdown. Fills and cymbal swells lead into
    each section, the second pass of a section varies the first, and
    nothing is left to chance: the same fight plays the same way.
- **How hot the fight is decides how much of the orchestra plays.**
  - At the start, only the pulse: bass drum, timpani and contrabass.
  - Then the cellos' ostinato.
  - Then violas, snare and the timpani's answers.
  - At the hottest, the brass: the horns' theme, trumpets on the second
    pass, trombone and tuba on the downbeats, high tremolo.
  - Layers come in at bar lines and leave one every two bars.
  - When the fight ends, the orchestra lands together on a held tonic
    chord and rings out. The melody and the drone step back while it
    plays.
- **The Warden has its own cue, which follows its phases.** Phase 1 is
  the pits' music grown to the Warden's size. In phase 2, behind the
  shield, the cellos run in sixteenths over an E pedal under a high
  flat-second tremolo, with the gong scraped. In phase 3 it is faster,
  with the stopped horns and trumpets blaring the Signal. Its phase
  stinger is the low brass on a tritone over a bass drum.
- The mix: the score sits about -20 LUFS on the music bus, under the
  weapons. The Warden is denser, so it sits lower. The orchestra has a
  short, bright hall of its own, apart from the planet's dark reverb.
  Pausing holds the score where it is; dying cuts it.

## Era 50 — The crystal line

- **The Warden's first phase has a ranged verb.** Kept between 6 and
  20 m, every 7 s it roots and drives a line of crystal through the
  ground at where you stand. A jagged crack runs out along the ground and
  brightens for 0.9 s, with pulses running down it; then red crystal
  spikes burst up from the Warden outward, 28 m a second, and stand a
  moment before they shatter. Step off the line, or roll through it: it
  costs 16 O₂ and throws you if it catches you.
- **It is heard with real recordings.** The crystal under it rings (a
  bowed cymbal, rising), and a glockenspiel runs up as the crack reaches
  its end. Glass breaks over struck metal where the spikes burst, and
  lighter glass as they fall apart. All are placed where they happen.
- The crack follows the ground down and up slopes but runs under a post
  or column rather than up it. It counts against the attack budget, so
  nothing else strikes while it is cast.

## Era 51 — Music between fights, played by hand

- **The music between fights is real instruments playing written
  phrases.** It used to be a synthesised bell picking its way through a
  random walk over an oscillator drone. Each chapter now has its own solo
  voice and six phrases in its mode:
  - Chapter 1: a soft upright piano, alone, high, in A minor.
  - Chapter 2: a harp in D Dorian, rolling a chord under each phrase.
  - Chapter 3: the piano low and slow in E Phrygian, leaning on the flat
    second.
  - Chapter 4: the harp with hand chimes doubling it an octave up, in D
    Lydian.
- **Under the voice, a bed of strings.** A contrabass and a cello
  sustain, bowed in slowly and overlapping, move through four chords per
  chapter. They replace the oscillator drone.
- **The voice keeps a pattern.** Phrases come round in a fixed order,
  with rests that breathe in a fixed pattern: long when the act is calm,
  shorter when it is tense. Every sixth turn the Signal is played instead
  on a second voice (harp, piano or chimes). The voice rests while a
  fight's orchestra plays, and the bed steps back under it.
- **The stingers are played too.**
  - An objective done: the Signal's opening on the chapter's second voice.
  - A new act: a timpani roll swelling into the tonic, low strings, and
    trombones playing the whole Signal slowly.
  - Death: the piano falling, fifth, third, root.
- The mix: about -24 to -28 LUFS, 3 to 6 dB under a fight's music. The
  piano and harp share the orchestra's hall.

## Era 52 — Recorded effects

- **The effects are recordings and designed sounds made by people**, all
  CC0, from OpenGameArt, VSCO 2 CE and VCSL (credited in
  README_ASSETS.md). Each one replaces a synthesised sound, which stays
  only as a fallback while the files load.
  - **Footsteps:** real steps on sand, stone, gravel (at a run on the dust)
    and metal; on crystal, a stone step with a glass tink in it.
    Landings are both feet coming down: a clank on the decks, glass on
    crystal, grit on rock. A low thud under each keeps the weight.
  - **The cutter:** a recorded electrical arc whose pitch climbs with the
    heat, over a low thump. The charged shot is a big low arc with an
    electric hit. When it overheats, its power falls away; ready again,
    it powers back up.
  - **Hits:** crystal rings like struck glass, and rock throws grit.
  - **Creatures:**
    - They call as they surface, and cry and break like glass as they die.
    - A spitter gurgles before it spits, then spits wet.
    - Mites are a scatter of insect calls.
    - The brute and the Warden roar as they rear.
  - **The suit and the world:**
    - The jetpack is a real thruster's roar, looped seamlessly.
    - The wind on the plain is two field recordings, looped and panned
      apart, under the same gusts.
    - The scanner is a real sonar ping, and the storm siren a recorded
      siren.
    - O₂ pickups climb the chapter's scale on hand chimes; a beacon's
      field comes up with its chord rung over it.
    - Interface clicks and the data pad are Kenney's.

## Era 53 — Breathing, and the last synthesised sounds

- **The breathing inside the helmet is recorded.**
  - Every clip is one whole breath, in and then out, cut in the quiet
    between breaths, so any clip can follow any other. The game plays
    them back to back, a little faster or slower to fit the pace the
    effort asks for.
  - At rest: slow breaths through a mask, with a pause now and then.
  - On the move: heavier breaths.
  - After a sprint: a runner's gasps, easing back through the heavier
    breaths to rest as the body recovers.
  - When the air runs low: short panting through a mask, and a recorded
    heartbeat.
  - Hauling up a ledge: one hard breath out, and the next breath waits
    for it.
- **The remaining effects are recordings too**, mostly from freesound
  (CC0, and two under Creative Commons Attribution, credited in
  README_ASSETS.md). The synthesised sounds stay only as fallbacks while
  the files load.
  - **Moving:**
    - A jump is the suit's fabric and a boot pushing off.
    - A roll is a body cutting the air, fabric, and a shoulder meeting the
      ground.
    - Something passing close is a whoosh.
  - **The suit:**
    - A hit is a blow to the body, the visor ticking, and air hissing out,
      with two short low beeps.
    - Low O₂ is a recorded warning beep.
    - A draining creature is a gas leak, pulsing.
    - A radio call breaks squelch and chirps. A recorded log starts with a
      deck's switch.
  - **Tools:**
    - The cutter's charge builds, rings a hand chime when full, and hums
      while it is held.
    - The pulse is an EMP.
    - The tether's line shoots out, and reels in on a yank.
  - **Creatures:**
    - A guardian's slam is a body's weight slowed to something far
      heavier, with the ground rumbling, grit and breaking crystal. The
      spot locking is ice cracking.
    - The stalker clicks like an insect.
    - A burrower is the earth rumbling, with grit shaken loose.
    - The Warden draws breath with a monster's breath run backwards.
    - A spitter's throat cracks like ice.
  - **Places:**
    - Pits rumble low, and their rock creaks (a creak an octave down) and
      grinds.
    - Machinery is a transformer humming in a big room.
    - Toxic vents are steam, looped.
    - The storm (Chapter 2) and the Heart's wind (Chapter 4) are a real
      storm's wind. In the Heart it still opens and closes with each
      gust, and the draw before a gust is the earth rumbling, slowed.
    - Near crystal, the shimmer is a hand chime an octave up, on a note
      of the chapter's mode.
- **Levels:** each recorded loop is trimmed to the loudness (LUFS) of the
  filtered noise it replaced, measured offline. The breathing sits at the
  old synthesised breath's level: quiet, the sound of the inside of a
  helmet.
- About 15 minutes of audio in all: 5.5 MB to download, and about 97 MB
  once decoded.

## Era 54 — Load time and memory

Measured on a production build served compressed, a fresh cache, with
the network throttled; times are from opening the page.

- **The physics engine's WebAssembly is its own file.** Rapier's
  "compat" build carried it inside its JavaScript as a 2 MB base64
  string. A small build plugin (`vite.config.ts`) serves the binary
  instead: it downloads alongside the scripts (preloaded from the page),
  gzips better, and compiles while it streams in. The game's JavaScript
  went from 3.5 MB (1.18 MB gzipped) to 1.37 MB (374 kB), plus the
  587 kB WebAssembly.
- **The code is split** into the game, three.js and the physics glue, so
  a game update leaves the libraries cached.
- **The astronaut ships gzipped** (1.52 MB → 432 kB) and is unpacked in
  the browser, byte for byte the original; the .glb is the fallback.
  (Repacking it with meshopt was tried and dropped: it renamed the
  meshes the helmet code looks for, and its smaller files only win where
  the host does not compress.)
- **What has to arrive before the world can be built** fell from 4.0 MB
  to 2.7 MB. The world is ready to build 4.3 s sooner on a 4 Mbps line
  (12.3 → 8.0 s) and 1.2 s sooner at 8 Mbps (6.0 → 4.8 s); on a fast
  line it was never the network (3.0 s either way).
- **Each chapter keeps only the recordings it can play**
  (`src/audio/Library.ts`): its fight score and its music between
  fights, every effect, the Warden's sounds only in the Scar, loaded
  breathing and music first. Changing chapter lets the last one's go. A
  unit test plays every cue and the exploration music through and checks
  the chapter holds all they used. Decoded audio: 86–91 MB per chapter,
  from 97 MB. The chapters share most of the orchestra, so this is the
  saving there is without lowering the sound's quality.
- Two effects nothing played were dropped from the library.
- Boot stages are marked for the Performance panel (`astra:boot`,
  `physics`, `assets`, `world`, `ready`).
- Not changed: the 107 shader programs compiled behind the title. On a
  real graphics card that is the next cost to look at; in the software
  renderer used here it cannot be measured fairly.

## Era 55 — Fresh eyes

Five reviewers who had not seen the game played all four chapters through
recorded runs (`ASTRA_CAPTURE=<dir>` in the test helpers writes every
objective, line, prompt, act card and end screen to a story log with a
screenshot of each), then read the chapters' text. What they found, once
checked, and what changed:

- **Chapters 2 to 4 started without the cutter and the tether.** A later
  chapter now carries in every tool the earlier ones gave
  (`carriedTools` in `src/campaign/index.ts`); the chapter tests check it.
- **The story waits for itself.** An act, a chapter's end and an
  objective marked `afterStory` wait for the lines still being told,
  then a moment's quiet (never more than 25 s). A codex entry told by a
  line unlocks once the line has been heard. The storm and wind clocks
  start when the act card has been read. At a chapter's end the last
  lines play whatever stragglers are left, and when a storm passes or
  the Warden falls everything it brought sinks back into the rock.
- **The writing.** AURA is named at the start; Vasquez's pad on the Scar
  floor agrees with her last log; the ending says each thing once. Sol's
  thread runs into the Scar: AURA reads her door log, and her own echo
  waits at Renn's column. The sonar has one verb (ping); found things
  that were stage directions are lines spoken live; a carving reads
  ◆ FOUND, not ▶ REC. After the choice Vasquez keeps talking in both
  endings, and the last screen says THE END.
- **The HUD says each thing once.** World markers keep out of the
  objective banner, the story panel and the act card, and hide when you
  stand on them. The doubled relay-booting, guardian, regroup and wave
  messages are gone; low-air advice fits where you are (shards in a
  fight, the AIR marker out of one) and stays quiet while you refill;
  the critical number stays solid over a red storm. The Heart's wind
  reads calm in a lull and red in a gust. Field notes are short.
  Prompts, tips and the journal read the bound keys.
- **Teaching.** The roll is taught as the first guardian winds up, the
  sonar when the first stalker comes close, the tether at the foot of
  the shelf.
- **Menus.** The chapter list sits in the lower right and fits a 720p
  screen, and BEGIN names the chapter. Settings open on Display, with a
  visible scrollbar. A new chapter's deploy screen names the chapter; a
  run picked up from a checkpoint records no best time.

## Era 56 — The last grey boxes

The reviewers' other finding: the story's set pieces were stand-ins. Renn
was two dark spheres in a hex prism, the beacon a grey box with a disc of
light, the Warden's pillars red slabs, the crashed lander a capsule and a
plank, and the uplink at the end of the game the same console as the
station's, with a grey block behind it.

- **Renn and Sol.** Renn stands where the crystal took him, in the
  player's own suit gone grey, inside a column of the Scar's memory
  crystal that has grown over his head. Sol sits with her back against
  it, legs out, hands in her lap, head bowed toward him, the same
  crystal over her shins and up her sides. They have faces behind their
  visors (two more in `Helmet.ts`, grown over like Vasquez's). The rig's
  bones don't share axes, so a pose is set by where each limb should
  point (`aimBone`), not by guessed angles; the loader drops the dots
  from its bone names, which is why the first attempt left her standing.
  The crystal forest leaves a clearing round them.
- **The beacon** is a suit beacon on a survey tripod: splayed legs on
  pads, crystal creeping up the feet, a housing with MERIDIAN's orange
  band, a mast with a dipole and a whip, the amber lamp, and RENN · SOL
  scratched into the casing. Its glow fades as you walk up to it.
- **The Warden's pillars** are clusters of red quartz, one tall point
  among leaning younger ones, the core burning in the tip.
- **The crashed lander** is the same class of ship as yours
  (`buildDropship({ wreck: true })`): registration MSV-2, burned dark,
  front legs sheared off, nose-down and rolled in its scorch, no lights
  but the black box's beacon, and solid as drawn from the ship's own
  convex parts. You find the tether rig behind its open tail.
- **The station's machines.** Each terminal has a raked desk, a hooded
  screen showing a readout in its state's colour, a vent and a cable to
  its machine. The generator stands on a skid with exhaust stacks; the
  scrubbers have domed tanks on a manifold; Sol's lab has an airlock with
  a hazard-striped door, a lit window, roof plant and her name on a plate.
- **The uplink** is a dish on a slewing mount over an equipment cabinet,
  its feed held on three spars, looking up at the sky the storms come
  from.
- **No dark squares on High.** The ambient-occlusion pass drew glow
  sprites and see-through crystal into its depth and normals, which left
  a dark square behind every lamp's glow; it now leaves out whatever
  doesn't write depth, as it already did points and lines.

## Era 57 — Endings that land

Two things the reviewers said the last chapter promised and didn't pay:

- **SILENCE: she sits down.** When the last node goes dark Vasquez says
  "Come and sit, Vega", and now she does: she settles from her idle into
  the same seated pose as Sol in the Scar (legs out, hands in her lap,
  head bowed) over a couple of seconds, the crystal on her back coming
  down with her. A restored checkpoint after that point finds her
  already sitting. SIT WITH VASQUEZ means something you can see. (An
  outcome can now seat a figure: `sits` in `Outcome`; `seatFigure` in
  `SiteFactory.ts`.)
- **BROADCAST: it grows another.** At the end of Chapter 3 Vasquez says
  of the Warden: "It'll grow another; it always does." Now it does:
  partway through the hold at the uplink a second Warden rises out of
  the vent at the Heart's centre, and she tells you to keep it off the
  console. You don't have to kill it: when the capsule locks on,
  everything the broadcast woke sinks back. The hold runs 75 s, from 60.
  (A hold can raise a Warden: `rises` on a survive objective.)
- Renn's column is solid out to its outer crystal, so the camera no
  longer ends up inside it when you stand close.

The Chapter 4 test checks both: the Warden rises during the hold and is
gone when it ends, and Vasquez is sitting once the network is dark.

## Era 58 — The network you can see

The shutdown at the end of SILENCE was a percentage on a banner; the
broadcast's "every node sings at once" was a line on an act card. Now
the network shows what the console is doing to it (`src/core/Network.ts`):

- **SHUT THE NETWORK DOWN.** As the bar fills, the relays go out one at a
  time, the last one you lit first: crystal dark, lamp out, no line to the
  sky. The uplink carries a lamp for each node on a plate on its mast,
  above the terminal, so you watch them go out where you stand. After
  the shutdown (and on a restore past it) the network stays dark.
- **BROADCAST.** Through the hold every node's full beam comes back,
  pulsing, and the uplink's node lamps race.

The Chapter 4 test checks the network is waking during the hold and dark
after the shutdown.
