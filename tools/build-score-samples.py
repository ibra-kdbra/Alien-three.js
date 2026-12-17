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

    python3 tools/build-score-samples.py --vsco ../VSCO-2-CE --vcsl ../VCSL --oga ../oga --fs ../freesound [--fetch]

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
    # --- Inside the helmet: breathing (freesound recordings, CC0 and CC-BY) ---
    # Each clip is one whole breath (in, then out), cut in the quiet between
    # breaths, so any clip can follow any other; levelled by loudness, the
    # room tone between breaths taken down. Calm: two people breathing
    # through masks (Diramus, xTokioBeatlex). Working: ThabzMalik and
    # randbsoundbites. Winded: TommasoMotteran running (CC-BY). Out of air:
    # JoMungus panting in a gas mask.
    "fx_breath_calm": dict(files=[
        ("FS:571004", None, 1, {"cuts": [(0.40, 4.62), (4.62, 8.40)]}),
        ("FS:426297", None, 1, {"cuts": [(0.63, 6.48), (6.48, 13.05), (13.05, 19.23), (19.23, 25.63), (25.63, 31.98), (31.98, 37.98), (37.98, 43.9)]}),
    ], gate=12, rms=-24, sr=22050, q=6, edge=0.08),
    "fx_breath_mid": dict(files=[
        ("FS:767046", None, 1, {"cuts": [(7.6, 9.99), (9.99, 12.6), (12.6, 15.7), (15.7, 18.45)]}),
        ("FS:844287", None, 1, {"cuts": [(1.66, 3.28), (3.28, 5.0), (8.1, 9.7)]}),
    ], gate=10, rms=-24, sr=22050, q=6, edge=0.06),
    "fx_breath_hard": dict(files=[
        ("FS:883071", None, 1, {"cuts": [(0.65, 2.15), (2.15, 3.62), (3.62, 5.06), (5.06, 6.47), (6.47, 8.0), (8.0, 9.55),
                                          (10.79, 12.29), (12.29, 13.76), (13.76, 15.17), (15.17, 16.61), (16.61, 18.14)]}),
    ], gate=8, rms=-22, sr=22050, q=6, edge=0.04),
    "fx_breath_pant": dict(files=[
        ("FS:718626", None, 1, {"cuts": [(0.72, 1.65), (1.65, 2.49), (2.49, 3.42), (3.42, 4.38), (4.38, 5.31), (5.31, 6.27),
                                          (6.27, 7.14), (7.14, 8.04), (8.04, 8.94), (8.94, 9.78)]}),
    ], rms=-22, sr=22050, q=6, edge=0.03),
    # A hard breath out (hauling up a ledge): the winded take's exhales alone
    "fx_breath_out": dict(files=[
        ("FS:883071", None, 1, {"cuts": [(2.92, 3.70), (4.33, 5.12), (13.06, 13.80), (14.47, 15.25)]}),
    ], rms=-20, sr=22050, q=6, edge=0.03),
    # The heart, felt when the air runs low (gionui, Cloud-10)
    "fx_heart": dict(files=[
        ("FS:877805", None, 1, {"cuts": [(0.0, 0.84), (0.86, 1.78)]}),
        ("FS:688735", None, 1, {"cuts": [(0.0, 0.85), (1.2, 2.05), (2.43, 3.28), (3.66, 4.51), (4.92, 5.77)]}),
    ], rms=-18, sr=22050, edge=0.01),
    # The suit's own voice: a warning beep (Qvantor)
    "fx_beep": dict(files=[("FS:882941", None, 1, {"cuts": [(0.0, 0.72), (0.88, 1.6), (1.78, 2.5)]})], edge=0.01),
    # A machine waking into a fight: a klaxon (jbum)
    "fx_klaxon": dict(files=[("FS:32089", None, 1, {"cuts": [(0.0, 1.9), (1.95, 3.9), (3.95, 5.9)]})], edge=0.02),
    # Air: a vent's steam (craigsmith, a seamless loop), a hiss of air going
    # (Jofae, Astounded, Yin_Yang_Jake007), and the suit leaking (henrikcederblad, a loop)
    "fx_vent_hiss": dict(files=[("FS:438641", None, 1)], loop=5.0, start=3.8, xfade=1.0, q=6),
    "fx_air_hiss": dict(files=[("FS:367125", None, 1, {"cuts": [(0.0, 1.5)]}), ("FS:477846", None, 1, {"cuts": [(0.0, 1.7)]}),
                               ("FS:406089", None, 1, {"cuts": [(0.0, 1.8)]})], rms=-20, edge=0.25),
    "fx_leak": dict(files=[("FS:615667", None, 1)], loop=5.0, start=0.8, xfade=1.5, q=6),
    # Places: a transformer's hum in a big room (kyles), the earth's rumble
    # (Reitanna, a loop; Halion, swells), wind through a storm (juskiddink, CC-BY)
    "fx_hum": dict(files=[("FS:453445", None, 1)], loop=12.0, start=2.0, xfade=2.5, q=7, sr=22050),
    "fx_pit": dict(files=[("FS:217657", None, 1)], loop=14.0, start=3.0, xfade=3.0, q=7, sr=22050),
    "fx_rumble": dict(files=[("FS:17785", None, 1, {"cuts": [(13.5, 17.5), (27.0, 31.5), (60.5, 65.0)]})], rms=-16, sr=22050, edge=0.4),
    "fx_storm": dict(files=[("FS:136287", None, 1)], loop=20.0, start=20.0, xfade=3.0, q=7, sr=22050),
    # Rock under strain: a creak (Greg_Surr) and a slab grinding (NahuelMartinez)
    "fx_creak": dict(files=[("FS:590159", None, 1, {"cuts": [(0.0, 1.55), (2.05, 3.15)]})], rms=-18, sr=22050, edge=0.08),
    "fx_grind": dict(files=[("FS:844329", None, 1, {"cuts": [(0.3, 1.9), (2.2, 3.9), (5.2, 6.9), (7.6, 9.3), (9.8, 11.6)]})],
                     rms=-18, sr=22050, edge=0.15),
    # Weight: a body falling on a mat (kyles), hits to the body (insanity54,
    # Wigglesworth), metal knocked about (AardsReal, lilmochabean24, Kenney)
    "fx_thud": dict(files=[("FS:454221", None, 1, {"cuts": [(0.57, 1.6), (6.42, 7.45), (13.44, 14.45), (25.86, 26.9), (38.51, 39.55), (44.75, 45.8)]})],
                    rms=-16, sr=22050, edge=0.005),
    "fx_hit": dict(files=[("FS:276600", None, 1, {"cuts": [(0.15, 0.7)]}),
                          ("FS:853588", None, 1, {"cuts": [(0.97, 1.25), (2.05, 2.33), (3.26, 3.55), (8.43, 8.7), (9.59, 9.86), (10.78, 11.05), (12.05, 12.33)]})],
                   rms=-16, edge=0.004),
    "fx_clank": dict(files=[("FS:842171", None, 1, {"cuts": [(0.04, 0.69)]}), ("FS:798077", None, 1, {"cuts": [(0.97, 1.7), (3.55, 4.7)]}),
                            ("OGA:kenney-scifi/x/Audio/impactMetal_00[0-2].ogg", None, 1)], rms=-18, edge=0.004, length=0.8, fade=0.3, renumber=True),
    # Moving: cloth and gear (zazz.sound.design), a body cutting the air (Nightflame, velcronator)
    "fx_cloth": dict(files=[("FS:435289", None, 1, {"clips": {"start": 6.0, "end": 24.0, "target": 0.25, "max": 0.8, "n": 6}}),
                            ("FS:435290", None, 1, {"clips": {"start": 0.0, "end": 9.5, "target": 0.35, "max": 0.9, "n": 5}})], rms=-20),
    "fx_whoosh": dict(files=[("FS:422513", None, 1, {"cuts": [(0.0, 0.31)]}),
                             ("FS:733891", None, 1, {"cuts": [(0.0, 0.26), (0.55, 0.92), (0.92, 1.6)]})], rms=-18, edge=0.01),
    # Tools: an EMP (Qvantor), a charge building (magnuswaker), a grapple
    # line out and back (randbsoundbites, 16bitstudios)
    "fx_emp": dict(files=[("FS:881278", None, 1, {"cuts": [(0.0, 2.3)]})], edge=0.4),
    "fx_charge_up": dict(files=[("FS:592573", None, 1, {"cuts": [(0.0, 1.05)]}), ("FS:588242", None, 1, {"cuts": [(0.1, 1.08)]})], rms=-20, edge=0.05),
    "fx_grapple": dict(files=[("FS:792318", None, 1, {"cuts": [(0.62, 1.35)]}), ("FS:541975", None, 1, {"cuts": [(0.08, 0.5)]})], rms=-20, edge=0.01),
    "fx_reel": dict(files=[("FS:792318", None, 1, {"cuts": [(2.15, 3.1)]})], rms=-20, edge=0.02),
    # Creatures: insect clicking (LucasDuff), ice cracking (j_p_higgins,
    # ecfike), a monster's breath (mucky_pete7) and the same breath reversed:
    # air drawn in
    "fx_clicks": dict(files=[("FS:467700", None, 1, {"cuts": [(0.28, 1.0), (1.05, 1.6), (1.78, 2.1), (2.1, 2.98), (3.25, 3.9)]})], rms=-20, edge=0.01),
    "fx_crack": dict(files=[("FS:262635", None, 1, {"cuts": [(0.08, 0.47), (0.47, 1.1)]}), ("FS:177225", None, 1, {"cuts": [(0.02, 0.42), (0.42, 1.5)]})],
                     rms=-18, edge=0.004),
    "fx_monster_breath": dict(files=[("FS:574208", None, 1, {"cuts": [(0.25, 3.7), (8.7, 11.3), (14.45, 16.5), (18.35, 20.4)]})],
                              rms=-18, sr=22050, edge=0.15),
    "fx_monster_inhale": dict(files=[("FS:574208", None, 1, {"cuts": [(0.25, 3.7), (8.7, 11.3)], "reverse": True})],
                              rms=-18, sr=22050, edge=0.05),
    # The radio: squelch breaking (magnuswaker, ReadeOnly, LukaCafuka), the
    # roger beep (bruce965); a recording's deck switching on (Kenney)
    "fx_squelch": dict(files=[("FS:522164", None, 1, {"cuts": [(0.0, 0.33)]}), ("FS:47646", None, 1, {"cuts": [(0.1, 0.37)]}),
                              ("FS:760245", None, 1, {"cuts": [(0.0, 0.43)]})], rms=-20, edge=0.004),
    "fx_roger": dict(files=[("FS:321906", None, 1, {"cuts": [(0.0, 0.62)]})], edge=0.01),
    "fx_deck": dict(files=[("OGA:kenney-interface/x/Audio/switch_00[2-5].ogg", None, 1)], length=0.2, fade=0.06),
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


