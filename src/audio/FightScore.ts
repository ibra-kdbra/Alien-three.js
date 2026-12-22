/**
 * The fight score: what the orchestra plays while something hunts you.
 *
 * Written music, not generated: each chapter has its own cue in its own
 * mode, metre and tempo, with a progression, an ostinato, a brass theme
 * built on the Signal, fills and swells into each section, and an ending
 * that lands on the tonic. How hot the fight is decides how much of the
 * orchestra plays (four layers, added and dropped only at bar lines); how
 * many times a section has come round decides its variation. The Warden's
 * cue follows its phases.
 *
 * Pure data and timing, no Web Audio: the conductor hands back note events
 * ({instrument, pitch, time, velocity}) for the sample player, so the
 * music can be tested and rendered offline.
 */
import { MODES } from "./MusicTheory";

/** One note (or hit) for the sample player. */
export interface NoteEvent {
  inst: string;
  /** MIDI pitch; null for unpitched percussion. */
  midi: number | null;
  /** When it sounds (seconds, the audio clock). */
  t: number;
  /** 0–1. */
  vel: number;
  /** Held for this long, then released (sustains). */
  dur?: number;
  /** A roll's gain from → to over `dur` (a crescendo). */
  ramp?: [number, number];
  /** A swell: the time its peak should land on. */
  swellTo?: number;
  /** Faded in over this long (a pad bowed in slowly). */
  attack?: number;
}

/** A chord: its root as a scale degree, its bass, and accidentals while it sounds. */
interface Chord {
  root: number;
  bass: number;
  alt: Record<number, number>;
}

type At = "first" | "last" | "notLast";

export interface Part {
  inst: string;
  /** The lowest layer it plays in (1 pulse, 2 ostinato, 3 drive, 4 brass). */
  layer: number;
  /**
   * line: diatonic steps above the chord root, the root placed at the lowest
   * note at or above `floor`. drum: X accent, x normal, o ghost, one
   * character per token. theme: "degree:steps" from `tonic`, per bar of the
   * section. pad: one held chord tone per bar. roll: a crescendo over the
   * bar. swell: a cymbal swell that peaks on the next downbeat.
   */
  kind: "line" | "drum" | "theme" | "pad" | "roll" | "swell";
  /** Steps per token (line, drum). */
  res?: number;
  /** One bar of tokens; the n-th time through a section plays bars[n % length]. */
  bars?: string[];
  /** Themes: the bars of each section they play in. */
  theme?: Record<string, string[]>;
  /** Themes: notes this many steps or longer go to `long` (a sustain). */
  long?: string;
  longAt?: number;
  floor?: number;
  tonic?: number;
  /** Follow the chord's bass (a pedal or inversion) rather than its root. */
  bass?: boolean;
  vel: number;
  only?: string[];
  skip?: string[];
  /** Only on this pass through the section (0 the first time). */
  pass?: number;
  at?: At;
  /** Only on bars where barInSection % every[0] === every[1]. */
  every?: [number, number];
  /** Pads: held for this many steps (default the bar). */
  dur?: number;
}

export interface Section {
  /** One chord per bar: a degree, "M"/"m" to force the third, "/n" for a bass degree. */
  chords: string;
  /** Seconds per step, if not the cue's. */
  step?: number;
  /** The most layers that play here (a breakdown). */
  cap?: number;
  /** The fewest. */
  min?: number;
}

export interface Cue {
  name: string;
  chapter: number;
  /** Steps per bar (16ths). */
  steps: number;
  /** Seconds per step. */
  step: number;
  sections: Record<string, Section>;
  order: string[];
  /** The Warden: an order per phase. */
  phases?: Record<number, string[]>;
  minLayer?: number;
  parts: Part[];
  /** What rings out at the end: a crash or a gong. */
  end: "crash" | "gong";
  /** Its level in the mix (the Warden's is denser, so it sits lower). */
  gain?: number;
}

// --- Theory ---------------------------------------------------------------

interface Key {
  pc: number;
  steps: number[];
}

function keyOf(chapter: number): Key {
  const m = MODES[chapter] ?? MODES[1];
  const midi = Math.round(69 + 12 * Math.log2(m.root / 440));
  return { pc: ((midi % 12) + 12) % 12, steps: m.steps };
}

/** Semitones of scale degree `d` above the tonic, with this chord's accidentals. */
function semis(key: Key, d: number, alt: Record<number, number>): number {
  const o = Math.floor(d / 7);
  const i = ((d % 7) + 7) % 7;
  return key.steps[i] + 12 * o + (alt[i] ?? 0);
}

export function parseChord(key: Key, tok: string): Chord {
  const m = /^(\d)([Mm]?)(?:\/(\d))?$/.exec(tok);
  if (!m) throw new Error(`bad chord ${tok}`);
  const root = +m[1];
  const alt: Record<number, number> = {};
  const third = (root + 2) % 7;
  const gap = semis(key, root + 2, {}) - semis(key, root, {});
  if (m[2] === "M" && gap === 3) alt[third] = 1;
  if (m[2] === "m" && gap === 4) alt[third] = -1;
  return { root, bass: m[3] !== undefined ? +m[3] : root, alt };
}

