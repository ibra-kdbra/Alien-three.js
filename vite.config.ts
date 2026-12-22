import { defineConfig, type Plugin } from "vite";

/**
 * The physics engine (Rapier, "compat" build) ships its WebAssembly inside
 * its JavaScript as a 2 MB base64 string: it downloads with the game's code
 * (and gzips worse than the binary), is parsed as JavaScript, decoded, and
 * only then compiled. This serves the .wasm as its own file instead, fetched
 * when the engine starts and compiled while it streams in. Nothing else in
 * the library changes. If a Rapier update moves the string, the build warns
 * and keeps the embedded copy (slower, not broken).
 */
function rapierWasmAsFile(): Plugin {
  return {
    name: "rapier-wasm-as-file",
    enforce: "pre",
    transform(code, id) {
      if (!/@dimforge[\\/]rapier3d-compat[\\/]rapier\.mjs(\?.*)?$/.test(id)) return null;
      const embedded = /\b[\w$]+\.toByteArray\("AGFzbQ[A-Za-z0-9+/=]+"\)\.buffer/g;
      const found = code.match(embedded);
      if (found?.length !== 1) {
        this.warn("rapier-wasm-as-file: the embedded WebAssembly was not found; it stays inline");
        return null;
      }
      return {
        code: 'import __rapierWasm from "./rapier_wasm3d_bg.wasm?url";\n' + code.replace(embedded, "{module_or_path:fetch(__rapierWasm)}"),
        map: null,
      };
    },
    // In the build, the page asks for the .wasm at once, alongside the
    // scripts, rather than after they have run
    transformIndexHtml: {
      order: "post",
      handler(_html, ctx) {
        const wasm = Object.keys(ctx.bundle ?? {}).find((f) => /rapier_wasm3d_bg.*\.wasm$/.test(f));
        if (!wasm) return [];
        return [{ tag: "link", attrs: { rel: "preload", href: `./${wasm}`, as: "fetch", type: "application/wasm", crossorigin: "anonymous" }, injectTo: "head" }];
      },
    },
  };
}

export default defineConfig({
  // Relative asset URLs, so the build runs from any static host, including
  // a GitHub Pages project site under /<repo>/
  base: "./",
  plugins: [rapierWasmAsFile()],
  // Rapier is left out of the dev pre-bundle so the plugin above applies in
  // development too (the tests then load the engine the way players do)
  optimizeDeps: { exclude: ["@dimforge/rapier3d-compat"] },
  build: {
    // three.js alone is ~700 kB minified (~180 kB gzipped)
    chunkSizeWarningLimit: 750,
    rollupOptions: {
      output: {
        // The libraries apart from the game: a game update leaves them cached
        manualChunks(id) {
          if (/node_modules[\\/]three[\\/]/.test(id)) return "three";
          if (/node_modules[\\/]@dimforge[\\/]/.test(id)) return "physics";
          return undefined;
        },
      },
    },
  },
  server: {
    host: true,
  },
});
