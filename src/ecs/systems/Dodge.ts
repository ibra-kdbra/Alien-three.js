/**
 * The dodge roll's shared state.
 *
 * Every attack in the game is telegraphed (the crouch before a lunge, the
 * red ring before a slam, the flare before a bolt), but until now the only
 * answers were to run or to take it. A roll on X (B on a controller) goes
 * a few metres in the direction you are moving, or back if you aren't, and
 * for most of it nothing touches you. Kept apart from the systems that use
 * it so the character and the creatures can both read it.
 */

/** Seconds the roll lasts, and how much of its start is untouchable. */
export const DODGE_TIME = 0.42;
export const DODGE_IFRAMES = 0.3;
/** Seconds after a roll before the next. */
export const DODGE_COOLDOWN = 0.7;

export const dodge = {
  /** Seconds left in the current roll (0 when not rolling). */
  left: 0,
  cooldown: 0,
  /** Hits avoided this run (for the hint and the debrief). */
  evaded: 0,
};

export function playerRolling(): boolean {
  return dodge.left > 0;
}

/** Inside the roll's untouchable window. */
export function playerInvulnerable(): boolean {
  return dodge.left > DODGE_TIME - DODGE_IFRAMES;
}
