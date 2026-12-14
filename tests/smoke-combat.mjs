// Combat smoke (M2): the wave director keeps at most two skitters attacking
// and spreads the rest around the player; a badly hurt creature falls back;
// spitters move to a new perch after each shot; unaware creatures hear the
// cutter; the pulse stuns; the charged shot pierces; sonar fills the codex
// and the pause menu's journal shows it. Budgets are in sim seconds.
import { launch, waitFor, bootAndStart, reportErrors, sleep, log } from "./helpers.mjs";

const { browser, page, errors } = await launch();
await bootAndStart(page);

const sim = async () => (await page.evaluate(() => window.__astra.getMission())).stats.time;
const combat = () => page.evaluate(() => window.__astra.getCombat());
const keepAlive = () => page.evaluate(() => window.__astra.setOxygen(100));

/** Poll `check` (in the page) until it holds or `simBudget` sim seconds pass. */
async function untilSim(check, label, simBudget, arg) {
  const start = await sim();
  const wallStart = Date.now();
  for (;;) {
    const v = await page.evaluate(check, arg);
    if (v) return v;
    if ((await sim()) - start > simBudget) throw new Error(`TIMEOUT (sim ${simBudget}s): ${label}`);
    if (Date.now() - wallStart > 300000) throw new Error(`TIMEOUT (wall): ${label}`);
    await keepAlive();
    await sleep(300);
  }
}

// Into Act II with the cutter, away from any relay
await waitFor(page, () => window.__astra.getMission().actIndex === 0, "act I");
await page.evaluate(() => window.__astra.teleport(0.14, 0.99, 0.04));
await waitFor(page, () => window.__astra.getMission().cacheFound, "cache");
await waitFor(page, () => window.__astra.getMission().actIndex === 1, "act II");
log("cutter in hand, Act II");

// --- 1. Tokens and surround: six skitters, at most two attacking ---
await page.evaluate(() => window.__astra.spawnCreatures(6, 0));
await untilSim(
  async () => (await window.__astra.getCombat()).positions.filter((p) => p.state !== "burrow").length >= 6,
  "wave surfaced",
  10,
);
let maxAttacking = 0;
let maxTokens = 0;
{
  const start = await sim();
  while ((await sim()) - start < 8) {
    const d = await page.evaluate(() => window.__astra.getDirector());
    maxAttacking = Math.max(maxAttacking, d.attacking);
    maxTokens = Math.max(maxTokens, d.tokens);
    await keepAlive();
    await sleep(250);
  }
}
if (maxAttacking > 2 || maxTokens > 2) throw new Error(`too many attackers: ${maxAttacking} attacking, ${maxTokens} tokens`);
log(`attack tokens hold: at most ${maxAttacking} attacking, ${maxTokens} tokens`);

// The waiting skitters surround the player: no empty half of the circle.
// They change slots as tokens come and go, so sample for a few seconds and
// keep the best spread; a director that clumps them never gets under 170°.
{
  let best = Infinity;
  let count = 0;
  const start = await sim();
  while ((await sim()) - start < 3) {
    const c = await combat();
    const pp = (await page.evaluate(() => window.__astra.getPlayerState())).position;
    const gap = largestGap(c.positions, pp);
    if (gap !== null && gap < best) {
      best = gap;
      count = c.positions.filter(waiting).length;
    }
    await keepAlive();
    await sleep(250);
  }
  if (best === Infinity) {
    log("surround check skipped (fewer than 3 waiting)");
  } else {
    const deg = (best * 180) / Math.PI;
    if (deg > 170) throw new Error(`skitters clumped on one side: largest gap ${deg.toFixed(0)}°`);
    log(`surrounded: ${count} waiting skitters, largest gap ${deg.toFixed(0)}°`);
  }
}

// --- 2. Morale: a badly hurt skitter falls back ---
{
  // Picked and hit in one step (across two calls it could be mid-lunge by then)
  let state = null;
  for (let k = 0; k < 20 && state === null; k++) {
    state = await page.evaluate(() => window.__astra.woundHunter(70));
    if (state === null) await sleep(150);
  }
  if (state === null) throw new Error("no hunting skitter to wound");
  if (state !== "retreat") throw new Error(`wounded skitter did not fall back (${state})`);
  log("wounded skitter fell back");
}

