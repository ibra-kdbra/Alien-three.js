import * as THREE from "three";
import { queries } from "../World";
import { renderer } from "../../core/Renderer";
import { getMissionTarget, missionState } from "../../managers/MissionManager";
import { gameState } from "../../core/GameState";
import { relayBooting } from "./BeaconSystem";
import { fightLeft } from "./CreatureSystem";
import { introPlaying } from "./CameraSystem";
import { nearestAir, O2_LOW } from "./OxygenSystem";

/**
 * Screen-space waypoint markers (DOM overlay).
 *
 * ONE marker for the current mission objective (cache → current relay node →
 * dropship), plus small markers for Meridian data pads that are nearby and
 * on screen.
 * A single target keeps the screen readable and makes each act's goal
 * unambiguous. Markers clamp to the screen edge with a direction arrow when
 * the target is off-screen or behind the camera — on a spherical planet
 * targets are usually over the horizon, so this is the player's primary
 * navigation tool.
 */

interface Marker {
  root: HTMLElement;
  icon: HTMLElement;
  label: HTMLElement;
  distLabel: HTMLElement;
}

let container: HTMLElement | null = null;
const markers = new Map<string, Marker>();

const _world = new THREE.Vector3();
const _proj = new THREE.Vector3();
const _camSpace = new THREE.Vector3();

// Inline SVG icons (fill: currentColor via the stylesheet) — identical on
// every platform, unlike the Unicode glyphs they replaced.
const ICON_DIAMOND =
  '<svg viewBox="0 0 16 16"><path d="M8 0.8 15.2 8 8 15.2 0.8 8Z"/></svg>';
const ICON_ARROW =
  '<svg viewBox="0 0 16 16"><path d="M1.5 3.2 14.5 8 1.5 12.8 4.6 8Z"/></svg>';

function getMarker(key: string, label: string, className: string): Marker {
  let marker = markers.get(key);
  if (marker) return marker;

  const root = document.createElement("div");
  root.className = `waypoint ${className}`;

  const icon = document.createElement("div");
  icon.className = "waypoint-icon";
  icon.innerHTML = ICON_DIAMOND;
  root.appendChild(icon);

  const name = document.createElement("div");
  name.className = "waypoint-label";
  name.textContent = label;
  root.appendChild(name);

  const distLabel = document.createElement("div");
  distLabel.className = "waypoint-dist";
  root.appendChild(distLabel);

  container!.appendChild(root);
  marker = { root, icon, label: name, distLabel };
  markers.set(key, marker);
  return marker;
}

/**
 * Place a marker for `target`. On screen it sits on the target; off screen
 * (or behind the camera) it rides an ellipse inset from the screen edge,
 * clear of the HUD corners, as an arrow pointing the way. `distanceTo` is
 * the point the distance is measured to (the target on the ground, so the
 * number matches the objective banner). Returns false if not placed.
 */
function placeMarker(
  marker: Marker,
  target: THREE.Vector3,
  distanceTo: THREE.Vector3,
  playerPos: THREE.Vector3,
  pinToEdge = true,
): boolean {
  const camera = renderer.camera;
  const w = window.innerWidth;
  const h = window.innerHeight;

  _camSpace.copy(target).applyMatrix4(camera.matrixWorldInverse);
  const behind = _camSpace.z > 0;

  _proj.copy(target).project(camera);
  let x = (_proj.x * 0.5 + 0.5) * w;
  let y = (-_proj.y * 0.5 + 0.5) * h;

  const rx = w * 0.42;
  const ry = h * 0.34;
  const dx0 = x - w / 2;
  const dy0 = y - h / 2;
  const outside = behind || (dx0 * dx0) / (rx * rx) + (dy0 * dy0) / (ry * ry) > 1;

  if (outside) {
    if (!pinToEdge) {
      marker.root.style.display = "none";
      return false;
    }
    let dx = dx0;
    let dy = dy0;
    if (behind) {
      // Behind you: point left or right, never down at your feet
      dx = _camSpace.x >= 0 ? 1 : -1;
      dy = 0;
    }
    const angle = Math.atan2(dy, dx);
    x = w / 2 + Math.cos(angle) * rx;
    y = h / 2 + Math.sin(angle) * ry;
    if (marker.icon.dataset.shape !== "arrow") {
      marker.icon.innerHTML = ICON_ARROW;
      marker.icon.dataset.shape = "arrow";
    }
    marker.icon.style.transform = `rotate(${angle}rad)`;
  } else if (marker.icon.dataset.shape !== "diamond") {
    marker.icon.innerHTML = ICON_DIAMOND;
    marker.icon.dataset.shape = "diamond";
    marker.icon.style.transform = "";
  }

  // Keep the whole label on screen
  const half = Math.min(80, w / 2 - 8);
  x = THREE.MathUtils.clamp(x, half, w - half);
  y = THREE.MathUtils.clamp(y, 24, h - 24);
  y = clearOfPanels(x, y);

  const dist = Math.round(playerPos.distanceTo(distanceTo));
  marker.root.style.display = "flex";
  marker.root.style.left = `${x}px`;
  marker.root.style.top = `${y}px`;
  marker.root.classList.toggle("close", dist < 10 && !outside);
  // Nothing is drawn over the aim point: near it a marker fades to a mark
  const ax = x - w / 2;
  const ay = y - h / 2;
  marker.root.classList.toggle("near-aim", !outside && ax * ax + ay * ay < 130 * 130);
  marker.distLabel.textContent = `${dist} m`;
  return true;
}

