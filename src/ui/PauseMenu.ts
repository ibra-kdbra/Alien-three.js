import { events } from "../utils/EventBus";
import { channelChip } from "../campaign/types";
import { gameState } from "../core/GameState";
import { isSimPaused, pauseState, setPaused } from "../core/Pause";
import { inputManager } from "../managers/InputManager";
import { audioManager } from "../managers/AudioManager";
import { renderer } from "../core/Renderer";
import {
  cameraSettings,
  saveCameraSettings,
  resetCameraSettings,
  CAMERA_LIMITS,
  type CameraSettingsData,
} from "../core/CameraSettings";
import { gameSettings, saveGameSettings, type GameSettingsData } from "../core/GameSettings";
import { BINDABLE, type BindableAction } from "../core/KeyBindings";
import { saves } from "../managers/SaveManager";
import { retryFromCheckpoint, quitToTitle } from "./Navigation";
import { CODEX } from "../campaign/codex";

type Tab = "controls" | "journal" | "settings";

/** Text into HTML safely (saved journal text is the player's own storage). */
const esc = (t: string) =>
  t.replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[ch]!);

/**
 * Pause menu and settings. Esc, C, the gamepad's Start, or the pointer being
 * freed mid-run all open it, and the simulation is frozen while it is up.
 * From the title it opens as settings only.
 */

type NumKey = { [K in keyof CameraSettingsData]: CameraSettingsData[K] extends number ? K : never }[keyof CameraSettingsData];
type BoolCamKey = { [K in keyof CameraSettingsData]: CameraSettingsData[K] extends boolean ? K : never }[keyof CameraSettingsData];
type BoolGameKey = { [K in keyof GameSettingsData]: GameSettingsData[K] extends boolean ? K : never }[keyof GameSettingsData];

let uid = 0;

class PauseMenu {
  private root: HTMLDivElement;
  private title!: HTMLElement;
  private note!: HTMLElement;
  private actions!: HTMLElement;
  private refreshers: Array<() => void> = [];
  private mode: "game" | "title" = "game";
  private started = false;
  private openListeners: Array<() => void> = [];
  private tab: Tab = "controls";
  private tabButtons = new Map<Tab, HTMLButtonElement>();
  private tabPanels = new Map<Tab, HTMLElement>();
  private journal!: HTMLElement;
  private foot!: HTMLElement;

  constructor() {
    this.root = this.build();
    document.body.appendChild(this.root);
    this.applyMotion();

    events.on("game:start", () => (this.started = true));

    // Rebinding: the next key pressed goes to the action being listened
    // for, before anything else hears it (Esc cancels)
    window.addEventListener(
      "keydown",
      (e) => {
        if (!this.capturing) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        if (e.code !== "Escape" && !inputManager.rebind(this.capturing.action, e.code)) {
          this.capturing.button.textContent = "RESERVED";
          return; // still listening
        }
        this.stopListening();
      },
      true,
    );

    window.addEventListener("keydown", (e) => {
      if (this.isOpen) {
        if (e.code === "Escape" || (e.code === "KeyC" && this.mode === "game")) {
          e.preventDefault();
          this.close();
        }
        return;
      }
      if (e.code === "KeyC" && this.canPause()) this.open("game");
    });

    // Esc in a pointer-locked page frees the pointer without a key event:
    // losing the lock mid-run is the pause
    document.addEventListener("pointerlockchange", () => {
      if (!inputManager.pointerLocked && !this.isOpen && this.canPause()) this.open("game");
    });

    const poll = () => {
      if (inputManager.consumePressed("pause")) {
        if (this.isOpen) this.close();
        else if (this.canPause()) this.open("game");
      }
      requestAnimationFrame(poll);
    };
    requestAnimationFrame(poll);
  }

  public get isOpen(): boolean {
    return this.root.classList.contains("open");
  }

  /** Called when the menu opens (the hints count it as learned). */
  public onOpen(fn: () => void) {
    this.openListeners.push(fn);
  }

  private canPause(): boolean {
    // Not over a decision: the choice panel frees the pointer to be
    // clicked, and the menu used to read that as Esc and open behind it
    // (the world then stayed paused under the menu after the answer)
    return this.started && gameState.isPlaying && !pauseState.deploy && !pauseState.choice;
  }

