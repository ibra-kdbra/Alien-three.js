/**
 * The keyboard's bindings: which keys do what. Players rebind them in the
 * pause menu's Controls tab, and every prompt and label in the game reads
 * its key from here, so what the screen says is what the key does.
 *
 * Pure (no storage, no DOM): the input manager loads and saves them.
 */

export type BindableAction =
  | "move_forward"
  | "move_backward"
  | "move_left"
  | "move_right"
  | "jump"
  | "sprint"
  | "action"
  | "scanner"
  | "pulse"
  | "dodge"
  | "camera_mode"
  | "free_look";

export type Bindings = Record<BindableAction, string[]>;

/** In the order the Controls tab lists them, with what the controller does. */
export const BINDABLE: { action: BindableAction; label: string; pad: string }[] = [
  { action: "move_forward", label: "Move forward", pad: "Left stick" },
  { action: "move_backward", label: "Move back", pad: "Left stick" },
  { action: "move_left", label: "Move left", pad: "Left stick" },
  { action: "move_right", label: "Move right", pad: "Left stick" },
  { action: "sprint", label: "Sprint (burns O₂)", pad: "LT / L3" },
  { action: "jump", label: "Jump · climb a ledge · jetpack (hold)", pad: "A" },
  { action: "dodge", label: "Roll (attacks pass through)", pad: "B" },
  { action: "pulse", label: "Pulse (stun, shove)", pad: "RB" },
  { action: "action", label: "Tether (climb, drag a creature)", pad: "X" },
  { action: "scanner", label: "Sonar ping", pad: "Select" },
  { action: "camera_mode", label: "Camera mode", pad: "Y" },
  { action: "free_look", label: "Free look", pad: "" },
];

export const DEFAULT_KEYS: Bindings = {
  move_forward: ["KeyW"],
  move_backward: ["KeyS"],
  move_left: ["KeyA"],
  move_right: ["KeyD"],
  jump: ["Space"],
  sprint: ["ShiftLeft", "ShiftRight"],
  action: ["KeyE"],
  scanner: ["KeyF"],
  pulse: ["KeyQ"],
  dodge: ["KeyX"],
  camera_mode: ["KeyV"],
  free_look: ["AltLeft"],
};

/** Keys that stay what they are: pause (Esc, C), confirm (Enter), focus (Tab). */
export const RESERVED = new Set(["Escape", "KeyC", "Enter", "Tab"]);

const ACTIONS = Object.keys(DEFAULT_KEYS) as BindableAction[];

function copy(b: Bindings): Bindings {
  const out = {} as Bindings;
  for (const a of ACTIONS) out[a] = [...b[a]];
  return out;
}

/**
 * Bindings read back from storage, trusted action by action: a list of key
 * codes, none reserved, none already taken by an action listed earlier.
 * Anything else falls back to the default for that action.
 */
export function mergeBindings(stored: unknown): Bindings {
  const out = copy(DEFAULT_KEYS);
  if (!stored || typeof stored !== "object") return out;
  const src = stored as Record<string, unknown>;
  const taken = new Set<string>();
  for (const a of ACTIONS) {
    const v = src[a];
    const ok =
      Array.isArray(v) &&
      v.length > 0 &&
      v.every((k) => typeof k === "string" && k.length > 0 && !RESERVED.has(k) && !taken.has(k));
    out[a] = ok ? [...(v as string[])] : [...DEFAULT_KEYS[a]].filter((k) => !taken.has(k));
    for (const k of out[a]) taken.add(k);
  }
  return out;
}

/**
 * Bind `code` to `action` (as its only key). If another action had that
 * key, it takes this action's old key instead, so nothing is left unbound.
 * Null if the key is reserved.
 */
export function rebind(b: Bindings, action: BindableAction, code: string): Bindings | null {
  if (RESERVED.has(code)) return null;
  const next = copy(b);
  const old = next[action];
  for (const a of ACTIONS) {
    if (a === action || !next[a].includes(code)) continue;
    next[a] = next[a].filter((k) => k !== code);
    if (next[a].length === 0) next[a] = old.filter((k) => !next[a].includes(k)).slice(0, 1);
  }
  next[action] = [code];
  return next;
}

/** Key code → action, for the input manager's lookups. */
export function keyMapOf(b: Bindings): Record<string, BindableAction> {
  const map: Record<string, BindableAction> = {};
  for (const a of ACTIONS) for (const k of b[a]) map[k] = a;
  return map;
}

const NAMES: Record<string, string> = {
  Space: "SPACE",
  ShiftLeft: "SHIFT",
  ShiftRight: "R-SHIFT",
  ControlLeft: "CTRL",
  ControlRight: "R-CTRL",
  AltLeft: "ALT",
  AltRight: "R-ALT",
  MetaLeft: "META",
  MetaRight: "META",
  CapsLock: "CAPS",
  Backspace: "BKSP",
  ArrowUp: "↑",
  ArrowDown: "↓",
  ArrowLeft: "←",
  ArrowRight: "→",
  Backquote: "`",
  Minus: "-",
  Equal: "=",
  BracketLeft: "[",
  BracketRight: "]",
  Backslash: "\\",
  Semicolon: ";",
  Quote: "'",
  Comma: ",",
  Period: ".",
  Slash: "/",
};

/** A key code as it is printed on the key: "KeyQ" → "Q", "ShiftLeft" → "SHIFT". */
export function keyName(code: string): string {
  if (NAMES[code]) return NAMES[code];
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit[0-9]$/.test(code)) return code.slice(5);
  if (/^Numpad/.test(code)) return `NUM ${code.slice(6).toUpperCase()}`;
  if (/^F[0-9]{1,2}$/.test(code)) return code;
  return code.toUpperCase();
}