// --- 3. Pulse: everything close is stunned ---
await untilSim(
  async () => {
    const pp = window.__astra.getPlayerState().position;
    return (await window.__astra.getCombat()).positions.some(
      (p) => Math.hypot(p.x - pp.x, p.y - pp.y, p.z - pp.z) < 5.5 && p.state !== "burrow",
    );
  },
  "a creature within pulse range",
  20,
);
{
  const stunned = await page.evaluate(() => window.__astra.pulse());
  const c = await combat();
  if (stunned < 1 || !c.positions.some((p) => p.state === "stunned"))
    throw new Error(`pulse stunned nothing (${stunned})`);
  log(`pulse stunned ${stunned}`);
}

// --- 4. Charged shot: pierces two in line ---
await page.evaluate(() => window.__astra.killWave());
await untilSim(async () => (await window.__astra.getCombat()).alive === 0, "wave cleared", 5);
await page.evaluate(() => window.__astra.spawnCreatures(2, 0, 30));
await untilSim(
  async () => (await window.__astra.getCombat()).positions.filter((p) => p.state !== "burrow").length >= 2,
  "pair surfaced",
  10,
);
{
  const { hits, heat } = await page.evaluate(() =>
    window.__astra.fireCharged([
      [0, 9],
      [1, 13],
    ]),
  );
  if (hits < 2) throw new Error(`charged shot hit ${hits}, expected both in line`);
  // Read in the same frame as the shot: the cutter vents 30 heat a second
  if (heat < 40) throw new Error(`charged shot cost no heat (${heat})`);
  log(`charged shot pierced ${hits}, heat ${Math.round(heat)}`);
}

// --- 4b. A beam into a spitter's flaring throat: double damage, the spit breaks ---
await page.evaluate(() => window.__astra.killWave());
await untilSim(async () => (await window.__astra.getCombat()).alive === 0, "cleared for the throat", 5);
await page.evaluate(() => window.__astra.spawnCreatures(1, 1, 30));
await untilSim(
  async () => (await window.__astra.getCombat()).positions.some((p) => p.kind === "spitter" && p.state !== "burrow"),
  "spitter surfaced",
  10,
);
{
  const r = await page.evaluate(() => window.__astra.coreShot(200));
  if (!r?.weak) throw new Error(`throat shot missed the flare (${JSON.stringify(r)})`);
  if (r.hp !== 200 - 68) throw new Error(`throat shot did ${200 - r.hp}, expected 68`);
  if (r.state !== "stunned") throw new Error(`the spit was not broken (state ${r.state})`);
  log(`beam in the flare: 68 damage, spit broken`);
}

// --- 4c. One attack budget: skitters and spitters together never pass it ---
await page.evaluate(() => window.__astra.killWave());
await untilSim(async () => (await window.__astra.getCombat()).alive === 0, "cleared for the budget", 5);
await page.evaluate(() => window.__astra.spawnCreatures(5, 2));
await untilSim(
  async () => (await window.__astra.getCombat()).positions.filter((p) => p.state !== "burrow").length >= 5,
  "mixed wave surfaced",
  10,
);
{
  let maxLoad = 0;
  const start = await sim();
  while ((await sim()) - start < 8) {
    const d = await page.evaluate(() => window.__astra.getDirector());
    maxLoad = Math.max(maxLoad, d.load);
    await keepAlive();
    await sleep(150);
  }
  if (maxLoad > 3) throw new Error(`attack budget broken: ${maxLoad} points at once`);
  log(`attack budget holds: at most ${maxLoad} of 3 points`);
}

// --- 4d. A roll through an attack vents the cutter and overcharges it ---
await page.evaluate(() => window.__astra.setHeat(80, true));
{
  // The roll and the read in one frame (the overcharge runs out in sim time)
  const c = await page.evaluate(() => {
    window.__astra.emit("player:evaded", { x: 0, y: 0, z: 0 });
    return window.__astra.cutter();
  });
  if (c.heat > 0 || c.overheated || !(c.overcharge > 1)) throw new Error(`evade did not overcharge: ${JSON.stringify(c)}`);
  log(`a perfect roll: heat ${c.heat}, overcharged ${c.overcharge.toFixed(1)} s`);
}

