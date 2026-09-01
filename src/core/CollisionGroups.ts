/**
 * Rapier collision groups. A pair collides only when each collider's
 * membership intersects the other's filter, so debris can be excluded from
 * the player capsule (and from the camera boom's shape-cast) without
 * touching every other collider in the world — everything else keeps the
 * default all-groups value and behaves exactly as before.
 */
export const GROUP_WORLD = 0x0001; // terrain, rocks, structures (default)
export const GROUP_PLAYER = 0x0002; // the kinematic player capsule
export const GROUP_DEBRIS = 0x0004; // pooled dynamic chunks (visual-only)

export const ALL_GROUPS = 0xffff;

/** Pack Rapier's 32-bit interaction groups: memberships high, filter low. */
export function interactionGroups(memberships: number, filter: number): number {
  return ((memberships & 0xffff) << 16) | (filter & 0xffff);
}
