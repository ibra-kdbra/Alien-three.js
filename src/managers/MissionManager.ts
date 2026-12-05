import * as THREE from "three";
import { events } from "../utils/EventBus";
import { gameState } from "../core/GameState";
import { queries } from "../ecs/World";
import { renderer } from "../core/Renderer";
import { audioManager } from "./AudioManager";
import { evacSecondsTotal } from "../core/GameSettings";
import { cachePosition } from "../ecs/factories/CacheFactory";
import { spawnWave, clearCreatures } from "../ecs/systems/CreatureSystem";
import { restoreBeacons } from "../ecs/systems/BeaconSystem";
import { BEACON_DIRECTIONS } from "../ecs/factories/BeaconFactory";
import { getPlanetHeight } from "../ecs/factories/PlanetFactory";
import { snapTransform } from "../ecs/systems/PhysicsSystem";
import { activeChapter, fillCounts, flattenObjectives } from "../campaign";
import type {
  EvacuateObjective,
  LogLine,
  Objective,
  Outcome,
  TargetRef,
  WaveSpec,
} from "../campaign/types";
import { transmissions } from "./TransmissionManager";
import { saves, type ObjectiveStatus } from "./SaveManager";

/**
 * The mission director. It runs a chapter built from campaign data
 * (src/campaign): acts of objectives played in order, each applying its
 * outcome when finished. It owns the single active objective, the act
 * cards, the objective HUD, checkpoints, the storm countdown and the
 * end-of-run stats. Systems read `missionState` to know what the player
 * should be doing; the WaypointSystem asks `getMissionTarget()` where to
 * point; the BeaconSystem asks `currentWave()` what a booting relay vents.
 *
 * Checkpoints: the status of every objective is saved after each one
 * finishes. A one-click retry or CONTINUE resumes from it; a new run
 * clears it; winning the chapter records the win and clears it.
 */

const PLANET_RADIUS = 200;

const chapter = activeChapter();
const steps = flattenObjectives(chapter);

/** Fill `{n}` and `{total}` for an objective. */
function fill(text: string, objective: Objective): string {
  return fillCounts(chapter, objective, text);
}

const firstRelay = steps.find((s) => s.objective.kind === "relay")?.objective;
const firstEvac = steps.find((s) => s.objective.kind === "evacuate")?.objective as
  | EvacuateObjective
  | undefined;

export const missionState = {
  chapterId: chapter.id,
  /** -1 before the game starts; otherwise the index of the current act. */
  actIndex: -1,
  /** Id of the objective being played (null between acts). */
  objectiveId: null as string | null,
  /** Relay index the BeaconSystem treats as the live objective. */
  currentBeaconIndex: firstRelay?.kind === "relay" ? firstRelay.relay : -1,
  beaconsOnline: 0,
  cacheFound: false,
  evacActive: false,
  evacRemaining: firstEvac?.seconds ?? 0,
  evacTotal: firstEvac?.seconds ?? 0,
};

export interface MissionTarget {
  label: string;
  className: string;
  position: THREE.Vector3;
}

const _target: MissionTarget = {
  label: "",
  className: "",
  position: new THREE.Vector3(),
};

/** Where a target sits, or null when it no longer exists. */
function resolveTarget(ref: TargetRef, out: THREE.Vector3): THREE.Vector3 | null {
  switch (ref.kind) {
    case "cache":
      return out.copy(cachePosition);
    case "relay":
      for (const b of queries.beacons) {
        if (!b.object3d || !b.beacon || b.beacon.collected) continue;
        if (b.object3d.userData.index !== ref.index) continue;
        return out.copy(b.object3d.position);
      }
      return null;
    case "dropship": {
      const d = queries.dropships.first;
      if (!d?.object3d || d.dropship?.activated) return null;
      return out.copy(d.object3d.position);
    }
  }
}

/** Surface direction of a target, for placing the player on a restore. */
function targetDirection(objective: Objective): THREE.Vector3 | null {
  if (objective.kind === "relay") return BEACON_DIRECTIONS[objective.relay]?.clone() ?? null;
  if (objective.target.kind === "cache") return cachePosition.clone().normalize();
  if (objective.target.kind === "relay") return BEACON_DIRECTIONS[objective.target.index]?.clone() ?? null;
  return null;
}

