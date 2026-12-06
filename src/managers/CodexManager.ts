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
  constructor() {
    events.on("scanner:found", (kind) => this.unlock(kind));
    events.on("shard:collected", () => this.unlock("shards"));
    events.on("codex:unlock", (id) => this.unlock(id));
  }

  public unlock(id: string) {
    const entry = codexEntry(id);
    if (!entry || !saves.addCodex(id)) return;
    events.emit("log:message", `CODEX UPDATED: ${entry.title} · read it in the journal`, "success");
    audioManager.playUIClick();
  }
}

export const codexManager = new CodexManager();
