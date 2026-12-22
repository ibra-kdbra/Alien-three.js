// Chapter 2 smoke: The Rim Station, start to finish. The dropship stays
// shut outside an evacuation; the lander gives the tether, which drags a
// spitter off its feet and reels the player up the basalt shelf; the three
// machines boot (their waves come up the columns); the restored station
// refills the suit; the storm brings stalkers, which click before they
// strike and sink away when it passes; the debrief closes the chapter.
// Budgets are in sim seconds. Set ASTRA_SHOTS to a folder to keep captures.
import { launch, waitFor, bootAndStart, reportErrors, sleep, log } from "./helpers.mjs";

const SHOTS = process.env.ASTRA_SHOTS;
const { browser, page, errors } = await launch();

// Chapter 1 already won; the save points at Chapter 2 (first load only)
await page.evaluateOnNewDocument(() => {
  if (sessionStorage.getItem("astra.test.seeded")) return;
  sessionStorage.setItem("astra.test.seeded", "1");
  localStorage.setItem(
    "astra.save",
    JSON.stringify({
      version: 1,
      current: "rim-station",
      checkpoint: null,
      chapters: { "lost-signal": { completed: true, wins: 1, bestTime: 600 } },
      codex: [],
      hints: [],
      journal: [],
    }),
  );
});
await bootAndStart(page);
{
  // The tools the earlier chapters gave are in hand from the start
  const kit = await page.evaluate(() => window.__astra.getPlayerState());
  if (!kit.hasCutter) throw new Error(`started without the earlier chapters' tools: ${JSON.stringify({ cutter: kit.hasCutter, tether: kit.hasTether })}`);
  log(`carried in: the cutter`);
}

const ev = (fn, arg) => page.evaluate(fn, arg);
const sim = async () => (await ev(() => window.__astra.getMission())).stats.time;
const keepAlive = () => ev(() => window.__astra.setOxygen(100));
const shot = async (name) => SHOTS && page.screenshot({ path: `${SHOTS}/${name}.png` });

/** Poll `check` (in the page) until it holds or `simBudget` sim seconds pass. */
/** A codex entry arrives once the lines that tell it have been heard. */
// (Runs in the page: the id comes in as its argument, not a closure)
const codexHas = async (id) => (await window.__astra.getSave()).codex.includes(id);

async function untilSim(check, label, simBudget, arg, { alive = true } = {}) {
  const start = await sim();
  const wallStart = Date.now();
  for (;;) {
    const v = await ev(check, arg);
    if (v) return v;
    if ((await sim()) - start > simBudget) throw new Error(`TIMEOUT (sim ${simBudget}s): ${label}`);
    if (Date.now() - wallStart > 300000) throw new Error(`TIMEOUT (wall): ${label}`);
    if (alive) await keepAlive();
    await sleep(300);
  }
}
const objective = (id) => async (want) => window.__astra.getMission().objectiveId === want;

await waitFor(page, () => window.__astra.getMission().actIndex === 0, "act I");
const m0 = await ev(() => window.__astra.getMission());
if (m0.chapterId !== "rim-station") throw new Error(`wrong chapter: ${m0.chapterId}`);
log("Chapter 2, Act I");

// --- The dropship is shelter, not an exit: it must not end the chapter ---
await ev(() => window.__astra.teleport(0.02, 1.0, 0.001));
{
  const t0 = await sim();
  while ((await sim()) - t0 < 2) await sleep(200);
  const phase = (await ev(() => window.__astra.getPlayerState())).phase;
  if (phase !== "playing") throw new Error(`boarding the dropship ended Chapter 2 (${phase})`);
}
log("dropship stays shut outside an evacuation");

// --- The lander: the tether ---
await ev(() => window.__astra.standNear("lander", 3));
await untilSim(objective(), "lander found", 10, "station");
await untilSim(codexHas, "tether codex entry", 45, "tether");
await untilSim(codexHas, "lander codex entry", 45, "lander");
await shot("c2-lander");
log("lander found: tether recovered");

