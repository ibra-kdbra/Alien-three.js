// Test orchestrator: builds nothing, boots a Vite dev server on a free
// port, runs each smoke suite sequentially against it, and tears down.
// Usage: node tests/run.mjs [suite...]   (default: all smoke-*.mjs)
import { spawn } from "node:child_process";
import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const PORT = process.env.ASTRA_TEST_PORT ?? "5199";
const URL = `http://localhost:${PORT}/`;

const suites = process.argv.slice(2).length
  ? process.argv.slice(2)
  : readdirSync(here).filter((f) => f.startsWith("smoke-") && f.endsWith(".mjs")).sort();

const vite = spawn("npx", ["vite", "--port", PORT, "--strictPort"], {
  cwd: root,
  stdio: ["ignore", "pipe", "pipe"],
});
let viteLog = "";
vite.stdout.on("data", (d) => (viteLog += d));
vite.stderr.on("data", (d) => (viteLog += d));

async function waitForServer() {
  for (let i = 0; i < 60; i++) {
    try {
      const res = await fetch(URL, { signal: AbortSignal.timeout(2000) });
      if (res.ok) return;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  console.error(viteLog.slice(-2000));
  throw new Error(`Vite never came up on :${PORT}`);
}

function runSuite(file) {
  return new Promise((resolve) => {
    console.log(`\n=== ${file} ===`);
    const child = spawn(process.execPath, [join(here, file)], {
      stdio: "inherit",
      env: { ...process.env, ASTRA_URL: URL },
    });
    child.on("exit", (code) => resolve(code ?? 1));
  });
}

let failed = 0;
try {
  await waitForServer();
  for (const suite of suites) {
    const code = await runSuite(suite);
    if (code !== 0) {
      failed++;
      console.error(`FAILED: ${suite} (exit ${code})`);
    }
  }
} finally {
  vite.kill("SIGTERM");
}

console.log(failed ? `\n${failed} suite(s) FAILED` : "\nALL SUITES PASSED");
process.exit(failed ? 1 : 0);
