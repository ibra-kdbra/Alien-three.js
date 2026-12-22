import { CHAPTER_1 } from "../campaign/chapter1";

/**
 * The save file: campaign progress in localStorage, versioned so later
 * releases can migrate it instead of throwing it away.
 *
 *   current     the chapter the next run loads
 *   checkpoint  objective progress inside that chapter, written after every
 *               objective; a retry or CONTINUE resumes from it
 *   chapters    per-chapter record: completed, runs won, best time
 *   codex       unlocked codex entries (filled in by later milestones)
 *
 * When storage is blocked (private browsing) the save lives in memory for
 * the session and the game plays the same.
 */

const KEY = "astra.save";
const VERSION = 1;

export type ObjectiveStatus = "done" | "skipped";

export interface Checkpoint {
  chapter: string;
  /** Objective id → status. Objectives not listed are still open. */
  status: Record<string, ObjectiveStatus>;
}

export interface ChapterRecord {
  completed: boolean;
  wins: number;
  /** Fastest win, in sim seconds. */
  bestTime?: number;
  /** A branching chapter's endings reached (branch ids). */
  endings?: string[];
}

export interface SaveData {
  version: typeof VERSION;
  current: string;
  checkpoint: Checkpoint | null;
  chapters: Record<string, ChapterRecord>;
  codex: string[];
  /** Teaching prompts the player has already completed. */
  hints: string[];
  /** Every story transmission heard, oldest first (the pause menu's journal). */
  journal: JournalLine[];
}

export interface JournalLine {
  header: string;
  body: string;
  channel?: "log" | "radio" | "mark";
}

function empty(): SaveData {
  return { version: VERSION, current: CHAPTER_1.id, checkpoint: null, chapters: {}, codex: [], hints: [], journal: [] };
}

function isStatus(v: unknown): v is ObjectiveStatus {
  return v === "done" || v === "skipped";
}

/** Keep only well-formed fields, so a hand-edited or damaged save can't crash a run. */
function sanitize(raw: any): SaveData {
  const save = empty();
  if (typeof raw?.current === "string") save.current = raw.current;

  const cp = raw?.checkpoint;
  if (cp && typeof cp.chapter === "string" && cp.status && typeof cp.status === "object") {
    const status: Record<string, ObjectiveStatus> = {};
    for (const [id, s] of Object.entries(cp.status)) if (isStatus(s)) status[id] = s;
    save.checkpoint = { chapter: cp.chapter, status };
  }

  if (raw?.chapters && typeof raw.chapters === "object") {
    for (const [id, rec] of Object.entries<any>(raw.chapters)) {
      save.chapters[id] = {
        completed: !!rec?.completed,
        wins: Number.isFinite(rec?.wins) ? rec.wins : 0,
        bestTime: Number.isFinite(rec?.bestTime) ? rec.bestTime : undefined,
        endings: Array.isArray(rec?.endings) ? rec.endings.filter((e: unknown) => typeof e === "string") : undefined,
      };
    }
  }

  if (Array.isArray(raw?.codex)) save.codex = raw.codex.filter((e: unknown) => typeof e === "string");
  if (Array.isArray(raw?.hints)) save.hints = raw.hints.filter((e: unknown) => typeof e === "string");
  if (Array.isArray(raw?.journal)) {
    save.journal = raw.journal
      .filter((l: any) => typeof l?.header === "string" && typeof l?.body === "string")
      .map((l: any) => ({ header: l.header, body: l.body, channel: l.channel === "radio" || l.channel === "mark" ? l.channel : "log" }));
  }
  return save;
}

/**
 * Before saves, Chapter 1 kept a retry checkpoint in sessionStorage as
 * { cacheFound, beaconsOnline }. Carry it over once so a retry in progress
 * during an update isn't lost.
 */
