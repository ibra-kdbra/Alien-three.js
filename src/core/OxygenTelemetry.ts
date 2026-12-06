/**
 * Where the player's oxygen is going. Systems that change O₂ report here;
 * the HUD reads the current trend (how fast, and the main cause) and the
 * death screen reads what drained the suit in the last minute.
 *
 *   rates   continuous drains/refills, reported every fixed tick
 *   losses  everything lost, by cause, kept for the last 60 s of sim time
 */

export type O2Cause = "breathing" | "sprint" | "vent" | "contact" | "bolt" | "slam" | "stalker" | "fall" | "burrower" | "uplink";

const WINDOW = 60;

let simTime = 0;
/** This tick's continuous rates (O₂/s, positive = loss, negative = gain). */
const tickRates = new Map<O2Cause, number>();
/** The last tick's rates, as the HUD sees them. */
let shownRates = new Map<O2Cause, number>();
const losses: { t: number; cause: O2Cause; amount: number }[] = [];

/** A continuous drain or refill this tick (O₂ per second; refills negative). */
export function reportRate(cause: O2Cause, perSecond: number) {
  tickRates.set(cause, (tickRates.get(cause) ?? 0) + perSecond);
}

/** O₂ actually lost (after assist scaling), for the breakdown. */
export function reportLoss(cause: O2Cause, amount: number) {
  if (amount <= 0) return;
  losses.push({ t: simTime, cause, amount });
}

/** Called once per fixed tick, after every system has reported. */
export function endTick(dt: number) {
  simTime += dt;
  shownRates = new Map(tickRates);
  tickRates.clear();
  while (losses.length && losses[0].t < simTime - WINDOW) losses.shift();
}

/** Net O₂ per second right now (negative = falling) and its main cause. */
export function oxygenTrend(): { perSecond: number; cause: O2Cause | null } {
  let net = 0;
  let cause: O2Cause | null = null;
  let biggest = 0;
  for (const [c, r] of shownRates) {
    net -= r;
    if (Math.abs(r) > biggest) {
      biggest = Math.abs(r);
      cause = c;
    }
  }
  return { perSecond: net, cause };
}

/** Share of O₂ lost to each cause in the last minute, biggest first. */
export function lossBreakdown(): { cause: O2Cause; share: number }[] {
  const by = new Map<O2Cause, number>();
  let total = 0;
  for (const l of losses) {
    by.set(l.cause, (by.get(l.cause) ?? 0) + l.amount);
    total += l.amount;
  }
  if (total <= 0) return [];
  return [...by.entries()]
    .map(([cause, amount]) => ({ cause, share: amount / total }))
    .sort((a, b) => b.share - a.share);
}

export function resetTelemetry() {
  simTime = 0;
  tickRates.clear();
  shownRates.clear();
  losses.length = 0;
}
