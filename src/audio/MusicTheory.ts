/**
 * The music's theory, kept apart from Web Audio so it can be tested: each
 * chapter's mode, scale degrees to frequencies, how the melody walks, and
 * where a phrase comes to rest.
 */

/** A chapter's voice: its mode (semitones from the root), the melody's and the drone's roots, and how bright the bell strikes. */
export interface Mode {
  root: number;
  steps: number[];
  drone: number;
  bright: number;
}

/**
 * Each chapter's voice. The melody's root never goes below 200 Hz, so
 * laptop speakers still carry it.
 */
export const MODES: Record<number, Mode> = {
  1: { root: 220.0, steps: [0, 2, 3, 5, 7, 8, 10], drone: 55.0, bright: 2.5 }, // A Aeolian: lost, plain
  2: { root: 293.66, steps: [0, 2, 3, 5, 7, 9, 10], drone: 73.42, bright: 2.8 }, // D Dorian: work, a little hope
  3: { root: 329.63, steps: [0, 1, 3, 5, 7, 8, 10], drone: 82.41, bright: 1.6 }, // E Phrygian: down, the flat second
  4: { root: 293.66, steps: [0, 2, 4, 6, 7, 9, 11], drone: 73.42, bright: 3.2 }, // D Lydian: wonder, the raised fourth
};

/** The Signal: the relays, AURA, the call home (scale degrees, then lengths in beats). */
export const SIGNAL = { degrees: [4, 7, 6, 3], beats: [0.5, 0.5, 1, 2] };

/** The melody's range in scale degrees: the root up to the fifth an octave above. */
export const TOP_DEGREE = 11;

/** A scale degree (0 = root, 7 = the octave) as a frequency in `mode`. */
export function degreeFreq(mode: Mode, d: number): number {
  const octave = Math.floor(d / 7);
  const semis = mode.steps[((d % 7) + 7) % 7] + 12 * octave;
  return mode.root * Math.pow(2, semis / 12);
}

/** The melody's walk: where it is, and the leap it owes a step back for. */
export interface Walk {
  degree: number;
  lastLeap: number;
}

/**
 * The next degree: mostly a step, sometimes a skip, now and then a leap
 * (which the next note answers with a step back the other way). Stays in
 * 0…TOP_DEGREE by reflecting off the ends.
 */
export function nextDegree(walk: Walk, rand: () => number): number {
  let d = walk.degree;
  if (walk.lastLeap !== 0) {
    d -= Math.sign(walk.lastLeap);
    walk.lastLeap = 0;
  } else {
    const r = rand();
    const dir = rand() < 0.5 ? -1 : 1;
    if (r < 0.55) d += dir;
    else if (r < 0.8) d += 2 * dir;
    else if (r < 0.92) {
      walk.lastLeap = dir * (3 + Math.floor(rand() * 3));
      d += walk.lastLeap;
    }
  }
  if (d < 0) d = -d;
  if (d > TOP_DEGREE) d = 2 * TOP_DEGREE - d;
  return d;
}

/** Is `d` a tone of the chord on the root (root, third, fifth)? */
export function isChordTone(d: number): boolean {
  return [0, 2, 4].includes(((d % 7) + 7) % 7);
}

/** Where a phrase comes to rest: `d` if it is a chord tone, else the nearest one a step away. */
export function cadence(d: number): number {
  if (isChordTone(d)) return d;
  return isChordTone(d - 1) ? d - 1 : d + 1;
}
