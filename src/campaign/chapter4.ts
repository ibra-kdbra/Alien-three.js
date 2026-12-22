import * as THREE from "three";
import type { Chapter } from "./types";

/**
 * Chapter 4 — The Breathing Heart.
 *
 * Vasquez's trail leads out of the Scar to the vent where the storms begin.
 * The wind there comes in breaths: a lull, then a gust that shoves you away
 * from the Heart and hides what moves in it. At the bottom is Vasquez,
 * alive, the crystal grown through her suit, and the truth about the
 * network: a full broadcast would bring rescue today and wake the whole
 * planet into one storm that kills everything on it, her included.
 *
 * The player chooses. BROADCAST: hold on until the rescue lock holds, and
 * go home. SILENCE: shut the network down, and wait forty days with her
 * while the planet goes back to sleep. Neither is the bad ending.
 */
const STATION = new THREE.Vector3(0.623, 0.119, 0.773).normalize();
const HEART = new THREE.Vector3(0.95, 0.05, 0.3).normalize();

/** Bearing (degrees, east = 0, north = 90) of `to` seen from `from`, as SiteFactory measures it. */
function bearing(from: THREE.Vector3, to: THREE.Vector3): number {
  const up = new THREE.Vector3(0, 1, 0);
  const east = new THREE.Vector3().crossVectors(up, from).normalize();
  const north = new THREE.Vector3().crossVectors(from, east).normalize();
  const t = to.clone().projectOnPlane(from);
  return (Math.atan2(t.dot(north), t.dot(east)) * 180) / Math.PI;
}
/** A point a fraction of the way along the surface from `a` to `b`, nudged sideways (metres). */
function along(a: THREE.Vector3, b: THREE.Vector3, f: number, side = 0): THREE.Vector3 {
  const p = a.clone().lerp(b, f).normalize();
  const sideDir = new THREE.Vector3().crossVectors(p, b.clone().sub(a)).normalize();
  return p.addScaledVector(sideDir, side / 200).normalize();
}
const at = (r: number, deg: number): [number, number] => [r * Math.cos((deg * Math.PI) / 180), r * Math.sin((deg * Math.PI) / 180)];
const B = bearing(HEART, STATION); // the side of the Heart the trail comes in on

