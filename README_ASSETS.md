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

Both sets from [ambientCG](https://ambientcg.com) (CC0 1.0). Downloaded as
`1K-JPG` zips, color kept at 1024² (JPEG q82, stripped), normals downscaled to
512² (JPEG q90) — normal detail is invisible at the ~5.5 m triplanar tile
scale. OpenGL-convention normals (`NormalGL`).

| File | Source asset |
|---|---|
| `textures/terrain/rock_color.jpg`, `rock_normal.jpg` | [Rock030](https://ambientcg.com/view?id=Rock030) |
| `textures/terrain/ground_color.jpg`, `ground_normal.jpg` | [Ground047](https://ambientcg.com/view?id=Ground047) |

Reproduce: `magick <src> -resize 512x512 -quality 90 -strip <dst>` (normals),
`magick <src> -quality 82 -strip <dst>` (color).

Future optimization: KTX2/BasisU compression (needs the transcoder wasm in
`public/` and a `KTX2Loader.detectSupport()` handshake — deferred to keep the
SwiftShader CI boot path simple).
