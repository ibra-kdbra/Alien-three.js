import EventEmitter from "eventemitter3";

// Define the events that can be emitted across the game
export interface GameEvents {
  "assets:progress": (progress: number) => void;
  "assets:loaded": () => void;

  // Gameplay Events
  "player:jump": () => void;
  "player:land": (impactSpeed: number) => void;
  "player:footstep": () => void;
  "pickup:collected": (amount: number) => void;
  "player:health:changed": (current: number, max: number) => void;
  "player:oxygen:changed": (current: number, max: number) => void;
  "player:fuel:changed": (current: number, max: number) => void;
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
  "player:damaged": (amount: number) => void;
  "creature:shatter": (pos: { x: number; y: number; z: number }, kind: string) => void;
  "brute:slam": (pos: { x: number; y: number; z: number }) => void;
  "player:fired": () => void;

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
