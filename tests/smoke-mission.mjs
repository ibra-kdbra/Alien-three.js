// Full win-path smoke: Act I cache → sequenced relay arenas (composition
// checked per wave) → Act III countdown → extraction liftoff → stats.
// Relay targets are read from live mission state, never hardcoded.
import { launch, waitFor, bootAndStart, reportErrors, sleep, log } from "./helpers.mjs";

const { browser, page, errors } = await launch();
await bootAndStart(page);
await waitFor(page, () => window.__astra.getMission().actIndex === 0, "act I");
log("ACT I started");

// Gating: a non-current relay must refuse activation. Find one that isn't
// the current objective and stand on it.
{
  const cur = (await page.evaluate(() => window.__astra.getMission())).currentBeaconIndex;
  const other = [0, 1, 2].find((i) => i !== cur);
  const pos = await page.evaluate((i) => window.__astra.getBeaconPos(i), other);
  await page.evaluate((p) => window.__astra.teleport(p.x, p.y, p.z), pos);
  await sleep(3000);
  const m = await page.evaluate(() => window.__astra.getMission());
  if (m.beaconsOnline !== 0) throw new Error(`GATING BROKEN: ${m.beaconsOnline}`);
  log("gating OK — out-of-order relay refused");
}

// Cache → arc cutter
await page.evaluate(() => window.__astra.teleport(0.14, 0.99, 0.04));
await waitFor(page, () => window.__astra.getMission().cacheFound, "cache");
log("cache recovered, cutter salvaged");
await waitFor(page, () => window.__astra.getMission().actIndex === 1, "act II");

// Relays in mission order; each boots an arena wave resolved via killWave.
// Wave composition escalates: expected spitter counts per leg.
const EXPECT_SPITTERS = [0, 1, 2];
for (let leg = 0; leg < 3; leg++) {
  const idx = (await page.evaluate(() => window.__astra.getMission())).currentBeaconIndex;
  const pos = await page.evaluate((i) => window.__astra.getBeaconPos(i), idx);
  await page.evaluate((p) => window.__astra.teleport(p.x, p.y, p.z), pos);

  const start = Date.now();
  // Budgets in sim seconds: SwiftShader can run the simulation several
  // times slower than real time, so wall-clock limits flake on slow hosts.
  const simStart = (await page.evaluate(() => window.__astra.getMission())).stats.time;
  const firedStart = (await page.evaluate(() => window.__astra.getCombat())).boltsFired;
  let sawSpitters = 0;
  let sawBoss = false;
  let sawBolt = false;
  let stages = 0; // the fight comes in stages: count the times it refilled
  let wasEmpty = true;
  let spittersSince = null; // sim time the spitters' stage came up
  for (;;) {
    const m = await page.evaluate(() => window.__astra.getMission());
    if (m.beaconsOnline >= leg + 1) break;
    const combat = await page.evaluate(() => window.__astra.getCombat());
    if (combat.alive > 0) {
      if (wasEmpty) stages++;
      wasEmpty = false;
      const spittersUp = combat.positions.filter((p) => p.kind === "spitter").length;
      if (spittersUp > 0 && spittersSince === null) spittersSince = m.stats.time;
      sawSpitters = Math.max(sawSpitters, spittersUp);
      if (combat.positions.some((p) => p.kind === "brute")) sawBoss = true;
      if (combat.boltsFired > firedStart) sawBolt = true;
      // On spitter legs, let a spitter fire before clearing the wave
      // (wind-up 0.8 s, first shot within ~3 s of surfacing)
      if (spittersUp > 0 && !sawBolt && m.stats.time - spittersSince < 30) {
        await sleep(400);
        continue;
      }
      await page.evaluate(() => window.__astra.killWave());
      wasEmpty = true;
    }
    if (Date.now() - start > 300000) throw new Error(`TIMEOUT relay ${leg + 1}`);
    await sleep(300);
  }
  if (sawSpitters < EXPECT_SPITTERS[leg])
    throw new Error(`leg ${leg + 1}: expected ${EXPECT_SPITTERS[leg]} spitters, saw ${sawSpitters}`);
  if (EXPECT_SPITTERS[leg] > 0 && !sawBolt)
    throw new Error(`leg ${leg + 1}: spitter never fired`);
  if (leg === 2 && !sawBoss) throw new Error("final relay: no brute guarded the node");
  const EXPECT_STAGES = [1, 2, 3];
  if (stages < EXPECT_STAGES[leg]) throw new Error(`leg ${leg + 1}: the fight came in ${stages} stage(s), expected ${EXPECT_STAGES[leg]}`);
  log(`relay ${leg + 1}/3 online (spitters=${sawSpitters}${sawBoss ? ", brute present" : ""}, ${stages} stages)`);
}