  public open(mode: "game" | "title") {
    this.mode = mode;
    this.root.classList.add("open");
    this.root.classList.toggle("title-mode", mode === "title");
    this.title.textContent = mode === "game" ? "PAUSED" : "SETTINGS";
    this.note.textContent = mode === "game" ? "The simulation is frozen" : "";
    this.actions.style.display = mode === "game" ? "" : "none";
    if (mode === "game") setPaused("menu", true);
    this.refreshers.forEach((r) => r());
    this.showTab(mode === "title" ? "settings" : this.tab);
    document.exitPointerLock?.();
    audioManager.playUIClick();
    this.openListeners.forEach((fn) => fn());
    (this.root.querySelector(mode === "game" ? "#btn-resume" : "#btn-settings-back") as HTMLElement | null)?.focus();
  }

  public close() {
    this.root.classList.remove("open");
    setPaused("menu", false);
    audioManager.playUIClick();
    if (this.mode !== "game") {
      (document.getElementById("btn-settings") as HTMLElement | null)?.focus();
      return;
    }
    inputManager.lockPointer();
    // A controller needs no pointer. A mouse does: if the browser refused
    // the lock (it does after Esc), the world must not run without a camera.
    if (inputManager.lastDevice !== "gamepad") {
      window.setTimeout(() => {
        if (!inputManager.pointerLocked && gameState.isPlaying && !isSimPaused()) this.refused.forEach((fn) => fn());
      }, 250);
    }
  }

  private refused: Array<() => void> = [];
  /** Resume found no pointer lock: the caller holds the run for a click. */
  public onResumeRefused(fn: () => void) {
    this.refused.push(fn);
  }

  /** LB/RB: the next or previous tab (settings only on the title). */
  public cycleTab(step: number) {
    if (this.mode !== "game") return;
    const order: Tab[] = ["controls", "journal", "settings"];
    const i = order.indexOf(this.tab);
    this.showTab(order[(i + step + order.length) % order.length]);
  }

  private applyMotion() {
    document.body.classList.toggle("reduce-motion", gameSettings.reduceMotion);
  }

  // --- DOM --------------------------------------------------------------

