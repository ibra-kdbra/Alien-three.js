import { describe, expect, it } from "vitest";
import { EXPLORE_CUES, Explorer } from "../../src/audio/ExploreScore";
import type { NoteEvent } from "../../src/audio/FightScore";
import { MODES } from "../../src/audio/MusicTheory";
import { MAX_SHIFT } from "../../src/audio/ScorePlayer";
import { SCORE_SAMPLES } from "../../src/audio/ScoreSamples";

function listen(chapter: number, seconds: number, tone = 0, resting = (_t: number) => false) {
  const e = new Explorer(chapter);
  const out: NoteEvent[] = [];
  for (let t = 0; t < seconds; t += 0.2) out.push(...e.update(t, t + 0.8, { tone, resting: resting(t) }));
  return out;
}
const tonicPc = (ch: number) => ((Math.round(69 + 12 * Math.log2(MODES[ch].root / 440)) % 12) + 12) % 12;

describe("the exploration music", () => {
  it("plays only recorded instruments, within a few semitones of a recorded note", () => {
    for (const ch of [1, 2, 3, 4]) {
      for (const tone of [0, 2]) {
        for (const ev of listen(ch, 600, tone)) {
          const zones = SCORE_SAMPLES[ev.inst];
          expect(zones, ev.inst).toBeDefined();
          const near = Math.min(...zones.map((z) => Math.abs((z.midi ?? ev.midi!) - ev.midi!)));
          expect(near, `chapter ${ch}: ${ev.inst} at ${ev.midi}`).toBeLessThanOrEqual(MAX_SHIFT);
        }
      }
    }
  });

  it("keeps to each chapter's mode", () => {
    for (const ch of [1, 2, 3, 4]) {
      const pcs = new Set(MODES[ch].steps.map((s) => (tonicPc(ch) + s) % 12));
      for (const ev of listen(ch, 400)) expect(pcs.has(((Math.round(ev.midi!) % 12) + 12) % 12), `${ch} ${ev.inst} ${ev.midi}`).toBe(true);
    }
  });

  it("is written, not rolled: the same every time, every phrase heard, the Signal every sixth turn", () => {
    expect(listen(2, 300)).toEqual(listen(2, 300));
    for (const ch of [1, 2, 3, 4]) {
      const cue = EXPLORE_CUES[ch];
      const lead = listen(ch, 900).filter((e) => e.inst === cue.lead);
      expect(lead.length).toBeGreaterThan(40);
      const signal = listen(ch, 900).filter((e) => e.inst === cue.signal.inst && e.vel === 0.42);
      expect(signal.length, `chapter ${ch} Signal`).toBeGreaterThan(0);
    }
  });

  it("breathes: rests between phrases, shorter when the act is tense", () => {
    const starts = (tone: number) => {
      const cue = EXPLORE_CUES[1];
      const ev = listen(1, 600, tone).filter((e) => e.inst === cue.bass.inst && e.midi! < 57);
      return ev.length;
    };
    expect(starts(2)).toBeGreaterThan(starts(0));
  });

  it("never leaves silence under it: a string pad is always sounding", () => {
    const pads = listen(3, 120).filter((e) => e.inst.endsWith("_pad"));
    for (let t = 2; t < 115; t += 0.5) {
      expect(pads.some((p) => p.t <= t && p.t + (p.dur ?? 0) >= t), `at ${t}s`).toBe(true);
    }
  });

  it("the voice rests while the fight music plays, and the bed goes on", () => {
    const ev = listen(1, 120, 0, (t) => t > 20 && t < 80);
    const lead = ev.filter((e) => e.inst === "piano" && e.t > 21 && e.t < 80);
    expect(lead).toHaveLength(0);
    expect(ev.filter((e) => e.inst.endsWith("_pad") && e.t > 21 && e.t < 80).length).toBeGreaterThan(5);
    expect(ev.filter((e) => e.inst === "piano" && e.t > 80).length).toBeGreaterThan(0);
  });
});
