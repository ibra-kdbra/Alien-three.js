#!/usr/bin/env python3
"""
Build the game's recorded sounds: the music (from the VS Chamber Orchestra 2
Community Edition and the Versilian Community Sample Library, both CC0 1.0)
and the effects (CC0 packs on OpenGameArt: Kenney, rubberduck, Fantozzi,
Corsica_S, Thimras, faxcorp, Spiceman, Luke.RUSTLTD).

Every sound the game plays from a file is a recording or a designed sound
made by a person. This script picks the notes and sounds the game needs,
cuts each to its attack (a few milliseconds of air before it, so a note
lands on its beat), trims and fades its tail, makes the loops seamless,
levels each instrument or effect as a group (so the balance between its
notes and takes stays as recorded) and writes small mono MP3s
(public/assets/audio/score and /sfx) plus the manifest the game reads
(src/audio/ScoreSamples.ts).

    python3 tools/build-score-samples.py --vsco ../VSCO-2-CE --vcsl ../VCSL --oga ../oga [--fetch]

--fetch downloads any missing source file first (the OpenGameArt packs are
unpacked; .7z needs py7zr). Needs ffmpeg with libmp3lame, and numpy.

Naming: VSCO and VCSL name notes an octave below scientific pitch (their
"A2" is A3, 220 Hz); every pitched file was checked by its measured
fundamental. The harp is named in true pitch; the timpani carry their
measured principal tones.
"""
import argparse
import glob
import io
import os
import zipfile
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
        length=2.8, fade=0.6),
    "cello_sus": dict(
        files=notes("Strings/Cello Section/susvib/susvib_{n}_v3_1.wav", "C1 E1 G1 B1 D2 F2 A2".split(), rrs=(1,)),
        length=3.2, fade=0.9),
    "bass_sus": dict(
        files=notes("Strings/Solo Contrabass/SusNV/BKCtbss_SusNV_{n}_v3_rr1.wav", "E0 G0 A#0 C1 D1".split(), rrs=(1,)),
        length=3.2, fade=0.9),
    "violin_trem": dict(
        files=notes("Strings/Violin Section/Trem/VlnEns_Trem_{n}_v2.wav", "D3 A3 C4 E4 G4 B4".split(), rrs=(1,))
        + [("Strings/Violin Section/Trem/VlnEns_Trem_F#3_v1.wav", vsco_midi("F#3"), 1)],
        length=2.8, fade=0.6),
    # Brass
    "horn_stac": dict(
        files=notes("Brass/F Horn/stac/MOHorn_stac_{n}_v2_rr{rr}.wav", "G1 A#1 D2 F2 A2 C3 D4".split()),
        length=0.8, fade=0.3),
    "horn_sus": dict(
        files=notes("Brass/F Horn/sus/MOHorn_sus_{n}_v2_1.wav", "D2 F2 A2 C3".split(), rrs=(1,)),
        length=2.6, fade=0.7),
    "horn_mute": dict(
        files=notes("Brass/F Horn/mute/MOHorn_mute_{n}_v2_1.wav", "D#2 F2 C3 D#3 G#3 A#3".split(), rrs=(1,)),
        length=2.0, fade=0.5),
    "trumpet_stac": dict(
        files=notes("Brass/Trumpet/stac/Sum_SHTrumpet_stac_{n}_v2_rr{rr}.wav", "D#3 F3 G3 A#3 D4 F4".split()),
        length=0.7, fade=0.25),
    "trumpet_sus": dict(
        files=notes("Brass/Trumpet/sus/Sum_SHTrumpet_sus_{n}_v3_rr1.wav", "C3 D#3 G3 A#3 D4 F4".split(), rrs=(1,)),
        length=2.6, fade=0.7),
    "tbn_stac": dict(
        files=notes("Brass/Tenor Trombone/stac/tenortbn_stac_{n}_v3_rr{rr}.wav", "A#0 F1 A#1 F2 A#2 D3 F3".split()),
        length=0.8, fade=0.3),
    "tbn_sus": dict(
        files=notes("Brass/Tenor Trombone/sus/tenortbn_sus_{n}_v2_1.wav", "F1 A#1 D2 F2 C3 D#3".split(), rrs=(1,)),
        length=2.6, fade=0.7),
    "tuba_stac": dict(
        files=notes("Brass/Tuba/stac/Tuba3_stac_{n}_v2_rr{rr}_Sum.wav", "A#0 D#1 F1 A#1 D2 F2".split()),
        length=0.9, fade=0.3),
    "tuba_sus": dict(
        files=notes("Brass/Tuba/sus/Tuba3_sus_{n}_v2_rr1_Mid.wav", "A#0 D#1 F1 A#1 D2".split(), rrs=(1,)),
        length=2.6, fade=0.7),
    # Percussion. Timpani: measured principal tones (the (1,1) mode, with
    # its (2,1) partial at about 1.5 times above it).
    "timp_hit": dict(
        files=[("Percussion/Timpani/Timpani1_Hit_v3_rr1_Sum.wav", 41.5, 1), ("Percussion/Timpani/Timpani1_Hit_v3_rr2_Sum.wav", 41.5, 2)]
        + [(f"Percussion/Timpani/Timpani{d}_Hit_v4_rr{rr}_Sum.wav", p, rr)
           for d, p in ((2, 46.85), (3, 49.5), (4, 52.45), (5, 54.5)) for rr in (1, 2)],
        length=1.8, fade=0.7),
    "timp_roll": dict(
        files=[("Percussion/Timpani/Rolls/Timpani1_Roll_v5_rr1_Sum.wav", 41.5, 1),
               ("Percussion/Timpani/Rolls/Timpani2_Roll_v5_rr1_Sum.wav", 46.85, 1),
               ("Percussion/Timpani/Rolls/Timpani3_Roll_v5_rr1_Sum.wav", 49.5, 1),
               ("Percussion/Timpani/Rolls/Timpani4_Roll_v5_rr1_Sum.wav", 52.45, 1),
               ("Percussion/Timpani/Rolls/Timpani5_Roll_v4_rr1_Sum.wav", 54.5, 1)],
        length=3.0, fade=0.5),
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
    "gong": dict(files=[("Percussion/gongHit_fff.wav", None, 1, 1.0), ("Percussion/gongHit_f.wav", None, 1, 0.6)], length=5.0, fade=2.4),
    "gong_scrape": dict(files=[("Percussion/gongscrape_mf.wav", None, 1)], onset="quiet", length=5.0, fade=1.5),
    "anvil": dict(files=[("Percussion/Anvil_Hit1_v3_Sum.wav", None, 1, 1.0), ("Percussion/Anvil_Hit1_v2_Sum.wav", None, 1, 0.6)],
                  length=1.0, fade=0.4),
    "brake": dict(files=[("Percussion/BrakeDrum1_Hammer_v3_Sum.wav", None, 1, 1.0), ("Percussion/BrakeDrum1_Hammer_v2_Sum.wav", None, 1, 0.6)],
                  length=0.7, fade=0.3),
    # The exploration music: a soft upright piano (Ivy Audio's, in VSCO 2
    # CE: sampled every four semitones, key number = 21 + 2 x file index),
    # the harp, the glockenspiel, and long soft string sustains for the bed
    "piano": dict(
        files=[(f"Keys/Upright Piano/Player_dyn1_rr1_{i:03d}.wav", 21 + 2 * i, 1) for i in range(8, 34, 2)],
        length=3.6, fade=1.4),
    "harp": dict(
        # (The harp, sampled separately, is named in true pitch: measured)
        files=[(f"Strings/Harp/KSHarp_{n}.wav", vsco_midi(n.split("_")[0]) - 12, 1)
               for n in "D2_mf F2_mf A2_mf C3_mf E3_mf G3_mf B3_mf D4_mf F4_mf A4_mf C5_mf E5_mf G5_mf B5_mf D6_mf".split()],
        length=2.8, fade=1.1),
    # Hand chimes, from the Versilian Community Sample Library (VCSL, also
    # CC0): sampled every whole tone, named like VSCO (an octave low)
    "chimes": dict(
        files=[(f"VCSL:Idiophones/Struck Idiophones/Hand Chimes/sus_{n}_r01_main.wav", vsco_midi(n), 1)
               for n in "C4 D4 E4 F#4 G#4 A4 C5 D5 E5 F#5 G#5 A#5 C6".split()],
        length=3.0, fade=1.3),
    "cello_pad": dict(
        files=notes("Strings/Cello Section/susvib/susvib_{n}_v1_1.wav", "C1 E1 G1 B1 D2 F2 A2".split(), rrs=(1,)),
        length=6.0, fade=2.2, q=7),
    "bass_pad": dict(
        files=notes("Strings/Solo Contrabass/SusNV/BKCtbss_SusNV_{n}_v1_rr1.wav", "E0 G0 A#0 C1 D1".split(), rrs=(1,)),
        length=6.0, fade=2.2, q=7),
    # Effects (recorded): what the Warden's crystal sounds like
    "glass": dict(files=[("Miscellania Raw/Misc 1/glass_break.wav", None, 1), ("Miscellania Raw/Misc 1/glass_break5.wav", None, 2),
                         ("Miscellania Raw/Misc 1/glass_break7.wav", None, 3)], length=1.3, fade=0.3),
    "metal_hit": dict(files=[("Miscellania Raw/Misc 1/metal_hit2.wav", None, 1), ("Miscellania Raw/Misc 1/metal_hit8.wav", None, 2),
                             ("Miscellania Raw/Misc 1/metal_hit10.wav", None, 3)], length=1.4, fade=0.5),
    "glock_gliss": dict(files=[("Miscellania Raw/Misc 2/glock_glisses/glock_fx_up_chromatic_fast_01.wav", None, 1)],
                        onset="quiet", length=2.2, fade=0.6),
    # --- Effects (fx_*): recordings and designed sounds, all CC0 ---
    # Footsteps: real recordings (sand and stone by Fantozzi, gravel by
    # Corsica_S, metal by Thimras)
    "fx_step_sand": dict(files=[("OGA:fantozzi-steps/x/Fantozzi-footsteps/ogg/Fantozzi-Sand*.ogg", None, 1)], length=0.45, fade=0.15),
    "fx_step_stone": dict(files=[("OGA:fantozzi-steps/x/Fantozzi-footsteps/ogg/Fantozzi-Stone*.ogg", None, 1)], length=0.45, fade=0.15),
    "fx_step_gravel": dict(files=[("OGA:corsica-gravel/x/Corsica_S-Walking_in_Snow/Corsica_S-Walking_on_snow_covered_gravel_0[4589].flac", None, 1)],
                           length=0.5, fade=0.2),
    "fx_step_metal": dict(files=[("OGA:thimras-metal/x/metal_steps_0[1-8].wav", None, 1)], length=0.3, fade=0.1),
    "fx_glass_tink": dict(files=[("OGA:kenney-interface/x/Audio/glass_00[12356].ogg", None, 1)], length=0.35, fade=0.1),
    "fx_metal_impact": dict(files=[("OGA:kenney-scifi/x/Audio/impactMetal_00*.ogg", None, 1)], length=0.8, fade=0.3),
    "fx_stones": dict(files=[("OGA:rubberduck-rpg/x/stones_0*.ogg", None, 1)], length=0.9, fade=0.3),
    # The cutter: recorded electrical arcs (VSCO's zaps, cut to their crack)
    # and faxcorp's electricity
    "fx_zap": dict(files=[(f"Miscellania Raw/Misc 1/{n}.wav", None, i + 1) for i, n in enumerate("zap1 zap3 zap4 zap7 zap8 zap9".split())],
                   length=0.24, fade=0.12),
    "fx_elec_hit": dict(files=[("OGA:electricity/hit.wav", None, 1), ("OGA:electricity/groundhit.wav", None, 2)], length=0.45, fade=0.2),
    "fx_charge": dict(files=[("OGA:electricity/charge.wav", None, 1)], length=1.6, fade=0.3),
    "fx_powerup": dict(files=[("OGA:electricity/powerup.wav", None, 1)], length=1.2, fade=0.4),
    "fx_powerdown": dict(files=[("OGA:electricity/powerdown.wav", None, 1)], length=1.4, fade=0.5),
    # Creatures (rubberduck's creature voices)
    "fx_alien": dict(files=[("OGA:rubberduck-creature1/x/alien_0[1-6].ogg", None, 1)], length=0.8, fade=0.25),
    "fx_bug": dict(files=[("OGA:rubberduck-creature*/x/bug_0[3568].ogg", None, 1)], length=0.5, fade=0.15),
    "fx_spit": dict(files=[("OGA:rubberduck-creature1/x/spit_0*.ogg", None, 1)], length=0.6, fade=0.2),
    "fx_slime": dict(files=[("OGA:rubberduck-creature2/x/slime_0[2347].ogg", None, 1)], length=0.6, fade=0.2),
    "fx_roar": dict(files=[("OGA:rubberduck-creature*/x/roar_0[2456].ogg", None, 1)], length=1.1, fade=0.35),
    "fx_die": dict(files=[("OGA:rubberduck-creature2/x/die_0*.ogg", None, 1)], length=0.8, fade=0.25),
    # The jetpack (Kenney's thruster, made a seamless loop)
    "fx_thruster": dict(files=[("OGA:kenney-scifi/x/Audio/thrusterFire_003.ogg", None, 1)], loop=3.0, start=0.8, xfade=0.4),
    # The interface and the suit
    "fx_click": dict(files=[("OGA:kenney-interface/x/Audio/click_00[235].ogg", None, 1)], length=0.12, fade=0.04),
    "fx_confirm": dict(files=[("OGA:kenney-interface/x/Audio/confirmation_002.ogg", None, 1)], length=0.6, fade=0.2),
    "fx_forcefield": dict(files=[("OGA:kenney-scifi/x/Audio/forceField_000.ogg", None, 1)], length=1.0, fade=0.3),
    "fx_sonar": dict(files=[("OGA:sonar/sonar_ping.mp3", None, 1)], length=2.7, fade=0.8),
    "fx_siren": dict(files=[("Miscellania Raw/Misc 1/siren1.wav", None, 1)], length=3.8, fade=0.5),
    # The wind on the plain: two field recordings, each a seamless loop
    "fx_wind": dict(files=[("OGA:wind-rustltd/wind1.wav", None, 1), ("OGA:wind-rustltd/wind3.wav", None, 2)],
                    loop=14.0, start=5.0, xfade=2.0, q=7),
}


