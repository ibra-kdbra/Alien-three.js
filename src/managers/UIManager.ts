import { events } from "../utils/EventBus";
import { inputManager } from "./InputManager";
import { audioManager } from "./AudioManager";
import { saves } from "./SaveManager";
import { CHAPTERS, activeChapter, describeProgress, isUnlocked } from "../campaign";
import { pauseState, setPaused } from "../core/Pause";
import { pauseMenu } from "../ui/PauseMenu";
import { hud } from "../ui/Hud";
import { hints } from "../ui/Hints";
import { feed } from "../ui/Feed";
import { endScreens } from "../ui/EndScreens";
import { choiceUI } from "../ui/Choice";
import { consumeQuickRestart, retryFromCheckpoint } from "../ui/Navigation";

/**
 * The flow around play: title, loading, the start of a run, and the
 * "click to deploy" screen after a retry. In-play display lives in
 * src/ui (Hud, Feed, Hints, PauseMenu, EndScreens).
 *
 * Title:
 *   no save    BEGIN · SETTINGS
 *   a save     CONTINUE (where it resumes) · NEW RUN (asks first) · SETTINGS
 *   any win    the chapter list
 * Enter or the gamepad's A press the main button. A stray click on the
 * background does nothing, so a saved run can't be lost by accident.
 */
export class UIManager {
  private startScreen = document.getElementById("start-screen") as HTMLElement;
  private loadingScreen = document.getElementById("loading-screen") as HTMLElement;
  private loadingBar = document.getElementById("loading-bar") as HTMLElement;
  private loadingText = document.getElementById("loading-text") as HTMLElement;
  private deploy!: HTMLElement;

  private gameStarted = false;
  /** The world is built: before this a start is held, not lost. */
  private worldReady = false;
  /** A start pressed while the world was still building (its resume flag). */
  private heldStart: boolean | null = null;
  private quickRestart = consumeQuickRestart();
  private primary: HTMLButtonElement | null = null;

  private loadingMessages = [
    "CALIBRATING SENSORS...",
    "SCANNING TERRAIN...",
    "ESTABLISHING UPLINK...",
    "LOADING TEXTURES...",
    "INITIALIZING PHYSICS...",
    "DEPLOYING BEACONS...",
  ];
  private loadingMsgIndex = 0;

  constructor() {
    // A visible focus ring while a controller is in use
    inputManager.onDeviceChange((d) => document.body.classList.toggle("pad", d === "gamepad"));
    // The UI modules build their DOM on import; touch them so they exist
    void [pauseMenu, hud, hints, feed, endScreens];
    pauseMenu.onOpen(() => hints.notePaused());

    this.buildDeployOverlay();
    this.buildVignette();
    this.initTitle();
    this.initLoading();
    this.pollGamepadMenus();

    if (this.quickRestart) {
      // No title-card flash on a retry
      this.startScreen.style.display = "none";
    }
  }

  /** True when this boot came from a one-click retry. */
  public get isQuickRestart(): boolean {
    return this.quickRestart;
  }

  // --- Title ------------------------------------------------------------

  private initTitle() {
    const chapter = activeChapter();
    const canContinue = saves.hasProgress(chapter.id);
    const actions = document.getElementById("start-actions") as HTMLElement;
    const note = document.getElementById("start-note") as HTMLElement;

    const make = (label: string, className: string, onClick: () => void) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = className;
      b.innerHTML = label;
      b.addEventListener("click", (e) => {
        e.stopPropagation();
        onClick();
      });
      return b;
    };

    const settings = make("SETTINGS", "btn secondary", () => pauseMenu.open("title"));
    settings.id = "btn-settings";

