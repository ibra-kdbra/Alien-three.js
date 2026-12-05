/**
 * Leaving the current run. Both reload the page, which rebuilds the world
 * cleanly: a retry skips the title and resumes at the checkpoint; the
 * title is a plain reload.
 */

const QUICK_RESTART_KEY = "astra.quickrestart";

/** Back into play from the last checkpoint, skipping the title. */
export function retryFromCheckpoint() {
  try {
    sessionStorage.setItem(QUICK_RESTART_KEY, "1");
  } catch {
    /* private browsing: falls back to the title */
  }
  window.location.reload();
}

export function quitToTitle() {
  try {
    sessionStorage.removeItem(QUICK_RESTART_KEY);
  } catch {
    /* nothing to clear */
  }
  window.location.reload();
}

/** True (once) when this boot came from a retry. */
export function consumeQuickRestart(): boolean {
  try {
    const set = sessionStorage.getItem(QUICK_RESTART_KEY) === "1";
    sessionStorage.removeItem(QUICK_RESTART_KEY);
    return set;
  } catch {
    return false;
  }
}