// The final relay must sit inside the Scar basin (story payoff): its
// surface radius is well below nominal planet radius.
{
  const m = await page.evaluate(() => window.__astra.getMission());
  void m;
  const pos = await page.evaluate(() => window.__astra.getPlayerState().position);
  const r = Math.hypot(pos.x, pos.y, pos.z);
  if (r > 197) throw new Error(`final relay not in the Scar: player radius ${r.toFixed(1)}`);
  log(`final relay is in the Scar (r=${r.toFixed(1)})`);
}

// Act III: countdown must tick
await waitFor(page, () => {
  const m = window.__astra.getMission();
  return m.actIndex === 2 && m.evacActive;
}, "act III");
// (The clock starts once the act card has been read)
await waitFor(page, () => !document.getElementById("act-card")?.classList.contains("visible"), "act III card read");
const e0 = (await page.evaluate(() => window.__astra.getMission())).evacRemaining;
await sleep(4000);
const e1 = (await page.evaluate(() => window.__astra.getMission())).evacRemaining;
if (!(e1 < e0)) throw new Error("evac timer stuck");
log(`ACT III — countdown ${e0.toFixed(1)} -> ${e1.toFixed(1)}`);

// Shelter: AURA can't lift off through the storm. The hatch seals, the
// call goes out, and the answer comes from inside the Scar.
await page.evaluate(() => window.__astra.killWave());
await page.evaluate(() => window.__astra.teleport(0.02, 1.0, 0.001));
await waitFor(page, () => window.__astra.getPlayerState().phase === "won", "won", 90000);
const y0 = await page.evaluate(() => window.__astra.getShipY());
await sleep(3000);
const y1 = await page.evaluate(() => window.__astra.getShipY());
if (Math.abs(y1 - y0) > 0.05) throw new Error(`the dropship lifted off (${y0} -> ${y1}); Chapter 1 ends sheltering`);
log("WON — hatch sealed, AURA rides out the storm on the pad");

// The debrief carries the beacon's reply and offers Chapter 2
await waitFor(page, () => !document.getElementById("btn-next").hidden && !document.getElementById("btn-next").disabled, "debrief", 60000);
const debrief = await page.evaluate(async () => ({
  tx: document.getElementById("win-tx-header").textContent,
  next: document.getElementById("btn-next").textContent,
  journal: (await window.__astra.getSave()).journal.map((l) => l.header),
}));
if (!debrief.tx.includes("MERIDIAN BEACON")) throw new Error(`debrief transmission missing: ${debrief.tx}`);
if (!debrief.journal.some((h) => h.includes("MERIDIAN BEACON"))) throw new Error("the beacon's reply is not in the journal");
log(`debrief: "${debrief.tx}" · ${debrief.next}`);

const final = await page.evaluate(() => window.__astra.getMission());
log(`stats: ${JSON.stringify(final.stats)}`);

// CONTINUE goes straight into Chapter 2
await Promise.all([page.waitForNavigation({ waitUntil: "domcontentloaded" }), page.click("#btn-next")]);
await waitFor(page, () => window.__astra?.getMission?.().chapterId === "rim-station", "chapter 2 world", 120000);
// The reload spent the click's pointer lock: the run waits behind "click to
// deploy", and the act opens once the player is back (not behind the overlay)
await waitFor(page, () => document.getElementById("deploy-overlay")?.classList.contains("visible"), "deploy overlay", 60000);
if ((await page.evaluate(() => window.__astra.getMission().actIndex)) !== -1)
  throw new Error("act I opened behind the deploy overlay");
await page.click("#deploy-overlay");
await waitFor(page, () => window.__astra.getMission().actIndex === 0, "chapter 2 act I", 120000);
log("CONTINUE → Chapter 2, deploy, Act I");

reportErrors(errors);
await browser.close();
console.log("SMOKE (mission) PASSED");