// The tether drags a creature to the player, stunned
await ev(() => window.__astra.spawnCreatures(1, 1, 14));
await untilSim(
  async () => (await window.__astra.getCombat()).positions.some((p) => p.kind === "spitter" && p.state !== "burrow"),
  "spitter surfaced",
  10,
);
{
  // 11 m out, on a bearing the hand can see: the ground rolls, and from a
  // spitter's firing distance a rise in between hides it (that is a real
  // miss, not the tether failing)
  const sight = () =>
    ev(async () => {
      const c = await window.__astra.getCombat();
      const p = window.__astra.getPlayerState().position;
      const s = c.positions.find((q) => q.kind === "spitter");
      const r = Math.hypot(s.x, s.y, s.z);
      const pr = Math.hypot(p.x, p.y, p.z);
      // The line the tether will fire along: to the core itself (a point
      // 0.85 m up passed over rises that the line to the core, 0.6 m up, hit)
      const core = window.__astra.creatureCore("spitter") ?? { x: s.x * (1 + 0.85 / r), y: s.y * (1 + 0.85 / r), z: s.z * (1 + 0.85 / r) };
      const hand = { x: p.x * (1 + 1.2 / pr), y: p.y * (1 + 1.2 / pr), z: p.z * (1 + 1.2 / pr) };
      return { core, d: Math.hypot(s.x - p.x, s.y - p.y, s.z - p.z), blocked: window.__astra.rayProbe(hand, core) };
    });
  let before = null;
  let caught = null;
  const tried = [];
  for (let k = 0; k < 8 && !before; k++) {
    await ev(() => window.__astra.placeAhead("spitter", 11));
    const t0 = await sim();
    while ((await sim()) - t0 < 0.15) await sleep(100);
    const s = await sight();
    tried.push({ d: +s.d.toFixed(1), blocked: s.blocked });
    // Far enough that the pull is a real one (a yank ends at about 2.5 m).
    // Under load the test's short wait can run seconds of game time, and
    // the spitter walks toward its firing distance meanwhile: not under 5.5
    if (!s.blocked && s.d > 5.5) {
      // Check the line and fire in one step: between two calls a spitter
      // heading for its perch can step behind a rise
      const r = await ev(() => window.__astra.tetherAtCreature("spitter", true));
      if (r !== "blocked") {
        before = s;
        caught = r;
        break;
      }
      tried.push({ fired: "blocked: it had moved behind a rise" });
    }
    await ev(() => window.__astra.addYaw(Math.PI / 4));
    const t1 = await sim();
    while ((await sim()) - t1 < 0.1) await sleep(100);
  }
  if (!before) throw new Error(`no clear line to the spitter on any bearing: ${JSON.stringify(tried)}`);
  if (caught !== "creature") {
    const blocker = await ev((c) => {
      const p = window.__astra.getPlayerState().position;
      const r = Math.hypot(p.x, p.y, p.z);
      const hand = { x: p.x * (1 + 1.2 / r), y: p.y * (1 + 1.2 / r), z: p.z * (1 + 1.2 / r) };
      return window.__astra.rayProbe(hand, c);
    }, before.core);
    const spitter = await ev(async () => (await window.__astra.getCombat()).positions.find((q) => q.kind === "spitter"));
    throw new Error(`tether at a spitter caught: ${caught} ${JSON.stringify({ d: before.d.toFixed(1), blocker, spitter })}`);
  }
  // Read at the moment the line lets go: the stun is short and the spitter
  // heads straight back for its perch
  const after = await untilSim(async () => (await window.__astra.tetherState()).lastYank, "yank finished", 3);
  if (after.distance > 4.5 || !after.stunned) throw new Error(`yank failed: ${before.d.toFixed(1)} m → ${JSON.stringify(after)}`);
  log(`tether yanked a spitter ${before.d.toFixed(1)} m → ${after.distance.toFixed(1)} m, stunned`);
}
await ev(() => window.__astra.killWave());
await untilSim(async () => (await window.__astra.getCombat()).alive === 0, "cleared", 5);