  private build(): HTMLDivElement {
    const root = document.createElement("div");
    root.id = "pause-menu";
    root.setAttribute("role", "dialog");
    root.setAttribute("aria-modal", "true");
    root.setAttribute("aria-labelledby", "pause-title");

    const panel = document.createElement("div");
    panel.className = "pause-panel";

    const head = document.createElement("div");
    head.className = "pause-head";
    this.title = document.createElement("h2");
    this.title.id = "pause-title";
    this.note = document.createElement("span");
    this.note.className = "pause-note";
    head.append(this.title, this.note);

    this.actions = document.createElement("div");
    this.actions.className = "pause-actions";
    const resume = this.button("RESUME", "btn primary", () => this.close());
    resume.id = "btn-resume";
    resume.innerHTML = `RESUME <kbd>ESC</kbd>`;
    const restart = this.button("RESTART FROM CHECKPOINT", "btn secondary", () => retryFromCheckpoint());
    restart.id = "btn-restart";
    const quit = this.button("QUIT TO TITLE", "btn secondary", () => quitToTitle());
    quit.id = "btn-quit";
    this.actions.append(resume, restart, quit);

    // Tabs: controls, the journal (codex + transmissions), settings
    const tabs = document.createElement("div");
    tabs.className = "pause-tabs";
    tabs.setAttribute("role", "tablist");
    for (const [id, label] of [
      ["controls", "CONTROLS"],
      ["journal", "JOURNAL"],
      ["settings", "SETTINGS"],
    ] as [Tab, string][]) {
      const b = this.button(label, "pause-tab", () => this.showTab(id));
      b.id = `tab-${id}`;
      b.setAttribute("role", "tab");
      tabs.appendChild(b);
      this.tabButtons.set(id, b);
    }

    const body = document.createElement("div");
    body.className = "pause-body";

    const controls = document.createElement("div");
    controls.setAttribute("role", "tabpanel");
    controls.append(this.section("CONTROLS", [this.controlsTable()]));

    this.journal = document.createElement("div");
    this.journal.id = "journal";
    this.journal.setAttribute("role", "tabpanel");

    const settings = document.createElement("div");
    settings.setAttribute("role", "tabpanel");
    settings.append(
      this.section("DISPLAY", [
        this.segmented(
          "Graphics quality",
          [
            ["low", "LOW"],
            ["medium", "MED"],
            ["high", "HIGH"],
          ],
          () => renderer.quality,
          (v) => renderer.setQuality(v as "low" | "medium" | "high"),
          "Lower it if the game stutters",
        ),
      ]),
      this.section("AUDIO", [
        this.level("Master volume", "masterVolume"),
        this.level("Music", "musicVolume", "The drone, the melody, and the beat that comes in with a fight"),
        this.level("Effects", "effectsVolume", "Everything else: the cutter, creatures, footsteps, wind, your breathing"),
      ]),
      this.section("GAMEPLAY", [
        this.toggle(
          "Assist mode",
          () => gameSettings.assist,
          (v) => this.setGame("assist", v),
          "−40% oxygen loss from every source, +60 s on the storm countdown",
        ),
        this.toggle(
          "Control hints",
          () => gameSettings.hints,
          (v) => {
            this.setGame("hints", v);
            if (v) saves.resetHints();
          },
          "One-time prompts during play; turning them on shows them again",
        ),
        this.toggle(
          "Aim assist (controller)",
          () => gameSettings.aimAssist,
          (v) => this.setGame("aimAssist", v),
          "The stick slows over a target and follows it a little while you move",
        ),
      ]),
      this.section("CAMERA", [
        this.slider("Mouse sensitivity", "sensitivity", CAMERA_LIMITS.sensitivity, (v) => v.toFixed(2)),
        this.toggle("Invert look up/down", () => cameraSettings.invertY, (v) => this.setCam("invertY", v)),
        this.slider("Field of view", "fov", CAMERA_LIMITS.fov, (v) => `${v}°`),
        this.slider("Camera distance", "distance", CAMERA_LIMITS.distance, (v) => `${v.toFixed(1)} m`),
        this.slider("Look smoothing", "smoothing", CAMERA_LIMITS.smoothing, (v) => `${Math.round(v * 100)}%`),
      ]),
      this.section("ACCESSIBILITY", [
        this.segmented(
          "Interface size",
          [
            ["0.85", "S"],
            ["1", "M"],
            ["1.2", "L"],
            ["1.4", "XL"],
          ],
          () => String(gameSettings.uiSize),
          (v) => {
            gameSettings.uiSize = Number(v);
            saveGameSettings();
            events.emit("ui:size");
          },
          "The HUD, captions and these menus",
        ),
        this.toggle(
          "Sound captions",
          () => gameSettings.captions,
          (v) => this.setGame("captions", v),
          "A line for each warning sound, with an arrow to where it came from",
        ),
      ]),
      this.section("COMFORT", [
        this.toggle("Screen shake", () => cameraSettings.shake, (v) => this.setCam("shake", v)),
        this.toggle("Head bob and lean", () => cameraSettings.bob, (v) => this.setCam("bob", v)),
        this.toggle(
          "Reduce interface motion",
          () => gameSettings.reduceMotion,
          (v) => {
            this.setGame("reduceMotion", v);
            this.applyMotion();
          },
          "No glitch or scanline effects",
        ),
      ]),
    );
    body.append(controls, this.journal, settings);
    this.tabPanels.set("controls", controls);
    this.tabPanels.set("journal", this.journal);
    this.tabPanels.set("settings", settings);

    const foot = document.createElement("div");
    this.foot = foot;
    foot.className = "pause-foot";
    const reset = this.button("RESET CAMERA SETTINGS", "btn secondary small", () => {
      resetCameraSettings();
      this.refreshers.forEach((r) => r());
    });
    const back = this.button("BACK", "btn secondary small", () => this.close());
    back.id = "btn-settings-back";
    foot.append(reset, back);
    foot.style.gap = "8px";

    panel.append(head, this.actions, tabs, body, foot);
    root.appendChild(panel);

    // Clicking the dimmed backdrop resumes
    root.addEventListener("click", (e) => {
      if (e.target === root) this.close();
    });
    return root;
  }

  private showTab(tab: Tab) {
    this.tab = tab;
    for (const [id, panel] of this.tabPanels) panel.style.display = id === tab ? "" : "none";
    for (const [id, b] of this.tabButtons) b.setAttribute("aria-selected", String(id === tab));
    this.foot.querySelector<HTMLElement>(".btn:not(#btn-settings-back)")!.style.display = tab === "settings" ? "" : "none";
    if (tab === "journal") this.renderJournal();
  }

