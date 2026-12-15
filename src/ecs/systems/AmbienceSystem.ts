import * as THREE from "three";
import { queries } from "../World";
import { audioManager } from "../../managers/AudioManager";
import { ambientSources } from "../../core/AmbientSources";
import { pitDepthAt } from "../factories/PlanetFactory";
import { PLANET_RADIUS } from "../../core/Constants";

/**
 * Where the player is, as sound: the open plain's wind, stronger and
 * whistling with height; down in a pit the wind falls away and the rock
 * resonates and creaks; a running machine hums from where it stands; near
 * crystal, it shimmers. Every rendered frame, from the player's position.
 */

const MACHINE_REACH = 60; // m: past this a machine is silent
const CRYSTAL_REACH = 22;
const SHIP_LEVEL = 0.6; // the dropship idling on its pad
const _candidates: [THREE.Vector3, number][] = [];

export function updateAmbience(delta: number) {
  const p = queries.player.first?.object3d?.position;
  if (!p) return;
  const pit = pitDepthAt(p);
  const alt = p.length() - PLANET_RADIUS;
  const wind = THREE.MathUtils.clamp(0.35 + (alt - 2) / 25, 0.3, 1) * (1 - 0.75 * pit);
  // A whistle only well up (a ridge, the station's shelf), never a shriek
  const whistle = 0.6 * THREE.MathUtils.smoothstep(alt, 14, 34) * (1 - pit);

  // The loudest machine in earshot (the ship idling on its pad is one)
  let machine: THREE.Vector3 | null = null;
  let loudest = 0;
  _candidates.length = 0;
  for (const m of ambientSources.machines) if (m.on()) _candidates.push([m.pos, m.level]);
  const ship = queries.dropships.first?.object3d?.position;
  if (ship) _candidates.push([ship, SHIP_LEVEL]);
  for (const [pos, level] of _candidates) {
    const d = p.distanceTo(pos);
    if (d > MACHINE_REACH) continue;
    const g = level / (1 + (d / 10) ** 2);
    if (g > loudest) {
      loudest = g;
      machine = pos;
    }
  }

  // The nearest crystal
  let crystal: THREE.Vector3 | null = null;
  let nearest = CRYSTAL_REACH;
  for (const c of ambientSources.crystals) {
    const d = p.distanceTo(c);
    if (d < nearest) {
      nearest = d;
      crystal = c;
    }
  }

  audioManager.setAmbience(delta, {
    at: p,
    wind,
    whistle,
    pit,
    machine: machine ? { pos: machine, gain: loudest } : null,
    crystal: crystal ? { pos: crystal, near: 1 - nearest / CRYSTAL_REACH } : null,
  });
}