function targetOf(objective: Objective): TargetRef {
  return objective.kind === "relay" ? { kind: "relay", index: objective.relay } : objective.target;
}

const EVAC_FOG_BASE = 0.004;
const EVAC_FOG_STORM = 0.012;
const BASE_FOG_COLOR = new THREE.Color(0x38203e); // dusty mauve (matches main.ts)
const STORM_FOG_COLOR = new THREE.Color(0x1d242c); // cold storm slate

class MissionManager {
  private objectivePanel!: HTMLElement;
  private objectiveAct!: HTMLElement;
  private objectiveText!: HTMLElement;
  private objectiveDist!: HTMLElement;

  private actCard!: HTMLElement;
  private actNum!: HTMLElement;
  private actTitle!: HTMLElement;
  private actSub!: HTMLElement;

  /** Objective id → status; ids not present are still open. */
  private status: Record<string, ObjectiveStatus> = {};
  /** Index into `steps` of the objective being played, -1 between acts. */
  private active = -1;
  private pendingAct = -1;
  private actTimer: number | undefined;

  private stats = { time: 0, distance: 0, o2Collected: 0, padsFound: 0, kills: 0 };
  private lastPos = new THREE.Vector3();
  private hasLastPos = false;
  private tick = 0;
  private warned = new Set<number>();
  private ended = false;
  private evacSpawnTimer = 0;
  private evacPackCounter = 0;

  constructor() {
    this.buildDOM();

    events.on("game:start", (opts) => {
      const resume = !!opts?.resume && saves.hasProgress(chapter.id);
      if (!resume) saves.clearCheckpoint(); // a new run is a fresh story
      window.setTimeout(() => {
        if (resume) this.restoreFromCheckpoint();
        else this.startAct(0);
      }, chapter.acts[0].enterDelayMs);
    });

    events.on("beacon:collected", (_count, _total, relay) => this.onRelayOnline(relay));

    events.on("datapad:collected", (loreIndex: number) => {
      this.stats.padsFound++;
      const pad = chapter.world.dataPads[loreIndex];
      if (pad) transmissions.play({ header: pad.header, body: pad.body, channel: "log" });
    });

    events.on("pickup:collected", (amount: number) => {
      this.stats.o2Collected += amount;
    });

    events.on("creature:killed", () => {
      this.stats.kills++;
    });

    events.on("mission:complete", () => this.onWin());
    events.on("game:over", () => {
      this.ended = true;
      this.objectivePanel.style.display = "none";
      clearCreatures();
    });
  }

  /** Snapshot of the run stats (win screen + smoke test). */
  public getStats() {
    return { ...this.stats };
  }

  /** The objective being played, or null between acts. */
  public get current(): Objective | null {
    return this.active >= 0 ? steps[this.active].objective : null;
  }

  /** The single navigation target for the current objective (null = no marker). */
  public target(): MissionTarget | null {
    const objective = this.current;
    if (!objective || this.status[objective.id]) return null;
    if (!resolveTarget(targetOf(objective), _target.position)) return null;
    _target.label = fill(objective.marker.label, objective);
    _target.className = objective.marker.className;
    return _target;
  }

  /** The wave the live relay vents when it boots. */
  public currentWave(): WaveSpec | null {
    for (const { objective } of steps) {
      if (objective.kind === "relay" && objective.relay === missionState.currentBeaconIndex) {
        return objective.wave;
      }
    }
    return null;
  }

  /** Fixed-tick update, called from the engine at 60Hz. */
  public update(dt: number) {
    if (this.ended || !gameState.isPlaying || missionState.actIndex < 0) return;

    const player = queries.player.first;
    if (!player?.object3d) return;
    const playerPos = player.object3d.position;

    // Run stats: sim time + honest ground distance (skip teleports/respawns)
    this.stats.time += dt;
    if (this.hasLastPos) {
      const step = this.lastPos.distanceTo(playerPos);
      if (step < 5) this.stats.distance += step;
    }
    this.lastPos.copy(playerPos);
    this.hasLastPos = true;

    const objective = this.current;
    if (objective?.kind === "reach" && !this.status[objective.id]) {
      const at = resolveTarget(objective.target, _reach);
      if (at && playerPos.distanceTo(at) < objective.radius) this.complete(this.active);
    }
    if (objective?.kind === "evacuate" && missionState.evacActive) {
      if (this.updateEvacuation(objective, dt, playerPos)) return;
    }

    // Throttled HUD refresh (~4Hz is plenty for a distance readout)
    if (++this.tick % 15 === 0) this.refreshObjectiveHUD(playerPos);
  }

