// Loss + retry smoke: storm timeout kills the run → game-over screen (tip,
// resume point, buttons that wait a second) → RETRY auto-starts a run (no
// title) with the checkpoint restoring act progress, frozen behind "click to
// deploy" until the player clicks, which re-engages pointer lock.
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

// The death screen explains itself, and ignores input for a beat
const death = await page.evaluate(() => ({
  reason: document.getElementById("game-over-reason").textContent,
  tip: document.getElementById("go-tip").textContent,
  resume: document.getElementById("go-resume").textContent,
  retryDisabled: document.getElementById("btn-retry").disabled,
}));
if (!death.reason || !death.tip || !death.resume.includes("ACT III"))
  throw new Error(`death screen incomplete: ${JSON.stringify(death)}`);
log(`death screen: "${death.reason}" / resumes: ${death.resume}`);
await waitFor(page, () => !document.getElementById("btn-retry").disabled, "retry enabled", 10000);

// RETRY → reload → auto-start, no title
await Promise.all([
  page.waitForNavigation({ waitUntil: "domcontentloaded" }),
  page.click("#btn-retry"),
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

// Frozen behind "click to deploy" until the player is back
await waitFor(
  page,
  () => document.getElementById("deploy-overlay")?.classList.contains("visible"),
  "deploy overlay",
);
// The click deploys and re-engages pointer lock
await page.mouse.click(640, 360);
await sleep(1000);
if (!(await page.evaluate(() => document.pointerLockElement !== null)))
  throw new Error("pointer lock did not engage");
log("pointer lock re-engaged");

reportErrors(errors);
await browser.close();
console.log("SMOKE (restart) PASSED");
