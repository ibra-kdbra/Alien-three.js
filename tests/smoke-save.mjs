// Save smoke: progress survives a normal reload (not just the one-click
// retry), CONTINUE resumes it, NEW RUN wipes it, a won chapter appears in
// the chapter list, a damaged save can't stop the game booting, and the
// old sessionStorage checkpoint is carried over. Also checks the radio
// channel of the transmission panel.
import { launch, waitFor, bootAndStart, reportErrors, log, BASE_URL } from "./helpers.mjs";

const { browser, page, errors } = await launch();

const visible = (sel) =>
  page.evaluate((s) => {
    const el = document.querySelector(s);
    return !!el && getComputedStyle(el).display !== "none";
  }, sel);

/** Load the page and wait for the game to boot, without starting a run. */
async function reloadToTitle() {
  await page.goto(BASE_URL, { waitUntil: "domcontentloaded" });
  await waitFor(page, () => window.__astra?.getPlayerState?.(), "boot");
}

// --- A fresh profile: no save, the classic prompt ---
await bootAndStart(page);
if (await visible("#btn-continue")) throw new Error("CONTINUE shown without a save");
log("fresh start: no CONTINUE");

// --- Progress is written after each objective ---
await waitFor(page, () => window.__astra.getMission().actIndex === 0, "act I");
await page.evaluate(() => window.__astra.teleport(0.14, 0.99, 0.04));
await waitFor(page, () => window.__astra.getMission().cacheFound, "cache");
const save1 = await page.evaluate(() => window.__astra.getSave());
if (save1.version !== 1 || save1.checkpoint?.status?.cache !== "done")
  throw new Error(`checkpoint not saved: ${JSON.stringify(save1)}`);
log("checkpoint saved after the cache");

// --- Radio channel styling ---
await page.evaluate(() =>
  window.__astra.playTransmission({ header: "TEST", body: "live", channel: "radio" }),
);
await waitFor(
  page,
  () => {
    const tx = document.getElementById("transmission");
    return tx.classList.contains("visible") && tx.classList.contains("radio") &&
      document.querySelector("#transmission .tx-header").textContent === "TEST";
  },
  "radio transmission",
  60000,
);
log("radio transmission shown on the radio channel");

// --- A normal reload offers CONTINUE, and CONTINUE resumes ---
await reloadToTitle();
if (!(await visible("#btn-continue"))) throw new Error("CONTINUE missing after reload");
const where = await page.evaluate(() => document.querySelector(".start-progress").textContent);
if (!where.includes("ACT II")) throw new Error(`progress label wrong: ${where}`);
log(`title offers CONTINUE (${where})`);

// A stray click on the background must not wipe the save
await page.mouse.click(40, 40);
await new Promise((r) => setTimeout(r, 800));
if ((await page.evaluate(() => window.__astra.getPlayerState().phase)) !== "boot")
  throw new Error("background click started a run despite a saved one");

await page.click("#btn-continue");
await waitFor(page, () => window.__astra.getPlayerState().phase === "playing", "playing");
await page.evaluate(() => window.__astra.skipIntro());
await waitFor(page, () => window.__astra.getMission().actIndex === 1, "resumed act II", 120000);
const resumed = await page.evaluate(async () => ({
  m: window.__astra.getMission(),
  cutter: (await window.__astra.getCombat()).weapon.hasCutter,
}));
if (!resumed.m.cacheFound || !resumed.cutter)
  throw new Error(`resume incomplete: ${JSON.stringify(resumed)}`);
log("CONTINUE resumed Act II with the cutter");

// --- NEW RUN asks first, then wipes the checkpoint ---
await reloadToTitle();
await page.click("#btn-new-run");
if ((await page.evaluate(() => window.__astra.getPlayerState().phase)) !== "boot")
  throw new Error("NEW RUN started without confirming");
await page.click("#btn-new-run-confirm");
await waitFor(page, () => window.__astra.getMission().actIndex === 0, "new run act I", 120000);
const fresh = await page.evaluate(async () => ({
  m: window.__astra.getMission(),
  save: await window.__astra.getSave(),
}));
if (fresh.m.cacheFound || fresh.save.checkpoint)
  throw new Error(`NEW RUN kept progress: ${JSON.stringify(fresh)}`);
log("NEW RUN started from Act I and cleared the checkpoint");

// --- A won chapter shows in the chapter list ---
await page.evaluate(() =>
  localStorage.setItem(
    "astra.save",
    JSON.stringify({
      version: 1,
      current: "lost-signal",
      checkpoint: null,
      chapters: { "lost-signal": { completed: true, wins: 1, bestTime: 754 } },
      codex: [],
    }),
  ),
);
await reloadToTitle();
const row = await page.evaluate(() => document.querySelector(".chapter-row")?.textContent ?? "");
if (!row.includes("LOST SIGNAL") || !row.includes("BEST 12:34"))
  throw new Error(`chapter list wrong: "${row}"`);
log(`chapter list: ${row.replace(/\s+/g, " ").trim()}`);

// --- A damaged save can't stop the game ---
await page.evaluate(() => localStorage.setItem("astra.save", "{not json"));
await reloadToTitle();
if (await visible("#btn-continue")) throw new Error("CONTINUE offered for a corrupt save");
log("corrupt save ignored, game boots");

// --- The old sessionStorage checkpoint is carried over ---
await page.evaluate(() => {
  localStorage.removeItem("astra.save");
  sessionStorage.setItem("astra.checkpoint", JSON.stringify({ cacheFound: true, beaconsOnline: 1 }));
});
await reloadToTitle();
const migrated = await page.evaluate(() => window.__astra.getSave());
const st = migrated.checkpoint?.status ?? {};
if (st.cache !== "done" || st["relay-1"] !== "done" || st["relay-2"])
  throw new Error(`migration wrong: ${JSON.stringify(migrated)}`);
if (!(await visible("#btn-continue"))) throw new Error("CONTINUE missing after migration");
log("old checkpoint migrated (cache + relay 1)");

reportErrors(errors);
await browser.close();
console.log("SMOKE (save) PASSED");