  // --- Objective flow ---

  private isOpen(i: number): boolean {
    return !this.status[steps[i].objective.id];
  }

  private firstOpen(): number {
    for (let i = 0; i < steps.length; i++) if (this.isOpen(i)) return i;
    return -1;
  }

  /** Keep the compatibility fields other systems and the tests read in step. */
  private syncState() {
    let online = 0;
    let cache = false;
    let liveRelay = -1;
    for (const { objective } of steps) {
      const s = this.status[objective.id];
      if (objective.kind === "relay") {
        if (s === "done") online++;
        else if (!s && liveRelay < 0) liveRelay = objective.relay;
      }
      if (objective.kind === "reach" && objective.target.kind === "cache" && s === "done") cache = true;
    }
    missionState.beaconsOnline = online;
    missionState.cacheFound = cache;
    if (liveRelay >= 0) missionState.currentBeaconIndex = liveRelay;
  }

  /** Finish objective `i`: apply its outcome, save, move on. */
  private complete(i: number) {
    const { objective } = steps[i];
    if (this.status[objective.id]) return;
    this.status[objective.id] = "done";
    if (objective.onComplete) this.applyOutcome(objective.onComplete);
    this.syncState();
    saves.setCheckpoint(chapter.id, this.status);
    this.next();
  }

  /** Play the next open objective now, or after its act card. */
  private next() {
    const i = this.firstOpen();
    if (i < 0) return; // the chapter ends with mission:complete
    const act = steps[i].act;
    if (act === missionState.actIndex) {
      if (this.active !== i) this.activate(i);
      return;
    }
    this.active = -1;
    missionState.objectiveId = null;
    if (this.pendingAct === act) return;
    this.pendingAct = act;
    window.clearTimeout(this.actTimer);
    this.actTimer = window.setTimeout(() => {
      this.pendingAct = -1;
      this.startAct(act);
    }, chapter.acts[act].enterDelayMs);
  }

  private startAct(index: number) {
    const act = chapter.acts[index];
    if (!act) return;
    missionState.actIndex = index;

    this.actNum.textContent = act.card.num;
    this.actTitle.textContent = act.card.title;
    this.actSub.textContent = act.card.sub;
    this.actCard.classList.add("visible");
    window.setTimeout(() => this.actCard.classList.remove("visible"), 4200);
    audioManager.playUIClick();
    audioManager.setActTone(act.tone);

    events.emit("log:message", `${act.card.num} — ${act.card.title}`, "warn");
    this.objectivePanel.style.display = "";

    const i = this.firstOpen();
    if (i >= 0 && steps[i].act === index && this.active !== i) this.activate(i);
    else this.updateObjectiveText();
  }

  private activate(i: number) {
    this.active = i;
    const { objective } = steps[i];
    missionState.objectiveId = objective.id;
    this.syncState();

    if (objective.kind === "evacuate") {
      missionState.evacActive = true;
      missionState.evacTotal = evacSecondsTotal(objective.seconds); // assist grants +60s
      missionState.evacRemaining = missionState.evacTotal;
      this.evacSpawnTimer = objective.pursuit.firstAfter;
      this.evacPackCounter = 0;
      this.warned.clear();
      this.objectivePanel.classList.add("objective-evac");
    }

    this.updateObjectiveText();
    if (objective.announce) this.log([fill(objective.announce[0], objective), objective.announce[1]]);
    if (objective.alarm) audioManager.playLowOxygenWarning();
  }

  private applyOutcome(outcome: Outcome) {
    for (const line of outcome.transmissions ?? []) transmissions.play(line);
    const pc = queries.player.first?.playerControl;
    if (pc && outcome.oxygen) {
      pc.oxygen = Math.min(pc.maxOxygen, pc.oxygen + outcome.oxygen);
      events.emit("player:oxygen:changed", pc.oxygen, pc.maxOxygen);
    }
    if (pc && outcome.grantCutter) {
      pc.hasCutter = true;
      events.emit("log:message", "ARC CUTTER SALVAGED — HOLD [LMB] TO FIRE", "success");
    }
    for (const line of outcome.logs ?? []) this.log(line);
  }

