import { events } from "../utils/EventBus";
import { inputManager } from "../managers/InputManager";

/**
 * The event feed, top right: what just happened, briefly. Newest on top,
 * at most four, each gone after a few seconds (longer for worse news).
 * A repeat of a line still on screen bumps a ×N count instead of stacking.
 *
 * It replaces the old always-on mission log. Story goes to transmissions,
 * what to do to the objective banner, damage and O₂ changes to the
 * vitals and the reticle, and nothing debug-only reaches the player.
 */

type Tone = "info" | "warn" | "success" | "danger";

const SYMBOL: Record<Tone, string> = { info: "•", success: "✓", warn: "▲", danger: "◆" };
const LIFETIME: Record<Tone, number> = { info: 4000, success: 5000, warn: 6000, danger: 8000 };
const MAX = 4;

interface Toast {
  el: HTMLElement;
  text: string;
  count: number;
  timer: number;
  countEl: HTMLElement;
  /** When it goes (performance.now), and what was left when paused. */
  expiresAt: number;
  left: number;
}

class Feed {
  private root: HTMLElement | null = null;
  private toasts: Toast[] = [];
  /** While a story beat plays, routine news waits (warnings never do). */
  private quietUntil = 0;

  private paused = false;

  constructor() {
    events.on("log:message", (text, tone) => this.push(text, tone));
    events.on("pause:changed", (paused) => {
      this.paused = paused;
      const now = performance.now();
      for (const t of this.toasts) {
        if (paused) {
          window.clearTimeout(t.timer);
          t.left = Math.max(0, t.expiresAt - now);
        } else {
          this.schedule(t, t.left);
        }
      }
    });
  }

  private schedule(t: Toast, ms: number) {
    window.clearTimeout(t.timer);
    t.expiresAt = performance.now() + ms;
    t.left = ms;
    if (!this.paused) t.timer = window.setTimeout(() => this.remove(t), ms);
  }

  /** Hold info and success lines for `ms` (act cards, the opening). */
  public quiet(ms: number) {
    this.quietUntil = Math.max(this.quietUntil, performance.now() + ms);
  }

  public push(text: string, tone: Tone) {
    text = inputManager.keyed(text);
    this.root ??= document.getElementById("feed");
    if (!this.root) return;
    if ((tone === "info" || tone === "success") && performance.now() < this.quietUntil) {
      const wait = this.quietUntil - performance.now();
      window.setTimeout(() => this.push(text, tone), wait + 50);
      return;
    }

    const same = this.toasts.find((t) => t.text === text);
    if (same) {
      same.count++;
      same.countEl.textContent = `×${same.count}`;
      this.schedule(same, LIFETIME[tone]);
      return;
    }

    const el = document.createElement("div");
    el.className = `toast ${tone}`;
    const sym = document.createElement("span");
    sym.className = "sym";
    sym.textContent = SYMBOL[tone];
    const body = document.createElement("span");
    body.className = "text";
    body.textContent = text;
    const countEl = document.createElement("span");
    countEl.className = "count";
    el.append(sym, body, countEl);
    this.root.prepend(el);

    const toast: Toast = { el, text, count: 1, countEl, timer: 0, expiresAt: 0, left: 0 };
    this.schedule(toast, LIFETIME[tone]);
    this.toasts.unshift(toast);
    while (this.toasts.length > MAX) this.remove(this.toasts[this.toasts.length - 1], true);
  }

  public clear() {
    for (const t of [...this.toasts]) this.remove(t, true);
  }

  private remove(toast: Toast, now = false) {
    const i = this.toasts.indexOf(toast);
    if (i < 0) return;
    this.toasts.splice(i, 1);
    window.clearTimeout(toast.timer);
    if (now) {
      toast.el.remove();
      return;
    }
    toast.el.classList.add("leaving");
    window.setTimeout(() => toast.el.remove(), 220);
  }
}

export const feed = new Feed();
