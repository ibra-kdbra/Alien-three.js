import { queries } from "../World";
import { missionState, refugeRadius } from "../../managers/MissionManager";
import { events } from "../../utils/EventBus";
import { audioManager } from "../../managers/AudioManager";
import { gameState, endRun } from "../../core/GameState";
import { damageMultiplier } from "../../core/GameSettings";
import { reportLoss, reportRate } from "../../core/OxygenTelemetry";
import { fightLeft } from "./CreatureSystem";

const BASE_DRAIN_RATE = 0.35;      // ~100 O₂ ≈ 4.75 minutes at baseline
const SPRINT_DRAIN_RATE = 1.5;     // sprinting burns ~4x oxygen
const HAZARD_BONUS_DRAIN = 5.0;    // stacks on top of base when in a hazard zone
const REFUEL_RATE = 30.0;          // per second inside a refuel zone
/**
 * A station deck in a storm: the scrubbers choke on the dust and only keep
 * pace with breathing plus a little. The hold is a fight on the deck, not a
 * stand in a healing circle (at 30/s nothing in the storm could out-damage it).
 */
const STORM_REFUGE_RATE = 1.5;
const DROPSHIP_REFUEL_RADIUS = 10.0;
const BEACON_REFUEL_RADIUS = 4.0;

/**
 * One set of thresholds drives colour, sound and the warning (the HUD uses
 * the same numbers). Checked as crossings between ticks, so a bolt or a slam
 * that jumps straight past a line still triggers it.
 */
export const O2_LOW = 30;

/**
 * The nearest place the suit can refill from `at` (a relay not yet taken
 * and not booting, the dropship's pad, the restored station's deck), and
 * whether the player is already in its reach. Null if there is none.
 */
export function nearestAir(at: { distanceTo(p: { x: number; y: number; z: number }): number }): {
  position: { x: number; y: number; z: number };
  distance: number;
  inside: boolean;
} | null {
  let best: { position: { x: number; y: number; z: number }; distance: number; inside: boolean } | null = null;
  const consider = (p: { x: number; y: number; z: number }, radius: number) => {
    const d = at.distanceTo(p);
    if (!best || d < best.distance) best = { position: p, distance: d, inside: d < radius };
  };
  for (const beacon of queries.beacons) {
    if (!beacon.beacon || !beacon.object3d || beacon.beacon.collected || beacon.beacon.booting) continue;
    consider(beacon.object3d.position, BEACON_REFUEL_RADIUS);
  }
  const dropship = queries.dropships.first;
  if (dropship?.object3d) consider(dropship.object3d.position, DROPSHIP_REFUEL_RADIUS);
  if (missionState.refuge && !missionState.stormActive) consider(missionState.refuge, refugeRadius());
  return best;
}
export const O2_CRITICAL = 15;

let lastOxygen = -1;
/** Said once per storm: the deck's air is down to a trickle. */
let stormRefugeTold = false;

export function updateOxygenSystem(delta: number) {
  // Oxygen only ticks during active play — not on the start screen,
  // not after death, not after extraction.
  if (!gameState.isPlaying) return;

  for (const player of queries.player) {
    const { playerControl, object3d } = player;
    if (!playerControl) continue;

    const playerPos = object3d.position;
    const scale = damageMultiplier();

    // Breathing, or sprinting (which replaces it)
    const sprinting = !!playerControl.isSprinting;
    const breath = sprinting ? SPRINT_DRAIN_RATE : BASE_DRAIN_RATE;

    // Vents: stronger the closer you are
    let vent = 0;
    for (const hazard of queries.hazards) {
      if (!hazard.hazard || !hazard.object3d) continue;
      const dist = playerPos.distanceTo(hazard.object3d.position);
      if (dist < hazard.hazard.radius) vent += HAZARD_BONUS_DRAIN * (1.0 - dist / hazard.hazard.radius);
    }

    // Refuel zones: uncollected relays (not while one is booting: its
    // uplink is busy, so a fight can't be won by standing in it) and the
    // dropship pad
    let isRefueling = false;
    for (const beacon of queries.beacons) {
      if (!beacon.beacon || !beacon.object3d || beacon.beacon.collected || beacon.beacon.booting) continue;
      if (playerPos.distanceTo(beacon.object3d.position) < BEACON_REFUEL_RADIUS) {
        isRefueling = true;
        break;
      }
    }
    if (!isRefueling) {
      const dropship = queries.dropships.first;
      if (
        dropship?.object3d &&
        playerPos.distanceTo(dropship.object3d.position) < DROPSHIP_REFUEL_RADIUS
      ) {
        isRefueling = true;
      }
    }

    // A restored station refills the suit across its deck; in a storm the
    // scrubbers only trickle
    let rate = REFUEL_RATE;
    if (!isRefueling && missionState.refuge && playerPos.distanceTo(missionState.refuge) < refugeRadius()) {
      isRefueling = true;
      if (missionState.stormActive) {
        rate = STORM_REFUGE_RATE;
        if (!stormRefugeTold) {
          stormRefugeTold = true;
          events.emit("log:message", "DUST IN THE SCRUBBERS — STATION AIR AT A TRICKLE", "warn");
        }
      }
    }
    if (!missionState.stormActive) stormRefugeTold = false;

    if (isRefueling) {
      if (playerControl.oxygen < playerControl.maxOxygen) reportRate("uplink", -rate);
      playerControl.oxygen = Math.min(
        playerControl.maxOxygen,
        playerControl.oxygen + rate * delta,
      );
    } else {
      reportRate(sprinting ? "sprint" : "breathing", breath * scale);
      if (vent > 0) reportRate("vent", vent * scale);
      const before = playerControl.oxygen;
      playerControl.oxygen = Math.max(0, before - (breath + vent) * scale * delta);
      const lost = before - playerControl.oxygen;
      if (lost > 0) {
        const ventShare = vent / (breath + vent);
        reportLoss(sprinting ? "sprint" : "breathing", lost * (1 - ventShare));
        if (vent > 0) reportLoss("vent", lost * ventShare);
      }
    }

    events.emit("player:oxygen:changed", playerControl.oxygen, playerControl.maxOxygen);

    // Warnings, on crossing (includes losses from last tick's attacks)
    const o2 = playerControl.oxygen;
    // The advice fits where you are: in a fight the air is in the shards;
    // out of one, the AIR marker shows the nearest refill
    const fighting = fightLeft() > 0;
    if (lastOxygen > O2_LOW && o2 <= O2_LOW && o2 > O2_CRITICAL && !isRefueling) {
      events.emit("log:message", fighting ? "O₂ LOW — KILLS DROP SHARDS · GET CLOSE TO THEM" : "O₂ LOW — THE AIR MARKER SHOWS THE NEAREST REFILL", "warn");
      audioManager.playLowOxygenWarning();
    }
    if (lastOxygen > O2_CRITICAL && o2 <= O2_CRITICAL && o2 > 0 && !isRefueling) {
      events.emit("log:message", fighting ? "O₂ CRITICAL — GRAB SHARDS NOW" : "O₂ CRITICAL — GET TO AIR NOW", "danger");
      audioManager.playLowOxygenWarning();
    }
    lastOxygen = o2;

    // Game over — gameState flips to "gameover" via this event, which
    // stops this system from ticking again.
    if (o2 <= 0) {
      endRun("OXYGEN DEPLETED");
    }
  }
}
