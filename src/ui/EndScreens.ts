import { events } from "../utils/EventBus";
import { channelChip } from "../campaign/types";
import { inputManager } from "../managers/InputManager";
import { transmissions } from "../managers/TransmissionManager";
import { saves } from "../managers/SaveManager";
import { gameSettings } from "../core/GameSettings";
import { missionManager } from "../managers/MissionManager";
import { lossBreakdown, type O2Cause } from "../core/OxygenTelemetry";
import { retryFromCheckpoint, quitToTitle } from "./Navigation";

/**
 * The two ends of a run. Both hide the HUD and wait a beat before taking
 * input, so a player still holding fire can't skip past them.
 *
 *   death  what killed you, one tip for that cause, where the oxygen went
 *          in the last minute, and where a retry picks up
 *   win    a band over the lift-off, then the debrief with best time
 */

const $ = (id: string) => document.getElementById(id) as HTMLElement;
const INPUT_DELAY = 1000;

const REASON: Record<string, string> = {
  "OXYGEN DEPLETED": "Your oxygen ran out.",
  "SUIT BREACHED BY STORM-SPAWN": "The storm-spawn breathed your suit empty.",
  "CRUSHED BY THE SCAR'S GUARDIAN": "The Scar's guardian crushed you.",
  "THE STORM CLOSED IN": "The storm closed in before you reached the dropship.",
  "TAKEN BY A STALKER IN THE STORM": "A stalker found you in the storm.",
  "THE FALL CRACKED THE SUIT": "The fall cracked your suit.",
  "TAKEN FROM BELOW": "A burrower came up under you.",
  "THE WARDEN CRUSHED YOU": "The Warden crushed you.",
};

const CAUSE_NAME: Record<O2Cause, string> = {
  breathing: "breathing",
  sprint: "sprinting",
  vent: "gas vents",
  contact: "storm-spawn contact",
  bolt: "spitter bolts",
  slam: "the guardian's slam",
  stalker: "stalker strikes",
  fall: "hard landings",
  burrower: "burrowers",
  uplink: "",
};

function tipFor(reason: string, top: O2Cause | undefined): string {
  switch (reason) {
    case "THE STORM CLOSED IN":
      return "Sprint the open ground and use the jetpack over ridges. The dropship pad refills your O₂ the moment you reach it.";
    case "CRUSHED BY THE SCAR'S GUARDIAN":
      return "The guardian crouches before it slams. Back out of reach when it winds up, then cut into it.";
    case "THE FALL CRACKED THE SUIT":
      return inputManager.keyed("Falls past about 15 m crack the suit. Hold {jump} while falling: the jetpack brakes the drop. Go down ledge by ledge.");
    case "TAKEN FROM BELOW":
      return "A ripple in the ground means a burrower is under it. Keep moving when the ground shivers, then shoot it while it's up.";
    case "THE WARDEN CRUSHED YOU":
      return "Every Warden attack marks the ground first. Leave the red ring; break the crystal pillars to drop its shield.";
    case "TAKEN BY A STALKER IN THE STORM":
      return inputManager.keyed("Stalkers can't be seen while still. Listen for the clicks, then move; a sonar ping ({scanner}) or a pulse ({pulse}) shows them, and the station deck refills your suit.");
    case "SUIT BREACHED BY STORM-SPAWN":
      return "Storm-spawn drain your suit on contact. Fire in bursts, sidestep when one crouches to lunge, and move when a spitter flares magenta.";
  }
  if (top === "sprint") return "Sprinting burns oxygen four times faster. Walk when you can; sprint when you must.";
  if (top === "vent") return "Crusted yellow ground with gas rising off it is a vent. Walk around it, not through it.";
  if (top === "contact" || top === "bolt") return "Kills drop O₂ shards. Clear a wave and walk over what it leaves.";
  return "O₂ refills at relays that aren't online yet, at the dropship pad, and from shards dropped by kills.";
}