function migrateSessionCheckpoint(save: SaveData) {
  try {
    const raw = sessionStorage.getItem("astra.checkpoint");
    if (!raw) return;
    sessionStorage.removeItem("astra.checkpoint");
    const old = JSON.parse(raw);
    const status: Record<string, ObjectiveStatus> = {};
    if (old?.cacheFound) status["cache"] = "done";
    const relays = CHAPTER_1.acts.flatMap((a) => a.objectives).filter((o) => o.kind === "relay");
    const online = Math.min(relays.length, Math.max(0, old?.beaconsOnline | 0));
    for (let i = 0; i < online; i++) status[relays[i].id] = "done";
    // Relays reached before the cache skipped it
    if (online > 0 && !old?.cacheFound) status["cache"] = "skipped";
    if (Object.keys(status).length) save.checkpoint = { chapter: CHAPTER_1.id, status };
  } catch {
    /* blocked or corrupt: nothing to carry over */
  }
}

/** Set when storage holds a newer build's save: nothing here may overwrite it. */
let readOnly = false;

function load(): SaveData {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed?.version === VERSION) return sanitize(parsed);
      // A save from a newer build (an old cached page opened later): play
      // starts clean and this session never writes, so the save survives
      if (typeof parsed?.version === "number" && parsed.version > VERSION) readOnly = true;
    }
  } catch {
    /* blocked or corrupt storage */
  }
  const save = empty();
  migrateSessionCheckpoint(save);
  return save;
}

class SaveManager {
  public readonly data: SaveData = load();

  constructor() {
    if (this.data.checkpoint) this.persist(); // keep a migrated checkpoint
  }

  public get checkpoint(): Checkpoint | null {
    return this.data.checkpoint;
  }

  /** A checkpoint for `chapter` with at least one objective finished. */
  public hasProgress(chapter: string): boolean {
    const cp = this.data.checkpoint;
    return !!cp && cp.chapter === chapter && Object.values(cp.status).includes("done");
  }

  public setCheckpoint(chapter: string, status: Record<string, ObjectiveStatus>) {
    this.data.checkpoint = { chapter, status: { ...status } };
    this.persist();
  }

  public clearCheckpoint() {
    if (!this.data.checkpoint) return;
    this.data.checkpoint = null;
    this.persist();
  }

  public record(chapter: string): ChapterRecord | undefined {
    return this.data.chapters[chapter];
  }

  /** A chapter was won: mark it complete and keep the best time. */
  /** A chapter won; `time` is null for a run resumed at a checkpoint (no best time from it). */
  public recordWin(chapter: string, time: number | null) {
    const rec = this.data.chapters[chapter] ?? { completed: false, wins: 0 };
    rec.completed = true;
    rec.wins += 1;
    if (time !== null && (rec.bestTime === undefined || time < rec.bestTime)) rec.bestTime = time;
    this.data.chapters[chapter] = rec;
    this.data.checkpoint = null; // the next run of it is a fresh story
    this.persist();
  }

  /** Remember which ending a chapter was won with. */
  public recordEnding(chapter: string, ending: string) {
    const rec = this.data.chapters[chapter];
    if (!rec) return;
    rec.endings ??= [];
    if (!rec.endings.includes(ending)) rec.endings.push(ending);
    this.persist();
  }

  /** Unlock a codex entry; returns true if it is new. */
  public addCodex(id: string): boolean {
    if (this.data.codex.includes(id)) return false;
    this.data.codex.push(id);
    this.persist();
    return true;
  }

  /** Remember a transmission for the journal (once per header). */
  public addJournal(line: JournalLine) {
    if (this.data.journal.some((l) => l.header === line.header)) return;
    this.data.journal.push({ header: line.header, body: line.body, channel: line.channel ?? "log" });
    this.persist();
  }

  public hintSeen(id: string): boolean {
    return this.data.hints.includes(id);
  }

  public markHint(id: string) {
    if (this.hintSeen(id)) return;
    this.data.hints.push(id);
    this.persist();
  }

  /** Show every teaching prompt again. */
  public resetHints() {
    this.data.hints = [];
    this.persist();
  }

  /** Choose the chapter the next run loads. */
  public setCurrent(chapter: string) {
    if (this.data.current === chapter) return;
    this.data.current = chapter;
    this.persist();
  }

  private persist() {
    if (readOnly) return;
    try {
      localStorage.setItem(KEY, JSON.stringify(this.data));
    } catch {
      /* private browsing: the save lives for this session only */
    }
  }
}

export const saves = new SaveManager();
