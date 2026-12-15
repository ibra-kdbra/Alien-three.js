import { describe, expect, it } from "vitest";
import { CUES, Conductor, barSteps, layerFor, type Cue, type NoteEvent } from "../../src/audio/FightScore";
import { MODES } from "../../src/audio/MusicTheory";
import { MAX_SHIFT } from "../../src/audio/ScorePlayer";
import { SCORE_SAMPLES } from "../../src/audio/ScoreSamples";

/** Run a cue: `profile(t)` says whether the fight is on, how hot, and the phase. */
function perform(cue: Cue, seconds: number, profile: (t: number) => { on: boolean; intensity: number; phase?: number }) {
  const c = new Conductor(cue);
  const out: NoteEvent[] = [];
  for (let t = 0; t < seconds; t += 0.2) {
    const p = profile(t);
    out.push(...c.update(t, t + 0.5, { on: p.on, intensity: p.intensity, phase: p.phase ?? 0 }));
  }
  return { events: out, conductor: c };
}

const BRASS = new Set(["horn_stac", "horn_sus", "trumpet_stac", "trumpet_sus", "tbn_stac", "tbn_sus", "tuba_stac", "tuba_sus"]);
const tonicPc = (ch: number) => ((Math.round(69 + 12 * Math.log2(MODES[ch].root / 440)) % 12) + 12) % 12;