export const CHAPTER_4: Chapter = {
  id: "the-breathing-heart",
  number: 4,
  title: "THE BREATHING HEART",
  tagline: "Follow Vasquez to where the storms begin, and decide what the network is for.",

  world: {
    relaysOnline: true,
    pit: { dir: HEART, top: 30, floor: 12, depth: 34 },
    start: "station",
    restored: ["generator", "scrubbers", "lab"],
    refuge: "station",
    // A gust stronger than a sprint: in the open you lose ground, so the
    // crossing is shelter to shelter on the Heart's breath (it used to be
    // walkable straight through, and the lulls long enough to ignore it)
    wind: { from: HEART, lull: 7, gust: 6, strength: 13, reach: 170 },
    sites: [
      { id: "station", kind: "shelf", dir: STATION },
      { id: "generator", kind: "console", dir: STATION, on: "station", offset: [-4.5, 3.2], label: "GENERATOR" },
      { id: "scrubbers", kind: "console", dir: STATION, on: "station", offset: [4.5, 3.2], label: "SCRUBBERS" },
      { id: "lab", kind: "console", dir: STATION, on: "station", offset: [-1.5, -5.3], label: "LAB" },
      // Her trail across the open ground, with rock to shelter behind
      { id: "trail-1", kind: "beacon", dir: along(STATION, HEART, 0.32, 3) },
      { id: "break-1", kind: "windbreak", dir: along(STATION, HEART, 0.42, -4) },
      { id: "trail-2", kind: "beacon", dir: along(STATION, HEART, 0.55, -2) },
      { id: "break-2", kind: "windbreak", dir: along(STATION, HEART, 0.64, 5) },
      { id: "break-3", kind: "windbreak", dir: along(STATION, HEART, 0.71, -3) },
      // Down the Heart's wall
      { id: "hledge-1", kind: "ledge", dir: HEART, offset: at(22, B), depth: 11 },
      { id: "hledge-2", kind: "ledge", dir: HEART, offset: at(17, B + 35), depth: 22 },
      // The bottom: the vent, crystal, Vasquez, MERIDIAN's master uplink
      { id: "heart", kind: "forest", dir: HEART, count: 24, radius: 11 },
      { id: "vent", kind: "vent", dir: HEART },
      { id: "vasquez", kind: "vasquez", dir: HEART, offset: at(5, B + 180) },
      { id: "uplink", kind: "console", dir: HEART, offset: at(4, B + 40), label: "UPLINK" }, // across the floor from her
    ],
    dataPads: [
      {
        dir: along(STATION, HEART, 0.2, -6),
        header: "VASQUEZ — SCRATCHED INTO A ROCK",
        mark: true,
        body: "An arrow, pointing into the wind, and a date three years old. Under it, newer, the same hand: “STILL WALKING.”",
      },
    ],
  },

  acts: [
    {
      card: { num: "ACT I", title: "WHERE THE STORMS BEGIN", sub: "Her trail leads into the wind." },
      tone: 1,
      enterDelayMs: 1600,
      objectives: [
        {
          kind: "reach",
          id: "trail-1",
          target: { kind: "site", id: "trail-1" },
          radius: 4,
          text: "FOLLOW VASQUEZ'S TRAIL",
          marker: { label: "TRAIL", className: "waypoint-cache" },
          onStart: [
            {
              header: "CMDR. E. VASQUEZ",
              body: "“You feel it now. In, and out. When it breathes out, get behind something heavy. When it breathes in, walk. That's the whole trick. Took me a year.”",
              channel: "radio",
            },
          ],
        },
        {
          kind: "reach",
          id: "trail-2",
          target: { kind: "site", id: "trail-2" },
          radius: 4,
          text: "FOLLOW VASQUEZ'S TRAIL",
          marker: { label: "TRAIL", className: "waypoint-cache" },
        },
        {
          kind: "reach",
          id: "hledge-1",
          target: { kind: "site", id: "hledge-1" },
          radius: 3.5,
          text: "GO DOWN INTO THE HEART",
          marker: { label: "LEDGE", className: "waypoint-beacon" },
          onComplete: { codex: ["heart"] },
        },
      ],
    },
    {
      card: { num: "ACT II", title: "THE EYE", sub: "She has been waiting three years." },
      tone: 2,
      enterDelayMs: 2400,
      objectives: [
        {
          kind: "reach",
          id: "hledge-2",
          target: { kind: "site", id: "hledge-2" },
          radius: 3.5,
          text: "FOLLOW HER DOWN",
          marker: { label: "LEDGE", className: "waypoint-beacon" },
        },
        {
          kind: "reach",
          id: "vasquez",
          target: { kind: "site", id: "vasquez" },
          radius: 5,
          text: "FIND VASQUEZ",
          marker: { label: "VASQUEZ", className: "waypoint-extract" },
          ambush: { mites: 4, burrowers: 1 },
          onComplete: {
            transmissions: [
              {
                header: "CMDR. E. VASQUEZ",
                body: "“That's close enough. The crystal's in the suit now; it's been breathing for me for three years. Sol got to Renn before I did. She sat down beside him and it took her too. I walked until the wind stopped pushing. This is where it stops. Sol told you the beacon wasn't us any more. It's still me. Mostly.”",
                channel: "radio",
              },
              {
                header: "CMDR. E. VASQUEZ",
                body: "“Renn was right: it's alive. Sol was right about what we did to it. The relays are a needle in it. A little traffic wakes it a little. A full broadcast, loud enough to land a capsule today, wakes all of it: one storm, the whole sky. Nothing that stays on the surface lives through that. Not me.”",
                channel: "radio",
              },
              {
                header: "CMDR. E. VASQUEZ",
                body: "“Or we shut every node down and it goes back to sleep. The ship comes in forty days and has to find us blind. I shut it down once. Before that I left Hale on a ridge in a storm. I'm done making these calls. The uplink's behind you.”",
                channel: "radio",
              },
            ],
            codex: ["vasquez", "truth"],
            // The eye: the wind stops pushing here
            calm: true,
          },
        },
        {
          kind: "choice",
          id: "choice",
          target: { kind: "site", id: "uplink" },
          radius: 4,
          text: "DECIDE AT THE UPLINK",
          marker: { label: "UPLINK", className: "waypoint-extract" },
          // Not while she is still telling you why
          afterStory: true,
          title: "THE NETWORK",
          body: "Every relay you lit answers to this console. A capsule can only come down through storm cover on a ground lock, and only a call on every node at once is loud enough to give it one.",
          options: [
            { id: "broadcast", label: "BROADCAST", cost: "Light every node. The capsule lands today. The planet wakes into one storm, and Vasquez dies in it." },
            { id: "silence", label: "SILENCE", cost: "Shut every node down. The planet sleeps. Forty days on the station's air, beside her, and a ship that must find you without a lock." },
          ],
        },
      ],
    },
    {
      card: { num: "ACT III", title: "THE PLANET WAKES", sub: "Every node sings at once." },
      tone: 2,
      enterDelayMs: 1800,
      objectives: [
        {
          kind: "survive",
          id: "broadcast-hold",
          branch: "broadcast",
          network: "wake",
          target: { kind: "site", id: "uplink" },
          seconds: 75,
          packs: { firstAfter: 4, every: 12, stalkers: 1, skitters: 2 },
          // What she said in the Scar: it grows another
          rises: {
            after: 22,
            at: "vent",
            line: {
              header: "CMDR. E. VASQUEZ",
              body: "“There. I told you it would grow another. Keep it off the console, Vega. I can't help you now.”",
              channel: "radio",
            },
          },
          text: "HOLD THE UPLINK UNTIL THE CAPSULE LOCKS ON",
          marker: { label: "UPLINK", className: "waypoint-extract" },
          announce: ["FULL BROADCAST — THE PLANET IS WAKING", "danger"],
          alarm: true,
          onStart: [
            {
              header: "CMDR. E. VASQUEZ",
              body: "“All right. Keep your back to the console, Vega. Here it comes.”",
              channel: "radio",
            },
          ],
          cues: [
            {
              after: 48,
              line: {
                header: "CMDR. E. VASQUEZ",
                body: "“It's in the suit now. Don't come over here. Watch the lock, not me.”",
                channel: "radio",
              },
            },
          ],
        },
      ],
    },
    {
      card: { num: "ACT III", title: "THE PLANET SLEEPS", sub: "One by one, the nodes go dark." },
      tone: 0,
      enterDelayMs: 1800,
      objectives: [
        {
          kind: "activate",
          id: "silence-shutdown",
          branch: "silence",
          network: "dark",
          target: { kind: "site", id: "uplink" },
          radius: 3,
          seconds: 8,
          bootLabel: "SHUTTING THE NETWORK DOWN",
          text: "SHUT THE NETWORK DOWN",
          marker: { label: "UPLINK", className: "waypoint-extract" },
          onComplete: {
            calm: true,
            sits: "vasquez",
            network: "dark",
            logs: [["THE NETWORK IS DARK — THE WIND IS DROPPING", "success"]],
            transmissions: [
              {
                header: "CMDR. E. VASQUEZ",
                body: "“That's the last one. Quietest it's been in three years. Come and sit, Vega. Not that close.”",
                channel: "radio",
              },
            ],
          },
        },
        {
          kind: "reach",
          id: "silence-rest",
          branch: "silence",
          target: { kind: "site", id: "vasquez" },
          radius: 3,
          text: "SIT WITH VASQUEZ",
          marker: { label: "VASQUEZ", className: "waypoint-extract" },
        },
      ],
    },
  ],

  endings: {
    broadcast: {
      launch: false,
      title: "SIGNAL HOME",
      band: { eyebrow: "RESCUE LOCK · ACQUIRED", title: "ALL ACCOUNTED FOR" },
      headline: "The capsule found your lock through the storm. You are going home.",
      epitaph: "Behind you the whole sky turned to weather, and the relays held the lock until they burned.",
      transmission: {
        header: "CMDR. E. VASQUEZ",
        body: "“Vega. Log it properly. MERIDIAN: four crew, all accounted for. Commander last.”",
        channel: "radio",
      },
    },
    silence: {
      launch: false,
      title: "SILENCE",
      band: { eyebrow: "MERIDIAN NETWORK · DARK", title: "DAY ONE OF FORTY" },
      headline: "The network is dark, and the storms are already coming further apart.",
      epitaph: "The station has air for forty days. Every morning you walk out to the Heart and sit with her.",
      transmission: {
        header: "CMDR. E. VASQUEZ",
        body: "“Listen. It's breathing slower. Day one of forty, Vega. Tell me about home.”",
        channel: "radio",
      },
    },
  },
  // Used if no branch was recorded (an old save): the quieter ending
  ending: {
    launch: false,
    title: "SILENCE",
    headline: "The network is dark, and the storms are already coming further apart.",
    epitaph: "The station has air for forty days. Every morning you walk out to the Heart and sit with her.",
  },
};
