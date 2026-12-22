# Asset Manifest

Every external asset shipped in `public/assets/`, its source, license, and the
exact processing applied. All assets are optional at runtime: if a file fails
to load, `AssetManager` logs a warning and the game falls back to the
procedural version (the headless test suite depends on this — a missing asset
must never produce a `console.error`).

## Models

| File | Source | License | Processing |
|---|---|---|---|
| `models/astronaut.glb` | "Astronaut" by Quaternius — <https://poly.pizza/m/3hC2i0CTuO> | CC0 1.0 | Stripped unused animation clips (kept Idle/Idle_Neutral/Idle_Gun/Idle_Gun_Pointing/Idle_Gun_Shoot/Walk/Run/Run_Back/Run_Shoot/Death/HitRecieve/Roll) via `@gltf-transform` `resample()` + `prune()`. 1.94 MB → 1.5 MB. 20.7k verts, skinned, flat-color materials, 1.89 m tall. Shipped as `astronaut.glb.gz` too (432 KB, made by `tools/pack-models.py`), which the game unpacks in the browser; the bytes are the original's exactly. |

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
made by a person, under CC0 1.0 (public domain) or, for two recordings,
Creative Commons Attribution (credited below, as that licence requires);
nothing is generated. Where a file has not loaded yet, the game falls back
to its old synthesised sound, so it is never silent. Credit is not
required by CC0, and is given here gladly.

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

### The effects: `audio/sfx/` (215 sounds, 2.0 MB)

From OpenGameArt, CC0 1.0:

