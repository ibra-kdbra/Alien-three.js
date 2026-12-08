import * as THREE from "three";
import { queries } from "../World";
import { events } from "../../utils/EventBus";
import { gameState } from "../../core/GameState";
import { missionManager, missionState } from "../../managers/MissionManager";
import { PAD_DECK } from "../factories/DropshipFactory";

/**
 * Dropship extraction: while the chapter's evacuation runs, the pad powers
 * up and reaching it boards the player. Whether the ship then lifts off
 * (an actual ascent the camera watches) or seals its hatch and rides out
 * the storm on the pad is the chapter's ending to decide.
 */

const LAUNCH_DURATION = 14; // seconds of visible ascent before the ship winks out

export function updateDropshipSystem(delta: number, elapsed: number) {
  if (queries.dropships.entities.length === 0 || queries.player.entities.length === 0) return;

  const dropshipEntity = queries.dropships.entities[0];
  const { dropship, object3d } = dropshipEntity;
  if (!dropship || !object3d) return;

  // Launch sequence keeps playing after the phase flips to "won"
  if (dropship.activated) {
    if (missionManager.chapter.ending.launch !== false) animateLaunch(object3d, delta, elapsed);
    else animateShelter(object3d, elapsed);
    return;
  }

  // No extraction after a game over — the storm doesn't give refunds.
  if (!gameState.isPlaying) return;

  const playerEntity = queries.player.entities[0];
  const playerPos = playerEntity.object3d.position;

  // The pad only takes the player aboard during the evacuation
  if (missionState.extractionOpen) {
    if (!dropship.extractionActive) {
      dropship.extractionActive = true;
      events.emit("log:message", "DROPSHIP HATCH OPEN — GET ABOARD", "warn");
    }

    // 1. Animate engine flare thrusters
    const shipGroup = object3d.children.find((child) => child instanceof THREE.Group);
    if (shipGroup) {
      const ud = shipGroup.userData;
      if (ud) {
        const pulse = 8.0 + Math.sin(elapsed * 12.0) * 4.0;
        if (ud.leftLight) ud.leftLight.intensity = pulse;
        if (ud.rightLight) ud.rightLight.intensity = pulse;

        if (ud.leftNozzle && (ud.leftNozzle.material as THREE.MeshBasicMaterial).color) {
          (ud.leftNozzle.material as THREE.MeshBasicMaterial).color.setHex(0x00ffcc);
        }
        if (ud.rightNozzle && (ud.rightNozzle.material as THREE.MeshBasicMaterial).color) {
          (ud.rightNozzle.material as THREE.MeshBasicMaterial).color.setHex(0x00ffcc);
        }
      }
    }

    // 2. Check distance for extraction
    const landingPadPos = new THREE.Vector3(
      dropship.landingPadPos.x,
      dropship.landingPadPos.y,
      dropship.landingPadPos.z
    );

    const dist = playerPos.distanceTo(landingPadPos);
    if (dist < 7.5) {
      dropship.activated = true;
      // Board the player: the camera stays put and watches the ship leave
      playerEntity.object3d.visible = false;
      events.emit("mission:complete");
      const launch = missionManager.chapter.ending.launch !== false;
      events.emit(
        "log:message",
        launch ? "EXTRACTION COMPLETE — DEPARTING ORBIT" : "HATCH SEALED — RIDING OUT THE STORM",
        "success",
      );
    }
  }
}

/** Sealed in on the pad: engines cold, one cabin light, the storm outside. */
function animateShelter(padGroup: THREE.Object3D, elapsed: number) {
  const shipGroup = padGroup.children.find((child) => child instanceof THREE.Group) as THREE.Group | undefined;
  const ud = shipGroup?.userData;
  if (!ud) return;
  const glow = 1.2 + Math.sin(elapsed * 1.3) * 0.4;
  if (ud.leftLight) ud.leftLight.intensity = glow;
  if (ud.rightLight) ud.rightLight.intensity = glow;
  // A faint shudder as the wind hits the hull
  shipGroup!.rotation.z = Math.sin(elapsed * 7.1) * 0.004 + Math.sin(elapsed * 2.3) * 0.003;
}

function animateLaunch(padGroup: THREE.Object3D, delta: number, elapsed: number) {
  const shipGroup = padGroup.children.find((child) => child instanceof THREE.Group) as
    | THREE.Group
    | undefined;
  if (!shipGroup) return;

  const ud = shipGroup.userData;
  const t = (ud.launchT = (ud.launchT ?? 0) + delta);
  if (t > LAUNCH_DURATION) {
    shipGroup.visible = false;
    return;
  }

  // Slow, heavy rise that keeps accelerating — 2m at 2s, ~100m at 10s
  shipGroup.position.y = PAD_DECK + 0.5 * t * t;

  // Gentle sway and a slight nose-up as it climbs
  shipGroup.rotation.z = Math.sin(t * 1.7) * 0.02;
  shipGroup.rotation.x = -Math.min(0.18, t * 0.02);

  // Engines at full burn, flickering
  const burn = 20 + Math.sin(elapsed * 30.0) * 6.0;
  if (ud.leftLight) ud.leftLight.intensity = burn;
  if (ud.rightLight) ud.rightLight.intensity = burn;
}
