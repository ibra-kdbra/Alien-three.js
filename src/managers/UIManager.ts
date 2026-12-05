import { events } from "../utils/EventBus";
import { inputManager } from "./InputManager";
import { audioManager } from "./AudioManager";
import { renderer } from "../core/Renderer";
import { saves } from "./SaveManager";
import { CHAPTERS, activeChapter, describeProgress, isUnlocked } from "../campaign";

export class UIManager {
  private startScreen = document.getElementById("start-screen") as HTMLElement;
  private loadingScreen = document.getElementById("loading-screen") as HTMLElement;
  private loadingBar = document.getElementById("loading-bar") as HTMLElement;
  private loadingText = document.getElementById("loading-text") as HTMLElement;
  private hud = document.getElementById("hud") as HTMLElement;
  private gameOverScreen = document.getElementById("game-over-screen") as HTMLElement;
  private gameOverReason = document.getElementById("game-over-reason") as HTMLElement;
  private missionCompleteScreen = document.getElementById("mission-complete-screen") as HTMLElement;

  // HUD Elements
  private oxygenBar = document.getElementById("oxygen-bar") as HTMLElement;
  private oxygenText = document.getElementById("oxygen-text") as HTMLElement;
  private signalBar = document.getElementById("signal-bar") as HTMLElement;
  private signalText = document.getElementById("signal-text") as HTMLElement;
  private fuelBar = document.getElementById("fuel-bar") as HTMLElement;
  private fuelText = document.getElementById("fuel-text") as HTMLElement;
  private modeIndicator = document.getElementById("mode-indicator") as HTMLElement;
  private missionLog = document.getElementById("mission-log") as HTMLElement;
  private sprintIndicator = document.getElementById("sprint-indicator") as HTMLElement;
  private vitalsPanel = document.getElementById("panel-vitals") as HTMLElement;
  private btnPerfToggle = document.getElementById("btn-perf-toggle") as HTMLButtonElement;

  private gameStarted = false;
  private isGameOver = false;
  // One-click retry: set before reload so the next boot drops the player
  // straight back into the run (no start screen, no intro descent).
  private quickRestart = (() => {
    try {
      return sessionStorage.getItem("astra.quickrestart") === "1";
    } catch {
      return false;
    }
  })();

