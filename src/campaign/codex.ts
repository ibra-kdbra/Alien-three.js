/**
 * The codex: Dr. A. Sol's field notes, unlocked by studying the planet.
 * Learning to fight and learning the story are the same act: each entry
 * says how a thing behaves and, between the lines, what the planet is.
 * Chapter 1's notes only hint; later chapters' entries answer.
 */

export interface CodexEntry {
  id: string;
  category: "STORM-SPAWN" | "THE PLANET" | "MERIDIAN" | "EQUIPMENT";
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
    body: "Hangs back and spits something hot and corrosive. The throat flares magenta a moment before: move, or put the cutter into the flare, which cracks it and swallows the shot. It never stays where it fired from. Renn swears they move like something is telling them where to stand.",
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
    id: "stalker",
    category: "STORM-SPAWN",
    title: "STALKER",
    source: "DR. A. SOL — SPECIMEN NOTE 19",
    body: "Comes with the storm and leaves with it. Glass, nearly: when it holds still the eye slides off it. It moves in bursts, and you see the shimmer only then. Before it strikes it clicks, three times. Ping it and it shows. It stood at my window for an hour tonight.",
    hint: "Survive a storm at the rim station, or sonar ping a stalker.",
  },
  {
    id: "burrower",
    category: "STORM-SPAWN",
    title: "BURROWER",
    source: "I. RENN — ECHO",
    body: "It swims in the rock. The only sign is a ripple, like heat over the ground, moving where you are. When it stops under you, the ripple quickens: that is the second you have. Up, it is slow and soft-bellied. Shoot it then.",
    hint: "Meet one on the Scar's floor.",
  },
  {
    id: "mite",
    category: "STORM-SPAWN",
    title: "MITES",
    source: "DR. A. SOL — SPECIMEN NOTE 22",
    body: "Too small to be dangerous one at a time and never one at a time. They come in a hiss and the scanner goes white. A pulse kills them outright. I think they are the planet's way of not being looked at.",
    hint: "Meet a swarm in the Scar.",
  },
  {
    id: "warden",
    category: "STORM-SPAWN",
    title: "THE WARDEN",
    source: "CMDR. E. VASQUEZ — LIVE",
    body: "The antibody, grown to full size, sent when the small ones fail. It marks the ground before every blow. Hurt it and it raises pillars that hold a shield over it: break them, and get off the ground when it shakes it. Hurt it more and it calls the storm down into the Scar and breathes the air out of it; hit it as it breathes in and it chokes. It will grow another.",
    hint: "Survive the Warden.",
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
    id: "immune",
    category: "THE PLANET",
    title: "THE IMMUNE RESPONSE",
    source: "DR. A. SOL — RESEARCH SUMMARY",
    body: "No lineage, no young, no waste. They grow out of the crust wherever it is disturbed and sink back when the disturbance stops. Onset tracks the generator, the relays, the crew's footsteps. In a patient it would be inflammation. MERIDIAN was the splinter.",
    hint: "Open Dr. Sol's lab at the rim station.",
  },
  {
    id: "wound",
    category: "THE PLANET",
    title: "THE OPEN FLOOR",
    source: "AURA — SURVEY",
    body: "The Scar's floor has opened into a sinkhole thirty metres deep since the network came back on. Old basalt ledges step down its wall, and someone has been down them before. The rock at the bottom is warm, and it moves.",
    hint: "Reach the opening in the Scar.",
  },
  {
    id: "echoes",
    category: "THE PLANET",
    title: "CRYSTAL ECHOES",
    source: "DR. A. SOL — LAB LOG 31",
    body: "The crystal keeps what it touches: heat, motion, a voice. Pinged with sonar, a memory crystal plays it back where it happened, as light. Renn left echoes all the way down. I think he meant to.",
    hint: "Sonar a memory crystal.",
  },
  {
    id: "renn",
    category: "MERIDIAN",
    title: "I. RENN",
    source: "MERIDIAN CREW FILE",
    body: "Cartographer. First to hear the breathing. Walked into the Scar to find its source and found it. He is standing in a column of crystal on the sinkhole floor, and the crystal is still warm.",
    hint: "Find Renn.",
  },
  {
    id: "heart",
    category: "THE PLANET",
    title: "THE BREATHING HEART",
    source: "CMDR. E. VASQUEZ — LIVE",
    body: "The vent where the storms begin. It breathes: a long lull, then a gust that goes out across the plains and comes back as weather. In the lee of heavy rock the wind can't find you. At the bottom, in the eye, it is almost quiet.",
    hint: "Go down into the Heart.",
  },
  {
    id: "truth",
    category: "THE PLANET",
    title: "WHAT THE NETWORK COSTS",
    source: "CMDR. E. VASQUEZ — LIVE",
    body: "The relays sing into the rock, and the planet hears every song as a wound. A small one wakes it a little. A full broadcast, loud enough to call a ship down today, wakes all of it at once: one storm over the whole sky. Silence lets it sleep, and leaves you waiting for a ship that has to find you by looking.",
    hint: "Find Vasquez.",
  },
  {
    id: "vent",
    category: "THE PLANET",
    title: "GAS VENTS",
    source: "DR. A. SOL — MEDICAL LOG",
    body: "Crusted yellow ground and a plume mean a vent. The gas burns through filters in seconds. The vents breathe in time with the storm cycle: out when the wind comes, in when it goes. Walk around them, never through.",
    hint: "Sonar ping a gas vent.",
  },
  {
    id: "lander",
    category: "MERIDIAN",
    title: "THE FOURTH NAME",
    source: "LANDER BLACK BOX",
    body: "MERIDIAN's pilot, J. Hale, came down on the ridge in the first big storm. The black box records the crash, a joke about the stairs, and then nine hours of wind. Vasquez had ordered Hale to stay with the lander.",
    hint: "Find the crashed lander.",
  },
  {
    id: "station",
    category: "MERIDIAN",
    title: "THE RIM STATION",
    source: "I. RENN — SURVEY NOTE",
    body: "Forward base on a basalt shelf above the Scar: the only rock for kilometres that grows no crystal, so the only place the ground stays quiet. Generator, scrubbers, Sol's lab. The stairs were the first thing the storm took.",
    hint: "Reach the rim station.",
  },
  {
    id: "tether",
    category: "EQUIPMENT",
    title: "TETHER RIG",
    source: "CMDR. E. VASQUEZ — EQUIPMENT NOTE",
    body: "A survey grapple: fire it at rock or steel and it reels you in, then lets go over the lip. Fire it at a storm-spawn and it reels the thing to you instead, which Renn found out by accident and then did on purpose. The big ones are too heavy.",
    hint: "Search the crashed lander.",
  },
  {
    id: "vasquez",
    category: "MERIDIAN",
    title: "CMDR. E. VASQUEZ",
    source: "MERIDIAN CREW FILE",
    body: "Commander. Walked into the Scar after her crew and kept walking, three years. The crystal grew into her suit and breathes for her now; she cannot leave the Heart, and she does not ask to. She will not make the last decision for you.",
    hint: "Find Vasquez at the bottom of the Heart.",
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
