#!/usr/bin/env python3
"""
Build the score's sample set from the VS Chamber Orchestra 2 Community
Edition (Versilian Studios, CC0 1.0): https://github.com/sgossner/VSCO-2-CE

Every sound the score plays is a recording of a real player on a real
instrument. This script picks the notes the score needs, cuts each to its
attack (a few milliseconds of air before it, so a note lands on its beat),
trims the tail to what the music uses, fades it, levels each instrument as a
group (so the natural balance between its notes and round-robins stays) and
writes small mono MP3s plus the manifest the game reads.

    python3 tools/build-score-samples.py --vsco ../VSCO-2-CE [--fetch]

--fetch downloads any missing source file from the repository first.
Needs ffmpeg with libmp3lame, and numpy.

Naming: VSCO names its notes an octave below scientific pitch (its "A2" is
A3, 220 Hz). Every pitched file was checked by its measured fundamental;
the timpani carry their measured principal tone instead of a name.
"""
import argparse
import os
import subprocess
import sys
import urllib.parse

import numpy as np

SR = 44100
NOTE = {"C": 0, "C#": 1, "D": 2, "D#": 3, "E": 4, "F": 5, "F#": 6, "G": 7, "G#": 8, "A": 9, "A#": 10, "B": 11}
NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]


def vsco_midi(name: str) -> int:
    """VSCO's note name (one octave low) as a MIDI number."""
    pc = name[:-1]
    octave = int(name[-1])
    return 12 * (octave + 2) + NOTE[pc]


def sci(midi: float) -> str:
    m = int(round(midi))
    return f"{NAMES[m % 12].replace('#', 's')}{m // 12 - 1}"


# Each instrument: where its files are, which notes, how long a note may
# ring, its fade, and how its onset is found ("attack": the first sound above
# 2% of its peak; "quiet": the first above -60 dB, for swells that start soft).
def notes(pattern, names, rrs=(1, 2)):
    return [(pattern.format(n=n, rr=rr), vsco_midi(n), rr) for n in names for rr in rrs]


