import { describe, expect, it } from "vitest";
import { nextStageAt, relayStages, stageSize } from "../../src/ecs/systems/RelayStages";
import { CHAPTER_1 } from "../../src/campaign/chapter1";

const total = (w: { count: number; brute?: boolean }) => w.count + (w.brute ? 1 : 0);

describe("relay stages", () => {
  it("brings a plain skitter wave up at once", () => {
    expect(relayStages({ count: 3, spitters: 0 })).toEqual([{ skitters: 3, spitters: 0, behind: false, brute: false }]);
  });

  it("holds the spitters back for a second stage, behind the player", () => {
    const s = relayStages({ count: 5, spitters: 1 });
    expect(s).toHaveLength(2);
    expect(s[0]).toMatchObject({ skitters: 2, spitters: 0, behind: false });
    expect(s[1]).toMatchObject({ skitters: 2, spitters: 1, behind: true });
  });

  it("gives the guardian a stage of its own, last", () => {
    const s = relayStages({ count: 8, spitters: 2, brute: true });
    expect(s.map(stageSize)).toEqual([4, 4, 1]);
    expect(s[2]).toEqual({ skitters: 0, spitters: 0, behind: false, brute: true });
  });

  it("never makes an empty stage", () => {
    for (const w of [{ count: 1, spitters: 1 }, { count: 2, spitters: 2 }, { count: 0, spitters: 0, brute: true }]) {
      for (const st of relayStages(w)) expect(stageSize(st)).toBeGreaterThan(0);
    }
  });

  it("brings up every creature of every Chapter 1 relay wave, no more", () => {
    for (const o of CHAPTER_1.acts.flatMap((a) => a.objectives)) {
      if (o.kind !== "relay") continue;
      const stages = relayStages(o.wave);
      expect(stages.reduce((n, st) => n + stageSize(st), 0)).toBe(total(o.wave));
      expect(stages.reduce((n, st) => n + st.spitters, 0)).toBe(o.wave.spitters);
    }
  });

  it("brings the next stage up when the last is nearly down, never on the same breath", () => {
    const [a, b] = relayStages({ count: 8, spitters: 2, brute: true });
    expect(nextStageAt(a)).toBe(2); // four skitters: two down, two left
    expect(nextStageAt(b)).toBe(2);
    const [small] = relayStages({ count: 5, spitters: 1 });
    expect(nextStageAt(small)).toBe(0); // two skitters: both down first
  });
});
