import { events } from "../utils/EventBus";
import type { BindableAction } from "../core/KeyBindings";
import { wind } from "../ecs/systems/WindSystem";
import { tetherState } from "../ecs/systems/TetherSystem";
import { gameState } from "../core/GameState";
import { gameSettings } from "../core/GameSettings";
import { queries } from "../ecs/World";
import { getMissionTarget, missionState } from "../managers/MissionManager";
import { saves } from "../managers/SaveManager";
import { inputManager } from "../managers/InputManager";
import { relayBooting } from "../ecs/systems/BeaconSystem";
import { fightLeft } from "../ecs/systems/CreatureSystem";
import { cutterState } from "../ecs/systems/WeaponSystem";
import { introPlaying } from "../ecs/systems/CameraSystem";
import { hud } from "./Hud";
import { isSimPaused } from "../core/Pause";
import { transmissions } from "../managers/TransmissionManager";

const compact = window.matchMedia("(max-width: 899px), (max-height: 499px)");

/**
 * Teaching in context, instead of a permanent panel of keys. One prompt at
 * a time, below the crosshair, shown when the moment calls for it and gone
 * once the player has done the thing. Finished prompts are kept in the save
 * so a retry doesn't repeat them; the Hints setting turns them all off.
 * Button labels follow the device the player used last.
 */

type Device = "keyboard" | "gamepad";
const key = (k: string) => `<kbd>${k}</kbd>`;
/** The key the player has bound to an action (it may not be the default). */
const kb = (a: BindableAction) => inputManager.keyLabel(a);

interface Ctx {
  playTime: number;
  actTime: number;
  moving: number;
  sprinting: number;
  jetpacking: number;
  hasCutter: number;
  fired: boolean;
  heat: number;
  overheated: boolean;
  wave: boolean;
  killed: boolean;
  collected: boolean;
  pinged: boolean;
  paused: boolean;
  /** Engaged creatures within 8 m. */
  crowd: number;
  pulsed: boolean;
  charged: boolean;
  waveSize: number;
  /** Seconds holding the tether, and whether it has been used. */
  hasTether: number;
  tethered: boolean;
  yanked: boolean;
  /** The current objective is up the station's shelf. */
  climb: boolean;
  /** A spitter is engaged. */
  spitter: boolean;
  /** A stalker is close (it can't be seen while still). */
  stalker: boolean;
  /** A guardian close by is gathering a slam. */
  slam: boolean;
  /** The Warden's shockwave was seen, and one cleared; its inhale seen, and choked. */
  quake: boolean;
  quakeCleared: boolean;
  inhale: boolean;
  choked: boolean;
  /** A spitter has flared to fire while the cutter was in hand, and whether a beam went into a flare. */
  flared: boolean;
  coreHit: boolean;
  /** Seconds spent falling fast, and whether the jetpack ever braked a fall. */
  falling: number;
  braked: boolean;
  /** Seconds spent in the Heart's gusts. */
  gustTime: number;
  gusting: boolean;
  /** A creature landed a hit (not the slow contact drain). */
  struck: boolean;
  dodged: boolean;
}

interface Hint {
  id: string;
  text: (d: Device) => string;
  ready: (c: Ctx) => boolean;
  done: (c: Ctx) => boolean;
  /** Seconds on screen before it counts as seen anyway. */
  timeout?: number;
}

