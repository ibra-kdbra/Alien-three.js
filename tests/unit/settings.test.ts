import { describe, expect, it } from "vitest";
import { mergeSettings } from "../../src/core/SettingsMerge";

const DEFAULTS = { volume: 1, hints: true, name: "astra", size: 1 };
const LIMITS = { volume: { min: 0, max: 1 }, size: { min: 0.85, max: 1.4 } };

describe("mergeSettings", () => {
  it("keeps the defaults when nothing was stored", () => {
    expect(mergeSettings(DEFAULTS, null, LIMITS)).toEqual(DEFAULTS);
    expect(mergeSettings(DEFAULTS, "garbage", LIMITS)).toEqual(DEFAULTS);
  });

  it("takes stored values of the right type", () => {
    expect(mergeSettings(DEFAULTS, { volume: 0.4, hints: false, name: "x" }, LIMITS)).toEqual({
      volume: 0.4,
      hints: false,
      name: "x",
      size: 1,
    });
  });

  it("refuses values of the wrong type, and numbers that aren't finite", () => {
    const stored = { volume: null, hints: "yes", size: Number.NaN, name: 3 };
    expect(mergeSettings(DEFAULTS, stored, LIMITS)).toEqual(DEFAULTS);
    expect(mergeSettings(DEFAULTS, { volume: Infinity }, LIMITS).volume).toBe(1);
  });

  it("clamps numbers into their limits", () => {
    expect(mergeSettings(DEFAULTS, { volume: 7, size: 0.2 }, LIMITS)).toMatchObject({ volume: 1, size: 0.85 });
  });

  it("drops keys it doesn't know", () => {
    expect(mergeSettings(DEFAULTS, { evil: 1 }, LIMITS)).not.toHaveProperty("evil");
  });
});