  // Loading text rotation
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
    this.initListeners();
    this.initStartScreen();
    this.startLoadingTextRotation();
    if (this.quickRestart) {
      try {
        sessionStorage.removeItem("astra.quickrestart");
      } catch {
        /* private browsing */
      }
      // Hide the start screen right away so there's no title-card flash
      if (this.startScreen) this.startScreen.style.display = "none";
    }
  }

  /** True when this boot came from a one-click retry. */
  public get isQuickRestart(): boolean {
    return this.quickRestart;
  }

  /** Reload into a fresh run, skipping the start screen and intro. */
  public static requestQuickRestart() {
    try {
      sessionStorage.setItem("astra.quickrestart", "1");
    } catch {
      /* private browsing */
    }
    window.location.reload();
  }

  private maybeQuickStart() {
    if (!this.quickRestart || this.gameStarted || !this.assetsLoaded) return;
    this.gameStarted = true;
    events.emit("game:start", { resume: true }); // a retry picks up at the checkpoint
    this.hideLoadingScreen();
    this.showHUD();
    this.playInitialLogs();
    import("../ecs/systems/CameraSystem").then((m) => m.skipIntro());

    // Pointer lock and AudioContext both need a user gesture, which the
    // reload consumed — arm a one-shot handler for the first click.
    const engage = () => {
      audioManager.init();
      audioManager.startAmbientDrone();
      inputManager.lockPointer();
      document.removeEventListener("click", engage);
    };
    document.addEventListener("click", engage);
    events.emit("log:message", "REDEPLOYED — CLICK TO ENGAGE CONTROLS", "warn");
  }

  private assetsLoaded = false;

  private initStartScreen() {
    const startGame = (resume: boolean) => {
      if (!this.gameStarted) {
        this.gameStarted = true;
        events.emit("game:start", { resume });
        this.startScreen.style.opacity = "0";
        
        // Initialize Audio Context on first user interaction
        audioManager.init();
        audioManager.startAmbientDrone();

        setTimeout(() => {
          this.startScreen.style.display = "none";
          
          if (this.assetsLoaded) {
            this.hideLoadingScreen();
            this.showHUD();
            this.playInitialLogs();
          } else {
            // Show loading screen
            if (this.loadingScreen) {
              this.loadingScreen.style.display = "flex";
              this.loadingScreen.style.opacity = "1";
            }
          }
          
          // Lock pointer to start the game
          inputManager.lockPointer();
        }, 600);
      }
    };

    // With a saved run, the screen offers CONTINUE / NEW RUN and a stray
    // click must not wipe the save; without one, any click begins.
    const canContinue = saves.hasProgress(activeChapter().id);
    this.buildStartOptions(canContinue, startGame);

    if (this.startScreen) {
      this.startScreen.addEventListener("click", () => {
        if (!canContinue) startGame(false);
      });
    }

    window.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && this.startScreen.style.display !== "none") {
        startGame(canContinue);
      }
    });
  }

  /** CONTINUE / NEW RUN for a saved run, and the chapter list once one is won. */
  private buildStartOptions(canContinue: boolean, startGame: (resume: boolean) => void) {
    const content = this.startScreen?.querySelector(".start-content");
    const prompt = document.getElementById("start-prompt");
    if (!content || !prompt) return;
    const chapter = activeChapter();

    const button = (label: string, className: string, onClick: () => void) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = className;
      b.textContent = label;
      b.addEventListener("click", (e) => {
        e.stopPropagation();
        onClick();
      });
      return b;
    };

    if (canContinue) {
      this.startScreen.classList.add("has-choice");
      prompt.style.display = "none";
      const options = document.createElement("div");
      options.className = "start-options";
      const cont = button("▶ CONTINUE", "start-btn primary", () => startGame(true));
      cont.id = "btn-continue";
      const where = document.createElement("div");
      where.className = "start-progress";
      where.textContent = `CHAPTER ${chapter.number} · ${describeProgress(chapter, saves.checkpoint!.status)}`;
      const fresh = button("NEW RUN", "start-btn", () => startGame(false));
      fresh.id = "btn-new-run";
      options.append(cont, where, fresh);
      content.insertBefore(options, prompt.nextSibling);
    }

    // Chapter list: appears once any chapter has been won
    if (!CHAPTERS.some((c) => saves.record(c.id)?.completed)) return;
    const list = document.createElement("div");
    list.className = "chapter-list";
    const heading = document.createElement("div");
    heading.className = "chapter-list-heading";
    heading.textContent = "CHAPTERS";
    list.appendChild(heading);
    for (const c of CHAPTERS) {
      const rec = saves.record(c.id);
      const open = isUnlocked(c);
      const num = String(c.number).padStart(2, "0");
      let state = "NOT YET PLAYED";
      if (!open) state = "LOCKED";
      else if (rec?.completed && rec.bestTime !== undefined) {
        const t = Math.round(rec.bestTime);
        state = `COMPLETE · BEST ${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`;
      }
      const row = button(`${num}  ${c.title}`, "chapter-row", () => {
        if (!open) return;
        if (c.id === chapter.id) startGame(false);
        else {
          // Another chapter means another world: reload into it
          saves.setCurrent(c.id);
          UIManager.requestQuickRestart();
        }
      });
      row.disabled = !open;
      row.title = c.tagline;
      const tag = document.createElement("span");
      tag.className = "chapter-state";
      tag.textContent = state;
      row.appendChild(tag);
      list.appendChild(row);
    }
    content.appendChild(list);
  }

  private playInitialLogs() {
    setTimeout(() => {
      events.emit("log:message", "SUIT SYSTEMS ONLINE", "info");
    }, 500);
    setTimeout(() => {
      events.emit("log:message", "MERIDIAN RELAY NETWORK DETECTED — 3 NODES, ALL DARK", "warn");
    }, 1400);
  }

  private startLoadingTextRotation() {
    setInterval(() => {
      if (this.loadingText && this.loadingScreen?.style.display !== "none") {
        this.loadingMsgIndex = (this.loadingMsgIndex + 1) % this.loadingMessages.length;
        this.loadingText.textContent = this.loadingMessages[this.loadingMsgIndex];
      }
    }, 1200);
  }

  private initListeners() {
    // 1. Loading Screen Logic
    events.on("assets:progress", (progress: number) => {
      if (this.loadingBar) {
        this.loadingBar.style.width = `${progress * 100}%`;
      }
    });

    events.on("assets:loaded", () => {
      this.assetsLoaded = true;
      if (this.gameStarted) {
        this.hideLoadingScreen();
        this.showHUD();
        this.playInitialLogs();
      }
      this.maybeQuickStart();
    });

    // 2. Oxygen updates
    events.on("player:oxygen:changed", (current: number, max: number) => {
      if (this.oxygenBar) {
        const percent = Math.max(0, (current / max) * 100);
        this.oxygenBar.style.width = `${percent}%`;

        // Update text
        if (this.oxygenText) {
          this.oxygenText.textContent = `${Math.round(percent)}%`;
        }

        // State classes only — the gradients live in the stylesheet
        if (percent < 15) {
          this.oxygenBar.classList.remove("warn");
          this.oxygenBar.classList.add("crit");
          this.modeIndicator.textContent = "CRITICAL";
          this.modeIndicator.className = "value critical";
          this.vitalsPanel?.classList.add("hud-warning");
        } else if (percent < 30) {
          this.oxygenBar.classList.remove("crit");
          this.oxygenBar.classList.add("warn");
          this.modeIndicator.textContent = "WARNING";
          this.modeIndicator.className = "value warn";
          this.vitalsPanel?.classList.remove("hud-warning");
        } else {
          this.oxygenBar.classList.remove("warn", "crit");
          this.modeIndicator.textContent = "NOMINAL";
          this.modeIndicator.className = "value nominal";
          this.vitalsPanel?.classList.remove("hud-warning");
        }
      }
    });

    // 2b. Jetpack fuel updates
    events.on("player:fuel:changed", (current: number, max: number) => {
      if (this.fuelBar) {
        const percent = Math.max(0, (current / max) * 100);
        this.fuelBar.style.width = `${percent}%`;
        if (this.fuelText) {
          this.fuelText.textContent = `${Math.round(percent)}%`;
        }
      }
    });

    // 3. Signal strength
    events.on("signal:strength:changed", (strength: number) => {
      if (this.signalBar) {
        this.signalBar.style.width = `${Math.min(100, strength)}%`;
      }
      if (this.signalText) {
        this.signalText.textContent = `${Math.round(Math.min(100, strength))}%`;
      }
    });

    // 4. Beacon collected
    events.on("beacon:collected", (_collected: number, _total: number) => {
      // Update the initial beacon line in the log
      const beaconMsgs = this.missionLog?.querySelectorAll(".beacon-count");
      beaconMsgs?.forEach((el) => el.remove());
    });

    // 5. Log messages
    events.on("log:message", (text: string, type: "info" | "warn" | "success" | "danger") => {
      this.addLogMessage(text, type);
    });

    // 6. Game over
    events.on("game:over", (reason: string) => {
      if (this.isGameOver) return;
      this.isGameOver = true;

      setTimeout(() => {
        if (this.gameOverScreen) {
          this.gameOverScreen.style.display = "flex";
          if (this.gameOverReason) {
            this.gameOverReason.textContent = reason;
          }
        }

        // Click to retry — straight back into a fresh run
        this.gameOverScreen?.addEventListener("click", () => {
          UIManager.requestQuickRestart();
        });

        // Release pointer
        document.exitPointerLock();
      }, 1500);
    });

    // 7. Mission complete — hold long enough to watch the dropship lift off,
    // then fade the debrief in over it.
    events.on("mission:complete", () => {
      setTimeout(() => {
        if (this.missionCompleteScreen) {
          this.missionCompleteScreen.style.opacity = "0";
          this.missionCompleteScreen.style.transition = "opacity 2.5s ease";
          this.missionCompleteScreen.style.display = "flex";
          void this.missionCompleteScreen.offsetHeight; // flush so the fade actually runs
          this.missionCompleteScreen.style.opacity = "1";
        }
        document.exitPointerLock();
        this.missionCompleteScreen?.addEventListener("click", () => {
          UIManager.requestQuickRestart();
        });
      }, 6500);
    });

    // 8. Pointer Lock UI
    document.addEventListener("pointerlockchange", () => {
      if (inputManager.pointerLocked) {
        this.hud?.classList.remove("paused");
      } else if (this.gameStarted) {
        this.hud?.classList.add("paused");
      }
    });

    // 8b. Damage feedback: red-violet edge vignette pulse + suit alarm
    const vignette = document.createElement("div");
    vignette.id = "damage-vignette";
    document.body.appendChild(vignette);
    let vignetteTimer: number | undefined;
    events.on("player:damaged", () => {
      vignette.classList.add("hit");
      audioManager.playDamageAlarm();
      window.clearTimeout(vignetteTimer);
      vignetteTimer = window.setTimeout(() => vignette.classList.remove("hit"), 450);
    });

    // 9. Sprint indicator
    let sprintActive = false;
    const checkSprint = () => {
      const nowSprinting = inputManager.getAction("sprint") > 0;
      if (nowSprinting !== sprintActive) {
        sprintActive = nowSprinting;
        if (this.sprintIndicator) {
          this.sprintIndicator.style.opacity = nowSprinting ? "1" : "0";
        }
      }
      requestAnimationFrame(checkSprint);
    };
    checkSprint();

    // 10. Quality preset cycle (HIGH → MEDIUM → LOW)
    if (this.btnPerfToggle) {
      const paint = () => {
        const q = renderer.quality;
        this.btnPerfToggle.textContent = `QUALITY: ${q.toUpperCase()}`;
        this.btnPerfToggle.classList.toggle("degraded", q !== "high");
      };
      // Track restored/auto-detected tier changes (auto-detect can step the
      // quality down ~20s into a run — the label must follow)
      let shown = renderer.quality;
      setInterval(() => {
        if (renderer.quality !== shown) {
          shown = renderer.quality;
          paint();
        }
      }, 2000);
      setTimeout(paint, 1200);

      this.btnPerfToggle.addEventListener("click", (e) => {
        e.stopPropagation();
        const next =
          renderer.quality === "high" ? "medium" : renderer.quality === "medium" ? "low" : "high";
        renderer.setQuality(next);
        paint();
        audioManager.playUIClick();
      });
    }
  }

  private addLogMessage(text: string, type: string) {
    if (!this.missionLog) return;

    const msg = document.createElement("div");
    msg.className = `msg ${type}`;
    msg.textContent = text;
    this.missionLog.appendChild(msg);

    // Scroll to bottom
    this.missionLog.scrollTop = this.missionLog.scrollHeight;

    // Limit messages
    while (this.missionLog.children.length > 12) {
      this.missionLog.removeChild(this.missionLog.firstChild!);
    }

    // Auto-fade old messages
    setTimeout(() => {
      msg.style.opacity = "0.4";
    }, 8000);
  }

  public hideLoadingScreen() {
    if (this.loadingScreen) {
      this.loadingScreen.style.opacity = "0";
      setTimeout(() => {
        this.loadingScreen.style.display = "none";
      }, 800);
    }
  }

  public showHUD() {
    if (this.hud) {
      this.hud.style.opacity = "1";
    }
  }
}

export const uiManager = new UIManager();

/** True when this boot came from a one-click retry (checkpoint resume). */
export function wasQuickRestart(): boolean {
  return uiManager.isQuickRestart;
}
