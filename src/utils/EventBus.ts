import EventEmitter from "eventemitter3";

// Define the events that can be emitted across the game
export interface GameEvents {
  "assets:progress": (progress: number) => void;
  "assets:loaded": () => void;
  /** The planet, sites and player exist and the shaders are compiled. */
  "world:ready": () => void;

  // Gameplay Events
  "player:jump": () => void;
  "player:land": (impactSpeed: number) => void;
  /** A foot came down, at this ground speed (m/s). */
  "player:footstep": (speed?: number) => void;
  "pickup:collected": (amount: number) => void;
  "player:health:changed": (current: number, max: number) => void;
  "player:oxygen:changed": (current: number, max: number) => void;
  "player:sprint:start": () => void;
  "player:sprint:stop": () => void;
  "entity:destroyed": (entityId: number) => void;

  // Beacon Events
  "beacon:collected": (count: number, total: number, relay: number) => void;
  "signal:strength:changed": (strength: number) => void;

  // Mission Events
  "mission:complete": () => void;
  "mission:failed": (reason: string) => void;
  "datapad:collected": (loreIndex: number) => void;
  "creature:killed": () => void;
  /** A beam went into a flaring core (spitter, pillar). */
  "creature:corehit": (kind: string) => void;
  /** O₂ lost to an attack; `source` is where it came from (for the direction ring). */
  "player:damaged": (amount: number, source?: { x: number; y: number; z: number }) => void;
  /** A one-off O₂ change worth showing as a chip (+25 relay, −8 bolt). */
  "o2:delta": (amount: number) => void;
  "scanner:ping": () => void;
  /** A sound worth a caption (Settings → captions): what it is, and where from. */
  "sound:caption": (text: string, source?: { x: number; y: number; z: number }) => void;
  /** The interface size setting changed. */
  "ui:size": () => void;
  /** The Warden enters a phase (2: pillars, 3: storm). */
  "warden:phase": (phase: number) => void;
  /** Phase 2: a shockwave left the Warden; one passed the player without touching them. */
  "warden:quake": () => void;
  "warden:quakecleared": () => void;
  /** Phase 3: it began to draw breath; a pulse or charged shot made it choke. */
  "warden:inhale": () => void;
  "warden:choke": () => void;
  /** The sonar was jammed (mites in range). */
  "scanner:jammed": () => void;
  /** The sonar wave reached something worth a codex entry. */
  "scanner:found": (kind: string) => void;
  "shard:collected": () => void;
  /** Unlock a codex entry directly (story beats). */
  "codex:unlock": (id: string) => void;
  /** The player used a cutter tool ("pulse", "charge"). */
  "tool:used": (tool: "pulse" | "charge" | "tether") => void;
  /** The simulation froze or resumed (pause menu, deploy screen). */
  "pause:changed": (paused: boolean) => void;
  /** Draw the eye to the objective banner (storm warnings). */
  "hud:flash": () => void;
  "creature:shatter": (pos: { x: number; y: number; z: number }, kind: string) => void;
  "brute:slam": (pos: { x: number; y: number; z: number }) => void;
  /** A real hit on the suit (8 O₂ or more): the shake, the thud, the grace window. */
  "player:hit": (amount: number, from: { x: number; y: number; z: number }) => void;
  /** A creature broke the surface (dust where it comes up). */
  "creature:surface": (pos: { x: number; y: number; z: number }, kind: string) => void;
  "player:fired": () => void;
  /** The player caught a ledge and is hauling up (how high it was, m). */
  "player:mantle": (height: number) => void;
  /** The player started a dodge roll. */
  "player:dodge": () => void;
  /** An attack passed through the roll's invulnerable window. */
  "player:evaded": (pos: { x: number; y: number; z: number }) => void;
  /** A fight started (an engaged creature close) or ended (a few calm seconds). */
  "fight:changed": (on: boolean) => void;

  // Game State
  /** `resume`: continue from the saved checkpoint instead of a new run. */
  "game:start": (opts?: { resume?: boolean }) => void;
  "game:started": () => void;
  "game:over": (reason: string) => void;
  "game:restart": () => void;

  // UI
  "log:message": (text: string, type: "info" | "warn" | "success" | "danger") => void;
}

class EventBus extends EventEmitter<GameEvents> {}

// Singleton instance
export const events = new EventBus();
