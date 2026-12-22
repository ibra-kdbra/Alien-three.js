import { describe, expect, it } from "vitest";
import { chapterLibrary } from "../../src/audio/Library";
import { Conductor, cueFor, type NoteEvent } from "../../src/audio/FightScore";
import { Explorer } from "../../src/audio/ExploreScore";
import { SCORE_SAMPLES } from "../../src/audio/ScoreSamples";

/** Everything a chapter's two scores play, through calm, every intensity, every phase, and the outro. */
function played(chapter: number): Set<string> {
  const out = new Set<string>();
  const cues = [cueFor(chapter, false), ...(chapter === 3 ? [cueFor(3, true)] : [])];
  for (const cue of cues) {
    for (const seed of [0, 1, 2]) {
      const c = new Conductor(cue);
      for (let t = 0; t < 400; t += 0.2) {
        const on = t < 360;
        const intensity = [0.1, 0.35, 0.6, 1][Math.floor(t / 90) % 4] * (seed === 1 ? 0.8 : 1);
        const phase = t < 120 ? 1 : t < 240 ? 2 : 3;
        for (const ev of c.update(t, t + 0.5, { on, intensity, phase }) as NoteEvent[]) out.add(ev.inst);
      }
    }
  }
  const e = new Explorer(chapter);
  for (let t = 0; t < 600; t += 0.2) for (const ev of e.update(t, t + 0.8, { tone: Math.floor(t / 200) % 3, resting: t % 120 > 90 })) out.add(ev.inst);
  return out;
}

describe("what each chapter keeps loaded", () => {
  it("holds every instrument its music can play", () => {
    for (const ch of [1, 2, 3, 4]) {
      const lib = new Set(chapterLibrary(ch));
      const heard = played(ch);
      expect(heard.size).toBeGreaterThan(14);
      for (const inst of heard) expect(lib.has(inst), `Chapter ${ch} plays ${inst}`).toBe(true);
    }
  });

  it("holds every effect, and lets most of the orchestra it does not use go", () => {
    const all = Object.keys(SCORE_SAMPLES);
    for (const ch of [1, 2, 3, 4]) {
      const lib = chapterLibrary(ch);
      for (const fx of all.filter((i) => i.startsWith("fx_") && i !== "fx_monster_inhale")) expect(lib, `Chapter ${ch}: ${fx}`).toContain(fx);
      expect(lib.length).toBeLessThan(all.length);
    }
    expect(chapterLibrary(3)).toContain("fx_monster_inhale");
    expect(chapterLibrary(1)).not.toContain("cymbal_bow");
  });

  it("puts the music between fights and the breathing first", () => {
    for (const ch of [1, 2, 3, 4]) {
      const lib = chapterLibrary(ch);
      expect(lib.indexOf("bass_pad")).toBeLessThan(lib.indexOf("fx_breath_calm"));
      expect(lib.indexOf("fx_breath_calm")).toBeLessThan(lib.indexOf("bass_spic"));
    }
  });
});
