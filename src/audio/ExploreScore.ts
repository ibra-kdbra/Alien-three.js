/**
 * The music between fights: a solo voice over a slow bed of strings.
 *
 * Written, like the fight score. Each chapter has its own voice (a soft
 * upright piano for the lost first chapter and the pits; a harp for the
 * work at the station and for the Heart, where hand chimes double it an
 * octave up), its own six phrases in its own mode, and a bed of
 * contrabass and cello sustains that moves through four chords. The
 * phrases come round in a fixed order with rests between them, longer
 * when the act is calm; every sixth turn the Signal is played instead, on
 * a second voice. Nothing is rolled: a quiet hour sounds the same each time.
 *
 * Pure timing and data (note events for the sample player), so it can be
 * tested and rendered offline like the fight score.
 */
import { MODES } from "./MusicTheory";
import type { NoteEvent } from "./FightScore";

export interface ExploreCue {
  chapter: number;
  /** The solo voice, and the note its degree 0 sits on. */
  lead: string;
  tonic: number;
  /** A second voice an octave over the lead, softly (the Heart's hand chimes). */
  double?: string;
  /** Who plays the Signal, and from where. */
  signal: { inst: string; tonic: number };
  /** The phrases: "degree:beats" tokens, and the chord (a degree) they sit on. */
  phrases: { notes: string; chord: number }[];
  /** The low note under each phrase: a piano's left hand, or a harp's rolled chord. */
  bass: { inst: string; floor: number; roll: boolean };
  /** The bed: chord roots (degrees) in order, each held for two pad notes. */
  pad: number[];
  /** The bed's upper voice: steps above each root (a fifth, or a third). */
  padUpper: number;
  /** The voice's level (the low piano of the pits needs more to be heard). */
  gain?: number;
}

const CUES: Record<number, ExploreCue> = {
  // A Aeolian: lost, plain. The piano, alone, high and soft
  1: {
    chapter: 1,
    lead: "piano",
    tonic: 69,
    signal: { inst: "harp", tonic: 57 },
    phrases: [
      { notes: "4:1 2:1 1:1 0:3", chord: 0 },
      { notes: "0:1 1:1 2:1 4:1 3:3", chord: 5 },
      { notes: "7:2 6:1 4:1 5:3", chord: 3 },
      { notes: "2:1 3:1 4:1 2:1 1:3", chord: 4 },
      { notes: "4:1 5:1 4:1 2:1 0:4", chord: 0 },
      { notes: "-1:1 0:1 2:2 1:3", chord: 6 },
    ],
    bass: { inst: "piano", floor: 41, roll: false },
    pad: [0, 5, 3, 0],
    padUpper: 4,
  },
  // D Dorian: work, a little hope (the raised sixth). The harp
  2: {
    chapter: 2,
    lead: "harp",
    tonic: 62,
    signal: { inst: "piano", tonic: 62 },
    phrases: [
      { notes: "0:1 2:1 4:1 5:3", chord: 0 },
      { notes: "4:1 5:1 4:1 3:1 2:3", chord: 3 },
      { notes: "7:2 6:1 5:1 4:3", chord: 6 },
      { notes: "2:1 3:1 5:1 4:3", chord: 0 },
      { notes: "0:1 4:1 7:1 5:3", chord: 3 },
      { notes: "3:1 2:1 1:1 0:4", chord: 0 },
    ],
    bass: { inst: "harp", floor: 38, roll: true },
    pad: [0, 3, 0, 6],
    padUpper: 4,
  },
  // E Phrygian: down. The piano low and slow, leaning on the flat second
  3: {
    chapter: 3,
    lead: "piano",
    tonic: 52,
    signal: { inst: "chimes", tonic: 76 },
    phrases: [
      { notes: "0:2 1:2 0:4", chord: 0 },
      { notes: "4:1 3:1 1:2 0:4", chord: 0 },
      { notes: "2:2 1:1 0:1 -1:4", chord: 6 },
      { notes: "0:1 1:1 2:1 1:1 0:4", chord: 1 },
      { notes: "5:2 4:2 1:4", chord: 5 },
      { notes: "4:2 5:1 4:1 1:4", chord: 1 },
    ],
    bass: { inst: "piano", floor: 33, roll: false },
    pad: [0, 1, 0, 6],
    padUpper: 4,
    gain: 1.25,
  },
  // D Lydian: wonder, the raised fourth. The harp, hand chimes over it
  4: {
    chapter: 4,
    lead: "harp",
    tonic: 62,
    double: "chimes",
    signal: { inst: "chimes", tonic: 74 },
    phrases: [
      { notes: "0:1 2:1 3:1 4:3", chord: 0 },
      { notes: "4:1 6:1 7:1 3:3", chord: 1 },
      { notes: "7:1 6:1 4:1 3:1 4:4", chord: 0 },
      { notes: "2:1 3:1 4:1 6:1 7:4", chord: 4 },
      { notes: "3:2 4:2 1:4", chord: 1 },
      { notes: "0:2 4:2 3:4", chord: 5 },
    ],
    bass: { inst: "harp", floor: 38, roll: true },
    pad: [0, 1, 0, 4],
    padUpper: 4,
  },
};

