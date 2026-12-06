/**
 * The codex: Dr. A. Sol's field notes, unlocked by studying the planet.
 * Learning to fight and learning the story are the same act: each entry
 * says how a thing behaves and, between the lines, what the planet is.
 * Chapter 1's notes only hint; later chapters' entries answer.
 */

export interface CodexEntry {
  id: string;
  category: "STORM-SPAWN" | "THE PLANET" | "EQUIPMENT";
  title: string;
  /** Whose note it is. */
  source: string;
  body: string;
  /** How the player finds it (shown for locked entries). */
  hint: string;
}

export const CODEX: CodexEntry[] = [
  {
    id: "skitter",
    category: "STORM-SPAWN",
    title: "SKITTER",
    source: "DR. A. SOL — SPECIMEN NOTE 3",
    body: "Crystalline, warm to the touch, no organs I can find. It doesn't bite: it presses close and the suit's oxygen simply leaves. When it crouches it is about to jump. Step sideways, not back. They take turns. I don't like that they take turns.",
    hint: "Sonar ping a skitter.",
  },
  {
    id: "spitter",
    category: "STORM-SPAWN",
    title: "SPITTER",
    source: "DR. A. SOL — SPECIMEN NOTE 7",
    body: "Hangs back and spits something hot and corrosive. The throat flares amber a moment before; that is your cue to move. It never stays where it fired from. Renn swears they move like something is telling them where to stand.",
    hint: "Sonar ping a spitter.",
  },
  {
    id: "brute",
    category: "STORM-SPAWN",
    title: "THE SCAR'S GUARDIAN",
    source: "CMDR. E. VASQUEZ — INCIDENT REPORT",
    body: "Bigger, older, slower. It crouches before it slams, and the ground marks where it will land: be outside the ring. I put a full cutter cell into it and it only called for more. They came up behind us.",
    hint: "Sonar ping the guardian in the Scar.",
  },
  {
    id: "shards",
    category: "STORM-SPAWN",
    title: "O₂ SHARDS",
    source: "DR. A. SOL — LAB LOG 12",
    body: "When they shatter they leave shards that hold oxygen. Ours. The same oxygen they took, give or take. Whatever they are, they don't keep what they take. It is as if they only exist to move it somewhere else.",
    hint: "Collect a shard from a fallen storm-spawn.",
  },
  {
    id: "relay",
    category: "THE PLANET",
    title: "MERIDIAN RELAY NODE",
    source: "I. RENN — ENGINEERING NOTE",
    body: "Each node drives a carrier pulse down through the bedrock; the rock carries it further than air ever could. Every time one boots, they come up out of the ground around it. Sol thinks the rock feels the pulse. I think Sol needs sleep.",
    hint: "Sonar ping a relay node.",
  },
  {
    id: "vent",
    category: "THE PLANET",
    title: "GAS VENTS",
    source: "DR. A. SOL — MEDICAL LOG",
    body: "Green ground means a vent. The gas burns through filters in seconds. The vents breathe in time with the storm cycle: out when the wind comes, in when it goes. Walk around them, never through.",
    hint: "Sonar ping a gas vent.",
  },
  {
    id: "cutter",
    category: "EQUIPMENT",
    title: "ARC CUTTER",
    source: "CMDR. E. VASQUEZ — EQUIPMENT NOTE",
    body: "A mining tool, not a weapon, which is why it runs on heat instead of ammunition: fire in bursts and let it vent. Hold the secondary trigger to charge a beam that cuts through everything in line; it costs half the heat budget. The emitter can also dump its charge as a pulse that throws back anything close.",
    hint: "Recover Vasquez's cutter.",
  },
];

export function codexEntry(id: string): CodexEntry | undefined {
  return CODEX.find((e) => e.id === id);
}
