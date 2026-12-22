import * as THREE from "three";
import type { Chapter } from "./types";

/**
 * Chapter 2 — The Rim Station.
 *
 * The storm has passed over AURA. Rescue is forty days out, and a MERIDIAN
 * beacon is transmitting from inside the Scar. Vega walks to the team's
 * forward base on the Scar's rim: past the fourth crew member's lander,
 * where the tether is, and up the basalt shelf the station stands on.
 * Restoring power, air and Dr. Sol's lab makes the station a home, and the
 * lab says what the storm-spawn are. Then the storm comes back, and with it
 * something that hunts only in the storm.
 *
 * Answers: what the creatures are. Asks: why Sol stopped writing.
 */
const LANDER = new THREE.Vector3(0.517, 0.737, 0.436).normalize();
const STATION = new THREE.Vector3(0.623, 0.119, 0.773).normalize();
const POLE = new THREE.Vector3(0, 1, 0);
/** A point a fraction of the way along the surface from `a` to `b`, nudged sideways (metres). */
function along(a: THREE.Vector3, b: THREE.Vector3, f: number, side = 0): THREE.Vector3 {
  const p = a.clone().lerp(b, f).normalize();
  const sideDir = new THREE.Vector3().crossVectors(p, b.clone().sub(a)).normalize();
  return p.addScaledVector(sideDir, side / 200).normalize();
}

