import { describe, expect, it } from "vitest";
import { dusty, footing, markMetal, markSurface, setFooting } from "../../src/core/Footing";

describe("footing", () => {
  it("reads a registered collider's surface", () => {
    markSurface({ handle: 101 }, "crystal");
    setFooting(101, () => "dust");
    expect(footing.surface).toBe("crystal");
    expect(footing.metal).toBe(false);
    expect(dusty()).toBe(false);
  });

  it("treats steel as metal", () => {
    markMetal({ handle: 102 });
    setFooting(102, () => "dust");
    expect(footing.surface).toBe("steel");
    expect(footing.metal).toBe(true);
  });

  it("asks the terrain only for a collider nothing registered", () => {
    let asked = 0;
    setFooting(103, () => {
      asked++;
      return "rock";
    });
    expect(footing.surface).toBe("rock");
    expect(asked).toBe(1);
    setFooting(101, () => {
      asked++;
      return "dust";
    });
    expect(asked).toBe(1);
  });

  it("keeps the last footing in the air", () => {
    setFooting(103, () => "dust");
    setFooting(null, () => "rock");
    expect(footing.surface).toBe("dust");
    expect(dusty()).toBe(true);
  });
});
