# Asset Manifest

Every external asset shipped in `public/assets/`, its source, license, and the
exact processing applied. All assets are optional at runtime: if a file fails
to load, `AssetManager` logs a warning and the game falls back to the
procedural version (the headless test suite depends on this — a missing asset
must never produce a `console.error`).

## Models

| File | Source | License | Processing |
|---|---|---|---|
| `models/astronaut.glb` | "Astronaut" by Quaternius — <https://poly.pizza/m/3hC2i0CTuO> | CC0 1.0 | Stripped unused animation clips (kept Idle/Idle_Neutral/Idle_Gun/Idle_Gun_Pointing/Idle_Gun_Shoot/Walk/Run/Run_Back/Run_Shoot/Death/HitRecieve/Roll) via `@gltf-transform` `resample()` + `prune()`. 1.94 MB → 1.5 MB. 20.7k verts, skinned, flat-color materials, 1.89 m tall. |

Creatures and the dropship are deliberately procedural (no files): the
crystalline storm-creature look is original to the game, and no open-licensed
rigged creature matched it.

## Terrain textures

From [Poly Haven](https://polyhaven.com) (CC0 1.0). Downloaded as 1K JPG,
color kept at 1024² (JPEG q82, stripped), normals downscaled to 512² (JPEG
q90). OpenGL-convention normals (`nor_gl`). The terrain shader samples each
at two scales (~5.5 m and ~1.3 m tiles) with triplanar projection.

| File | Source asset |
|---|---|
| `textures/terrain/ground_color.jpg`, `ground_normal.jpg` | [Dry Ground Rocks](https://polyhaven.com/a/dry_ground_rocks) |
| `textures/terrain/rock_color.jpg`, `rock_normal.jpg` | [Rock Boulder Dry](https://polyhaven.com/a/rock_boulder_dry) |

## Surface textures

Also Poly Haven, CC0 1.0, same processing; projected triplanar in world
space by `src/core/Surfaces.ts` (no UVs needed).

| File | Source asset | Used on |
|---|---|---|
| `textures/surfaces/basalt_color.jpg`, `basalt_normal.jpg` | [Dark Rock 02](https://polyhaven.com/a/dark_rock_02) | Basalt columns, ledges, the sinkhole floor |
| `textures/surfaces/metal_color.jpg`, `metal_normal.jpg`, `metal_rough.jpg` | [Metal Plate](https://polyhaven.com/a/metal_plate) (512², roughness 256² greyscale) | The rim station's deck |

Reproduce: `convert <src> -quality 82 -strip <dst>` (color),
`convert <src> -resize 512x512 -quality 90 -strip <dst>` (normals).

Future optimization: KTX2/BasisU compression (needs the transcoder wasm in
`public/` and a `KTX2Loader.detectSupport()` handshake — deferred to keep the
SwiftShader CI boot path simple).

## Audio: the music and the effects

Every sound the game plays from a file is a recording or a designed sound
made by a person, under CC0 1.0 (public domain); nothing is generated.
Where a file has not loaded yet, the game falls back to its old
synthesised sound, so it is never silent. Credit is not required by CC0,
and is given here gladly.

### The music: `audio/score/` (267 notes, 3.4 MB)

- **VS Chamber Orchestra 2 Community Edition** by Versilian Studios
  (recorded by Sam Gossner and Simon Dalzell, sample cutting by Elan
  Hickler / Soundemote), CC0 1.0: <https://github.com/sgossner/VSCO-2-CE>.
  The fight score: spiccato cellos, violas, violins and contrabass;
  tremolo and sustained strings; horns (open, staccato and stopped),
  trumpets, trombone and tuba; timpani, bass drum, snare, crashes, cymbal
  swells, gongs, anvil and brake drum. Between fights: the **upright
  piano sampled by Simon Dalzell of Ivy Audio** (in VSCO 2 CE), the harp,
  and soft cello and contrabass sustains for the bed. The Warden's crystal
  line: glass breaks, metal hits, a bowed cymbal and a glockenspiel run.
- **Versilian Community Sample Library (VCSL)**, CC0 1.0:
  <https://github.com/sgossner/VCSL>. The hand chimes (the Heart's
  doubling, the Signal in the pits, the O₂ pickups and beacons).

### The effects: `audio/sfx/` (84 sounds, 0.55 MB)

All from OpenGameArt, CC0 1.0:

| Sounds | Source |
|---|---|
| Footsteps on sand and stone | Fantozzi, [Footsteps (Grass/Sand & Stone)](https://opengameart.org/content/fantozzis-footsteps-grasssand-stone) (recordings) |
| Footsteps on gravel (a run on dust) | Corsica_S, [42 Snow and Gravel Footsteps](https://opengameart.org/content/42-snow-and-gravel-footsteps) (recordings) |
| Footsteps on metal decks | Thimras, [Metal footsteps on concrete](https://opengameart.org/content/metal-footsteps-on-concrete) (recordings) |
| The cutter's arc (VSCO's recorded zaps); its hit, charge and power up/down | VSCO 2 CE (above); faxcorp, [Electricity game sound pack](https://opengameart.org/content/electricity-game-sound-pack) |
| Creature calls, spits, gurgles, insects, roars, death cries | rubberduck, [80 CC0 creature SFX](https://opengameart.org/content/80-cc0-creature-sfx) and [80 CC0 creature SFX 2](https://opengameart.org/content/80-cc0-creture-sfx-2) |
| Rock grit on impacts and landings | rubberduck, [80 CC0 RPG SFX](https://opengameart.org/content/80-cc0-rpg-sfx) |
| Metal impacts, the jetpack's thruster, a beacon's field | Kenney, [Sci-Fi Sounds](https://opengameart.org/content/sci-fi-sounds) |
| Interface clicks, the data pad, glass tinks on crystal | Kenney, [Interface Sounds](https://opengameart.org/content/interface-sounds) |
| The scanner's sonar ping | Spiceman, [Sonar Ping](https://opengameart.org/content/sonar-ping) |
| The wind on the plain | Luke.RUSTLTD, [Wind](https://opengameart.org/content/wind1) (field recordings) |
| The storm siren | VSCO 2 CE (above) |

Processing (all in `tools/build-score-samples.py`, which also writes the
manifest `src/audio/ScoreSamples.ts`):

- Pitches: VSCO and VCSL name notes an octave below scientific pitch (their
  "A2" is A3, 220 Hz). Every pitched file was checked against its measured
  fundamental. The exceptions: the harp is named in true pitch, the
  timpani carry their measured principal tones, and the glockenspiel's
  measured tuning (a little sharp) is kept.
- Each sound starts 4 ms before its attack (so a note lands on its beat),
  is cut to what the game uses with a cosine fade, and each instrument or
  effect is levelled as a group (its loudest file at -1 dBFS), so the
  balance between its notes and takes stays as recorded.
- Loops (the wind, the thruster) are cut with their tail crossfaded into
  their head, equal power, so they loop without a seam.
- Mono MP3 (LAME VBR q5; q7 for the soft pads and the wind), 44.1 kHz.
- Every sound is cut to what the game holds it for (about ten minutes of
  audio in all), because decoded audio is memory.
- At runtime `ScorePlayer` decodes each file at the rate it needs (24 kHz
  for the low instruments and the wind, 32 kHz for the rest: about 70 MB
  decoded, not the 120 MB the device's 48 kHz would take). It skips any
  codec padding at the start (and, for loops, the end), stretches a note
  at most three semitones from its recording, and rotates the round-robin
  takes.

Reproduce: `python3 tools/build-score-samples.py --vsco <VSCO-2-CE> --vcsl <VCSL> --oga <packs folder> --fetch`
(needs ffmpeg with libmp3lame, numpy, and py7zr for the .7z packs).
