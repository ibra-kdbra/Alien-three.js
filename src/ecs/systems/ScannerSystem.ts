import * as THREE from "three";
import { mitesNear, MITE_JAM_RANGE } from "./CreatureSystem";
import { queries } from "../World";
import { inputManager } from "../../managers/InputManager";
import { renderer } from "../../core/Renderer";
import { events } from "../../utils/EventBus";
import { audioManager } from "../../managers/AudioManager";
import { gameState } from "../../core/GameState";

/**
 * Sonar scanner (F): an expanding ping that reports what it reaches. The
 * press, the wavefront and its finds run on the fixed tick, so the sonar
 * stops under the pause menu and slows with hit-stop like everything else;
 * the render tick only draws the shell.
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
  events.emit("sound:caption", "Sonar static");
  return true;
}

/** Fixed tick: the press, the wavefront, and what it reaches. */
export function updateScannerSystem(dt: number) {
  const player = queries.player.first;
  if (!player || !player.object3d) return;
  const playerPos = player.object3d.position;

  if (scannerCooldown > 0) scannerCooldown -= dt;

  // Always take the press, so one made before it could fire doesn't wait
  // and go off later
  const pressed = inputManager.consumePressed("scanner");
  if (pressed && gameState.isPlaying && scannerCooldown <= 0 && !scannerActive && !jammed(playerPos)) {
    scannerActive = true;
    scannerScale = 0.1;
    scannerCooldown = 3.0;
    pingCount++;
    found.clear();
    events.emit("scanner:ping");
    audioManager.playScannerPing();
  }
  if (!scannerActive) return;

  scannerScale += SCANNER_SPEED * dt;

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
    if (beacon.beacon?.collected || found.has(beacon)) continue;
    const dist = playerPos.distanceTo(beacon.object3d.position);
    if (dist > scannerScale) continue;
    found.add(beacon);
    events.emit("scanner:found", "relay");
    events.emit("log:message", `SONAR: RELAY AT ${Math.round(dist)}m`, "info");
    // The crystal flares as the wave passes (paintRelay fades it)
    beacon.object3d.userData.pingFlash = 1;
  }

  if (scannerScale >= SCANNER_MAX_RADIUS) scannerActive = false;
}

/** Render tick: the wireframe shell rides with the player and fades out. */
export function updateScannerVisuals() {
  if (!scannerActive) {
    if (scannerMesh?.parent) scannerMesh.parent.remove(scannerMesh);
    return;
  }
  const player = queries.player.first;
  if (!player?.object3d) return;
  if (!scannerMesh) {
    scannerMesh = new THREE.Mesh(
      new THREE.SphereGeometry(1, 32, 16),
      new THREE.MeshBasicMaterial({
        color: 0x00ffcc,
        wireframe: true,
        transparent: true,
        opacity: 0.25,
        side: THREE.DoubleSide,
      }),
    );
  }
  if (!scannerMesh.parent) renderer.scene.add(scannerMesh);
  scannerMesh.position.copy(player.object3d.position);
  scannerMesh.scale.setScalar(scannerScale);
  const op = 0.25 * (1.0 - scannerScale / SCANNER_MAX_RADIUS);
  (scannerMesh.material as THREE.MeshBasicMaterial).opacity = Math.max(0.0, op);
}
