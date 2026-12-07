import { setPaused } from "../core/Pause";
import { inputManager } from "../managers/InputManager";
import { audioManager } from "../managers/AudioManager";
import type { ChoiceObjective } from "../campaign/types";

/**
 * The decision panel. The world waits while it is open (the simulation is
 * paused); each answer says plainly what it will cost. Mouse, keys 1 and 2,
 * or a controller's A and X. Nothing closes it but an answer.
 */
class ChoiceUI {
  private el: HTMLElement;
  private title: HTMLElement;
  private body: HTMLElement;
  private options: HTMLElement;
  private resolve: ((id: string) => void) | null = null;
  private ids: string[] = [];
  private pad: number | undefined;
  public open = false;

  constructor() {
    this.el = document.createElement("div");
    this.el.id = "choice";
    this.el.setAttribute("role", "dialog");
    this.el.setAttribute("aria-modal", "true");
    this.el.setAttribute("aria-labelledby", "choice-title");
    this.el.innerHTML = `
      <div class="choice-panel">
        <div class="choice-eyebrow">DECISION · THIS CANNOT BE UNDONE</div>
        <h2 class="choice-title" id="choice-title"></h2>
        <p class="choice-body"></p>
        <div class="choice-options"></div>
      </div>`;
    document.body.appendChild(this.el);
    this.title = this.el.querySelector(".choice-title")!;
    this.body = this.el.querySelector(".choice-body")!;
    this.options = this.el.querySelector(".choice-options")!;
    window.addEventListener("keydown", (e) => {
      if (!this.open) return;
      const n = Number(e.key);
      if (n >= 1 && n <= this.ids.length) {
        e.preventDefault();
        this.pick(this.ids[n - 1]);
      }
    });
  }

  /** Ask; resolves with the chosen option's id. */
  public ask(objective: ChoiceObjective): Promise<string> {
    this.title.textContent = objective.title;
    this.body.textContent = objective.body;
    this.ids = objective.options.map((o) => o.id);
    const pad = inputManager.lastDevice === "gamepad";
    const keys = pad ? ["A", "X"] : ["1", "2"];
    this.options.innerHTML = "";
    objective.options.forEach((o, i) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "choice-option";
      b.dataset.choice = o.id;
      const k = document.createElement("kbd");
      k.textContent = keys[i] ?? String(i + 1);
      const label = document.createElement("span");
      label.className = "choice-label";
      label.textContent = o.label;
      const cost = document.createElement("span");
      cost.className = "choice-cost";
      cost.textContent = o.cost;
      b.append(k, label, cost);
      b.addEventListener("click", () => this.pick(o.id));
      this.options.appendChild(b);
    });
    this.open = true;
    this.el.classList.add("visible");
    setPaused("choice", true);
    document.exitPointerLock?.();
    audioManager.playUIClick();
    // A controller: A takes the first answer, X the second
    window.clearInterval(this.pad);
    this.pad = window.setInterval(() => {
      if (!this.open) return;
      if (inputManager.consumePressed("confirm")) this.pick(this.ids[0]);
      else if (inputManager.consumePressed("action") && this.ids[1]) this.pick(this.ids[1]);
    }, 50);
    return new Promise((resolve) => (this.resolve = resolve));
  }

  /** Test hook: answer as if clicked. */
  public choose(id: string) {
    if (this.open && this.ids.includes(id)) this.pick(id);
  }

  private pick(id: string) {
    if (!this.open) return;
    this.open = false;
    window.clearInterval(this.pad);
    this.el.classList.remove("visible");
    setPaused("choice", false);
    inputManager.lockPointer();
    audioManager.playUIClick();
    const r = this.resolve;
    this.resolve = null;
    r?.(id);
  }
}

export const choiceUI = new ChoiceUI();
