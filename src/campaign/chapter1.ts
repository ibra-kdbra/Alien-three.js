import * as THREE from "three";
import type { Chapter } from "./types";

/**
 * Chapter 1 — Lost Signal.
 *
 * Three years ago the Meridian survey team went dark on this planet. You are
 * Relay Officer Vega: your dropship AURA lost its signal array on descent,
 * and the only way to call home is the Meridian's old relay network. Each
 * node you bring online plays back a piece of what happened to them; the
 * last one tells you why you need to leave. The call goes out, and the
 * answer is not rescue: a MERIDIAN beacon, live, from inside the Scar.
 *
 * Relay order: two long overland legs, then a ~175 m descent into the Scar
 * basin, where a brute guards the last node. Distance escalates, then
 * intensity does.
 */
export const CHAPTER_1: Chapter = {
  id: "lost-signal",
  number: 1,
  title: "LOST SIGNAL",
  tagline: "Bring the MERIDIAN relay network online and call for rescue.",

  world: {
    // A short walk from the pad: close enough to teach navigation safely,
    // far enough that the player has to leave the pad once.
    cacheDir: new THREE.Vector3(0.14, 0.99, 0.04).normalize(),
    dataPads: [
      {
        // Plains, roughly on the Act II route to the first node
        dir: new THREE.Vector3(0.35, 0.62, 0.55).normalize(),
        header: "RENN — FIELD NOTE",
        body: "“The crystals cluster where the ground stays warm. Good landmarks after dark. Count them like streetlights.”",
      },
      {
        // Near a gas vent field
        dir: new THREE.Vector3(-0.52, 0.24, 0.5).normalize(),
        header: "DR. SOL — MEDICAL LOG",
        body: "“The vents burn the lungs even through filters. Yellow crust and steam means walk AROUND, not through. I keep telling Renn this.”",
      },
      {
        // The Scar rim
        dir: new THREE.Vector3(0.66, -0.1, 0.75).normalize(),
        header: "RENN'S LAST WAYPOINT",
        body: "Coordinates only, pointing down into the basin. Scratched underneath, in different handwriting: “He said he heard it breathing.”",
      },
      {
        // The Scar floor
        dir: new THREE.Vector3(0.62, -0.15, 0.77).normalize(),
        header: "VASQUEZ — FINAL ENTRY",
        body: "“The storm passed over us like a tide. The Scar held. If you're standing here reading this, the network is yours now. Make it count.”",
      },
      {
        // Far plains, near the last relay leg
        dir: new THREE.Vector3(-0.55, -0.55, -0.63).normalize(),
        header: "MERIDIAN CREW ROSTER",
        body: "Four names. Three are crossed out, each with a date; one so hard the stylus tore the page. The fourth is Vasquez's own. Beside it, no date, one word: “Walking.”",
      },
    ],
  },

  acts: [
    {
      card: { num: "ACT I", title: "SYSTEMS CHECK", sub: "Five minutes of air. MERIDIAN's cache is close." },
      tone: 0,
      enterDelayMs: 1600, // let the landing settle
      objectives: [
        {
          kind: "reach",
          id: "cache",
          target: { kind: "cache" },
          radius: 5,
          text: "RECOVER THE MERIDIAN SUPPLY CACHE",
          marker: { label: "SUPPLY CACHE", className: "waypoint-cache" },
          onComplete: {
            transmissions: [
              {
                header: "SUPPLY CACHE — MERIDIAN MANIFEST",
                body: "O₂ cells, intact after three years. A note in grease pencil: “Whoever reads this — we staged oxygen at the relay nodes. Trust the network, not the open ground.” — Vasquez",
              },
            ],
            oxygen: 25,
            // Vasquez's arc cutter: the run's power-up lives in the cache
            grantCutter: true,
            logs: [["SUPPLY CACHE RECOVERED — O₂ +25%", "success"]],
          },
        },
      ],
    },
    {
      card: {
        num: "ACT II",
        title: "THE RELAY NETWORK",
        sub: "Each node still holds the crew's last logs.",
      },
      tone: 1,
      enterDelayMs: 2600,
      objectives: [
        {
          kind: "relay",
          id: "relay-1",
          relay: 0,
          wave: { count: 3, spitters: 0 },
          text: "BRING RELAY {n}/{total} ONLINE",
          marker: { label: "RELAY {n}/{total}", className: "waypoint-beacon" },
          onComplete: {
            transmissions: [
              {
                header: "MERIDIAN LOG 114 — CARTOGRAPHER I. RENN",
                body: "“Western ranges mapped. Wind from the west every nineteen hours, never more than four minutes off. Sixty cycles logged. Sol says weather isn't that punctual. I said lungs are. She didn't laugh.”",
              },
            ],
          },
        },
        {
          kind: "relay",
          id: "relay-2",
          relay: 2,
          wave: { count: 5, spitters: 1 },
          text: "BRING RELAY {n}/{total} ONLINE",
          marker: { label: "RELAY {n}/{total}", className: "waypoint-beacon" },
          announce: ["NEXT RELAY MARKED — {n}/{total}", "info"],
          onComplete: {
            transmissions: [
              {
                header: "MERIDIAN LOG 201 — DR. A. SOL",
                body: "“Renn hasn't reported in two cycles. The storms are getting closer together — eleven hours now. We found his rover at the rim of the canyon. Empty. His last waypoint points down, into the Scar.”",
              },
            ],
          },
        },
        {
          kind: "relay",
          id: "relay-3",
          relay: 1, // the Scar floor
          wave: { count: 8, spitters: 2, brute: true },
          text: "BRING RELAY {n}/{total} ONLINE",
          marker: { label: "RELAY {n}/{total}", className: "waypoint-beacon" },
          announce: ["NEXT RELAY MARKED — {n}/{total}", "info"],
          onComplete: {
            transmissions: [
              {
                header: "MERIDIAN LOG 233 — CMDR. E. VASQUEZ",
                body: "“Last node. The wind doesn't cycle any more; it just blows. Sol thought the network was calling them up out of the rock, so I'm shutting it down behind me and sheltering in the Scar. If anyone switches it back on, the sky closes within the hour.”",
              },
            ],
          },
        },
      ],
    },
    {
      card: { num: "ACT III", title: "THE SKY CLOSES", sub: "The call is out. Get inside before the storm." },
      tone: 2,
      enterDelayMs: 3200,
      objectives: [
        {
          kind: "evacuate",
          id: "evac",
          target: { kind: "dropship" },
          // The final relay is ~350 m of surface from the pad: ~50 s walking,
          // ~30 s at a sprint. 125 s leaves room for a fight or two on the
          // way and none for wandering (180 s was 3.6 walks: no chase at all).
          seconds: 125,
          warnings: [90, 60, 30, 10],
          // The storm hunts: pursuers along the evac run. Killing them drops
          // the O₂ that keeps the sprint alive; every other pack brings a
          // spitter so the chase has incoming fire, not just pursuit, and
          // every other pack cuts in ahead from a flank (from behind,
          // skitters slower than a walk could never close).
          pursuit: { firstAfter: 9, every: 22, size: 2, spitterEvery: 2 },
          text: "REACH THE DROPSHIP",
          marker: { label: "DROPSHIP", className: "waypoint-extract" },
          announce: ["STORM FRONT INBOUND — SHELTER IN THE DROPSHIP", "danger"],
          alarm: true,
          failReason: "THE STORM CLOSED IN",
          failLog: ["ATMOSPHERIC COLLAPSE — SUIT INTEGRITY LOST", "danger"],
        },
      ],
    },
  ],

  ending: {
    // AURA cannot lift off through the storm; the hatch seals and the call
    // goes out. What answers is the question Chapter 2 follows.
    launch: false,
    headline: "Your call reached home. Rescue is forty days out. Something else answered first.",
    epitaph: "AURA rides out the storm on the pad. Down in the Scar, a beacon nobody should be alive to run is still transmitting.",
    transmission: {
      header: "INCOMING — MERIDIAN BEACON, LIVE",
      body: "Source: the Scar, below the basin floor. Carrier: MERIDIAN survey band. Last keyed: two minutes ago. AURA: “ASTRA acknowledges. No descent through storm cover without a ground lock; next clear window in forty days. The beacon is not a recording. Repeat: not a recording.”",
      channel: "radio",
    },
    next: "rim-station",
    band: { eyebrow: "MERIDIAN RELAY NETWORK · CALL SENT", title: "HATCH SEALED" },
    title: "SIGNAL SENT",
  },
};
