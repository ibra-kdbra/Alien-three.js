import { mergeSettings } from "./SettingsMerge";

/**
 * Gameplay settings (separate from camera feel): assist mode softens the
 * survival pressure without changing the mission — slower O₂ loss, gentler
 * creature damage, a longer storm countdown. Persisted like the camera
 * settings and edited live from the same panel.
 */

export interface GameSettingsData {
  assist: boolean;
  /** One-time control prompts during play. */
  hints: boolean;
  /** No glitch, scanline or pulse effects in the interface. */
  reduceMotion: boolean;
  /** A line under the crosshair for the sounds that warn of danger, with where they came from. */
  captions: boolean;
  /** The HUD and menus, ×0.85–1.4 on top of the size that follows the window. */
  uiSize: number;
  /** Controller only: the stick slows over a target and follows it a little. */
  aimAssist: boolean;
  /** Volumes, 0–1: everything, the music (drone, melody, fight beat), and effects. */
  masterVolume: number;
  musicVolume: number;
  effectsVolume: number;
}

const DEFAULTS: GameSettingsData = {
  assist: false,
  hints: true,
  reduceMotion: false,
  captions: false,
  uiSize: 1,
  aimAssist: true,
  masterVolume: 1,
  musicVolume: 1,
  effectsVolume: 1,
};
const STORAGE_KEY = "astra.game.v1";
const unit = { min: 0, max: 1 };
const LIMITS = { masterVolume: unit, musicVolume: unit, effectsVolume: unit, uiSize: { min: 0.85, max: 1.4 } };

function load(): GameSettingsData {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) return mergeSettings(DEFAULTS, JSON.parse(raw), LIMITS);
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

/** A storm countdown of `seconds`, assist-adjusted. */
export function evacSecondsTotal(seconds: number): number {
  return gameSettings.assist ? seconds + 60 : seconds;
}
