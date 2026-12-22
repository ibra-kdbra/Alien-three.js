import * as THREE from "three";
import { queries } from "../World";
import { events } from "../../utils/EventBus";
import { missionState, currentWave } from "../../managers/MissionManager";
import { spawnWave, spawnBrute, openFightGate, closeFightGate, gateAlive, setFightPending } from "./CreatureSystem";
import { audioManager } from "../../managers/AudioManager";
import { relayLight, paintRelay } from "../factories/BeaconFactory";
import { spawnImpact } from "./ParticleSystem";
import { gameState } from "../../core/GameState";
import { relayStages, stageSize, nextStageAt, type Stage } from "./RelayStages";
import { network, nodeLit } from "../../core/Network";

let totalBeacons = 3;
let collectedCount = 0;
let signalStrength = 0;

// Non-objective relays idle at a fraction of full brightness; the current
// target burns at full so the horizon always tells you where to go next.
const IDLE_DIM = 0.22;

function spawnStage(s: Stage, relay: THREE.Vector3, playerPos: THREE.Vector3) {
  if (s.skitters + s.spitters > 0) {
    if (s.behind) spawnWave(s.skitters + s.spitters, playerPos, s.spitters, { behind: true });
    else spawnWave(s.skitters + s.spitters, relay, s.spitters);
  }
  if (s.brute) {
    // The guardian rises behind the relay, not up through its mast
    const up = relay.clone().normalize();
    const away = relay.clone().sub(playerPos).projectOnPlane(up);
    if (away.lengthSq() < 1e-4) away.set(1, 0, 0).projectOnPlane(up);
    spawnBrute(relay.clone().addScaledVector(away.normalize(), 6));
  }
}

const _lightAt = new THREE.Vector3();
let litThisTick = false;


