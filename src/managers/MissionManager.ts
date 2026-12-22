import * as THREE from "three";
import { atmosphere } from "../core/Atmosphere";
import { choiceUI } from "../ui/Choice";
import { wind } from "../ecs/systems/WindSystem";
import { events } from "../utils/EventBus";
import { gameState, endRun } from "../core/GameState";
import { queries } from "../ecs/World";
import { audioManager } from "./AudioManager";
import { evacSecondsTotal, gameSettings } from "../core/GameSettings";
import { cachePosition } from "../ecs/factories/CacheFactory";
import {
  spawnWave,
  spawnBrute,
  spawnStalkers,
  dissolveStalkers,
  spawnBurrowers,
  spawnMites,
  spawnWarden,
  wardenAlive,
  clearCreatures,
  openFightGate,
  closeFightGate,
  gateAlive,
} from "../ecs/systems/CreatureSystem";
import { sitePosition, setConsoleState, markConsolesOnline, playEcho, markEchoesRead, seatFigure } from "../ecs/factories/SiteFactory";
import { faceToward } from "../ecs/systems/CameraSystem";
import { restoreBeacons } from "../ecs/systems/BeaconSystem";
import { setNetwork } from "../core/Network";
import { BEACON_DIRECTIONS } from "../ecs/factories/BeaconFactory";
import { getPlanetHeight } from "../ecs/factories/PlanetFactory";
import { snapTransform } from "../ecs/systems/PhysicsSystem";
import { activeChapter, carriedTools, chapterById, describeProgress, fillCounts, flattenObjectives } from "../campaign";
import type {
  ActivateObjective,
  BossObjective,
  ChoiceObjective,
  EvacuateObjective,
  SurviveObjective,
  LogLine,
  Objective,
  Outcome,
  TargetRef,
  TransmissionLine,
  WaveSpec,
} from "../campaign/types";
import { transmissions } from "./TransmissionManager";
import { feed } from "../ui/Feed";
import { saves, type ObjectiveStatus } from "./SaveManager";
import { PLANET_RADIUS } from "../core/Constants";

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
  /** The storm is up (evacuation or a survive objective): stalkers hunt, sight drops. */
  stormActive: false,
  /** The dropship takes the player aboard (only while evacuating to it). */
  extractionOpen: false,
  /** A safe hub that refills the suit (a site position), once restored. */
  refuge: null as THREE.Vector3 | null,
  /** A machine being brought back: progress 0–1 and its fight. */
  boot: null as { label: string; progress: number } | null,
};

const REFUGE_RADIUS = 13;
export function refugeRadius() {
  return REFUGE_RADIUS;
}

/** What the objective banner shows (src/ui/Hud.ts). */
export interface HudObjective {
  eyebrow: string;
  text: string;
  kind: Objective["kind"] | null;
  /** One entry per relay in the chapter: online or not. */
  relays: boolean[];
  evac: { remaining: number; total: number; label: string } | null;
  /** A machine booting: the banner's eyebrow during its fight. */
  boot: { label: string; progress: number } | null;
  /** A boss fight is on. */
  boss: boolean;
  /** Chapter 4's wind clock: time to the next gust, or a gust blowing. */
  breath: { label: string; remaining: number; total: number; gust: boolean } | null;
}

/** The end of a won chapter, for the debrief. */
export interface ChapterResult {
  chapterNumber: number;
  chapterTitle: string;
  headline: string;
  epitaph: string;
  stats: { time: number; distance: number; o2Collected: number; padsFound: number; kills: number };
  padsTotal: number;
  /** Best time before this run (undefined on a first win). */
  previousBest?: number;
  transmission?: TransmissionLine;
  /** The next chapter, if the debrief should offer it. */
  next?: { id: string; number: number; title: string };
  band?: { eyebrow: string; title: string };
  title?: string;
  /** Played from the chapter's start (a run resumed at a checkpoint has no comparable time). */
  fullRun: boolean;
  /** The game's last chapter. */
  last: boolean;
}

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
    case "site": {
      const at = sitePosition(ref.id);
      return at ? out.copy(at) : null;
    }
  }
}