// Listed in priority order: urgent combat teaching first
const HINTS: Hint[] = [
  {
    id: "vent",
    text: () => `Release to vent <span class="note">· overheating locks the cutter</span>`,
    ready: (c) => c.heat > 70,
    done: (c) => c.heat < 35 && !c.overheated,
  },
  {
    id: "pulse",
    text: (d) => `${d === "gamepad" ? key("RB") : key(kb("pulse"))} pulse <span class="note">· stuns and shoves everything close</span>`,
    ready: (c) => c.hasCutter > 0 && c.crowd >= 3,
    done: (c) => c.pulsed,
    timeout: 12,
  },
  {
    id: "dodge",
    text: (d) => `${d === "gamepad" ? key("B") : key(kb("dodge"))} roll <span class="note">· slams, strikes and bolts pass through you mid-roll</span>`,
    // The first guardian's slam teaches it before it lands, not after
    ready: (c) => c.hasCutter > 0 && (c.struck || c.slam),
    done: (c) => c.dodged,
    timeout: 10,
  },
  {
    id: "quake",
    text: (d) => `Jump the shockwave <span class="note">· or ${d === "gamepad" ? key("B") : key(kb("dodge"))} roll through it</span>`,
    ready: (c) => c.quake,
    done: (c) => c.quakeCleared,
    timeout: 8,
  },
  {
    id: "inhale",
    text: (d) => `${d === "gamepad" ? key("RB") : key(kb("pulse"))} pulse or a charged shot while it breathes in <span class="note">· it chokes, and takes double</span>`,
    ready: (c) => c.inhale,
    done: (c) => c.choked,
    timeout: 10,
  },
  {
    id: "throat",
    text: () => `Shoot a spitter's throat as it flares <span class="note">· the beam cracks it and the shot never comes</span>`,
    ready: (c) => c.hasCutter > 0 && c.flared,
    done: (c) => c.coreHit,
    timeout: 10,
  },
  {
    id: "shelter",
    text: () => `Get behind a boulder when it gusts <span class="note">· the rock takes the wind</span>`,
    ready: (c) => c.gusting,
    done: (c) => c.gustTime > 7,
    timeout: 8,
  },
  {
    id: "brake",
    text: (d) => `Hold ${d === "gamepad" ? key("A") : key(kb("jump"))} while falling <span class="note">· the jetpack brakes the drop</span>`,
    ready: (c) => c.falling > 0.3,
    done: (c) => c.braked,
    timeout: 6,
  },
  {
    id: "tether",
    text: (d) => `Aim at the cliff top and press ${d === "gamepad" ? key("X") : key(kb("action"))} to tether up`,
    ready: (c) => c.hasTether > 2 && c.climb,
    done: (c) => c.tethered,
  },
  {
    id: "yank",
    text: (d) => `${d === "gamepad" ? key("X") : key(kb("action"))} on a spitter <span class="note">· the tether drags it off its perch</span>`,
    ready: (c) => c.hasTether > 0 && c.spitter && c.tethered,
    done: (c) => c.yanked,
    timeout: 12,
  },
  {
    id: "stalker",
    text: (d) => `${d === "gamepad" ? key("SELECT") : key(kb("scanner"))} sonar ping <span class="note">· a stalker shows when pinged; listen for its clicks</span>`,
    ready: (c) => c.stalker,
    done: (c) => c.pinged,
    timeout: 10,
  },
  {
    id: "fire",
    text: (d) => `Hold ${d === "gamepad" ? key("RT") : key("LMB")} to fire the arc cutter`,
    ready: (c) => c.hasCutter > 3,
    done: (c) => c.fired,
  },
  {
    id: "charge",
    text: (d) => `Hold ${d === "gamepad" ? key("LB") : key("RMB")} to charge <span class="note">· release to pierce everything in line</span>`,
    ready: (c) => c.wave && c.waveSize >= 4 && saves.hintSeen("fire"),
    done: (c) => c.charged,
    timeout: 12,
  },
  {
    id: "shards",
    text: () => `Get close to shards <span class="note">· they fly to the suit for O₂</span>`,
    ready: (c) => c.killed,
    done: (c) => c.collected,
    timeout: 10,
  },
  {
    id: "move",
    text: (d) =>
      d === "gamepad"
        ? `${key("LS")} move · ${key("RS")} look`
        : `${key(kb("move_forward"))}${key(kb("move_left"))}${key(kb("move_backward"))}${key(kb("move_right"))} move · ${key("MOUSE")} look`,
    ready: (c) => c.playTime > 4.5,
    done: (c) => c.moving > 3,
  },
  {
    id: "sprint",
    text: (d) => `${d === "gamepad" ? key("LT") : key(kb("sprint"))} sprint <span class="note">· burns O₂ ×4</span>`,
    ready: (c) => c.moving > 3,
    done: (c) => c.sprinting > 2,
    timeout: 20,
  },
  {
    id: "jump",
    text: (d) => `${d === "gamepad" ? key("A") : key(kb("jump"))} jump · hold in the air for the jetpack`,
    ready: (c) => c.sprinting > 2 || c.playTime > 45,
    done: (c) => c.jetpacking > 0.5,
    timeout: 30,
  },
  {
    id: "sonar",
    text: (d) => `${d === "gamepad" ? key("SELECT") : key(kb("scanner"))} sonar ping <span class="note">· finds relays</span>`,
    ready: (c) => missionState.actIndex >= 1 && c.actTime > 25,
    done: (c) => c.pinged,
    timeout: 15,
  },
  {
    id: "pause",
    text: (d) => `${d === "gamepad" ? key("START") : key("ESC")} pause · settings and controls`,
    ready: (c) => c.playTime > 60,
    done: (c) => c.paused,
    timeout: 8,
  },
];

