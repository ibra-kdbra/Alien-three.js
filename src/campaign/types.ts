import type * as THREE from "three";

/**
 * The campaign as data. A chapter is a list of acts; an act is a list of
 * objectives played in order; finishing an objective applies its outcome.
 * The mission director (managers/MissionManager.ts) runs any chapter built
 * from these types, so a new chapter is new data, not new director code.
 */

export type LogTone = "info" | "warn" | "success" | "danger";

/** A log line in the HUD's mission log. */
export type LogLine = [text: string, tone: LogTone];

/** Story text shown in the transmission panel. */
export interface TransmissionLine {
  header: string;
  body: string;
  /**
   * "log": a recording (MERIDIAN logs, data pads, manifests).
   * "radio": a live voice on the suit radio.
   * "mark": something written or carved, found where it was left.
   */
  channel?: "log" | "radio" | "mark";
}

/** The tag a line wears in the story panel and the journal. */
export function channelChip(channel: TransmissionLine["channel"]): string {
  return channel === "radio" ? "● LIVE" : channel === "mark" ? "◆ FOUND" : "▶ REC";
}

/** The full-screen title card shown when an act begins. */
export interface ActCard {
  num: string;
  title: string;
  sub: string;
}

/** A thing in the world an objective points at, resolved at runtime. */
export type TargetRef =
  | { kind: "cache" }
  | { kind: "relay"; index: number }
  | { kind: "dropship" }
  /** A chapter set piece (chapter.world.sites), by id. */
  | { kind: "site"; id: string };

/** The on-screen waypoint for an objective. `{n}`/`{total}` are filled in. */
export interface Marker {
  label: string;
  className: string;
}

/** What finishing an objective does, applied in this order. */
export interface Outcome {
  transmissions?: TransmissionLine[];
  /** O₂ restored, in percent points. */
  oxygen?: number;
  /** Hands the player the arc cutter. Persists through checkpoint restores. */
  grantCutter?: boolean;
  /** Hands the player the tether. Persists through checkpoint restores. */
  grantTether?: boolean;
  /** Codex entries unlocked (src/campaign/codex.ts ids). */
  codex?: string[];
  /** A site that refills the suit from now on (a safe hub). */
  refuge?: string;
  /** The wind stops breathing (the network went dark). */
  calm?: boolean;
  /** A crew figure at this site sits down (Vasquez, once it is quiet). */
  sits?: string;
  /** The relay network, as the sky shows it from now on. */
  network?: "lit" | "dark";
  logs?: LogLine[];
}

/** The storm-spawn a relay vents when it boots. */
export interface WaveSpec {
  count: number;
  /** How many of `count` are spitters. */
  spitters: number;
  /** A brute guards this node. */
  brute?: boolean;
}

interface ObjectiveBase {
  /** Stable id: checkpoints and saves refer to objectives by it. */
  id: string;
  /** Objective panel text. `{n}`/`{total}` count objectives of this kind in the chapter. */
  text: string;
  marker: Marker;
  /** Logged when the objective becomes current. */
  announce?: LogLine;
  /** Sound the suit alarm with the announcement. */
  alarm?: boolean;
  /** Creatures that come for the player when the objective starts. */
  ambush?: { burrowers?: number; mites?: number; skitters?: number; spitters?: number };
  /** Only played on this branch of a choice (skipped on the others). */
  branch?: string;
  /** Lines heard as the objective becomes current. */
  onStart?: TransmissionLine[];
  /** Lines heard this many seconds into the objective (a long hold's turns). */
  cues?: { after: number; line: TransmissionLine }[];
  /** Becomes current only once the lines before it have been heard (a choice waits for its reasons). */
  afterStory?: boolean;
  /**
   * The relay network on the horizon while this is current: "wake" flares
   * every beam; "dark" puts the nodes out one by one as a machine's bar fills.
   */
  network?: "wake" | "dark";
  onComplete?: Outcome;
}

/** Walk to a place. */
export interface ReachObjective extends ObjectiveBase {
  kind: "reach";
  target: TargetRef;
  /** Metres from the target that count as arrived. */
  radius: number;
}

/**
 * Bring a relay node online. Walking up to it boots it and vents `wave`;
 * it comes online when the wave is dead (BeaconSystem runs the arena).
 */
export interface RelayObjective extends ObjectiveBase {
  kind: "relay";
  relay: number;
  wave: WaveSpec;
}

/**
 * Outrun the storm to `target` before the countdown ends. The storm thickens
 * the fog as time runs out and sends pursuers along the way. Boarding the
 * dropship (DropshipSystem) completes the chapter.
 */
export interface EvacuateObjective extends ObjectiveBase {
  kind: "evacuate";
  target: TargetRef;
  /** Countdown in sim seconds (assist mode adds 60). */
  seconds: number;
  /** Seconds remaining at which the HUD warns. */
  warnings: number[];
  pursuit: {
    /** Sim seconds before the first pack. */
    firstAfter: number;
    every: number;
    size: number;
    /** Every Nth pack brings a spitter. */
    spitterEvery: number;
  };
  failReason: string;
  failLog: LogLine;
}

/**
 * Bring a machine back to life: stand at it while it boots for `seconds`
 * (progress only counts while the player is within `radius`); the boot
 * vents `wave` and the objective finishes once the boot is done and the
 * wave is dead.
 */
