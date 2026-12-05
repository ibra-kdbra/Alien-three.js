import { events } from "../utils/EventBus";
import { gameState } from "../core/GameState";
import { pauseState, setPaused } from "../core/Pause";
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
import { saves } from "../managers/SaveManager";
import { retryFromCheckpoint, quitToTitle } from "./Navigation";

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

  constructor() {
    this.root = this.build();
    document.body.appendChild(this.root);
    this.applyMotion();

    events.on("game:start", () => (this.started = true));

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
    return this.started && gameState.isPlaying && !pauseState.deploy;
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
    document.exitPointerLock?.();
    audioManager.playUIClick();
    this.openListeners.forEach((fn) => fn());
    (this.root.querySelector(mode === "game" ? "#btn-resume" : "#btn-settings-back") as HTMLElement | null)?.focus();
  }

  public close() {
    this.root.classList.remove("open");
    setPaused("menu", false);
    audioManager.playUIClick();
    if (this.mode === "game") inputManager.lockPointer();
    else (document.getElementById("btn-settings") as HTMLElement | null)?.focus();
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

    const body = document.createElement("div");
    body.className = "pause-body";

    body.append(
      this.section("CONTROLS", [this.controlsTable()]),
      this.section("CAMERA", [
        this.slider("Mouse sensitivity", "sensitivity", CAMERA_LIMITS.sensitivity, (v) => v.toFixed(2)),
        this.toggle("Invert look up/down", () => cameraSettings.invertY, (v) => this.setCam("invertY", v)),
        this.slider("Field of view", "fov", CAMERA_LIMITS.fov, (v) => `${v}°`),
        this.slider("Camera distance", "distance", CAMERA_LIMITS.distance, (v) => `${v.toFixed(1)} m`),
        this.slider("Look smoothing", "smoothing", CAMERA_LIMITS.smoothing, (v) => `${Math.round(v * 100)}%`),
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
      ]),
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
    );

    const foot = document.createElement("div");
    foot.className = "pause-foot";
    const reset = this.button("RESET CAMERA SETTINGS", "btn secondary small", () => {
      resetCameraSettings();
      this.refreshers.forEach((r) => r());
    });
    const back = this.button("BACK", "btn secondary small", () => this.close());
    back.id = "btn-settings-back";
    foot.append(reset, back);
    foot.style.gap = "8px";

    panel.append(head, this.actions, body, foot);
    root.appendChild(panel);

    // Clicking the dimmed backdrop resumes
    root.addEventListener("click", (e) => {
      if (e.target === root) this.close();
    });
    return root;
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

  private controlsTable() {
    const rows: [string, string, string][] = [
      ["Move", "W A S D", "Left stick"],
      ["Look", "Mouse", "Right stick"],
      ["Sprint (burns O₂)", "Shift", "LT / L3"],
      ["Jump · jetpack (hold)", "Space", "A"],
      ["Fire the arc cutter", "Hold left mouse", "Hold RT"],
      ["Sonar ping", "F", "Select"],
      ["Camera mode", "V", "Y"],
      ["Free look", "Alt", ""],
      ["Zoom", "Mouse wheel", ""],
      ["Pause", "Esc or C", "Start"],
    ];
    const table = document.createElement("table");
    table.className = "controls-table";
    table.innerHTML =
      "<thead><tr><th></th><th>KEYBOARD</th><th>CONTROLLER</th></tr></thead><tbody>" +
      rows.map(([a, k, g]) => `<tr><td>${a}</td><td>${k}</td><td>${g}</td></tr>`).join("") +
      "</tbody>";
    return table;
  }
}

export const pauseMenu = new PauseMenu();
