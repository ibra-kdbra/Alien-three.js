import { audioManager } from "./AudioManager";
import type { TransmissionLine } from "../campaign/types";

/**
 * The transmission panel: story text at the bottom of the screen. Lines are
 * queued so they never overwrite each other, and each one holds long enough
 * to read. Nothing here takes control away from the player.
 *
 * Two channels, styled apart so the player always knows which is which:
 *   log    a recording: MERIDIAN logs, data pads, manifests (amber)
 *   radio  a live voice on the suit radio (cyan)
 */
class TransmissionManager {
  private panel: HTMLElement;
  private header: HTMLElement;
  private body: HTMLElement;
  private queue: TransmissionLine[] = [];
  private showing = false;
  private hideTimer: number | undefined;
  private nextTimer: number | undefined;

  constructor() {
    this.panel = document.createElement("div");
    this.panel.id = "transmission";
    this.header = document.createElement("div");
    this.header.className = "tx-header";
    this.body = document.createElement("div");
    this.body.className = "tx-body";
    this.panel.append(this.header, this.body);
    document.body.appendChild(this.panel);
  }

  /** Queue a line; it shows as soon as the panel is free. */
  public play(line: TransmissionLine) {
    this.queue.push(line);
    this.pump();
  }

  /** Lines waiting plus the one on screen (tests and pacing). */
  public get pending(): number {
    return this.queue.length + (this.showing ? 1 : 0);
  }

  /** Drop everything queued and hide the panel. */
  public clear() {
    this.queue.length = 0;
    window.clearTimeout(this.hideTimer);
    window.clearTimeout(this.nextTimer);
    this.panel.classList.remove("visible");
    this.showing = false;
  }

  private pump() {
    if (this.showing) return;
    const line = this.queue.shift();
    if (!line) return;

    this.showing = true;
    this.header.textContent = line.header;
    this.body.textContent = line.body;
    this.panel.classList.toggle("radio", line.channel === "radio");
    this.panel.classList.add("visible");
    audioManager.playUIClick();

    // Hold long enough to read, scaled by length
    const hold = Math.min(15000, 4500 + line.body.length * 38);
    this.hideTimer = window.setTimeout(() => {
      this.panel.classList.remove("visible");
      this.nextTimer = window.setTimeout(() => {
        this.showing = false;
        this.pump();
      }, 700);
    }, hold);
  }
}

export const transmissions = new TransmissionManager();