export function updateBeaconSystem(delta: number, elapsed: number) {
  if (queries.player.entities.length === 0) return;
  if (!litThisTick) relayLight.intensity = 0; // no live relay: dark
  litThisTick = false;
  const player = queries.player.entities[0];
  const playerPos = player.object3d.position;

  for (const beaconEntity of queries.beacons) {
    const { beacon, object3d } = beaconEntity;
    if (!beacon || !object3d) continue;
    const group = object3d as THREE.Group;
    const ud = group.userData;
    const t = elapsed + beacon.pulsePhase;
    if (ud.pingFlash > 0) ud.pingFlash = Math.max(0, ud.pingFlash - delta / 1.2);
    // Online relays stand where they were brought up, lit, their lamp blinking
    if (beacon.collected) {
      // Shut down one by one: the highest-numbered node goes first
      const out = !nodeLit(ud.index, totalBeacons);
      if (out) {
        paintRelay(group, "dead", t);
        if (ud.beam) ud.beam.visible = false;
        if (ud.beamCore) ud.beamCore.material.opacity = 0;
        continue;
      }
      paintRelay(group, "online", t);
      if (network.mode === "waking") {
        // Every node at once: the full beam back, pulsing with the storm
        const k = 0.5 + 0.5 * Math.sin(t * 3.1);
        if (ud.beam) {
          ud.beam.visible = true;
          ud.beam.material.opacity = 0.45 + 0.3 * k;
        }
        if (ud.beamCore) ud.beamCore.material.opacity = 0.6 + 0.35 * k;
        continue;
      }
      // Up, it keeps a thin line to the sky: the network you brought online
      // is drawn across the horizon
      if (ud.beam) ud.beam.visible = false;
      if (ud.beamCore) ud.beamCore.material.opacity = 0.12 + Math.max(0, Math.sin(t * 0.8)) * 0.06;
      continue;
    }
    const isCurrent = ud.index === missionState.currentBeaconIndex;
    const dim = isCurrent ? 1.0 : IDLE_DIM;

    // --- Animate beacon ---
    // The crystal turns slowly in its cage; its light says where it stands
    if (ud.crystal) ud.crystal.rotation.y += delta * (beacon.booting ? 2.4 : 0.6);
    paintRelay(group, beacon.booting ? "booting" : isCurrent ? "waiting" : "dead", t);

    // The shared relay light sits on the live relay and pulses
    if (isCurrent) {
      group.localToWorld(_lightAt.set(0, ud.crystalY ?? 1.8, 0));
      relayLight.position.copy(_lightAt);
      relayLight.intensity = 6 + Math.sin(t * 3.0) * 4;
      litThisTick = true;
    }

    // Beam opacity pulsing
    if (ud.beam) {
      ud.beam.material.opacity = (0.2 + Math.sin(t * 1.5) * 0.08) * dim;
    }
    if (ud.beamCore) {
      ud.beamCore.material.opacity = (0.32 + Math.sin(t * 1.5) * 0.1) * dim;
    }

    // --- Arena flow (only the current objective node powers on) ---
    // Walking up to the node starts its boot sequence, which vents a wave of
    // storm-spawn; the node comes online when the wave is dead. Without the
    // cutter (rushing past the cache) the node boots unopposed — you skipped
    // the fight and the oxygen that comes with it.
    const dist = playerPos.distanceTo(object3d.position);

    if (isCurrent && !beacon.booting && dist < 3.5) {
      // What the node vents comes from the chapter's relay objective
      const wave = currentWave();
      if (player.playerControl?.hasCutter && wave) {
        beacon.booting = true;
        ud.gate = openFightGate();
        const stages = relayStages(wave);
        spawnStage(stages[0], object3d.position, playerPos);
        ud.stages = stages;
        ud.stage = 1;
        setFightPending(stages.slice(1).reduce((n, s) => n + stageSize(s), 0));
        // (The banner says it: RELAY BOOTING · CLEAR THE STORM-SPAWN; the klaxon sounds it)
        audioManager.playKlaxon(object3d.position);
        continue;
      }
      // No weapon: instant activation (grace path)
      beacon.booting = true;
    }

    // The next stage, as the last one is nearly down
    const stages = ud.stages as Stage[] | undefined;
    if (beacon.booting && gameState.isPlaying && ud.gate && stages && ud.stage < stages.length && gateAlive(ud.gate) <= nextStageAt(stages[ud.stage - 1])) {
      const s = stages[ud.stage++];
      spawnStage(s, object3d.position, playerPos);
      setFightPending(stages.slice(ud.stage).reduce((n, x) => n + stageSize(x), 0));
      // (The guardian announces itself as it rises)
      if (!s.brute && s.behind) {
        events.emit("log:message", "MORE SURFACING — BEHIND YOU", "danger");
        events.emit("sound:caption", "Shrieks behind you", playerPos);
      }
    }

    // Only a live run brings a relay online: at a game over the creatures
    // are cleared, which used to count as the wave being beaten (and the
    // checkpoint then skipped the fight the player had just lost)
    const allUp = !stages || ud.stage >= stages.length;
    if (beacon.booting && gameState.isPlaying && allUp && (!ud.gate || gateAlive(ud.gate) === 0)) {
      if (ud.gate) closeFightGate(ud.gate);
      setFightPending(0);
      // Collect the beacon
      beacon.collected = true;
      collectedCount++;
      signalStrength = Math.min(100, signalStrength + beacon.signalBoost);

      // The beam's job is done: the relay itself lights up and stays up
      if (ud.beam) ud.beam.visible = false;
      paintRelay(group, "online", t);
      group.localToWorld(_lightAt.set(0, ud.crystalY ?? 1.8, 0));
      spawnImpact(_lightAt, _lightAt.clone().normalize(), 0x66ffdd, 26, 4);

      // Emit events
      events.emit("beacon:collected", collectedCount, totalBeacons, ud.index);
      events.emit("signal:strength:changed", signalStrength);
      events.emit("log:message", `RELAY ${collectedCount}/${totalBeacons} ONLINE`, "success");

      // Restore some oxygen
      if (player.playerControl) {
        const pc = player.playerControl;
        const before = pc.oxygen;
        pc.oxygen = Math.min(pc.maxOxygen, pc.oxygen + 25);
        events.emit("player:oxygen:changed", pc.oxygen, pc.maxOxygen);
        if (pc.oxygen > before) events.emit("o2:delta", pc.oxygen - before);
      }
      // Act progression (and the eventual mission:complete) is owned by the
      // MissionManager, which listens for beacon:collected.
    }
  }
}

/** The live relay is booting: its wave is up and must be cleared. */
export function relayBooting(): boolean {
  for (const b of queries.beacons) {
    if (b.beacon?.booting && !b.beacon.collected) return true;
  }
  return false;
}

export function resetBeaconSystem() {
  collectedCount = 0;
  signalStrength = 0;
}

/**
 * Checkpoint fast-forward: mark the given relay indices as already online
 * (no waves, no logs, no O₂) — used when a quick restart resumes a run
 * mid-mission. Visuals are removed outright.
 */
export function restoreBeacons(indices: number[]) {
  for (const beaconEntity of queries.beacons) {
    const { beacon, object3d } = beaconEntity;
    if (!beacon || !object3d) continue;
    if (!indices.includes(object3d.userData.index)) continue;
    if (beacon.collected) continue;
    beacon.collected = true;
    collectedCount++;
    signalStrength = Math.min(100, signalStrength + beacon.signalBoost);
    // Already up: it stands lit, a thin line to the sky
    if (object3d.userData.beam) object3d.userData.beam.visible = false;
    if (object3d.userData.beamCore) object3d.userData.beamCore.material.opacity = 0.12;
    paintRelay(object3d, "online", 0);
  }
  events.emit("signal:strength:changed", signalStrength);
}
