/**
 * The relay network as the world shows it. "lit": each online relay keeps
 * a thin line to the sky. "waking": every node sings, the beams full and
 * pulsing (Chapter 4's broadcast). "dark": nodes go out, the highest-
 * numbered first, until only `lit` of them (a fraction) still burn (the
 * shutdown). The relays draw it on the horizon; the uplink's node lamps
 * draw it at the console.
 */
export const network = { mode: "lit" as "lit" | "waking" | "dark", lit: 1 };

export function setNetwork(mode: "lit" | "waking" | "dark", lit = 1) {
  network.mode = mode;
  network.lit = Math.min(1, Math.max(0, lit));
}

/** Is node `index` (of `count`) burning? */
export function nodeLit(index: number, count: number): boolean {
  return network.mode !== "dark" || index < Math.round(network.lit * count);
}