function mmss(seconds: number): string {
  const t = Math.round(seconds);
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`;
}

function row(label: string, value: string): string {
  return `<div class="row"><span>${label}</span><b>${value}</b></div>`;
}

class EndScreens {
  private gameOver = $("game-over-screen");
  private win = $("mission-complete-screen");
  private band = $("extraction-band");
  private shown: HTMLElement | null = null;

  constructor() {
    events.on("game:over", (reason) => window.setTimeout(() => this.showDeath(reason), 1500));
    events.on("mission:complete", () => this.showWin());

    $("btn-retry").addEventListener("click", () => retryFromCheckpoint());
    $("btn-title").addEventListener("click", () => quitToTitle());
    $("btn-replay").addEventListener("click", () => retryFromCheckpoint());
    $("btn-title-win").addEventListener("click", () => quitToTitle());
    $("btn-next").addEventListener("click", () => {
      const next = missionManager.result?.next;
      if (!next) return;
      saves.setCurrent(next.id); // another chapter is another world: reload into it
      retryFromCheckpoint();
    });

    window.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && this.shown) {
        const primary = this.shown.querySelector(".btn.primary") as HTMLButtonElement | null;
        if (primary && !primary.disabled) primary.click();
      }
    });
  }

  /** The screen on show, if any (the title uses this for gamepad A). */
  public get active(): HTMLElement | null {
    return this.shown;
  }

  private enableButtons(screen: HTMLElement) {
    window.setTimeout(() => {
      screen.querySelectorAll<HTMLButtonElement>(".end-actions .btn").forEach((b) => (b.disabled = false));
      (screen.querySelector(".btn.primary:not([hidden])") as HTMLElement | null)?.focus();
    }, INPUT_DELAY);
  }

  private showDeath(reason: string) {
    const chapter = missionManager.chapter;
    $("go-eyebrow").textContent = `CHAPTER ${chapter.number} · ${chapter.title}`;
    $("game-over-reason").textContent = REASON[reason] ?? reason;

    const breakdown =
      reason === "THE STORM CLOSED IN"
        ? []
        : lossBreakdown().filter((b) => b.share >= 0.05 && CAUSE_NAME[b.cause]);
    $("go-tip").textContent = tipFor(reason, breakdown[0]?.cause);
    $("go-breakdown").innerHTML = breakdown.length
      ? `<div class="row"><span>O₂ LOST IN THE LAST MINUTE</span><b></b></div>` +
        breakdown
          .slice(0, 3)
          .map((b) => row(CAUSE_NAME[b.cause], `${Math.round(b.share * 100)}%`))
          .join("")
      : "";

    const resume = missionManager.resumePoint();
    let resumeText = resume
      ? `Retry resumes at ${resume}, with a full suit.`
      : "Retry starts again from the landing pad.";
    // Dying twice at the same place: point at assist mode
    const key = `astra.deaths:${resume ?? "start"}`;
    let deaths = 1;
    try {
      deaths = Number(sessionStorage.getItem(key) ?? "0") + 1;
      sessionStorage.setItem(key, String(deaths));
    } catch {
      /* private browsing */
    }
    if (deaths >= 2 && !gameSettings.assist) {
      resumeText += " Assist mode (Pause → Settings → Gameplay) lowers every O₂ loss by 40%.";
    }
    $("go-resume").textContent = resumeText;

    this.gameOver.style.display = "flex";
    this.shown = this.gameOver;
    document.exitPointerLock?.();
    this.enableButtons(this.gameOver);
  }

  private showWin() {
    const band = missionManager.result?.band;
    if (band) {
      this.band.querySelector(".band-eyebrow")!.textContent = band.eyebrow;
      this.band.querySelector(".band-title")!.textContent = band.title;
    }
    window.setTimeout(() => this.band.classList.add("visible"), 1200);
    window.setTimeout(() => this.band.classList.remove("visible"), 5600);

    const reveal = () => {
      const r = missionManager.result;
      if (r) {
        $("win-eyebrow").textContent = r.last ? `ASTRA: LOST SIGNAL · THE END` : `CHAPTER ${r.chapterNumber} · ${r.chapterTitle} · COMPLETE`;
        const title = r.title ?? "SIGNAL RESTORED";
        $("win-title").textContent = title;
        $("win-title").dataset.text = title;
        $("win-headline").textContent = r.headline;
        const s = r.stats;
        // A run resumed at a checkpoint is timed from there: no best from it
        const newBest = r.fullRun && r.previousBest !== undefined && s.time < r.previousBest;
        const timeCell = r.fullRun
          ? mmss(s.time) +
            (newBest ? `<span class="best">NEW BEST</span>` : "") +
            (r.previousBest !== undefined && !newBest ? ` <span style="color:var(--text-3)">· best ${mmss(r.previousBest)}</span>` : "")
          : `${mmss(s.time)} <span style="color:var(--text-3)">· from the checkpoint</span>`;
        const missing = r.padsTotal - s.padsFound;
        $("win-stats").innerHTML = [
          row("MISSION TIME", timeCell),
          row("DISTANCE COVERED", `${Math.round(s.distance)} m`),
          row("STORM-SPAWN DOWN", String(s.kills)),
          row("O₂ RECOVERED", `${Math.round(s.o2Collected)}%`),
          row(
            "DATA PADS",
            `${s.padsFound}/${r.padsTotal}${missing > 0 ? ` <span style="color:var(--text-3)">· ${missing} still out there</span>` : ""}`,
          ),
        ].join("");
        $("win-epitaph").textContent = r.epitaph;
        const tx = r.transmission;
        $("win-transmission").hidden = !tx;
        if (tx) {
          $("win-tx-chip").textContent = channelChip(tx.channel);
          $("win-tx-header").textContent = tx.header;
          $("win-tx-body").textContent = tx.body;
          $("win-transmission").classList.toggle("radio", tx.channel === "radio");
        }
        // The story goes on: the next chapter is the main action
        const next = $("btn-next");
        next.hidden = !r.next;
        $("btn-replay").classList.toggle("primary", !r.next);
        $("btn-replay").classList.toggle("secondary", !!r.next);
        if (r.next) next.textContent = `CONTINUE · CHAPTER ${r.next.number}`;
      }

      const screen = this.win;
      screen.style.opacity = "0";
      screen.style.transition = "opacity 2.5s ease";
      screen.style.display = "flex";
      void screen.offsetHeight; // flush so the fade runs
      screen.style.opacity = "1";
      this.shown = screen;
      document.exitPointerLock?.();
      this.enableButtons(screen);
    };
    // The story's last line is read over the final shot before the debrief
    // covers it (capped, so a long queue can't hold the screen hostage)
    const since = performance.now();
    const waitForStory = () => {
      if (transmissions.pending > 0 && performance.now() - since < 30000) {
        window.setTimeout(waitForStory, 500);
        return;
      }
      transmissions.clear();
      reveal();
    };
    window.setTimeout(waitForStory, 6500);
  }
}

export const endScreens = new EndScreens();
