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
