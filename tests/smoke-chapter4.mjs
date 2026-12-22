// Chapter 4 smoke: The Breathing Heart and both endings. The run starts on
// the rim station; the Heart's gusts push the player across open ground
// but not in the lee of a boulder; the trail leads down into the Heart to
// Vasquez; the choice pauses the world until answered. BROADCAST holds on
// through the planet waking and ends "SIGNAL HOME"; then, from a checkpoint
// before the choice, SILENCE shuts the network down, the wind stops, and it
// ends "SILENCE". Both endings are kept in the save. Budgets are sim seconds.
import { launch, waitFor, bootAndStart, reportErrors, sleep, log } from "./helpers.mjs";

const SHOTS = process.env.ASTRA_SHOTS;
const { browser, page, errors } = await launch();
const DONE = {
  "lost-signal": { completed: true, wins: 1, bestTime: 600 },
  "rim-station": { completed: true, wins: 1, bestTime: 600 },
  "into-the-scar": { completed: true, wins: 1, bestTime: 600 },
};
await page.evaluateOnNewDocument((done) => {
  if (sessionStorage.getItem("astra.test.seeded")) return;
  sessionStorage.setItem("astra.test.seeded", "1");
  localStorage.setItem(
    "astra.save",
    JSON.stringify({ version: 1, current: "the-breathing-heart", checkpoint: null, chapters: done, codex: [], hints: [], journal: [] }),
  );
}, DONE);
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
async function untilSim(check, label, simBudget, arg) {
  const start = await sim();
  const wallStart = Date.now();
  for (;;) {
    const v = await ev(check, arg);
    if (v) return v;
    if ((await sim()) - start > simBudget) throw new Error(`TIMEOUT (sim ${simBudget}s): ${label}`);
    if (Date.now() - wallStart > 300000) throw new Error(`TIMEOUT (wall): ${label}`);
    await keepAlive();
    await sleep(300);
  }
}
const onObjective = async (want) => window.__astra.getMission().objectiveId === want;
const goTo = (id) =>
  ev(async (k) => {
    const p = await window.__astra.sitePos(k);
    window.__astra.placeAt(p.x, p.y, p.z);
  }, id);
const clearAll = async () => {
  await untilSim(async () => {
    await window.__astra.killWave();
    return (await window.__astra.getCombat()).alive === 0;
  }, "cleared", 6);
};
const waitSim = async (s) => {
  const t0 = await sim();
  while ((await sim()) - t0 < s) await sleep(150);
};

await waitFor(page, () => window.__astra.getMission().actIndex === 0, "act I");
if ((await ev(() => window.__astra.getMission())).chapterId !== "the-breathing-heart") throw new Error("wrong chapter");
log("Chapter 4 starts on the rim station");

// --- The storm as terrain: a gust pushes in the open, not in a boulder's lee ---
/** Stand `metres` from a windbreak on the side away from the Heart (its lee) or toward it. */
const standByRock = (lee) =>
  ev(async (side) => {
    window.__astra.setWindTime(0); // still air while moving into place
    const rock = await window.__astra.sitePos("break-1");
    const heart = await window.__astra.sitePos("vent");
    const up = Math.hypot(rock.x, rock.y, rock.z);
    const n = { x: rock.x / up, y: rock.y / up, z: rock.z / up };
    let a = { x: rock.x - heart.x, y: rock.y - heart.y, z: rock.z - heart.z };
    const d = a.x * n.x + a.y * n.y + a.z * n.z;
    a = { x: a.x - n.x * d, y: a.y - n.y * d, z: a.z - n.z * d };
    const l = Math.hypot(a.x, a.y, a.z);
    const k = (side ? 4.2 : 9) / l;
    const p = { x: rock.x + a.x * k, y: rock.y + a.y * k, z: rock.z + a.z * k };
    window.__astra.teleport(p.x, p.y, p.z); // onto the ground there
  }, lee);
const drift = async () => {
  // Into a gust, from the wind's own timing: at time 0 the gust is a lull and
  // a rise away (a fixed time broke when the cycle was retuned)
  await ev(() => window.__astra.setWindTime(0));
  await waitSim(0.05);
  const toGust = (await ev(() => window.__astra.windState())).toGust;
  await ev((t) => window.__astra.setWindTime(t), toGust + 0.5);
  await waitSim(0.3);
  const a = (await ev(() => window.__astra.getPlayerState())).position;
  await waitSim(1.2);
  const b = (await ev(() => window.__astra.getPlayerState())).position;
  const phase = (await ev(() => window.__astra.windState())).phase;
  return { m: Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z), phase };
};
await standByRock(false);
await waitSim(0.6);
const open = await drift();
await standByRock(true);
await waitSim(0.6);
const lee = await drift();
if (open.phase !== "gust") throw new Error(`no gust (${open.phase})`);
if (!(open.m > 2)) throw new Error(`a gust barely moved the player in the open (${open.m.toFixed(2)} m)`);
if (!(lee.m < open.m * 0.45)) throw new Error(`the boulder's lee gave no shelter (${lee.m.toFixed(2)} vs ${open.m.toFixed(2)} m)`);
await shot("c4-gust");
log(`gust: pushed ${open.m.toFixed(1)} m in the open, ${lee.m.toFixed(1)} m in the lee`);
await ev(() => window.__astra.setWindTime(0));

// --- The trail and the descent ---
for (const [site, next] of [
  ["trail-1", "trail-2"],
  ["trail-2", "hledge-1"],
  ["hledge-1", "hledge-2"],
  ["hledge-2", "vasquez"],
]) {
  await goTo(site);
  await untilSim(onObjective, `${site} reached`, 12, next);
}
log("trail followed and the Heart descended");
await goTo("vasquez");
// Her three lines first: the choice (and her codex entries) wait for them
await untilSim(onObjective, "found Vasquez", 70, "choice");
await clearAll();
{
  const save = await ev(() => window.__astra.getSave());
  if (!save.codex.includes("truth") || !save.codex.includes("vasquez")) throw new Error("Vasquez's truth not in the codex");
}
await shot("c4-vasquez");
log("Vasquez found: the truth about the network");

