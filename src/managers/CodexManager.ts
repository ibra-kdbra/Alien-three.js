import { events } from "../utils/EventBus";
import { saves } from "./SaveManager";
import { audioManager } from "./AudioManager";
import { codexEntry } from "../campaign/codex";

/**
 * Unlocks codex entries as the player studies the planet: a sonar ping that
 * reaches a creature, a relay or a vent; the first shard picked up; story
 * beats. Entries are saved, and read in the pause menu's journal.
 */
class CodexManager {
  private toldWhere = false;

  constructor() {
    events.on("scanner:found", (kind) => this.unlock(kind));
    events.on("shard:collected", () => this.unlock("shards"));
    events.on("codex:unlock", (id) => this.unlock(id));
  }

  public unlock(id: string) {
    const entry = codexEntry(id);
    if (!entry || !saves.addCodex(id)) return;
    // Short, in the feed's own voice; where to read it is said the first time only
    const first = !this.toldWhere;
    this.toldWhere = true;
    events.emit("log:message", `FIELD NOTE · ${entry.title}${first ? " — IN THE JOURNAL (PAUSE)" : ""}`, "success");
    audioManager.playUIClick();
  }
}

export const codexManager = new CodexManager();