/** The lowest MIDI note at or above `floor` with this pitch class. */
function placeAbove(floor: number, pc: number): number {
  return floor + ((((pc - floor) % 12) + 12) % 12);
}

/** A diatonic step `k` above the chord's root (or bass), the root at or above `floor`. */
function chordNote(key: Key, chord: Chord, k: number, floor: number, useBass: boolean): number {
  const r = useBass ? chord.bass : chord.root;
  const base = placeAbove(floor, key.pc + semis(key, r, chord.alt));
  return base + semis(key, r + k, chord.alt) - semis(key, r, chord.alt);
}

// --- Tokens ---------------------------------------------------------------

interface Tok {
  v: number | null;
  mul: number;
  len?: number;
}

function parseLine(s: string): Tok[] {
  return s
    .trim()
    .split(/\s+/)
    .map((t) => {
      if (t === "." || t === "-") return { v: null, mul: 1 };
      const mul = t.endsWith("!") ? 1.25 : t.endsWith("'") ? 0.65 : 1;
      const core = t.replace(/[!']$/, "");
      const [deg, len] = core.split(":");
      return { v: +deg, mul, len: len !== undefined ? +len : undefined };
    });
}

function parseDrum(s: string): Tok[] {
  return s
    .replace(/\s+/g, "")
    .split("")
    .map((c) => ({ v: c === "." ? null : 0, mul: c === "X" ? 1 : c === "x" ? 0.75 : 0.45 }));
}

/** Steps a part's bar covers (for checking the score). */
export function barSteps(p: Part, bar: string): number {
  if (p.kind === "theme") return parseLine(bar).reduce((a, t) => a + (t.len ?? 0), 0);
  const toks = p.kind === "drum" ? parseDrum(bar) : parseLine(bar);
  return toks.length * (p.res ?? 1);
}

/** Deterministic jitter in [-1, 1] (a hash; the same bar always plays the same way). */
function jitter(a: number, b: number, c: number): number {
  let h = (a * 374761393 + b * 668265263 + c * 2246822519) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return ((h >>> 0) / 4294967295) * 2 - 1;
}

// --- The cues -------------------------------------------------------------

const CH1: Cue = {
  // A Aeolian, 4/4, 100 bpm: i–VI–iv–V, the brass on the Signal
  name: "First contact",
  chapter: 1,
  steps: 16,
  step: 0.15,
  end: "crash",
  sections: {
    A: { chords: "0 0 5 5 3 3 4M 4M" },
    B: { chords: "5 6 0 0 5 6 4M 4M" },
    C: { chords: "0 5 3 4M", cap: 1 },
  },
  order: ["A", "B", "A", "B", "C"],
  parts: [
    { inst: "bdrum", layer: 1, kind: "drum", bars: ["X.....x...x.....", "X.....x...x...o."], vel: 0.9 },
    { inst: "timp_hit", layer: 1, kind: "line", res: 4, floor: 40, bars: ["0! . . ."], vel: 0.8, at: "notLast" },
    { inst: "bass_spic", layer: 1, kind: "line", res: 2, floor: 28, bass: true, bars: ["0! . . 0 . 0 . ."], vel: 0.85 },
    { inst: "cello_spic", layer: 2, kind: "line", res: 2, floor: 40, bars: ["0! 0 7 0 4 0 7 4", "0! 0 7 0 5 0 4 2"], vel: 0.8, skip: ["C"] },
    { inst: "viola_spic", layer: 3, kind: "line", res: 1, floor: 52, bars: [". . 4 2 . . 4 2 . . 4 2 . . 4 2"], vel: 0.55 },
    { inst: "snare", layer: 3, kind: "drum", bars: ["....x.......x..o"], vel: 0.6, skip: ["C"] },
    { inst: "timp_hit", layer: 3, kind: "line", res: 4, floor: 40, bars: [". . . 4"], vel: 0.65, at: "notLast" },
    { inst: "timp_hit", layer: 2, kind: "line", res: 1, floor: 40, bars: [". . . . . . . . 0' . 0' . 0 0 0! 0!"], vel: 0.75, at: "last" },
    { inst: "swell", layer: 3, kind: "swell", vel: 0.7, at: "last", skip: ["C"] },
    { inst: "crash", layer: 3, kind: "drum", res: 16, bars: ["X"], vel: 0.8, at: "first", only: ["B"] },
    {
      inst: "horn_stac", long: "horn_sus", longAt: 4, layer: 4, kind: "theme", tonic: 45, vel: 0.75,
      theme: { B: ["4:2 7:2 6:4 3:8", ".", "4:2 7:2 6:4 4:8", ".", "4:2 7:2 6:4 3:8", "3:2 4:2 6:4 5:8", "6:16", "."] },
    },
    {
      inst: "trumpet_stac", long: "trumpet_sus", longAt: 4, layer: 4, kind: "theme", tonic: 57, vel: 0.6, pass: 1,
      theme: { B: ["4:2 7:2 6:4 3:8", ".", "4:2 7:2 6:4 4:8", ".", "4:2 7:2 6:4 3:8", "3:2 4:2 6:4 5:8", "6:16", "."] },
    },
    { inst: "tbn_stac", layer: 4, kind: "line", res: 1, floor: 40, bars: ["0! . . . . . 0 . . . . . . . . ."], vel: 0.8, skip: ["C"] },
    { inst: "tuba_stac", layer: 4, kind: "line", res: 1, floor: 33, bass: true, bars: ["0! . . . . . 0 . . . . . . . . ."], vel: 0.75, skip: ["C"] },
    { inst: "violin_trem", layer: 4, kind: "pad", floor: 64, bars: ["4"], vel: 0.45, only: ["B"], pass: 1 },
    // The breakdown: the pulse, a low tremolo and a held horn, then a roll back in
    { inst: "cello_trem", layer: 1, kind: "pad", floor: 40, bars: ["0"], vel: 0.55, only: ["C"] },
    { inst: "horn_sus", layer: 1, kind: "pad", floor: 50, bars: ["2"], vel: 0.4, only: ["C"], every: [2, 0] },
    { inst: "snare_roll", layer: 1, kind: "roll", vel: 0.6, only: ["C"], at: "last" },
    { inst: "swell", layer: 1, kind: "swell", vel: 0.7, only: ["C"], at: "last" },
  ],
};

const CH2: Cue = {
  // D Dorian, 7/8 (2+2+3) at a quick eighth: the storm and the station's
  // iron; the Dorian's major IV is the hope in it
  name: "Storm work",
  chapter: 2,
  steps: 14,
  step: 0.125,
  end: "crash",
  sections: {
    A: { chords: "0 0 6 6 3 3 0 0" },
    B: { chords: "4 4 3 3 0 0 6 6" },
    C: { chords: "0 6 3 0", cap: 1 },
  },
  order: ["A", "B", "A", "B", "C"],
  parts: [
    { inst: "bdrum", layer: 1, kind: "drum", bars: ["X...x...x.....", "X...x...x...o."], vel: 0.9 },
    { inst: "anvil", layer: 1, kind: "drum", bars: ["........x....."], vel: 0.5 },
    { inst: "bass_spic", layer: 1, kind: "line", res: 2, floor: 33, bass: true, bars: ["0! . 0 . 0 . ."], vel: 0.85 },
    { inst: "timp_hit", layer: 1, kind: "line", res: 2, floor: 40, bars: ["0! . . . . . ."], vel: 0.8, at: "notLast" },
    { inst: "cello_spic", layer: 2, kind: "line", res: 2, floor: 43, bars: ["0! 0 4! 0 7! 4 2", "0! 0 4! 0 7! 6 4"], vel: 0.8, skip: ["C"] },
    { inst: "viola_spic", layer: 3, kind: "line", res: 1, floor: 52, bars: [". 4 . 2 . 4 . 2 . 4 . 2 . 4"], vel: 0.5 },
    { inst: "brake", layer: 3, kind: "drum", bars: ["..x...x....x.x"], vel: 0.45 },
    { inst: "snare", layer: 3, kind: "drum", bars: ["....x.......x."], vel: 0.55, skip: ["C"] },
    { inst: "timp_hit", layer: 2, kind: "line", res: 1, floor: 40, bars: [". . . . . . . . 0' 0' 0 0 0! 0!"], vel: 0.75, at: "last" },
    { inst: "swell", layer: 3, kind: "swell", vel: 0.7, at: "last", skip: ["C"] },
    { inst: "crash", layer: 3, kind: "drum", res: 14, bars: ["X"], vel: 0.8, at: "first", only: ["B"] },
    {
      inst: "horn_stac", long: "horn_sus", longAt: 4, layer: 4, kind: "theme", tonic: 50, vel: 0.75,
      theme: { B: ["4:2 7:2 6:4 3:6", ".", "4:2 7:2 6:4 3:6", ".", "4:2 7:2 6:4 4:6", ".", "2:2 4:2 6:4 7:6", "."] },
    },
    {
      inst: "trumpet_stac", long: "trumpet_sus", longAt: 4, layer: 4, kind: "theme", tonic: 62, vel: 0.6, pass: 1,
      theme: { B: ["4:2 7:2 6:4 3:6", ".", "4:2 7:2 6:4 3:6", ".", "4:2 7:2 6:4 4:6", ".", "2:2 4:2 6:4 7:6", "."] },
    },
    { inst: "tbn_stac", layer: 4, kind: "line", res: 1, floor: 38, bars: ["0! . . . . . . . 0 . . . . ."], vel: 0.8, skip: ["C"] },
    { inst: "tuba_stac", layer: 4, kind: "line", res: 1, floor: 33, bass: true, bars: ["0! . . . . . . . 0 . . . . ."], vel: 0.75, skip: ["C"] },
    { inst: "violin_trem", layer: 4, kind: "pad", floor: 62, bars: ["4"], vel: 0.45, only: ["B"], pass: 1 },
    { inst: "cello_trem", layer: 1, kind: "pad", floor: 43, bars: ["0"], vel: 0.5, only: ["C"] },
    { inst: "snare_roll", layer: 1, kind: "roll", vel: 0.6, only: ["C"], at: "last" },
    { inst: "swell", layer: 1, kind: "swell", vel: 0.7, only: ["C"], at: "last" },
  ],
};

// E Phrygian: the flat second over everything; the Phrygian cadence (F to E)
// closes each phrase. Shared by the pits and the Warden.
const PIT_THEME = ["4:2 7:2 6:4 3:4", ".", "4:2 7:2 6:4 5:4", ".", "4:2 7:2 6:4 3:4", ".", "1:4 0:8", "1:12"];
const PIT_THEME_LOW = ["4:2 7:2 6:4 3:4", ".", "4:2 7:2 6:4 5:4", ".", "4:2 7:2 6:4 3:4", ".", "8:4 7:8", "8:12"];

const CH3: Cue = {
  name: "The pits",
  chapter: 3,
  steps: 12,
  step: 0.139,
  end: "gong",
  sections: {
    A: { chords: "0 1 0 1 0 6 5 1" },
    B: { chords: "5 5 6 6 3 3 1 1" },
    C: { chords: "0 0 1 1", cap: 1 },
  },
  order: ["A", "B", "A", "B", "C"],
  parts: [
    { inst: "bdrum", layer: 1, kind: "drum", bars: ["X.....x.....", "X.....x...o."], vel: 1 },
    { inst: "timp_hit", layer: 1, kind: "line", res: 2, floor: 40, bars: ["0! . . . . ."], vel: 0.85, at: "notLast" },
    { inst: "bass_spic", layer: 1, kind: "line", res: 2, floor: 28, bass: true, bars: ["0! . . 0 . ."], vel: 0.9 },
    { inst: "gong", layer: 1, kind: "drum", res: 12, bars: ["x"], vel: 0.55, at: "first", only: ["A"] },
    { inst: "cello_spic", layer: 2, kind: "line", res: 2, floor: 40, bars: ["0! 0 1 0 0 -1", "0! 0 1 0 2 1"], vel: 0.85, skip: ["C"] },
    { inst: "tuba_stac", layer: 2, kind: "line", res: 1, floor: 34, bass: true, bars: ["0! . . . . . 0 . . . . ."], vel: 0.7, skip: ["C"] },
    { inst: "viola_spic", layer: 3, kind: "line", res: 1, floor: 52, bars: [". 4 . 4 . 4 . 4 . 4 . 4"], vel: 0.45 },
    { inst: "horn_mute", layer: 3, kind: "line", res: 1, floor: 52, bars: ["2! . . . . . 1 . . . . ."], vel: 0.6, skip: ["C"] },
    { inst: "timp_hit", layer: 3, kind: "line", res: 1, floor: 40, bars: [". . . . . . . . . 0' 0 0!"], vel: 0.7, every: [2, 1], at: "notLast" },
    { inst: "timp_hit", layer: 2, kind: "line", res: 1, floor: 40, bars: [". . . . . . 0' 0' 0 0 0! 0!"], vel: 0.8, at: "last", skip: ["C"] },
    { inst: "swell", layer: 3, kind: "swell", vel: 0.7, at: "last", skip: ["C"] },
    { inst: "gong", layer: 4, kind: "drum", res: 12, bars: ["X"], vel: 0.8, at: "first", only: ["B"] },
    { inst: "tbn_stac", long: "tbn_sus", longAt: 4, layer: 4, kind: "theme", tonic: 40, vel: 0.8, theme: { B: PIT_THEME } },
    { inst: "tuba_stac", long: "tuba_sus", longAt: 4, layer: 4, kind: "theme", tonic: 28, vel: 0.75, theme: { B: PIT_THEME_LOW } },
    { inst: "violin_trem", layer: 4, kind: "pad", floor: 72, bars: ["1"], vel: 0.4, only: ["B"], pass: 1 },
    { inst: "cello_trem", layer: 1, kind: "pad", floor: 40, bars: ["0"], vel: 0.55, only: ["C"] },
    { inst: "gong_scrape", layer: 1, kind: "drum", res: 12, bars: ["x"], vel: 0.6, at: "first", only: ["C"] },
    { inst: "timp_roll", layer: 1, kind: "roll", floor: 40, vel: 0.7, only: ["C"], at: "last" },
  ],
};

const WARDEN: Cue = {
  // The Warden: the pits' music grown to its size, a section pair per phase.
  // Phase 2 (the shield) holds the E pedal under a high flat-second cluster;
  // phase 3 runs faster with the whole brass on the Signal.
  name: "The Warden",
  chapter: 3,
  steps: 12,
  step: 0.135,
  end: "gong",
  gain: 0.75,
  minLayer: 3,
  sections: {
    W1: { chords: "0 0 1 0 0 0 6 1" },
    W1b: { chords: "0 0 5 5 6 6 1 1" },
    W2: { chords: "0 0 0 0 1 1 1 1" },
    W2b: { chords: "0 0 6 6 5 5 1 1" },
    W3: { chords: "0 1 0 1 5 6 1 0", step: 0.12, min: 4 },
    W3b: { chords: "5 5 6 6 3 3 1 1", step: 0.12, min: 4 },
  },
  order: ["W1", "W1b"],
  phases: { 1: ["W1", "W1b"], 2: ["W2", "W2b"], 3: ["W3", "W3b"] },
  parts: [
    { inst: "bdrum", layer: 1, kind: "drum", bars: ["X.....x.....", "X..o..x..o.."], vel: 1 },
    { inst: "timp_hit", layer: 1, kind: "line", res: 2, floor: 40, bars: ["0! . . 0 . ."], vel: 0.9, at: "notLast" },
    { inst: "bass_spic", layer: 1, kind: "line", res: 2, floor: 28, bass: true, bars: ["0! . 0 0! . 0"], vel: 0.9 },
    { inst: "gong", layer: 1, kind: "drum", res: 12, bars: ["X"], vel: 0.8, at: "first", only: ["W1", "W2", "W3"] },
    { inst: "gong_scrape", layer: 1, kind: "drum", res: 12, bars: ["x"], vel: 0.7, at: "first", only: ["W2"] },
    { inst: "timp_roll", layer: 1, kind: "roll", floor: 40, vel: 0.7, at: "last", only: ["W1b", "W2b"] },
    { inst: "cello_spic", layer: 2, kind: "line", res: 2, floor: 40, bars: ["0! 0 1 0 0 -1", "0! 0 1 0 2 1"], vel: 0.85, only: ["W1", "W1b"] },
    {
      inst: "cello_spic", layer: 2, kind: "line", res: 1, floor: 40, vel: 0.75, skip: ["W1", "W1b"],
      bars: ["0! 0 1 0 0 1 0! 0 1 0 -1 0", "0! 0 1 0 2 1 0! 0 1 0 -1 -2"],
    },
    { inst: "tuba_stac", layer: 2, kind: "line", res: 1, floor: 34, bass: true, bars: ["0! . . . . . 0 . . . . ."], vel: 0.75 },
    { inst: "horn_mute", layer: 3, kind: "line", res: 1, floor: 52, bars: ["2! . . 1 . . 2! . . 1 . ."], vel: 0.6 },
    { inst: "viola_spic", layer: 3, kind: "line", res: 1, floor: 52, bars: [". 4 . 4 . 4 . 4 . 4 . 4"], vel: 0.5 },
    { inst: "cello_trem", layer: 1, kind: "pad", floor: 40, bars: ["0"], vel: 0.5, only: ["W2", "W2b"] },
    { inst: "violin_trem", layer: 3, kind: "pad", floor: 72, bars: ["1"], vel: 0.4, only: ["W2", "W2b", "W3", "W3b"] },
    { inst: "timp_hit", layer: 2, kind: "line", res: 1, floor: 40, bars: [". . . . . . 0' 0' 0 0 0! 0!"], vel: 0.8, at: "last", skip: ["W1b", "W2b"] },
    { inst: "swell", layer: 3, kind: "swell", vel: 0.7, at: "last" },
    { inst: "crash", layer: 4, kind: "drum", res: 12, bars: ["X"], vel: 0.85, at: "first", only: ["W3", "W3b"] },
    { inst: "tbn_stac", long: "tbn_sus", longAt: 4, layer: 4, kind: "theme", tonic: 40, vel: 0.8, theme: { W1b: PIT_THEME, W2b: PIT_THEME, W3b: PIT_THEME } },
    { inst: "tuba_stac", long: "tuba_sus", longAt: 4, layer: 4, kind: "theme", tonic: 28, vel: 0.75, theme: { W1b: PIT_THEME_LOW, W2b: PIT_THEME_LOW, W3b: PIT_THEME_LOW } },
    {
      inst: "trumpet_stac", long: "trumpet_sus", longAt: 4, layer: 4, kind: "theme", tonic: 64, vel: 0.6,
      theme: { W3: ["4:2 7:2 6:4 3:4", ".", "4:2 7:2 6:4 3:4", ".", "4:2 7:2 6:4 5:4", ".", "1:4 0:8", "."] },
    },
    // Stopped horns: the Signal blared, brassy and closed
    {
      inst: "horn_mute", layer: 4, kind: "theme", tonic: 52, vel: 0.7,
      theme: { W3: ["4:2 7:2 6:4 3:4", ".", "4:2 7:2 6:4 3:4", ".", "4:2 7:2 6:4 5:4", ".", "8:4 7:8", "."] },
    },
  ],
};

const CH4: Cue = {
  // D Lydian, 4/4 at 126, in 3+3+2: the raised fourth, E major over a D
  // pedal, and the horns' Signal leaning on it. Wonder, still a fight.
  name: "The Heart",
  chapter: 4,
  steps: 16,
  step: 0.119,
  end: "crash",
  sections: {
    A: { chords: "0 1/0 0 1/0 5 2 1 1" },
    B: { chords: "5 5 4 4 2 2 1 1" },
    C: { chords: "0 1/0 5 1", cap: 1 },
  },
  order: ["A", "B", "A", "B", "C"],
  parts: [
    { inst: "bdrum", layer: 1, kind: "drum", bars: ["X..x..x.X..x..x.", "X..x..x.X..x.xx."], vel: 0.85 },
    { inst: "timp_hit", layer: 1, kind: "line", res: 4, floor: 45, bars: ["0! . . ."], vel: 0.75, at: "notLast" },
    { inst: "bass_spic", layer: 1, kind: "line", res: 1, floor: 33, bass: true, bars: ["0! . . 0 . . 0 . 0! . . 0 . . 0 ."], vel: 0.8 },
    { inst: "cello_spic", layer: 2, kind: "line", res: 2, floor: 45, bars: ["0! 4 7 4 0! 4 7 4", "0! 4 7 4 0! 2 4 7"], vel: 0.8, skip: ["C"] },
    { inst: "violin_spic", layer: 3, kind: "line", res: 1, floor: 57, bars: ["0 2 4 7 4 2 0 2 4 7 4 7 4 2 4 2"], vel: 0.45 },
    { inst: "snare", layer: 3, kind: "drum", bars: ["....x.......x..x"], vel: 0.5, skip: ["C"] },
    { inst: "timp_hit", layer: 2, kind: "line", res: 1, floor: 45, bars: [". . . . . . . . 0' . 0' . 0 0 0! 0!"], vel: 0.75, at: "last" },
    { inst: "swell", layer: 3, kind: "swell", vel: 0.7, at: "last", skip: ["C"] },
    { inst: "crash", layer: 3, kind: "drum", res: 16, bars: ["X"], vel: 0.8, at: "first", only: ["B"] },
    {
      inst: "horn_stac", long: "horn_sus", longAt: 4, layer: 4, kind: "theme", tonic: 50, vel: 0.75,
      theme: { B: ["4:2 7:2 6:4 3:8", ".", "4:2 7:2 6:4 4:8", ".", "4:2 7:2 6:4 2:8", ".", "3:16", "."] },
    },
    {
      inst: "trumpet_stac", long: "trumpet_sus", longAt: 4, layer: 4, kind: "theme", tonic: 62, vel: 0.6, pass: 1,
      theme: { B: ["4:2 7:2 6:4 3:8", ".", "4:2 7:2 6:4 4:8", ".", "4:2 7:2 6:4 2:8", ".", "3:16", "."] },
    },
    { inst: "tbn_stac", layer: 4, kind: "line", res: 1, floor: 38, bars: ["0! . . 0 . . 0 . . . . . . . . ."], vel: 0.75, skip: ["C"] },
    { inst: "tuba_stac", layer: 4, kind: "line", res: 1, floor: 33, bass: true, bars: ["0! . . 0 . . 0 . . . . . . . . ."], vel: 0.7, skip: ["C"] },
    { inst: "violin_trem", layer: 4, kind: "pad", floor: 64, bars: ["2"], vel: 0.45, only: ["B"], pass: 1 },
    { inst: "violin_spic", layer: 1, kind: "line", res: 1, floor: 57, bars: ["0 2 4 7 4 2 0 2 4 7 4 7 4 2 4 2"], vel: 0.4, only: ["C"] },
    { inst: "horn_sus", layer: 1, kind: "pad", floor: 45, bars: ["4"], vel: 0.4, only: ["C"] },
    { inst: "snare_roll", layer: 1, kind: "roll", vel: 0.55, only: ["C"], at: "last" },
    { inst: "swell", layer: 1, kind: "swell", vel: 0.7, only: ["C"], at: "last" },
  ],
};

export const CUES: Record<string, Cue> = { ch1: CH1, ch2: CH2, ch3: CH3, ch4: CH4, warden: WARDEN };

/** The cue for a chapter (the Warden has its own). */
/**
 * Every instrument a cue can call on: its parts (and their sustained long
 * notes), the stinger and the outro the conductor adds, and how it ends.
 * (A unit test plays every cue through and holds this to what it played.)
 */
export function cueInstruments(cue: Cue): string[] {
  const s = new Set<string>(["bdrum", "timp_hit", "tbn_stac", "tuba_stac", "bass_sus", "cello_sus", "tbn_sus", "tuba_sus", "horn_sus", "violin_trem", "crash", cue.end]);
  for (const p of cue.parts) {
    s.add(p.inst);
    if (p.long) s.add(p.long);
  }
  return [...s];
}

export function cueFor(chapter: number, boss: boolean): Cue {
  if (boss) return WARDEN;
  return CUES[`ch${chapter}`] ?? CH1;
}

// --- The conductor --------------------------------------------------------

/** The layer a fight this hot asks for. */
export function layerFor(intensity: number): number {
  return intensity < 0.2 ? 1 : intensity < 0.45 ? 2 : intensity < 0.7 ? 3 : 4;
}

export interface ConductorInput {
  /** A fight is on. */
  on: boolean;
  /** How hot (0–1). */
  intensity: number;
  /** The Warden's phase (0 when it is not up). */
  phase: number;
}

/**
 * Reads the fight bar by bar and hands back what to play. Schedules a whole
 * bar once its start comes within the look-ahead, so a change (hotter,
 * calmer, over, a new phase) is heard at the next bar line, as a player
 * would make it.
 */
export class Conductor {
  private cue: Cue;
  private key: Key;
  private state: "idle" | "play" | "end" = "idle";
  private barT = 0;
  private order: string[] = [];
  private orderIdx = 0;
  private barIdx = 0;
  private passes: Record<string, number> = {};
  private level = 1;
  private lowBars = 0;
  private endAt = 0;
  private phase = 0;
  private barCount = 0;
  private held = false;
  private pending: Cue | null = null;

  constructor(cue: Cue = CH1) {
    this.cue = cue;
    this.key = keyOf(cue.chapter);
  }

  get playing(): boolean {
    return this.state !== "idle";
  }

  /** The layer playing now (for tests and the mix). */
  get layer(): number {
    return this.level;
  }

  get cueName(): string {
    return this.cue.name;
  }

  /** The playing cue's level in the mix. */
  get gain(): number {
    return this.cue.gain ?? 1;
  }

  /**
   * Change the cue. Idle, it is simply the next one; mid-fight (the Warden
   * rising, or falling) it takes over at the next bar line with a hit.
   */
  setCue(cue: Cue) {
    if (cue === this.cue && !this.pending) return;
    if (this.state === "play") {
      this.pending = cue === this.cue ? null : cue;
      return;
    }
    this.pending = null;
    this.cue = cue;
    this.key = keyOf(cue.chapter);
  }

  /** Stop at once (death, a menu): nothing more is scheduled. */
  stop() {
    this.state = "idle";
  }

  /** Paused: schedule nothing until `resume`, then pick up at the next bar. */
  hold(on: boolean, now: number) {
    if (this.held === on) return;
    this.held = on;
    if (!on && this.barT < now + 0.05) this.barT = now + 0.05;
  }

  /** Everything to play from the current bar until `until` (seconds). */
  update(now: number, until: number, s: ConductorInput): NoteEvent[] {
    const out: NoteEvent[] = [];
    if (this.held) return out;
    // Over; or a new fight a moment after the last one's final chord
    if (this.state === "end" && (now >= this.endAt || (s.on && now >= this.endAt - 3))) {
      this.state = "idle";
      if (this.pending) this.setCue(this.pending);
    }
    if (this.state === "idle") {
      if (!s.on) return out;
      this.begin(now + 0.06, s);
      this.entry(out, s);
    }
    while (this.state === "play" && this.barT < until) {
      if (!s.on) {
        this.outro(out, this.barT);
        this.state = "end";
        this.endAt = this.barT + 4.5;
        break;
      }
      // A new cue (the Warden) takes over at this bar line
      if (this.pending) {
        const cue = this.pending;
        this.pending = null;
        this.cue = cue;
        this.key = keyOf(cue.chapter);
        this.begin(this.barT, s);
        this.entry(out, s);
      }
      // A new phase begins at this bar line
      if (this.cue.phases && s.phase && s.phase !== this.phase && this.cue.phases[s.phase]) {
        this.phase = s.phase;
        this.order = this.cue.phases[s.phase];
        this.orderIdx = 0;
        this.barIdx = 0;
      }
      this.bar(out, s);
    }
    return out;
  }

  private begin(t: number, s: ConductorInput) {
    this.state = "play";
    this.barT = t;
    this.phase = this.cue.phases ? Math.max(1, s.phase) : 0;
    this.order = this.cue.phases?.[this.phase] ?? this.cue.order;
    this.orderIdx = 0;
    this.barIdx = 0;
    this.passes = {};
    this.level = Math.max(this.cue.minLayer ?? 1, layerFor(s.intensity));
    this.lowBars = 0;
  }

  /** The first downbeat: the whole band hits the tonic together. */
  private entry(out: NoteEvent[], s: ConductorInput) {
    const t = this.barT;
    const tonic: Chord = { root: 0, bass: 0, alt: {} };
    out.push({ inst: "bdrum", midi: null, t, vel: 1 });
    out.push({ inst: "timp_hit", midi: chordNote(this.key, tonic, 0, 40, false), t, vel: 1 });
    if (this.level >= 2) {
      out.push({ inst: "tbn_stac", midi: chordNote(this.key, tonic, 0, 40, false), t, vel: 0.9 });
      out.push({ inst: "tuba_stac", midi: chordNote(this.key, tonic, 0, 33, false), t, vel: 0.85 });
    }
    if (this.level >= 3 || s.phase) out.push({ inst: this.cue.end === "gong" ? "gong" : "crash", midi: null, t, vel: 0.85 });
  }

  /** The end: a held tonic chord on the next downbeat, ringing out. */
  private outro(out: NoteEvent[], t: number) {
    const k = this.key;
    const tonic: Chord = { root: 0, bass: 0, alt: {} };
    const n = (floor: number, step = 0) => chordNote(k, tonic, step, floor, false);
    out.push({ inst: "bdrum", midi: null, t, vel: 0.9 });
    out.push({ inst: "timp_hit", midi: n(40), t, vel: 0.9 });
    out.push({ inst: "bass_sus", midi: n(28), t, vel: 0.75, dur: 3.2 });
    out.push({ inst: "cello_sus", midi: n(40), t, vel: 0.7, dur: 3.2 });
    out.push({ inst: "cello_sus", midi: n(40, 4), t, vel: 0.55, dur: 3.2 });
    if (this.level >= 2) {
      out.push({ inst: "tbn_sus", midi: n(41), t, vel: 0.6, dur: 2.8 });
      out.push({ inst: "tuba_sus", midi: n(34), t, vel: 0.6, dur: 2.8 });
    }
    if (this.level >= 3) {
      out.push({ inst: "horn_sus", midi: n(44, 4), t, vel: 0.5, dur: 2.8 });
      out.push({ inst: "violin_trem", midi: n(60, 7), t, vel: 0.35, dur: 2.8 });
    }
    out.push({ inst: this.cue.end, midi: null, t, vel: this.level >= 3 ? 0.8 : 0.55 });
  }

  private bar(out: NoteEvent[], s: ConductorInput) {
    const cue = this.cue;
    const id = this.order[this.orderIdx % this.order.length];
    const sec = cue.sections[id];
    const chords = sec.chords.trim().split(/\s+/);
    const chord = parseChord(this.key, chords[this.barIdx % chords.length]);
    const step = sec.step ?? cue.step;
    const barDur = cue.steps * step;
    const pass = this.passes[id] ?? 0;
    const last = this.barIdx === chords.length - 1;
    const first = this.barIdx === 0;

    // How many layers: up at once, down one at a time after two quieter bars
    const want = Math.max(cue.minLayer ?? 1, layerFor(s.intensity));
    if (want > this.level) {
      this.level = want;
      this.lowBars = 0;
    } else if (want < this.level) {
      if (++this.lowBars >= 2) {
        this.level--;
        this.lowBars = 0;
      }
    } else this.lowBars = 0;
    const L = Math.min(sec.cap ?? 4, Math.max(sec.min ?? 1, this.level));
    const dyn = 0.82 + 0.18 * Math.min(1, s.intensity);

    cue.parts.forEach((p, pi) => {
      if (p.layer > L) return;
      if (p.only && !p.only.includes(id)) return;
      if (p.skip && p.skip.includes(id)) return;
      if (p.pass !== undefined && pass % 2 !== p.pass) return;
      if (p.at === "first" && !first) return;
      if (p.at === "last" && !last) return;
      if (p.at === "notLast" && last) return;
      if (p.every && this.barIdx % p.every[0] !== p.every[1]) return;
      const emit = (stepAt: number, midi: number | null, vel: number, extra?: Partial<NoteEvent>) => {
        const j = jitter(this.barCount, stepAt, pi);
        out.push({
          inst: p.inst,
          midi,
          t: this.barT + stepAt * step + j * 0.004,
          vel: Math.min(1, vel * dyn * (1 + 0.05 * jitter(pi, this.barCount, stepAt))),
          ...extra,
        });
      };
      switch (p.kind) {
        case "drum": {
          const toks = parseDrum(p.bars![pass % p.bars!.length]);
          toks.forEach((tk, i) => tk.v !== null && emit(i * (p.res ?? 1), null, p.vel * tk.mul));
          break;
        }
        case "line": {
          const toks = parseLine(p.bars![pass % p.bars!.length]);
          toks.forEach((tk, i) => {
            if (tk.v === null) return;
            emit(i * (p.res ?? 1), chordNote(this.key, chord, tk.v, p.floor ?? 40, !!p.bass), p.vel * tk.mul);
          });
          break;
        }
        case "pad": {
          const tk = parseLine(p.bars![pass % p.bars!.length])[0];
          if (tk.v === null) break;
          const dur = ((p.dur ?? cue.steps) * step) * (p.every ? p.every[0] : 1);
          emit(0, chordNote(this.key, chord, tk.v, p.floor ?? 40, !!p.bass), p.vel * tk.mul, { dur });
          break;
        }
        case "theme": {
          const bars = p.theme?.[id];
          if (!bars) break;
          const toks = parseLine(bars[this.barIdx % bars.length]);
          let at = 0;
          for (const tk of toks) {
            if (tk.v === null || tk.len === undefined) continue;
            const midi = p.tonic! + semis(this.key, tk.v, chord.alt);
            const long = p.long && tk.len >= (p.longAt ?? 4);
            const v = p.vel * tk.mul * (at === 0 ? 1.1 : 1);
            if (long) {
              const j = jitter(this.barCount, at, pi);
              out.push({ inst: p.long!, midi, t: this.barT + at * step + j * 0.004, vel: Math.min(1, v * dyn), dur: tk.len * step });
            } else emit(at, midi, v);
            at += tk.len;
          }
          break;
        }
        case "roll":
          emit(0, p.floor !== undefined ? chordNote(this.key, chord, 0, p.floor, false) : null, p.vel, { dur: barDur, ramp: [0.12, 1] });
          break;
        case "swell":
          emit(0, null, p.vel, { swellTo: this.barT + barDur });
          break;
      }
    });

    // Advance
    this.barT += barDur;
    this.barCount++;
    this.barIdx++;
    if (this.barIdx >= chords.length) {
      this.barIdx = 0;
      this.passes[id] = pass + 1;
      this.orderIdx = (this.orderIdx + 1) % this.order.length;
    }
  }
}
