import { audioManager } from "./AudioManager";
import { events } from "../utils/EventBus";
import { channelChip, type TransmissionLine } from "../campaign/types";
import { saves } from "./SaveManager";

/**
 * The transmission panel: story text at the bottom of the screen. Lines are
 * queued so they never overwrite each other, each holds long enough to read
 * (a bar along the bottom shows how long is left), and the header says how
 * many more are waiting. Nothing here takes control away from the player.
 *
 * Its clock stops when the game pauses, and an act card can interrupt it:
 * the line steps aside for the card and comes back with its time intact,
 * so no story is lost behind a menu or a title.
 *
 * Two channels, styled apart so the player always knows which is which:
 *   log    a recording: MERIDIAN logs, data pads, manifests (amber, ▶ REC)
 *   radio  a live voice on the suit radio (cyan, ● LIVE)
 *
 * A recording waits out a fight: one on screen when a fight starts steps
 * back into the queue with the time it had left, and none starts until the
 * fight is over. The panel sits low in the middle, where the creatures come
 * from, and nobody reads a diary with a skitter on their visor. Live radio
 * still plays: it is usually about the fight.
 */
class TransmissionManager {
  private panel: HTMLElement;
  private chip: HTMLElement;
  private header: HTMLElement;
  private count: HTMLElement;
  private body: HTMLElement;
  private progress: HTMLElement;
  private queue: TransmissionLine[] = [];
  private showing = false;
  /** The line on screen (null in the gap after one finishes). */
  private current: TransmissionLine | null = null;
  /** Recordings set aside by a fight: their read time and what was left. */
  private setAside = new WeakMap<TransmissionLine, { total: number; remaining: number }>();
  private fighting = false;

  /** Read time of the line on screen, and how much of it is left. */
  private total = 0;
  private remaining = 0;
  private runningSince = 0;
  private hideTimer: number | undefined;
  private nextTimer: number | undefined;

  /** Reasons the clock is stopped ("pause", "card"). */
  private frozen = new Set<string>();
  private cardTimer: number | undefined;

  constructor() {
    this.panel = document.createElement("div");
    this.panel.id = "transmission";
    const head = document.createElement("div");
    head.className = "tx-head";
    this.chip = document.createElement("span");
    this.chip.className = "tx-chip";
    this.header = document.createElement("span");
    this.header.className = "tx-header";
    this.count = document.createElement("span");
    this.count.className = "tx-count";
    head.append(this.chip, this.header, this.count);
    this.body = document.createElement("div");
    this.body.className = "tx-body";
    this.progress = document.createElement("div");
    this.progress.className = "tx-progress";
    this.panel.append(head, this.body, this.progress);
    document.body.appendChild(this.panel);

    events.on("pause:changed", (paused) => (paused ? this.freeze("pause") : this.thaw("pause")));
    events.on("fight:changed", (on) => this.setFighting(on));
    events.on("game:start", () => (this.closing = false));
  }

  /** The chapter is over: what is left plays now, fight or no fight. */
  private closing = false;
  public closeChapter() {
    this.closing = true;
    this.setFighting(false);
  }

  /** A fight started or ended: recordings step aside, then come back. */
  private setFighting(on: boolean) {
    this.fighting = on && !this.closing;
    on = this.fighting;
    if (!on) {
      this.pump();
      return;
    }
    const line = this.current;
    if (!line || line.channel === "radio") return;
    // Mid-read: back to the front of the queue with the time it had left
    const left = this.frozen.size
      ? this.remaining
      : Math.max(0, this.remaining - (performance.now() - this.runningSince));
    if (left < 1200) return; // nearly done: let it finish
    window.clearTimeout(this.hideTimer);
    this.setAside.set(line, { total: this.total, remaining: left });
    this.queue.unshift(line);
    this.current = null;
    this.showing = false;
    this.panel.classList.remove("visible");
    this.updateCount();
    this.pump(); // a radio line waiting behind it goes on now
  }

  /** Queue a line; it shows as soon as the panel is free. */
  public play(line: TransmissionLine) {
    this.queue.push(line);
    this.pump();
    this.updateCount();
  }

  /** Lines waiting plus the one on screen (tests and pacing). */
  public get pending(): number {
    return this.queue.length + (this.showing ? 1 : 0);
  }

  /**
   * An act card takes the screen for `ms`: the line on show steps aside
   * (keeping its remaining time) and nothing new starts until it is over.
   */
  public yieldTo(ms: number) {
    window.clearTimeout(this.cardTimer);
    this.freeze("card");
    this.panel.classList.remove("visible");
    this.cardTimer = window.setTimeout(() => this.thaw("card"), ms);
  }

  /** Drop everything queued and hide the panel. */
  public clear() {
    this.queue.length = 0;
    this.current = null;
    window.clearTimeout(this.hideTimer);
    window.clearTimeout(this.nextTimer);
    this.panel.classList.remove("visible");
    this.showing = false;
  }

  private updateCount() {
    this.count.textContent = this.showing && this.queue.length ? `+${this.queue.length} MORE` : "";
  }

  private pump() {
    if (this.showing || this.frozen.size) return;
    // In a fight only live radio gets the screen
    const at = this.fighting ? this.queue.findIndex((l) => l.channel === "radio") : 0;
    if (at < 0) return;
    const [line] = this.queue.splice(at, 1);
    if (!line) return;

    this.showing = true;
    this.current = line;
    const radio = line.channel === "radio";
    this.chip.textContent = channelChip(line.channel);
    this.header.textContent = line.header;
    this.body.textContent = line.body;
    this.panel.classList.toggle("radio", radio);
    this.panel.classList.add("visible");
    this.updateCount();
    audioManager.playTransmissionOpen(radio);

    const resumed = this.setAside.get(line);
    if (resumed) {
      // Back after a fight, with the time it had left
      this.setAside.delete(line);
      this.total = resumed.total;
      this.remaining = resumed.remaining;
    } else {
      saves.addJournal(line); // the pause menu's journal keeps it
      // Hold long enough to read, scaled by length
      this.total = Math.min(15000, 4500 + line.body.length * 38);
      this.remaining = this.total;
    }
    this.run();
  }

  /** Start (or restart) the read clock from `remaining`. */
  private run() {
    this.runningSince = performance.now();
    this.setBar(this.remaining / this.total, 0);
    void this.progress.offsetWidth;
    this.setBar(0, this.remaining);
    window.clearTimeout(this.hideTimer);
    this.hideTimer = window.setTimeout(() => this.finish(), this.remaining);
  }

  private finish() {
    this.current = null;
    this.panel.classList.remove("visible");
    this.nextTimer = window.setTimeout(() => {
      this.showing = false;
      this.updateCount();
      this.pump();
    }, 700);
  }

  private setBar(scale: number, ms: number) {
    this.progress.style.transition = ms ? `transform ${ms}ms linear` : "none";
    this.progress.style.transform = `scaleX(${scale})`;
  }

  private freeze(reason: string) {
    const wasRunning = this.frozen.size === 0;
    this.frozen.add(reason);
    if (!wasRunning || !this.showing) return;
    window.clearTimeout(this.hideTimer);
    this.remaining = Math.max(0, this.remaining - (performance.now() - this.runningSince));
    this.setBar(this.total ? this.remaining / this.total : 0, 0);
  }

  private thaw(reason: string) {
    if (!this.frozen.delete(reason) || this.frozen.size) return;
    if (this.showing) {
      this.panel.classList.add("visible");
      if (this.remaining > 0) this.run();
      else this.finish();
    } else {
      this.pump();
    }
  }
}

export const transmissions = new TransmissionManager();