export interface ActivateObjective extends ObjectiveBase {
  kind: "activate";
  target: TargetRef;
  radius: number;
  seconds: number;
  wave?: WaveSpec;
  /** Banner eyebrow while booting ("GENERATOR SPINNING UP"). */
  bootLabel: string;
}

/**
 * Hold out until the storm passes. The storm thickens the fog, wakes
 * stalkers and sends packs; the objective finishes when the clock runs out.
 */
export interface SurviveObjective extends ObjectiveBase {
  kind: "survive";
  target: TargetRef;
  /** Sim seconds the storm lasts (assist mode takes 20 off). */
  seconds: number;
  packs: {
    firstAfter: number;
    every: number;
    stalkers: number;
    skitters: number;
  };
  /** A Warden rises at a site this many seconds into the hold (it need not die: the hold ends it). */
  rises?: { after: number; at: string; line?: TransmissionLine };
}

/**
 * Read a memory crystal: a sonar ping within `radius` of it replays the
 * crew's last moments there, as a ghost that walks to `ghostTo`.
 */
export interface EchoObjective extends ObjectiveBase {
  kind: "echo";
  target: TargetRef;
  radius: number;
  /** Where the ghost goes: a site id (the way on). */
  ghostTo?: string;
}

/** A boss fight: it rises at the target and the objective ends when it dies. */
export interface BossObjective extends ObjectiveBase {
  kind: "boss";
  target: TargetRef;
  boss: "warden";
  /** Said once each, live, the first time the boss shakes the ground and draws breath. */
  lines?: { quake?: TransmissionLine; inhale?: TransmissionLine };
}

/** One answer to a choice: what it is called and what it will cost. */
export interface ChoiceOption {
  id: string;
  label: string;
  /** One line under the label: the consequence, said plainly. */
  cost: string;
}

/**
 * A decision. Reaching the target opens it; the game waits while the
 * player chooses. The answer picks the branch: objectives tagged with
 * another branch are skipped, and the chapter ends with that branch's ending.
 */
export interface ChoiceObjective extends ObjectiveBase {
  kind: "choice";
  target: TargetRef;
  radius: number;
  title: string;
  body: string;
  options: ChoiceOption[];
}

export type Objective =
  | ChoiceObjective
  | ReachObjective
  | RelayObjective
  | EvacuateObjective
  | ActivateObjective
  | SurviveObjective
  | EchoObjective
  | BossObjective;

export interface Act {
  card: ActCard;
  /** Music and drone mood for the act (0 calm, 1 tense, 2 storm). */
  tone: number;
  /** Pause before the card, after the previous act's last objective (ms). */
  enterDelayMs: number;
  objectives: Objective[];
}

/** Optional lore placed in the world. Small O₂ reward. */
export interface DataPad {
  dir: THREE.Vector3;
  header: string;
  body: string;
  /** Written or carved, not a recording. */
  mark?: boolean;
}

/** A chapter set piece placed in the world (src/ecs/factories/SiteFactory.ts). */
export interface Site {
  id: string;
  kind: "lander" | "shelf" | "console" | "ledge" | "echo" | "beacon" | "forest" | "windbreak" | "vasquez" | "vent";
  /** Surface direction. Consoles sit on their shelf's deck. */
  dir: THREE.Vector3;
  /** Consoles: what the machine is ("GENERATOR"). */
  label?: string;
  /** Consoles: the shelf they stand on. */
  on?: string;
  /** Metres from `dir` (or a console's shelf centre) along local east/north. */
  offset?: [number, number];
  /** Ledges: metres below the pit's rim. */
  depth?: number;
  /** Echo crystals: Renn himself, fused into the column. */
  fused?: boolean;
  /** Forests: how many crystals, over what radius (metres). */
  count?: number;
  radius?: number;
}

export interface Chapter {
  id: string;
  number: number;
  title: string;
  /** One line for the chapter list. */
  tagline: string;
  /** Where this chapter's set pieces sit on the planet. */
  world: {
    /** The supply cache, if this chapter has one. */
    cacheDir?: THREE.Vector3;
    dataPads: DataPad[];
    sites?: Site[];
    /** The relay network is already online (a later chapter). */
    relaysOnline?: boolean;
    /** A sinkhole carved into the terrain for this chapter (metres). */
    pit?: { dir: THREE.Vector3; top: number; floor: number; depth: number };
    /** Where a fresh run starts: a site id (default: the dropship pad). */
    start?: string;
    /** Machines already brought back (consoles shown online). */
    restored?: string[];
    /** A site that refills the suit from the start. */
    refuge?: string;
    /** The storm breathes from here: gusts push outward on a cycle. */
    wind?: { from: THREE.Vector3; lull: number; gust: number; strength: number; reach: number };
  };
  acts: Act[];
  /** A branching chapter's endings, by branch id (else `ending`). */
  endings?: Record<string, Chapter["ending"]>;
  /** The debrief once the chapter is won. */
  ending: {
    headline: string;
    epitaph: string;
    /** The ship lifts off when boarded (false: it shelters the player). */
    launch?: boolean;
    /** Shown in the debrief and kept in the journal. */
    transmission?: TransmissionLine;
    /** The chapter the debrief offers next. */
    next?: string;
    /** The band over the final shot. */
    band?: { eyebrow: string; title: string };
    /** The debrief's title (default SIGNAL RESTORED). */
    title?: string;
  };
}
