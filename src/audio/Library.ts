/**
 * Which recordings a chapter keeps in memory. Decoded audio is the game's
 * largest memory cost (four bytes a sample), and each chapter's music uses
 * only part of the orchestra: Chapter 3's pit has gongs and muted horns but
 * no trumpets or snare, Chapter 4 keeps the harp and chimes and drops the
 * piano's part between fights, and so on. So a chapter loads what it can
 * play, most urgent first, and lets the rest go.
 */
import { cueFor, cueInstruments } from "./FightScore";
import { exploreCue, exploreInstruments } from "./ExploreScore";
import { SCORE_SAMPLES } from "./ScoreSamples";

/** Heard from the first second of a run: breathing, steps, the suit. */
const FIRST = [
  "fx_breath_calm", "fx_breath_mid", "fx_breath_hard", "fx_breath_pant", "fx_breath_out",
  "fx_step_sand", "fx_step_stone", "fx_step_gravel", "fx_step_metal", "fx_wind", "fx_cloth", "fx_click", "fx_confirm",
];

/**
 * Score instruments the game plays outside the two scores: the death fall
 * (piano), pickups, beacons and the charged cutter (chimes), breaking
 * crystal (glass), the stingers (timpani roll, trombones, the bass pad) and
 * a guardian's phase (muted horns).
 */
const ALWAYS = ["piano", "chimes", "glass", "timp_roll", "timp_hit", "tbn_sus", "tuba_sus", "bass_pad", "horn_mute", "bdrum"];

/** Only where the Warden is (Chapter 3): its crystal line and its inhale. */
const WARDEN_ONLY = ["cymbal_bow", "glock_gliss", "metal_hit", "fx_monster_inhale"];

export function chapterLibrary(chapter: number): string[] {
  const explore = exploreInstruments(exploreCue(chapter));
  const fight = cueInstruments(cueFor(chapter, false));
  const warden = chapter === 3 ? [...cueInstruments(cueFor(3, true)), ...WARDEN_ONLY] : [];
  const effects = Object.keys(SCORE_SAMPLES).filter((i) => i.startsWith("fx_") && (chapter === 3 || !WARDEN_ONLY.includes(i)));
  const all = [...explore, ...FIRST, ...fight, ...ALWAYS, ...warden, ...effects];
  return [...new Set(all)].filter((i) => SCORE_SAMPLES[i]);
}
