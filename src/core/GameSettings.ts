import { EVAC_SECONDS } from "./MissionData";

/**
 * Gameplay settings (separate from camera feel): assist mode softens the
 * survival pressure without changing the mission — slower O₂ loss, gentler
 * creature damage, a longer storm countdown. Persisted like the camera
 * settings and edited live from the same panel.
 */

export interface GameSettingsData {
  assist: boolean;
}

const DEFAULTS: GameSettingsData = { assist: false };
const STORAGE_KEY = "astra.game.v1";

function load(): GameSettingsData {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) return { ...DEFAULTS, ...JSON.parse(raw) };
  } catch {
    /* corrupt/blocked storage → defaults */
  }
  return { ...DEFAULTS };
}

export const gameSettings: GameSettingsData = load();

export function saveGameSettings() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(gameSettings));
  } catch {
    /* private mode: session-only */
  }
}

/** Multiplier on every source of O₂ loss (drain, creatures, bolts, slams). */
export function damageMultiplier(): number {
  return gameSettings.assist ? 0.6 : 1.0;
}

/** Act III storm countdown, assist-adjusted. */
export function evacSecondsTotal(): number {
  return gameSettings.assist ? EVAC_SECONDS + 60 : EVAC_SECONDS;
}