# The effects come from CC0 packs on OpenGameArt; --fetch downloads and
# unpacks them into --oga/<pack>/x (7z needs the py7zr module).
OGA = "https://opengameart.org/sites/default/files/"
PACKS = {
    "kenney-scifi": ["sci-fi_sounds.zip"],                      # Kenney, "Sci-Fi Sounds"
    "kenney-interface": ["kenney_interfaceSounds.zip"],         # Kenney, "Interface Sounds"
    "rubberduck-creature1": ["80-CC0-creature-SFX_0.zip"],      # rubberduck, "80 CC0 creature SFX"
    "rubberduck-creature2": ["80-CC0-creature-sfx-2.zip"],      # rubberduck, "80 CC0 creature SFX 2"
    "rubberduck-rpg": ["80-CC0-RPG-SFX_0.zip"],                 # rubberduck, "80 CC0 RPG SFX"
    "fantozzi-steps": ["Fantozzi-footsteps.7z"],                # Fantozzi, "Footsteps (Grass/Sand & Stone)"
    "corsica-gravel": ["corsica_s-walking_in_snow.7z"],         # Corsica_S, "42 Snow and Gravel Footsteps"
    "thimras-metal": ["metal_steps_48k24b.7z"],                 # Thimras, "Metal footsteps on concrete"
    "electricity": ["charge.wav", "powerup.wav", "powerdown.wav", "hit.wav", "groundhit.wav"],  # faxcorp, "Electricity game sound pack"
    "sonar": ["sonar_ping.mp3"],                                # Spiceman, "Sonar Ping"
    "wind-rustltd": ["wind1.wav", "wind3.wav"],                 # Luke.RUSTLTD, "Wind"
}