/** The Signal: the relays, AURA, the call home (degrees, then beats). */
const SIGNAL = { notes: "4:0.5 7:0.5 6:1 3:2" };

/** Seconds per beat, and the rest between phrases, by how tense the act is (0 calm … 2 tense). */
const BEAT = [1.0, 0.82, 0.68];
const REST = [6.5, 4.5, 3.0];
/** The rests breathe in a fixed pattern, never the same gap twice running. */
const REST_SHAPE = [1, 1.3, 0.85, 1.15, 0.9, 1.4];
/** Pads: a new note every so often, each held long with a slow bow in. */
const PAD_EVERY = 5.5;
const PAD_HOLD = 6.4;

/** The instruments a chapter's music between fights plays. */
export function exploreInstruments(cue: ExploreCue): string[] {
  return [cue.lead, cue.bass.inst, cue.signal.inst, "bass_pad", "cello_pad", ...(cue.double ? [cue.double] : [])];
}

export function exploreCue(chapter: number): ExploreCue {
  return CUES[chapter] ?? CUES[1];
}

function tonicPc(chapter: number): number {
  const m = MODES[chapter] ?? MODES[1];
  return ((Math.round(69 + 12 * Math.log2(m.root / 440)) % 12) + 12) % 12;
}

/** Semitones of degree `d` in a chapter's mode. */
function semis(chapter: number, d: number): number {
  const steps = (MODES[chapter] ?? MODES[1]).steps;
  return steps[((d % 7) + 7) % 7] + 12 * Math.floor(d / 7);
}

function placeAbove(floor: number, pc: number): number {
  return floor + ((((pc - floor) % 12) + 12) % 12);
}

function jitter(a: number, b: number): number {
  let h = (a * 374761393 + b * 668265263) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return ((h >>> 0) / 4294967295) * 2 - 1;
}

export interface ExploreInput {
  /** The act's tension: 0 calm, 1 working, 2 tense. */
  tone: number;
  /** The fight score is playing: the voice rests (the bed keeps on, the mix ducks it). */
  resting: boolean;
}

/** Schedules the exploration music a little ahead of the clock. */
export class Explorer {
  private cue: ExploreCue;
  private nextPhrase = -1;
  private nextPad = -1;
  private slot = 0;
  private phrase = 0;
  private padN = 0;

  constructor(chapter = 1) {
    this.cue = exploreCue(chapter);
  }

  get lead(): string {
    return this.cue.lead;
  }

  /** Every instrument this chapter's music needs. */
  get instruments(): string[] {
    return exploreInstruments(this.cue);
  }

  setChapter(chapter: number) {
    const cue = exploreCue(chapter);
    if (cue === this.cue) return;
    this.cue = cue;
    this.phrase = 0;
    this.slot = 0;
    this.padN = 0;
  }

