import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { LINE, lineCoords, linePoint } from "../../src/ecs/systems/CrystalLine";

const R = 200;
const from = new THREE.Vector3(0, 1, 0);
const tangent = new THREE.Vector3(1, 0, 0);
/** A point on the ground `along` metres down the line and `side` metres off it. */
function at(along: number, side: number) {
  const p = linePoint(from, tangent, along, R, new THREE.Vector3());
  const axis = new THREE.Vector3().crossVectors(from, tangent).normalize();
  // Step sideways along the great circle through p, toward `axis`
  return p.multiplyScalar(Math.cos(side / R)).addScaledVector(axis, Math.sin(side / R)).normalize().multiplyScalar(R + 1);
}

describe("the Warden's crystal line", () => {
  it("measures where a point lies against the line, along and across", () => {
    for (const [a, s] of [[0, 0], [5, 0], [11.5, 0.6], [8, -2.4], [-3, 1]]) {
      const c = lineCoords(from, tangent, at(a, s), R);
      expect(c.along).toBeCloseTo(a, 1);
      expect(c.lateral).toBeCloseTo(s, 1);
    }
  });

  it("is narrow enough to sidestep and too fast to outrun", () => {
    // Half the width plus a body: a step and a half to the side clears it
    expect(LINE.width / 2 + 0.3).toBeLessThan(1.5);
    // The spikes cross 12 m in well under a second
    expect(12 / LINE.speed).toBeLessThan(0.5);
    // The tell is long enough to read and move (a sprint covers ~4 m in it)
    expect(LINE.tell).toBeGreaterThanOrEqual(0.8);
  });
});
