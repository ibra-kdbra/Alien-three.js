import { CHAPTER_1 } from "./chapter1";
import { CHAPTER_2 } from "./chapter2";
import { CHAPTER_3 } from "./chapter3";
import { CHAPTER_4 } from "./chapter4";
import { saves } from "../managers/SaveManager";
import type { Chapter, Objective } from "./types";

/** Every chapter, in story order. */
export const CHAPTERS: Chapter[] = [CHAPTER_1, CHAPTER_2, CHAPTER_3, CHAPTER_4];

export function chapterById(id: string): Chapter | undefined {
  return CHAPTERS.find((c) => c.id === id);
}

/** The chapter this boot plays: the save's choice, or Chapter 1. */
export function activeChapter(): Chapter {
  return chapterById(saves.data.current) ?? CHAPTER_1;
}

/** Chapter 1 is always open; each later one opens when the one before is won. */
export function isUnlocked(chapter: Chapter): boolean {
  const i = CHAPTERS.indexOf(chapter);
  if (i <= 0) return true;
  return !!saves.record(CHAPTERS[i - 1].id)?.completed;
}

/** A chapter's objectives in play order, with the act each belongs to. */
/**
 * The tools a chapter starts with: whatever the chapters before it handed
 * over (the arc cutter from Chapter 1's cache, the tether from Chapter 2's
 * lander). A player who reached Chapter 3 has both.
 */
export function carriedTools(chapter: Chapter): { cutter: boolean; tether: boolean } {
  const before = CHAPTERS.slice(0, Math.max(0, CHAPTERS.indexOf(chapter)));
  const grants = before.flatMap((c) => flattenObjectives(c).map((s) => s.objective.onComplete ?? {}));
  return { cutter: grants.some((g) => g.grantCutter), tether: grants.some((g) => g.grantTether) };
}

export function flattenObjectives(chapter: Chapter): { objective: Objective; act: number }[] {
  return chapter.acts.flatMap((act, i) => act.objectives.map((objective) => ({ objective, act: i })));
}

/**
 * Fill `{n}` and `{total}` in an objective's text: its place among the
 * chapter's objectives of the same kind ("RELAY {n}/{total}" → "RELAY 2/3").
 */
export function fillCounts(chapter: Chapter, objective: Objective, text: string): string {
  const same = flattenObjectives(chapter)
    .map((s) => s.objective)
    .filter((o) => o.kind === objective.kind);
  const n = same.indexOf(objective) + 1;
  return text.replace(/\{n\}/g, String(n)).replace(/\{total\}/g, String(same.length));
}

/** "ACT II — BRING RELAY NODE 2/3 ONLINE": where a checkpoint resumes. */
export function describeProgress(
  chapter: Chapter,
  status: Record<string, "done" | "skipped">,
): string {
  const next = flattenObjectives(chapter).find((s) => !status[s.objective.id]);
  if (!next) return chapter.acts[chapter.acts.length - 1].card.num;
  const act = chapter.acts[next.act].card.num;
  return `${act} — ${fillCounts(chapter, next.objective, next.objective.text)}`;
}