def fetch_pack(root: str, pack: str):
    d = os.path.join(root, pack)
    for f in PACKS[pack]:
        dst = os.path.join(d, f)
        if not os.path.exists(dst):
            os.makedirs(d, exist_ok=True)
            subprocess.run(["curl", "-sSfL", "--retry", "3", "-o", dst, OGA + urllib.parse.quote(f)], check=True)
        x = os.path.join(d, "x")
        if f.endswith(".zip") and not os.path.isdir(x):
            zipfile.ZipFile(dst).extractall(x)
        elif f.endswith(".7z") and not os.path.isdir(x):
            import py7zr
            with py7zr.SevenZipFile(dst) as z:
                z.extractall(x)


def decode(path: str) -> np.ndarray:
    out = subprocess.run(["ffmpeg", "-v", "error", "-i", path, "-ac", "1", "-ar", str(SR), "-f", "f32le", "-"],
                         capture_output=True, check=True).stdout
    return np.frombuffer(out, dtype=np.float32).astype(np.float64)


def encode(x: np.ndarray, out: str, q: int = 5):
    os.makedirs(os.path.dirname(out), exist_ok=True)
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "f32le", "-ar", str(SR), "-ac", "1", "-i", "-",
                    "-c:a", "libmp3lame", "-q:a", str(q), out], input=x.astype(np.float32).tobytes(), check=True)