    if (canContinue) {
      const where = `CH ${chapter.number} · ${describeProgress(chapter, saves.checkpoint!.status)}`;
      const cont = make(
        `<span>CONTINUE <kbd>ENTER</kbd></span><span class="btn-sub start-progress">${where}</span>`,
        "btn primary two-line",
        () => this.startGame(true),
      );
      cont.id = "btn-continue";

      // NEW RUN asks first, in place: it clears the checkpoint
      const fresh = make("NEW RUN", "btn secondary", () => {
        actions.replaceChildren(cont, confirmRow, settings);
        confirm.focus();
      });
      fresh.id = "btn-new-run";
      const confirm = make(
        `<span>START OVER</span><span class="btn-sub">Clears your checkpoint</span>`,
        "btn danger two-line",
        () => this.startGame(false),
      );
      confirm.id = "btn-new-run-confirm";
      const cancel = make("CANCEL", "btn secondary", () => {
        actions.replaceChildren(cont, fresh, settings);
        fresh.focus();
      });
      const confirmRow = document.createElement("div");
      confirmRow.className = "confirm-row";
      confirmRow.append(confirm, cancel);
      actions.replaceChildren(cont, fresh, settings);
      this.primary = cont;
    } else {
      // Past the first chapter, BEGIN says which one it starts
      const label = chapter.number > 1 ? `BEGIN · CHAPTER ${chapter.number} <kbd>ENTER</kbd>` : "BEGIN <kbd>ENTER</kbd>";
      const begin = make(label, "btn primary", () => this.startGame(false));
      begin.id = "btn-begin";
      actions.replaceChildren(begin, settings);
      this.primary = begin;
    }

    this.buildChapterList(chapter.id);

    // Phones and tablets: no touch controls yet, so say so up front
    const touchOnly = window.matchMedia("(hover: none) and (pointer: coarse)").matches;
    if (touchOnly && !inputManager.gamepadConnected) {
      const starters = () =>
        this.startScreen.querySelectorAll<HTMLButtonElement>(
          "#btn-begin, #btn-continue, #btn-new-run, #btn-new-run-confirm, .chapter-row",
        );
      starters().forEach((b) => (b.disabled = true));
      note.textContent = "ASTRA needs a keyboard and mouse or a controller. Connect a controller to play here.";
      note.classList.add("blocked");
      window.addEventListener("gamepadconnected", () => {
        starters().forEach((b) => (b.disabled = false));
        note.textContent = "Controller connected.";
        note.classList.remove("blocked");
      });
    }

    window.addEventListener("keydown", (e) => {
      if (e.key !== "Enter" || this.startScreen.style.display === "none" || pauseMenu.isOpen) return;
      if (document.activeElement instanceof HTMLButtonElement && document.activeElement !== this.primary) return;
      e.preventDefault();
      this.primary?.click();
    });

