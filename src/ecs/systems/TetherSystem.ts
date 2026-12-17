import * as THREE from "three";
import RAPIER from "@dimforge/rapier3d-compat";
import { queries } from "../World";
import type { Entity } from "../components";
import { inputManager } from "../../managers/InputManager";
import { renderer } from "../../core/Renderer";
import { physicsManager } from "../../managers/PhysicsManager";
import { gameState } from "../../core/GameState";
import { events } from "../../utils/EventBus";
import { audioManager } from "../../managers/AudioManager";
import { ALL_GROUPS, STATIC_ONLY, interactionGroups } from "../../core/CollisionGroups";
import { damageCreature, stunCreature } from "./CreatureSystem";
import { tetherLanding } from "../factories/SiteFactory";

/**
 * The tether (Chapter 2): a grapple line fired where the camera looks.
 *
 *   rock or structure   reels the player in, then pops them up over the
 *                       lip: the way up the rim station's basalt shelf
 *   a creature          yanks it to the player's feet, stunned: pulls a
 *                       spitter off its perch (brutes are too heavy)
 *
 * The character controller asks `tetherVelocity()` each tick; while a pull
 * runs it replaces gravity, jumping and walking.
 */

const RANGE = 34; // metres from the player
const PULL_SPEED = 19;
const PULL_MAX_TIME = 2.4;
const ARRIVE = 1.6; // close enough to the anchor: let go
const LIFT = 1.6; // the pull aims this far above the hit, so it ends over a lip
const POP_UP = 8.5; // release velocity: up...
const POP_ON = 4.5; // ...and on, over the edge
const STUCK_TIME = 0.5; // no progress for this long: let go
const COOLDOWN = 0.5;
const YANK_TIME = 0.3;
const YANK_DAMAGE = 15;
const YANK_STUN = 1.0;
// A yank is a pick, not a stun-lock: it has its own cooldown (the pull
// for climbing keeps its half second). A creature caught while it is
// recharging stops the line: no yank, and no pull into the fight behind it.
const YANK_COOLDOWN = 4;
const CREATURE_HIT_RADIUS = 1.4;
const LINE_FADE = 0.18;

type Pull = {
  mode: "pull";
  anchor: THREE.Vector3;
  /** After reaching `anchor`, carry on to here (an anchor post's deck). */
  then?: THREE.Vector3;
  /** On the last leg, onto a deck: set down, no pop. */
  landing?: boolean;
  t: number;
  best: number;
  stuck: number;
};
type Yank = { mode: "yank"; entity: Entity; t: number; from: THREE.Vector3; to: THREE.Vector3 };
let state: { mode: "idle" } | Pull | Yank = { mode: "idle" };
let cooldown = 0;
let yankCooldown = 0;
let lineFade = 0;
const lineEnd = new THREE.Vector3();
let line: THREE.Mesh | null = null;
const stats = {
  pulls: 0,
  yanks: 0,
  misses: 0,
  /** How the last yank ended: metres from the player, and stunned or not. */
  lastYank: null as { distance: number; stunned: boolean } | null,
};

const _o = new THREE.Vector3();
const _d = new THREE.Vector3();
const _p = new THREE.Vector3();
const _v = new THREE.Vector3();
const _n = new THREE.Vector3();
const _core = new THREE.Vector3();
const UP = new THREE.Vector3(0, 1, 0);

/** Velocity the tether imposes on the player this tick, or null. */
export function tetherVelocity(pos: THREE.Vector3): THREE.Vector3 | null {
  if (state.mode !== "pull") return null;
  return _v.copy(state.anchor).sub(pos).normalize().multiplyScalar(PULL_SPEED);
}

/** For tests and the HUD. */
export function tetherState() {
  const target = state.mode === "pull" ? state.anchor : null;
  return {
    mode: state.mode,
    ...stats,
    target: target ? { x: target.x, y: target.y, z: target.z } : null,
    leg: state.mode === "pull" ? (state.then ? 1 : 2) : 0,
  };
}

function playerPos(out: THREE.Vector3): THREE.Vector3 | null {
  const rb = queries.player.first?.rigidBody;
  if (!rb) return null;
  const t = rb.translation();
  return out.set(t.x, t.y, t.z);
}

/** The core of a creature, where a line or a shot connects. */
function coreOf(e: Entity, out: THREE.Vector3): THREE.Vector3 {
  const core = e.object3d!.userData.core as THREE.Object3D | undefined;
  if (core) return core.getWorldPosition(out);
  return out.copy(e.object3d!.position).addScaledVector(_n.copy(e.object3d!.position).normalize(), 0.4);
}