  private log([text, tone]: LogLine) {
    events.emit("log:message", text, tone);
  }

  /** A relay came online (BeaconSystem). */
  private onRelayOnline(relay: number) {
    const i = steps.findIndex((s) => s.objective.kind === "relay" && s.objective.relay === relay);
    if (i < 0 || !this.isOpen(i)) return;

    // Reached ahead of the story (a relay before the cache): the objectives
    // it jumped are skipped, not played, and the run carries on from here.
    for (let k = 0; k < i; k++) if (this.isOpen(k)) this.status[steps[k].objective.id] = "skipped";
    if (missionState.actIndex < steps[i].act) missionState.actIndex = steps[i].act;
    this.complete(i);
  }

  /** Storm countdown, fog and pursuers. Returns true if the run just ended. */
  private updateEvacuation(objective: EvacuateObjective, dt: number, playerPos: THREE.Vector3) {
    missionState.evacRemaining = Math.max(0, missionState.evacRemaining - dt);

    const progress = 1 - missionState.evacRemaining / missionState.evacTotal;
    const fog = renderer.scene.fog as THREE.FogExp2 | null;
    if (fog) {
      fog.density = EVAC_FOG_BASE + progress * (EVAC_FOG_STORM - EVAC_FOG_BASE);
      fog.color.copy(BASE_FOG_COLOR).lerp(STORM_FOG_COLOR, progress);
    }

    for (const w of objective.warnings) {
      if (missionState.evacRemaining <= w && !this.warned.has(w)) {
        this.warned.add(w);
        events.emit("log:message", `STORM WALL: T-${w} SECONDS`, "danger");
        audioManager.playLowOxygenWarning();
      }
    }

    if (missionState.evacRemaining <= 0) {
      missionState.evacActive = false;
      events.emit("game:over", objective.failReason);
      this.log(objective.failLog);
      return true;
    }

    this.evacSpawnTimer -= dt;
    if (this.evacSpawnTimer <= 0) {
      const p = objective.pursuit;
      this.evacSpawnTimer = p.every;
      this.evacPackCounter++;
      if (queries.player.first?.playerControl?.hasCutter) {
        spawnWave(p.size, playerPos, this.evacPackCounter % p.spitterEvery === 0 ? 1 : 0);
      }
    }
    return false;
  }

  // --- Checkpoints ---

  private restoreFromCheckpoint() {
    const cp = saves.checkpoint;
    if (!cp || cp.chapter !== chapter.id) return this.startAct(0);

    for (const { objective } of steps) {
      const s = cp.status[objective.id];
      if (s) this.status[objective.id] = s;
    }

    // Fast-forward what finished objectives left in the world: relays
    // online (no waves, no logs, no O₂), the cutter back in hand
    const relays: number[] = [];
    let cutter = false;
    let last: Objective | null = null;
    for (const { objective } of steps) {
      if (this.status[objective.id] !== "done") continue;
      if (objective.kind === "relay") relays.push(objective.relay);
      if (objective.onComplete?.grantCutter) cutter = true;
      last = objective;
    }
    restoreBeacons(relays);
    this.syncState();

    const player = queries.player.first;
    if (player?.playerControl) {
      const pc = player.playerControl;
      if (cutter) pc.hasCutter = true;
      pc.oxygen = pc.maxOxygen;
      events.emit("player:oxygen:changed", pc.oxygen, pc.maxOxygen);
    }

    // Stand where the last finished objective was
    const dir = last ? targetDirection(last) : null;
    if (dir && player?.rigidBody && player.playerControl) {
      const pos = dir.multiplyScalar(getPlanetHeight(dir, PLANET_RADIUS) + 1.5);
      player.rigidBody.setTranslation({ x: pos.x, y: pos.y, z: pos.z }, true);
      player.playerControl.velocity = { x: 0, y: 0, z: 0 };
      // Snap the visual/interp position too: with every relay marked online,
      // one stale tick at the pad-side spawn would trigger instant extraction.
      snapTransform(player);
    }

    events.emit("log:message", "CHECKPOINT RESTORED — SUIT RECHARGED", "success");
    const i = this.firstOpen();
    this.startAct(i >= 0 ? steps[i].act : chapter.acts.length - 1);
  }