export const CHAPTER_2: Chapter = {
  id: "rim-station",
  number: 2,
  title: "THE RIM STATION",
  tagline: "Reach MERIDIAN's forward base on the Scar rim and bring it back to life.",

  world: {
    relaysOnline: true,
    sites: [
      { id: "lander", kind: "lander", dir: LANDER },
      // MERIDIAN's trail: their markers from the pad to the lander and on
      // toward the rim (the act is called the trail; it had none). Each
      // stands where it can be seen from the one before, found by casting
      // sight lines over the terrain: one over the rise past the pad, then
      // two over the crests beyond the lander, until the shelf is in view.
      { id: "trail-1", kind: "beacon", dir: along(POLE, LANDER, 0.24, 8) },
      { id: "trail-2", kind: "beacon", dir: along(LANDER, STATION, 0.1, 0) },
      { id: "trail-3", kind: "beacon", dir: along(LANDER, STATION, 0.44, -8) },
      { id: "station", kind: "shelf", dir: STATION },
      { id: "generator", kind: "console", dir: STATION, on: "station", offset: [-4.5, 3.2], label: "GENERATOR" },
      { id: "scrubbers", kind: "console", dir: STATION, on: "station", offset: [4.5, 3.2], label: "SCRUBBERS" },
      { id: "lab", kind: "console", dir: STATION, on: "station", offset: [-1.5, -5.3], label: "LAB" },
    ],
    dataPads: [
      {
        // On the way to the lander
        dir: new THREE.Vector3(0.28, 0.9, 0.24).normalize(),
        header: "RENN — FIELD NOTE",
        body: "“Paced the storm line today. It doesn't advance like weather. It inhales: the dust runs toward the Scar for an hour before the wind turns.”",
      },
      {
        // Between the lander and the rim
        dir: new THREE.Vector3(0.6, 0.45, 0.66).normalize(),
        header: "VASQUEZ — DUTY ROSTER",
        body: "“Rim station: Sol, Renn, me. Pilot stays with the lander until the ridge is surveyed.” Signed E. Vasquez. The word “stays” has been scored through so many times the screen has cracked.",
      },
      {
        // At the foot of the shelf, among the broken columns on the lander
        // side, 19.5 m out from the station (it used to sit 10 m out,
        // inside the column field, where nobody could reach it)
        dir: new THREE.Vector3(0.6277, 0.2133, 0.7487).normalize(),
        header: "DR. SOL — NOTE ON THE COLUMNS",
        body: "“The shelf is basalt, the only rock here that doesn't grow crystal. Renn calls it a callus. I'd rather sleep on a callus than anywhere the ground is listening.”",
      },
    ],
  },

  acts: [
    {
      card: { num: "ACT I", title: "THE FOURTH NAME", sub: "Nine days of cabin air. MERIDIAN's station had more." },
      tone: 0,
      enterDelayMs: 1600,
      objectives: [
        {
          kind: "reach",
          id: "lander",
          target: { kind: "site", id: "lander" },
          radius: 5,
          text: "FIND THE CRASHED LANDER",
          marker: { label: "LANDER", className: "waypoint-cache" },
          onStart: [
            {
              header: "AURA — CABIN STATUS",
              body: "“Cabin air: nine days, Vega. Rescue: forty. MERIDIAN's rim station ran its own scrubbers; it stands on the shelf past their pilot's lander, and the lander's black box is still pinging. Recommend you start there.”",
              channel: "radio",
            },
          ],
          onComplete: {
            transmissions: [
              {
                header: "LANDER BLACK BOX — PILOT J. HALE",
                body: "“Storm caught me on the ridge run. I'm down, I'm fine, the hull isn't. Vasquez, if you come for the tether rig it's in the cargo bay, it'll get you up the shelf faster than the stairs ever did. The stairs are gone, by the way. Something took them.” The recording runs on: nine hours of wind, and no more voice.",
              },
            ],
            grantTether: true,
            codex: ["lander", "tether"],
            logs: [["TETHER RIG RECOVERED", "success"]],
          },
        },
        {
          kind: "reach",
          id: "station",
          target: { kind: "site", id: "station" },
          radius: 10, // anywhere on the deck
          text: "CLIMB TO THE RIM STATION",
          marker: { label: "RIM STATION", className: "waypoint-beacon" },
          announce: ["THE STATION IS ON THE SHELF — TETHER UP", "info"],
          onComplete: {
            transmissions: [
              {
                header: "RIM STATION — AUTOMATED GREETING",
                body: "“Welcome back, MERIDIAN. Station dormant: 1,114 days. Power: offline. Life support: offline. Laboratory: sealed by Dr. A. Sol. Lab airlock: fault.”",
              },
            ],
            oxygen: 20,
            codex: ["station"],
          },
        },
      ],
    },
    {
      card: { num: "ACT II", title: "RESTORE THE BASE", sub: "Power. Air. Then Sol's lab." },
      tone: 1,
      enterDelayMs: 2600,
      objectives: [
        {
          kind: "activate",
          id: "generator",
          target: { kind: "site", id: "generator" },
          radius: 3,
          seconds: 10,
          wave: { count: 4, spitters: 1 },
          bootLabel: "GENERATOR SPINNING UP",
          text: "RESTART THE GENERATOR",
          marker: { label: "GENERATOR", className: "waypoint-beacon" },
          onComplete: {
            transmissions: [
              {
                header: "MERIDIAN LOG 188 — DR. A. SOL",
                body: "“Every time the generator turns over, they come up the shelf. Not for the noise: for the hum in the rock. Renn says I need sleep. I say the rock is listening.”",
              },
            ],
            logs: [["STATION POWER RESTORED", "success"]],
          },
        },
        {
          kind: "activate",
          id: "scrubbers",
          target: { kind: "site", id: "scrubbers" },
          radius: 3,
          seconds: 8,
          wave: { count: 3, spitters: 1 },
          bootLabel: "SCRUBBERS CYCLING",
          text: "BRING THE AIR SCRUBBERS ONLINE",
          marker: { label: "SCRUBBERS", className: "waypoint-beacon" },
          announce: ["POWER ON — NEXT: LIFE SUPPORT", "info"],
          onComplete: {
            refuge: "station",
            logs: [["LIFE SUPPORT ONLINE — THE STATION REFILLS YOUR SUIT", "success"]],
          },
        },
        {
          kind: "activate",
          id: "lab",
          target: { kind: "site", id: "lab" },
          radius: 3,
          seconds: 5,
          bootLabel: "UNSEALING THE LAB",
          text: "OPEN DR. SOL'S LAB",
          marker: { label: "SOL'S LAB", className: "waypoint-cache" },
          onComplete: {
            transmissions: [
              {
                header: "DR. A. SOL — RESEARCH SUMMARY",
                body: "“No lineage, no young, no waste. They grow out of the crust wherever it's disturbed and sink back when the disturbance stops. Onset tracks the generator, the relays, our footsteps. In a patient I'd call it inflammation. We're the splinter.”",
              },
            ],
            codex: ["immune"],
          },
        },
      ],
    },
    {
      card: { num: "ACT III", title: "IT BREATHES IN", sub: "The storm is back. Something comes with it." },
      tone: 2,
      enterDelayMs: 3200,
      objectives: [
        {
          kind: "survive",
          id: "storm",
          target: { kind: "site", id: "station" },
          seconds: 75,
          packs: { firstAfter: 5, every: 15, stalkers: 1, skitters: 1 },
          text: "HOLD THE STATION UNTIL THE STORM PASSES",
          marker: { label: "STATION", className: "waypoint-extract" },
          announce: ["STORM FRONT — STAY ON THE STATION", "danger"],
          alarm: true,
          onComplete: {
            transmissions: [
              {
                header: "DR. A. SOL — LAST ENTRY",
                body: "“The stalkers only come with the storm. Tonight one stood at the lab window and did not move for an hour, and I heard Renn's voice in the glass. I am going down to find him. If the station wakes again, it means somebody came. Don't follow the beacon. It isn't us any more.”",
              },
            ],
            codex: ["stalker"],
          },
        },
      ],
    },
  ],

  ending: {
    launch: false,
    band: { eyebrow: "RIM STATION · ONLINE", title: "THE STORM PASSES" },
    title: "STATION RESTORED",
    next: "into-the-scar",
    headline: "The rim station is alive again: power, air, and a lab full of Sol's answers.",
    epitaph: "Her last entry ends at the lab door. The beacon in the Scar is still transmitting.",
    transmission: {
      header: "STATION LOG — DOOR RECORD",
      body: "Lab airlock, outer door. Last opened by: Dr. A. Sol. Direction: out. Destination logged: THE SCAR, FLOOR LEVEL. Not closed since.",
      channel: "log",
    },
  },
};