  /** The codex (found and still to find) and every transmission heard. */
  private renderJournal() {
    const found = new Set(saves.data.codex);
    const codex = CODEX.map((e) =>
      found.has(e.id)
        ? `<article class="codex-entry"><div class="codex-meta">${esc(e.category)} · ${esc(e.source)}</div>` +
          `<div class="codex-title">${esc(e.title)}</div><p>${esc(e.body)}</p></article>`
        : `<article class="codex-entry locked"><div class="codex-title">UNKNOWN</div><p>${esc(e.hint)}</p></article>`,
    ).join("");
    const logs = [...saves.data.journal].reverse();
    const heard = logs.length
      ? logs
          .map(
            (l) =>
              `<article class="journal-line ${l.channel === "radio" ? "radio" : ""}">` +
              `<div class="codex-meta">${channelChip(l.channel)} · ${esc(l.header)}</div><p>${esc(l.body)}</p></article>`,
          )
          .join("")
      : `<p class="journal-empty">Nothing heard yet. Relays, data pads and the cache all carry the MERIDIAN crew's words.</p>`;
    this.journal.innerHTML =
      `<section class="pause-section"><h3>CODEX · ${found.size} / ${CODEX.length}</h3>` +
      `<p class="journal-note">${inputManager.keyed("Sonar ping ({scanner}) what you meet to learn about it.")}</p>${codex}</section>` +
      `<section class="pause-section"><h3>TRANSMISSIONS · ${logs.length}</h3>${heard}</section>`;
  }

  private setCam<K extends BoolCamKey>(key: K, value: boolean) {
    cameraSettings[key] = value;
    saveCameraSettings();
  }

  private setGame<K extends BoolGameKey>(key: K, value: boolean) {
    gameSettings[key] = value;
    saveGameSettings();
  }

