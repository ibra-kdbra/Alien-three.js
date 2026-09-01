// Loss + retry smoke: storm timeout kills the run → game-over screen →
// one-click retry auto-starts a fresh run (no start screen) with the
// checkpoint restoring act progress; pointer lock re-engages on click.
import { launch, waitFor, bootAndStart, reportErrors, sleep, log } from "./helpers.mjs";

const { browser, page, errors } = await launch();
await bootAndStart(page);

// Vignette element exists
if (!(await page.evaluate(() => !!document.getElementById("damage-vignette"))))
  throw new Error("damage vignette missing");

// Rush through cache and all relays (killWave through arena boots)
await page.evaluate(() => window.__astra.teleport(0.14, 0.99, 0.04));
await waitFor(page, () => window.__astra.getMission().cacheFound, "cache");
for (let leg = 0; leg < 3; leg++) {
  const idx = (await page.evaluate(() => window.__astra.getMission())).currentBeaconIndex;
  const pos = await page.evaluate((i) => window.__astra.getBeaconPos(i), idx);
  await page.evaluate((p) => window.__astra.teleport(p.x, p.y, p.z), pos);
  const t0 = Date.now();
  for (;;) {
    const m = await page.evaluate(() => window.__astra.getMission());
    if (m.beaconsOnline >= leg + 1) break;
    const c = await page.evaluate(() => window.__astra.getCombat());
    if (c.alive > 0) await page.evaluate(() => window.__astra.killWave());
    if (Date.now() - t0 > 150000) throw new Error(`TIMEOUT relay ${leg + 1}`);
    await sleep(400);
  }
}
await waitFor(page, () => window.__astra.getMission().actIndex === 2, "act III");

// Force the storm to close in
await page.evaluate(() => window.__astra.setEvacRemaining(4));
await waitFor(page, () => window.__astra.getPlayerState().phase === "gameover", "gameover", 180000);
log("storm death reached");
await waitFor(
  page,
  () => getComputedStyle(document.getElementById("game-over-screen")).display !== "none",
  "game-over screen",
);

// One-click retry → reload → auto-start, no start screen
await Promise.all([
  page.waitForNavigation({ waitUntil: "domcontentloaded" }),
  page.click("#game-over-screen"),
]);
await waitFor(page, () => window.__astra?.getPlayerState?.()?.phase === "playing", "auto-restart", 120000);
if (
  await page.evaluate(
    () => getComputedStyle(document.getElementById("start-screen")).display !== "none",
  )
)
  throw new Error("start screen visible after quick restart");
log("auto-restarted, no start screen");

// Checkpoint: dying in Act III must resume at the start of Act III —
// relays online, cutter in hand — not from scratch.
const m2 = await page.evaluate(() => window.__astra.getMission());
if (m2.beaconsOnline !== 3 || !m2.cacheFound)
  throw new Error(`checkpoint not restored: ${JSON.stringify(m2)}`);
log("act III checkpoint restored (relays online, cache found)");

// First click re-engages pointer lock
await page.mouse.click(640, 360);
await sleep(1000);
if (!(await page.evaluate(() => document.pointerLockElement !== null)))
  throw new Error("pointer lock did not engage");
log("pointer lock re-engaged");

reportErrors(errors);
await browser.close();
console.log("SMOKE (restart) PASSED");
