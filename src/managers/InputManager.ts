import { events } from "../utils/EventBus";
import { keyMapOf, keyName, mergeBindings, rebind, type BindableAction, type Bindings } from "../core/KeyBindings";

const KEYS_STORAGE = "astra.keys.v1";

function loadBindings(): Bindings {
  try {
    const raw = localStorage.getItem(KEYS_STORAGE);
    return mergeBindings(raw ? JSON.parse(raw) : null);
  } catch {
    return mergeBindings(null); // corrupt or blocked storage: the defaults
  }
}

// Simple Input Action mapping
export type InputAction =
  | "move_forward"
  | "move_backward"
  | "move_left"
  | "move_right"
  | "jump"
  | "sprint"
  | "action"
  | "free_look"
  | "camera_mode"
  | "scanner"
  | "fire"
  | "pause"
  /** Gamepad A as a menu button (A also jumps in play). */
  | "confirm"
  /** Hold to charge the cutter (RMB, LB). */
  | "charge"
  /** Short-range stun (Q, RB). */
  | "pulse"
  /** Roll out of the way (X, B). */
  | "dodge"
  /** Menus: move the focus, step a slider, go back, change tab. */
  | "ui_up"
  | "ui_down"
  | "ui_left"
  | "ui_right"
  | "back"
  | "tab_prev"
  | "tab_next";

/** What the player last touched: hints show that device's buttons. */
export type InputDevice = "keyboard" | "gamepad";

const LOOK_DEAD = 0.14;
/** Left stick: a radial dead zone, rescaled so the push starts from zero. */
const MOVE_DEAD = 0.15;
const MOVE_OUTER = 0.05;
const LOOK_CURVE = 1.7;

export class InputManager {
  private keys: Record<string, boolean> = {};

  // The keyboard's bindings (rebindable in the Controls tab) and the
  // key → action lookup built from them
  private bindings: Bindings = loadBindings();
  private keyMap: Record<string, InputAction> = keyMapOf(this.bindings);
  private bindingListeners: Array<() => void> = [];

  /** The key bound to `action`, as printed on it ("Q", "SPACE"). */
  public keyLabel(action: BindableAction): string {
    return keyName(this.bindings[action][0]);
  }

  /**
   * Text with the player's own keys in it: "{scanner}" becomes "F" (or
   * whatever sonar is bound to), "{jump}" "SPACE". Feed lines, tips and the
   * journal are written with these, so a rebound key is never misnamed.
   */
  public keyed(text: string): string {
    return text.replace(/\{(\w+)\}/g, (all, action: string) =>
      action in this.bindings ? this.keyLabel(action as BindableAction) : all,
    );
  }

  /** Bind `code` to `action` (swapping with whatever had it). False if the key is reserved. */
  public rebind(action: BindableAction, code: string): boolean {
    const next = rebind(this.bindings, action, code);
    if (!next) return false;
    this.applyBindings(next);
    return true;
  }

  public resetBindings() {
    this.applyBindings(mergeBindings(null));
  }

  /** Called whenever a binding changes (labels repaint). */
  public onBindingsChange(fn: () => void) {
    this.bindingListeners.push(fn);
  }

  private applyBindings(b: Bindings) {
    this.bindings = b;
    this.keyMap = keyMapOf(b);
    this.keys = {}; // nothing held under an old binding
    try {
      localStorage.setItem(KEYS_STORAGE, JSON.stringify(b));
    } catch {
      /* private mode: this session only */
    }
    this.bindingListeners.forEach((fn) => fn());
  }