  private button(label: string, className: string, onClick: () => void) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = className;
    b.textContent = label;
    b.addEventListener("click", onClick);
    return b;
  }

  private section(title: string, rows: HTMLElement[]) {
    const s = document.createElement("section");
    s.className = "pause-section";
    const h = document.createElement("h3");
    h.textContent = title;
    s.append(h, ...rows);
    return s;
  }

  private label(text: string, forId: string, desc?: string) {
    const l = document.createElement("label");
    l.className = "setting-label";
    l.htmlFor = forId;
    l.textContent = text;
    if (desc) {
      const d = document.createElement("span");
      d.className = "setting-desc";
      d.textContent = desc;
      l.appendChild(d);
    }
    return l;
  }

  private slider(
    text: string,
    key: NumKey,
    limits: { min: number; max: number; step: number },
    format: (v: number) => string,
  ) {
    const row = document.createElement("div");
    row.className = "setting";
    const id = `set-${++uid}`;
    const input = document.createElement("input");
    input.type = "range";
    input.className = "range";
    input.id = id;
    input.min = String(limits.min);
    input.max = String(limits.max);
    input.step = String(limits.step);
    const value = document.createElement("span");
    value.className = "setting-value";

    const paint = () => {
      const v = cameraSettings[key];
      input.value = String(v);
      value.textContent = format(v);
      input.style.setProperty("--fill", `${((v - limits.min) / (limits.max - limits.min)) * 100}%`);
    };
    this.refreshers.push(paint);
    paint();
    input.addEventListener("input", () => {
      cameraSettings[key] = parseFloat(input.value);
      saveCameraSettings();
      paint();
    });
    row.append(this.label(text, id), input, value);
    return row;
  }

  /** A 0–100 % level slider for one of the volumes; applies as it moves. */
  private level(text: string, key: "masterVolume" | "musicVolume" | "effectsVolume", desc?: string) {
    const row = document.createElement("div");
    row.className = "setting";
    const id = `set-${++uid}`;
    const input = document.createElement("input");
    input.type = "range";
    input.className = "range";
    input.id = id;
    input.min = "0";
    input.max = "100";
    input.step = "5";
    input.setAttribute("aria-valuetext", "");
    const value = document.createElement("span");
    value.className = "setting-value";
    const paint = () => {
      const v = Math.round(gameSettings[key] * 100);
      input.value = String(v);
      value.textContent = v === 0 ? "OFF" : `${v}%`;
      input.setAttribute("aria-valuetext", value.textContent);
      input.style.setProperty("--fill", `${v}%`);
    };
    this.refreshers.push(paint);
    paint();
    input.addEventListener("input", () => {
      gameSettings[key] = parseInt(input.value, 10) / 100;
      saveGameSettings();
      audioManager.applyVolumes();
      paint();
    });
    row.append(this.label(text, id, desc), input, value);
    return row;
  }

  private toggle(text: string, get: () => boolean, set: (v: boolean) => void, desc?: string) {
    return this.segmented(
      text,
      [
        ["off", "OFF"],
        ["on", "ON"],
      ],
      () => (get() ? "on" : "off"),
      (v) => set(v === "on"),
      desc,
    );
  }

  private segmented(
    text: string,
    options: [string, string][],
    get: () => string,
    set: (v: string) => void,
    desc?: string,
  ) {
    const row = document.createElement("div");
    row.className = "setting";
    const id = `set-${++uid}`;
    const seg = document.createElement("div");
    seg.className = "seg";
    seg.setAttribute("role", "group");
    const buttons = options.map(([value, label], i) => {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = label;
      if (i === 0) b.id = id;
      b.addEventListener("click", () => {
        set(value);
        paint();
        audioManager.playUIClick();
      });
      return b;
    });
    seg.append(...buttons);
    const paint = () => {
      const cur = get();
      buttons.forEach((b, i) => b.setAttribute("aria-pressed", String(options[i][0] === cur)));
    };
    this.refreshers.push(paint);
    paint();
    const spacer = document.createElement("span");
    spacer.className = "setting-value";
    row.append(this.label(text, id, desc), seg, spacer);
    return row;
  }

  /** The action whose key is being listened for, and its button. */
  private capturing: { action: BindableAction; button: HTMLButtonElement } | null = null;

  /**
   * Controls: the fixed ones as text, the rebindable keys as buttons
   * (click, then press the new key; Esc cancels; a key already in use
   * swaps with it).
   */
  private controlsTable() {
    const wrap = document.createElement("div");
    const table = document.createElement("table");
    table.className = "controls-table";
    table.innerHTML = "<thead><tr><th></th><th>KEYBOARD</th><th>CONTROLLER</th></tr></thead>";
    const body = document.createElement("tbody");
    const row = (label: string, keyCell: string | HTMLElement, pad: string) => {
      const tr = document.createElement("tr");
      const a = document.createElement("td");
      a.textContent = label;
      const k = document.createElement("td");
      k.append(keyCell);
      const g = document.createElement("td");
      g.textContent = pad;
      tr.append(a, k, g);
      body.appendChild(tr);
    };
    row("Look", "Mouse", "Right stick");
    row("Fire the arc cutter", "Hold left mouse", "Hold RT");
    row("Charge a piercing shot", "Hold right mouse, release", "Hold LB, release");
    for (const b of BINDABLE) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "bind";
      btn.setAttribute("aria-label", `${b.label}: change key`);
      const paint = () => {
        if (this.capturing?.button !== btn) btn.textContent = inputManager.keyLabel(b.action);
      };
      paint();
      this.refreshers.push(paint);
      btn.addEventListener("click", () => this.listenFor(b.action, btn));
      row(b.label, btn, b.pad);
    }
    row("Zoom", "Mouse wheel", "");
    row("Pause", "Esc or C", "Start");
    table.appendChild(body);
    const reset = this.button("RESET KEYS", "btn secondary small", () => {
      this.stopListening();
      inputManager.resetBindings();
      this.refreshers.forEach((r) => r());
    });
    reset.style.marginTop = "12px";
    const how = document.createElement("p");
    how.className = "setting-desc";
    how.textContent = "Click a key, then press its new one. Esc cancels; a key already in use swaps places.";
    wrap.append(how, table, reset);
    inputManager.onBindingsChange(() => this.refreshers.forEach((r) => r()));
    return wrap;
  }

  private listenFor(action: BindableAction, button: HTMLButtonElement) {
    this.stopListening();
    this.capturing = { action, button };
    button.classList.add("listening");
    button.textContent = "PRESS A KEY";
  }

  private stopListening() {
    if (!this.capturing) return;
    const { button } = this.capturing;
    this.capturing = null;
    button.classList.remove("listening");
    this.refreshers.forEach((r) => r());
  }
}

export const pauseMenu = new PauseMenu();
