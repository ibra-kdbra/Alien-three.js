import { defineConfig } from "vitest/config";

// Unit tests: the pure logic, in Node, in a second or two. The game itself
// is tested end to end by tests/run.mjs (a real browser, real input).
export default defineConfig({
  test: {
    include: ["tests/unit/**/*.test.ts"],
    environment: "node",
  },
});