def loop_cut(x: np.ndarray, spec: dict):
    """A seamless loop: `loop` seconds from `start`, its tail crossfaded (equal power) into its head."""
    s = int(spec.get("start", 0) * SR)
    n = int(spec["loop"] * SR)
    xf = int(spec.get("xfade", 1.0) * SR)
    y = x[s: s + n + xf].copy()
    k = np.linspace(0, np.pi / 2, xf)
    head = y[:xf] * np.sin(k) + y[n: n + xf] * np.cos(k)
    out = y[:n].copy()
    out[:xf] = head
    return out, None


def cut(x: np.ndarray, spec: dict):
    """The note from just before its attack to the end of what is kept, faded; and where a swell peaks."""
    if spec.get("loop"):
        return loop_cut(x, spec)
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


def source(a, rel: str):
    """A file's place on disk and its repository: "VCSL:" paths are the Versilian Community Sample Library, "OGA:" an OpenGameArt pack."""
    if rel.startswith("OGA:"):
        return os.path.join(a.oga, rel[4:]), None, rel[4:]
    if rel.startswith("VCSL:"):
        return os.path.join(a.vcsl, rel[5:]), "sgossner/VCSL", rel[5:]
    return os.path.join(a.vsco, rel), "sgossner/VSCO-2-CE", rel