# Recordings from freesound.org (their CC0 or CC-BY previews): id -> (who,
# what, licence, the preview's address). CC-BY ones are credited by name
# in README_ASSETS.md, as their licence asks.
FREESOUND = {
    17785: ("Halion", "Earth-01.wav", "CC0", "https://cdn.freesound.org/previews/17/17785_34454-hq.mp3"),
    32089: ("jbum", "jsyd_klaxon2.wav", "CC0", "https://cdn.freesound.org/previews/32/32089_114160-hq.mp3"),
    47646: ("ReadeOnly", "End radio transmission", "CC0", "https://cdn.freesound.org/previews/47/47646_545448-hq.mp3"),
    136287: ("juskiddink", "Storm wind.wav", "CC-BY", "https://cdn.freesound.org/previews/136/136287_649468-hq.mp3"),
    177225: ("ecfike", "Ice Hit 8.wav", "CC0", "https://cdn.freesound.org/previews/177/177225_2337290-hq.mp3"),
    217657: ("Reitanna", "earth rumble.wav", "CC0", "https://cdn.freesound.org/previews/217/217657_950925-hq.mp3"),
    262635: ("j_p_higgins", "Ice Crack 1", "CC0", "https://cdn.freesound.org/previews/262/262635_3175560-hq.mp3"),
    276600: ("insanity54", "body_hit.wav", "CC0", "https://cdn.freesound.org/previews/276/276600_464940-hq.mp3"),
    321906: ("bruce965", "Walkie Talkie - Roger Beep", "CC0", "https://cdn.freesound.org/previews/321/321906_1755779-hq.mp3"),
    367125: ("Jofae", "Air Hiss", "CC0", "https://cdn.freesound.org/previews/367/367125_6512973-hq.mp3"),
    406089: ("Yin_Yang_Jake007", "Hissing Sound.wav", "CC0", "https://cdn.freesound.org/previews/406/406089_7919598-hq.mp3"),
    422513: ("Nightflame", "Swinging staff whoosh (strong) 04.wav", "CC0", "https://cdn.freesound.org/previews/422/422513_3302499-hq.mp3"),
    426297: ("Diramus", "Mask breathing 1", "CC0", "https://cdn.freesound.org/previews/426/426297_5690194-hq.mp3"),
    435289: ("zazz.sound.design", "Cloth Rustle 3.wav", "CC0", "https://cdn.freesound.org/previews/435/435289_726853-hq.mp3"),
    435290: ("zazz.sound.design", "Cloth Rustle 2.wav", "CC0", "https://cdn.freesound.org/previews/435/435290_726853-hq.mp3"),
    438641: ("craigsmith", "G39-24-Steam Hiss.wav", "CC0", "https://cdn.freesound.org/previews/438/438641_2524442-hq.mp3"),
    453445: ("kyles", "hum electric transformer in large room2.flac", "CC0", "https://cdn.freesound.org/previews/453/453445_612689-hq.mp3"),
    454221: ("kyles", "thud impact wrestling ring heavy wrestler fall on mat +breath exhale.flac", "CC0", "https://cdn.freesound.org/previews/454/454221_612689-hq.mp3"),
    467700: ("LucasDuff", "insectoid monster clicking", "CC0", "https://cdn.freesound.org/previews/467/467700_8272463-hq.mp3"),
    477846: ("Astounded", "short-gas-leak.wav", "CC0", "https://cdn.freesound.org/previews/477/477846_10201334-hq.mp3"),
    522164: ("magnuswaker", "Radio Buzz / Squelch 1", "CC0", "https://cdn.freesound.org/previews/522/522164_11537497-hq.mp3"),
    541975: ("16bitstudios", "grappling hook", "CC0", "https://cdn.freesound.org/previews/541/541975_8915010-hq.mp3"),
    571004: ("xTokioBeatlex", "gas_mask_raw.wav", "CC0", "https://cdn.freesound.org/previews/571/571004_12224145-hq.mp3"),
    574208: ("mucky_pete7", "MONSTER BREATH 1.wav", "CC0", "https://cdn.freesound.org/previews/574/574208_8523091-hq.mp3"),
    588242: ("magnuswaker", "Laser Charge Up", "CC0", "https://cdn.freesound.org/previews/588/588242_11537497-hq.mp3"),
    590159: ("Greg_Surr", "Creaking Wood 7.wav", "CC0", "https://cdn.freesound.org/previews/590/590159_8198141-hq.mp3"),
    592573: ("magnuswaker", "Laser Charge Up (Stronger)", "CC0", "https://cdn.freesound.org/previews/592/592573_11537497-hq.mp3"),
    615667: ("henrikcederblad", "FOL-gas-leak-02.wav", "CC0", "https://cdn.freesound.org/previews/615/615667_1819746-hq.mp3"),
    688735: ("Cloud-10", "Heartbeat 97 BPM", "CC0", "https://cdn.freesound.org/previews/688/688735_10403690-hq.mp3"),
    718626: ("JoMungus", "Gas mask breathing", "CC0", "https://cdn.freesound.org/previews/718/718626_11865776-hq.mp3"),
    733891: ("velcronator", "Whoosh Triple", "CC0", "https://cdn.freesound.org/previews/733/733891_6703998-hq.mp3"),
    760245: ("LukaCafuka", "Walkie-talkie end of transmission", "CC0", "https://cdn.freesound.org/previews/760/760245_16236894-hq.mp3"),
    767046: ("ThabzMalik", "Young male’s heavy breathing", "CC0", "https://cdn.freesound.org/previews/767/767046_15764451-hq.mp3"),
    792318: ("randbsoundbites", "Grappling hook/gun extending & retracting", "CC0", "https://cdn.freesound.org/previews/792/792318_16968183-hq.mp3"),
    798077: ("lilmochabean24", "metal clanging sound", "CC0", "https://cdn.freesound.org/previews/798/798077_17180181-hq.mp3"),
    842171: ("AardsReal", "Basic Metal Clang Free", "CC0", "https://cdn.freesound.org/previews/842/842171_13307919-hq.mp3"),
    844287: ("randbsoundbites", "Heavy breathing", "CC0", "https://cdn.freesound.org/previews/844/844287_16968183-hq.mp3"),
    844329: ("NahuelMartinez", "Stone Slab Door Grinding - Heavy Rock Scrape (Mono)", "CC0", "https://cdn.freesound.org/previews/844/844329_17689204-hq.mp3"),
    853588: ("Wigglesworth", "Punches/hits", "CC0", "https://cdn.freesound.org/previews/853/853588_6775466-hq.mp3"),
    877805: ("gionui", "Slow Heartbeat - Deep Steady Pulse", "CC0", "https://cdn.freesound.org/previews/877/877805_19511840-hq.mp3"),
    881278: ("Qvantor", "EMP Blast", "CC0", "https://cdn.freesound.org/previews/881/881278_19512113-hq.mp3"),
    882941: ("Qvantor", "Warning Beep", "CC0", "https://cdn.freesound.org/previews/882/882941_19512113-hq.mp3"),
    883071: ("TommasoMotteran", "Heavy Breathing Loop - Male Running & Sprinting Sound Effect", "CC-BY", "https://cdn.freesound.org/previews/883/883071_18681946-hq.mp3"),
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


def encode(x: np.ndarray, out: str, q: int = 5, sr: int = SR):
    """MP3, mono; `sr` lower for sounds with nothing up high (rumbles, breath
    inside a helmet), which halves the file."""
    os.makedirs(os.path.dirname(out), exist_ok=True)
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "f32le", "-ar", str(SR), "-ac", "1", "-i", "-",
                    "-ar", str(sr), "-c:a", "libmp3lame", "-q:a", str(q), out], input=x.astype(np.float32).tobytes(), check=True)