/** Surface direction of a target, for placing the player on a restore. */
function targetDirection(objective: Objective): THREE.Vector3 | null {
  if (objective.kind === "relay") return BEACON_DIRECTIONS[objective.relay]?.clone() ?? null;
  if (objective.target.kind === "cache") return cachePosition.clone().normalize();
  if (objective.target.kind === "relay") return BEACON_DIRECTIONS[objective.target.index]?.clone() ?? null;
  if (objective.target.kind === "site") return sitePosition(objective.target.id)?.clone() ?? null;
  return null;
}

function targetOf(objective: Objective): TargetRef {
  return objective.kind === "relay" ? { kind: "relay", index: objective.relay } : objective.target;
}

const ACT_CARD_MS = 3200;
/** The longest an act or a chapter's end waits for lines still being told (sim s). */
const STORY_WAIT_MAX = 25;
/** The quiet after the last line before the next act lands (sim s). */
const STORY_BEAT = 1.5;

class MissionManager {
  private actCard!: HTMLElement;
  private actNum!: HTMLElement;
  private actTitle!: HTMLElement;
  private actSub!: HTMLElement;

  /** Objective id → status; ids not present are still open. */
  private status: Record<string, ObjectiveStatus> = {};
  /** Index into `steps` of the objective being played, -1 between acts. */
  private active = -1;
  private pendingAct = -1;
  /**
   * The next act's start, counted in sim seconds: it waits out the pause
   * menu and the deploy screen, and dies with the run (a wall-clock timer
   * used to open an act on the death screen).
   */
  private due: { left: number; run: () => void; story?: boolean } | null = null;
  /** Sim seconds a step due after the story has waited for it, and the quiet after. */
  private storyWait = 0;
  private storyQuiet = 0;
  /** Codex entries held until the lines that reveal them have been heard. */
  private heldCodex: string[] = [];
  /** Sim seconds the act card has left on screen. */
  private cardLeft = 0;

  private stats = { time: 0, distance: 0, o2Collected: 0, padsFound: 0, kills: 0 };
  private lastPos = new THREE.Vector3();
  private hasLastPos = false;
  private warned = new Set<number>();
  /** The boss lines already said this run. */
  private bossSaid = new Set<string>();
  private ended = false;
  private evacSpawnTimer = 0;
  private evacPackCounter = 0;
  private bootStarted = false;
  private bootTime = 0;
  /** The console's own fight (0: it boots unopposed). */
  private bootGate = 0;
  private bossSpawned = false;
  /** The answer to the chapter's choice (null until made). */
  private branch: string | null = null;
  private choosing = false;

