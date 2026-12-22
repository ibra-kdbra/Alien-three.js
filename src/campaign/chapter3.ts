import * as THREE from "three";
import type { Chapter } from "./types";

/**
 * Chapter 3 — Into the Scar.
 *
 * The Scar floor has fallen in. MERIDIAN's beacon is transmitting from the
 * bottom of the sinkhole, and Renn went down it first: his echoes, kept in
 * the memory crystals, show the way down ledge by ledge. At the bottom,
 * in a forest of crystal, is Renn himself, fused into a column, and
 * Vasquez's beacon, set up by someone who walked away from it. Then the
 * planet sends its antibody grown to full size: the Warden.
 *
 * Answers: what the planet is. Asks: who is still alive down here.
 */
const STATION = new THREE.Vector3(0.623, 0.119, 0.773).normalize();
const PIT = new THREE.Vector3(0.6686, -0.0955, 0.7374).normalize();

/** [east, north] metres from the pit's centre at a bearing (degrees). */
const at = (r: number, bearing: number): [number, number] => [
  r * Math.cos((bearing * Math.PI) / 180),
  r * Math.sin((bearing * Math.PI) / 180),
];

export const CHAPTER_3: Chapter = {
  id: "into-the-scar",
  number: 3,
  title: "INTO THE SCAR",
  tagline: "Follow Renn's echoes down the open floor of the Scar to MERIDIAN's beacon.",

  world: {
    relaysOnline: true,
    pit: { dir: PIT, top: 20, floor: 11, depth: 32 },
    start: "station",
    restored: ["generator", "scrubbers", "lab"],
    refuge: "station",
    sites: [
      // The rim station, as Chapter 2 left it
      { id: "station", kind: "shelf", dir: STATION },
      { id: "generator", kind: "console", dir: STATION, on: "station", offset: [-4.5, 3.2], label: "GENERATOR" },
      { id: "scrubbers", kind: "console", dir: STATION, on: "station", offset: [4.5, 3.2], label: "SCRUBBERS" },
      { id: "lab", kind: "console", dir: STATION, on: "station", offset: [-1.5, -5.3], label: "LAB" },
      // The way down: the rim, two ledges, the floor (the station is at bearing 105°)
      { id: "echo-1", kind: "echo", dir: PIT, offset: at(25.5, 105) }, // back from the crumbling edge
      { id: "ledge-1", kind: "ledge", dir: PIT, offset: at(15.5, 105), depth: 10 },
      { id: "echo-2", kind: "echo", dir: PIT, on: "ledge-1" },
      { id: "ledge-2", kind: "ledge", dir: PIT, offset: at(13.5, 150), depth: 21 },
      { id: "echo-3", kind: "echo", dir: PIT, on: "ledge-2" },
      { id: "floor", kind: "forest", dir: PIT, count: 36, radius: 10 },
      { id: "renn", kind: "echo", dir: PIT, offset: at(7.5, 265), fused: true },
      { id: "beacon", kind: "beacon", dir: PIT, offset: at(4, 30) },
    ],
    dataPads: [
      {
        // On the Scar floor, short of the sinkhole
        dir: new THREE.Vector3(0.645, -0.05, 0.762).normalize(),
        header: "DR. SOL — FIELD NOTE",
        body: "“The floor here rings when you walk on it. Hollow. Renn says the Scar isn't a crater, it's a scar: something healed over. I say healed things can open.”",
      },
    ],
  },

  acts: [
    {
      card: { num: "ACT I", title: "THE OPEN FLOOR", sub: "The Scar has fallen in. The beacon is below." },
      tone: 1,
      enterDelayMs: 1600,
      objectives: [
        {
          kind: "reach",
          id: "rim",
          target: { kind: "site", id: "echo-1" },
          radius: 6,
          text: "REACH THE OPENING",
          marker: { label: "THE OPENING", className: "waypoint-beacon" },
          onComplete: {
            transmissions: [
              {
                header: "AURA — SURVEY",
                body: "“Vega, the floor's opened up since you crossed it: a sinkhole, thirty metres, old basalt ledges down the wall. MERIDIAN's beacon is at the bottom, and Sol's door log says that's where she went. Falls past fifteen metres will crack the suit: brake with the jetpack.”",
                channel: "radio",
              },
            ],
            codex: ["wound"],
          },
        },
        {
          kind: "echo",
          id: "echo-1",
          target: { kind: "site", id: "echo-1" },
          radius: 14,
          ghostTo: "ledge-1",
          text: "PING THE CRYSTAL AT THE EDGE",
          marker: { label: "CRYSTAL", className: "waypoint-cache" },
          announce: ["A CRYSTAL IS GLOWING AT THE EDGE — PING IT ({scanner})", "info"],
          onComplete: {
            transmissions: [
              {
                header: "RENN — ECHO",
                body: "“Third day out from the station. The floor opened again this morning. Ledges going down, old basalt, spaced like stairs. And the air moves, Sol: down into the hole for a slow count of twenty, then back up. I'm following it.”",
              },
            ],
            codex: ["echoes"],
          },
        },
        {
          kind: "reach",
          id: "ledge-1",
          target: { kind: "site", id: "ledge-1" },
          radius: 3.5,
          text: "DROP TO THE FIRST LEDGE",
          marker: { label: "LEDGE", className: "waypoint-beacon" },
        },
        {
          kind: "echo",
          id: "echo-2",
          target: { kind: "site", id: "echo-2" },
          radius: 14,
          ghostTo: "ledge-2",
          text: "PING THE CRYSTAL ON THE LEDGE",
          marker: { label: "CRYSTAL", className: "waypoint-cache" },
          onComplete: {
            transmissions: [
              {
                header: "RENN — ECHO",
                body: "“The crystal down here records. I touched one and heard myself from this morning, word for word. It's been taking notes on me. Sol would want a sample. I'm leaving it a few things worth keeping.”",
              },
            ],
          },
        },
        {
          kind: "reach",
          id: "ledge-2",
          target: { kind: "site", id: "ledge-2" },
          radius: 3.5,
          text: "CROSS TO THE LOWER LEDGE",
          marker: { label: "LEDGE", className: "waypoint-beacon" },
          announce: ["TOO FAR TO JUMP — JETPACK ACROSS OR TETHER ({action})", "info"],
        },
        {
          kind: "echo",
          id: "echo-3",
          target: { kind: "site", id: "echo-3" },
          radius: 14,
          ghostTo: "renn",
          text: "PING THE LAST CRYSTAL",
          marker: { label: "CRYSTAL", className: "waypoint-cache" },
          onComplete: {
            transmissions: [
              {
                header: "RENN — ECHO",
                body: "“Halfway down I stopped hearing the wind and started hearing the floor. Something big is moving under it, Sol. Every time I stop, it stops.”",
              },
            ],
          },
        },
      ],
    },
    {
      card: { num: "ACT II", title: "THE CRYSTAL FOREST", sub: "He came this far." },
      tone: 1,
      enterDelayMs: 2600,
      objectives: [
        {
          kind: "reach",
          id: "forest",
          target: { kind: "site", id: "renn" },
          radius: 5,
          text: "FIND RENN",
          marker: { label: "RENN", className: "waypoint-cache" },
          ambush: { burrowers: 1, mites: 6 },
          announce: ["THE FLOOR IS MOVING", "danger"],
        },
        {
          kind: "echo",
          id: "renn",
          target: { kind: "site", id: "renn" },
          radius: 14,
          text: "PING RENN'S COLUMN",
          marker: { label: "RENN", className: "waypoint-cache" },
          onComplete: {
            transmissions: [
              {
                header: "I. RENN — LAST ECHO",
                body: "“Last survey note. The breath doesn't start here: the wind goes into the ground at a vent upwind of the rim. The Scar is only where it was hurt once. The crystal's up to my chest and it doesn't hurt. Sol, you told me not to come down. Don't you come down.”",
              },
              {
                header: "DR. A. SOL — ECHO",
                body: "“Found him. Chest-deep, warm, still talking to the crystal. I'm staying with him. Whoever woke the station: the beacon isn't ours. Don't answer it.”",
              },
            ],
            codex: ["renn"],
          },
        },
        {
          kind: "reach",
          id: "beacon",
          target: { kind: "site", id: "beacon" },
          radius: 4,
          text: "REACH THE MERIDIAN BEACON",
          marker: { label: "BEACON", className: "waypoint-extract" },
          onComplete: {
            transmissions: [
              {
                header: "AURA — SURVEY",
                body: "“It's a suit beacon, Vega, on a stand, slaved to a radio somewhere else. Someone's keying it from a long way off. Two names scratched in the casing: Renn. Sol. And boot prints going away from it, glazed with crystal, up out of the Scar into the wind.”",
                channel: "radio",
              },
            ],
          },
        },
      ],
    },
    {
      card: { num: "ACT III", title: "THE WARDEN", sub: "The planet sends its antibody." },
      tone: 2,
      enterDelayMs: 2400,
      objectives: [
        {
          kind: "boss",
          id: "warden",
          boss: "warden",
          target: { kind: "site", id: "floor" },
          text: "BRING DOWN THE WARDEN",
          marker: { label: "THE WARDEN", className: "waypoint-extract" },
          announce: ["THE FLOOR IS RISING — SOMETHING HUGE", "danger"],
          alarm: true,
          lines: {
            quake: {
              header: "AURA",
              body: "“It's drawing on those pillars and driving shock through the floor. When the ground lights up around it, be off the ground.”",
              channel: "radio",
            },
            inhale: {
              header: "AURA",
              body: "“It's pulling the air out of the pit, and yours with it. Break its breath: the pulse, or a charged shot, while it draws.”",
              channel: "radio",
            },
          },
          onComplete: {
            codex: ["warden"],
            logs: [["THE WARDEN SHATTERS — THE FLOOR GOES STILL", "success"]],
          },
        },
      ],
    },
  ],

  ending: {
    launch: false,
    next: "the-breathing-heart",
    title: "THE WARDEN FALLS",
    band: { eyebrow: "THE SCAR · THIRTY METRES DOWN", title: "WARDEN DOWN" },
    headline: "The Warden is down. Renn and Sol stay with the crystal. Vasquez went on, into the wind.",
    epitaph: "On the sinkhole floor, crystal is already closing over the place where the Warden fell.",
    transmission: {
      header: "CMDR. E. VASQUEZ",
      body: "“That was its Warden. It'll grow another; it always does. Your ship says your name a lot, Vega. I'm not down there. I'm where the wind starts. Follow it, and send nothing on that network until we've talked.”",
      channel: "radio",
    },
  },
};
