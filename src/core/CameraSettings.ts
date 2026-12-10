import { mergeSettings } from "./SettingsMerge";

/**
 * Player-tunable camera settings, persisted to localStorage and edited live
 * through the in-game settings panel (C key). CameraSystem reads this object
 * every frame, so slider changes apply instantly.
 */

export interface CameraSettingsData {
  /** Mouse look multiplier (1.0 = default feel). */
  sensitivity: number;
  invertY: boolean;
  /** Base field of view in degrees (speed/jetpack kicks add on top). */
  fov: number;
  /** Explore-mode camera boom length in meters. */
  distance: number;
  /** 0 = raw 1:1 mouse, 1 = heavily damped cinematic look. */
  smoothing: number;
  /** Landing/impact screen shake (also gates the landing dip + fire kick). */
  shake: boolean;
  /** Walk/sprint head bob and strafe lean. */
  bob: boolean;
}

export const CAMERA_DEFAULTS: CameraSettingsData = {
  sensitivity: 1.0,
  invertY: false,
  fov: 64, // vertical: about 95° across a 16:9 screen (72 was 104°)
  distance: 4.6,
  // Raw 1:1 look by default: the old 0.35 took 9 frames (150 ms) to finish
  // a flick, which read as input lag on every turn and every aim correction
  smoothing: 0,
  shake: true,
  bob: true,
};

export const CAMERA_LIMITS = {
  sensitivity: { min: 0.2, max: 3.0, step: 0.05 },
  fov: { min: 60, max: 95, step: 1 },
  distance: { min: 3.0, max: 9.0, step: 0.25 },
  smoothing: { min: 0, max: 1, step: 0.05 },
} as const;

const STORAGE_KEY = "astra.camera.v2";
const LEGACY_KEY = "astra.camera.v1";

function load(): CameraSettingsData {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) return mergeSettings(CAMERA_DEFAULTS, JSON.parse(raw), CAMERA_LIMITS);
    // v1 settings carry over, except values left at the old defaults
    // (smoothed look, the long boom), which move to the new ones
    const legacy = localStorage.getItem(LEGACY_KEY);
    if (legacy) {
      const old = JSON.parse(legacy) as Partial<CameraSettingsData>;
      if (old.smoothing === 0.35) delete old.smoothing;
      if (old.distance === 5.5) delete old.distance;
      return mergeSettings(CAMERA_DEFAULTS, old, CAMERA_LIMITS);
    }
  } catch {
    // Corrupt/blocked storage falls back to defaults.
  }
  return { ...CAMERA_DEFAULTS };
}

export const cameraSettings: CameraSettingsData = load();

export function saveCameraSettings() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(cameraSettings));
  } catch {
    // Storage may be unavailable (private mode); settings stay session-only.
  }
}

export function resetCameraSettings() {
  Object.assign(cameraSettings, CAMERA_DEFAULTS);
  saveCameraSettings();
}
