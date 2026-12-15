/**
 * What the player is standing on, for what cares how a step sounds and
 * whether it kicks up dust. Built things and placed rock register their
 * colliders with a surface (steel: the pad, the ship, the station; rock:
 * boulders, basalt columns and ledges, the sinkhole's floor; crystal: the
 * crystal clusters and memory crystals). The terrain is dust, or rock
 * where it is painted as bare rock (cliffs, ranges, the Scar): the
 * character controller asks for that only when the collider underfoot is
 * the ground itself.
 */

export type Surface = "dust" | "rock" | "crystal" | "steel";

const surfaces = new Map<number, Surface>();

/** The player's footing this tick (the last ground they stood on, in the air). */
export const footing: { surface: Surface; metal: boolean } = { surface: "dust", metal: false };

/** Register a collider's surface. */
export function markSurface(collider: { handle: number } | null | undefined, surface: Surface) {
  if (collider) surfaces.set(collider.handle, surface);
}

/** Mark a collider as steel underfoot. */
export function markMetal(collider: { handle: number } | null | undefined) {
  markSurface(collider, "steel");
}

/**
 * The character controller: this is the collider under the player now
 * (null in the air: the footing stays as it was). `terrain` says what the
 * ground is here, for a collider nothing registered.
 */
export function setFooting(handle: number | null, terrain: () => Surface) {
  if (handle === null) return;
  const s = surfaces.get(handle) ?? terrain();
  footing.surface = s;
  footing.metal = s === "steel";
}

/** Does it kick up dust? Only the regolith does. */
export function dusty(): boolean {
  return footing.surface === "dust";
}
