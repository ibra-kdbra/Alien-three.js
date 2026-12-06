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
   */
  channel?: "log" | "radio";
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
}

export type Objective =
  | ReachObjective
  | RelayObjective
  | EvacuateObjective
  | ActivateObjective
  | SurviveObjective;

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
}

/** A chapter set piece placed in the world (src/ecs/factories/SiteFactory.ts). */
export interface Site {
  id: string;
  kind: "lander" | "shelf" | "console";
  /** Surface direction. Consoles sit on their shelf's deck. */
  dir: THREE.Vector3;
  /** Consoles: what the machine is ("GENERATOR"). */
  label?: string;
  /** Consoles: the shelf they stand on. */
  on?: string;
  /** Consoles: metres from the shelf's centre, along its local east/north. */
  offset?: [number, number];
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
  };
  acts: Act[];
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