| Sounds | Source |
|---|---|
| Footsteps on sand and stone | Fantozzi, [Footsteps (Grass/Sand & Stone)](https://opengameart.org/content/fantozzis-footsteps-grasssand-stone) (recordings) |
| Footsteps on gravel (a run on dust) | Corsica_S, [42 Snow and Gravel Footsteps](https://opengameart.org/content/42-snow-and-gravel-footsteps) (recordings) |
| Footsteps on metal decks | Thimras, [Metal footsteps on concrete](https://opengameart.org/content/metal-footsteps-on-concrete) (recordings) |
| The cutter's arc (VSCO's recorded zaps); its hit and power up/down | VSCO 2 CE (above); faxcorp, [Electricity game sound pack](https://opengameart.org/content/electricity-game-sound-pack) |
| Creature calls, spits, gurgles, insects, roars, death cries | rubberduck, [80 CC0 creature SFX](https://opengameart.org/content/80-cc0-creature-sfx) and [80 CC0 creature SFX 2](https://opengameart.org/content/80-cc0-creture-sfx-2) |
| Rock grit on impacts and landings | rubberduck, [80 CC0 RPG SFX](https://opengameart.org/content/80-cc0-rpg-sfx) |
| Metal impacts, the jetpack's thruster, a beacon's field | Kenney, [Sci-Fi Sounds](https://opengameart.org/content/sci-fi-sounds) |
| Interface clicks, the data pad, glass tinks on crystal | Kenney, [Interface Sounds](https://opengameart.org/content/interface-sounds) |
| The scanner's sonar ping | Spiceman, [Sonar Ping](https://opengameart.org/content/sonar-ping) |
| The wind on the plain | Luke.RUSTLTD, [Wind](https://opengameart.org/content/wind1) (field recordings) |
| The storm siren | VSCO 2 CE (above) |
| A recorded log starting: a deck's switch | Kenney, [Interface Sounds](https://opengameart.org/content/interface-sounds) |

From [freesound.org](https://freesound.org) (each sound's page gives its
licence; the game uses the site's MP3 previews, cut and levelled):

| Used for | Recording | Licence | Source |
|---|---|---|---|
| A blow to the suit | "body_hit.wav" by insanity54 | CC0 1.0 | <https://freesound.org/s/276600/> |
| A blow to the suit | "Punches/hits" by Wigglesworth | CC0 1.0 | <https://freesound.org/s/853588/> |
| A burrower moving below; a guardian's slam; the Heart drawing breath | "Earth-01.wav" by Halion | CC0 1.0 | <https://freesound.org/s/17785/> |
| A dodge roll; something passing close | "Swinging staff whoosh (strong) 04.wav" by Nightflame | CC0 1.0 | <https://freesound.org/s/422513/> |
| A dodge roll; something passing close | "Whoosh Triple" by velcronator | CC0 1.0 | <https://freesound.org/s/733891/> |
| A radio call breaking squelch | "End radio transmission" by ReadeOnly | CC0 1.0 | <https://freesound.org/s/47646/> |
| A radio call breaking squelch | "Radio Buzz / Squelch 1" by magnuswaker | CC0 1.0 | <https://freesound.org/s/522164/> |
| A radio call breaking squelch | "Walkie-talkie end of transmission" by LukaCafuka | CC0 1.0 | <https://freesound.org/s/760245/> |
| A radio call's chirp | "Walkie Talkie - Roger Beep" by bruce965 | CC0 1.0 | <https://freesound.org/s/321906/> |
| A relay's klaxon | "jsyd_klaxon2.wav" by jbum | CC0 1.0 | <https://freesound.org/s/32089/> |
| A toxic vent's steam (looped) | "G39-24-Steam Hiss.wav" by craigsmith | CC0 1.0 | <https://freesound.org/s/438641/> |
| Air hissing out of the suit when hit | "Air Hiss" by Jofae | CC0 1.0 | <https://freesound.org/s/367125/> |
| Air hissing out of the suit when hit | "Hissing Sound.wav" by Yin_Yang_Jake007 | CC0 1.0 | <https://freesound.org/s/406089/> |
| Air hissing out of the suit when hit | "short-gas-leak.wav" by Astounded | CC0 1.0 | <https://freesound.org/s/477846/> |
| Breathing after a sprint; the breath out hauling up a ledge | "Heavy Breathing Loop - Male Running & Sprinting Sound Effect" by TommasoMotteran | **CC BY** | <https://freesound.org/s/883071/> |
| Breathing at rest (through a mask) | "Mask breathing 1" by Diramus | CC0 1.0 | <https://freesound.org/s/426297/> |
| Breathing at rest (through a mask) | "gas_mask_raw.wav" by xTokioBeatlex | CC0 1.0 | <https://freesound.org/s/571004/> |
| Breathing on the move | "Young male’s heavy breathing" by ThabzMalik | CC0 1.0 | <https://freesound.org/s/767046/> |
| Breathing on the move | "Heavy breathing" by randbsoundbites | CC0 1.0 | <https://freesound.org/s/844287/> |
| Down in a pit: the rock's rumble (looped) | "earth rumble.wav" by Reitanna | CC0 1.0 | <https://freesound.org/s/217657/> |
| Loose cargo knocked about | "metal clanging sound" by lilmochabean24 | CC0 1.0 | <https://freesound.org/s/798077/> |
| Loose cargo knocked about | "Basic Metal Clang Free" by AardsReal | CC0 1.0 | <https://freesound.org/s/842171/> |
| Panting when the air runs low | "Gas mask breathing" by JoMungus | CC0 1.0 | <https://freesound.org/s/718626/> |
| Rock creaking in a pit (an octave down) | "Creaking Wood 7.wav" by Greg_Surr | CC0 1.0 | <https://freesound.org/s/590159/> |
| Rock grinding in a pit | "Stone Slab Door Grinding - Heavy Rock Scrape (Mono)" by NahuelMartinez | CC0 1.0 | <https://freesound.org/s/844329/> |
| Station machinery (looped); the charged cutter's held hum | "hum electric transformer in large room2.flac" by kyles | CC0 1.0 | <https://freesound.org/s/453445/> |
| The Warden breathing in (the breath reversed) | "MONSTER BREATH 1.wav" by mucky_pete7 | CC0 1.0 | <https://freesound.org/s/574208/> |
| The cutter charging | "Laser Charge Up" by magnuswaker | CC0 1.0 | <https://freesound.org/s/588242/> |
| The cutter charging | "Laser Charge Up (Stronger)" by magnuswaker | CC0 1.0 | <https://freesound.org/s/592573/> |
| The heartbeat on a low tank | "Heartbeat 97 BPM" by Cloud-10 | CC0 1.0 | <https://freesound.org/s/688735/> |
| The heartbeat on a low tank | "Slow Heartbeat - Deep Steady Pulse" by gionui | CC0 1.0 | <https://freesound.org/s/877805/> |
| The pulse | "EMP Blast" by Qvantor | CC0 1.0 | <https://freesound.org/s/881278/> |
| The slam's spot locking; a spitter's throat cracking | "Ice Hit 8.wav" by ecfike | CC0 1.0 | <https://freesound.org/s/177225/> |
| The slam's spot locking; a spitter's throat cracking | "Ice Crack 1" by j_p_higgins | CC0 1.0 | <https://freesound.org/s/262635/> |
| The stalker's clicking | "insectoid monster clicking" by LucasDuff | CC0 1.0 | <https://freesound.org/s/467700/> |
| The storm (Chapter 2) and the Heart's wind (Chapter 4), looped | "Storm wind.wav" by juskiddink | **CC BY** | <https://freesound.org/s/136287/> |
| The suit leaking while a creature drains it (looped) | "FOL-gas-leak-02.wav" by henrikcederblad | CC0 1.0 | <https://freesound.org/s/615667/> |
| The suit's fabric: jumping, rolling, climbing | "Cloth Rustle 3.wav" by zazz.sound.design | CC0 1.0 | <https://freesound.org/s/435289/> |
| The suit's fabric: jumping, rolling, climbing | "Cloth Rustle 2.wav" by zazz.sound.design | CC0 1.0 | <https://freesound.org/s/435290/> |
| The suit's warning beep (low O₂; two short low beeps when hit) | "Warning Beep" by Qvantor | CC0 1.0 | <https://freesound.org/s/882941/> |
| The tether shooting out | "grappling hook" by 16bitstudios | CC0 1.0 | <https://freesound.org/s/541975/> |
| The tether shooting out and reeling a creature in | "Grappling hook/gun extending & retracting" by randbsoundbites | CC0 1.0 | <https://freesound.org/s/792318/> |
| The weight of a guardian's slam (slowed); a dodge roll's shoulder; the pulse's push | "thud impact wrestling ring heavy wrestler fall on mat +breath exhale.flac" by kyles | CC0 1.0 | <https://freesound.org/s/454221/> |

The two Creative Commons Attribution recordings: "Storm wind.wav" by
juskiddink (<https://freesound.org/s/136287/>) and "Heavy Breathing Loop -
Male Running & Sprinting Sound Effect" by TommasoMotteran
(<https://freesound.org/s/883071/>); both are cut, levelled and looped for
the game (changes made).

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
- Loops (the wind, the thruster, the vent, the leak, the machinery, the
  pit, the storm) are cut with their tail crossfaded into their head, equal
  power, so they loop without a seam.
- Breathing: each clip is one whole breath, in and then out, cut in the
  quiet between breaths, so any clip can follow any other; the room tone
  between breaths is taken down with a gentle expander, and each clip is
  levelled by its loudness (not its peak), so breaths from different
  people sit together. The game picks the recording by how hard the body
  is working and plays them back to back.
- Takes from different recordings (hits, cracks, clanks, the heartbeat)
  are levelled by loudness too; the Warden's inhale is a monster's breath
  reversed.
- Mono MP3 (LAME VBR q5; q6–q7 for the soft pads, the loops and the
  breathing), 44.1 kHz, or 22.05 kHz for sounds with nothing high in them
  (rumbles, the hum, the storm, breathing inside a helmet).
- Every sound is cut to what the game holds it for (about fifteen minutes
  of audio in all), because decoded audio is memory.
- At runtime `ScorePlayer` decodes each file at the rate it needs (24 kHz
  for the low instruments, the wind, rumbles and breathing, 32 kHz for the
  rest), not the device's 48 kHz. Each chapter holds only what it can play
  (`src/audio/Library.ts`: its own fight score and music between fights,
  every effect, the Warden's sounds only in the Scar), loaded most urgent
  first, and lets the rest go when the chapter changes: 86–91 MB decoded
  per chapter, against 97 MB for the whole library (and 170 MB at 48 kHz).
  The chapters share most of the orchestra, so that is the saving there is
  without lowering the sound's quality. It skips any codec padding at the
  start (and, for loops, the end), stretches a note at most three
  semitones from its recording, and rotates the round-robin takes.

Reproduce: `python3 tools/build-score-samples.py --vsco <VSCO-2-CE> --vcsl <VCSL> --oga <packs folder> --fs <freesound folder> --fetch`
(needs ffmpeg with libmp3lame, numpy, and py7zr for the .7z packs).