// --- The choice: the world waits ---
await goTo("uplink");
// The choice waits until she has said why
await untilSim(async () => window.__astra.choiceOpen(), "the choice opens", 70);
{
  const t0 = await sim();
  await sleep(1500);
  if ((await sim()) - t0 > 0.05) throw new Error("the world kept running behind the choice");
}
await shot("c4-choice");
log("the choice is on screen and the world waits");
await ev(() => window.__astra.choose("broadcast"));
await untilSim(onObjective, "broadcast branch", 6, "broadcast-hold");
await untilSim(async () => window.__astra.getMission().stormActive, "the planet wakes", 6);
log("BROADCAST: the planet wakes");
// What she said in the Scar: it grows another, out of the vent (skip
// ahead on the hold's clock to just past the point it rises)
await ev(() => window.__astra.setEvacRemaining(45));
await untilSim(async () => !!window.__astra.warden(), "the Heart grows another Warden", 6);
log("a second Warden rises from the vent");
{
  const net = await ev(async () => (await import("/src/core/Network.ts")).network);
  if (net.mode !== "waking") throw new Error(`the network isn't waking in the broadcast: ${JSON.stringify(net)}`);
}
await ev(() => window.__astra.setEvacRemaining(1));
await waitFor(page, () => window.__astra.getPlayerState().phase === "won", "broadcast won", 120000).catch(async (e) => {
  const st = await ev(() => {
    const m = window.__astra.getMission();
    const p = window.__astra.getPlayerState();
    const open = [...document.querySelectorAll(".open, .visible")].map((el) => el.id).filter(Boolean);
    return { phase: p.phase, o2: p.oxygen, objective: m.objectiveId, evac: m.evacRemaining, storm: m.stormActive, sim: m.stats.time, open, locked: !!document.pointerLockElement };
  });
  throw new Error(`${e.message}: ${JSON.stringify(st)}`);
});
await waitFor(page, () => !document.getElementById("btn-replay").disabled, "debrief", 60000);
{
  const d = await ev(() => ({
    title: document.getElementById("win-title").textContent,
    tx: document.getElementById("win-tx-body").textContent,
    next: document.getElementById("btn-next").hidden,
  }));
  if (d.title !== "SIGNAL HOME" || !d.tx.includes("Commander last") || !d.next) throw new Error(`broadcast debrief: ${JSON.stringify(d)}`);
  const rec = (await ev(() => window.__astra.getSave())).chapters["the-breathing-heart"];
  if (!rec?.endings?.includes("broadcast")) throw new Error("broadcast ending not recorded");
  const w = await ev(() => window.__astra.warden());
  if (w && w.state !== "dying") throw new Error("the hold ended with the Warden still standing");
}
await shot("c4-broadcast");
log("WON — SIGNAL HOME (Vasquez logs the crew: commander last)");

// --- SILENCE, from a checkpoint just before the choice ---
await ev(() => {
  const save = JSON.parse(localStorage.getItem("astra.save"));
  save.current = "the-breathing-heart";
  save.checkpoint = {
    chapter: "the-breathing-heart",
    status: { "trail-1": "done", "trail-2": "done", "hledge-1": "done", "hledge-2": "done", vasquez: "done" },
  };
  localStorage.setItem("astra.save", JSON.stringify(save));
});
await page.reload({ waitUntil: "domcontentloaded" });
await waitFor(page, () => window.__astra?.getPlayerState?.() && document.getElementById("btn-continue"), "title with CONTINUE");
await page.click("#btn-continue");
await waitFor(page, () => window.__astra.getPlayerState().phase === "playing", "playing");
await page.evaluate(() => window.__astra.skipIntro());
await untilSim(onObjective, "restored at the choice", 15, "choice");
await goTo("uplink");
await untilSim(async () => window.__astra.choiceOpen(), "the choice opens again", 30);
await ev(() => window.__astra.choose("silence"));
await untilSim(onObjective, "silence branch", 6, "silence-shutdown");
await goTo("uplink");
await untilSim(onObjective, "the network goes dark", 25, "silence-rest");
if (!(await ev(() => window.__astra.windState())).calm) throw new Error("the wind kept breathing after the network went dark");
{
  const net = await ev(async () => (await import("/src/core/Network.ts")).network);
  if (net.mode !== "dark" || net.lit !== 0) throw new Error(`relays still lit after the shutdown: ${JSON.stringify(net)}`);
}
log("SILENCE: the network is dark, the wind drops");
await untilSim(async () => window.__astra.seated("vasquez"), "Vasquez sits down", 6);
log("Vasquez sits");
await goTo("vasquez");
await waitFor(page, () => window.__astra.getPlayerState().phase === "won", "silence won", 120000);
await waitFor(page, () => !document.getElementById("btn-replay").disabled, "debrief", 60000);
{
  const title = await ev(() => document.getElementById("win-title").textContent);
  if (title !== "SILENCE") throw new Error(`silence debrief: ${title}`);
  const rec = (await ev(() => window.__astra.getSave())).chapters["the-breathing-heart"];
  if (!rec?.endings?.includes("silence") || !rec.endings.includes("broadcast"))
    throw new Error(`both endings should be kept: ${JSON.stringify(rec?.endings)}`);
}
await shot("c4-silence");
log("WON — SILENCE; the save keeps both endings");

reportErrors(errors);
await browser.close();
console.log("SMOKE (chapter 4) PASSED");
