import { describe, expect, it } from "vitest";
import { DEFAULT_KEYS, RESERVED, keyMapOf, keyName, mergeBindings, rebind } from "../../src/core/KeyBindings";

describe("key bindings", () => {
  it("falls back to the defaults when nothing usable was stored", () => {
    expect(mergeBindings(null)).toEqual(DEFAULT_KEYS);
    expect(mergeBindings({ pulse: "KeyR", jump: [], dodge: [3] })).toEqual(DEFAULT_KEYS);
  });

  it("refuses reserved keys and a key already taken", () => {
    const m = mergeBindings({ pulse: ["Escape"], dodge: ["KeyW"] });
    expect(m.pulse).toEqual(["KeyQ"]);
    expect(m.dodge).toEqual(["KeyX"]);
    for (const k of RESERVED) expect(Object.values(m).flat()).not.toContain(k);
  });

  it("rebinds, and swaps with the action that had the key", () => {
    const b = rebind(DEFAULT_KEYS, "pulse", "KeyX")!;
    expect(b.pulse).toEqual(["KeyX"]);
    expect(b.dodge).toEqual(["KeyQ"]); // the roll took the pulse's old key
    expect(keyMapOf(b)).toMatchObject({ KeyX: "pulse", KeyQ: "dodge" });
  });

  it("keeps a second key on an action that loses one of two", () => {
    const b = rebind(DEFAULT_KEYS, "dodge", "ShiftRight")!;
    expect(b.dodge).toEqual(["ShiftRight"]);
    expect(b.sprint).toEqual(["ShiftLeft"]);
  });

  it("won't bind the pause keys", () => {
    expect(rebind(DEFAULT_KEYS, "jump", "Escape")).toBeNull();
    expect(rebind(DEFAULT_KEYS, "jump", "KeyC")).toBeNull();
  });

  it("never leaves two actions on one key", () => {
    let b = DEFAULT_KEYS;
    const codes = ["KeyQ", "KeyE", "Space", "KeyW", "KeyR", "ShiftLeft", "KeyX", "KeyF"];
    const actions = Object.keys(DEFAULT_KEYS) as (keyof typeof DEFAULT_KEYS)[];
    for (let i = 0; i < 40; i++) b = rebind(b, actions[i % actions.length], codes[(i * 7) % codes.length]) ?? b;
    const all = Object.values(b).flat();
    expect(new Set(all).size).toBe(all.length);
    for (const a of actions) expect(b[a].length).toBeGreaterThan(0);
  });

  it("names keys the way they are printed", () => {
    expect(keyName("KeyQ")).toBe("Q");
    expect(keyName("Space")).toBe("SPACE");
    expect(keyName("ShiftLeft")).toBe("SHIFT");
    expect(keyName("Digit4")).toBe("4");
    expect(keyName("ArrowUp")).toBe("↑");
    expect(keyName("Numpad5")).toBe("NUM 5");
  });
});
