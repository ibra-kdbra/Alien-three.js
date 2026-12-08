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
export const GROUP_CREATURE = 0x0008; // creature bodies: shot, and solid to the player
export const GROUP_HITBOX = 0x0010; // creatures that can be shot but don't block (mites)
export const GROUP_PROP = 0x0020; // loose cargo: solid, pushed by the player, shots and slams

/** Everything a camera or a tether treats as a wall: no debris, creatures or loose cargo. */
export const STATIC_ONLY = 0xffff & ~GROUP_DEBRIS & ~GROUP_CREATURE & ~GROUP_HITBOX & ~GROUP_PROP;

export const ALL_GROUPS = 0xffff;

/** Pack Rapier's 32-bit interaction groups: memberships high, filter low. */
export function interactionGroups(memberships: number, filter: number): number {
  return ((memberships & 0xffff) << 16) | (filter & 0xffff);
}
