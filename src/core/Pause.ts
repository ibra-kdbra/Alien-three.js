/**
 * Whether the simulation is frozen. Two things freeze it: the pause menu,
 * and the "click to deploy" screen after a retry (the reload took the
 * pointer lock, and the run shouldn't tick away before the player is back).
 * The engine keeps rendering the frozen world either way.
 */
import { events } from "../utils/EventBus";

export const pauseState = {
  menu: false,
  deploy: false,
  /** A decision is on screen; the world waits for it. */
  choice: false,
};

export function isSimPaused(): boolean {
  return pauseState.menu || pauseState.deploy || pauseState.choice;
}

/**
 * Change one pause reason. Interface clocks (story text, toasts, hints)
 * listen for "pause:changed" so nothing plays out behind the menu.
 */
export function setPaused(reason: keyof typeof pauseState, on: boolean) {
  const before = isSimPaused();
  pauseState[reason] = on;
  const after = isSimPaused();
  if (after !== before) events.emit("pause:changed", after);
}