// --- 5. Spitters move to a new perch after a shot ---
await page.evaluate(() => window.__astra.killWave());
await untilSim(async () => (await window.__astra.getCombat()).alive === 0, "cleared", 5);
await page.evaluate(() => window.__astra.spawnCreatures(1, 1));
{
  const firedBefore = (await combat()).boltsFired;
  await untilSim(async (f) => (await window.__astra.getCombat()).boltsFired > f, "spitter fired", 30, firedBefore);
  const perch0 = (await combat()).positions.find((p) => p.kind === "spitter")?.perch;
  const pos0 = await page.evaluate(() => window.__astra.creaturePos(0));
  await untilSim(
    async (p0) => {
      const q = window.__astra.creaturePos(0);
      return q && Math.hypot(q.x - p0.x, q.y - p0.y, q.z - p0.z) > 2;
    },
    "spitter relocated",
    8,
    pos0,
  );
  const perch1 = (await combat()).positions.find((p) => p.kind === "spitter")?.perch;
  log(`spitter relocated after firing (perch ${perch0?.toFixed(2)} → ${perch1?.toFixed(2)})`);
}

// --- 6. Codex and journal: sonar reads the spitter ---
await page.keyboard.press("KeyF");
await untilSim(async () => (await window.__astra.getSave()).codex.includes("spitter"), "codex: spitter", 6);
const save = await page.evaluate(() => window.__astra.getSave());
if (!save.codex.includes("cutter")) throw new Error("codex missing the cutter (granted at the cache)");
if (!save.journal.some((l) => l.header.includes("SUPPLY CACHE")))
  throw new Error("journal missing the cache manifest");
await page.keyboard.press("KeyC");
await page.click("#tab-journal");
const journal = await page.evaluate(() => document.getElementById("journal").textContent);
if (!journal.includes("SPITTER") || !journal.includes("SUPPLY CACHE"))
  throw new Error("journal tab does not show the codex and transmissions");
await page.click("#btn-resume");
log(`codex ${save.codex.join(", ")}; journal shows them`);

// --- 7. Perception: out of sight, a creature hears the cutter ---
await page.evaluate(() => window.__astra.killWave());
await untilSim(async () => (await window.__astra.getCombat()).alive === 0, "cleared", 5);
await page.evaluate(() => window.__astra.spawnCreatures(1, 0, 28));
await untilSim(
  async () => (await window.__astra.getCombat()).positions.some((p) => p.state === "hunt"),
  "far skitter surfaced",
  10,
);
{
  // Waves scatter around their point, so set the distance exactly
  await page.evaluate(() => window.__astra.placeAhead(0, 28));
  for (const t0 = await sim(); (await sim()) - t0 < 0.5; ) await sleep(100); // let perception run
  const before = (await combat()).positions[0];
  if (before.engaged) throw new Error("a skitter 28 m away saw the player (sight is 24 m)");
  await page.evaluate(() => window.__astra.emit("player:fired"));
  await untilSim(async () => (await window.__astra.getCombat()).positions[0]?.engaged, "heard the cutter", 3);
  log("unaware at 28 m, engaged on hearing the cutter");
}

reportErrors(errors);
await browser.close();
console.log("SMOKE (combat) PASSED");

function norm(v) {
  const l = Math.hypot(...v);
  return v.map((x) => x / l);
}
function cross(a, b) {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}
function dot(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function waiting(p) {
  return p.kind === "skitter" && p.engaged && !p.token && p.state === "hunt";
}
/** Largest empty angle around the player among waiting skitters (null if < 3). */
function largestGap(positions, pp) {
  const n = norm([pp.x, pp.y, pp.z]);
  let t1 = Math.abs(n[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0];
  t1 = norm(cross(n, t1));
  const t2 = norm(cross(n, t1));
  const angles = positions
    .filter(waiting)
    .map((p) => {
      const v = [p.x - pp.x, p.y - pp.y, p.z - pp.z];
      return Math.atan2(dot(v, t2), dot(v, t1));
    })
    .sort((a, b) => a - b);
  if (angles.length < 3) return null;
  let maxGap = 0;
  for (let i = 0; i < angles.length; i++) {
    const next = i + 1 < angles.length ? angles[i + 1] : angles[0] + Math.PI * 2;
    maxGap = Math.max(maxGap, next - angles[i]);
  }
  return maxGap;
}