// --- The shelf: past the jetpack, up the tether ---
await ev(() => window.__astra.standNear("station", 24));
{
  const t0 = await sim();
  while ((await sim()) - t0 < 1) await sleep(200);
}
const deckR = await ev(async () => {
  const s = await window.__astra.sitePos("station");
  return Math.hypot(s.x, s.y, s.z);
});
const footR = await ev(() => {
  const p = window.__astra.getPlayerState().position;
  return Math.hypot(p.x, p.y, p.z);
});
if (deckR - footR < 18) throw new Error(`the shelf is only ${(deckR - footR).toFixed(1)} m high`);
const anchor = await ev(() => window.__astra.sitePos("station:anchor0"));
const caught = await ev((a) => window.__astra.tetherAt(a), anchor);
if (caught !== "anchor") throw new Error(`tether at the anchor caught: ${caught}`);
await shot("c2-tether");
await untilSim(objective(), "on the deck", 10, "generator").catch(async (e) => {
  const why = await ev(async () => {
    const p = window.__astra.getPlayerState().position;
    const st = await window.__astra.sitePos("station");
    return {
      r: Math.hypot(p.x, p.y, p.z).toFixed(1),
      deckR: Math.hypot(st.x, st.y, st.z).toFixed(1),
      fromStation: Math.hypot(p.x - st.x, p.y - st.y, p.z - st.z).toFixed(1),
      tether: await window.__astra.tetherState(),
    };
  });
  throw new Error(`${e.message}: ${JSON.stringify(why)}`);
});
const topR = await ev(() => {
  const p = window.__astra.getPlayerState().position;
  return Math.hypot(p.x, p.y, p.z);
});
log(`tethered up the shelf: ${(topR - footR).toFixed(1)} m climbed`);

// --- Act II: the machines ---
async function bootMachine(id, next) {
  await ev(async (k) => {
    const p = await window.__astra.sitePos(k);
    window.__astra.placeAt(p.x, p.y, p.z);
  }, id);
  await untilSim(async () => window.__astra.getMission().boot, `${id} booting`, 5);
  await untilSim(async () => (window.__astra.getMission().boot?.progress ?? 1) >= 1, `${id} booted`, 20, undefined);
  await ev(() => window.__astra.killWave());
  await untilSim(objective(), `${id} online`, 8, next);
}

await ev(async () => {
  const p = await window.__astra.sitePos("generator");
  window.__astra.placeAt(p.x, p.y, p.z);
});
await untilSim(async () => (await window.__astra.getCombat()).alive > 0, "generator wave", 6);
await shot("c2-generator-wave");
await bootMachine("generator", "scrubbers");
log("generator online (its wave came up the columns)");

await bootMachine("scrubbers", "lab");
{
  const m = await ev(() => window.__astra.getMission());
  if (!m.refuge) throw new Error("the station is not a refuge after the scrubbers");
  await ev(() => window.__astra.setOxygen(40));
  const t0 = await sim();
  while ((await sim()) - t0 < 1.5) await sleep(200);
  const o2 = (await ev(() => window.__astra.getPlayerState())).oxygen;
  if (!(o2 > 45)) throw new Error(`the station does not refill the suit (${o2})`);
  log(`scrubbers online: the deck refills the suit (40 → ${Math.round(o2)})`);
}

await bootMachine("lab", "storm");
await untilSim(codexHas, "Sol's research in the codex", 45, "immune");
log("Sol's lab open: the immune response");

// --- Act III: the storm and the stalkers ---
await untilSim(async () => window.__astra.getMission().stormActive, "storm", 10);
await ev(() => window.__astra.spawnStalkers(2));
await untilSim(
  async () => (await window.__astra.getCombat()).positions.some((p) => p.kind === "stalker" && p.state === "telegraph"),
  "a stalker clicks before it strikes",
  30,
);
await shot("c2-stalker");
log("stalker closed in and gave its tell");

await ev(() => window.__astra.setEvacRemaining(1));
await waitFor(page, () => window.__astra.getPlayerState().phase === "won", "chapter 2 won", 120000);
{
  const c = await ev(() => window.__astra.getCombat());
  const solid = c.positions.filter((p) => p.kind === "stalker" && p.state !== "dying");
  if (solid.length) throw new Error(`${solid.length} stalkers outlived the storm`);
  const save = await ev(() => window.__astra.getSave());
  if (!save.codex.includes("stalker")) throw new Error("stalker codex entry missing");
  if (!save.chapters["rim-station"]?.completed) throw new Error("Chapter 2 not recorded as won");
}
await waitFor(page, () => !document.getElementById("btn-replay").disabled, "debrief", 60000);
const debrief = await ev(() => ({
  tx: document.getElementById("win-tx-header").textContent,
  next: document.getElementById("btn-next").hidden ? null : document.getElementById("btn-next").textContent,
}));
if (!debrief.tx.includes("DOOR RECORD")) throw new Error(`debrief transmission: ${debrief.tx}`);
if (debrief.next !== "CONTINUE · CHAPTER 3") throw new Error(`debrief does not offer Chapter 3: ${debrief.next}`);
await shot("c2-debrief");
log(`WON — the storm passes; debrief "${debrief.tx}"`);

reportErrors(errors);
await browser.close();
console.log("SMOKE (chapter 2) PASSED");
