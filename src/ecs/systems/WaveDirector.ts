import * as THREE from "three";
import { windGusting } from "./WindSystem";
import { queries } from "../World";
import { events } from "../../utils/EventBus";
import { missionState } from "../../managers/MissionManager";
import type { Entity } from "../components";
import { PLANET_RADIUS } from "../../core/Constants";
import { moreToCome } from "./CreatureSystem";

/**
 * The wave director: one coordinator for every storm-spawn on the field,
 * run each fixed tick before the creatures move. It decides where each one
 * should be; CreatureSystem moves them there and runs their attacks.
 *
 *   perception  a creature sees the player within SIGHT (shorter in the
 *               storm) and hears the cutter, a sprint or the jetpack from
 *               further. It keeps hunting for a few seconds after losing
 *               them, then searches where it last knew them to be.
 *   tokens      at most MAX_ATTACKERS skitters may close in and lunge at
 *               once; the rest hold a ring around the player in evenly
 *               spread slots, so a crowd stays readable. Tokens rotate.
 *   spitters    keep their firing distance and move to a new perch on the
 *               ring after every shot, so standing still never solves them.
 *   morale      a badly hurt creature falls back once, then re-engages; a
 *               wave that loses half its number pulls back to regroup.
 *
 *   budget      one attack budget for every kind: a lunge, a bolt or an
 *               eruption costs 1, a stalker's strike or a heavy's slam 2,
 *               and nothing winds up unless the points are free. A slam
 *               always comes (it is the fight's centre) but holds its
 *               points, so the rest wait for it.
 *
 * Brutes ignore the rest of it: they walk at you and slam.
 */


export const MAX_ATTACKERS = 2;
/** Attack points: what may be winding up or striking at once (see budget above). */
export const ATTACK_BUDGET = 3;
const ATTACKING = new Set(["telegraph", "lunge", "windup", "crystal"]);
export const HOLD_RADIUS = 6.5; // where waiting skitters circle
export const SPITTER_RING = 13; // a spitter's firing distance
export const RETREAT_AT = 0.35; // fraction of max HP
export const RETREAT_TIME = 2.4;
export const REGROUP_TIME = 1.6;

const SIGHT = 24;
const SIGHT_STORM = 15;
const HEAR_FIRE = 32;
const HEAR_SPRINT = 14;
const HEAR_JET = 20;
const LOSE_AFTER = 4; // seconds out of reach before a creature gives up
const TOKEN_COOLDOWN = 1.4; // a skitter that just lunged waits its turn
const SLOT_DRIFT = 0.12; // rad/s: the ring turns slowly, so it feels alive

let firedAt = -Infinity;
/** The holding ring's rotation; it turns slowly so the circle feels alive. */
let ringAngle = 0;
let simTime = 0;
let nextWaveId = 1;
const waves = new Map<number, { size: number; regrouped: boolean }>();

events.on("player:fired", () => (firedAt = simTime));

/**
 * Whether a fight is on, for what should get out of its way (a recorded
 * log on screen) or rise to it (the music). On as soon as an engaged
 * creature is within FIGHT_RANGE; off once none has been for FIGHT_CALM
 * seconds, so the lull between two lunges isn't the end of it.
 * `intensity` (0–1) weighs what is close: a brute counts for more than a mite.
 */
export const fight = { on: false, intensity: 0 };
const FIGHT_RANGE = 34;
const FIGHT_CALM = 3.5;
const THREAT: Record<string, number> = {
  skitter: 0.22, spitter: 0.25, stalker: 0.35, burrower: 0.3, mite: 0.08, brute: 0.6, warden: 1, pillar: 0,
};
let calmFor = 0;

function setFight(on: boolean) {
  if (fight.on === on) return;
  fight.on = on;
  events.emit("fight:changed", on);
}

events.on("game:start", () => {
  calmFor = 0;
  fight.intensity = 0;
  setFight(false);
});
events.on("game:over", () => setFight(false));

const _p = new THREE.Vector3();
const _n = new THREE.Vector3();
const _t1 = new THREE.Vector3();
const _t2 = new THREE.Vector3();
const _v = new THREE.Vector3();
const _q = new THREE.Vector3();

/** A new spawn group; returns its id for the creatures to carry. */
export function registerWave(size: number): number {
  const id = nextWaveId++;
  waves.set(id, { size, regrouped: false });
  return id;
}

export function resetDirector() {
  waves.clear();
  firedAt = -Infinity;
}

/** A tangent basis at the player: angles around them are measured in it. */
function basisAt(pos: THREE.Vector3) {
  _n.copy(pos).normalize();
  _t1.set(0, 1, 0);
  if (Math.abs(_n.dot(_t1)) > 0.9) _t1.set(1, 0, 0);
  _t1.crossVectors(_n, _t1).normalize();
  _t2.crossVectors(_n, _t1).normalize();
}