/** Fire along a ray. Returns what it caught: "creature", "anchor" or "miss". */
function fire(origin: THREE.Vector3, dir: THREE.Vector3): "creature" | "anchor" | "miss" {
  const player = queries.player.first;
  const me = playerPos(_p);
  if (!player?.rigidBody || !me) return "miss";
  cooldown = COOLDOWN;

  // A creature on the line, nearest first (brutes are too heavy to move)
  let creature: Entity | null = null;
  let creatureT = Infinity;
  for (const e of queries.creatures.entities) {
    const c = e.creature;
    if (!c || c.kind === "brute" || c.kind === "warden" || c.kind === "pillar") continue; // too heavy, or rooted
    if (c.state === "dying" || c.state === "burrow" || c.state === "tunnel") continue;
    coreOf(e, _core);
    const t = _core.clone().sub(origin).dot(dir);
    if (t <= 0) continue;
    const off = origin.clone().addScaledVector(dir, t).distanceTo(_core);
    if (off < CREATURE_HIT_RADIUS && _core.distanceTo(me) < RANGE && t < creatureT) {
      creature = e;
      creatureT = t;
    }
  }

  // Rock or structure (never sensors, debris or the player)
  const ray = new RAPIER.Ray({ x: origin.x, y: origin.y, z: origin.z }, { x: dir.x, y: dir.y, z: dir.z });
  const hit = physicsManager.world.castRay(
    ray,
    RANGE + origin.distanceTo(me) + 1,
    true,
    RAPIER.QueryFilterFlags.EXCLUDE_SENSORS,
    interactionGroups(ALL_GROUPS, STATIC_ONLY),
    undefined,
    player.rigidBody,
  );
  const hitT = hit ? hit.timeOfImpact : Infinity;

  if (creature && creatureT < hitT && yankCooldown > 0) {
    audioManager.playUIClick();
    lineEnd.copy(coreOf(creature, _core));
    lineFade = 0.5;
    return "miss";
  }
  audioManager.playTether();
  if (creature && creatureT < hitT) {
    yankCooldown = YANK_COOLDOWN;
    const c = creature.creature!;
    const from = creature.object3d!.position.clone();
    // To the player's feet, a couple of metres in front
    const fwd = dir.clone().projectOnPlane(_n.copy(me).normalize()).normalize();
    const to = me.clone().addScaledVector(fwd, 2.4);
    if (!damageCreature(creature, YANK_DAMAGE)) stunCreature(creature, YANK_STUN, me, 0);
    if (c.state !== "dying") state = { mode: "yank", entity: creature, t: 0, from, to };
    stats.yanks++;
    audioManager.playTetherReel();
    lineEnd.copy(coreOf(creature, _core));
    lineFade = 1;
    events.emit("tool:used", "tether");
    return "creature";
  }
  if (hit) {
    const at = origin.clone().addScaledVector(dir, hitT);
    if (at.distanceTo(me) <= RANGE) {
      // An anchor post reels the player onto the deck behind it; plain rock
      // pulls to just above where the line caught, so it ends over a lip
      const post = tetherLanding(at);
      const anchor = post ? post.via.clone() : at.addScaledVector(_n.copy(at).normalize(), LIFT);
      state = { mode: "pull", anchor, then: post?.landing.clone(), t: 0, best: Infinity, stuck: 0 };
      stats.pulls++;
      lineEnd.copy(anchor);
      lineFade = 1;
      const pc = player.playerControl;
      if (pc) pc.grounded = false;
      events.emit("tool:used", "tether");
      return "anchor";
    }
  }
  stats.misses++;
  events.emit("log:message", "TETHER — NOTHING IN REACH", "info");
  return "miss";
}

function release(pop: boolean) {
  const player = queries.player.first;
  if (state.mode === "pull" && !pop && player?.playerControl) {
    player.playerControl.velocity = { x: 0, y: 0, z: 0 }; // set down where it ended
  }
  if (state.mode === "pull" && pop && player?.playerControl) {
    const me = playerPos(_p);
    if (me) {
      _n.copy(me).normalize();
      _v.copy(state.anchor).sub(me).projectOnPlane(_n);
      if (_v.lengthSq() > 1e-4) _v.normalize();
      const v = _v.multiplyScalar(POP_ON).addScaledVector(_n, POP_UP);
      player.playerControl.velocity = { x: v.x, y: v.y, z: v.z };
    }
  }
  state = { mode: "idle" };
}

