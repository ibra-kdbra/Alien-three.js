import * as THREE from "three";
import { activeChapter } from "../../campaign";
import { getPit } from "../factories/PlanetFactory";
import { windbreakPositions } from "../factories/SiteFactory";
import { gameState } from "../../core/GameState";
import { events } from "../../utils/EventBus";

/**
 * The storm as terrain (Chapter 4). The Heart breathes: a lull, then a gust
 * that blows outward from it. A gust pushes the player, thickens the haze
 * and hides what moves in it; the lee of heavy rock is shelter. The cycle
 * is the clock the player plans around (the HUD shows it).
 *
 * Gusts are an extra movement each tick, not a force folded into the
 * player's own velocity, so they push steadily instead of building speed.
 */

const RISE = 2.5;
const FALL = 2.5;
const R = 200;

const cfg = activeChapter().world.wind;

export const wind = {
  enabled: !!cfg,
  /** The network went dark: no more breaths. */
  calm: false,
  phase: "lull" as "lull" | "rising" | "gust" | "falling",
  /** 0 still … 1 full gust. */
  strength: 0,
  /** Seconds until the next gust peaks (0 during one). */
  toGust: cfg ? cfg.lull : 0,
  /** Seconds of gust left (0 outside one). */
  gustLeft: 0,
  period: cfg ? cfg.lull + RISE + cfg.gust + FALL : 0,
};

/** Seconds into the run: the first breath is the HUD's countdown from BEGIN. */
let t = 0;
events.on("game:start", () => (t = 0));
const _away = new THREE.Vector3();
const _to = new THREE.Vector3();

export function updateWindSystem(dt: number) {
  if (!cfg) return;
  if (wind.calm) {
    wind.strength = Math.max(0, wind.strength - dt * 0.5);
    wind.phase = "lull";
    wind.toGust = 0;
    wind.gustLeft = 0;
    return;
  }
  // The title runs the world but not the storm's clock
  if (gameState.isPlaying) t += dt;
  const c = t % wind.period;
  const g0 = cfg.lull;
  const g1 = g0 + RISE;
  const g2 = g1 + cfg.gust;
  if (c < g0) {
    wind.phase = "lull";
    wind.strength = 0;
    wind.toGust = g1 - c;
    wind.gustLeft = 0;
  } else if (c < g1) {
    if (wind.phase === "lull" && gameState.isPlaying) {
      events.emit("sound:caption", "Wind rising from the Heart", { x: cfg.from.x * R, y: cfg.from.y * R, z: cfg.from.z * R });
    }
    wind.phase = "rising";
    wind.strength = (c - g0) / RISE;
    wind.toGust = g1 - c;
    wind.gustLeft = 0;
  } else if (c < g2) {
    wind.phase = "gust";
    wind.strength = 1;
    wind.toGust = 0;
    wind.gustLeft = g2 - c;
  } else {
    wind.phase = "falling";
    wind.strength = 1 - (c - g2) / FALL;
    wind.toGust = wind.period - c + g1;
    wind.gustLeft = 0;
  }
}

/** A gust is blowing hard enough to matter (sight drops, the haze closes). */
export function windGusting(): boolean {
  return wind.enabled && wind.strength > 0.5;
}

/** How much of the gust reaches `pos` (0–1, after distance and shelter). */
const _felt = new THREE.Vector3();
export function windFeltAt(pos: THREE.Vector3): number {
  if (!cfg) return 0;
  const push = windAt(pos, _felt);
  return push ? Math.min(1, push.length() / cfg.strength) : 0;
}

/** Test hook: jump the cycle to `seconds` into it. */
export function setWindTime(seconds: number) {
  t = seconds;
}

/**
 * The wind's push at `pos` (m/s, along the surface), or null if none:
 * outward from the Heart, fading with distance, still in the vent's eye,
 * and cut to a tenth in the lee of a windbreak.
 */
export function windAt(pos: THREE.Vector3, out: THREE.Vector3): THREE.Vector3 | null {
  if (!cfg || wind.strength <= 0.01) return null;
  const up = _to.copy(pos).normalize();
  const metres = Math.acos(THREE.MathUtils.clamp(up.dot(cfg.from), -1, 1)) * R;
  const pit = getPit();
  const eye = pit ? pit.floor + 2 : 6;
  if (metres < eye || metres > cfg.reach + 40) return null;
  const falloff = Math.min(1, (metres - eye) / 6) * (1 - THREE.MathUtils.smoothstep(metres, cfg.reach, cfg.reach + 40));
  _away.copy(up).sub(cfg.from).projectOnPlane(up);
  if (_away.lengthSq() < 1e-8) return null;
  _away.normalize();
  let shelter = 1;
  for (const b of windbreakPositions()) {
    const d = b.distanceTo(pos);
    if (d > 9) continue;
    // The rock is upwind of the player: they're in its lee
    const toRock = b.clone().sub(pos).projectOnPlane(up).normalize();
    if (toRock.dot(_away) < -0.35) shelter = Math.min(shelter, 0.1);
  }
  return out.copy(_away).multiplyScalar(cfg.strength * wind.strength * falloff * shelter);
}
