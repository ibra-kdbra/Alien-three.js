import { events } from "../utils/EventBus";

/**
 * Hit-stop and slow motion. The fixed-step simulation is fed real time
 * scaled by this: a kill holds the world still for a few frames (the hit
 * lands), a roll through an attack slows it for a breath (the near miss
 * reads). The render side keeps running on real time, so sparks, dust and
 * the camera move through the hold — only the world stops.
 */
const state = {
  hold: 0, // real seconds left of the freeze
  slow: 0, // real seconds left of the slow motion
  slowScale: 1,
  /** Test harnesses step tick by tick and switch this off. */
  enabled: true,
};
export const timeScale = state;

/** Freeze the world for `seconds` of real time (longest request wins). */
export function hitStop(seconds: number) {
  if (state.enabled) state.hold = Math.max(state.hold, seconds);
}

/** Run the world at `scale` for `seconds` of real time. */
export function slowMo(seconds: number, scale: number) {
  if (!state.enabled) return;
  state.slow = Math.max(state.slow, seconds);
  state.slowScale = Math.min(state.slow > 0 ? state.slowScale : 1, scale);
}

/** How much simulation time this frame's real `delta` buys. */
export function simDelta(delta: number): number {
  if (state.hold > 0) {
    const held = Math.min(state.hold, delta);
    state.hold -= held;
    delta -= held;
  }
  if (delta <= 0) return 0;
  if (state.slow > 0) {
    // Ease back up over the last 80 ms so it does not lurch back to speed
    const k = Math.min(1, state.slow / 0.08);
    const scale = 1 + (state.slowScale - 1) * k;
    state.slow = Math.max(0, state.slow - delta);
    if (state.slow <= 0) state.slowScale = 1;
    return delta * scale;
  }
  return delta;
}

// How long each kill holds: the bigger it was, the longer the world stops
const KILL_HOLD: Record<string, number> = {
  mite: 0.02,
  skitter: 0.045,
  spitter: 0.05,
  stalker: 0.06,
  burrower: 0.06,
  pillar: 0.08,
  brute: 0.12,
  warden: 0.2,
};
events.on("creature:shatter", (_pos, kind) => hitStop(KILL_HOLD[kind] ?? 0.04));
// A beat of slow motion on a perfect roll; short, since the overcharge is the reward
events.on("player:evaded", () => slowMo(0.2, 0.35));
events.on("game:start", () => {
  state.hold = 0;
  state.slow = 0;
  state.slowScale = 1;
});