/** Fixed tick, before the character controller. */
export function updateTetherSystem(dt: number) {
  cooldown = Math.max(0, cooldown - dt);
  yankCooldown = Math.max(0, yankCooldown - dt);
  const player = queries.player.first;
  const pc = player?.playerControl;
  const pressed = inputManager.consumePressed("action");
  if (!pc || !gameState.isPlaying || !pc.hasTether) {
    if (state.mode !== "idle") release(false);
    return;
  }
  const me = playerPos(_p);
  if (!me) return;

  if (state.mode === "pull") {
    const s = state;
    s.t += dt;
    const d = me.distanceTo(s.anchor);
    if (d < s.best - 0.05) {
      s.best = d;
      s.stuck = 0;
    } else s.stuck += dt;
    lineEnd.copy(s.anchor);
    if (d < ARRIVE && s.then) {
      // Over the lip: across onto the deck, then let gravity set them down
      s.anchor = s.then;
      s.then = undefined;
      s.t = 0;
      s.best = Infinity;
      s.stuck = 0;
      s.landing = true;
    } else if (d < ARRIVE || s.t > PULL_MAX_TIME || s.stuck > STUCK_TIME) {
      release(!s.landing);
    }
    else if (pressed) release(false); // let go mid-air
    return;
  }

  if (state.mode === "yank") {
    const s = state;
    s.t += dt;
    const k = Math.min(1, s.t / YANK_TIME);
    const c = s.entity.creature;
    if (!c || c.state === "dying") {
      state = { mode: "idle" };
      return;
    }
    // Along the surface toward the player; the creature system keeps it on the ground
    const r = s.entity.object3d!.position.length();
    _v.copy(s.from).normalize().lerp(_n.copy(s.to).normalize(), k).normalize();
    s.entity.object3d!.position.copy(_v).multiplyScalar(r);
    lineEnd.copy(coreOf(s.entity, _core));
    if (k >= 1) {
      stats.lastYank = { distance: s.entity.object3d!.position.distanceTo(me), stunned: c.state === "stunned" };
      state = { mode: "idle" };
    }
    return;
  }

  if (pressed && cooldown <= 0) {
    renderer.camera.getWorldPosition(_o);
    renderer.camera.getWorldDirection(_d);
    fire(_o.clone(), _d.clone());
  }
}

/**
 * Test hook: fire from the player's chest toward a world point. With
 * `onlyIfClear`, first cast the same line to the point, in the same frame,
 * and return "blocked" without firing if rock or structure is in the way:
 * a check made a call earlier can be stale by the time the line goes out.
 */
export function debugTetherAt(target: { x: number; y: number; z: number }, onlyIfClear = false): string {
  const player = queries.player.first;
  const me = playerPos(_p);
  if (!me || !player?.rigidBody) return "miss";
  const origin = me.clone().addScaledVector(_n.copy(me).normalize(), 1.2);
  const to = new THREE.Vector3(target.x, target.y, target.z).sub(origin);
  const len = to.length();
  const dir = to.normalize();
  if (onlyIfClear) {
    const hit = physicsManager.world.castRay(
      new RAPIER.Ray({ x: origin.x, y: origin.y, z: origin.z }, { x: dir.x, y: dir.y, z: dir.z }),
      len,
      true,
      RAPIER.QueryFilterFlags.EXCLUDE_SENSORS,
      interactionGroups(ALL_GROUPS, STATIC_ONLY),
      undefined,
      player.rigidBody,
    );
    if (hit) return "blocked";
  }
  cooldown = 0;
  return fire(origin, dir);
}

/** Render tick: the line from the player's hand to what it holds. */
export function updateTetherVisuals(delta: number) {
  const player = queries.player.first;
  if (!player?.object3d) return;
  if (state.mode === "idle") lineFade = Math.max(0, lineFade - delta / LINE_FADE);
  if (!line) {
    line = new THREE.Mesh(
      new THREE.CylinderGeometry(0.035, 0.035, 1, 6, 1, true),
      new THREE.MeshBasicMaterial({ color: 0x66fff0, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }),
    );
    line.frustumCulled = false;
    renderer.scene.add(line);
  }
  line.visible = lineFade > 0;
  if (!line.visible) return;
  const hand = _o.copy(player.object3d.position).addScaledVector(_n.copy(player.object3d.position).normalize(), 1.1);
  const span = _d.copy(lineEnd).sub(hand);
  const len = span.length();
  line.position.copy(hand).addScaledVector(span, 0.5);
  line.quaternion.setFromUnitVectors(UP, span.divideScalar(len || 1));
  line.scale.set(1, len, 1);
  (line.material as THREE.MeshBasicMaterial).opacity = 0.85 * lineFade;
}
