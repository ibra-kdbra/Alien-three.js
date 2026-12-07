# ASTRA — Campaign Design

ASTRA grows from a single 20-minute mission into a chaptered story campaign on
one planet. This document is the plan: the story, the chapters, combat and
creatures, and the engineering that carries them. Everything here builds on
the game as it is: the current mission becomes Chapter 1.

## Pillars

1. **The planet is the antagonist, and the mystery.** Every system (storms,
   creatures, terrain, oxygen) is something the planet is doing.
2. **Oxygen is everything.** Health, stamina and currency in one bar. Combat
   drains it and rewards it; exploring costs it and finds it.
3. **Story you walk through.** Logs, transmissions and places tell the story;
   no cutscene takes control away for long.
4. **Readable danger.** Every attack has a tell. Death is the player's mistake,
   never the game's.

---

## Story

### The premise (unchanged)

Relay Officer **Vega** lands the dropship **AURA** on a planet where the survey
team **MERIDIAN** went dark three years ago. AURA's signal array burns up on
descent. The only way home is MERIDIAN's old relay network.

### The truth the campaign reveals

The planet is alive. Not an animal on a planet: the planet itself, a slow
lithic organism whose crust is its body.

- **The storms are its breathing.** The 19-hour wind cycle Renn recorded is
  respiration. It speeds up when the planet is disturbed.
- **The creatures are its immune response.** Storm-spawn crystallise out of
  the crust to deal with irritants. This is why they rise **every time a relay
  boots**: the relays pulse a signal through the rock, and the planet feels it
  as a wound. (This is already how the game plays; the story explains it.)
- **The Scar is a scar.** An old wound where something once struck the planet.
  The rock there is dead, which is why the storm can't reach inside it and why
  Vasquez's crew sheltered there.
- **The crystals are memory.** The planet absorbs what it kills. Renn's voice,
  Sol's notes, pieces of the crew survive as echoes in crystal that the scanner
  can read.

### The MERIDIAN crew

| | Role | Fate |
|---|---|---|
| **I. Renn** | Cartographer | First to hear the breathing. Walked into the Scar to find its source. Found fused into a crystal column in Chapter 3; his echo guides you down. |
| **Dr. A. Sol** | Medic, xenobiologist | Worked out the immune response and tried to stop the relays. Her research is the spine of Chapter 2. |
| **Cmdr. E. Vasquez** | Commander | Alive. The roster's "走 — walking" is literal: she has been walking the deep Scar for three years, kept alive by the planet, half part of it. The campaign's final voice. |
| **The fourth name** | Pilot (crossed out) | Died in the first storm. Their crashed lander is a Chapter 2 landmark. |

### The question the ending asks

The relay network can call rescue, but every pulse wakes the planet further. In
the final chapter Vega learns that a full broadcast strong enough to reach home
will push the planet into a planet-wide storm that kills everything on it,
including Vasquez. The player chooses:

- **Broadcast**: go home. The planet burns behind you. Vasquez's last
  transmission ends mid-sentence.
- **Silence**: shut the network down and stay. The storms calm. Vega and
  Vasquez wait out a forty-day rescue window with the planet asleep.

Both endings are complete; neither is the "bad" one.

---

## Chapters

Each chapter is one region of the planet, one new mechanic and one story
answer. Roughly 25–40 minutes each.

### Chapter 1 — Lost Signal (the current game, deepened)

*Region: the landing plains and the first relays.*
Acts I–III as they are now: supply cache, three relays, storm evacuation. The
change is the ending. AURA's call goes out, and the reply that comes back is
not rescue: it is a MERIDIAN beacon, live, transmitting from deep inside the
Scar. Rescue is forty days out. AURA cannot lift off through the storm.
**Answers:** what happened to the crew's comms. **Asks:** who is transmitting.

### Chapter 2 — The Rim Station

*Region: MERIDIAN's forward base on the Scar rim.*
Restore the base: power, air, the lab. Dr. Sol's research reveals the immune
response, and the base becomes Vega's safe hub between chapters.
**New mechanic:** the **tether**, a grapple for the rim's cliffs and a tool in
combat (pull a spitter off its perch).
**New creature:** the **stalker**, which hunts only in the storm and is
invisible until it moves.
**Answers:** what the creatures are. **Asks:** why Sol stopped writing.

### Chapter 3 — Into the Scar

