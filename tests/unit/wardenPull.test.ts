import * as THREE from "three";
import { afterEach, describe, expect, it } from "vitest";
import { wardenPull, wardenPullAt } from "../../src/ecs/systems/WardenPull";

const R = 200;
/** A point on the planet's surface `metres` from the north pole, toward +x. */
function surface(metres: number) {
  const a = metres / R;
  return new THREE.Vector3(Math.sin(a), Math.cos(a), 0).multiplyScalar(R);
}

describe("the Warden's inhale", () => {
  afterEach(() => {
    wardenPull.on = false;
  });

  it("pulls nothing while it isn't breathing in", () => {
    wardenPull.on = false;
    wardenPull.center.copy(surface(0));
    expect(wardenPullAt(surface(10), new THREE.Vector3())).toBeNull();
  });

  it("draws the player toward it along the ground", () => {
    wardenPull.on = true;
    wardenPull.center.copy(surface(0));
    const at = surface(10);
    const v = wardenPullAt(at, new THREE.Vector3())!;
    expect(v).not.toBeNull();
    // Toward the centre (back along -x here), and flat to the ground
    expect(v.x).toBeLessThan(0);
    expect(Math.abs(v.dot(at.clone().normalize()))).toBeLessThan(1e-9);
  });

  it("is strongest close in and half as strong at the edge of its reach", () => {
    wardenPull.on = true;
    wardenPull.center.copy(surface(0));
    const near = wardenPullAt(surface(wardenPull.stopAt + 0.01), new THREE.Vector3())!.length();
    const edge = wardenPullAt(surface(wardenPull.reach - 0.01), new THREE.Vector3())!.length();
    expect(near).toBeGreaterThan(edge);
    expect(edge).toBeCloseTo(wardenPull.speed * 0.5, 1);
  });

  it("lets go a body length away, and beyond its reach", () => {
    wardenPull.on = true;
    wardenPull.center.copy(surface(0));
    expect(wardenPullAt(surface(wardenPull.stopAt - 0.5), new THREE.Vector3())).toBeNull();
    expect(wardenPullAt(surface(wardenPull.reach + 1), new THREE.Vector3())).toBeNull();
  });
});