INSTRUMENTS = {
    # Strings
    "cello_spic": dict(
        files=notes("Strings/Cello Section/spic/spic_{n}_v2_RR{rr}.wav", "C1 E1 G1 B1 D2 F2 A2 C3 E3".split()),
        length=1.0, fade=0.3),
    "bass_spic": dict(
        files=notes("Strings/Solo Contrabass/Spic/BKCtbss_Spic_{n}_v3_rr{rr}.wav", "E0 G0 A#0 C1 D1 E1".split())
        + notes("Strings/Solo Contrabass/Spic/BKCtbss_Spic_{n}_v1_rr{rr}.wav", "F#1 A1".split()),
        length=1.1, fade=0.35),
    "viola_spic": dict(
        files=notes("Strings/Viola Section/spic/Violas_spic_{n}_v2_rr{rr}.wav", "E2 G2 B2 D3 F3 A3 C4 E4".split()),
        length=0.8, fade=0.25),
    "violin_spic": dict(
        files=notes("Strings/Violin Section/Spic/VlnEns_Spic_{n}_v2_rr{rr}.wav", "B2 D3 F#3 A3 C4 E4 G4 B4".split()),
        length=0.7, fade=0.25),
    "cello_trem": dict(
        files=notes("Strings/Cello Section/trem/trem_{n}_v2_1.wav", "E1 G1 D2 F2 A2 C3".split(), rrs=(1,)),
        length=3.2, fade=0.7),
    "cello_sus": dict(
        files=notes("Strings/Cello Section/susvib/susvib_{n}_v3_1.wav", "C1 E1 G1 B1 D2 F2 A2".split(), rrs=(1,)),
        length=3.5, fade=1.0),
    "bass_sus": dict(
        files=notes("Strings/Solo Contrabass/SusNV/BKCtbss_SusNV_{n}_v3_rr1.wav", "E0 G0 A#0 C1 D1".split(), rrs=(1,)),
        length=3.5, fade=1.0),
    "violin_trem": dict(
        files=notes("Strings/Violin Section/Trem/VlnEns_Trem_{n}_v2.wav", "D3 A3 C4 E4 G4 B4".split(), rrs=(1,))
        + [("Strings/Violin Section/Trem/VlnEns_Trem_F#3_v1.wav", vsco_midi("F#3"), 1)],
        length=3.2, fade=0.7),
    # Brass
    "horn_stac": dict(
        files=notes("Brass/F Horn/stac/MOHorn_stac_{n}_v2_rr{rr}.wav", "G1 A#1 D2 F2 A2 C3 D4".split()),
        length=0.8, fade=0.3),
    "horn_sus": dict(
        files=notes("Brass/F Horn/sus/MOHorn_sus_{n}_v2_1.wav", "D2 F2 A2 C3".split(), rrs=(1,)),
        length=3.0, fade=0.8),
    "horn_mute": dict(
        files=notes("Brass/F Horn/mute/MOHorn_mute_{n}_v2_1.wav", "D#2 F2 C3 D#3 G#3 A#3".split(), rrs=(1,)),
        length=2.0, fade=0.5),
    "trumpet_stac": dict(
        files=notes("Brass/Trumpet/stac/Sum_SHTrumpet_stac_{n}_v2_rr{rr}.wav", "D#3 F3 G3 A#3 D4 F4".split()),
        length=0.7, fade=0.25),
    "trumpet_sus": dict(
        files=notes("Brass/Trumpet/sus/Sum_SHTrumpet_sus_{n}_v3_rr1.wav", "C3 D#3 G3 A#3 D4 F4".split(), rrs=(1,)),
        length=2.8, fade=0.8),
    "tbn_stac": dict(
        files=notes("Brass/Tenor Trombone/stac/tenortbn_stac_{n}_v3_rr{rr}.wav", "A#0 F1 A#1 F2 A#2 D3 F3".split()),
        length=0.8, fade=0.3),
    "tbn_sus": dict(
        files=notes("Brass/Tenor Trombone/sus/tenortbn_sus_{n}_v2_1.wav", "F1 A#1 D2 F2 C3 D#3".split(), rrs=(1,)),
        length=3.0, fade=0.8),
    "tuba_stac": dict(
        files=notes("Brass/Tuba/stac/Tuba3_stac_{n}_v2_rr{rr}_Sum.wav", "A#0 D#1 F1 A#1 D2 F2".split()),
        length=0.9, fade=0.3),
    "tuba_sus": dict(
        files=notes("Brass/Tuba/sus/Tuba3_sus_{n}_v2_rr1_Mid.wav", "A#0 D#1 F1 A#1 D2".split(), rrs=(1,)),
        length=3.0, fade=0.8),
    # Percussion. Timpani: measured principal tones (the (1,1) mode, with
    # its (2,1) partial at about 1.5 times above it).
    "timp_hit": dict(
        files=[("Percussion/Timpani/Timpani1_Hit_v3_rr1_Sum.wav", 41.5, 1), ("Percussion/Timpani/Timpani1_Hit_v3_rr2_Sum.wav", 41.5, 2)]
        + [(f"Percussion/Timpani/Timpani{d}_Hit_v4_rr{rr}_Sum.wav", p, rr)
           for d, p in ((2, 46.85), (3, 49.5), (4, 52.45), (5, 54.5)) for rr in (1, 2)],
        length=2.2, fade=0.8),
    "timp_roll": dict(
        files=[("Percussion/Timpani/Rolls/Timpani1_Roll_v5_rr1_Sum.wav", 41.5, 1),
               ("Percussion/Timpani/Rolls/Timpani2_Roll_v5_rr1_Sum.wav", 46.85, 1),
               ("Percussion/Timpani/Rolls/Timpani3_Roll_v5_rr1_Sum.wav", 49.5, 1),
               ("Percussion/Timpani/Rolls/Timpani4_Roll_v5_rr1_Sum.wav", 52.45, 1),
               ("Percussion/Timpani/Rolls/Timpani5_Roll_v4_rr1_Sum.wav", 54.5, 1)],
        length=3.5, fade=0.6),
    "bdrum": dict(
        files=[(f"Percussion/BDrumNewhit_v{v}_rr{rr}_Sum.wav", None, rr, vel) for v, vel in ((5, 0.6), (7, 1.0)) for rr in (1, 2)],
        length=2.0, fade=0.8),
    "snare": dict(
        files=[(f"Percussion/Snare2-HitSN_v{v}_rr{rr}_Sum.wav", None, rr, vel) for v, vel in ((5, 0.6), (7, 1.0)) for rr in (1, 2)],
        length=0.9, fade=0.4),
    "snare_roll": dict(files=[("Percussion/Snare2-rollSN_v5_rr1_Sum.wav", None, 1)], length=3.5, fade=0.3),
    "crash": dict(
        files=[("Percussion/cymbal-crash1_ff_rr1.wav", None, 1, 1.0), ("Percussion/cymbal-crash1_mf_rr1.wav", None, 1, 0.6)],
        length=4.5, fade=2.0),
    # Swells: kept to just past their peak; the manifest says where the peak
    # is so the score can land it on a downbeat
    "swell": dict(
        files=[("Percussion/susCymb1-cresc-Short_v1.wav", None, 1), ("Percussion/susCymb1-cresc-Median_v1.wav", None, 2)],
        onset="quiet", swell=True, after_peak=1.4, fade=1.1),
    "cymbal_bow": dict(files=[("Percussion/susCymb1-bow-4.wav", None, 1), ("Percussion/susCymb1-bow-2.wav", None, 2)],
                       onset="quiet", length=5.0, fade=1.5),
    "gong": dict(files=[("Percussion/gongHit_fff.wav", None, 1, 1.0), ("Percussion/gongHit_f.wav", None, 1, 0.6)], length=7.0, fade=3.0),
    "gong_scrape": dict(files=[("Percussion/gongscrape_mf.wav", None, 1)], onset="quiet", length=5.0, fade=1.5),
    "anvil": dict(files=[("Percussion/Anvil_Hit1_v3_Sum.wav", None, 1, 1.0), ("Percussion/Anvil_Hit1_v2_Sum.wav", None, 1, 0.6)],
                  length=1.0, fade=0.4),
    "brake": dict(files=[("Percussion/BrakeDrum1_Hammer_v3_Sum.wav", None, 1, 1.0), ("Percussion/BrakeDrum1_Hammer_v2_Sum.wav", None, 1, 0.6)],
                  length=0.7, fade=0.3),
    # Effects (recorded): what the Warden's crystal sounds like
    "glass": dict(files=[("Miscellania Raw/Misc 1/glass_break.wav", None, 1), ("Miscellania Raw/Misc 1/glass_break5.wav", None, 2),
                         ("Miscellania Raw/Misc 1/glass_break7.wav", None, 3)], length=1.3, fade=0.3),
    "metal_hit": dict(files=[("Miscellania Raw/Misc 1/metal_hit2.wav", None, 1), ("Miscellania Raw/Misc 1/metal_hit8.wav", None, 2),
                             ("Miscellania Raw/Misc 1/metal_hit10.wav", None, 3)], length=1.4, fade=0.5),
    "glock_gliss": dict(files=[("Miscellania Raw/Misc 2/glock_glisses/glock_fx_up_chromatic_fast_01.wav", None, 1)],
                        onset="quiet", length=2.2, fade=0.6),
}


