<div align="center">

# ASTRA: Lost Signal

**A third-person sci-fi survival game on a procedural spherical planet, in your browser.**

Three years ago, survey team MERIDIAN went dark on this planet. Your signal array
burned up on descent: bring their old relay network back online to call home,
before your oxygen runs out.

[![Play in your browser](https://img.shields.io/badge/play-in%20your%20browser-19f5c8?logo=github&logoColor=black)](https://ibra-kdbra.github.io/Alien-three.js/)
[![CI](https://github.com/ibra-kdbra/Alien-three.js/actions/workflows/ci.yml/badge.svg)](https://github.com/ibra-kdbra/Alien-three.js/actions/workflows/ci.yml)
[![Stars](https://img.shields.io/github/stars/ibra-kdbra/Alien-three.js?style=flat&logo=github)](https://github.com/ibra-kdbra/Alien-three.js/stargazers)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
![three.js](https://img.shields.io/badge/three.js-0.182-black?logo=three.js&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-5-3178c6?logo=typescript&logoColor=white)

### [▶ Play now](https://ibra-kdbra.github.io/Alien-three.js/)

<a href="https://ibra-kdbra.github.io/Alien-three.js/"><img src=".github/media/title.jpg" alt="ASTRA: Lost Signal title screen" width="100%"></a>

| Landing from orbit | On the surface |
| --- | --- |
| <img src=".github/media/orbit.jpg" alt="Descending toward the planet with the mission log and suit telemetry" width="100%"> | <img src=".github/media/surface.jpg" alt="The astronaut on the planet surface under a ringed gas giant" width="100%"> |

</div>

## What's in it

- **A whole planet to walk on.** Seeded simplex terrain on a sphere, with true spherical gravity: walk all the way round and the camera never flips.
- **A chaptered story.** Chapter 1: recover the MERIDIAN supply cache, bring three relay masts back online (they stay lit across the planet for the rest of the game) (the last one deep in the Scar, guarded by a brute) and get inside before the storm. Chapter 2: follow the trail to MERIDIAN's rim station on a basalt shelf, tether up, bring it back to life and hold it through a storm. Chapter 3: go down the open floor of the Scar, led by the crew's memories, to where Renn stands in the crystal with Sol beside him, and to the Warden. Chapter 4: walk into the wind to where the storms begin, find Vasquez, and decide what the network is for. Two endings.
- **Survival pressure.** Oxygen drains all the time and faster when you sprint; storms roll in; jetpack fuel only refills on the ground; toxic fumarole fields, crusted and hissing, drain it faster still. Canisters, and the shards a kill throws out, fly into the suit when you come close; when the tank runs low a heartbeat starts and the world goes muffled.
- **Combat that reads.** Storm-spawn that see and hear you, surround you and take turns to attack, fall back when hurt and come up behind you. They have bodies: they stand on what is under them, go round rock and keep out of your space, and the big ones are walls. An arc cutter whose beam hits their bodies and stops at rock, with sparks, a knock-back, a kill marker and a beat of hit-stop, a muzzle flash that lights the ground and a barrel that glows as it heats and vents with a hiss, a dodge roll that slips through a slam or a bolt, a charged shot that pierces everything in line and a pulse that stuns and shoves, a ground ring under each slam that fills to its edge at the moment of impact, and edge arrows for wind-ups off screen. The guardian stays down for a moment after every slam, open to double damage, and leaps at anyone who keeps their distance; the charged shot breaks wind-ups and finishes what the pulse has dazed. A hit on the suit is felt (a beat of hit-stop, a jolt, a thud through the suit, a throw out of a slam) and buys half a second of grace. Every attack has a sound as long as its dodge window, panned to where it comes from. The music picks up a pulse while a fight is on, and a recorded log waits until it is over; an act, or a chapter's end, waits for the lines still being told.
- **A codex and journal.** Sonar ping what you meet to unlock field notes; every transmission you hear is kept in the pause menu.
- **A landing site that is a place.** The title screen is the live world: the camera circles your lander, and BEGIN carries it down onto your shoulder. The pad is a low steel deck let into the ground, worn paint over tread plate, a hazard-striped edge, corner lights, floodlight masts, a console, and the scorch of every landing round it; it rings underfoot and nothing on it is a ghost. The AURA-9 is built in code (lofted hull, canopy, engine pods, landing legs, a ramp you can walk up, blinking nav lights) and its unloaded cargo is real: walk into a crate and it slides, shoot it and it jumps, pulse and it scatters.
- **Presentation.** Photo-textured terrain and rock (CC0), stones strewn over the whole planet, boot prints that fade in the dust, breathing inside the helmet that follows how hard you are working and how much air is left, a butterscotch sky computed against your own horizon, blue round the sun, with haze that matches it, a lit gas giant and a cool night you can still read by, glassy crystal, a filmic grade (and ambient occlusion on High); a rigged astronaut with a face behind a glass visor, rigid-body debris and generative music.
- **A HUD you can read at a glance.** O₂ as a big number with how fast it is falling and why, one objective banner, damage direction around the crosshair, and controls taught in context instead of a permanent key list.
- **Fair to play.** Fixed 60 Hz simulation (same behaviour at any frame rate), 1:1 mouse look (no smoothing), every shader compiled before the run starts (no hitch the first time something appears), a save after every objective (CONTINUE from the title screen), an assist mode, master, music and effects volume, and gamepad support with a curved stick, aim assist and every menu reachable from the pad. A press on a menu never fires in play, and the run never resumes without a camera. Everything you can see is solid, checked by a harness that compares what is drawn with what blocks.

Built with **Three.js**, **Rapier 3D** (WASM physics) and **miniplex** (ECS), in TypeScript.

## Controls

| Keyboard and mouse | Controller | Action |
|---|---|---|
| `W` `A` `S` `D` | Left stick | Move (camera-relative) |
| `Shift` | LT / L3 | Sprint (drains O₂ faster) |
| `Space` | A | Jump (at a ledge within reach: climb it); hold in the air for the jetpack |
| Left mouse | RT | Fire the arc cutter |
| Right mouse (hold, release) | LB | Charge a shot that pierces everything in line |
| `Q` | RB | Pulse: stun and shove everything close, swat bolts |
| `X` | B | Roll: slams, strikes and bolts pass through you at its start |
| `E` | X | Tether (Chapter 2): reel up to rock or steel, or drag a creature to you |
| `F` | Select | Sonar ping (finds relays in range) |
| `V` | Y | Camera mode |
| `Alt` | | Free look |
| Mouse wheel | | Camera zoom |
| `Esc` or `C` | Start | Pause: settings, controls, restart, quit |
| `F3` | | Physics debug wireframes |

## Running locally

```bash
npm install
npm run dev      # dev server
npm run build    # typecheck + production build in dist/
npm run preview  # serve the production build
npm test         # headless smoke tests: every chapter, death and retry, saves, combat
                 # (set CHROME_PATH to a Chrome or Chromium)
```

## Architecture

```
src/
├── campaign/            # The story as data: chapters → acts → objectives
│   ├── types.ts         # Objective kinds (reach, relay, evacuate), outcomes
│   ├── chapter1.ts      # Chapter 1 — Lost Signal
│   ├── chapter2.ts      # Chapter 2 — The Rim Station
│   ├── chapter3.ts      # Chapter 3 — Into the Scar
│   ├── chapter4.ts      # Chapter 4 — The Breathing Heart (two endings)
│   └── codex.ts         # Field notes unlocked by sonar and story
├── core/
│   ├── Engine.ts        # Fixed-timestep loop (60Hz sim) + render interpolation
│   ├── Renderer.ts      # WebGL renderer, quality tiers, post (bloom, final, FXAA)
│   ├── FinalPass.ts     # Tone mapping, grade and the O₂ warning in one pass
│   ├── Prewarm.ts       # Compiles every shader behind the title screen
│   ├── GameState.ts     # boot → playing → gameover/won
│   └── Sun.ts           # Player-following shadow frustum
├── ecs/
│   ├── World.ts         # miniplex world + queries
│   ├── components/      # Entity type definitions
│   ├── factories/       # Planet, player, beacons, hazards, dropship, chapter sites,
│   │                    # Helmet.ts: glass visors and the faces behind them
│   └── systems/
│       ├── CharacterSystem.ts  # Spherical-gravity KCC (fixed tick)
│       ├── PhysicsSystem.ts    # Snapshot + interpolated transform sync
│       ├── CameraSystem.ts     # Third-person rig (render tick)
│       ├── WaypointSystem.ts   # Screen-space navigation markers
│       ├── WaveDirector.ts     # Perception, attack tokens, surround slots, morale
│       ├── CreaturePhysics.ts  # Creature colliders, ground probes, walls, spacing
│       ├── TetherSystem.ts     # Grapple: reel up cliffs, drag creatures
│       ├── WindSystem.ts       # The Heart's breathing gusts and shelter
│       └── ...                 # Oxygen, beacons, dropship, scanner, particles
└── managers/
    ├── MissionManager.ts      # Director: runs the active chapter's objectives
    ├── TransmissionManager.ts # Story text queue (recorded logs, live radio)
    ├── SaveManager.ts         # Versioned save: checkpoints, records, codex, journal
    ├── CodexManager.ts        # Unlocks codex entries from sonar and story events
    └── ...                    # Input, physics world, assets, audio, UI, debug
```

### Design notes

- **Simulation vs. render**: gameplay and physics advance in exact 1/60s ticks
  (identical behavior at any framerate); rendering interpolates between the
  last two physics states.
- **Spherical gravity**: the character controller tracks velocity in world
  space and parallel-transports it as "up" rotates around the planet. Jumping
  uses input buffering + coyote time.
- **One terrain source of truth**: `getPlanetHeight()` (seeded simplex noise on
  the unit sphere) drives the render mesh, the physics trimesh (the same
  geometry), and all entity placement.
- **Creatures move analytically but live in the physics world**: each has a
  kinematic collider shaped to its body (the cutter's beam is a shape cast
  against them and the world), they stand on whatever a ray down finds, and a
  step taller than they can climb is a wall they slide along.

The full history, from physics demo to a chaptered campaign, is in
[`docs/EVOLUTION.md`](docs/EVOLUTION.md); the campaign's plan, now complete, is in
[`docs/DESIGN.md`](docs/DESIGN.md). Asset sources and licences are in
[`README_ASSETS.md`](README_ASSETS.md).

## License

The code is [MIT](LICENSE) © ibra-kdbra. The astronaut model and terrain
textures are CC0; see [`README_ASSETS.md`](README_ASSETS.md). If you enjoy the
game, a ⭐ helps other people find it.