def fetch(a, rel: str):
    dst, repo, path = source(a, rel)
    if repo is None:
        import fnmatch
        for pack in fnmatch.filter(PACKS, path.split("/")[0]):
            fetch_pack(a.oga, pack)
        return
    if os.path.exists(dst) and os.path.getsize(dst) > 1000:
        return
    os.makedirs(os.path.dirname(dst), exist_ok=True)
    url = f"https://raw.githubusercontent.com/{repo}/master/" + urllib.parse.quote(path)
    subprocess.run(["curl", "-sSfL", "--retry", "3", "-o", dst, url], check=True)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--vsco", required=True)
    ap.add_argument("--vcsl", required=True, help="a VCSL checkout (or where to fetch its files to)")
    ap.add_argument("--oga", required=True, help="where the OpenGameArt packs are (or are fetched to)")
    ap.add_argument("--fetch", action="store_true")
    ap.add_argument("--out", default=os.path.join(os.path.dirname(__file__), "..", "public", "assets", "audio"))
    ap.add_argument("--manifest", default=os.path.join(os.path.dirname(__file__), "..", "src", "audio", "ScoreSamples.ts"))
    a = ap.parse_args()

    lines = []
    total = 0
    seconds = 0.0
    for inst, spec in INSTRUMENTS.items():
        cuts = []
        files = []
        for f in spec["files"]:
            if f[0].startswith("OGA:") and any(ch in f[0] for ch in "*?["):
                if a.fetch:
                    fetch(a, f[0])
                for i, m in enumerate(sorted(glob.glob(os.path.join(a.oga, f[0][4:])))):
                    files.append(("OGA:" + os.path.relpath(m, a.oga), f[1], i + 1) + tuple(f[3:]))
            else:
                files.append(f)
        for f in files:
            rel, midi, rr = f[0], f[1], f[2]
            vel = f[3] if len(f) > 3 else 1.0
            if a.fetch:
                fetch(a, rel)
            x = decode(source(a, rel)[0])
            y, peak_at = cut(x, spec)
            cuts.append((rel, midi, rr, vel, y, peak_at))
        # One gain for the whole instrument: its loudest note peaks at -1 dBFS
        g = 10 ** (-1 / 20) / max(np.max(np.abs(c[4])) for c in cuts)
        zones = []
        for rel, midi, rr, vel, y, peak_at in cuts:
            folder = "sfx" if inst.startswith("fx_") else "score"
            name = f"{folder}/{inst}-{sci(midi) if midi is not None else 'x'}-{rr}{'' if vel == 1.0 else '-soft'}.mp3"
            out = os.path.join(a.out, name)
            encode(y * g, out, spec.get("q", 5))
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