  private onWin() {
    this.ended = true;
    this.objectivePanel.style.display = "none";
    clearCreatures();
    const evac = steps.find((s) => s.objective.kind === "evacuate");
    if (evac) this.status[evac.objective.id] = "done";
    saves.recordWin(chapter.id, this.stats.time); // also clears the checkpoint

    const screen = document.getElementById("mission-complete-screen");
    const content = screen?.querySelector(".overlay-content");
    if (!content) return;

    const reason = content.querySelector(".overlay-reason");
    if (reason) reason.textContent = chapter.ending.headline;

    const mm = Math.floor(this.stats.time / 60);
    const ss = Math.floor(this.stats.time % 60).toString().padStart(2, "0");
    const statsDiv = document.createElement("div");
    statsDiv.className = "mission-stats";
    statsDiv.innerHTML = [
      `<div><span>SURFACE TIME</span><span>${mm}:${ss}</span></div>`,
      `<div><span>DISTANCE COVERED</span><span>${Math.round(this.stats.distance)}m</span></div>`,
      `<div><span>STORM-SPAWN DOWN</span><span>${this.stats.kills}</span></div>`,
      `<div><span>O₂ RECOVERED</span><span>${Math.round(this.stats.o2Collected)}%</span></div>`,
      `<div><span>MERIDIAN LOGS</span><span>${this.stats.padsFound}/${chapter.world.dataPads.length}</span></div>`,
    ].join("");
    const prompt = content.querySelector(".overlay-prompt");
    content.insertBefore(statsDiv, prompt);

    const epitaph = document.createElement("p");
    epitaph.className = "mission-epitaph";
    epitaph.textContent = chapter.ending.epitaph;
    content.insertBefore(epitaph, prompt);
  }

  // --- HUD ---

  private updateObjectiveText() {
    const act = chapter.acts[missionState.actIndex];
    this.objectiveAct.textContent = act ? act.card.num : "";
    const objective = this.current;
    if (objective) this.objectiveText.textContent = fill(objective.text, objective);
  }

  private refreshObjectiveHUD(playerPos: THREE.Vector3) {
    const target = this.target();
    let line = target ? `${Math.round(playerPos.distanceTo(target.position))}m` : "";
    if (this.current?.kind === "evacuate" && missionState.evacActive) {
      const t = Math.ceil(missionState.evacRemaining);
      const mm = Math.floor(t / 60);
      const ss = (t % 60).toString().padStart(2, "0");
      line = `T-${mm}:${ss}${line ? " — " + line : ""}`;
    }
    this.objectiveDist.textContent = line;
  }

  private buildDOM() {
    // Objective panel — top center, inside the HUD so it fades in with it
    this.objectivePanel = document.createElement("div");
    this.objectivePanel.id = "objective-panel";
    this.objectivePanel.style.display = "none";
    this.objectiveAct = document.createElement("div");
    this.objectiveAct.className = "objective-act";
    this.objectiveText = document.createElement("div");
    this.objectiveText.className = "objective-text";
    this.objectiveDist = document.createElement("div");
    this.objectiveDist.className = "objective-dist";
    this.objectivePanel.append(this.objectiveAct, this.objectiveText, this.objectiveDist);
    document.getElementById("hud")?.appendChild(this.objectivePanel);

    // Act title card — full-screen flash on act transitions
    this.actCard = document.createElement("div");
    this.actCard.id = "act-card";
    this.actNum = document.createElement("div");
    this.actNum.className = "act-num";
    this.actTitle = document.createElement("div");
    this.actTitle.className = "act-title";
    this.actSub = document.createElement("div");
    this.actSub.className = "act-sub";
    this.actCard.append(this.actNum, this.actTitle, this.actSub);
    document.body.appendChild(this.actCard);
  }
}

const _reach = new THREE.Vector3();

export const missionManager = new MissionManager();

/** The single navigation target for the current objective (null = no marker). */
export function getMissionTarget(): MissionTarget | null {
  return missionManager.target();
}

/** The wave the live relay vents when it boots (BeaconSystem). */
export function currentWave(): WaveSpec | null {
  return missionManager.currentWave();
}

/** Engine hook: fixed-tick mission logic. */
export function updateMissionSystem(dt: number) {
  missionManager.update(dt);
}
