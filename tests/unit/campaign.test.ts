import { describe, expect, it } from "vitest";
import { CHAPTER_1 } from "../../src/campaign/chapter1";
import { CHAPTER_2 } from "../../src/campaign/chapter2";
import { CHAPTER_3 } from "../../src/campaign/chapter3";
import { CHAPTER_4 } from "../../src/campaign/chapter4";
import { CODEX } from "../../src/campaign/codex";
import { carriedTools } from "../../src/campaign";
import type { Chapter, Objective, Outcome } from "../../src/campaign/types";

/**
 * The campaign is data, and the director trusts it: an objective pointing
 * at a site that doesn't exist, or a codex id that isn't in the codex,
 * would only show up as a broken chapter in play. These read every
 * chapter the way the director will.
 */

const CHAPTERS: Chapter[] = [CHAPTER_1, CHAPTER_2, CHAPTER_3, CHAPTER_4];
const RELAYS = 3;
const codexIds = new Set(CODEX.map((c) => c.id));

const objectives = (ch: Chapter): Objective[] => ch.acts.flatMap((a) => a.objectives);
const outcomes = (ch: Chapter): Outcome[] => objectives(ch).flatMap((o) => (o.onComplete ? [o.onComplete] : []));
const siteIds = (ch: Chapter) => new Set((ch.world.sites ?? []).map((s) => s.id));

describe.each(CHAPTERS.map((ch) => [ch.id, ch] as const))("chapter %s", (_id, ch) => {
  it("has acts, each with objectives and a title card", () => {
    expect(ch.acts.length).toBeGreaterThan(0);
    for (const act of ch.acts) {
      expect(act.objectives.length).toBeGreaterThan(0);
      expect(act.card.title.trim()).not.toBe("");
      expect(act.card.num.trim()).not.toBe("");
    }
  });

  it("gives every objective its own id (saves and checkpoints use them)", () => {
    const ids = objectives(ch).map((o) => o.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("points every objective at something that exists", () => {
    const sites = siteIds(ch);
    for (const o of objectives(ch)) {
      if (o.kind === "relay") {
        expect(o.relay, `${o.id}: relay index`).toBeGreaterThanOrEqual(0);
        expect(o.relay, `${o.id}: relay index`).toBeLessThan(RELAYS);
        continue;
      }
      const t = o.target;
      if (t.kind === "site") expect(sites.has(t.id), `${o.id} → site "${t.id}"`).toBe(true);
      if (t.kind === "relay") expect(t.index).toBeLessThan(RELAYS);
      if (t.kind === "cache") expect(ch.world.cacheDir, `${o.id} → the cache`).toBeDefined();
    }
  });

  it("unlocks only codex entries the codex has", () => {
    for (const out of outcomes(ch)) for (const id of out.codex ?? []) expect(codexIds.has(id), `codex "${id}"`).toBe(true);
  });

  it("names only real sites as refuges, the start and the restored", () => {
    const sites = siteIds(ch);
    const named = [
      ch.world.refuge,
      ch.world.start,
      ...(ch.world.restored ?? []),
      ...outcomes(ch).map((o) => o.refuge),
    ].filter((x): x is string => !!x);
    for (const id of named) expect(sites.has(id), `site "${id}"`).toBe(true);
  });

  it("stands consoles and echoes on decks that exist (a shelf, a ledge, the pit's floor)", () => {
    const sites = ch.world.sites ?? [];
    const decks = new Set(sites.filter((x) => x.kind === "shelf" || x.kind === "ledge").map((x) => x.id));
    if (ch.world.pit) decks.add("pit-floor");
    for (const s of sites.filter((x) => x.on)) expect(decks.has(s.on!), `${s.id} on "${s.on}"`).toBe(true);
  });

  it("gives every choice option its own ending, when the chapter branches", () => {
    for (const o of objectives(ch)) {
      if (o.kind !== "choice") continue;
      expect(o.options.length).toBeGreaterThanOrEqual(2);
      for (const opt of o.options) expect(ch.endings?.[opt.id], `ending for "${opt.id}"`).toBeDefined();
    }
  });

  it("keeps a timed objective's warnings inside its countdown", () => {
    for (const o of objectives(ch)) {
      if (o.kind !== "evacuate") continue;
      for (const w of o.warnings) {
        expect(w).toBeGreaterThan(0);
        expect(w).toBeLessThan(o.seconds);
      }
    }
  });

  it("fills only the {n} and {total} placeholders", () => {
    for (const o of objectives(ch)) {
      const left = (o.text + o.marker.label).replace(/\{n\}|\{total\}/g, "");
      expect(left, o.id).not.toMatch(/\{[^}]*\}/);
    }
  });
});

describe("the campaign", () => {
  it("numbers its chapters 1 to 4 with distinct ids", () => {
    expect(CHAPTERS.map((c) => c.number)).toEqual([1, 2, 3, 4]);
    expect(new Set(CHAPTERS.map((c) => c.id)).size).toBe(4);
  });

  it("leads each chapter's ending to a chapter that exists", () => {
    const ids = new Set(CHAPTERS.map((c) => c.id));
    for (const ch of CHAPTERS) if (ch.ending.next) expect(ids.has(ch.ending.next), `${ch.id} → ${ch.ending.next}`).toBe(true);
  });

  it("has a codex with unique ids, each with words in it", () => {
    expect(codexIds.size).toBe(CODEX.length);
    for (const c of CODEX) expect(c.body.trim().length, c.id).toBeGreaterThan(40);
  });
});

describe("the tools a chapter starts with", () => {
  it("are what the chapters before it handed over", () => {
    expect(carriedTools(CHAPTER_1)).toEqual({ cutter: false, tether: false });
    expect(carriedTools(CHAPTER_2)).toEqual({ cutter: true, tether: false });
    expect(carriedTools(CHAPTER_3)).toEqual({ cutter: true, tether: true });
    expect(carriedTools(CHAPTER_4)).toEqual({ cutter: true, tether: true });
  });
});