*Region: the Scar's depths, below the dead rock.*
A vertical descent through caves and crystal forests. Renn's echo, read
through the scanner, guides the way down. Renn himself is found fused into a
crystal column.
**New mechanic:** **crystal echoes**, where scanning memory crystals replays
the crew's last days in place, as ghosts.
**New creature:** the **burrower**, which strikes from below. A ground ripple
is its tell.
**Boss:** the **Warden**, the planet's antibody grown to full size, in three
phases.
**Answers:** what the planet is. **Asks:** who is still alive down here.

### Chapter 4 — The Breathing Heart

*Region: the planet's core vent, where the storms begin.*
Vasquez, alive and changed. The full truth, the final choice and two endings.
**New mechanic:** the storm as terrain, where the wind pushes you and hides
creatures, and its cycle becomes the clock you plan around.
**Answers:** everything. **Asks:** what you're willing to cost a living world.

---

## Combat and creatures

### Today

Skitters (melee rush with a lunge tell), spitters (ranged bolts with a
wind-up), one brute (AoE slam, calls reinforcements), the arc cutter
(hitscan, heat). Kills drop O₂ shards. All creatures are surface-locked and
driven analytically, with no physics bodies, so waves stay cheap.

### Creature AI

Today each creature runs its own state machine against the player alone. Next:

- **Perception.** Creatures hear (sprinting, firing, jetpack) and see (line of
  sight, a cone, worse in storms). An unaware creature wanders; it does not
  beeline across the map.
- **A shared wave director.** A per-wave coordinator assigns roles: skitters
  surround and take turns lunging (at most two attacking at once, so a crowd
  stays readable); spitters hold range, relocate after firing and keep line
  of sight; reinforcements arrive from the direction the player isn't facing.
- **Morale and retreat.** Hurt creatures fall back to regroup; a wave that
  loses half its number pulls back and re-engages.

### New creatures

| Creature | Role | Tell |
|---|---|---|
| **Stalker** (Ch. 2) | Storm ambusher; invisible while still | Shimmer when it moves; a click before it strikes |
| **Burrower** (Ch. 3) | Strikes from below; forces movement | Ground ripple and dust a second before |
| **Mites** (Ch. 3) | Swarm that blinds the scanner | Hiss; scatter from a pulse |
| **Warden** (Ch. 3 boss) | Three phases: slam arena, crystal pillars, storm phase | Each attack has a sound and a ground marker |

### Weapons and tools

- **Arc cutter**: adds a held charge shot that pierces, with heat as its cost.
- **Pulse**: a short-range shockwave that stuns and scatters (mites,
  surrounded situations), with a cooldown.
- **Tether** (Ch. 2): traversal and pull.
- **Scanner codex**: scanning a creature, crystal or landmark fills a codex
  entry. The creature entries are Dr. Sol's notes, so learning to fight and
  learning the story are the same act.

---

## Engineering

The current code is ECS-driven with a fixed 60 Hz simulation, and the mission
director is hand-written for the three acts. A campaign needs:

1. **Data-driven missions.** Chapters as data: a list of objectives (reach,
   activate, survive, defend, collect, scan) with triggers, waypoints, spawns
   and transmissions. The director runs whatever chapter it is given.
   Chapter 1 is ported to it first, with no change in play, and the existing
   headless tests prove it.
2. **Transmissions and dialogue.** A queue of radio lines with speaker,
   portrait and timing that never blocks control; the current logs become
   entries in it.
3. **Saves and chapter select.** Progress, upgrades and the codex in
   `localStorage`, versioned. A chapter-select screen once a chapter is done.
4. **Regions.** Each chapter loads its region's terrain features, landmarks,
   hazards and lighting from data on the same seeded planet.
5. **Tests per chapter.** The headless harness already walks Chapter 1's win
   and death paths; every new chapter gets the same.

## Milestones

| | Milestone | Done when |
|---|---|---|
| **M1** ✅ | Foundation: mission data, transmissions, saves, Chapter 1 ported, test timings fixed for slow machines | Chapter 1 plays exactly as before on the new system; CI green |
| **M2** ✅ | Combat: perception, wave director, retreat, charge shot, pulse, codex | Fights feel coordinated and readable; tests cover the new behaviours |
| **M3** ✅ | Chapter 1's new ending, Chapter 2 with the stalker and tether | Chapters 1–2 playable end to end |
| **M4** ✅ | Chapter 3, the burrower, mites and the Warden | Chapters 1–3 playable |
| **M5** ✅ | Chapter 4 and both endings | The campaign is complete |
