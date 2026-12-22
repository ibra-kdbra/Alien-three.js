// Chapter 3 smoke: Into the Scar. Starts on the rim station; a long fall
// cracks the suit; mites jam the sonar and a pulse clears them; Renn's
// echoes are read by sonar, each replaying a ghost that shows the way
// down the sinkhole's ledges; a burrower shows its ripple, then erupts;
// Renn and Vasquez's beacon are found; the Warden runs its three phases
// (its shield holds while the pillars stand) and the debrief closes the
// chapter. Budgets are in sim seconds. ASTRA_SHOTS=<dir> keeps captures.
import { launch, waitFor, bootAndStart, reportErrors, sleep, log } from "./helpers.mjs";

const SHOTS = process.env.ASTRA_SHOTS;
const { browser, page, errors } = await launch();
await page.evaluateOnNewDocument(() => {
  if (sessionStorage.getItem("astra.test.seeded")) return;
  sessionStorage.setItem("astra.test.seeded", "1");
  localStorage.setItem(
    "astra.save",
    JSON.stringify({
      version: 1,
      current: "into-the-scar",
      checkpoint: null,
      chapters: {
        "lost-signal": { completed: true, wins: 1, bestTime: 600 },
        "rim-station": { completed: true, wins: 1, bestTime: 600 },
      },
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
  if (!kit.hasCutter || !kit.hasTether) throw new Error(`started without the earlier chapters' tools: ${JSON.stringify({ cutter: kit.hasCutter, tether: kit.hasTether })}`);
  log(`carried in: the cutter and the tether`);
}

const ev = (fn, arg) => page.evaluate(fn, arg);
const sim = async () => (await ev(() => window.__astra.getMission())).stats.time;
const keepAlive = () => ev(() => window.__astra.setOxygen(100));
const shot = async (name) => SHOTS && page.screenshot({ path: `${SHOTS}/${name}.png` });
const radius = (p) => Math.hypot(p.x, p.y, p.z);

/** A codex entry arrives once the lines that tell it have been heard. */
// (Runs in the page: the id comes in as its argument, not a closure)
const codexHas = async (id) => (await window.__astra.getSave()).codex.includes(id);

async function untilSim(check, label, simBudget, arg, alive = true) {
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
const onObjective = async (want) => window.__astra.getMission().objectiveId === want;
const goTo = (id) =>
  ev(async (k) => {
    const p = await window.__astra.sitePos(k);
    window.__astra.placeAt(p.x, p.y, p.z);
  }, id);
const ping = async () => {
  await page.keyboard.press("KeyF");
  await sleep(200);
};
const clearAll = async () => {
  try {
    await untilSim(
      async () => {
        await window.__astra.killWave();
        return (await window.__astra.getCombat()).alive === 0;
      },
      "cleared",
      6,
    );
  } catch (e) {
    const left = await ev(async () => (await window.__astra.getCombat()).positions.map((p) => `${p.kind}:${p.state}`));
    throw new Error(`${e.message} — still alive: ${left.join(", ")}`);
  }
};

await waitFor(page, () => window.__astra.getMission().actIndex === 0, "act I");
if ((await ev(() => window.__astra.getMission())).chapterId !== "into-the-scar") throw new Error("wrong chapter");
{
  const deck = radius(await ev(() => window.__astra.sitePos("station")));
  const me = radius((await ev(() => window.__astra.getPlayerState())).position);
  if (Math.abs(me - deck) > 2) throw new Error(`run did not start on the station deck (r ${me.toFixed(1)} vs ${deck.toFixed(1)})`);
}
log("Chapter 3 starts on the rim station deck");

// --- A long fall cracks the suit ---
{
  const at = await ev(async () => {
    const p = await window.__astra.sitePos("echo-1");
    const r = Math.hypot(p.x, p.y, p.z);
    const k = (r + 30) / r;
    return { x: p.x * k, y: p.y * k, z: p.z * k };
  });
  await keepAlive();
  await ev((p) => window.__astra.placeAt(p.x, p.y, p.z), at);
  const o2 = await untilSim(
    async () => {
      const s = window.__astra.getPlayerState();
      return s.oxygen < 92 ? s.oxygen : 0;
    },
    "hard landing",
    8,
    undefined,
    false,
  );
  log(`fell 30 m: suit O₂ 100 → ${Math.round(o2)}`);
}

// --- The rim; mites jam the sonar, a pulse clears them ---
await keepAlive();
await goTo("echo-1");
await untilSim(onObjective, "at the rim", 8, "echo-1");
await ev(() => window.__astra.spawnMites(5));
await untilSim(
  async () => {
    const pp = window.__astra.getPlayerState().position;
    return (await window.__astra.getCombat()).positions.some((p) => p.kind === "mite" && p.state === "hunt" && Math.hypot(p.x - pp.x, p.y - pp.y, p.z - pp.z) < 10);
  },
  "mites close",
  10,
);
const jams0 = await ev(() => window.__astra.scannerJams());
const beforePing = await ev(() => window.__astra.getPlayerState().position);
await ping();
await untilSim(async (j) => (await window.__astra.scannerJams()) > j, "sonar jammed", 4, jams0).catch(async (e) => {
  const why = await ev(async () => {
    const pp = window.__astra.getPlayerState().position;
    const mites = (await window.__astra.getCombat()).positions
      .filter((p) => p.kind === "mite")
      .map((p) => `${p.state}@${Math.hypot(p.x - pp.x, p.y - pp.y, p.z - pp.z).toFixed(1)}`);
    const open = [...document.querySelectorAll(".open, .visible")].map((el) => el.id).filter(Boolean);
    const st = window.__astra.getPlayerState();
    return { mites, pings: await window.__astra.scannerPings(), open, locked: !!document.pointerLockElement, player: st.position, r: st.radialDistance, grounded: st.grounded, v: st.velocity };
  });
  why.beforePing = beforePing;
  throw new Error(`${e.message}: ${JSON.stringify(why)}`);
});
if (await ev(async () => (await window.__astra.echoState("echo-1")).read)) throw new Error("a jammed ping read the crystal");
await shot("c3-mites");
await untilSim(
  async () => {
    const pp = window.__astra.getPlayerState().position;
    return (await window.__astra.getCombat()).positions.filter((p) => p.kind === "mite" && Math.hypot(p.x - pp.x, p.y - pp.y, p.z - pp.z) < 5).length >= 2;
  },
  "mites in pulse range",
  10,
);
// Counted around the pulse in one go: dying mites are gone half a second later
const { killed, hit } = await ev(async () => {
  const live = async () => (await window.__astra.getCombat()).positions.filter((p) => p.kind === "mite" && p.state !== "dying").length;
  const before = await live();
  const hit = await window.__astra.pulse();
  return { killed: before - (await live()), hit };
});
if (killed < 1) throw new Error(`the pulse killed no mites (${hit} hit)`);
log(`mites jammed the sonar; a pulse killed ${killed}`);
await clearAll();

// --- Renn's echoes, down the ledges ---
async function readEcho(id, next) {
  await goTo(id); // stand at the crystal
  for (let tries = 0; tries < 4; tries++) {
    await ping();
    const ok = await untilSim(async (k) => (await window.__astra.echoState(k)).read, `${id} read`, 4, id).catch(() => false);
    if (ok) break;
  }
  const st = await ev((k) => window.__astra.echoState(k), id);
  if (!st.read) {
    const why = await ev(async (k) => {
      const p = await window.__astra.sitePos(k);
      const me = window.__astra.getPlayerState().position;
      return {
        objective: window.__astra.getMission().objectiveId,
        metres: Math.hypot(p.x - me.x, p.y - me.y, p.z - me.z).toFixed(1),
        pings: await window.__astra.scannerPings(),
        jams: await window.__astra.scannerJams(),
      };
    }, id);
    throw new Error(`${id} never read: ${JSON.stringify(why)}`);
  }
  await untilSim(onObjective, `after ${id}`, 6, next);
  return st;
}
await sleep(3200); // the sonar's cooldown after the jam
const e1 = await readEcho("echo-1", "ledge-1");
if (e1.ghosts < 1) throw new Error("no ghost replayed at the first crystal");
await shot("c3-echo");
log("first echo read: Renn's ghost shows the way to the first ledge");

await goTo("ledge-1");
await untilSim(onObjective, "on ledge 1", 8, "echo-2");
await sleep(3200);
await readEcho("echo-2", "ledge-2");
await goTo("ledge-2");
await untilSim(onObjective, "on ledge 2", 8, "echo-3");
await sleep(3200);
await readEcho("echo-3", "forest");
log("down the ledges: three echoes read");

// --- Act II: the crystal forest; a burrower ---
// (An act waits for the lines still being told, then a moment's quiet)
await untilSim(async () => window.__astra.getMission().actIndex === 1, "act II", 35);
await ev(() => window.__astra.killKind("mite"));
await untilSim(
  async () => (await window.__astra.getCombat()).positions.some((p) => p.kind === "burrower" && p.state === "telegraph"),
  "a burrower's ripple quickens under the player",
  40,
);
await shot("c3-burrower-tell");
await untilSim(
  async () => (await window.__astra.getCombat()).positions.some((p) => p.kind === "burrower" && p.state === "exposed"),
  "the burrower erupts",
  6,
);
log("burrower: ripple, tell, eruption");
await clearAll();

await goTo("renn");
await untilSim(onObjective, "at Renn", 8, "renn");
await sleep(3200);
await readEcho("renn", "beacon");
await untilSim(codexHas, "Renn in the codex", 45, "renn");
await shot("c3-renn");
log("Renn found in the crystal; his last echo read");

await clearAll(); // the beacon's ambush (before the Warden: this would kill it too)
await goTo("beacon");
await untilSim(async () => window.__astra.getMission().actIndex === 2, "act III", 45);

// --- Act III: the Warden ---
// Risen: out of the ground (it is rarely still for long once it's up)
await untilSim(async () => {
  const w = window.__astra.warden();
  return w && w.state !== "burrow";
}, "the Warden rises", 20);
await shot("c3-warden");
// Phase 1: the crystal line. Kept at range it drives one through the ground
// at the player: stepped off during the crack's tell, it misses; stood on,
// it hits. (Each check acts in the same call it sees the line, so the step
// is made inside the tell, whatever the test's polling.)
{
  // Each try acts on one line and is judged on that line alone. A try the
  // fight spoils (a slam's knockback carrying the player off where they were
  // put) is retried on the next line; only a line that resolves with the
  // player where the test put them counts.
  const atRange = async (onLine) => {
    const v = await window.__astra.wardenVerbs();
    const w = window.__astra.warden();
    window.__lineTries ??= [];
    if (v.lineActive && v.lineNow && v.lineNow.t < 0.6 && window.__acted === undefined) {
      window.__acted = { lines: v.lines, hits: v.lineHits };
      if (onLine) await window.__astra.standOnCrystal(0.7);
      else await window.__astra.stepAside(3.5);
    } else if (!v.lineActive && window.__acted === undefined && w && w.state !== "crystal" && (v.dist < 8 || v.dist > 18)) {
      // Back out of its reach (it closes in and slams): the line is its ranged verb
      await window.__astra.standFromWarden(12);
    }
    if (window.__acted && !v.lineActive) {
      const hit = v.lineHits > window.__acted.hits;
      const placed = onLine ? v.lineLast?.on : !v.lineLast?.on;
      window.__lineTries.push({ hit, last: v.lineLast });
      window.__acted = undefined;
      // Where it was put, it must have been hit (on the line) or missed (off it)
      if (placed) return { ...v, hit, tries: window.__lineTries.length };
    }
    return null;
  };
  await ev(() => { window.__acted = undefined; window.__lineTries = []; });
  const dodged = await untilSim(atRange, "phase 1: a crystal line, stepped off", 40, false);
  if (dodged.hit) throw new Error(`the crystal line hit a player who stepped off it: ${JSON.stringify(dodged)}`);
  await ev(() => { window.__acted = undefined; window.__lineTries = []; });
  const taken = await untilSim(atRange, "phase 1: a crystal line, stood on", 40, true);
  if (!taken.hit) throw new Error(`the crystal line missed a player standing on it: ${JSON.stringify(taken)}`);
  log(`phase 1: crystal lines ${taken.lines}, stepped off one, took one (${JSON.stringify(taken.lineLast)}; tries ${dodged.tries}+${taken.tries})`);
}
await ev(() => window.__astra.hurtWarden(0.6));
await untilSim(async () => window.__astra.warden()?.shielded, "phase 2: shielded", 6);
await untilSim(
  async () => (await window.__astra.getCombat()).positions.filter((p) => p.kind === "pillar" && p.state !== "burrow").length >= 3,
  "three pillars up",
  10,
);
{
  const before = (await ev(() => window.__astra.warden())).hp;
  await ev(() => window.__astra.hurtWarden(0.4));
  const after = (await ev(() => window.__astra.warden())).hp;
  if (after < before - 0.01) throw new Error(`the shield let damage through (${before} → ${after})`);
}
await untilSim(async () => (await window.__astra.wardenVerbs()).quakes > 0, "phase 2: a shockwave", 8);
await shot("c3-pillars");
log("phase 2: pillars up, the shield holds, the ground shakes");
await ev(() => window.__astra.killKind("pillar"));
await untilSim(async () => !window.__astra.warden()?.shielded, "shield drops", 6);
await ev(() => window.__astra.hurtWarden(0.3));
await untilSim(async () => window.__astra.getMission().stormActive, "phase 3: the storm", 8);
await shot("c3-storm");
log("phase 3: the storm pours into the Scar");
// The inhale: it pulls the player in, and a pulse into it makes it choke
await untilSim(async () => (await window.__astra.wardenVerbs()).pulling, "phase 3: it breathes in", 12);
await ev(() => window.__astra.standFromWarden(8));
{
  const t0 = await sim();
  const d0 = (await ev(() => window.__astra.wardenVerbs())).dist;
  await untilSim(async (t) => (await window.__astra.getMission()).stats.time > t + 1, "a second of the pull", 3, t0);
  const v = await ev(() => window.__astra.wardenVerbs());
  if (!(v.dist < d0 - 0.5)) throw new Error(`the inhale did not pull (${d0} → ${v.dist} m, pulling ${v.pulling})`);
  // The next breath, answered at once (the measured one may be over)
  await untilSim(async () => (await window.__astra.wardenVerbs()).state === "inhale", "the next breath", 18);
  const state = await ev(() => window.__astra.pulseWarden());
  if (state !== "recover") throw new Error(`a pulse into the inhale did not choke it (${state})`);
  log(`phase 3: the inhale pulled ${(d0 - v.dist).toFixed(1)} m in a second; a pulse choked it`);
}
await ev(() => window.__astra.killKind("warden"));
await waitFor(page, () => window.__astra.getPlayerState().phase === "won", "chapter 3 won", 120000);
{
  const c = await ev(() => window.__astra.getCombat());
  if (c.positions.some((p) => p.kind === "stalker" && p.state !== "dying")) throw new Error("stalkers outlived the Warden's storm");
  const save = await ev(() => window.__astra.getSave());
  if (!save.codex.includes("warden")) throw new Error("Warden codex entry missing");
  if (!save.chapters["into-the-scar"]?.completed) throw new Error("Chapter 3 not recorded as won");
}
await waitFor(page, () => !document.getElementById("btn-replay").disabled, "debrief", 60000);
const debrief = await ev(() => ({
  title: document.getElementById("win-title").textContent,
  tx: document.getElementById("win-tx-header").textContent,
}));
if (debrief.title !== "THE WARDEN FALLS" || !debrief.tx.includes("VASQUEZ")) throw new Error(`debrief: ${JSON.stringify(debrief)}`);
await shot("c3-debrief");
log(`WON — ${debrief.title}; "${debrief.tx}"`);

reportErrors(errors);
await browser.close();
console.log("SMOKE (chapter 3) PASSED");