function angleAround(pos: THREE.Vector3, center: THREE.Vector3): number {
  _v.copy(pos).sub(center);
  return Math.atan2(_v.dot(_t2), _v.dot(_t1));
}

/** The surface point `radius` metres from `center` at `angle` (basis set). */
function ringPoint(center: THREE.Vector3, angle: number, radius: number, out: { x: number; y: number; z: number }) {
  _q.copy(center)
    .addScaledVector(_t1, Math.cos(angle) * radius)
    .addScaledVector(_t2, Math.sin(angle) * radius)
    .normalize()
    .multiplyScalar(PLANET_RADIUS);
  out.x = _q.x;
  out.y = _q.y;
  out.z = _q.z;
}

function setGoal(c: NonNullable<Entity["creature"]>, x: number, y: number, z: number) {
  c.goal ??= { x, y, z };
  c.goal.x = x;
  c.goal.y = y;
  c.goal.z = z;
}

const ACTIVE = new Set(["hunt", "telegraph", "lunge", "windup"]);
/** The kinds that pull back when hurt or when their wave breaks. */
const FALLS_BACK = new Set(["skitter", "spitter", "stalker"]);

/** Fixed tick, before the creatures move. */
export function updateWaveDirector(dt: number) {
  simTime += dt;
  const player = queries.player.first;
  if (!player?.object3d || !player.playerControl) return;
  const pc = player.playerControl;
  _p.copy(player.object3d.position);
  basisAt(_p);

  const sight = missionState.stormActive || windGusting() ? SIGHT_STORM : SIGHT;
  const firing = simTime - firedAt < 0.5;

  const alive = queries.creatures.entities.filter((e) => e.creature && e.creature.state !== "dying");

  // --- Perception ---
  for (const e of alive) {
    const c = e.creature!;
    const d = e.object3d.position.distanceTo(_p);
    const perceived =
      d < sight ||
      (firing && d < HEAR_FIRE) ||
      (pc.isSprinting && d < HEAR_SPRINT) ||
      (pc.isJetpacking && d < HEAR_JET) ||
      c.hitFlash > 0; // shot: it knows where from
    if (perceived) {
      c.engaged = true;
      c.unseenFor = 0;
      c.lastKnown = { x: _p.x, y: _p.y, z: _p.z };
    } else {
      c.unseenFor = (c.unseenFor ?? 0) + dt;
      if (c.engaged && c.unseenFor > LOSE_AFTER) c.engaged = false;
    }
    c.tokenCooldown = Math.max(0, (c.tokenCooldown ?? 0) - dt);
  }

  // --- Is a fight on? ---
  let threat = 0;
  for (const e of alive) {
    const c = e.creature!;
    if (!c.engaged || c.state === "burrow") continue;
    if (e.object3d.position.distanceTo(_p) < FIGHT_RANGE) threat += THREAT[c.kind] ?? 0.2;
  }
  calmFor = threat > 0 ? 0 : calmFor + dt;
  setFight(threat > 0 || (fight.on && calmFor < FIGHT_CALM));
  const target = fight.on ? Math.min(1, Math.max(threat, 0.15)) : 0;
  fight.intensity += (target - fight.intensity) * Math.min(1, (target > fight.intensity ? 2 : 0.5) * dt);

  // --- Regroup: a wave that has lost half its number pulls back once ---
  for (const [id, w] of waves) {
    const members = alive.filter((e) => e.creature!.wave === id);
    if (members.length === 0) {
      waves.delete(id);
      continue;
    }
    if (!w.regrouped && w.size >= 4 && members.length <= Math.floor(w.size / 2)) {
      w.regrouped = true;
      for (const e of members) {
        const c = e.creature!;
        if (!FALLS_BACK.has(c.kind) || !ACTIVE.has(c.state)) continue;
        c.state = "retreat";
        c.stateTime = RETREAT_TIME - REGROUP_TIME; // a shorter fall-back than a wounded one
        c.token = false;
      }
      // (Not as the next stage comes up: "falling back" and "more surfacing" in one breath)
      if (!moreToCome()) events.emit("log:message", "THEY'RE FALLING BACK — REGROUPING", "warn");
    }
  }

  // --- Attack tokens: at most MAX_ATTACKERS skitters close in at once ---
  const skitters = alive.filter((e) => e.creature!.kind === "skitter");
  for (const e of skitters) {
    const c = e.creature!;
    if (c.token && (!c.engaged || !ACTIVE.has(c.state))) c.token = false;
  }
  let holders = skitters.filter((e) => e.creature!.token).length;
  if (holders < MAX_ATTACKERS) {
    const eligible = skitters
      .filter((e) => {
        const c = e.creature!;
        return c.engaged && !c.token && c.state === "hunt" && (c.tokenCooldown ?? 0) <= 0;
      })
      .sort((a, b) => a.object3d.position.distanceTo(_p) - b.object3d.position.distanceTo(_p));
    for (const e of eligible) {
      if (holders >= MAX_ATTACKERS) break;
      e.creature!.token = true;
      holders++;
    }
  }

  // --- Goals ---
  // Waiting skitters: evenly spaced around the player, keeping their order
  const waiting = skitters
    .filter((e) => {
      const c = e.creature!;
      return c.engaged && !c.token && c.state === "hunt";
    })
    .map((e) => ({ e, a: angleAround(e.object3d.position, _p) }))
    .sort((x, y) => x.a - y.a);
  ringAngle += dt * SLOT_DRIFT;
  if (waiting.length) {
    const n = waiting.length;
    const step = (Math.PI * 2) / n;
    // Keep their order around the player and pick the rotation of the
    // slots that moves them least
    const gap = (a: number, b: number) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));
    let bestShift = 0;
    let bestCost = Infinity;
    for (let shift = 0; shift < n; shift++) {
      let cost = 0;
      for (let i = 0; i < n; i++) cost += gap(waiting[i].a, ringAngle + ((i + shift) % n) * step);
      if (cost < bestCost) {
        bestCost = cost;
        bestShift = shift;
      }
    }
    waiting.forEach(({ e }, i) =>
      ringPoint(_p, ringAngle + ((i + bestShift) % n) * step, HOLD_RADIUS, (e.creature!.goal ??= { x: 0, y: 0, z: 0 })),
    );
  }

  for (const e of alive) {
    const c = e.creature!;
    if (c.state === "retreat") {
      // Away from the player, along the line it came in on
      _v.copy(e.object3d.position).sub(_p).normalize().multiplyScalar(10).add(e.object3d.position);
      _v.normalize().multiplyScalar(PLANET_RADIUS);
      setGoal(c, _v.x, _v.y, _v.z);
      continue;
    }
    if (!c.engaged) {
      // Searching: where it last knew the player to be, or where it surfaced
      const k = c.lastKnown;
      if (k) setGoal(c, k.x, k.y, k.z);
      else c.goal = undefined; // nothing to go on: hold
      continue;
    }
    if (c.kind === "brute" || c.kind === "warden" || (c.kind === "skitter" && c.token)) {
      setGoal(c, _p.x, _p.y, _p.z);
    } else if (c.kind === "spitter") {
      c.perch ??= angleAround(e.object3d.position, _p);
      ringPoint(_p, c.perch, SPITTER_RING, (c.goal ??= { x: 0, y: 0, z: 0 }));
    }
    // Waiting skitters already have their slot
  }
}