  constructor() {
    window.addEventListener("keydown", (e) => this.onKeyDown(e));
    window.addEventListener("keyup", (e) => this.onKeyUp(e));

    // Mouse setup
    document.addEventListener("pointerlockchange", this.onPointerLockChange);
    document.addEventListener("mousemove", this.onMouseMove);
    document.addEventListener("mousedown", () => this.setDevice("keyboard"));
    document.addEventListener("wheel", this.onWheel, { passive: true });
    document.addEventListener("mousedown", (e) => {
      // Fire only counts in-game (pointer locked), never on menus
      if (e.button === 0 && this.pointerLocked) {
        this.fireHeld = true;
        this.pressedActions.add("fire");
      }
    });
    document.addEventListener("mouseup", (e) => {
      if (e.button === 0) this.fireHeld = false;
      if (e.button === 2) this.chargeHeld = false;
    });
    // Right mouse charges the cutter; no context menu in play
    document.addEventListener("mousedown", (e) => {
      if (e.button === 2 && this.pointerLocked) this.chargeHeld = true;
    });
    document.addEventListener("contextmenu", (e) => {
      if (this.pointerLocked) e.preventDefault();
    });

    // A key let go in another window never sends its key-up here, and a
    // press made on a menu belongs to the menu: start every stretch of play
    // with nothing held and nothing queued
    window.addEventListener("blur", () => this.clearTransient());
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) this.clearTransient();
    });
    events.on("pause:changed", () => this.clearTransient());
    events.on("game:start", () => this.clearTransient());

    // Auto lock on canvas click
    document.addEventListener("click", (e) => {
      if ((e.target as HTMLElement).tagName.toLowerCase() === "canvas") {
        this.lockPointer();
      }
    });
  }

  /** The device the player used last. */
  public lastDevice: InputDevice = "keyboard";
  private deviceListeners: Array<(d: InputDevice) => void> = [];

  public onDeviceChange(fn: (d: InputDevice) => void) {
    this.deviceListeners.push(fn);
  }

  private setDevice(d: InputDevice) {
    if (d === this.lastDevice) return;
    this.lastDevice = d;
    this.deviceListeners.forEach((fn) => fn(d));
  }

  private onKeyDown(event: KeyboardEvent) {
    this.setDevice("keyboard");
    this.keys[event.code] = true;
    if (!event.repeat) {
      const action = this.keyMap[event.code];
      if (action) this.pressedActions.add(action);
    }
  }

  // Actions pressed since they were last consumed (edge detection).
  private pressedActions = new Set<InputAction>();

  /**
   * Returns true exactly once per physical key press. Use for toggles and
   * buffered actions (jump); use getAction() for held state.
   */
  public consumePressed(action: InputAction): boolean {
    if (this.pressedActions.has(action)) {
      this.pressedActions.delete(action);
      return true;
    }
    return false;
  }

  private onKeyUp(event: KeyboardEvent) {
    this.keys[event.code] = false;
  }

  /** Forget every held key and button and every unconsumed press. */
  public clearTransient() {
    for (const code in this.keys) this.keys[code] = false;
    this.pressedActions.clear();
    this.fireHeld = false;
    this.chargeHeld = false;
    this.resetMouseDelta();
  }

  // Mouse handling
  public pointerLocked: boolean = false;
  private fireHeld = false;
  private chargeHeld = false;
  private gamepadCharge = false;

  // --- Gamepad (standard mapping): left stick move, right stick look,
  // A jump/jetpack, RT fire, LT/L3 sprint, X interact, Y camera ---
  public gamepadConnected = false;
  private gamepadDir = { x: 0, z: 0 };
  /** The right stick after its dead zone and curve, each axis −1..1. */
  public padLook = { x: 0, y: 0 };
  private gamepadFire = false;
  private gamepadJumpHeld = false;
  private gamepadSprintHeld = false;
  private gamepadPrevButtons: boolean[] = [];
  private stickDir: InputAction | null = null;
  private stickRepeatAt = 0;

  /** Called once per render frame by the engine (gamepads are poll-only). */
  public pollGamepad() {
    const pads = navigator.getGamepads?.() ?? [];
    const pad = pads.find((p) => p && p.mapping === "standard") ?? pads.find((p) => p);
    if (!pad) {
      if (this.gamepadConnected) {
        this.gamepadConnected = false;
        this.gamepadDir = { x: 0, z: 0 };
        this.padLook.x = this.padLook.y = 0;
        this.gamepadFire = this.gamepadJumpHeld = this.gamepadSprintHeld = false;
      }
      return;
    }
    this.gamepadConnected = true;

    if (
      pad.buttons.some((b) => b?.pressed) ||
      pad.axes.some((a) => Math.abs(a) > 0.5)
    ) {
      this.setDevice("gamepad");
    }
    // Left stick: radial (an axial dead zone snapped diagonals to the axes),
    // and rescaled past it so a slight push is a slow walk, not a jump to 18%
    const lx = pad.axes[0] ?? 0;
    const ly = pad.axes[1] ?? 0;
    const lm = Math.hypot(lx, ly);
    if (lm < MOVE_DEAD) this.gamepadDir = { x: 0, z: 0 };
    else {
      const k = Math.min(1, (lm - MOVE_DEAD) / (1 - MOVE_DEAD - MOVE_OUTER)) / lm;
      this.gamepadDir = { x: lx * k, z: ly * k };
    }

    // Right stick: a deflection, which the camera turns into a turn rate
    // (it used to be added per frame like mouse pixels, so the view turned
    // faster the higher the frame rate). Radial dead zone, a little outer
    // dead zone so a worn stick still reaches full, and a curve: small
    // movements aim finely, a full push still turns fast.
    const rx = pad.axes[2] ?? 0;
    const ry = pad.axes[3] ?? 0;
    const m = Math.hypot(rx, ry);
    if (m < LOOK_DEAD) {
      this.padLook.x = this.padLook.y = 0;
    } else {
      const k = Math.pow(Math.min(1, (m - LOOK_DEAD) / (1 - LOOK_DEAD - 0.03)), LOOK_CURVE) / m;
      this.padLook.x = rx * k;
      this.padLook.y = ry * k;
    }

    const btn = (i: number) => !!pad.buttons[i]?.pressed;
    this.gamepadFire = btn(7); // RT
    this.gamepadCharge = btn(4); // LB
    this.gamepadJumpHeld = btn(0); // A
    this.gamepadSprintHeld = btn(6) || btn(10); // LT or L3

    // Edge-triggered buttons map onto the same pressed-action set as keys
    const edgeMap: Array<[number, InputAction]> = [
      [0, "jump"],
      [0, "confirm"],
      [2, "action"], // X
      [3, "camera_mode"], // Y
      [8, "scanner"], // Select
      [9, "pause"], // Start
      [5, "pulse"], // RB
      [1, "dodge"], // B
      [12, "ui_up"],
      [13, "ui_down"],
      [14, "ui_left"],
      [15, "ui_right"],
      [1, "back"],
      [4, "tab_prev"],
      [5, "tab_next"],
    ];
    for (const [i, action] of edgeMap) {
      if (btn(i) && !this.gamepadPrevButtons[i]) this.pressedActions.add(action);
    }
    this.gamepadPrevButtons = pad.buttons.map((b) => !!b?.pressed);

    // The left stick works menus like a D-pad, repeating while held
    const sx = pad.axes[0] ?? 0;
    const sy = pad.axes[1] ?? 0;
    const dir: InputAction | null =
      Math.abs(sy) > 0.6 ? (sy < 0 ? "ui_up" : "ui_down") : Math.abs(sx) > 0.6 ? (sx < 0 ? "ui_left" : "ui_right") : null;
    const now = performance.now();
    if (dir && (dir !== this.stickDir || now >= this.stickRepeatAt)) {
      this.pressedActions.add(dir);
      this.stickRepeatAt = now + (dir === this.stickDir ? 120 : 380);
    }
    this.stickDir = dir;
  }
  // Accumulate mouse movement between frames (don't overwrite!)
  public mouseDelta = { x: 0, y: 0 };
  public scrollDelta = 0;

  public lockPointer() {
    // Already held: asking again drops it for a moment, and the pause menu
    // reads that drop as the player pressing Esc
    if (document.pointerLockElement === document.body) return;
    // Modern browsers return a promise that rejects without a fresh user
    // gesture (a slow frame can outlast the click). Not an error: the next
    // click on the canvas locks it. (Asking for raw "unadjusted" movement
    // was tried and dropped: where it is unsupported the rejected request
    // still spends the click's activation, so a plain retry fails and the
    // player has to click twice.)
    const request = document.body.requestPointerLock() as unknown as Promise<void> | undefined;
    request?.catch?.(() => {});
  }

  private onPointerLockChange = () => {
    this.pointerLocked = document.pointerLockElement === document.body;
  };

  private onMouseMove = (event: MouseEvent) => {
    if (this.pointerLocked) {
      // Accumulate — multiple mousemove events can fire per frame
      this.mouseDelta.x += event.movementX || 0;
      this.mouseDelta.y += event.movementY || 0;
    }
  };

  private onWheel = (event: WheelEvent) => {
    this.scrollDelta += event.deltaY;
  };

  public resetMouseDelta() {
    this.mouseDelta.x = 0;
    this.mouseDelta.y = 0;
    this.scrollDelta = 0;
  }

  // Returns 0 or 1 for now (sticks are handled in getDirection)
  public getAction(action: InputAction): number {
    if (action === "fire")
      return (this.fireHeld && this.pointerLocked) || this.gamepadFire ? 1.0 : 0.0;
    if (action === "charge")
      return (this.chargeHeld && this.pointerLocked) || this.gamepadCharge ? 1.0 : 0.0;
    if (action === "jump" && this.gamepadJumpHeld) return 1.0;
    if (action === "sprint" && this.gamepadSprintHeld) return 1.0;
    for (const [key, mappedAction] of Object.entries(this.keyMap)) {
      if (mappedAction === action && this.keys[key]) {
        return 1.0;
      }
    }
    return 0.0;
  }

  // Returns a normalized direction vector (x, y)
  public getDirection(): { x: number; z: number } {
    // Analog stick wins when deflected (keeps its magnitude for slow walks)
    const gx = this.gamepadDir.x;
    const gz = this.gamepadDir.z;
    const gLen = Math.sqrt(gx * gx + gz * gz);
    if (gLen > 0.01) {
      const clamp = Math.min(1, gLen);
      return { x: (gx / gLen) * clamp, z: (gz / gLen) * clamp };
    }

    const forward =
      this.getAction("move_forward") - this.getAction("move_backward");
    const right = this.getAction("move_right") - this.getAction("move_left");

    // Normalize to prevent faster diagonal movement
    const length = Math.sqrt(forward * forward + right * right);
    if (length > 0) {
      return { x: right / length, z: -forward / length }; // -z is forward in Three.js
    }
    return { x: 0, z: 0 };
  }
}

export const inputManager = new InputManager();