    window.setTimeout(() => this.primary?.focus({ preventScroll: true }), 100);
  }

  private buildChapterList(activeId: string) {
    if (!CHAPTERS.some((c) => saves.record(c.id)?.completed)) return;
    const content = this.startScreen.querySelector(".start-content");
    if (!content) return;
    const list = document.createElement("div");
    list.className = "chapter-list";
    const heading = document.createElement("div");
    heading.className = "chapter-list-heading";
    heading.textContent = "CHAPTERS";
    list.appendChild(heading);
    for (const c of CHAPTERS) {
      const rec = saves.record(c.id);
      const open = isUnlocked(c);
      let state = "NOT YET PLAYED";
      if (!open) state = "LOCKED";
      else if (rec?.completed && rec.bestTime !== undefined) {
        const t = Math.round(rec.bestTime);
        state = `COMPLETE · BEST ${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`;
        if (rec.endings?.length) state += ` · ${rec.endings.map((e) => e.toUpperCase()).join(" + ")}`;
      }
      const row = document.createElement("button");
      row.type = "button";
      row.className = "chapter-row";
      row.disabled = !open;
      row.title = c.tagline;
      row.textContent = `${String(c.number).padStart(2, "0")}  ${c.title}`;
      const tag = document.createElement("span");
      tag.className = rec?.completed ? "chapter-state done" : "chapter-state";
      tag.textContent = state;
      row.appendChild(tag);
      row.addEventListener("click", (e) => {
        e.stopPropagation();
        if (!open) return;
        if (c.id === activeId) this.startGame(false);
        else {
          // Another chapter means another world: reload into it
          saves.setCurrent(c.id);
          retryFromCheckpoint();
        }
      });
      list.appendChild(row);
    }
    content.appendChild(list);
  }

  private startGame(resume: boolean) {
    if (this.gameStarted) return;
    this.gameStarted = true;
    // A press while the world is still building waits for it: starting into
    // an empty world placed nobody, restored nothing and lit no refuge
    if (this.worldReady) events.emit("game:start", { resume });
    else this.heldStart = resume;
    this.startScreen.style.opacity = "0";
    audioManager.init();
    audioManager.startAmbientDrone();

    window.setTimeout(() => {
      this.startScreen.style.display = "none";
      if (!this.worldReady) {
        this.loadingScreen.style.display = "flex";
        this.loadingScreen.style.opacity = "1";
      }
      inputManager.lockPointer();
    }, 600);
  }

  // --- Gamepad on menus: A presses the focused or main button ---

  private pollGamepadMenus() {
    const poll = () => {
      this.menuNavigation();
      // The decision panel answers to A and X; it is the only reader then
      if (choiceUI.open) {
        if (inputManager.consumePressed("confirm")) choiceUI.pickIndex(0);
        else if (inputManager.consumePressed("action")) choiceUI.pickIndex(1);
      }
      // Consumed every frame so a press during play never lands on a menu later
      else if (inputManager.consumePressed("confirm")) {
        const focused = document.activeElement instanceof HTMLButtonElement ? document.activeElement : null;
        let target: HTMLButtonElement | null = null;
        if (pauseMenu.isOpen) target = focused;
        else if (this.startScreen.style.display !== "none") target = focused ?? this.primary;
        else if (endScreens.active) target = focused ?? endScreens.active.querySelector(".btn.primary");
        if (target && !target.disabled) target.click();
        else if (pauseState.deploy) this.engage();
      }
      requestAnimationFrame(poll);
    };
    requestAnimationFrame(poll);
  }

  /** The screen a pad (or arrow-less keyboard) is working, if any. */
  private menuRoot(): HTMLElement | null {
    if (choiceUI.open) return document.getElementById("choice");
    if (pauseMenu.isOpen) return document.getElementById("pause-menu");
    if (endScreens.active) return endScreens.active;
    if (this.startScreen.style.display !== "none" && !this.gameStarted) return this.startScreen;
    return null;
  }

  /**
   * Up and down move the focus through what can be pressed (wrapping),
   * left and right step a slider, B backs out, the bumpers change tab.
   * The presses are taken every frame, so none waits to fire in play.
   */
  private menuNavigation() {
    const take = (a: Parameters<typeof inputManager.consumePressed>[0]) => inputManager.consumePressed(a);
    const up = take("ui_up");
    const down = take("ui_down");
    const left = take("ui_left");
    const right = take("ui_right");
    const back = take("back");
    const prevTab = take("tab_prev");
    const nextTab = take("tab_next");
    const root = this.menuRoot();
    if (!root) return;
    const items = [...root.querySelectorAll<HTMLElement>("button:not([disabled]), input[type=range]")].filter(
      (el) => el.offsetParent !== null,
    );
    const focused = document.activeElement as HTMLElement | null;
    const at = focused ? items.indexOf(focused) : -1;
    const move = (step: number) => {
      if (!items.length) return;
      const next = at < 0 ? (step > 0 ? 0 : items.length - 1) : (at + step + items.length) % items.length;
      items[next].focus();
      items[next].scrollIntoView?.({ block: "nearest" });
    };
    if (down) move(1);
    if (up) move(-1);
    if (left || right) {
      if (focused instanceof HTMLInputElement && focused.type === "range") {
        if (right) focused.stepUp();
        else focused.stepDown();
        focused.dispatchEvent(new Event("input", { bubbles: true }));
        focused.dispatchEvent(new Event("change", { bubbles: true }));
      } else move(right ? 1 : -1);
    }
    if (back && pauseMenu.isOpen) pauseMenu.close();
    if ((prevTab || nextTab) && pauseMenu.isOpen) pauseMenu.cycleTab(nextTab ? 1 : -1);
  }

  /** The run waits behind the overlay until the player clicks back in. */
  private holdForClick(title: string, sub: string) {
    const t = this.deploy.querySelector(".deploy-title");
    const s = this.deploy.querySelector(".deploy-sub");
    if (t) t.textContent = title;
    if (s) s.textContent = sub;
    setPaused("deploy", true);
    this.deploy.classList.add("visible");
  }

  // --- Loading ----------------------------------------------------------

  private initLoading() {
    events.on("assets:progress", (progress: number) => {
      this.loadingBar.style.width = `${progress * 100}%`;
    });
    events.on("world:ready", () => {
      this.worldReady = true;
      if (this.heldStart !== null) {
        events.emit("game:start", { resume: this.heldStart });
        this.heldStart = null;
      }
      if (this.gameStarted) this.hideLoadingScreen();
      this.maybeQuickStart();
    });
    window.setInterval(() => {
      if (this.loadingScreen.style.display !== "none") {
        this.loadingMsgIndex = (this.loadingMsgIndex + 1) % this.loadingMessages.length;
        this.loadingText.textContent = this.loadingMessages[this.loadingMsgIndex];
      }
    }, 1200);
  }

  public hideLoadingScreen() {
    this.loadingScreen.style.opacity = "0";
    window.setTimeout(() => (this.loadingScreen.style.display = "none"), 800);
  }

  // --- After a retry: frozen until the player clicks back in ---

  private maybeQuickStart() {
    if (!this.quickRestart || this.gameStarted || !this.worldReady) return;
    this.gameStarted = true;
    events.emit("game:start", { resume: true }); // a retry picks up at the checkpoint
    this.hideLoadingScreen();
    import("../ecs/systems/CameraSystem").then((m) => m.skipIntro());
    // Pointer lock and audio need a user gesture, which the reload used up.
    // A retry says where it picks up; a new chapter says which one it is
    const ch = activeChapter();
    const resuming = saves.checkpoint?.chapter === ch.id;
    this.holdForClick(
      "CLICK OR PRESS ENTER TO DEPLOY",
      resuming ? "You pick up at your last checkpoint" : `Chapter ${ch.number} · ${ch.title}`,
    );
  }

  private engage() {
    if (!pauseState.deploy) return;
    setPaused("deploy", false);
    this.deploy.classList.remove("visible");
    audioManager.init();
    audioManager.startAmbientDrone();
    inputManager.lockPointer();
  }

  private buildDeployOverlay() {
    this.deploy = document.createElement("div");
    this.deploy.id = "deploy-overlay";
    this.deploy.innerHTML =
      '<div class="deploy-box"><div class="deploy-title">CLICK OR PRESS ENTER TO DEPLOY</div>' +
      '<div class="deploy-sub"></div></div>';
    this.deploy.addEventListener("click", () => this.engage());
    document.body.appendChild(this.deploy);
    // Enter or Space count as the click (a key press is a user gesture), and
    // the pointer coming back by itself ends the wait
    window.addEventListener("keydown", (e) => {
      if (pauseState.deploy && (e.code === "Enter" || e.code === "Space")) {
        e.preventDefault();
        this.engage();
      }
    });
    document.addEventListener("pointerlockchange", () => {
      if (pauseState.deploy && document.pointerLockElement) this.engage();
    });
    // Resuming from the pause menu without the pointer: the world would run
    // while the camera couldn't turn. Hold it until the player clicks in.
    pauseMenu.onResumeRefused(() => this.holdForClick("CLICK TO RESUME", "The run waits for you"));
  }

  private buildVignette() {
    const vignette = document.createElement("div");
    vignette.id = "damage-vignette";
    document.body.appendChild(vignette);
  }
}

export const uiManager = new UIManager();