def loop_cut(x: np.ndarray, spec: dict):
    """A seamless loop: `loop` seconds from `start`, its tail crossfaded (equal power) into its head."""
    s = int(spec.get("start", 0) * SR)
    n = int(spec["loop"] * SR)
    assert len(x) >= s + n + int(spec.get("xfade", 1.0) * SR), "loop runs past the recording"
    xf = int(spec.get("xfade", 1.0) * SR)
    y = x[s: s + n + xf].copy()
    k = np.linspace(0, np.pi / 2, xf)
    head = y[:xf] * np.sin(k) + y[n: n + xf] * np.cos(k)
    out = y[:n].copy()
    out[:xf] = head
    return out, None


def clip_cuts(x: np.ndarray, spec: dict):
    """
    A recording of many events (breaths, heartbeats, clicks) cut into clips
    of whole events: the sound above the floor is found in 30 ms windows,
    cuts fall in the quiet between events, and a clip runs on to the next
    quiet once it is at least `target` long. At most `n` clips, from `start`.
    """
    c = spec["clips"]
    s0 = int(c.get("start", 0) * SR)
    x = x[s0: s0 + int(c["end"] * SR)] if c.get("end") else x[s0:]
    w = int(0.03 * SR)
    env = np.sqrt(np.convolve(x * x, np.ones(w) / w, mode="same"))[::w]
    db = 20 * np.log10(env + 1e-9)
    floor, peak = np.percentile(db, 15), np.percentile(db, 98)
    on = db > floor + c.get("rel", 0.35) * (peak - floor)
    segs, s = [], None
    for k, v in enumerate(on):
        if v and s is None:
            s = k
        if not v and s is not None:
            if k - s >= c.get("min", 2):
                segs.append((s, k))
            s = None
    if len(segs) < 2:
        return []
    # Cut points: the middle of each quiet gap
    cuts = [max(0, segs[0][0] - 2)] + [(segs[i][1] + segs[i + 1][0]) // 2 for i in range(len(segs) - 1)] + [segs[-1][1] + 3]
    out, start = [], cuts[0]
    for b in cuts[1:]:
        if (b - start) * 0.03 >= c["target"]:
            if (b - start) * 0.03 <= c.get("max", 99):
                y = x[start * w: b * w].copy()
                f = min(len(y), int(0.02 * SR))
                y[:f] *= np.linspace(0, 1, f)
                y[len(y) - f:] *= np.linspace(1, 0, f)
                out.append(y)
            start = b
        if len(out) >= c.get("n", 6):
            break
    return out


def box(x: np.ndarray, w: int) -> np.ndarray:
    """A moving average, `w` samples wide (centred)."""
    c = np.concatenate([[0.0], np.cumsum(x, dtype=np.float64)])
    i = np.arange(len(x))
    lo, hi = np.clip(i - w // 2, 0, len(x)), np.clip(i + w // 2 + 1, 0, len(x))
    return ((c[hi] - c[lo]) / np.maximum(1, hi - lo)).astype(np.float32)


def gate(y: np.ndarray, depth_db: float) -> np.ndarray:
    """
    A gentle downward expander: the room tone between breaths taken down by
    up to `depth_db`, smoothly (a 6 dB knee under the threshold, the gain
    itself smoothed over 80 ms) so the breaths keep their tails.
    """
    env = np.sqrt(box(y * y, int(0.02 * SR))) + 1e-9
    db = 20 * np.log10(env)
    floor, peak = np.percentile(db, 10), np.percentile(db, 99)
    thr = floor + 0.3 * (peak - floor)
    att = np.clip((thr - db) / 6, 0, 1) * depth_db
    return y * box(10 ** (-att / 20), int(0.08 * SR))


def rms_level(y: np.ndarray, target_db: float) -> np.ndarray:
    """To a loudness (RMS while it sounds: the 30 ms frames within 20 dB of
    its loudest), the peak kept under -1 dBFS."""
    w = int(0.03 * SR)
    n = max(1, len(y) // w)
    pw = (y[: n * w].reshape(n, w) ** 2).mean(1) if len(y) >= w else np.array([np.mean(y * y)])
    r = np.sqrt(np.mean(pw[pw > pw.max() * 0.01])) + 1e-9
    y = y * (10 ** (target_db / 20) / r)
    pk = np.max(np.abs(y))
    return y * min(1.0, 10 ** (-1 / 20) / pk)


def cut(x: np.ndarray, spec: dict):
    """The note from just before its attack to the end of what is kept, faded; and where a swell peaks."""
    if spec.get("loop"):
        return loop_cut(x, spec)
    if spec.get("start") and not spec.get("loop"):
        x = x[int(spec["start"] * SR):]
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
    if rel.startswith("FS:"):
        return os.path.join(a.fs, rel[3:] + ".mp3"), "fs", rel[3:]
    if rel.startswith("OGA:"):
        return os.path.join(a.oga, rel[4:]), None, rel[4:]
    if rel.startswith("VCSL:"):
        return os.path.join(a.vcsl, rel[5:]), "sgossner/VCSL", rel[5:]
    return os.path.join(a.vsco, rel), "sgossner/VSCO-2-CE", rel


def fetch(a, rel: str):
    dst, repo, path = source(a, rel)
    if repo == "fs":
        if not os.path.exists(dst):
            os.makedirs(os.path.dirname(dst), exist_ok=True)
            subprocess.run(["curl", "-sSfL", "--retry", "3", "-o", dst, FREESOUND[int(path)][3]], check=True)
        return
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
    ap.add_argument("--fs", required=True, help="where the freesound previews are (or are fetched to)")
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
                assert not isinstance(f[-1], dict), "no per-file options on a glob"
                if a.fetch:
                    fetch(a, f[0])
                for i, m in enumerate(sorted(glob.glob(os.path.join(a.oga, f[0][4:])))):
                    files.append(("OGA:" + os.path.relpath(m, a.oga), f[1], i + 1) + tuple(f[3:]))
            else:
                files.append(f)
        for f in files:
            # A file may carry its own options (where to start, what to cut)
            opts = f[-1] if isinstance(f[-1], dict) else {}
            f = f[:-1] if opts else f
            fs = {**spec, **opts}
            rel, midi, rr = f[0], f[1], f[2]
            vel = f[3] if len(f) > 3 else 1.0
            if a.fetch:
                fetch(a, rel)
            x = decode(source(a, rel)[0])
            if fs.get("cuts"):
                # Hand-picked spans (whole breaths, whole strikes), each faded
                for s0, s1 in fs["cuts"]:
                    y = x[int(s0 * SR): int(s1 * SR)].copy()
                    assert len(y) > 0.9 * (s1 - s0) * SR, f"{rel}: span {s0}-{s1} runs past the recording"
                    if fs.get("reverse"):
                        y = y[::-1].copy()
                    if fs.get("gate"):
                        y = gate(y, fs["gate"])
                    k = min(len(y) // 2, int(fs.get("edge", 0.015) * SR))
                    y[:k] *= np.linspace(0, 1, k)
                    y[len(y) - k:] *= np.linspace(1, 0, k)
                    cuts.append((rel, midi, len(cuts) + 1, vel, y, None))
                continue
            if fs.get("clips"):
                for y in clip_cuts(x, fs):
                    cuts.append((rel, midi, len(cuts) + 1, vel, y, None))
                continue
            y, peak_at = cut(x, fs)
            cuts.append((rel, midi, rr if not fs.get("renumber") else len(cuts) + 1, vel, y, peak_at))
        assert cuts, f"{inst}: nothing cut"
        if spec.get("rms") is not None:
            # Levelled by loudness, each its own (breaths from different recordings)
            cuts = [(r, m, n, v, rms_level(y, spec["rms"]), p) for r, m, n, v, y, p in cuts]
            g = 1.0
        else:
            # One gain for the whole instrument: its loudest note peaks at -1 dBFS
            g = 10 ** (-1 / 20) / max(np.max(np.abs(c[4])) for c in cuts)
        zones = []
        for rel, midi, rr, vel, y, peak_at in cuts:
            folder = "sfx" if inst.startswith("fx_") else "score"
            name = f"{folder}/{inst}-{sci(midi) if midi is not None else 'x'}-{rr}{'' if vel == 1.0 else '-soft'}.mp3"
            out = os.path.join(a.out, name)
            encode(y * g, out, spec.get("q", 5), spec.get("sr", SR))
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
            "// Generated by tools/build-score-samples.py from CC0 and CC-BY recordings\n"
            "// (sources and credits in README_ASSETS.md). Do not edit by hand.\n\n"
            "/** One recorded note: its file, its pitch (MIDI, null for unpitched), its\n"
            " * round-robin take, its velocity layer (1 loud), and for a swell where it peaks. */\n"
            "export interface Zone {\n  url: string;\n  midi: number | null;\n  rr: number;\n  vel: number;\n  peakAt?: number;\n}\n\n"
            "export const SCORE_SAMPLES: Record<string, Zone[]> = {\n" + "\n".join(lines) + "\n};\n"
        )
    print(f"{total / 1024:.0f} KB, {seconds:.0f} s of audio", file=sys.stderr)


if __name__ == "__main__":
    main()
