import type * as THREE from "three";

/**
 * Things in the world with a sound of their own, registered as the world
 * is built: machines that hum while they run (the station's consoles once
 * they are back on), and crystal that shimmers when you are near it.
 */
export const ambientSources = {
  machines: [] as { pos: THREE.Vector3; level: number; on: () => boolean }[],
  crystals: [] as THREE.Vector3[],
};

export function addMachine(pos: THREE.Vector3, level: number, on: () => boolean) {
  ambientSources.machines.push({ pos, level, on });
}

export function addCrystal(pos: THREE.Vector3) {
  ambientSources.crystals.push(pos);
}
