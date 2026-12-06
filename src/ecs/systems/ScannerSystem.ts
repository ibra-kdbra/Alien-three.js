import * as THREE from "three";
import { mitesNear, MITE_JAM_RANGE } from "./CreatureSystem";
import { queries } from "../World";
import { inputManager } from "../../managers/InputManager";
import { renderer } from "../../core/Renderer";
import { events } from "../../utils/EventBus";
import { audioManager } from "../../managers/AudioManager";
import { gameState } from "../../core/GameState";

/**
 * Sonar scanner (F): expanding wireframe ping that highlights beacons in
 * range. Pure visual/feedback system — runs in the render phase.
 */

let scannerMesh: THREE.Mesh | null = null;
let scannerScale = 0.1;
let scannerActive = false;
let scannerCooldown = 0;
const SCANNER_MAX_RADIUS = 80;
const SCANNER_SPEED = 45.0;
/** Things this ping has already reached (each reports once per ping). */
const found = new Set<object>();

/** Mites in the array: the ping won't go out. Says so, once per press. */
export let jamCount = 0;
export let pingCount = 0;
function jammed(at: THREE.Vector3): boolean {
  if (mitesNear(at, MITE_JAM_RANGE) === 0) return false;
  scannerCooldown = 1;
  jamCount++;
  events.emit("log:message", "SONAR JAMMED — MITES IN THE ARRAY", "warn");
  events.emit("scanner:jammed");
  audioManager.playMiteHiss();
  return true;
}

export function updateScannerSystem(delta: number) {
  const player = queries.player.first;
  if (!player || !player.object3d) return;
  const playerPos = player.object3d.position;

  if (scannerCooldown > 0) scannerCooldown -= delta;

  if (
    gameState.isPlaying &&
    inputManager.consumePressed("scanner") &&
    scannerCooldown <= 0 &&
    !scannerActive &&
    !jammed(playerPos)
  ) {
    scannerActive = true;
    scannerScale = 0.1;
    scannerCooldown = 3.0;

    if (!scannerMesh) {
      const geo = new THREE.SphereGeometry(1, 32, 16);
      const mat = new THREE.MeshBasicMaterial({
        color: 0x00ffcc,
        wireframe: true,
        transparent: true,
        opacity: 0.25,
        side: THREE.DoubleSide,
      });
      scannerMesh = new THREE.Mesh(geo, mat);
    }
    scannerMesh.position.copy(playerPos);
    scannerMesh.scale.setScalar(0.1);
    renderer.scene.add(scannerMesh);
    pingCount++;
    events.emit("scanner:ping");
    found.clear();
    audioManager.playScannerPing();
  }

  if (scannerActive && scannerMesh) {
    scannerScale += SCANNER_SPEED * delta;
    scannerMesh.position.copy(playerPos);
    scannerMesh.scale.setScalar(scannerScale);

    const op = 0.25 * (1.0 - scannerScale / SCANNER_MAX_RADIUS);
    (scannerMesh.material as THREE.MeshBasicMaterial).opacity = Math.max(0.0, op);

    // The wave also reads storm-spawn and vents (codex entries)
    for (const e of queries.creatures) {
      if (found.has(e) || !e.creature || e.creature.state === "dying") continue;
      if (playerPos.distanceTo(e.object3d.position) <= scannerScale) {
        found.add(e);
        events.emit("scanner:found", e.creature.kind);
      }
    }
    for (const h of queries.hazards) {
      if (found.has(h) || !h.object3d) continue;
      if (playerPos.distanceTo(h.object3d.position) <= scannerScale) {
        found.add(h);
        events.emit("scanner:found", "vent");
      }
    }

    for (const beacon of queries.beacons) {
      if (beacon.beacon?.collected) continue;
      const dist = playerPos.distanceTo(beacon.object3d.position);
      if (dist <= scannerScale && !(beacon as any)._pingedThisScan) {
        (beacon as any)._pingedThisScan = true;
        events.emit("scanner:found", "relay");
        events.emit("log:message", `SONAR: RELAY AT ${Math.round(dist)}m`, "info");

        // Visual highlight flash
        const ud = beacon.object3d.userData;
        if (ud && ud.light && ud.crystalMat) {
          const origLightInt = ud.light.intensity;
          const origEmInt = ud.crystalMat.emissiveIntensity;
          ud.light.intensity = 24.0;
          ud.crystalMat.emissiveIntensity = 8.0;
          setTimeout(() => {
            if (ud.light) ud.light.intensity = origLightInt;
            if (ud.crystalMat) ud.crystalMat.emissiveIntensity = origEmInt;
          }, 1500);
        }
      }
    }

    if (scannerScale >= SCANNER_MAX_RADIUS) {
      scannerActive = false;
      renderer.scene.remove(scannerMesh);
      for (const beacon of queries.beacons) {
        delete (beacon as any)._pingedThisScan;
      }
    }
  }
}