  update(now: number, until: number, s: ExploreInput): NoteEvent[] {
    const out: NoteEvent[] = [];
    if (this.nextPhrase < 0) this.nextPhrase = now + 2.5;
    if (this.nextPad < 0) this.nextPad = now + 0.2;
    // After a stall (a hidden tab) start from now, not in a burst
    if (this.nextPhrase < now - 1) this.nextPhrase = now + 1;
    if (this.nextPad < now - 1) this.nextPad = now + 0.2;

    while (this.nextPad < until) {
      this.pad(out, this.nextPad);
      this.nextPad += PAD_EVERY;
    }
    if (s.resting) {
      // Hold the voice; it comes back a while after the fight
      this.nextPhrase = Math.max(this.nextPhrase, now + 4);
      return out;
    }
    const tone = Math.max(0, Math.min(2, s.tone));
    while (this.nextPhrase < until) {
      const beat = BEAT[tone];
      let len: number;
      if (this.slot % 6 === 5) len = this.signal(out, this.nextPhrase, beat);
      else {
        len = this.play(out, this.nextPhrase, beat, this.cue.phrases[this.phrase % this.cue.phrases.length]);
        this.phrase++;
      }
      this.nextPhrase += len + REST[tone] * REST_SHAPE[this.slot % REST_SHAPE.length];
      this.slot++;
    }
    return out;
  }

  /** One phrase from `t`; returns how long it lasts. */
  private play(out: NoteEvent[], t: number, beat: number, p: { notes: string; chord: number }): number {
    const c = this.cue;
    const ch = c.chapter;
    const toks = p.notes.trim().split(/\s+/).map((k) => k.split(":").map(Number));
    // Under it: the chord's root low (a harp rolls root, fifth and octave)
    const root = placeAbove(c.bass.floor, tonicPc(ch) + semis(ch, p.chord));
    out.push({ inst: c.bass.inst, midi: root, t, vel: 0.34 });
    if (c.bass.roll) {
      out.push({ inst: c.bass.inst, midi: root + semis(ch, p.chord + 4) - semis(ch, p.chord), t: t + 0.07, vel: 0.28 });
      out.push({ inst: c.bass.inst, midi: root + 12, t: t + 0.14, vel: 0.26 });
    }
    let at = 0;
    toks.forEach(([deg, beats], i) => {
      const last = i === toks.length - 1;
      // A phrase leans on its first note and lets the last one go
      const vel = (i === 0 ? 0.5 : last ? 0.36 : 0.42) + 0.03 * jitter(this.slot, i);
      const when = t + at * beat + 0.012 * jitter(i, this.slot);
      const midi = c.tonic + semis(ch, deg);
      out.push({ inst: c.lead, midi, t: when, vel: Math.min(1, vel * (c.gain ?? 1)) });
      if (c.double) out.push({ inst: c.double, midi: midi + 12, t: when + 0.01, vel: vel * 0.45 });
      // The last note is held a little longer than written
      at += beats * (last ? 1.2 : 1);
    });
    return at * beat;
  }

  /** The Signal on the second voice. */
  private signal(out: NoteEvent[], t: number, beat: number): number {
    const c = this.cue;
    let at = 0;
    for (const k of SIGNAL.notes.split(/\s+/)) {
      const [deg, beats] = k.split(":").map(Number);
      out.push({ inst: c.signal.inst, midi: c.signal.tonic + semis(c.chapter, deg), t: t + at * beat * 1.4, vel: 0.42 });
      at += beats;
    }
    return at * beat * 1.4;
  }

  /** The bed: contrabass on the root, a cello a fifth over it, bowed in slowly. */
  private pad(out: NoteEvent[], t: number) {
    const c = this.cue;
    const ch = c.chapter;
    const deg = c.pad[Math.floor(this.padN / 2) % c.pad.length];
    const n = this.padN++;
    const bass = placeAbove(28, tonicPc(ch) + semis(ch, deg));
    const upper = placeAbove(43, tonicPc(ch) + semis(ch, deg + c.padUpper));
    // They alternate, so each chord change is heard one voice at a time
    if (n % 2 === 0) out.push({ inst: "bass_pad", midi: bass, t, vel: 0.5, dur: PAD_HOLD, attack: 1.6 });
    else out.push({ inst: "cello_pad", midi: upper, t, vel: 0.42, dur: PAD_HOLD, attack: 1.8 });
  }
}

/** For tests: every cue. */
export const EXPLORE_CUES = CUES;
