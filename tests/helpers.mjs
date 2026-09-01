import puppeteer from "puppeteer-core";
import { execSync } from "node:child_process";

/**
 * Shared harness for the headless smoke tests.
 *
 * SwiftShader renders at ~1-5 fps, which dilates sim time 3-10x — every
 * check polls until a condition holds instead of sleeping fixed durations.
 */

export const BASE_URL = process.env.ASTRA_URL ?? "http://localhost:5199/";

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function log(msg) {
  console.log(`[${new Date().toISOString().slice(11, 19)}] ${msg}`);
}

function chromePath() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  for (const bin of ["google-chrome-stable", "google-chrome", "chromium-browser", "chromium"]) {
    try {
      return execSync(`command -v ${bin}`, { shell: "/bin/bash" }).toString().trim();
    } catch {
      /* try next */
    }
  }
  throw new Error("No Chrome found — set CHROME_PATH");
}

export async function launch() {
  const browser = await puppeteer.launch({
    executablePath: chromePath(),
    headless: "new",
    args: [
      "--no-sandbox",
      "--enable-unsafe-swiftshader",
      "--use-angle=swiftshader",
      "--window-size=1280,720",
    ],
    defaultViewport: { width: 1280, height: 720 },
  });
  const page = await browser.newPage();
  const errors = [];
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  page.on("pageerror", (e) => errors.push(String(e)));
  return { browser, page, errors };
}

export async function waitFor(page, fn, label, timeoutMs = 120000) {
  const start = Date.now();
  for (;;) {
    const val = await page.evaluate(fn);
    if (val) return val;
    if (Date.now() - start > timeoutMs) throw new Error(`TIMEOUT: ${label}`);
    await sleep(300);
  }
}

/** Boot the game to the playing state (clicks through the start screen). */
export async function bootAndStart(page) {
  await page.goto(BASE_URL, { waitUntil: "domcontentloaded" });
  await waitFor(page, () => window.__astra?.getPlayerState?.(), "boot");
  await page.click("#start-screen");
  await waitFor(page, () => window.__astra.getPlayerState().phase === "playing", "playing");
  await page.evaluate(() => window.__astra.skipIntro());
}

export function reportErrors(errors) {
  if (errors.length) {
    console.log("CONSOLE ERRORS:");
    errors.slice(0, 10).forEach((e) => console.log("  " + e));
    process.exit(1);
  }
  console.log("No console errors.");
}
