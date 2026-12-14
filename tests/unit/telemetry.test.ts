import { beforeEach, describe, expect, it } from "vitest";
import { endTick, lossBreakdown, oxygenTrend, reportLoss, reportRate, resetTelemetry } from "../../src/core/OxygenTelemetry";

describe("oxygen telemetry", () => {
  beforeEach(() => resetTelemetry());

  it("shows the last whole tick's rates, net, with the biggest as the cause", () => {
    reportRate("breathing", 0.35);
    reportRate("contact", 3);
    expect(oxygenTrend().perSecond).toBe(0); // nothing shown until the tick ends
    endTick(1 / 60);
    const t = oxygenTrend();
    expect(t.perSecond).toBeCloseTo(-3.35, 9);
    expect(t.cause).toBe("contact");
  });

  it("nets a refill against the drains", () => {
    reportRate("breathing", 0.35);
    reportRate("uplink", -30);
    endTick(1 / 60);
    expect(oxygenTrend().perSecond).toBeCloseTo(29.65, 9);
    expect(oxygenTrend().cause).toBe("uplink");
  });

  it("breaks the last minute's losses down by cause, biggest first", () => {
    reportLoss("bolt", 8);
    reportLoss("bolt", 8);
    reportLoss("slam", 4);
    reportLoss("fall", 0); // nothing lost: not counted
    endTick(1);
    const b = lossBreakdown();
    expect(b.map((x) => x.cause)).toEqual(["bolt", "slam"]);
    expect(b[0].share).toBeCloseTo(0.8, 9);
  });

  it("forgets losses older than a minute", () => {
    reportLoss("slam", 20);
    for (let i = 0; i < 61; i++) endTick(1);
    expect(lossBreakdown()).toEqual([]);
  });
});