class Hints {
  private ctx: Ctx = {
    playTime: 0, actTime: 0, moving: 0, sprinting: 0, jetpacking: 0, hasCutter: 0,
    fired: false, heat: 0, overheated: false, wave: false, killed: false,
    collected: false, pinged: false, paused: false,
    crowd: 0, pulsed: false, charged: false, waveSize: 0,
    hasTether: 0, tethered: false, yanked: false, climb: false, spitter: false, stalker: false, slam: false, quake: false, quakeCleared: false, inhale: false, choked: false, flared: false, coreHit: false, falling: 0, braked: false, gustTime: 0, gusting: false,
    struck: false, dodged: false,
  };
  private current: Hint | null = null;
  private shownFor = 0;
  private lastAct = -1;
  private last = performance.now();
  private device: Device = inputManager.lastDevice;

  constructor() {
    events.on("player:fired", () => (this.ctx.fired = true));
    events.on("creature:killed", () => (this.ctx.killed = true));
    events.on("pickup:collected", () => (this.ctx.collected = true));
    events.on("scanner:ping", () => (this.ctx.pinged = true));
    events.on("player:dodge", () => (this.ctx.dodged = true));
    events.on("creature:corehit", () => (this.ctx.coreHit = true));
    events.on("warden:quake", () => (this.ctx.quake = true));
    events.on("warden:quakecleared", () => (this.ctx.quakeCleared = true));
    events.on("warden:inhale", () => (this.ctx.inhale = true));
    events.on("warden:choke", () => (this.ctx.choked = true));
    events.on("player:damaged", (amount) => {
      if (amount >= 5) this.ctx.struck = true;
    });
    events.on("tool:used", (tool) => {
      if (tool === "pulse") this.ctx.pulsed = true;
      else if (tool === "charge") this.ctx.charged = true;
      else this.ctx.tethered = true;
    });
    events.on("game:over", () => this.hide());
    events.on("mission:complete", () => this.hide());
    inputManager.onDeviceChange((d) => {
      this.device = d;
      if (this.current) hud.setPrompt(this.current.text(d));
    });

    const loop = () => {
      this.tick();
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  }

  /** The pause menu opened (completes the pause hint). */
  public notePaused() {
    this.ctx.paused = true;
  }

  private hide() {
    this.current = null;
    hud.setPrompt(null);
  }

  private tick() {
    const now = performance.now();
    const dt = Math.min(0.1, (now - this.last) / 1000);
    this.last = now;
    if (isSimPaused()) return;
    const cardUp = !!document.getElementById("act-card")?.classList.contains("visible");
    if (!gameState.isPlaying || introPlaying() || !gameSettings.hints || cardUp) {
      if (this.current) this.hide();
      return;
    }

    const c = this.ctx;
    const pc = queries.player.first?.playerControl;
    c.playTime += dt;
    if (missionState.actIndex !== this.lastAct) {
      this.lastAct = missionState.actIndex;
      c.actTime = 0;
    }
    c.actTime += dt;
    if (pc) {
      // Learned from the player's own input, not from falling or sliding
      const dir = inputManager.getDirection();
      if (Math.hypot(dir.x, dir.z) > 0.5) c.moving += dt;
      if (pc.isSprinting) c.sprinting += dt;
      if (pc.isJetpacking) c.jetpacking += dt;
      if (pc.hasCutter) c.hasCutter += dt;
      if (pc.hasTether) c.hasTether += dt;
      c.gusting = wind.enabled && wind.strength > 0.5;
      if (c.gusting) c.gustTime += dt;
      const here = queries.player.first?.object3d?.position;
      if (here) {
        const n = here.clone().normalize();
        const vertical = pc.velocity.x * n.x + pc.velocity.y * n.y + pc.velocity.z * n.z;
        if (!pc.grounded && vertical < -12 && !pc.isJetpacking) c.falling += dt;
        if (pc.isJetpacking && vertical < -3) c.braked = true;
      }
    }
    const cutter = cutterState();
    c.heat = cutter.heat;
    c.overheated = cutter.overheated;
    c.wave = (relayBooting() || !!missionState.boot) && fightLeft() > 0;
    // At the foot of the shelf, not the moment the lander's found 150 m off
    const goal = c.hasTether > 0 && missionState.objectiveId === "station" ? getMissionTarget() : null;
    const me = queries.player.first?.object3d?.position;
    c.climb = !!goal && !!me && me.distanceTo(goal.position) < 45;
    c.yanked = tetherState().yanks > 0;
    c.spitter = false;
    c.stalker = false;
    c.slam = false;
    c.waveSize = fightLeft();
    c.crowd = 0;
    const here = queries.player.first?.object3d?.position;
    if (here) {
      for (const e of queries.creatures) {
        const k = e.creature;
        if (k && k.engaged && k.state !== "dying" && e.object3d.position.distanceTo(here) < 8) c.crowd++;
        if (k && k.engaged && k.kind === "spitter" && k.state !== "dying") c.spitter = true;
        if (k && k.kind === "stalker" && k.state !== "dying" && e.object3d.position.distanceTo(here) < 25) c.stalker = true;
        if (k && k.kind === "brute" && (k.state === "telegraph" || k.state === "windup") && e.object3d.position.distanceTo(here) < 20) c.slam = true;
        if (k && k.kind === "spitter" && k.state === "windup" && pc?.hasCutter && e.object3d.position.distanceTo(here) < 30) c.flared = true;
      }
    }

    // Finish the current one
    if (this.current) {
      this.shownFor += dt;
      const timedOut = this.current.timeout !== undefined && this.shownFor > this.current.timeout;
      if (this.current.done(c) || timedOut) {
        saves.markHint(this.current.id);
        this.hide();
      }
    }

    // On small screens a calm prompt waits for the story text to finish
    const crowded = compact.matches && transmissions.pending > 0;

    // Pick the most urgent one that is due (an urgent one may replace a calm one)
    const next = HINTS.find(
      (h) =>
        !saves.hintSeen(h.id) &&
        h.ready(c) &&
        !h.done(c) &&
        (!crowded || h.id === "vent" || h.id === "wave"),
    );
    if (next && next !== this.current) {
      const urgent = next.id === "vent" || next.id === "wave";
      if (!this.current || (urgent && HINTS.indexOf(next) < HINTS.indexOf(this.current))) {
        this.current = next;
        this.shownFor = 0;
        hud.setPrompt(next.text(this.device));
      }
    }
  }
}

export const hints = new Hints();
