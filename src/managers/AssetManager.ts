import {
  NoColorSpace,
  RepeatWrapping,
  SRGBColorSpace,
  Texture,
  TextureLoader,
} from "three";
import { GLTFLoader, GLTF } from "three/addons/loaders/GLTFLoader.js";
import { events } from "../utils/EventBus";

interface AssetEntry {
  name: string;
  url: string;
  kind: "gltf" | "texture";
  /** Color textures are sRGB; data maps (normal/roughness) must stay linear. */
  srgb?: boolean;
}

// Every entry is optional at runtime: a failed fetch degrades to the
// procedural fallback for that asset. The headless smoke harness fails the
// build on any console.error, so missing assets are warnings by design.
// Paths are relative to Vite's base, so the game also works from a sub-path
// such as GitHub Pages (https://<user>.github.io/<repo>/).
const BASE = import.meta.env.BASE_URL;

const MANIFEST: AssetEntry[] = [
  { name: "astronaut", url: `${BASE}assets/models/astronaut.glb`, kind: "gltf" },
  {
    name: "rock_color",
    url: `${BASE}assets/textures/terrain/rock_color.jpg`,
    kind: "texture",
    srgb: true,
  },
  {
    name: "rock_normal",
    url: `${BASE}assets/textures/terrain/rock_normal.jpg`,
    kind: "texture",
  },
  {
    name: "ground_color",
    url: `${BASE}assets/textures/terrain/ground_color.jpg`,
    kind: "texture",
    srgb: true,
  },
  {
    name: "ground_normal",
    url: `${BASE}assets/textures/terrain/ground_normal.jpg`,
    kind: "texture",
  },
  // Built surfaces: basalt columns and boulders, the station's deck plate
  { name: "basalt_color", url: `${BASE}assets/textures/surfaces/basalt_color.jpg`, kind: "texture", srgb: true },
  { name: "basalt_normal", url: `${BASE}assets/textures/surfaces/basalt_normal.jpg`, kind: "texture" },
  { name: "metal_color", url: `${BASE}assets/textures/surfaces/metal_color.jpg`, kind: "texture", srgb: true },
  { name: "metal_normal", url: `${BASE}assets/textures/surfaces/metal_normal.jpg`, kind: "texture" },
  { name: "metal_rough", url: `${BASE}assets/textures/surfaces/metal_rough.jpg`, kind: "texture" },
];

/**
 * A model's bytes. Its gzipped copy (`.glb.gz`, made by
 * tools/pack-models.py) is fetched first and unpacked in the browser: the
 * binary glTF is mostly vertex floats, which gzip to under a third, and
 * static hosts rarely compress .glb themselves. The original file is the
 * fallback (no DecompressionStream, or no packed copy).
 */
async function fetchModel(url: string): Promise<ArrayBuffer> {
  if (typeof DecompressionStream !== "undefined") {
    try {
      const res = await fetch(`${url}.gz`);
      if (res.ok) {
        const packed = await res.arrayBuffer();
        const b = new Uint8Array(packed, 0, 2);
        // A host that sends .gz with Content-Encoding has unpacked it already
        if (b[0] !== 0x1f || b[1] !== 0x8b) return packed;
        const stream = new Blob([packed]).stream().pipeThrough(new DecompressionStream("gzip"));
        return await new Response(stream).arrayBuffer();
      }
    } catch {
      /* the original below */
    }
  }
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: ${res.status}`);
  return res.arrayBuffer();
}

export class AssetManager {
  private gltfLoader = new GLTFLoader();
  private textureLoader = new TextureLoader();

  public models: Record<string, GLTF> = {};
  public textures: Record<string, Texture> = {};

  /** Max anisotropy is only known once the renderer exists; set from main. */
  public anisotropy = 4;

  public getModel(name: string): GLTF | null {
    return this.models[name] ?? null;
  }

  public getTexture(name: string): Texture | null {
    return this.textures[name] ?? null;
  }

  public async loadAllAssets(): Promise<void> {
    let done = 0;
    await Promise.all(
      MANIFEST.map(async (entry) => {
        try {
          if (entry.kind === "gltf") {
            const bytes = await fetchModel(entry.url);
            this.models[entry.name] = await this.gltfLoader.parseAsync(bytes, entry.url.replace(/[^/]*$/, ""));
          } else {
            const tex = await this.textureLoader.loadAsync(entry.url);
            tex.colorSpace = entry.srgb ? SRGBColorSpace : NoColorSpace;
            tex.wrapS = RepeatWrapping;
            tex.wrapT = RepeatWrapping;
            tex.anisotropy = Math.min(this.anisotropy, 8);
            this.textures[entry.name] = tex;
          }
        } catch {
          console.warn(`[assets] ${entry.url} unavailable — using fallback`);
        } finally {
          done += 1;
          events.emit("assets:progress", done / MANIFEST.length);
        }
      }),
    );
    // Always fires, even with every asset missing: the loading screen and
    // the quick-restart path both gate on this event.
    events.emit("assets:loaded");
  }
}

export const assetManager = new AssetManager();