/** What an attack by `kind` costs from the budget. */
export function attackCost(kind: string): number {
  return kind === "brute" || kind === "warden" || kind === "stalker" ? 2 : 1;
}

/** Attack points in use: everything winding up or striking right now. */
export function attackLoad(): number {
  let n = 0;
  for (const e of queries.creatures.entities) {
    const c = e.creature;
    if (c && ATTACKING.has(c.state)) n += attackCost(c.kind);
  }
  return n;
}

/**
 * May a creature of `kind` start an attack now? A heavy always may (its
 * slam is the fight's centre and the others wait on it); the rest only
 * if the budget has room. Without points a skitter keeps its place in the
 * ring and a spitter keeps its perch: the next opening is theirs.
 */
export function mayAttack(kind: string): boolean {
  if (kind === "brute" || kind === "warden") return true;
  return attackLoad() + attackCost(kind) <= ATTACK_BUDGET;
}

/** A spitter just fired: it moves to a new perch on the ring. */
export function onSpitterFired(c: NonNullable<Entity["creature"]>, rand: () => number) {
  const swing = (0.55 + rand() * 0.4) * (rand() < 0.5 ? -1 : 1);
  c.perch = (c.perch ?? 0) + swing;
}

/** A skitter finished a lunge: it gives up its token and waits its turn. */
export function onLungeDone(c: NonNullable<Entity["creature"]>) {
  if (c.kind !== "skitter") return;
  c.token = false;
  c.tokenCooldown = TOKEN_COOLDOWN;
}

/** Diagnostics for tests: tokens held, how spread the ring is. */
export function directorDebug() {
  const alive = queries.creatures.entities.filter((e) => e.creature && e.creature.state !== "dying");
  const skitters = alive.filter((e) => e.creature!.kind === "skitter");
  return {
    tokens: skitters.filter((e) => e.creature!.token).length,
    attacking: skitters.filter((e) => ["telegraph", "lunge"].includes(e.creature!.state)).length,
    load: attackLoad(),
    waves: [...waves.values()].map((w) => ({ ...w })),
  };
}