/**
 * The HUD panels a marker stays out of: the objective banner, the story
 * panel and the act card. Read once a frame, before any marker moves.
 */
const PANELS = ["objective", "transmission", "act-card"];
const _panels: DOMRect[] = [];
function readPanels() {
  _panels.length = 0;
  for (const id of PANELS) {
    const el = document.getElementById(id);
    if (!el) continue;
    const s = getComputedStyle(el);
    if (s.display === "none" || s.visibility === "hidden" || +s.opacity < 0.1) continue;
    const r = el.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) _panels.push(r);
  }
}

/** A marker centred at (x, y) that would sit on a panel goes just past its nearer edge. */
function clearOfPanels(x: number, y: number): number {
  const scale = parseFloat(document.documentElement.style.getPropertyValue("--hud-scale")) || 1;
  const hw = 80 * scale;
  const hh = 26 * scale;
  for (let pass = 0; pass < 2; pass++) {
    for (const r of _panels) {
      if (x + hw < r.left || x - hw > r.right || y + hh < r.top || y - hh > r.bottom) continue;
      const above = r.top - hh - 6;
      const below = r.bottom + hh + 6;
      y = below > window.innerHeight - 24 || (above > 24 && y - above < below - y) ? above : below;
    }
  }
  return y;
}

const DATA_HINT_RADIUS = 50;
const _touched = new Set<string>();
const _ground = new THREE.Vector3();

export function updateWaypointSystem() {
  const player = queries.player.first;
  if (!player?.object3d) return;

  if (!container) {
    container = document.getElementById("waypoints");
    if (!container) return;
  }

  const playerPos = player.object3d.position;
  renderer.camera.updateMatrixWorld();
  _touched.clear();
  readPanels();

  // During a relay fight the objective is the wave, not the node
  const fighting = relayBooting() && fightLeft() > 0;
  // Nothing over the opening shot: the markers come in with the HUD
  const cinematic = introPlaying();
  const target = gameState.isPlaying && !fighting && !cinematic ? getMissionTarget() : null;
  // Standing on it: the banner already says where, the marker would only cover the view
  if (target && playerPos.distanceTo(target.position) > 3.5) {
    const marker = getMarker("target", target.label, "waypoint-objective");
    marker.label.textContent = target.label;
    _ground.copy(target.position);
    _world.copy(target.position);
    _world.addScaledVector(_world.clone().normalize(), target.className === "waypoint-extract" ? 6 : 4);
    placeMarker(marker, _world, _ground, playerPos);
    _touched.add("target");
  }

  // Low on air: the nearest place to breathe, unless that is already the
  // objective or the player is standing in it
  const pc = player.playerControl;
  if (pc && gameState.isPlaying && !cinematic && pc.oxygen <= O2_LOW) {
    const air = nearestAir(playerPos);
    const same = air && target && target.position.distanceTo(air.position) < 6;
    if (air && !air.inside && !same) {
      const marker = getMarker("air", "AIR", "waypoint-air");
      _ground.set(air.position.x, air.position.y, air.position.z);
      _world.copy(_ground).addScaledVector(_ground.clone().normalize(), 3);
      if (placeMarker(marker, _world, _ground, playerPos)) {
        _touched.add("air");
        // Both off to the same side: stack it under the objective's arrow,
        // not on top of it
        const t = markers.get("target");
        if (t && _touched.has("target")) {
          const scale = parseFloat(document.documentElement.style.getPropertyValue("--hud-scale")) || 1;
          const ty = parseFloat(t.root.style.top);
          const dx = parseFloat(marker.root.style.left) - parseFloat(t.root.style.left);
          const dy = parseFloat(marker.root.style.top) - ty;
          if (Math.abs(dx) < 110 * scale && Math.abs(dy) < 58 * scale) {
            const below = ty + 62 * scale < window.innerHeight - 24;
            marker.root.style.top = `${ty + (below ? 62 : -62) * scale}px`;
          }
        }
      }
    }
  }

  // Optional data pads: only nearby, only on screen, never mid-fight or mid-evacuation
  const quiet = gameState.isPlaying && !fighting && !cinematic && !missionState.stormActive;
  for (const entity of quiet ? queries.pickups : []) {
    const { pickup, object3d } = entity;
    if (pickup?.kind !== "datapad" || pickup.collected || !object3d) continue;
    if (playerPos.distanceTo(object3d.position) > DATA_HINT_RADIUS) continue;

    const key = entity.name ?? "datapad";
    const marker = getMarker(key, "DATA", "waypoint-data");
    _world.copy(object3d.position);
    _world.addScaledVector(_world.clone().normalize(), 2);
    if (placeMarker(marker, _world, object3d.position, playerPos, false)) _touched.add(key);
  }

  for (const [key, marker] of markers) {
    if (!_touched.has(key)) marker.root.style.display = "none";
  }
}
