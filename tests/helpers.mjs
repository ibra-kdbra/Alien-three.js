import fs from "node:fs";
import path from "node:path";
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
  if (process.env.ASTRA_CAPTURE) await capture(page, process.env.ASTRA_CAPTURE);
  return { browser, page, errors };
}

/**
 * ASTRA_CAPTURE=<dir>: a record of the run as a player meets it. Whenever
 * the objective, a transmission, a hint, a caption, the act card, a choice
 * or an end screen changes, its text goes to <dir>/story.log and, a moment
 * later (once it is drawn), a screenshot to <dir>/NNN-<what>.png.
 */
async function capture(page, dir) {
  fs.mkdirSync(dir, { recursive: true });
  const story = path.join(dir, "story.log");
  fs.writeFileSync(story, "");
  let n = 0;
  let pending = null;
  await page.exposeFunction("__astraCapture", (what, text) => {
    fs.appendFileSync(story, `${new Date().toISOString().slice(11, 19)} [${what}] ${text}\n`);
    clearTimeout(pending);
    const name = `${String(++n).padStart(3, "0")}-${what}`;
    pending = setTimeout(() => page.screenshot({ path: path.join(dir, `${name}.png`) }).catch(() => {}), 700);
  });
  await page.evaluateOnNewDocument(() => {
    const WATCH = ["obj-text", "transmission", "hud-hint", "captions", "act-card", "choice", "game-over-screen", "mission-complete-screen", "prompt", "deploy-overlay"];
    const last = {};
    // (Not offsetParent: it is null for every fixed panel)
    const visible = (el) => {
      if (!el || !el.getClientRects().length) return false;
      const s = getComputedStyle(el);
      return s.display !== "none" && s.visibility !== "hidden" && +s.opacity > 0.05;
    };
    setInterval(() => {
      for (const id of WATCH) {
        const el = document.getElementById(id);
        const text = visible(el) ? el.innerText.replace(/\s+/g, " ").trim() : "";
        if (text && text !== last[id]) window.__astraCapture?.(id, text);
        last[id] = text;
      }
    }, 250);
  });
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

/** Boot the game to the playing state (presses BEGIN on the title). */
export async function bootAndStart(page) {
  await page.goto(BASE_URL, { waitUntil: "domcontentloaded" });
  await waitFor(page, () => window.__astra?.getPlayerState?.(), "boot");
  await page.click("#btn-begin");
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