def decode(path: str) -> np.ndarray:
    out = subprocess.run(["ffmpeg", "-v", "error", "-i", path, "-ac", "1", "-ar", str(SR), "-f", "f32le", "-"],
                         capture_output=True, check=True).stdout
    return np.frombuffer(out, dtype=np.float32).astype(np.float64)


def encode(x: np.ndarray, out: str):
    os.makedirs(os.path.dirname(out), exist_ok=True)
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "f32le", "-ar", str(SR), "-ac", "1", "-i", "-",
                    "-c:a", "libmp3lame", "-q:a", "5", out], input=x.astype(np.float32).tobytes(), check=True)


def cut(x: np.ndarray, spec: dict):
    """The note from just before its attack to the end of what is kept, faded; and where a swell peaks."""
    peak = np.max(np.abs(x))
    thr = peak * (0.001 if spec.get("onset") == "quiet" else 0.02)
    onset = int(np.argmax(np.abs(x) > thr))
    start = max(0, onset - int(0.004 * SR))
    y = x[start:]
    peak_at = None
    if spec.get("swell"):
        # The envelope's peak (50 ms windows)
        w = int(0.05 * SR)
        env = np.sqrt(np.convolve(y * y, np.ones(w) / w, mode="same"))
        i = int(np.argmax(env))
        peak_at = i / SR
        y = y[: i + int(spec["after_peak"] * SR)]
    else:
        y = y[: int(spec["length"] * SR)]
    n = len(y)
    fi = min(n, int(0.0015 * SR))
    y = y.copy()
    y[:fi] *= np.linspace(0, 1, fi)
    fo = min(n, int(spec["fade"] * SR))
    y[n - fo:] *= 0.5 + 0.5 * np.cos(np.linspace(0, np.pi, fo))
    return y, peak_at