describe("the fight score", () => {
  it("writes every bar to the length of its metre", () => {
    for (const cue of Object.values(CUES)) {
      for (const p of cue.parts) {
        for (const bar of p.bars ?? []) {
          if (p.kind === "line" || p.kind === "drum") expect(barSteps(p, bar), `${cue.name} ${p.inst} "${bar}"`).toBe(cue.steps);
        }
        for (const bars of Object.values(p.theme ?? {})) {
          for (const bar of bars) expect(barSteps(p, bar), `${cue.name} ${p.inst} "${bar}"`).toBeLessThanOrEqual(cue.steps);
        }
      }
      // Every section's order exists, and every phase's
      for (const id of [...cue.order, ...Object.values(cue.phases ?? {}).flat()]) expect(cue.sections[id], id).toBeDefined();
    }
  });

  it("plays only instruments that were recorded, within a few semitones of a recorded note", () => {
    for (const cue of Object.values(CUES)) {
      const { events } = perform(cue, 200, (t) => ({
        on: t < 190,
        intensity: t < 40 ? 0.15 : t < 80 ? 0.5 : 1,
        phase: t < 70 ? 1 : t < 130 ? 2 : 3,
      }));
      expect(events.length).toBeGreaterThan(300);
      for (const ev of events) {
        const zones = SCORE_SAMPLES[ev.inst];
        expect(zones, ev.inst).toBeDefined();
        if (ev.midi === null) continue;
        const near = Math.min(...zones.map((z) => Math.abs((z.midi ?? ev.midi!) - ev.midi!)));
        expect(near, `${cue.name}: ${ev.inst} at ${ev.midi}`).toBeLessThanOrEqual(MAX_SHIFT);
      }
    }
  });

  it("stays in each chapter's mode (Chapter 1's dominant borrows its leading tone)", () => {
    for (const [id, cue] of Object.entries(CUES)) {
      const ch = cue.chapter;
      const pcs = new Set(MODES[ch].steps.map((s) => (tonicPc(ch) + s) % 12));
      if (id === "ch1") pcs.add((tonicPc(1) + 11) % 12); // G# in E major
      const { events } = perform(cue, 120, (t) => ({ on: true, intensity: 1, phase: t < 40 ? 1 : t < 80 ? 2 : 3 }));
      for (const ev of events) if (ev.midi !== null) expect(pcs.has(((Math.round(ev.midi) % 12) + 12) % 12), `${id}: ${ev.inst} ${ev.midi}`).toBe(true);
    }
  });

  it("is the same every time (written, not rolled)", () => {
    const a = perform(CUES.ch2, 60, (t) => ({ on: true, intensity: t / 60 })).events;
    const b = perform(CUES.ch2, 60, (t) => ({ on: true, intensity: t / 60 })).events;
    expect(a).toEqual(b);
  });

  it("adds the brass only when the fight is hot, and drops it a bar at a time", () => {
    const calm = perform(CUES.ch1, 60, () => ({ on: true, intensity: 0.1 })).events;
    expect(calm.some((e) => BRASS.has(e.inst) && e.t > 1)).toBe(false);
    expect(calm.some((e) => e.inst === "bdrum")).toBe(true);
    const hot = perform(CUES.ch1, 60, () => ({ on: true, intensity: 1 })).events;
    expect(hot.some((e) => e.inst === "horn_stac" || e.inst === "horn_sus")).toBe(true);
    expect(layerFor(0.1)).toBe(1);
    expect(layerFor(0.9)).toBe(4);
    // From hot to calm: one layer every two bars, not all at once
    const c = new Conductor(CUES.ch1);
    let t = 0;
    for (; t < 20; t += 0.2) c.update(t, t + 0.5, { on: true, intensity: 1, phase: 0 });
    expect(c.layer).toBe(4);
    const bar = 16 * 0.15;
    for (; t < 20 + bar * 2.5; t += 0.2) c.update(t, t + 0.5, { on: true, intensity: 0.1, phase: 0 });
    expect(c.layer).toBe(3);
  });

  it("ends on the tonic, then falls silent", () => {
    for (const [id, cue] of Object.entries(CUES)) {
      const { events, conductor } = perform(cue, 40, (t) => ({ on: t < 20, intensity: 0.8, phase: 1 }));
      const lastT = Math.max(...events.map((e) => e.t));
      const final = events.filter((e) => e.t > lastT - 0.01 && e.midi !== null);
      expect(final.length, id).toBeGreaterThan(2);
      const tp = tonicPc(cue.chapter);
      const fifth = (tp + MODES[cue.chapter].steps[4]) % 12;
      for (const e of final) expect([tp, fifth], `${id} ${e.inst} ${e.midi}`).toContain(((Math.round(e.midi!) % 12) + 12) % 12);
      expect(conductor.playing).toBe(false);
    }
  });

  it("the Warden's music turns with its phases, at the next bar", () => {
    const c = new Conductor(CUES.warden);
    let t = 0;
    const evs: NoteEvent[] = [];
    for (; t < 15; t += 0.2) evs.push(...c.update(t, t + 0.5, { on: true, intensity: 1, phase: 1 }));
    expect(evs.some((e) => e.inst === "gong_scrape")).toBe(false);
    const turned = t;
    for (; t < 20; t += 0.2) evs.push(...c.update(t, t + 0.5, { on: true, intensity: 1, phase: 2 }));
    const scrape = evs.find((e) => e.inst === "gong_scrape");
    expect(scrape).toBeDefined();
    expect(scrape!.t - turned).toBeLessThan(12 * 0.135 + 0.6);
  });

  it("holds while paused and picks up at the next bar", () => {
    const c = new Conductor(CUES.ch3);
    let t = 0;
    for (; t < 5; t += 0.2) c.update(t, t + 0.5, { on: true, intensity: 0.6, phase: 0 });
    c.hold(true, t);
    const during: NoteEvent[] = [];
    for (; t < 15; t += 0.2) during.push(...c.update(t, t + 0.5, { on: true, intensity: 0.6, phase: 0 }));
    expect(during).toHaveLength(0);
    c.hold(false, t);
    const after = c.update(t, t + 0.5, { on: true, intensity: 0.6, phase: 0 });
    expect(after.length).toBeGreaterThan(0);
    expect(Math.min(...after.map((e) => e.t))).toBeGreaterThanOrEqual(t);
  });
});
