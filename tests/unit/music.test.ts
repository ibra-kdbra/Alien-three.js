import { describe, expect, it } from "vitest";
import { MODES, SIGNAL, TOP_DEGREE, cadence, degreeFreq, isChordTone, nextDegree, type Walk } from "../../src/audio/MusicTheory";

/** A seeded generator, so a failure can be replayed. */
function seeded(seed: number) {
  let s = seed;
  return () => ((s = (s * 16807) % 2147483647) / 2147483647);
}

/** Semitones from `root`, as a pitch class 0–11 (and how far from a whole semitone). */
function pitchClass(f: number, root: number) {
  const semis = 12 * Math.log2(f / root);
  return { pc: ((Math.round(semis) % 12) + 12) % 12, off: Math.abs(semis - Math.round(semis)) };
}

describe("modes", () => {
  it("has a voice for each of the four chapters, seven steps rising from the root", () => {
    for (const ch of [1, 2, 3, 4]) {
      const m = MODES[ch];
      expect(m.steps).toHaveLength(7);
      expect(m.steps[0]).toBe(0);
      for (let i = 1; i < 7; i++) expect(m.steps[i]).toBeGreaterThan(m.steps[i - 1]);
      expect(m.root).toBeGreaterThanOrEqual(200); // laptop speakers carry it
    }
  });

  it("puts the drone two octaves under the melody's root", () => {
    for (const ch of [1, 2, 3, 4]) expect(MODES[ch].root / MODES[ch].drone).toBeCloseTo(4, 2);
  });

  it("names the mode each chapter's character asks for", () => {
    expect(MODES[1].steps).toEqual([0, 2, 3, 5, 7, 8, 10]); // Aeolian
    expect(MODES[2].steps[5]).toBe(9); // Dorian's raised sixth
    expect(MODES[3].steps[1]).toBe(1); // Phrygian's flat second
    expect(MODES[4].steps[3]).toBe(6); // Lydian's raised fourth
  });
});

describe("degreeFreq", () => {
  it("lands every degree in range on a note of the mode, in tune", () => {
    for (const ch of [1, 2, 3, 4]) {
      const m = MODES[ch];
      for (let d = 0; d <= TOP_DEGREE + 2; d++) {
        const { pc, off } = pitchClass(degreeFreq(m, d), m.root);
        expect(m.steps).toContain(pc);
        expect(off).toBeLessThan(1e-9);
      }
    }
  });

  it("doubles at the octave", () => {
    const m = MODES[1];
    expect(degreeFreq(m, 7)).toBeCloseTo(2 * degreeFreq(m, 0), 9);
    expect(degreeFreq(m, 0)).toBe(220);
  });
});

describe("the melody's walk", () => {
  it("stays in range over a long run", () => {
    const rand = seeded(7);
    const walk: Walk = { degree: 4, lastLeap: 0 };
    for (let i = 0; i < 20000; i++) {
      walk.degree = nextDegree(walk, rand);
      expect(walk.degree).toBeGreaterThanOrEqual(0);
      expect(walk.degree).toBeLessThanOrEqual(TOP_DEGREE);
    }
  });

  it("answers a leap with a step back the other way", () => {
    const rand = seeded(11);
    const walk: Walk = { degree: 5, lastLeap: 0 };
    let leaps = 0;
    for (let i = 0; i < 5000; i++) {
      const before = walk.degree;
      walk.degree = nextDegree(walk, rand);
      if (walk.lastLeap !== 0 && Math.abs(walk.degree - before) >= 3 && walk.degree > 0 && walk.degree < TOP_DEGREE) {
        leaps++;
        const sign = Math.sign(walk.lastLeap);
        const after = nextDegree(walk, rand);
        expect(after).toBe(walk.degree - sign);
        walk.degree = after;
      }
    }
    expect(leaps).toBeGreaterThan(50);
  });

  it("moves mostly by step", () => {
    const rand = seeded(3);
    const walk: Walk = { degree: 4, lastLeap: 0 };
    let steps = 0;
    const n = 10000;
    for (let i = 0; i < n; i++) {
      const before = walk.degree;
      walk.degree = nextDegree(walk, rand);
      if (Math.abs(walk.degree - before) === 1) steps++;
    }
    expect(steps / n).toBeGreaterThan(0.45);
  });
});

describe("cadence", () => {
  it("rests every phrase on a chord tone a step away at most, in range", () => {
    for (let d = 0; d <= TOP_DEGREE; d++) {
      const c = cadence(d);
      expect(isChordTone(c)).toBe(true);
      expect(Math.abs(c - d)).toBeLessThanOrEqual(1);
      expect(c).toBeGreaterThanOrEqual(0);
      expect(c).toBeLessThanOrEqual(TOP_DEGREE);
    }
  });
});

describe("the Signal", () => {
  it("is four notes in range, as many lengths as notes, ending on its longest", () => {
    expect(SIGNAL.degrees).toHaveLength(SIGNAL.beats.length);
    for (const d of SIGNAL.degrees) expect(d).toBeLessThanOrEqual(TOP_DEGREE);
    expect(SIGNAL.beats[SIGNAL.beats.length - 1]).toBe(Math.max(...SIGNAL.beats));
  });
});