  constructor() {
    this.buildDOM();
    audioManager.setChapterMusic(chapter.number);

    events.on("game:start", (opts) => {
      const resume = !!opts?.resume && saves.hasProgress(chapter.id);
      if (!resume) saves.clearCheckpoint(); // a new run is a fresh story
      if (chapter.world.relaysOnline) restoreBeacons(BEACON_DIRECTIONS.map((_, i) => i));
      // What earlier chapters left standing
      if (chapter.world.restored) markConsolesOnline(chapter.world.restored);
      if (chapter.world.refuge) missionState.refuge = sitePosition(chapter.world.refuge)?.clone() ?? null;
      if (!resume && chapter.world.start) {
        const at = sitePosition(chapter.world.start);
        if (at) {
          // A step toward the first objective, facing it: the camera has
          // open deck behind it, and the way on is in view (from the deck's
          // centre it used to back into a console and stare at another)
          const first = steps[0]?.objective;
          const toward = first && resolveTarget(targetOf(first), _face) ? _face : null;
          const spot = at.clone();
          if (toward) {
            const dir = toward.clone().sub(at).projectOnPlane(_faceUp.copy(at).normalize());
            if (dir.lengthSq() > 1e-4) spot.addScaledVector(dir.normalize(), START_STEP);
          }
          placePlayer(spot);
          if (toward) faceToward(toward);
        }
      }
      // The tools the earlier chapters gave, carried into this one
      const pc = queries.player.first?.playerControl;
      const kit = carriedTools(chapter);
      if (pc && kit.cutter) pc.hasCutter = true;
      if (pc && kit.tether) pc.hasTether = true;
      // A resumed run is put back at once (the world exists by now), so it
      // shows behind "click to deploy"; the act itself opens on sim time
      if (resume) this.restoreFromCheckpoint();
      else this.openAct(0);
    });

    events.on("beacon:collected", (_count, _total, relay) => this.onRelayOnline(relay));

    // A sonar ping reads a memory crystal in range
    events.on("scanner:ping", () => {
      const objective = this.current;
      if (objective?.kind !== "echo" || this.status[objective.id] || this.ended) return;
      const me = queries.player.first?.object3d?.position;
      const at = resolveTarget(objective.target, _reach);
      if (!me || !at || me.distanceTo(at) > objective.radius) return;
      if (objective.target.kind === "site") playEcho(objective.target.id, objective.ghostTo);
      this.complete(this.active);
    });

    // AURA talks the player through the boss's verbs, once each
    const bossLine = (which: "quake" | "inhale") => {
      const o = this.current;
      if (o?.kind !== "boss" || this.bossSaid.has(which)) return;
      const line = o.lines?.[which];
      if (!line) return;
      this.bossSaid.add(which);
      transmissions.play(line);
    };
    events.on("warden:quake", () => bossLine("quake"));
    events.on("warden:inhale", () => bossLine("inhale"));

    // The Warden's last phase brings the storm down into the Scar
    events.on("warden:phase", (phase: number) => {
      if (phase !== 3 || this.current?.kind !== "boss") return;
      missionState.stormActive = true;
      this.evacSpawnTimer = 4;
      this.log(["THE STORM POURS INTO THE SCAR", "danger"]);
    });

    events.on("datapad:collected", (loreIndex: number) => {
      this.stats.padsFound++;
      const pad = chapter.world.dataPads[loreIndex];
      if (!pad) return;
      this.log([pad.mark ? "MARKING FOUND" : "MERIDIAN DATA PAD RECOVERED", "success"]);
      transmissions.play({ header: pad.header, body: pad.body, channel: pad.mark ? "mark" : "log" });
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
      this.due = null;
      this.actCard.classList.remove("visible");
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
    if (this.ended || !gameState.isPlaying) return;
    if (this.cardLeft > 0 && (this.cardLeft -= dt) <= 0) this.actCard.classList.remove("visible");
    if (this.due && (this.due.left -= dt) <= 0 && !(this.due.story && this.holdForStory(dt))) {
      const run = this.due.run;
      this.due = null;
      this.storyWait = this.storyQuiet = 0;
      run();
    }
    if (this.heldCodex.length && transmissions.pending === 0) {
      for (const id of this.heldCodex.splice(0)) events.emit("codex:unlock", id);
    }
    if (missionState.actIndex < 0) return;
    // The network on the horizon follows the objective that drives it
    const net = this.current?.network;
    if (net === "wake") setNetwork("waking");
    else if (net === "dark") setNetwork("dark", 1 - (missionState.boot?.progress ?? 0));
    // Lines timed into the current objective
    const cues = this.current?.cues;
    this.activeTime += dt;
    if (cues && this.cuesPlayed < cues.length) {
      while (this.cuesPlayed < cues.length && this.activeTime >= cues[this.cuesPlayed].after) transmissions.play(cues[this.cuesPlayed++].line);
    }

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
    if (objective?.kind === "activate" && !this.status[objective.id]) this.updateActivate(objective, dt, playerPos);
    if (objective?.kind === "survive" && missionState.stormActive) this.updateSurvive(objective, dt, playerPos);
    if (objective?.kind === "boss" && !this.status[objective.id]) this.updateBoss(objective, dt, playerPos);
    if (objective?.kind === "choice" && !this.status[objective.id] && !this.choosing) {
      const at = resolveTarget(objective.target, _reach);
      // Only once the story so far has been heard: no deciding over her voice
      if (at && playerPos.distanceTo(at) < objective.radius && transmissions.pending === 0) this.askChoice(objective);
    }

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
    // Nothing completes after the run ended (and nothing is checkpointed)
    if (this.ended || this.status[objective.id]) return;
    this.status[objective.id] = "done";
    // The Signal's opening for a job done (a relay has its own chord; the
    // last run home has the ending)
    if (objective.kind !== "relay" && objective.kind !== "evacuate") audioManager.playStinger("objective");
    if (objective.onComplete) this.applyOutcome(objective.onComplete);
    this.syncState();
    saves.setCheckpoint(chapter.id, this.status);
    this.next();
  }

  /** Play the next open objective now, or after its act card. */
  private next() {
    const i = this.firstOpen();
    if (i < 0) {
      // A chapter that doesn't end aboard the dropship ends here, once its
      // last lines have been heard (the end screen would cover them)
      if (!steps.some((s) => s.objective.kind === "evacuate")) {
        transmissions.closeChapter(); // a straggler can't hold the last lines back
        this.due = { left: 0, story: true, run: () => events.emit("mission:complete") };
      }
      return;
    }
    const act = steps[i].act;
    if (act === missionState.actIndex) {
      if (this.active === i) return;
      // An objective that waits for its reasons: current once they are heard
      if (steps[i].objective.afterStory) {
        this.active = -1;
        missionState.objectiveId = null;
        if (this.due?.story) return;
        this.due = { left: 0, story: true, run: () => this.activate(i) };
        return;
      }
      this.activate(i);
      return;
    }
    this.active = -1;
    missionState.objectiveId = null;
    if (this.pendingAct === act) return;
    this.pendingAct = act;
    this.openAct(act);
  }

  /**
   * Open an act after its entry pause, counted in sim seconds, and after
   * the story: an act's card (and what it sets loose: a countdown, a boss)
   * never lands on a line still being told.
   */
  private openAct(act: number) {
    this.due = {
      left: chapter.acts[act].enterDelayMs / 1000,
      story: true,
      run: () => {
        this.pendingAct = -1;
        this.startAct(act);
      },
    };
  }

  /**
   * True while a step due now should wait for the story: lines queued or on
   * screen, then a moment's quiet after the last. Never more than
   * STORY_WAIT_MAX: a fight that holds recordings back can't stall the run.
   */
  private holdForStory(dt: number): boolean {
    this.storyWait += dt;
    if (this.storyWait > STORY_WAIT_MAX) return false;
    if (transmissions.pending > 0) {
      this.storyQuiet = 0;
      return true;
    }
    this.storyQuiet += dt;
    return this.storyWait > dt && this.storyQuiet < STORY_BEAT;
  }

  private startAct(index: number) {
    const act = chapter.acts[index];
    if (!act || this.ended) return;
    missionState.actIndex = index;

    // One text block in the centre at a time: transmissions and routine
    // news wait while the card is up
    this.actNum.textContent = `CHAPTER ${chapter.number} · ${act.card.num}`;
    this.actTitle.textContent = act.card.title;
    this.actSub.textContent = act.card.sub;
    this.actCard.classList.add("visible");
    this.cardLeft = ACT_CARD_MS / 1000;
    transmissions.yieldTo(ACT_CARD_MS + 400);
    feed.quiet(ACT_CARD_MS);
    audioManager.playStinger("act");
    audioManager.setActTone(act.tone);

    const i = this.firstOpen();
    if (i >= 0 && steps[i].act === index && this.active !== i) this.activate(i);
  }

  private activate(i: number) {
    if (this.ended) return;
    this.active = i;
    const { objective } = steps[i];
    missionState.objectiveId = objective.id;
    this.syncState();

    missionState.boot = null;
    this.bootStarted = false;
    this.bootTime = 0;
    this.bootGate = 0;
    this.bossSpawned = false;
    const me = queries.player.first?.object3d?.position;
    const a = objective.ambush;
    if (a && me) {
      // They come out of the ground around the player
      if (a.burrowers) spawnBurrowers(a.burrowers, me);
      if (a.mites) spawnMites(a.mites, me);
      if (a.skitters || a.spitters) spawnWave((a.skitters ?? 0) + (a.spitters ?? 0), me, a.spitters ?? 0, { behind: true });
    }
    if (objective.kind === "boss") {
      const at = resolveTarget(objective.target, _reach);
      if (at) {
        spawnWarden(at.clone());
        this.bossSpawned = true;
      }
    }
    if (objective.kind === "survive") {
      missionState.stormActive = true;
      missionState.evacTotal = gameSettings.assist ? Math.max(30, objective.seconds - 20) : objective.seconds;
      missionState.evacRemaining = missionState.evacTotal;
      this.evacSpawnTimer = objective.packs.firstAfter;
      this.warned.clear();
    }
    if (objective.kind === "evacuate") {
      missionState.evacActive = true;
      missionState.stormActive = true;
      missionState.extractionOpen = objective.target.kind === "dropship";
      missionState.evacTotal = evacSecondsTotal(objective.seconds); // assist grants +60s
      missionState.evacRemaining = missionState.evacTotal;
      this.evacSpawnTimer = objective.pursuit.firstAfter;
      this.evacPackCounter = 0;
      this.warned.clear();
    }

    if (objective.announce) this.log([fill(objective.announce[0], objective), objective.announce[1]]);
    if (objective.alarm) audioManager.playKlaxon();
    for (const line of objective.onStart ?? []) transmissions.play(line);
    this.activeTime = 0;
    this.cuesPlayed = 0;
    this.risen = false;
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
      events.emit("log:message", "ARC CUTTER SALVAGED", "success");
      events.emit("codex:unlock", "cutter");
    }
    if (pc && outcome.grantTether) pc.hasTether = true;
    // A codex entry told by this outcome's lines waits for them (its toast
    // would give the story away before it is told)
    if (outcome.transmissions?.length) this.heldCodex.push(...(outcome.codex ?? []));
    else for (const id of outcome.codex ?? []) events.emit("codex:unlock", id);
    if (outcome.refuge) missionState.refuge = sitePosition(outcome.refuge)?.clone() ?? null;
    if (outcome.calm) wind.calm = true;
    if (outcome.sits) seatFigure(outcome.sits);
    if (outcome.network) setNetwork(outcome.network, outcome.network === "dark" ? 0 : 1);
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
    // The clock starts once the act card has been read
    if (this.cardLeft <= 0) missionState.evacRemaining = Math.max(0, missionState.evacRemaining - dt);

    stormFog(1 - missionState.evacRemaining / missionState.evacTotal);

    for (const w of objective.warnings) {
      if (missionState.evacRemaining <= w && !this.warned.has(w)) {
        this.warned.add(w);
        events.emit("hud:flash"); // the banner carries the countdown
        audioManager.playStormSiren();
      }
    }

    if (missionState.evacRemaining <= 0) {
      missionState.evacActive = false;
      endRun(objective.failReason);
      this.log(objective.failLog);
      return true;
    }

    this.evacSpawnTimer -= dt;
    if (this.evacSpawnTimer <= 0) {
      const p = objective.pursuit;
      this.evacSpawnTimer = p.every;
      this.evacPackCounter++;
      if (queries.player.first?.playerControl?.hasCutter) {
        const spitters = this.evacPackCounter % p.spitterEvery === 0 ? 1 : 0;
        // Every other pack surfaces ahead, off to one side of the run, and
        // cuts across it; the rest hunt from behind (the chevrons show where)
        const pad = resolveTarget(objective.target, _reach)?.clone();
        if (this.evacPackCounter % 2 === 0 && pad && pad.distanceTo(playerPos) > 45) {
          const up = _evacUp.copy(playerPos).normalize();
          const fwd = _evacFwd.copy(pad).sub(playerPos).projectOnPlane(up).normalize();
          const side = this.evacPackCounter % 4 === 0 ? 10 : -10;
          const at = playerPos.clone().addScaledVector(fwd, 26).addScaledVector(_evacSide.crossVectors(up, fwd), side);
          spawnWave(p.size, at, spitters);
        } else {
          spawnWave(p.size, playerPos, spitters, { behind: true });
        }
      }
    }
    return false;
  }

  /** Open the decision; the answer picks the branch the chapter plays. */
  private askChoice(objective: ChoiceObjective) {
    this.choosing = true;
    choiceUI.ask(objective).then((id) => {
      this.choosing = false;
      if (this.ended || this.status[objective.id]) return;
      this.setBranch(id);
      const i = steps.findIndex((s) => s.objective === objective);
      if (i >= 0) this.complete(i);
    });
  }

  /** Take a branch: the other branches' objectives are skipped, and saved so. */
  private setBranch(id: string) {
    this.branch = id;
    this.status[`branch:${id}`] = "done";
    for (const { objective } of steps) {
      if (objective.branch && objective.branch !== id && !this.status[objective.id]) this.status[objective.id] = "skipped";
    }
  }

  /** A machine boots while the player stands at it; its wave must die. */
  private updateActivate(objective: ActivateObjective, dt: number, playerPos: THREE.Vector3) {
    const at = resolveTarget(objective.target, _reach);
    if (!at) return;
    const near = playerPos.distanceTo(at) < objective.radius;
    if (!this.bootStarted) {
      if (!near) return;
      this.bootStarted = true;
      const w = objective.wave;
      if (w) {
        // The hum goes down through the rock and the planet answers. They
        // come up around the machine's foundations and climb.
        const target = objective.target;
        const site = target.kind === "site" ? chapter.world.sites?.find((x) => x.id === target.id) : undefined;
        const base = site?.on ? sitePosition(site.on) : null;
        const around = (base ?? at).clone();
        this.bootGate = openFightGate();
        spawnWave(w.count, around, w.spitters);
        if (w.brute) spawnBrute(around);
        this.log([objective.bootLabel, "warn"]); // the surfacing warning follows
        audioManager.playKlaxon(around);
      } else {
        this.log([objective.bootLabel, "info"]);
      }
      missionState.boot = { label: objective.bootLabel, progress: 0 };
    }
    // Progress only while someone stands at the console
    if (near) this.bootTime = Math.min(objective.seconds, this.bootTime + dt);
    const progress = this.bootTime / objective.seconds;
    if (missionState.boot) missionState.boot.progress = progress;
    const id = objective.target.kind === "site" ? objective.target.id : "";
    setConsoleState(id, progress, false);
    if (progress >= 1 && (!this.bootGate || gateAlive(this.bootGate) === 0)) {
      closeFightGate(this.bootGate);
      setConsoleState(id, 1, true);
      missionState.boot = null;
      this.complete(this.active);
    }
  }

  /** Hold out: the storm thickens and thins, stalkers and packs come. */
  private updateSurvive(objective: SurviveObjective, dt: number, playerPos: THREE.Vector3) {
    if (this.cardLeft <= 0) missionState.evacRemaining = Math.max(0, missionState.evacRemaining - dt);
    const t = 1 - missionState.evacRemaining / missionState.evacTotal;
    // Rolls in over the first tenth, clears over the last
    stormFog(Math.min(1, t / 0.1, (1 - t) / 0.1 + 0.15));

    if (missionState.evacRemaining <= 0) {
      missionState.stormActive = false;
      dissolveStalkers(true); // all of them: the storm passes, they sink back
      stormFog(0);
      this.log(["THE STORM PASSES — THEY SINK BACK INTO THE ROCK", "success"]);
      this.complete(this.active);
      return;
    }
    // Partway through, the planet sends what it sent in the Scar (counted
    // on the hold's own clock, which assist mode shortens)
    const rise = objective.rises;
    const held = missionState.evacTotal - missionState.evacRemaining;
    if (rise && !this.risen && held >= rise.after && missionState.evacRemaining > 12) {
      this.risen = true;
      const at = sitePosition(rise.at);
      if (at) spawnWarden(at.clone());
      if (rise.line) transmissions.play(rise.line);
    }
    this.evacSpawnTimer -= dt;
    if (this.evacSpawnTimer <= 0 && missionState.evacRemaining > 8) {
      const p = objective.packs;
      this.evacSpawnTimer = p.every;
      spawnStalkers(p.stalkers, playerPos);
      if (p.skitters) spawnWave(p.skitters, playerPos, 0, { behind: true });
    }
  }

  /** The boss is up: done when it dies; its storm phase sends stalkers. */
  private updateBoss(objective: BossObjective, dt: number, playerPos: THREE.Vector3) {
    if (this.bossSpawned && !wardenAlive()) {
      if (missionState.stormActive) {
        missionState.stormActive = false;
        stormFog(0);
      }
      dissolveStalkers(true); // its brood goes back into the floor with it
      this.complete(this.active);
      return;
    }
    if (!missionState.stormActive) return;
    stormFog(0.85);
    this.evacSpawnTimer -= dt;
    if (this.evacSpawnTimer <= 0) {
      this.evacSpawnTimer = 14;
      spawnStalkers(1, playerPos);
      spawnMites(3, playerPos);
    }
    void objective;
  }

  // --- Checkpoints ---

  private restoreFromCheckpoint() {
    const cp = saves.checkpoint;
    if (!cp || cp.chapter !== chapter.id) return this.openAct(0);
    this.resumed = true;

    for (const { objective } of steps) {
      const s = cp.status[objective.id];
      if (s) this.status[objective.id] = s;
    }
    const chosen = Object.keys(cp.status).find((k) => k.startsWith("branch:"));
    if (chosen) this.setBranch(chosen.slice("branch:".length));

    // Fast-forward what finished objectives left in the world: relays
    // online (no waves, no logs, no O₂), the cutter back in hand
    const relays: number[] = chapter.world.relaysOnline ? BEACON_DIRECTIONS.map((_, i) => i) : [];
    const machines: string[] = [];
    let cutter = false;
    let tether = false;
    let last: Objective | null = null;
    for (const { objective } of steps) {
      if (this.status[objective.id] !== "done") continue;
      if (objective.kind === "relay") relays.push(objective.relay);
      if (objective.kind === "activate" && objective.target.kind === "site") machines.push(objective.target.id);
      if (objective.onComplete?.grantCutter) cutter = true;
      if (objective.onComplete?.grantTether) tether = true;
      if (objective.onComplete?.refuge) missionState.refuge = sitePosition(objective.onComplete.refuge)?.clone() ?? null;
      if (objective.onComplete?.calm) wind.calm = true;
      if (objective.onComplete?.sits) seatFigure(objective.onComplete.sits, true);
      if (objective.onComplete?.network) setNetwork(objective.onComplete.network, objective.onComplete.network === "dark" ? 0 : 1);
      last = objective;
    }
    restoreBeacons(relays);
    markConsolesOnline([...machines, ...(chapter.world.restored ?? [])]);
    markEchoesRead(
      steps
        .map((s) => s.objective)
        .filter((o) => o.kind === "echo" && this.status[o.id] === "done" && o.target.kind === "site")
        .map((o) => (o.kind === "echo" && o.target.kind === "site" ? o.target.id : "")),
    );
    this.syncState();

    const player = queries.player.first;
    if (player?.playerControl) {
      const pc = player.playerControl;
      if (cutter) pc.hasCutter = true;
      if (tether) pc.hasTether = true;
      pc.oxygen = pc.maxOxygen;
      events.emit("player:oxygen:changed", pc.oxygen, pc.maxOxygen);
    }

    // Stand where the last finished objective was
    // A site stands where it stands (a deck is not the ground under it)
    const siteAt =
      last && last.kind !== "relay" && last.target.kind === "site"
        ? sitePosition(last.target.id)
        : !last && chapter.world.start
          ? sitePosition(chapter.world.start)
          : null;
    const dir = last ? targetDirection(last) : siteAt ? siteAt.clone().normalize() : null;
    if (dir && player?.rigidBody && player.playerControl) {
      const pos = siteAt ? siteAt.clone() : dir.multiplyScalar(getPlanetHeight(dir, PLANET_RADIUS) + 1.5);
      player.rigidBody.setTranslation({ x: pos.x, y: pos.y, z: pos.z }, true);
      player.playerControl.velocity = { x: 0, y: 0, z: 0 };
      // Snap the visual/interp position too: with every relay marked online,
      // one stale tick at the pad-side spawn would trigger instant extraction.
      snapTransform(player);
    }

    events.emit("log:message", "CHECKPOINT RESTORED — SUIT RECHARGED", "success");
    const i = this.firstOpen();
    this.openAct(i >= 0 ? steps[i].act : chapter.acts.length - 1);
  }

  private onWin() {
    this.ended = true;
    clearCreatures();
    // Nothing of the run's text over the ending: no act card, no queued line
    // (and what the lines were holding back is unlocked now)
    for (const id of this.heldCodex.splice(0)) events.emit("codex:unlock", id);
    this.actCard.classList.remove("visible");
    this.cardLeft = 0;
    transmissions.clear();
    const evac = steps.find((s) => s.objective.kind === "evacuate");
    if (evac) this.status[evac.objective.id] = "done";
    const previousBest = saves.record(chapter.id)?.bestTime;
    // (A run resumed at a checkpoint counts as a win, not as a time)
    saves.recordWin(chapter.id, this.resumed ? null : this.stats.time); // also clears the checkpoint
    if (this.branch) saves.recordEnding(chapter.id, this.branch);
    const ending = (this.branch && chapter.endings?.[this.branch]) || chapter.ending;
    this.result = {
      chapterNumber: chapter.number,
      chapterTitle: chapter.title,
      headline: ending.headline,
      epitaph: ending.epitaph,
      stats: { ...this.stats },
      padsTotal: chapter.world.dataPads.length,
      previousBest,
      transmission: ending.transmission,
      band: ending.band,
      title: ending.title,
      fullRun: !this.resumed,
      last: !ending.next,
    };
    const next = ending.next ? chapterById(ending.next) : undefined;
    if (next) this.result.next = { id: next.id, number: next.number, title: next.title };
    if (ending.transmission) saves.addJournal(ending.transmission);
  }

  /** The won chapter's debrief (null until the chapter is won). */
  public result: ChapterResult | null = null;
  /** This run picked up at a checkpoint. */
  private resumed = false;
  /** A hold's Warden has risen. */
  private risen = false;
  /** Sim seconds the current objective has been current, and its timed lines played. */
  private activeTime = 0;
  private cuesPlayed = 0;

  /** Everything the objective banner needs, or null outside play. */
  public hudState(): HudObjective | null {
    if (missionState.actIndex < 0) return null;
    const act = chapter.acts[missionState.actIndex];
    const objective = this.current;
    const evacOn =
      (objective?.kind === "evacuate" && missionState.evacActive) ||
      (objective?.kind === "survive" && missionState.stormActive);
    return {
      eyebrow: `${act.card.num} · ${act.card.title}`,
      text: objective ? fill(objective.text, objective) : "",
      kind: objective?.kind ?? null,
      relays: steps
        .filter((s) => s.objective.kind === "relay")
        .map((s) => this.status[s.objective.id] === "done"),
      evac: evacOn
        ? {
            remaining: missionState.evacRemaining,
            total: missionState.evacTotal,
            label: objective?.kind === "survive" ? "STORM" : "STORM WALL",
          }
        : null,
      boot: missionState.boot,
      boss: objective?.kind === "boss" && this.bossSpawned,
      breath:
        wind.enabled && !wind.calm && !evacOn
          ? wind.phase === "gust"
            ? { label: "GUST · GET BEHIND ROCK", remaining: wind.gustLeft, total: 6, gust: true }
            : { label: "LULL · NEXT GUST IN", remaining: wind.toGust, total: wind.period, gust: false }
          : null,
    };
  }

  /** Where a retry would pick up: "ACT II — BRING RELAY NODE 2/3 ONLINE". */
  public resumePoint(): string | null {
    return saves.hasProgress(chapter.id) ? describeProgress(chapter, saves.checkpoint!.status) : null;
  }

  private buildDOM() {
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

  /** The chapter being played. */
  public get chapter() {
    return chapter;
  }
}

const _reach = new THREE.Vector3();
const _face = new THREE.Vector3();
const _faceUp = new THREE.Vector3();
/** How far from the start site's centre a chapter opens, toward its first objective (m). */
const START_STEP = 4;
const _evacUp = new THREE.Vector3();
const _evacFwd = new THREE.Vector3();
const _evacSide = new THREE.Vector3();

/** Put the player at a world position (a deck, a ledge). */
function placePlayer(at: THREE.Vector3) {
  const player = queries.player.first;
  if (!player?.rigidBody) return;
  player.rigidBody.setTranslation({ x: at.x, y: at.y, z: at.z }, true);
  if (player.playerControl) player.playerControl.velocity = { x: 0, y: 0, z: 0 };
  snapTransform(player);
}

/** Storm weather at strength 0–1: the atmosphere closes in and goes cold. */
function stormFog(strength: number) {
  atmosphere.storm = THREE.MathUtils.clamp(strength, 0, 1);
}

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
