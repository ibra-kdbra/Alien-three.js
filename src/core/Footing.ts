/**
 * What the player is standing on, for what cares how a step sounds and
 * whether it kicks up dust: regolith everywhere, but steel on the landing
 * pad, the ship and the station's deck. Built things register their
 * colliders as metal; the character controller records, every tick, which
 * collider the player stood on.
 */

const metal = new Set<number>();

/** The player's footing this tick (the last ground they stood on, in the air). */
export const footing = { metal: false };

/** Mark a collider as steel underfoot. */
export function markMetal(collider: { handle: number } | null | undefined) {
  if (collider) metal.add(collider.handle);
}

/** The character controller: this is the collider under the player now. */
export function setFooting(handle: number | null) {
  if (handle !== null) footing.metal = metal.has(handle);
}