def fetch(vsco: str, rel: str):
    dst = os.path.join(vsco, rel)
    if os.path.exists(dst) and os.path.getsize(dst) > 1000:
        return
    os.makedirs(os.path.dirname(dst), exist_ok=True)
    url = "https://raw.githubusercontent.com/sgossner/VSCO-2-CE/master/" + urllib.parse.quote(rel)
    subprocess.run(["curl", "-sSfL", "--retry", "3", "-o", dst, url], check=True)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--vsco", required=True)
    ap.add_argument("--fetch", action="store_true")
    ap.add_argument("--out", default=os.path.join(os.path.dirname(__file__), "..", "public", "assets", "audio", "score"))
    ap.add_argument("--manifest", default=os.path.join(os.path.dirname(__file__), "..", "src", "audio", "ScoreSamples.ts"))
    a = ap.parse_args()

    lines = []
    total = 0
    seconds = 0.0
    for inst, spec in INSTRUMENTS.items():
        cuts = []
        for f in spec["files"]:
            rel, midi, rr = f[0], f[1], f[2]
            vel = f[3] if len(f) > 3 else 1.0
            if a.fetch:
                fetch(a.vsco, rel)
            y, peak_at = cut(decode(os.path.join(a.vsco, rel)), spec)
            cuts.append((rel, midi, rr, vel, y, peak_at))
        # One gain for the whole instrument: its loudest note peaks at -1 dBFS
        g = 10 ** (-1 / 20) / max(np.max(np.abs(c[4])) for c in cuts)
        zones = []
        for rel, midi, rr, vel, y, peak_at in cuts:
            name = f"{inst}-{sci(midi) if midi is not None else 'x'}-{rr}{'' if vel == 1.0 else '-soft'}.mp3"
            out = os.path.join(a.out, name)
            encode(y * g, out)
            total += os.path.getsize(out)
            seconds += len(y) / SR
            z = f'{{ url: "{name}", midi: {midi if midi is not None else "null"}, rr: {rr}, vel: {vel}'
            if peak_at is not None:
                z += f", peakAt: {peak_at:.3f}"
            zones.append(z + " }")
        lines.append(f"  {inst}: [\n    " + ",\n    ".join(zones) + ",\n  ],")
        print(f"{inst:14s} {len(cuts):3d} notes", file=sys.stderr)

    with open(a.manifest, "w") as fh:
        fh.write(
            "// Generated by tools/build-score-samples.py from the VS Chamber Orchestra 2\n"
            "// Community Edition (Versilian Studios, CC0 1.0). Do not edit by hand.\n\n"
            "/** One recorded note: its file, its pitch (MIDI, null for unpitched), its\n"
            " * round-robin take, its velocity layer (1 loud), and for a swell where it peaks. */\n"
            "export interface Zone {\n  url: string;\n  midi: number | null;\n  rr: number;\n  vel: number;\n  peakAt?: number;\n}\n\n"
            "export const SCORE_SAMPLES: Record<string, Zone[]> = {\n" + "\n".join(lines) + "\n};\n"
        )
    print(f"{total / 1024:.0f} KB, {seconds:.0f} s of audio", file=sys.stderr)


if __name__ == "__main__":
    main()
