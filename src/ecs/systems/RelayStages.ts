/**
 * A relay's fight comes in stages, each as the last is nearly down: the
 * skitters first; then more behind you, with the spitters; then the
 * guardian alone, rising behind the relay. A curve inside the fight, and
 * the brute gets the stage to itself, where it used to surface with nine
 * others at once.
 */
export interface Stage {
  skitters: number;
  spitters: number;
  behind: boolean;
  brute: boolean;
}
export function relayStages(wave: { count: number; spitters: number; brute?: boolean }): Stage[] {
  const skitters = Math.max(0, wave.count - wave.spitters);
  const stages: Stage[] = [];
  if (wave.spitters === 0) {
    stages.push({ skitters, spitters: 0, behind: false, brute: false });
  } else {
    const later = Math.min(2, Math.max(0, skitters - 1));
    stages.push({ skitters: skitters - later, spitters: 0, behind: false, brute: false });
    stages.push({ skitters: later, spitters: wave.spitters, behind: true, brute: false });
  }
  if (wave.brute) stages.push({ skitters: 0, spitters: 0, behind: false, brute: true });
  return stages.filter((s) => s.skitters + s.spitters > 0 || s.brute);
}
/** The next stage comes up when this many or fewer of the last are left... */
export const NEXT_STAGE_AT = 2;
/** How many creatures a stage brings up (the guardian is one). */
export const stageSize = (s: Stage): number => s.skitters + s.spitters + (s.brute ? 1 : 0);

/**
 * ...but only once at least two of a stage are down: a stage of two is
 * cleared before the next, not followed by it on the same breath.
 */
export function nextStageAt(prev: Stage): number {
  return Math.max(0, Math.min(NEXT_STAGE_AT, stageSize(prev) - 2));
}
