import { events } from "../utils/EventBus";
import { footing } from "../core/Footing";
import { gameSettings } from "../core/GameSettings";
import { MODES, SIGNAL, cadence, degreeFreq, nextDegree, type Walk } from "../audio/MusicTheory";
import { Conductor, cueFor } from "../audio/FightScore";
import { ScorePlayer } from "../audio/ScorePlayer";
import { Explorer, exploreCue } from "../audio/ExploreScore";

/** The score's level on the music bus: under the weapons and the creatures (about -20 LUFS in a fight). */
const SCORE_LEVEL = 0.6;
/** The music between fights: about -26 LUFS, well under a fight's -20 and the effects. */
const EXPLORE_LEVEL = 1.6;
/** The music between fights loads first (it plays from the start)… */
const EXPLORE_FIRST = ["piano", "harp", "chimes", "bass_pad", "cello_pad"];
/** …then what a fight needs; the rest after. */
const SCORE_FIRST = ["bdrum", "timp_hit", "bass_spic", "cello_spic", "viola_spic", "tbn_stac", "tuba_stac", "horn_stac", "horn_sus", "crash", "swell"];

/** The reverb send on the open plain, and on a pit's floor. */
export const SPACE_OPEN = 0.12;
export const SPACE_DEEP = 0.5;

/** Where and how a recorded effect plays. */
interface FxOptions {
  pos?: { x: number; y: number; z: number } | null;
  falloff?: number;
  gain?: number;
  rate?: number;
  t?: number;
  vel?: number;
  dest?: AudioNode;
  /** Held this long, then released (0.35 s), or with `ramp` cut off (0.04 s). */
  dur?: number;
  /** Gain from ramp[0] to ramp[1] (× gain) over `dur`. */
  ramp?: [number, number];
}

class AudioManager {
  private ctx: AudioContext | null = null;
  private isInitialized = false;

  // Nodes
  private ambientGain: GainNode | null = null;
  private jetpackGain: GainNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private droneOsc1: OscillatorNode | null = null;
  private droneOsc2: OscillatorNode | null = null;
  private droneFilter: BiquadFilterNode | null = null;
  private windGain: GainNode | null = null;
  private windSrcs: AudioScheduledSourceNode[] = [];

  // Generative music: a sparse pentatonic arpeggio scheduled just ahead of
  // the clock; density and register shift with the act.
  private musicTimer: number | null = null;
  private musicAct = 0;
  private nextNoteTime = 0;
  // The melody's state: a scale degree that moves mostly by step, phrases
  // of a few notes with rests between, and the Signal now and then
  private mode = MODES[1];
  private walk: Walk = { degree: 4, lastLeap: 0 };
  private phraseLeft = 0;
  private motifIn = 75;
  private droneRoot = 55;

  // States
  private isJetpacking = false;

  // Everything heard through the air goes through `bus`, a lowpass that
  // closes when the suit runs out of air. What is inside the helmet (breath,
  // heartbeat, the suit's alarms, the HUD) goes straight out, clear.
  private bus: BiquadFilterNode | null = null;
  // The mixer: master over everything; music (drone, melody, fight beat)
  // and world effects into the air bus; the helmet's own sounds (breath,
  // heartbeat, alarms, the HUD) beside it, on the effects level
  private master: GainNode | null = null;
  private musicBus: GainNode | null = null;
  // Snapshots: what pause and death do to the mix (after the volume
  // settings, so those stay the player's)
  private sfxSnap: GainNode | null = null;
  private musicSnap: GainNode | null = null;
  private musicTone: BiquadFilterNode | null = null;
  private dead = false;
  private sfxBus: GainNode | null = null;
  private helmetBus: GainNode | null = null;
  // The space the sounds are in: one reverb both buses send into
  private spaceSend: GainNode | null = null;
  private spaceWet = -1;
  private get out(): AudioNode {
    return this.sfxBus ?? this.ctx!.destination;
  }
  private get musicOut(): AudioNode {
    return this.musicBus ?? this.ctx!.destination;
  }
  private get helmetOut(): AudioNode {
    return this.helmetBus ?? this.ctx!.destination;
  }
  // The fight score: recorded orchestra, conducted bar by bar from how hot
  // the fight is (FightScore), played from the samples (ScorePlayer)
  private fightBus: GainNode | null = null;
  private fightLevel = 0;
  private fightOn = false;
  private chapter = 1;
  private bossPhase = 0;
  private conductor = new Conductor();
  private score: ScorePlayer | null = null;
  private scoring = false;
  // The music between fights: a written solo voice over a bed of strings
  // (ExploreScore), on its own bus so a fight can duck it
  private explorer = new Explorer();
  private exploreBus: GainNode | null = null;
  private exploreDucked = false;
  private droneRetired = false;
  private droneDucked = false;
  private heartClock = 0;
  private lastMuffle = -1;

  constructor() {
    // Feel SFX are event-driven; every handler no-ops until init() runs
    // (which happens on the start-screen click, satisfying autoplay policy).
    events.on("player:footstep", (speed) => this.playFootstep(speed));
    events.on("player:land", (impactSpeed) =>
      this.playLanding(Math.min(1, impactSpeed / 20)),
    );
    events.on("player:jump", () => this.playJump());
    events.on("player:dodge", () => this.playDodge());
    events.on("player:mantle", (h) => this.playMantle(h));
    events.on("player:evaded", () => this.playEvade());
    events.on("pickup:collected", () => this.playPickup());
    events.on("datapad:collected", () => this.playDataChirp());
    events.on("beacon:collected", () => this.playBeaconActivate());
    // Every slam and eruption lands with a sound, where it lands
    events.on("brute:slam", (pos) => this.playSlam(pos));
    // Nothing keeps leaking behind the pause menu or after the run
    events.on("pause:changed", (paused) => paused && this.drainLeak(0));
    events.on("game:over", () => this.drainLeak(0));
    // Paused, the world holds its breath; dead, it stays muffled
    events.on("pause:changed", (paused) => this.snapshot(paused ? "pause" : "play"));
    events.on("game:over", () => {
      this.dead = true;
      this.snapshot("dead");
    });
    events.on("game:start", () => {
      this.dead = false;
      this.bossPhase = 0;
      this.snapshot("play");
    });
    // The Warden has its own cue, which follows its phases
    events.on("creature:surface", (_p, kind) => kind === "warden" && (this.bossPhase = Math.max(1, this.bossPhase)));
    events.on("warden:phase", (phase) => (this.bossPhase = phase));
    events.on("creature:shatter", (_p, kind) => kind === "warden" && (this.bossPhase = 0));
  }

  public init() {
    if (this.isInitialized) return;
    try {
      this.ctx = new (window.AudioContext || (window as any).webkitAudioContext)();
      this.isInitialized = true;
      this.bus = this.ctx.createBiquadFilter();
      this.bus.type = "lowpass";
      this.bus.frequency.value = 20000;
      this.bus.Q.value = 0.5;
      // The end of the chain: a gentle glue compressor, a limiter and a
      // soft clip, so a fight's pile-up never clips and the quiet sounds
      // have room to come up. The player's master volume comes after it,
      // so turning the game down doesn't change how it is limited.
      const pre = this.ctx.createGain();
      pre.gain.value = 0.7;
      const glue = this.ctx.createDynamicsCompressor();
      glue.threshold.value = -20;
      glue.knee.value = 8;
      glue.ratio.value = 2.5;
      glue.attack.value = 0.008;
      glue.release.value = 0.22;
      const limiter = this.ctx.createDynamicsCompressor();
      limiter.threshold.value = -3;
      limiter.knee.value = 0;
      limiter.ratio.value = 20;
      limiter.attack.value = 0.001;
      limiter.release.value = 0.06;
      const clip = this.ctx.createWaveShaper();
      const curve = new Float32Array(1024);
      for (let i = 0; i < curve.length; i++) curve[i] = Math.tanh(((i / (curve.length - 1)) * 2 - 1) * 1.2) / Math.tanh(1.2);
      clip.curve = curve;
      clip.oversample = "4x";
      this.master = this.ctx.createGain();
      pre.connect(glue);
      glue.connect(limiter);
      limiter.connect(clip);
      clip.connect(this.master);
      this.master.connect(this.ctx.destination);
      this.bus.connect(pre);
      this.musicBus = this.ctx.createGain();
      this.musicTone = this.ctx.createBiquadFilter();
      this.musicTone.type = "lowpass";
      this.musicTone.frequency.value = 20000;
      this.musicSnap = this.ctx.createGain();
      this.musicBus.connect(this.musicTone);
      this.musicTone.connect(this.musicSnap);
      this.musicSnap.connect(this.bus);
      this.sfxBus = this.ctx.createGain();
      this.sfxSnap = this.ctx.createGain();
      this.sfxBus.connect(this.sfxSnap);
      this.sfxSnap.connect(this.bus);
      this.helmetBus = this.ctx.createGain();
      this.helmetBus.connect(pre);
      // A sense of space. The world's sounds and the music send into one
      // reverb: a little on the open plain, a lot between the walls of a
      // pit. Only the mids go in (the kick and the drone stay dry and
      // tight); the helmet (breath, the suit's voice) never does.
      const space = this.ctx.createConvolver();
      space.buffer = this.impulse(2.6, 2.6);
      const lowCut = this.ctx.createBiquadFilter();
      lowCut.type = "highpass";
      lowCut.frequency.value = 220;
      const highCut = this.ctx.createBiquadFilter();
      highCut.type = "lowpass";
      highCut.frequency.value = 3800;
      this.spaceSend = this.ctx.createGain();
      this.spaceSend.gain.value = SPACE_OPEN;
      const musicSend = this.ctx.createGain();
      musicSend.gain.value = 0.3;
      this.sfxBus.connect(this.spaceSend);
      this.musicBus.connect(musicSend);
      this.spaceSend.connect(lowCut);
      musicSend.connect(lowCut);
      lowCut.connect(highCut);
      highCut.connect(space);
      space.connect(this.bus);
      this.fightBus = this.ctx.createGain();
      this.fightBus.gain.value = 0;
      this.fightBus.connect(this.musicBus);
      // The orchestra's hall: a short, bright room of its own, so the
      // recordings sit together (the dark space reverb is the planet's)
      const hall = this.ctx.createConvolver();
      hall.buffer = this.impulse(2.2, 3.4);
      const hallSend = this.ctx.createGain();
      hallSend.gain.value = 0.2;
      const hallLow = this.ctx.createBiquadFilter();
      hallLow.type = "highpass";
      hallLow.frequency.value = 160;
      this.fightBus.connect(hallSend);
      this.exploreBus = this.ctx.createGain();
      this.exploreBus.gain.value = EXPLORE_LEVEL;
      this.exploreBus.connect(this.musicBus);
      this.exploreBus.connect(hallSend);
      hallSend.connect(hallLow);
      hallLow.connect(hall);
      hall.connect(this.musicBus);
      this.score = new ScorePlayer(this.ctx, this.fightBus, `${import.meta.env.BASE_URL}assets/audio/`);
      const score = this.score;
      void score.load(EXPLORE_FIRST).then(() => score.load(SCORE_FIRST)).then(() => score.load());
      this.applyVolumes(true);
      
      this.setupJetpackNode();
    } catch (e) {
      console.warn("Web Audio API not supported", e);
    }
  }

  /**
   * A reverb's impulse: stereo noise (a different seed per ear, so it is
   * wide), a soft 12 ms onset so it never clicks, then an exponential tail.
   */
  private impulse(seconds: number, decay: number): AudioBuffer {
    const ctx = this.ctx!;
    const len = Math.floor(ctx.sampleRate * seconds);
    const buf = ctx.createBuffer(2, len, ctx.sampleRate);
    const onset = ctx.sampleRate * 0.012;
    for (let ch = 0; ch < 2; ch++) {
      const d = buf.getChannelData(ch);
      let seed = ch ? 7919 : 104729;
      for (let i = 0; i < len; i++) {
        seed = (seed * 16807) % 2147483647;
        const n = (seed / 2147483647) * 2 - 1;
        d[i] = n * Math.min(1, i / onset) * Math.pow(1 - i / len, decay);
      }
    }
    return buf;
  }

  /** How much of the world rings (0 dry … about 0.5 between pit walls). */
  public setSpace(wet: number) {
    if (!this.ctx || !this.spaceSend || Math.abs(wet - this.spaceWet) < 0.01) return;
    this.spaceWet = wet;
    this.spaceSend.gain.setTargetAtTime(wet, this.ctx.currentTime, 0.5);
  }

  /**
   * The volume settings changed (or the context just started). Sliders are
   * linear to the ear, not to the signal: half way is about a quarter of
   * the power, which is how loudness is heard.
   */
  public applyVolumes(now = false) {
    if (!this.ctx || !this.master || !this.musicBus || !this.sfxBus || !this.helmetBus) return;
    const t = this.ctx.currentTime;
    const curve = (v: number) => Math.pow(Math.min(1, Math.max(0, v)), 1.7);
    const set = (g: GainNode, v: number) => (now ? g.gain.setValueAtTime(curve(v), t) : g.gain.setTargetAtTime(curve(v), t, 0.03));
    set(this.master, gameSettings.masterVolume);
    set(this.musicBus, gameSettings.musicVolume);
    set(this.sfxBus, gameSettings.effectsVolume);
    set(this.helmetBus, gameSettings.effectsVolume);
  }

  // A toxic vent's hiss, louder the closer the nearest one is
  private hissGain: GainNode | null = null;
  private hissSrc: AudioScheduledSourceNode | null = null;
  private hissRecorded = false;
  private hissLevel = -1;
  public ventHiss(level: number) {
    if (!this.ctx) return;
    if (!this.hissGain) {
      if (level <= 0) return;
      this.hissGain = this.ctx.createGain();
      this.hissGain.gain.value = 0;
      this.hissGain.connect(this.out);
    }
    // A recorded steam vent (looped) once it has loaded; filtered noise until then
    if (!this.hissRecorded) {
      const l = this.loopFx("fx_vent_hiss", this.hissGain, 1.7);
      if (l) {
        this.hissRecorded = true;
        this.hissSrc?.stop();
        this.hissSrc = l.src;
      }
    }
    if (!this.hissSrc) {
      const noise = this.getNoiseBuffer();
      if (!noise) return;
      const src = this.ctx.createBufferSource();
      src.buffer = noise;
      src.loop = true;
      src.playbackRate.value = 0.9;
      const hp = this.ctx.createBiquadFilter();
      hp.type = "highpass";
      hp.frequency.value = 1400;
      const bp = this.ctx.createBiquadFilter();
      bp.type = "bandpass";
      bp.frequency.value = 3200;
      bp.Q.value = 0.6;
      src.connect(hp);
      hp.connect(bp);
      bp.connect(this.hissGain);
      src.start();
      this.hissSrc = src;
    }
    if (Math.abs(level - this.hissLevel) < 0.01) return;
    this.hissLevel = level;
    this.hissGain.gain.setTargetAtTime(0.06 * level * level, this.ctx.currentTime, 0.25);
  }

  public startAmbientDrone() {
    if (!this.ctx) return;

    // Create a deep, low frequency drone with layered oscillators
    const osc1 = this.ctx.createOscillator();
    const osc2 = this.ctx.createOscillator();

    osc1.type = 'sine';
    osc2.type = 'triangle';

    osc1.frequency.value = this.droneRoot; // the chapter's root
    osc2.frequency.value = this.droneRoot + 0.5; // slight detune for phasing

    this.ambientGain = this.ctx.createGain();
    this.ambientGain.gain.value = 0.15; // Keep it subtle

    // Lowpass filter to make it distant
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 200;

    // Keep handles so the drone can retune per act
    this.droneOsc1 = osc1;
    this.droneOsc2 = osc2;
    this.droneFilter = filter;
    
    // LFO for volume pulsing
    const lfo = this.ctx.createOscillator();
    lfo.type = 'sine';
    lfo.frequency.value = 0.1; // Very slow pulse
    const lfoGain = this.ctx.createGain();
    lfoGain.gain.value = 0.05;
    
    lfo.connect(lfoGain);
    lfoGain.connect(this.ambientGain.gain);
    
    osc1.connect(filter);
    osc2.connect(filter);
    filter.connect(this.ambientGain);
    this.ambientGain.connect(this.musicOut);
    
    osc1.start();
    osc2.start();
    lfo.start();
    this.startMusic();
  }

  /**
   * The melody over the drone: phrases of three to six notes that move
   * mostly by step and end on a chord tone, rests between them, and every
   * minute or two the Signal motif. (It used to be a note picked at random
   * from five, forever: wind chimes nobody heard after three minutes.)
   */
  private startMusic() {
    if (!this.ctx || this.musicTimer !== null) return;
    this.nextNoteTime = this.ctx.currentTime + 2;
    this.musicTimer = window.setInterval(() => this.scheduleMusic(), 200);
  }

  /** Pick the chapter's voice (call before or after the audio starts). */
  public setChapterMusic(chapter: number) {
    this.chapter = chapter;
    this.explorer.setChapter(chapter);
    this.mode = MODES[chapter] ?? MODES[1];
    this.droneRoot = this.mode.drone;
    if (this.ctx && this.droneOsc1 && this.droneOsc2) {
      const t = this.ctx.currentTime;
      this.droneOsc1.frequency.linearRampToValueAtTime(this.droneRoot, t + 3);
      this.droneOsc2.frequency.linearRampToValueAtTime(this.droneRoot + 0.5, t + 3);
    }
  }

  private scheduleMusic() {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    // Once the recordings are in, the written music takes over from the
    // bells and the oscillator drone
    if (this.score && this.exploreBus && this.explorer.instruments.every((i) => this.score!.has(i))) {
      this.retireDrone();
      const evs = this.explorer.update(now, now + 0.8, { tone: this.musicAct, resting: this.conductor.playing });
      for (const ev of evs) this.score.play(ev, { bus: this.exploreBus });
      this.conductScore(now);
      return;
    }
    // After a stall (a background tab) start from now, not in a burst
    if (this.nextNoteTime < now) this.nextNoteTime = now + 0.1;
    const tone = this.musicAct;
    const gap = [0.9, 0.6, 0.42][tone] ?? 0.9;
    // The melody rests while the orchestra plays, and comes back after
    if (this.conductor.playing) this.nextNoteTime = Math.max(this.nextNoteTime, now + 3);
    while (this.nextNoteTime < now + 0.7) {
      if (this.phraseLeft <= 0) {
        // Between phrases: a rest, longer when calm
        const rest = tone === 0 ? 4 + Math.random() * 6 : tone === 1 ? 2 + Math.random() * 3 : 1.5 + Math.random() * 1.5;
        this.nextNoteTime += rest;
        this.motifIn -= rest;
        if (this.motifIn <= 0) {
          this.motifIn = 60 + Math.random() * 60;
          this.nextNoteTime += this.playMotif(this.nextNoteTime, 0.62, 0.05);
          continue;
        }
        this.phraseLeft = 3 + Math.floor(Math.random() * 4);
        continue;
      }
      this.walk.degree = nextDegree(this.walk, Math.random);
      this.phraseLeft--;
      if (this.phraseLeft === 0) {
        // A phrase comes to rest on a chord tone (root, third, fifth)
        this.walk.degree = cadence(this.walk.degree);
      }
      this.playBell(degreeFreq(this.mode, this.walk.degree), this.nextNoteTime, 0.045);
      if (Math.random() < 0.15) this.playBell(degreeFreq(this.mode, this.walk.degree + 2), this.nextNoteTime + 0.05, 0.02);
      const span = gap * (0.75 + Math.random() * 0.5);
      this.nextNoteTime += span;
      this.motifIn -= span;
    }

    this.conductScore(now);
  }

  /**
   * The fight score: the conductor reads the fight a bar at a time (on,
   * how hot, the Warden's phase) and the player plays what it writes.
   */
  private conductScore(now: number) {
    if (!this.score || !this.fightBus) return;
    this.conductor.setCue(cueFor(this.chapter, this.bossPhase > 0));
    const wasPlaying = this.conductor.playing;
    const cue = this.conductor.cueName;
    const evs = this.conductor.update(now, now + 0.5, { on: this.fightOn, intensity: this.fightLevel, phase: this.bossPhase });
    if (!wasPlaying && this.conductor.playing) {
      this.fightBus.gain.cancelScheduledValues(now);
      this.fightBus.gain.setValueAtTime(SCORE_LEVEL * this.conductor.gain, now);
      this.scoring = true;
    } else if (cue !== this.conductor.cueName) {
      this.fightBus.gain.setTargetAtTime(SCORE_LEVEL * this.conductor.gain, now, 0.3);
    }
    for (const ev of evs) this.score.play(ev);
  }

  /**
   * A recorded effect, if it has loaded: at `pos` (placed and fading with
   * distance) or in the player's own ears. False means play the synthesised
   * stand-in instead, so the game is never silent while recordings load.
   */
  private fx(inst: string, o: FxOptions = {}): boolean {
    return this.fxLen(inst, o) > 0;
  }

  /** As `fx`, and how long the recording sounds (seconds; 0 when it did not play). */
  private fxLen(inst: string, o: FxOptions = {}): number {
    const s = this.score;
    if (!this.ctx || !s?.has(inst)) return 0;
    const dest = o.dest ?? (o.pos ? this.spot(o.pos, o.falloff ?? 16) : this.out);
    return s.play({ inst, midi: null, t: o.t ?? this.ctx.currentTime, vel: o.vel ?? 1, dur: o.dur, ramp: o.ramp }, { dest, gain: o.gain ?? 0.5, rate: o.rate });
  }

  /**
   * A recorded loop (a vent, a machine, the storm), running into `dest`
   * through its own gain (`trim`, which brings it to the level the filtered
   * noise it replaces was set to), from a random point in it so two never
   * line up. Null until it has loaded.
   */
  private loopFx(inst: string, dest: AudioNode, trim = 1, rate = 1): { src: AudioBufferSourceNode; gain: GainNode } | null {
    const l = this.ctx ? this.score?.loopable(inst) : null;
    if (!l || !this.ctx) return null;
    const ctx = this.ctx;
    const src = ctx.createBufferSource();
    src.buffer = l.buf;
    src.loop = true;
    src.loopStart = l.start;
    src.loopEnd = l.end;
    src.playbackRate.value = rate;
    const gain = ctx.createGain();
    gain.gain.value = trim;
    src.connect(gain);
    gain.connect(dest);
    src.start(ctx.currentTime, l.start + Math.random() * (l.end - l.start) * 0.9);
    return { src, gain };
  }

  /** A small random spread of playback rate, so no two are quite the same. */
  private vary(spread = 0.08): number {
    return 1 + (Math.random() * 2 - 1) * spread;
  }

  /** The recorded bed replaces the oscillator drone, which fades out and stops. */
  private retireDrone() {
    if (this.droneRetired || !this.ctx) return;
    this.droneRetired = true;
    const t = this.ctx.currentTime;
    if (this.ambientGain) {
      this.ambientGain.gain.cancelScheduledValues(t);
      this.ambientGain.gain.setTargetAtTime(0, t, 1.2);
    }
    for (const o of [this.droneOsc1, this.droneOsc2]) o?.stop(t + 8);
    this.droneOsc1 = this.droneOsc2 = null;
  }

  /** The score stops at once (the run ended, or a menu): its tail fades. */
  private stopScore() {
    if (!this.scoring || !this.ctx || !this.fightBus) return;
    this.scoring = false;
    this.conductor.stop();
    this.fightBus.gain.setTargetAtTime(0, this.ctx.currentTime, 0.25);
  }

  /** Test hook: what the score is doing. */
  public scoreState() {
    return { playing: this.conductor.playing, cue: this.conductor.cueName, layer: this.conductor.layer, boss: this.bossPhase };
  }

  /**
   * Render tick: the fight score follows the fight (on, and how hot, 0–1),
   * and running out of air closes in: a heartbeat under 30% that quickens,
   * and under 15% the world goes muffled. `live` is false on menus and
   * after the run; `paused` holds the score where it is.
   */
  public updateLayers(delta: number, fight: number, o2: number, live: boolean, fightOn = fight > 0.05, paused = false) {
    if (!this.ctx || !this.bus || !this.fightBus) return;
    const t = this.ctx.currentTime;
    this.fightLevel = live ? fight : 0;
    this.fightOn = live && fightOn;
    this.conductor.hold(paused, t);
    if (!live && !paused) this.stopScore();
    // The drone steps back while the orchestra plays (its pedal would fight
    // the score's harmony)
    const duck = this.conductor.playing;
    if (this.ambientGain && !this.droneRetired && duck !== this.droneDucked) {
      this.droneDucked = duck;
      this.ambientGain.gain.setTargetAtTime(duck ? 0.05 : 0.15, t, 0.8);
    }
    if (this.exploreBus && duck !== this.exploreDucked) {
      this.exploreDucked = duck;
      this.exploreBus.gain.setTargetAtTime(EXPLORE_LEVEL * (duck ? 0.3 : 1), t, duck ? 0.6 : 2.5);
    }
    const muffle = live ? Math.min(1, Math.max(0, (0.15 - o2) / 0.12)) : 0;
    if (!this.dead && Math.abs(muffle - this.lastMuffle) > 0.01) {
      this.lastMuffle = muffle;
      this.bus.frequency.setTargetAtTime(20000 * Math.pow(650 / 20000, muffle), t, 0.4);
    }
    const low = live ? Math.min(1, Math.max(0, (0.3 - o2) / 0.25)) : 0;
    if (low <= 0) {
      this.heartClock = 0;
      return;
    }
    this.heartClock -= delta;
    if (this.heartClock <= 0) {
      this.heartClock = 60 / (70 + 70 * low);
      this.playHeartbeat(0.25 + 0.75 * low);
    }
  }

  /** Lub-dub, felt more than heard (with an overtone for small speakers). */
  private playHeartbeat(level: number) {
    if (!this.ctx) return;
    // A recorded heartbeat, in the helmet with you
    if (this.fx("fx_heart", { dest: this.helmetOut, gain: 0.5 * level, rate: this.vary(0.03) })) return;
    const t = this.ctx.currentTime;
    [0, 0.16].forEach((d, i) => {
      const s = t + d;
      const peak = (i ? 0.13 : 0.19) * level;
      for (const [type, f0, f1, mul] of [["sine", 64, 40, 1], ["triangle", 128, 80, 0.35]] as const) {
        const o = this.ctx!.createOscillator();
        const g = this.ctx!.createGain();
        o.type = type;
        o.frequency.setValueAtTime(i ? f0 * 0.85 : f0, s);
        o.frequency.exponentialRampToValueAtTime(f1, s + 0.12);
        g.gain.setValueAtTime(0.0001, s);
        g.gain.linearRampToValueAtTime(peak * mul, s + 0.012);
        g.gain.exponentialRampToValueAtTime(0.001, s + 0.17);
        o.connect(g);
        g.connect(this.helmetOut);
        o.start(s);
        o.stop(s + 0.18);
      }
    });
  }

  /**
   * A glass bell: a sine carrier struck by a modulator 3.5 times its
   * frequency, the strike fading out of it over a second (FM).
   */
  private playBell(freq: number, t: number, peak: number) {
    if (!this.ctx) return;
    const ctx = this.ctx;
    const car = ctx.createOscillator();
    const mod = ctx.createOscillator();
    const depth = ctx.createGain();
    const g = ctx.createGain();
    car.frequency.value = freq;
    mod.frequency.value = freq * 3.5;
    const dev = this.mode.bright * freq * 3.5;
    depth.gain.setValueAtTime(dev, t);
    depth.gain.exponentialRampToValueAtTime(Math.max(1, dev * 0.01), t + 1.2);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(peak, t + 0.006);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 2.4);
    mod.connect(depth);
    depth.connect(car.frequency);
    car.connect(g);
    g.connect(this.musicOut);
    car.start(t);
    mod.start(t);
    car.stop(t + 2.5);
    mod.stop(t + 2.5);
  }

  /** The Signal motif in the chapter's mode; returns how long it lasts. */
  private playMotif(t: number, beat: number, peak: number, notes = SIGNAL.degrees.length): number {
    let at = t;
    for (let i = 0; i < notes; i++) {
      this.playBell(degreeFreq(this.mode, SIGNAL.degrees[i]), at, peak);
      at += SIGNAL.beats[i] * beat;
    }
    return at - t + 0.4;
  }

  /**
   * Music for a story beat: an objective done is the Signal's opening,
   * quick and bright; a new act is a low boom under the whole motif.
   */
  public playStinger(kind: "objective" | "act") {
    if (!this.ctx) return;
    const t = this.ctx.currentTime + 0.05;
    if (this.recordedStinger(kind, t)) return;
    if (kind === "objective") {
      this.playMotif(t, 0.32, 0.06, 3);
      return;
    }
    const boom = this.ctx.createOscillator();
    const bg = this.ctx.createGain();
    boom.frequency.setValueAtTime(48, t);
    boom.frequency.exponentialRampToValueAtTime(38, t + 1.2);
    bg.gain.setValueAtTime(0.25, t);
    bg.gain.exponentialRampToValueAtTime(0.0001, t + 1.3);
    boom.connect(bg);
    bg.connect(this.musicOut);
    boom.start(t);
    boom.stop(t + 1.35);
    this.playMotif(t + 0.35, 0.45, 0.05);
    this.motifIn = 70 + Math.random() * 50; // just heard it
  }

  public playScannerPing() {
    if (!this.ctx) return;
    if (this.fx("fx_sonar", { dest: this.helmetOut, gain: 0.3 })) return;
    
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    
    osc.type = 'sine';
    osc.frequency.setValueAtTime(880, this.ctx.currentTime); // High pitch ping
    osc.frequency.exponentialRampToValueAtTime(110, this.ctx.currentTime + 0.5);
    
    gain.gain.setValueAtTime(0.16, this.ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.01, this.ctx.currentTime + 0.8);
    
    // Add delay/echo
    const delay = this.ctx.createDelay();
    delay.delayTime.value = 0.3;
    const feedback = this.ctx.createGain();
    feedback.gain.value = 0.3;
    
    delay.connect(feedback);
    feedback.connect(delay);
    
    osc.connect(gain);
    gain.connect(this.out);
    gain.connect(delay);
    delay.connect(this.out);
    
    osc.start();
    osc.stop(this.ctx.currentTime + 1.0);
  }

  private setupJetpackNode() {
    if (!this.ctx) return;
    
    // Brown noise generator (simulating deep rushing thrust)
    const bufferSize = this.ctx.sampleRate * 2;
    const buffer = this.ctx.createBuffer(1, bufferSize, this.ctx.sampleRate);
    const output = buffer.getChannelData(0);
    
    let lastOut = 0;
    for (let i = 0; i < bufferSize; i++) {
      const white = Math.random() * 2 - 1;
      output[i] = (lastOut + (0.02 * white)) / 1.02; // Brown noise algorithm
      lastOut = output[i];
      output[i] *= 3.5; // Compensate for low volume
    }
    
    const noise = this.ctx.createBufferSource();
    noise.buffer = buffer;
    noise.loop = true;
    
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 400; // Muffled rumbling
    
    this.jetpackGain = this.ctx.createGain();
    this.jetpackGain.gain.value = 0; // Starts silent
    
    noise.connect(filter);
    filter.connect(this.jetpackGain);
    this.jetpackGain.connect(this.out);
    
    noise.start();
  }

  public setJetpackActive(active: boolean) {
    if (!this.ctx || !this.jetpackGain || this.isJetpacking === active) return;
    this.recordedThruster();
    
    this.isJetpacking = active;
    
    // In Web Audio API, cancelScheduledValues stops previously scheduled ramps
    if (active) {
      this.jetpackGain.gain.cancelScheduledValues(this.ctx.currentTime);
      this.jetpackGain.gain.setTargetAtTime(0.6, this.ctx.currentTime, 0.1);
    } else {
      this.jetpackGain.gain.cancelScheduledValues(this.ctx.currentTime);
      this.jetpackGain.gain.setTargetAtTime(0.0, this.ctx.currentTime, 0.2);
    }
  }

  /**
   * Once the recording is in, the jetpack is a real thruster's roar (looped
   * seamlessly), lowpassed so it sits behind the helmet, over the old
   * brown-noise rumble kept low as its body.
   */
  private thrusterOn = false;
  private recordedThruster() {
    if (this.thrusterOn || !this.ctx || !this.jetpackGain) return;
    const l = this.score?.loopable("fx_thruster");
    if (!l) return;
    this.thrusterOn = true;
    const src = this.ctx.createBufferSource();
    src.buffer = l.buf;
    src.loop = true;
    src.loopStart = l.start;
    src.loopEnd = l.end;
    const lp = this.ctx.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.value = 3200;
    const g = this.ctx.createGain();
    g.gain.value = 0.32;
    src.connect(lp);
    lp.connect(g);
    g.connect(this.jetpackGain);
    src.start(this.ctx.currentTime, l.start);
  }

  // --- Region ambience ---
  private amb: {
    wind: GainNode;
    windLp: BiquadFilterNode;
    whistle: GainNode;
    whistleBp: BiquadFilterNode;
    pit: GainNode;
    hum: GainNode;
    humPan: StereoPannerNode;
    /** The synthesised pit and machine beds, faded out once the recordings play. */
    pitSynth: GainNode;
    humSynth: GainNode;
    synth: AudioScheduledSourceNode[];
  } | null = null;
  private gust = 0.8;
  private gustTarget = 0.8;
  private gustIn = 0;
  private creakIn = 4;
  private shimmerIn = 1;

  /**
   * The place, every frame: `wind` (0–1) on the open ground, gusting on a
   * slow random wander rather than a sine; `whistle` (0–1) high up; `pit`
   * (0–1) down in a sinkhole or crater, a resonance of the rock with
   * creaks off its walls; the loudest running machine in earshot, humming
   * from where it stands; and near crystal, a shimmer of glassy rings.
   */
  public setAmbience(
    dt: number,
    a: {
      at: { x: number; y: number; z: number };
      wind: number;
      whistle: number;
      pit: number;
      machine: { pos: { x: number; y: number; z: number }; gain: number } | null;
      crystal: { pos: { x: number; y: number; z: number }; near: number } | null;
    },
  ) {
    if (!this.ctx) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    if (!this.amb) {
      const buffer = this.getNoiseBuffer();
      if (!buffer) return;
      const noise = () => {
        const s = ctx.createBufferSource();
        s.buffer = buffer;
        s.loop = true;
        s.loopStart = Math.random() * 0.1;
        s.start();
        return s;
      };
      const quiet = () => {
        const g = ctx.createGain();
        g.gain.value = 0.0001;
        g.connect(this.out);
        return g;
      };
      // Open-air wind: low-passed noise
      const wind = quiet();
      const windLp = ctx.createBiquadFilter();
      windLp.type = "lowpass";
      windLp.frequency.value = 500;
      noise().connect(windLp);
      windLp.connect(wind);
      // A whistle over ridges and high ground
      const whistle = quiet();
      const whistleBp = ctx.createBiquadFilter();
      whistleBp.type = "bandpass";
      whistleBp.Q.value = 14;
      whistleBp.frequency.value = 1500;
      noise().connect(whistleBp);
      whistleBp.connect(whistle);
      // The pit: the rock's resonance (two close sub tones beating) over a rumble
      const pit = quiet();
      const pitSynth = ctx.createGain();
      pitSynth.connect(pit);
      const synth: AudioScheduledSourceNode[] = [];
      for (const f of [41, 41.7]) {
        const o = ctx.createOscillator();
        o.frequency.value = f;
        const og = ctx.createGain();
        og.gain.value = 0.5;
        o.connect(og);
        og.connect(pitSynth);
        o.start();
        synth.push(o);
      }
      const rumble = ctx.createBiquadFilter();
      rumble.type = "lowpass";
      rumble.frequency.value = 160;
      const rumbleSrc = noise();
      rumbleSrc.connect(rumble);
      rumble.connect(pitSynth);
      synth.push(rumbleSrc);
      // Machinery: mains hum and its harmonics, and air moving through a handler
      const humPan = ctx.createStereoPanner();
      humPan.connect(this.out);
      const hum = ctx.createGain();
      hum.gain.value = 0.0001;
      hum.connect(humPan);
      const humSynth = ctx.createGain();
      humSynth.connect(hum);
      for (const [f, type, level] of [
        [60, "sine", 0.5],
        [60.4, "sine", 0.3],
        [120, "triangle", 0.22],
        [180, "sine", 0.1],
      ] as const) {
        const o = ctx.createOscillator();
        o.type = type;
        o.frequency.value = f;
        const og = ctx.createGain();
        og.gain.value = level;
        o.connect(og);
        og.connect(humSynth);
        o.start();
        synth.push(o);
      }
      const air = ctx.createBiquadFilter();
      air.type = "bandpass";
      air.frequency.value = 900;
      air.Q.value = 0.9;
      const airGain = ctx.createGain();
      airGain.gain.value = 0.35;
      const airSrc = noise();
      airSrc.connect(air);
      air.connect(airGain);
      airGain.connect(humSynth);
      synth.push(airSrc);
      this.amb = { wind, windLp, whistle, whistleBp, pit, hum, humPan, pitSynth, humSynth, synth };
    }
    const A = this.amb;
    this.recordedWind();
    this.recordedBeds();

    this.gustIn -= dt;
    if (this.gustIn <= 0) {
      this.gustIn = 2 + Math.random() * 4;
      this.gustTarget = 0.45 + Math.random() * 0.75;
    }
    this.gust += (this.gustTarget - this.gust) * Math.min(1, dt * 0.6);

    A.wind.gain.setTargetAtTime(0.0001 + 0.05 * a.wind * this.gust, t, 0.3);
    A.windLp.frequency.setTargetAtTime(260 + 560 * this.gust * a.wind, t, 0.3);
    A.whistle.gain.setTargetAtTime(0.0001 + 0.9 * a.whistle * this.gust, t, 0.4);
    A.whistleBp.frequency.setTargetAtTime(1250 + 550 * this.gust, t, 0.5);
    A.pit.gain.setTargetAtTime(0.0001 + 0.08 * a.pit, t, 0.6);
    if (a.machine) {
      A.hum.gain.setTargetAtTime(0.0001 + 0.05 * Math.min(1, a.machine.gain), t, 0.3);
      A.humPan.pan.setTargetAtTime(this.panOf(a.machine.pos), t, 0.1);
    } else {
      A.hum.gain.setTargetAtTime(0.0001, t, 0.5);
    }

    // Down in a pit, now and then the rock creaks somewhere off the walls
    if (a.pit > 0.3) {
      this.creakIn -= dt;
      if (this.creakIn <= 0) {
        this.creakIn = 3 + Math.random() * 6;
        const ang = Math.random() * Math.PI * 2;
        const r = 12 + Math.random() * 8;
        this.playCreak({ x: a.at.x + Math.cos(ang) * r, y: a.at.y + (Math.random() - 0.5) * 6, z: a.at.z + Math.sin(ang) * r }, a.pit);
      }
    }
    // Near crystal, a shimmer: more often the closer you are
    if (a.crystal && a.crystal.near > 0) {
      this.shimmerIn -= dt * (0.4 + 2.2 * a.crystal.near);
      if (this.shimmerIn <= 0) {
        this.shimmerIn = 0.6 + Math.random() * 1.2;
        const c = a.crystal.pos;
        this.playShimmer({ x: c.x + (Math.random() - 0.5) * 3, y: c.y + Math.random() * 1.5, z: c.z + (Math.random() - 0.5) * 3 });
      }
    }
  }

  /**
   * The open-air wind becomes two field recordings, each looped seamlessly
   * and panned apart, under the same gusting gain and filter (the filtered
   * noise is kept, much lower, for the gusts' edge).
   */
  private windRecorded = false;
  private recordedWind() {
    if (this.windRecorded || !this.ctx || !this.amb) return;
    const a = this.score?.loopable("fx_wind");
    const b = this.score?.loopable("fx_wind");
    if (!a || !b) return;
    this.windRecorded = true;
    const ctx = this.ctx;
    [a, b].forEach((l, i) => {
      const src = ctx.createBufferSource();
      src.buffer = l.buf;
      src.loop = true;
      src.loopStart = l.start;
      src.loopEnd = l.end;
      const pan = ctx.createStereoPanner();
      pan.pan.value = i ? 0.45 : -0.45;
      const g = ctx.createGain();
      // The recordings sit about 18 dB under full scale; brought up to the bed's level
      g.gain.value = 7;
      src.connect(g);
      g.connect(pan);
      // After the low-pass: the gusts open and close it as before
      pan.connect(this.amb!.windLp);
      src.start(ctx.currentTime, l.start + i * 7);
    });
  }

  /**
   * The pit and the machines become recordings: the earth rumbling (low-
   * passed, so it is felt in the rock rather than heard as a roar) and a
   * transformer humming in a big room. The oscillators fade out and stop.
   */
  private bedsRecorded = false;
  private recordedBeds() {
    if (this.bedsRecorded || !this.ctx || !this.amb || !this.score?.has("fx_pit") || !this.score.has("fx_hum")) return;
    this.bedsRecorded = true;
    const ctx = this.ctx;
    const A = this.amb;
    const t = ctx.currentTime;
    const lp = ctx.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.value = 260;
    lp.connect(A.pit);
    this.loopFx("fx_pit", lp, 1.2);
    this.loopFx("fx_hum", A.hum, 1.6);
    A.pitSynth.gain.setTargetAtTime(0, t, 0.5);
    A.humSynth.gain.setTargetAtTime(0, t, 0.5);
    for (const s of A.synth) s.stop(t + 3);
    A.synth = [];
  }

  /** Left–right placement of a point as heard from the camera (−1 … 1). */
  private panOf(pos: { x: number; y: number; z: number }): number {
    const e = this.ear;
    const dx = pos.x - e.x;
    const dy = pos.y - e.y;
    const dz = pos.z - e.z;
    const d = Math.hypot(dx, dy, dz) || 1;
    return Math.max(-1, Math.min(1, ((dx * e.rx + dy * e.ry + dz * e.rz) / d) * 0.85));
  }

  /** Rock under strain: a resonant groan that bends upward, off a wall. */
  private playCreak(pos: { x: number; y: number; z: number }, depth: number) {
    const ctx = this.ctx!;
    // Recorded: a creak an octave down (a groan of rock, not of wood), or a slab grinding
    const dest = this.spot(pos, 30);
    if (
      Math.random() < 0.55
        ? this.fx("fx_creak", { dest, gain: 0.22 * depth, rate: 0.5 + Math.random() * 0.15 })
        : this.fx("fx_grind", { dest, gain: 0.16 * depth, rate: 0.85 * this.vary(0.08) })
    )
      return;
    const buffer = this.getNoiseBuffer();
    if (!buffer) return;
    const t = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.loop = true;
    const bp = ctx.createBiquadFilter();
    bp.type = "bandpass";
    bp.Q.value = 9;
    const f = 420 + Math.random() * 380;
    bp.frequency.setValueAtTime(f, t);
    bp.frequency.exponentialRampToValueAtTime(f * (1.5 + Math.random() * 0.6), t + 0.35);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.35 * depth, t + 0.08);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.45);
    src.connect(bp);
    bp.connect(g);
    g.connect(dest);
    src.start(t);
    src.stop(t + 0.5);
  }

  /** A glassy ring off crystal close by, with the partial glass has. */
  private playShimmer(pos: { x: number; y: number; z: number }) {
    const ctx = this.ctx!;
    const t = ctx.currentTime;
    const dest = this.spot(pos, 16);
    // A hand chime an octave up, on a note of the chapter's mode, barely there
    if (this.score?.has("chimes")) {
      const tonic = 60 + ((((Math.round(69 + 12 * Math.log2(this.mode.root / 440)) - 60) % 12) + 12) % 12);
      const step = this.mode.steps[[0, 2, 4, 4, 6][Math.floor(Math.random() * 5)] % this.mode.steps.length];
      this.score.play({ inst: "chimes", midi: tonic + step, t, vel: 0.5 + Math.random() * 0.3 }, { dest, rate: 2, gain: 0.03 });
      return;
    }
    const f0 = 2200 + Math.random() * 2400;
    for (const [mult, peak] of [[1, 0.012], [2.76, 0.004]] as const) {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = "sine";
      o.frequency.value = f0 * mult;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(peak, t + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.6);
      o.connect(g);
      g.connect(dest);
      o.start(t);
      o.stop(t + 0.62);
    }
  }

  // --- The Heart's breath (Chapter 4) ---
  private breath: {
    gain: GainNode;
    body: BiquadFilterNode;
    whistle: BiquadFilterNode;
    whistleGain: GainNode;
    feed: GainNode;
    src: AudioScheduledSourceNode | null;
    recorded: boolean;
  } | null = null;
  private breathPhase = "lull";

  /**
   * The wind of the Heart's breath, every frame: `felt` is what reaches the
   * player (0–1, after distance and the lee of rock), `strength` the gust
   * itself. A body of wind follows what you feel, with a roar of the
   * distant gust under it even in shelter; at full strength a whistle
   * rides on top; and each breath begins with a low swell you feel more
   * than hear.
   */
  public setBreath(felt: number, strength: number, phase: string) {
    if (!this.ctx) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    if (!this.breath) {
      if (strength <= 0 && felt <= 0) return;
      // What feeds the filters: the storm recording once loaded, noise until then
      const feed = ctx.createGain();
      const body = ctx.createBiquadFilter();
      body.type = "bandpass";
      body.Q.value = 0.7;
      body.frequency.value = 380;
      const whistle = ctx.createBiquadFilter();
      whistle.type = "bandpass";
      whistle.Q.value = 9;
      whistle.frequency.value = 1100;
      const whistleGain = ctx.createGain();
      whistleGain.gain.value = 0;
      const gain = ctx.createGain();
      gain.gain.value = 0.0001;
      feed.connect(body);
      body.connect(gain);
      feed.connect(whistle);
      whistle.connect(whistleGain);
      whistleGain.connect(gain);
      gain.connect(this.out);
      this.breath = { gain, body, whistle, whistleGain, feed, src: null, recorded: false };
    }
    const b = this.breath;
    if (!b.recorded) {
      // A real storm's wind through the same filters (the body opens with the gust)
      const l = this.loopFx("fx_storm", b.feed, 1.3);
      if (l) {
        b.recorded = true;
        b.src?.stop();
        b.src = l.src;
      } else if (!b.src) {
        const buffer = this.getNoiseBuffer();
        if (!buffer) return;
        const src = ctx.createBufferSource();
        src.buffer = buffer;
        src.loop = true;
        src.connect(b.feed);
        src.start();
        b.src = src;
      }
    }
    const level = Math.max(felt, strength * 0.22);
    b.gain.gain.setTargetAtTime(0.0001 + level * 0.14, t, 0.25);
    b.body.frequency.setTargetAtTime(300 + level * 520, t, 0.3);
    b.whistle.frequency.setTargetAtTime(850 + felt * 950, t, 0.3);
    b.whistleGain.gain.setTargetAtTime(felt * felt * 0.6, t, 0.3);
    if (phase === "rising" && this.breathPhase === "lull" && this.fx("fx_rumble", { gain: 0.55, rate: 0.75 })) {
      // The draw before the gust: the earth rumbling, slowed (recorded)
    } else if (phase === "rising" && this.breathPhase === "lull") {
      // The draw before the gust: a sub swell
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = "sine";
      o.frequency.setValueAtTime(30, t);
      o.frequency.linearRampToValueAtTime(47, t + 2.5);
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.22, t + 2.2);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 3.4);
      o.connect(g);
      g.connect(this.out);
      o.start(t);
      o.stop(t + 3.5);
    }
    this.breathPhase = phase;
  }

  /**
   * A machine waking into a fight (a relay, a console): a klaxon at the
   * machine, its pitch whooping. Not the O₂ beep, which now means only
   * that the suit is running out.
   */
  public playKlaxon(pos?: { x: number; y: number; z: number }) {
    if (!this.ctx) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const dest = pos ? this.spot(pos, 30) : this.out;
    // A recorded klaxon, once
    if (this.fx("fx_klaxon", { dest, gain: 0.25 })) return;
    const o = ctx.createOscillator();
    o.type = "sawtooth";
    o.frequency.value = 220;
    const bp = ctx.createBiquadFilter();
    bp.type = "bandpass";
    bp.Q.value = 6;
    bp.frequency.value = 700;
    const lfo = ctx.createOscillator();
    lfo.frequency.value = 1.2;
    const depth = ctx.createGain();
    depth.gain.value = 200;
    lfo.connect(depth);
    depth.connect(bp.frequency);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.2, t + 0.05);
    g.gain.setValueAtTime(0.2, t + 2.2);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 2.5);
    o.connect(bp);
    bp.connect(g);
    g.connect(dest);
    o.start(t);
    lfo.start(t);
    o.stop(t + 2.55);
    lfo.stop(t + 2.55);
  }

  /**
   * Pause: effects out (the jetpack, the charge hum, the wind all stop),
   * the music down and darker. Death: the world stays muffled instead of
   * opening back up, and the bells fall away.
   */
  private snapshot(state: "play" | "pause" | "dead") {
    if (!this.ctx || !this.sfxSnap || !this.musicSnap || !this.musicTone || !this.bus) return;
    const t = this.ctx.currentTime;
    const pause = state === "pause";
    this.sfxSnap.gain.setTargetAtTime(pause ? 0 : 1, t, 0.05);
    this.musicSnap.gain.setTargetAtTime(pause ? 0.5 : 1, t, 0.12);
    this.musicTone.frequency.setTargetAtTime(pause ? 1200 : 20000, t, 0.12);
    if (state === "dead") {
      this.bus.frequency.setTargetAtTime(320, t, 0.3);
      this.playDeathFall();
    } else if (state === "play") {
      this.lastMuffle = -1; // the next render tick sets the muffle afresh
    }
  }

  /**
   * The stingers on real instruments: an objective is the Signal's opening
   * on the chapter's second voice, quick; a new act is a timpani roll
   * swelling into the tonic, low strings under it, and the trombones
   * playing the whole Signal slowly over the top.
   */
  private recordedStinger(kind: "objective" | "act", t: number): boolean {
    const s = this.score;
    const bus = this.exploreBus;
    if (!s || !bus) return false;
    const cue = exploreCue(this.chapter);
    const tonicPc = cue.signal.tonic % 12;
    const deg = (d: number, base: number) => base + this.mode.steps[((d % 7) + 7) % 7] + 12 * Math.floor(d / 7);
    if (kind === "objective") {
      if (!s.has(cue.signal.inst)) return false;
      [4, 7, 6].forEach((d, i) => s.play({ inst: cue.signal.inst, midi: deg(d, cue.signal.tonic), t: t + i * 0.24, vel: 0.5 }, { bus }));
      return true;
    }
    if (!s.has("timp_roll") || !s.has("tbn_sus") || !s.has("bass_pad")) return false;
    // The chapter's tonic for the low instruments
    const low = 40 + ((((tonicPc - 40) % 12) + 12) % 12);
    s.play({ inst: "timp_roll", midi: low, t, vel: 0.55, dur: 1.5, ramp: [0.1, 1] }, { bus });
    s.play({ inst: "timp_hit", midi: low, t: t + 1.5, vel: 0.8 }, { bus });
    s.play({ inst: "bass_pad", midi: low - 12, t: t + 1.5, vel: 0.6, dur: 4.5, attack: 0.05 }, { bus });
    let at = t + 1.9;
    [[4, 0.7], [7, 0.7], [6, 1.2], [3, 2.4]].forEach(([d, len]) => {
      s.play({ inst: "tbn_sus", midi: deg(d, low), t: at, vel: 0.55, dur: len }, { bus });
      at += len;
    });
    this.explorer.update(t, t, { tone: this.musicAct, resting: true }); // the voice waits for the horns
    return true;
  }

  /** The chapter's notes, falling: the fifth, the third, the root, slow and quiet (on the piano when it is in). */
  private playDeathFall() {
    if (!this.ctx) return;
    const t = this.ctx.currentTime + 0.4;
    if (this.score?.has("piano") && this.exploreBus) {
      const root = 45 + ((((this.mode.steps[0] + Math.round(69 + 12 * Math.log2(this.mode.root / 440)) - 45) % 12) + 12) % 12);
      [4, 2, 0].forEach((d, i) =>
        this.score!.play({ inst: "piano", midi: root + this.mode.steps[d], t: t + i * 1.1, vel: 0.4 - i * 0.05 }, { bus: this.exploreBus! }),
      );
      return;
    }
    [4, 2, 0].forEach((d, i) => this.playBell(degreeFreq(this.mode, d) / 2, t + i * 0.95, 0.05));
  }

  /** The storm's countdown passing a mark: a siren that rises and falls. */
  public playStormSiren() {
    if (!this.ctx) return;
    if (this.fx("fx_siren", { gain: 0.35, dur: 1.7 })) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const o = ctx.createOscillator();
    o.type = "triangle";
    o.frequency.setValueAtTime(320, t);
    o.frequency.exponentialRampToValueAtTime(720, t + 0.8);
    o.frequency.exponentialRampToValueAtTime(320, t + 1.6);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.11, t + 0.1);
    g.gain.setValueAtTime(0.11, t + 1.4);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 1.7);
    o.connect(g);
    g.connect(this.out);
    o.start(t);
    o.stop(t + 1.75);
  }

  /** A boss turns a corner (a new phase): the low brass on a tritone over a bass drum; the score takes it from the next bar. */
  public playPhaseStinger() {
    if (!this.ctx) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const s = this.score;
    if (s && s.has("tbn_sus") && s.has("tuba_sus")) {
      s.play({ inst: "bdrum", midi: null, t: t + 0.02, vel: 1 });
      s.play({ inst: "tuba_sus", midi: 40, t: t + 0.02, vel: 0.9, dur: 1.6 });
      s.play({ inst: "tbn_sus", midi: 46, t: t + 0.02, vel: 0.85, dur: 1.6 });
      s.play({ inst: "horn_mute", midi: 53, t: t + 0.05, vel: 0.8, dur: 1.2 });
      if (this.fightBus) {
        this.fightBus.gain.cancelScheduledValues(t);
        this.fightBus.gain.setValueAtTime(SCORE_LEVEL * this.conductor.gain, t);
      }
      return;
    }
    const boom = ctx.createOscillator();
    const bg = ctx.createGain();
    boom.frequency.setValueAtTime(52, t);
    boom.frequency.exponentialRampToValueAtTime(34, t + 1.4);
    bg.gain.setValueAtTime(0.3, t);
    bg.gain.exponentialRampToValueAtTime(0.0001, t + 1.6);
    boom.connect(bg);
    bg.connect(this.musicOut);
    boom.start(t);
    boom.stop(t + 1.65);
    for (const f of [this.droneRoot * 2, this.droneRoot * 2 * Math.SQRT2]) {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = "triangle";
      o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, t + 0.1);
      g.gain.exponentialRampToValueAtTime(0.06, t + 0.4);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 2.6);
      o.connect(g);
      g.connect(this.musicOut);
      o.start(t + 0.1);
      o.stop(t + 2.7);
    }
  }

  public playLowOxygenWarning() {
    if (!this.ctx) return;
    // The suit's recorded warning beep
    if (this.fx("fx_beep", { dest: this.helmetOut, gain: 0.19 })) return;

    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    
    osc.type = 'sine';
    osc.frequency.setValueAtTime(400, this.ctx.currentTime);
    osc.frequency.setValueAtTime(600, this.ctx.currentTime + 0.1); // Harsh two-tone beep
    
    gain.gain.setValueAtTime(0.12, this.ctx.currentTime);
    gain.gain.linearRampToValueAtTime(0.0, this.ctx.currentTime + 0.3); // Quick fade out
    
    osc.connect(gain);
    gain.connect(this.helmetOut);
    
    osc.start();
    osc.stop(this.ctx.currentTime + 0.4);
  }

  /** Cached 0.3s white-noise buffer shared by the percussive SFX. */
  // --- Where the ears are: the camera, for panning world sounds ---
  private ear = { x: 0, y: 0, z: 0, rx: 1, ry: 0, rz: 0 };
  /** Called every rendered frame with the camera's position and right vector. */
  public setListener(px: number, py: number, pz: number, rx: number, ry: number, rz: number) {
    const e = this.ear;
    e.x = px;
    e.y = py;
    e.z = pz;
    e.rx = rx;
    e.ry = ry;
    e.rz = rz;
  }

  /**
   * An output for a sound at a place in the world: panned by where it is
   * across the view (camera-space x) and quieter with distance. Stereo
   * panning, not head-related filtering: cheap, and on speakers just as
   * readable for left, right and near.
   */
  private spot(pos: { x: number; y: number; z: number } | null, falloff = 14): AudioNode {
    const ctx = this.ctx!;
    if (!pos) return this.out;
    const e = this.ear;
    const dx = pos.x - e.x;
    const dy = pos.y - e.y;
    const dz = pos.z - e.z;
    const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
    const side = d > 1e-3 ? (dx * e.rx + dy * e.ry + dz * e.rz) / d : 0;
    const panner = ctx.createStereoPanner();
    panner.pan.value = Math.max(-1, Math.min(1, side * 0.85));
    const g = ctx.createGain();
    g.gain.value = 1 / (1 + Math.max(0, d - 3) / falloff);
    panner.connect(g);
    g.connect(this.out);
    return panner;
  }

  /** A burst of filtered noise: the building block of impacts and hisses. */
  private noise(dest: AudioNode, t: number, dur: number, type: BiquadFilterType, freq: number, q: number, peak: number, attack = 0.002) {
    const buffer = this.getNoiseBuffer();
    if (!buffer || !this.ctx) return;
    const src = this.ctx.createBufferSource();
    src.buffer = buffer;
    src.loop = dur > 0.28;
    const f = this.ctx.createBiquadFilter();
    f.type = type;
    f.frequency.value = freq;
    f.Q.value = q;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(peak, t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + attack + dur);
    src.connect(f);
    f.connect(g);
    g.connect(dest);
    src.start(t);
    src.stop(t + attack + dur + 0.02);
  }

  /** A pitched drop: the body of a thud or a boom. */
  private drop(dest: AudioNode, t: number, from: number, to: number, dur: number, peak: number, type: OscillatorType = "sine") {
    const ctx = this.ctx!;
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(from, t);
    o.frequency.exponentialRampToValueAtTime(to, t + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(peak, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g);
    g.connect(dest);
    o.start(t);
    o.stop(t + dur + 0.02);
  }

  /**
   * A slam or an eruption landing: a crack, a falling boom you feel more
   * than hear, gravel, and a ring of crystal. `size` 1 for the guardians.
   */
  public playSlam(pos: { x: number; y: number; z: number }, size = 1) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const out = this.spot(pos, 22);
    // Recorded: a body's weight hitting the ground, slowed to something far
    // heavier; the ground rumbling; grit thrown up; crystal breaking
    if (this.fx("fx_thud", { dest: out, gain: 0.8 * size, rate: 0.6 * this.vary(0.05) })) {
      this.fx("fx_rumble", { dest: out, gain: 0.35 * size, rate: 1.1, dur: 0.9 });
      this.fx("fx_stones", { dest: out, gain: 0.35 * size, rate: 0.85, t: t + 0.05 });
      this.fx("fx_stones", { dest: out, gain: 0.25 * size, rate: 1.1, t: t + 0.3 });
      if (this.score?.has("glass")) this.score.play({ inst: "glass", midi: null, t: t + 0.02, vel: 0.7 }, { dest: out, rate: 0.85, gain: 0.3 * size });
      // The weight under it, felt more than heard
      this.drop(out, t, 70, 32, 0.45, 0.3 * size);
      return;
    }
    this.noise(out, t, 0.05, "lowpass", 2000, 0.7, 0.4 * size);
    this.drop(out, t, 70, 32, 0.45, 0.5 * size);
    this.noise(out, t + 0.01, 0.32, "lowpass", 400, 0.8, 0.3 * size);
    for (let i = 0; i < 10; i++) {
      this.noise(out, t + 0.04 + Math.random() * 0.6, 0.02, "bandpass", 1500 + Math.random() * 1500, 2, 0.05 * size);
    }
    this.noise(out, t, 1.1, "bandpass", 600, 40, 0.18 * size, 0.003);
  }

  /**
   * The heavy wind-up: a crystal inhale that rises for exactly the
   * telegraph's length, so the sound itself says when.
   */
  public playSlamWindup(pos: { x: number; y: number; z: number }, seconds: number) {
    if (!this.ctx) return;
    // The heavy one rears with a roar (recorded), over the rising rush below
    this.fx("fx_roar", { pos, falloff: 26, gain: 0.42, rate: 0.62 * this.vary(0.06) });
    const buffer = this.getNoiseBuffer();
    if (!buffer) return;
    const t = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = buffer;
    src.loop = true;
    const bp = this.ctx.createBiquadFilter();
    bp.type = "bandpass";
    bp.Q.value = 6;
    bp.frequency.setValueAtTime(300, t);
    bp.frequency.exponentialRampToValueAtTime(1800, t + seconds);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.22, t + seconds);
    g.gain.exponentialRampToValueAtTime(0.0001, t + seconds + 0.06);
    src.connect(bp);
    bp.connect(g);
    g.connect(this.spot(pos, 22));
    src.start(t);
    src.stop(t + seconds + 0.08);
  }

  /**
   * The Warden splits the ground toward the player: the crystal under it
   * rings, a bowed cymbal rising, and a glockenspiel runs up as the crack
   * reaches its end (both recordings). Synthesised if they never loaded.
   */
  public playCrystalLineTell(pos: { x: number; y: number; z: number }, seconds: number) {
    if (!this.ctx) return;
    const s = this.score;
    if (!s?.has("cymbal_bow") || !s.has("glock_gliss")) {
      this.playSlamWindup(pos, seconds);
      return;
    }
    const t = this.ctx.currentTime;
    s.play({ inst: "cymbal_bow", midi: null, t, vel: 1, dur: seconds + 0.25 }, { dest: this.spot(pos, 24), gain: 1.4, rate: 1.2 });
    s.play({ inst: "glock_gliss", midi: null, t: t + Math.max(0, seconds - 0.6), vel: 0.85 }, { dest: this.spot(pos, 24), gain: 0.8 });
  }

  /** A stretch of the line bursting up: glass breaking low over struck metal (recordings). */
  public playCrystalBurst(pos: { x: number; y: number; z: number }, n: number) {
    if (!this.ctx) return;
    const s = this.score;
    if (!s?.has("glass") || !s.has("metal_hit")) {
      this.playSlamLock(pos);
      return;
    }
    const t = this.ctx.currentTime;
    const out = this.spot(pos, 18);
    s.play({ inst: "glass", midi: null, t, vel: 1 }, { dest: out, rate: 0.72 + 0.07 * n, gain: 0.9 });
    s.play({ inst: "metal_hit", midi: null, t: t + 0.01, vel: 0.9 }, { dest: out, rate: 0.55 + 0.05 * n, gain: 0.7 });
  }

  /** The spikes break apart and sink: glass, lighter and higher. */
  public playCrystalShatter(pos: { x: number; y: number; z: number }) {
    if (!this.ctx || !this.score?.has("glass")) return;
    this.score.play({ inst: "glass", midi: null, t: this.ctx.currentTime, vel: 0.8 }, { dest: this.spot(pos, 18), rate: 1.12, gain: 0.55 });
  }

  /** The slam's landing spot locks: a sharp crack, the last call to move. */
  public playSlamLock(pos: { x: number; y: number; z: number }) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const out = this.spot(pos, 22);
    // Recorded: ice cracking
    if (this.fx("fx_crack", { dest: out, gain: 0.65, rate: 1.15 * this.vary(0.05) })) return;
    this.noise(out, t, 0.04, "highpass", 2500, 0.7, 0.28, 0.001);
    this.drop(out, t, 2400, 1900, 0.09, 0.05, "triangle");
  }

  /** A spitter swelling to fire: a gurgle that rises over its wind-up. */
  public playSpitWindup(pos: { x: number; y: number; z: number }, seconds: number) {
    if (!this.ctx) return;
    // A wet gurgle swelling in its throat, timed to end as it fires
    if (this.fx("fx_slime", { pos, falloff: 18, gain: 0.3, rate: 0.7, t: this.ctx.currentTime + Math.max(0, seconds - 0.55) })) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const o = ctx.createOscillator();
    o.type = "sawtooth";
    o.frequency.setValueAtTime(120, t);
    o.frequency.exponentialRampToValueAtTime(400, t + seconds);
    const lp = ctx.createBiquadFilter();
    lp.type = "lowpass";
    lp.Q.value = 8;
    lp.frequency.setValueAtTime(400, t);
    lp.frequency.exponentialRampToValueAtTime(2500, t + seconds);
    const am = ctx.createOscillator();
    am.frequency.value = 12;
    const amDepth = ctx.createGain();
    amDepth.gain.value = 0.04;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.07, t + seconds);
    g.gain.exponentialRampToValueAtTime(0.0001, t + seconds + 0.05);
    am.connect(amDepth);
    amDepth.connect(g.gain);
    o.connect(lp);
    lp.connect(g);
    g.connect(this.spot(pos, 16));
    o.start(t);
    am.start(t);
    o.stop(t + seconds + 0.07);
    am.stop(t + seconds + 0.07);
  }

  /** The spit itself: a wet thup and a chirp (not the player's own cutter). */
  public playSpit(pos: { x: number; y: number; z: number }) {
    if (!this.ctx) return;
    if (this.fx("fx_spit", { pos, falloff: 16, gain: 0.4, rate: this.vary(0.1) })) return;
    const t = this.ctx.currentTime;
    const out = this.spot(pos, 16);
    this.noise(out, t, 0.05, "lowpass", 1200, 1, 0.22);
    this.drop(out, t, 900, 300, 0.07, 0.08, "triangle");
  }

  /**
   * A real hit on the suit: a thud through the body, a tick on the visor
   * and a short hiss of air going, from the side it came from.
   */
  public playPlayerHit(amount: number, from: { x: number; y: number; z: number }) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const k = Math.min(1.4, 0.7 + amount / 25);
    const out = this.spot(from, 1e6); // the source's side, at full level
    // Recorded: a blow to the body, the visor ticking, air hissing out
    if (this.fx("fx_hit", { dest: this.helmetOut, gain: 0.45 * k, rate: 0.85 * this.vary(0.06) })) {
      this.fx("fx_glass_tink", { dest: out, gain: 0.1 * k, rate: 1.5 });
      this.fx("fx_air_hiss", { dest: this.helmetOut, gain: 0.07 * k, t: t + 0.03, dur: 0.5 });
      this.drop(this.helmetOut, t, 110, 55, 0.22, 0.14 * k);
      this.playDamageAlarm();
      return;
    }
    this.drop(this.helmetOut, t, 110, 55, 0.22, 0.28 * k);
    this.noise(out, t, 0.05, "bandpass", 3400, 12, 0.12 * k, 0.001);
    this.noise(this.helmetOut, t + 0.03, 0.6, "bandpass", 5200, 1.2, 0.035 * k, 0.04);
    this.playDamageAlarm();
  }

  // The drain: air pulled out through the suit, as loud as it is fast
  private leakGain: GainNode | null = null;
  private leakAm: GainNode | null = null;
  private leakSrc: AudioScheduledSourceNode | null = null;
  private leakRecorded = false;
  private leakLevel = -1;
  public drainLeak(level: number) {
    if (!this.ctx) return;
    if (!this.leakGain) {
      if (level <= 0) return;
      const gulp = this.ctx.createOscillator();
      gulp.frequency.value = 6;
      const gulpDepth = this.ctx.createGain();
      gulpDepth.gain.value = 0.4;
      const am = this.ctx.createGain();
      am.gain.value = 0.6;
      gulp.connect(gulpDepth);
      gulpDepth.connect(am.gain);
      this.leakGain = this.ctx.createGain();
      this.leakGain.gain.value = 0;
      am.connect(this.leakGain);
      this.leakGain.connect(this.helmetOut);
      gulp.start();
      this.leakAm = am;
    }
    // A recorded gas leak (looped) once loaded; band-passed noise until then
    if (!this.leakRecorded && this.leakAm) {
      const l = this.loopFx("fx_leak", this.leakAm, 1.1);
      if (l) {
        this.leakRecorded = true;
        this.leakSrc?.stop();
        this.leakSrc = l.src;
      } else if (!this.leakSrc) {
        const buffer = this.getNoiseBuffer();
        if (!buffer) return;
        const src = this.ctx.createBufferSource();
        src.buffer = buffer;
        src.loop = true;
        const bp = this.ctx.createBiquadFilter();
        bp.type = "bandpass";
        bp.frequency.value = 1800;
        bp.Q.value = 1.5;
        src.connect(bp);
        bp.connect(this.leakAm);
        src.start();
        this.leakSrc = src;
      }
    }
    const v = Math.min(1, Math.max(0, level));
    if (Math.abs(v - this.leakLevel) < 0.02) return;
    this.leakLevel = v;
    this.leakGain.gain.setTargetAtTime(0.09 * v, this.ctx.currentTime, 0.1);
  }

  private getNoiseBuffer(): AudioBuffer | null {
    if (!this.ctx) return null;
    if (!this.noiseBuffer) {
      const len = Math.floor(this.ctx.sampleRate * 0.3);
      this.noiseBuffer = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      const data = this.noiseBuffer.getChannelData(0);
      for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
    }
    return this.noiseBuffer;
  }

  /** Short filtered noise tap — regolith crunch underfoot. */
  /**
   * A footstep on whatever is underfoot: dust, rock, crystal or steel.
   * Every step is a heel and then a toe, a few hundredths apart, each a
   * little different; a sprint lands harder and scuffs.
   */
  public playFootstep(speed = 4) {
    if (!this.ctx) return;
    const buffer = this.getNoiseBuffer();
    if (!buffer) return;
    const run = Math.min(1, Math.max(0, (speed - 3) / 4)); // 0 a walk … 1 a sprint
    const v = (0.85 + Math.random() * 0.3) * (1 + 0.45 * run);
    if (this.recordedStep(v, run)) return;
    switch (footing.surface) {
      case "steel":
        this.playSteelStep(buffer, v);
        return;
      case "rock":
        this.playRockStep(buffer, v, run);
        return;
      case "crystal":
        this.playCrystalStep(buffer, v);
        return;
      default:
        this.playDustStep(buffer, v, run);
    }
  }

  /**
   * Footsteps recorded on real ground: sand for the dust (with gravel's
   * crunch at a run), stone for rock, metal for the decks, and on crystal
   * a stone step with a glass tink in it.
   */
  private recordedStep(v: number, run: number): boolean {
    const r = this.vary(0.07);
    switch (footing.surface) {
      case "steel":
        return this.fx("fx_step_metal", { gain: 0.2 * v, rate: r });
      case "rock":
        return this.fx("fx_step_stone", { gain: 0.26 * v, rate: r });
      case "crystal":
        if (!this.fx("fx_step_stone", { gain: 0.2 * v, rate: r * 1.05 })) return false;
        this.fx("fx_glass_tink", { gain: 0.05 * v, rate: 1.2 + Math.random() * 0.5 });
        return true;
      default:
        if (!this.fx("fx_step_sand", { gain: 0.26 * v, rate: r })) return false;
        if (run > 0.4) this.fx("fx_step_gravel", { gain: 0.1 * run, rate: r });
        return true;
    }
  }

  /** One grain of filtered noise: the building block of a step. */
  private grain(buffer: AudioBuffer, at: number, type: BiquadFilterType, freq: number, q: number, peak: number, len: number) {
    const ctx = this.ctx!;
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.playbackRate.value = 0.9 + Math.random() * 0.2;
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.frequency.value = freq;
    f.Q.value = q;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, at);
    g.gain.exponentialRampToValueAtTime(peak, at + 0.004);
    g.gain.exponentialRampToValueAtTime(0.0005, at + len);
    src.connect(f);
    f.connect(g);
    g.connect(this.out);
    src.start(at, Math.random() * 0.2);
    src.stop(at + len + 0.02);
  }

  /** Regolith: a soft crunch at the heel, grit at the toe, a scuff at a sprint. */
  private playDustStep(buffer: AudioBuffer, v: number, run: number) {
    const t = this.ctx!.currentTime;
    this.grain(buffer, t, "bandpass", 320 + Math.random() * 260, 1.2, 0.14 * v, 0.09);
    this.grain(buffer, t + 0.024 + Math.random() * 0.012, "bandpass", 950 + Math.random() * 450, 1.6, 0.05 * v, 0.05);
    if (run > 0.2) this.grain(buffer, t + 0.03, "highpass", 2600, 0.7, 0.03 * run, 0.12);
  }

  /** Basalt: a hard click and a short knock, no give in it. */
  private playRockStep(buffer: AudioBuffer, v: number, run: number) {
    const ctx = this.ctx!;
    const t = ctx.currentTime;
    this.grain(buffer, t, "bandpass", 1250 + Math.random() * 450, 2.2, 0.1 * v, 0.035);
    this.grain(buffer, t + 0.02 + Math.random() * 0.01, "bandpass", 2300 + Math.random() * 700, 2.5, 0.045 * v, 0.025);
    if (run > 0.4) this.grain(buffer, t + 0.025, "highpass", 3200, 0.7, 0.015 * run, 0.06); // grit off the stone
    const k = ctx.createOscillator();
    const kg = ctx.createGain();
    k.type = "sine";
    k.frequency.setValueAtTime(125 + Math.random() * 20, t);
    k.frequency.exponentialRampToValueAtTime(70, t + 0.05);
    kg.gain.setValueAtTime(0.06 * v, t);
    kg.gain.exponentialRampToValueAtTime(0.0008, t + 0.07);
    k.connect(kg);
    kg.connect(this.out);
    k.start(t);
    k.stop(t + 0.08);
  }

  /** Crystal: a glassy tick and a brief ring with an inharmonic partial, as glass rings. */
  private playCrystalStep(buffer: AudioBuffer, v: number) {
    const ctx = this.ctx!;
    const t = ctx.currentTime;
    this.grain(buffer, t, "highpass", 3200, 0.8, 0.05 * v, 0.03);
    const f0 = 2100 + Math.random() * 1400;
    for (const [mult, peak, len] of [[1, 0.016, 0.22], [2.76, 0.007, 0.12]] as const) {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = "sine";
      o.frequency.value = f0 * mult;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(peak * v, t + 0.003);
      g.gain.exponentialRampToValueAtTime(0.0001, t + len);
      o.connect(g);
      g.connect(this.out);
      o.start(t);
      o.stop(t + len + 0.02);
    }
    this.grain(buffer, t + 0.022, "highpass", 4500, 0.8, 0.02 * v, 0.02);
  }

  /** A boot on steel plate: a hard tick, a short ring, a dull knock under it. */
  private playSteelStep(buffer: AudioBuffer, v = 1) {
    const ctx = this.ctx!;
    const t = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    const bp = ctx.createBiquadFilter();
    bp.type = "bandpass";
    bp.frequency.value = 1900 + Math.random() * 700;
    bp.Q.value = 2.5;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.06 * v, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.05);
    src.connect(bp);
    bp.connect(g);
    g.connect(this.out);
    src.start(t);
    src.stop(t + 0.06);
    const ring = ctx.createOscillator();
    const rg = ctx.createGain();
    ring.type = "triangle";
    ring.frequency.value = 1050 + Math.random() * 380;
    rg.gain.setValueAtTime(0.012, t);
    rg.gain.exponentialRampToValueAtTime(0.0005, t + 0.12);
    ring.connect(rg);
    rg.connect(this.out);
    ring.start(t);
    ring.stop(t + 0.13);
    const knock = ctx.createOscillator();
    const kg = ctx.createGain();
    knock.type = "sine";
    knock.frequency.setValueAtTime(150, t);
    knock.frequency.exponentialRampToValueAtTime(80, t + 0.06);
    kg.gain.setValueAtTime(0.07, t);
    kg.gain.exponentialRampToValueAtTime(0.001, t + 0.08);
    knock.connect(kg);
    kg.connect(this.out);
    knock.start(t);
    knock.stop(t + 0.09);
  }

  /** Weighty thump scaled by impact: low sine drop + noise crunch (on steel, a clang). */
  public playLanding(intensity: number) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    if (this.recordedLanding(intensity)) {
      // The body's weight under it stays a low thud
      this.drop(this.out, t, 90, 38, 0.2, 0.18 * intensity);
      return;
    }
    if (footing.surface === "crystal") {
      // Glass under a landing: a crack and a scatter of rings
      const buffer = this.getNoiseBuffer();
      if (buffer) this.grain(buffer, t, "highpass", 2800, 0.8, 0.12 * intensity + 0.03, 0.08);
      for (let i = 0; i < 4; i++) {
        const o = this.ctx.createOscillator();
        const g = this.ctx.createGain();
        o.type = "sine";
        o.frequency.value = 1800 + Math.random() * 2600;
        const at = t + i * 0.03 + Math.random() * 0.02;
        g.gain.setValueAtTime(0.0001, at);
        g.gain.exponentialRampToValueAtTime(0.02 + 0.02 * intensity, at + 0.003);
        g.gain.exponentialRampToValueAtTime(0.0001, at + 0.3);
        o.connect(g);
        g.connect(this.out);
        o.start(at);
        o.stop(at + 0.32);
      }
    } else if (footing.surface === "rock") {
      // Stone: a sharp crack over the thud
      const buffer = this.getNoiseBuffer();
      if (buffer) this.grain(buffer, t, "bandpass", 1500, 1.8, 0.14 * intensity + 0.03, 0.06);
    }
    if (footing.metal) {
      const clang = this.ctx.createOscillator();
      const bp = this.ctx.createBiquadFilter();
      const cg = this.ctx.createGain();
      clang.type = "sawtooth";
      clang.frequency.value = 220 + Math.random() * 40;
      bp.type = "bandpass";
      bp.frequency.value = 880;
      bp.Q.value = 7;
      cg.gain.setValueAtTime(0.09 * intensity + 0.02, t);
      cg.gain.exponentialRampToValueAtTime(0.0008, t + 0.35);
      clang.connect(bp);
      bp.connect(cg);
      cg.connect(this.out);
      clang.start(t);
      clang.stop(t + 0.36);
    }

    const osc = this.ctx.createOscillator();
    osc.type = "sine";
    osc.frequency.setValueAtTime(90, t);
    osc.frequency.exponentialRampToValueAtTime(38, t + 0.2);

    const oscGain = this.ctx.createGain();
    oscGain.gain.setValueAtTime(0.25 * intensity, t);
    oscGain.gain.exponentialRampToValueAtTime(0.001, t + 0.25);

    osc.connect(oscGain);
    oscGain.connect(this.out);
    osc.start(t);
    osc.stop(t + 0.3);

    const buffer = this.getNoiseBuffer();
    if (buffer) {
      const src = this.ctx.createBufferSource();
      src.buffer = buffer;
      const filter = this.ctx.createBiquadFilter();
      filter.type = "lowpass";
      filter.frequency.value = 500;
      const gain = this.ctx.createGain();
      gain.gain.setValueAtTime(0.12 * intensity, t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.15);
      src.connect(filter);
      filter.connect(gain);
      gain.connect(this.out);
      src.start(t);
      src.stop(t + 0.16);
    }
  }

  /** A landing on real ground: both feet coming down hard, with grit, a clank on metal, glass on crystal. */
  private recordedLanding(i: number): boolean {
    const g = 0.28 + 0.32 * i;
    switch (footing.surface) {
      case "steel":
        if (!this.fx("fx_metal_impact", { gain: 0.12 + 0.3 * i, rate: this.vary(0.05) })) return false;
        this.fx("fx_step_metal", { gain: g * 0.8, rate: 0.85 });
        return true;
      case "rock":
        if (!this.fx("fx_step_stone", { gain: g, rate: 0.8 })) return false;
        this.fx("fx_step_stone", { gain: g * 0.7, rate: 0.75, t: this.ctx!.currentTime + 0.035 });
        if (i > 0.3) this.fx("fx_stones", { gain: 0.25 * i, rate: this.vary(0.1) });
        return true;
      case "crystal":
        if (!this.fx("fx_step_stone", { gain: g * 0.8, rate: 0.85 })) return false;
        this.fx("fx_glass_tink", { gain: 0.1 + 0.12 * i, rate: 1.1 });
        this.fx("glass", { gain: 0.08 + 0.2 * i, rate: 1.3 + Math.random() * 0.3 });
        return true;
      default:
        if (!this.fx("fx_step_sand", { gain: g, rate: 0.82 })) return false;
        this.fx("fx_step_sand", { gain: g * 0.7, rate: 0.78, t: this.ctx!.currentTime + 0.04 });
        if (i > 0.3) this.fx("fx_step_gravel", { gain: 0.2 * i, rate: 0.9 });
        return true;
    }
  }

  /** Airy upward whoosh on takeoff. */
  public playJump() {
    if (!this.ctx) return;
    // Recorded: the suit's fabric moving and a boot pushing off
    if (this.fx("fx_cloth", { gain: 0.14, rate: this.vary(0.08) })) {
      this.recordedStep(0.5, 0);
      return;
    }
    const buffer = this.getNoiseBuffer();
    if (!buffer) return;
    const t = this.ctx.currentTime;

    const src = this.ctx.createBufferSource();
    src.buffer = buffer;

    const filter = this.ctx.createBiquadFilter();
    filter.type = "bandpass";
    filter.frequency.setValueAtTime(400, t);
    filter.frequency.exponentialRampToValueAtTime(1100, t + 0.15);
    filter.Q.value = 2.0;

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.16, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.18);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.out);
    src.start(t);
    src.stop(t + 0.2);
  }

  /** A roll: a low cloth-and-suit swish sweeping down, a soft shoulder thump. */
  public playDodge() {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    // Recorded: a body cutting the air, the suit's fabric, a shoulder meeting the ground
    if (this.fx("fx_whoosh", { gain: 0.14, rate: 0.72 * this.vary(0.06) })) {
      this.fx("fx_cloth", { gain: 0.16, rate: 0.9 });
      this.fx("fx_thud", { gain: 0.12, rate: 1.35, t: t + 0.16 });
      return;
    }
    const buffer = this.getNoiseBuffer();
    if (!buffer) return;
    const src = this.ctx.createBufferSource();
    src.buffer = buffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = "bandpass";
    filter.frequency.setValueAtTime(1400, t);
    filter.frequency.exponentialRampToValueAtTime(260, t + 0.32);
    filter.Q.value = 1.4;
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(0.09, t + 0.05);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.36);
    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.out);
    src.start(t);
    src.stop(t + 0.38);

    const thump = this.ctx.createOscillator();
    const tg = this.ctx.createGain();
    thump.type = "sine";
    thump.frequency.setValueAtTime(110, t + 0.16);
    thump.frequency.exponentialRampToValueAtTime(48, t + 0.3);
    tg.gain.setValueAtTime(0.0001, t);
    tg.gain.setValueAtTime(0.14, t + 0.16);
    tg.gain.exponentialRampToValueAtTime(0.001, t + 0.32);
    thump.connect(tg);
    tg.connect(this.out);
    thump.start(t);
    thump.stop(t + 0.34);
  }

  // --- Breathing inside the helmet ---
  private breathEffort = 0; // 0 calm .. 1 winded, smoothed
  private breathClock = 0; // seconds into the current breath
  private breathLength = 4.2;
  /** When the next recorded breath is due (audio clock): breaths follow each other whole. */
  private breathAt = 0;
  private breathBus: BiquadFilterNode | null = null;

  /**
   * Per frame while playing: the breath follows effort (it climbs fast and
   * stays heavy a while after a sprint) and the air left (short and ragged
   * on a low tank). Quiet: it is the sound of the inside of a helmet.
   */
  public breathe(delta: number, effort: number, o2: number) {
    if (!this.ctx) return;
    const rate = effort > this.breathEffort ? 1.6 : 0.12;
    this.breathEffort += (effort - this.breathEffort) * Math.min(1, rate * delta);
    const low = o2 < 0.25 ? (0.25 - Math.max(0, o2)) / 0.25 : 0;
    const e = Math.max(this.breathEffort, low * 0.85);
    // Recorded breaths, each whole, one after another on the audio clock
    const now = this.ctx.currentTime;
    if (now >= this.breathAt - 0.05 && this.recordedBreath(e, low, Math.max(now, this.breathAt))) return;
    if (this.score?.has("fx_breath_calm")) return; // the next one is not due yet
    this.breathClock += delta;
    if (this.breathClock < this.breathLength) return;
    this.breathClock = 0;
    this.breathLength = 4.4 - 2.7 * e + (Math.random() - 0.5) * (0.25 + low * 0.9);
    const len = this.breathLength;
    this.playBreath(len * 0.38, true, e, 0);
    this.playBreath(len * 0.46, false, e, len * 0.4);
  }

  /**
   * One recorded breath, in and out, at `t`. Which recordings follow how
   * hard the body is working: slow breaths through a mask at rest, heavier
   * ones on the move, the gasps of a sprint, and on a failing tank short
   * panting. The breath's own length sets when the next is due (sped or
   * slowed a little toward the pace the effort asks for: 4.4 s at rest,
   * 1.7 s flat out). Muffled a touch by the helmet. False until loaded.
   */
  private recordedBreath(e: number, low: number, t: number): boolean {
    const s = this.score;
    if (!this.ctx || !s?.has("fx_breath_calm")) return false;
    const pace = 4.4 - 2.7 * e;
    const [kind, natural, gain] =
      low > 0.45 && s.has("fx_breath_pant")
        ? (["fx_breath_pant", 0.95, 0.09] as const)
        : pace > 3.4 || !s.has("fx_breath_mid")
          ? (["fx_breath_calm", 5.6, 0.055] as const)
          : pace > 2.15 || !s.has("fx_breath_hard")
            ? (["fx_breath_mid", 2.35, 0.09] as const)
            : (["fx_breath_hard", 1.5, 0.11] as const);
    const rate = Math.min(1.1, Math.max(0.92, natural / pace)) * this.vary(0.02);
    if (!this.breathBus) {
      this.breathBus = this.ctx.createBiquadFilter();
      this.breathBus.type = "lowpass";
      this.breathBus.frequency.value = 4200;
      this.breathBus.connect(this.helmetOut);
    }
    const len = this.fxLen(kind, { dest: this.breathBus, gain, rate, t });
    if (len <= 0) return false;
    // At rest a pause between breaths, now and then; none when winded
    this.breathAt = t + len + (pace > 3.4 ? Math.random() * 0.6 : 0);
    return true;
  }

  private playBreath(duration: number, inhale: boolean, effort: number, delay: number) {
    const buffer = this.getNoiseBuffer();
    if (!this.ctx || !buffer) return;
    const t = this.ctx.currentTime + delay;
    const src = this.ctx.createBufferSource();
    src.buffer = buffer;
    src.loop = true;
    src.playbackRate.value = 0.8 + Math.random() * 0.15;
    const bp = this.ctx.createBiquadFilter();
    bp.type = "bandpass";
    bp.Q.value = 0.8;
    bp.frequency.setValueAtTime(inhale ? 850 : 1150, t);
    bp.frequency.linearRampToValueAtTime(inhale ? 1450 : 520, t + duration);
    // Muffled by the helmet
    const lp = this.ctx.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.value = 2200;
    const g = this.ctx.createGain();
    const peak = (0.03 + 0.06 * effort) * (inhale ? 0.75 : 1); // heard in the helmet, calm too
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(peak, t + duration * 0.35);
    g.gain.linearRampToValueAtTime(0.0001, t + duration);
    src.connect(bp);
    bp.connect(lp);
    lp.connect(g);
    g.connect(this.helmetOut);
    src.start(t);
    src.stop(t + duration + 0.05);
  }

  /** Hauling up a ledge: gloves and boots scraping rock, and a hard breath out. */
  public playMantle(height: number) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    // Recorded: fabric and grit under the gloves, and a hard breath out
    // (the next breath waits for it)
    if (this.fx("fx_cloth", { gain: 0.16, rate: 0.85 })) {
      this.fx("fx_stones", { gain: 0.18, rate: 0.8, t: t + 0.05 });
      const out = this.fxLen("fx_breath_out", { dest: this.breathBus ?? this.helmetOut, gain: 0.1 + 0.04 * Math.min(1, height / 2), t: t + 0.05 });
      if (out > 0) this.breathAt = Math.max(this.breathAt, t + 0.05 + out + 0.2);
      return;
    }
    const noise = this.getNoiseBuffer();
    if (noise) {
      const src = this.ctx.createBufferSource();
      src.buffer = noise;
      src.playbackRate.value = 0.7;
      const bp = this.ctx.createBiquadFilter();
      bp.type = "bandpass";
      bp.Q.value = 1.1;
      bp.frequency.setValueAtTime(1500, t);
      bp.frequency.exponentialRampToValueAtTime(700, t + 0.22);
      const g = this.ctx.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(0.075, t + 0.03);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.24);
      src.connect(bp);
      bp.connect(g);
      g.connect(this.out);
      src.start(t);
      src.stop(t + 0.25);
    }
    this.playBreath(0.32 + 0.1 * Math.min(1, height / 2), false, 0.85, 0.05);
  }

  /** Loose cargo knocked about: a hollow metal clank, louder the harder. */
  public playClank(intensity: number) {
    if (!this.ctx || intensity < 0.04) return;
    // Recorded: metal knocked about
    if (this.fx("fx_clank", { gain: 0.4 * intensity, rate: this.vary(0.08) })) return;
    const t = this.ctx.currentTime;
    const buffer = this.getNoiseBuffer();
    if (buffer) {
      const src = this.ctx.createBufferSource();
      src.buffer = buffer;
      const bp = this.ctx.createBiquadFilter();
      bp.type = "bandpass";
      bp.frequency.value = 1800 + Math.random() * 900;
      bp.Q.value = 3;
      const g = this.ctx.createGain();
      g.gain.setValueAtTime(0.16 * intensity, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.09);
      src.connect(bp);
      bp.connect(g);
      g.connect(this.out);
      src.start(t);
      src.stop(t + 0.1);
    }
    // The box rings for a moment after
    const ring = this.ctx.createOscillator();
    const rg = this.ctx.createGain();
    ring.type = "triangle";
    ring.frequency.value = 260 + Math.random() * 160;
    rg.gain.setValueAtTime(0.09 * intensity, t);
    rg.gain.exponentialRampToValueAtTime(0.001, t + 0.3);
    ring.connect(rg);
    rg.connect(this.out);
    ring.start(t);
    ring.stop(t + 0.32);
  }

  /** Something passed right through where you were: a thin falling whistle. */
  public playEvade() {
    if (!this.ctx) return;
    // Recorded: something cutting the air past you
    if (this.fx("fx_whoosh", { gain: 0.16, rate: 1.3 * this.vary(0.06) })) return;
    const t = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(2200, t);
    osc.frequency.exponentialRampToValueAtTime(700, t + 0.22);
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(0.05, t + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.24);
    osc.connect(gain);
    gain.connect(this.out);
    osc.start(t);
    osc.stop(t + 0.26);
  }

  /** Bright two-note chime for oxygen canisters. */
  private pickupAt = -9;
  private pickupStreak = 0;

  /**
   * Two bright notes. Pickups taken close together climb a step each (up
   * to a fifth), so sweeping up a brute's shards sounds like a run.
   */
  /**
   * A transmission opening, in the suit: a live voice breaks squelch (a
   * burst of band-passed static, then the carrier tone); a recording
   * starts with the click of a deck and a breath of tape hiss.
   */
  public playTransmissionOpen(radio: boolean) {
    if (!this.ctx) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    // Recorded: a radio's squelch and its chirp; or a deck switching on, then the tape's hiss
    if (radio ? this.fx("fx_squelch", { dest: this.helmetOut, gain: 0.3 }) : this.fx("fx_deck", { dest: this.helmetOut, gain: 0.3 })) {
      if (radio) this.fx("fx_roger", { dest: this.helmetOut, gain: 0.06, t: t + 0.06 });
      else this.noise(this.helmetOut, t + 0.03, 0.35, "highpass", 4500, 0.7, 0.025, 0.02);
      return;
    }
    const buffer = this.getNoiseBuffer();
    if (buffer) {
      const n = ctx.createBufferSource();
      n.buffer = buffer;
      const f = ctx.createBiquadFilter();
      f.type = radio ? "bandpass" : "highpass";
      f.frequency.value = radio ? 2000 : 4500;
      f.Q.value = radio ? 1.4 : 0.7;
      const g = ctx.createGain();
      const len = radio ? 0.09 : 0.35;
      g.gain.setValueAtTime(radio ? 0.16 : 0.025, t);
      g.gain.exponentialRampToValueAtTime(0.0005, t + len);
      n.connect(f);
      f.connect(g);
      g.connect(this.helmetOut);
      n.start(t);
      n.stop(t + len + 0.02);
    }
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    if (radio) {
      // The carrier: a short tone as the channel opens
      o.type = "sine";
      o.frequency.value = 2500;
      g.gain.setValueAtTime(0.0001, t + 0.07);
      g.gain.exponentialRampToValueAtTime(0.05, t + 0.08);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.17);
      o.start(t + 0.07);
      o.stop(t + 0.18);
    } else {
      // The deck's click: a short low knock
      o.type = "square";
      o.frequency.setValueAtTime(140, t);
      o.frequency.exponentialRampToValueAtTime(60, t + 0.03);
      g.gain.setValueAtTime(0.06, t);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.04);
      o.start(t);
      o.stop(t + 0.05);
    }
    o.connect(g);
    g.connect(this.helmetOut);
  }

  /** A data pad read into the suit: a quick rising chirp of tones, not the O₂ chime. */
  public playDataChirp() {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    if (this.fx("fx_confirm", { dest: this.helmetOut, gain: 0.22, rate: 1.15 })) return;
    [1320, 1760, 2349].forEach((freq, i) => {
      const o = this.ctx!.createOscillator();
      const g = this.ctx!.createGain();
      o.type = "square";
      o.frequency.value = freq;
      const at = t + i * 0.045;
      g.gain.setValueAtTime(0.0001, at);
      g.gain.exponentialRampToValueAtTime(0.03, at + 0.004);
      g.gain.exponentialRampToValueAtTime(0.0001, at + 0.05);
      o.connect(g);
      g.connect(this.helmetOut);
      o.start(at);
      o.stop(at + 0.06);
    });
  }

  public playPickup() {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.pickupStreak = t - this.pickupAt < 1.1 ? Math.min(7, this.pickupStreak + 1) : 0;
    this.pickupAt = t;
    const rise = Math.pow(2, [0, 2, 4, 5, 7, 7, 7, 7][this.pickupStreak] / 12);
    // On real hand chimes: a streak climbs the chapter's scale
    if (this.score?.has("chimes")) {
      const tonic = 72 + ((((Math.round(69 + 12 * Math.log2(this.mode.root / 440)) - 72) % 12) + 12) % 12);
      const degree = [0, 1, 2, 3, 4, 4, 4, 4][this.pickupStreak];
      this.score.play({ inst: "chimes", midi: tonic + this.mode.steps[degree], t, vel: 0.55 }, { dest: this.helmetOut, gain: 0.55 });
      return;
    }
    [660, 990].forEach((freq, i) => {
      const osc = this.ctx!.createOscillator();
      const gain = this.ctx!.createGain();
      osc.type = "sine";
      osc.frequency.value = freq * rise;
      const start = t + i * 0.09;
      gain.gain.setValueAtTime(0.12, start);
      gain.gain.exponentialRampToValueAtTime(0.001, start + 0.25);
      osc.connect(gain);
      gain.connect(this.out);
      osc.start(start);
      osc.stop(start + 0.3);
    });
  }

  /** Rising triad with echo — a beacon coming online is a big moment. */
  public playBeaconActivate() {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    // A field coming up, and the chapter's chord rung on the chimes
    if (this.fx("fx_forcefield", { gain: 0.35 }) && this.score?.has("chimes")) {
      const tonic = 72 + ((((Math.round(69 + 12 * Math.log2(this.mode.root / 440)) - 72) % 12) + 12) % 12);
      [0, 2, 4, 7].forEach((d, i) =>
        this.score!.play({ inst: "chimes", midi: tonic + this.mode.steps[d % 7] + (d >= 7 ? 12 : 0), t: t + 0.2 + i * 0.16, vel: 0.6 }, { dest: this.out, gain: 0.5 }),
      );
      return;
    }

    const delay = this.ctx.createDelay();
    delay.delayTime.value = 0.25;
    const feedback = this.ctx.createGain();
    feedback.gain.value = 0.35;
    delay.connect(feedback);
    feedback.connect(delay);
    delay.connect(this.out);

    [440, 554, 659, 880].forEach((freq, i) => {
      const osc = this.ctx!.createOscillator();
      const gain = this.ctx!.createGain();
      osc.type = "triangle";
      osc.frequency.value = freq;
      const start = t + i * 0.12;
      gain.gain.setValueAtTime(0.14, start);
      gain.gain.exponentialRampToValueAtTime(0.001, start + 0.5);
      osc.connect(gain);
      gain.connect(this.out);
      gain.connect(delay);
      osc.start(start);
      osc.stop(start + 0.55);
    });
  }

  /**
   * Retune the ambient bed per act: I calm, II brighter and tenser,
   * III darker with a storm-wind layer on top.
   */
  public setActTone(act: number) {
    if (!this.ctx || !this.droneOsc1 || !this.droneOsc2 || !this.droneFilter) return;
    const t = this.ctx.currentTime;
    // The drone keeps the chapter's root (retuning it under the melody
    // made a minor second against the mode); acts change its colour
    const freq = this.droneRoot;
    const cutoff = act === 1 ? 280 : act === 2 ? 140 : 200;
    this.droneOsc1.frequency.linearRampToValueAtTime(freq, t + 4);
    this.droneOsc2.frequency.linearRampToValueAtTime(freq + 0.6, t + 4);
    this.droneFilter.frequency.linearRampToValueAtTime(cutoff, t + 4);
    this.musicAct = act;
    this.setStormWind(act === 2);
  }

  /** Looping filtered-noise wind that fades in when the storm breaks. */
  private setStormWind(on: boolean) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    if (on && !this.windGain) {
      // Recorded: a storm's wind, looped, fading in
      const g = this.ctx.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.055, t + 8);
      g.connect(this.out);
      const l = this.loopFx("fx_storm", g, 0.64);
      if (l) {
        this.windGain = g;
        this.windSrcs = [l.src];
        return;
      }
      g.disconnect();
      const len = Math.floor(this.ctx.sampleRate * 3);
      const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      const data = buf.getChannelData(0);
      for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
      const src = this.ctx.createBufferSource();
      src.buffer = buf;
      src.loop = true;

      const filter = this.ctx.createBiquadFilter();
      filter.type = "bandpass";
      filter.frequency.value = 320;
      filter.Q.value = 0.6;

      // Slow gusting: LFO sweeps the band center
      const lfo = this.ctx.createOscillator();
      lfo.type = "sine";
      lfo.frequency.value = 0.13;
      const lfoGain = this.ctx.createGain();
      lfoGain.gain.value = 140;
      lfo.connect(lfoGain);
      lfoGain.connect(filter.frequency);

      this.windGain = this.ctx.createGain();
      this.windGain.gain.setValueAtTime(0.0001, t);
      this.windGain.gain.exponentialRampToValueAtTime(0.055, t + 8);

      src.connect(filter);
      filter.connect(this.windGain);
      this.windGain.connect(this.out);
      src.start();
      lfo.start();
      this.windSrcs = [src, lfo];
    } else if (!on && this.windGain) {
      this.windGain.gain.exponentialRampToValueAtTime(0.0001, t + 3);
      for (const s of this.windSrcs) s.stop(t + 3.2);
      this.windSrcs = [];
      this.windGain = null; // the next storm recreates it
    }
  }

  /** Two harsh low blips — suit taking damage. */
  private lastAlarm = 0;
  public playDamageAlarm() {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    if (t - this.lastAlarm < 0.5) return;
    this.lastAlarm = t;
    // The suit's recorded beep, low and clipped short, twice
    if (this.score?.has("fx_beep")) {
      for (const o of [0, 0.13]) this.fx("fx_beep", { dest: this.helmetOut, gain: 0.17, rate: 0.62, t: t + o, dur: 0.1, ramp: [1, 0.6] });
      return;
    }
    [0, 0.13].forEach((offset) => {
      const osc = this.ctx!.createOscillator();
      const gain = this.ctx!.createGain();
      osc.type = "square";
      osc.frequency.setValueAtTime(210, t + offset);
      osc.frequency.exponentialRampToValueAtTime(140, t + offset + 0.1);
      gain.gain.setValueAtTime(0.09, t + offset);
      gain.gain.exponentialRampToValueAtTime(0.001, t + offset + 0.12);
      osc.connect(gain);
      gain.connect(this.helmetOut);
      osc.start(t + offset);
      osc.stop(t + offset + 0.14);
    });
  }

  /** Snappy descending zap for the arc cutter. */
  /** The charged cutter shot: a deep two-voice sweep with a long tail. */
  public playChargeShot() {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    // The charge let go: a big recorded arc, low, with the electric hit and a deep drop
    if (this.fx("fx_zap", { gain: 0.6, rate: 0.62 })) {
      this.fx("fx_elec_hit", { gain: 0.4, rate: 0.8 });
      this.drop(this.out, t, 120, 40, 0.35, 0.2);
      return;
    }
    for (const [type, from, to, level] of [
      ["sawtooth", 1400, 90, 0.12],
      ["square", 700, 55, 0.07],
    ] as const) {
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(from, t);
      osc.frequency.exponentialRampToValueAtTime(to, t + 0.35);
      gain.gain.setValueAtTime(level, t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.45);
      osc.connect(gain);
      gain.connect(this.out);
      osc.start(t);
      osc.stop(t + 0.5);
    }
  }

  /** The pulse: a low thump that drops away. */
  public playPulse() {
    if (!this.ctx) return;
    // Recorded: an EMP going off, and its push
    if (this.fx("fx_emp", { gain: 0.45 })) {
      this.fx("fx_thud", { gain: 0.25, rate: 0.75 });
      return;
    }
    const t = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(160, t);
    osc.frequency.exponentialRampToValueAtTime(38, t + 0.4);
    gain.gain.setValueAtTime(0.5, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.5);
    osc.connect(gain);
    gain.connect(this.out);
    osc.start(t);
    osc.stop(t + 0.55);
  }

  /** The stalker's tell: three dry clicks, close together. */
  public playStalkerClick(pos?: { x: number; y: number; z: number }) {
    if (!this.ctx) return;
    const dest = pos ? this.spot(pos, 18) : this.out;
    // Recorded: an insect's dry clicking
    if (this.fx("fx_clicks", { dest, gain: 0.6, rate: this.vary(0.08) })) return;
    const t0 = this.ctx.currentTime;
    for (let i = 0; i < 3; i++) {
      const t = t0 + i * 0.13;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = "square";
      osc.frequency.setValueAtTime(2600 - i * 300, t);
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.linearRampToValueAtTime(0.22, t + 0.004);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.03);
      osc.connect(gain);
      gain.connect(dest);
      osc.start(t);
      osc.stop(t + 0.04);
    }
  }

  /** A burrower about to come up: a low rumble under the feet. */
  public playBurrowerRumble(pos?: { x: number; y: number; z: number }) {
    if (!this.ctx) return;
    const dest = pos ? this.spot(pos, 18) : this.out;
    const t = this.ctx.currentTime;
    // Recorded: the earth rumbling, and grit shaken loose as it nears the surface
    if (this.fx("fx_rumble", { dest, gain: 0.4, rate: this.vary(0.05), dur: 1.0 })) {
      this.fx("fx_stones", { dest, gain: 0.2, rate: 0.7, t: t + 0.5 });
      return;
    }
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = "sawtooth";
    osc.frequency.setValueAtTime(48, t);
    osc.frequency.linearRampToValueAtTime(70, t + 1.0);
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.linearRampToValueAtTime(0.28, t + 0.6);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 1.15);
    osc.connect(gain);
    gain.connect(dest);
    osc.start(t);
    osc.stop(t + 1.2);
  }

  /** Mites: a dry hiss of many small things. */
  public playMiteHiss(pos?: { x: number; y: number; z: number }) {
    if (!this.ctx) return;
    const dest = pos ? this.spot(pos, 18) : this.out;
    // Many small things at once: three insect calls, scattered
    if (this.fx("fx_bug", { dest, gain: 0.2, rate: 1.4 })) {
      this.fx("fx_bug", { dest, gain: 0.15, rate: 1.7, t: this.ctx.currentTime + 0.08 });
      this.fx("fx_bug", { dest, gain: 0.12, rate: 1.25, t: this.ctx.currentTime + 0.17 });
      return;
    }
    const t = this.ctx.currentTime;
    const len = Math.floor(this.ctx.sampleRate * 0.9);
    const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / len);
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    const filter = this.ctx.createBiquadFilter();
    filter.type = "highpass";
    filter.frequency.value = 3500;
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.06, t);
    src.connect(filter);
    filter.connect(gain);
    gain.connect(dest);
    src.start(t);
  }

  /** The tether firing: a fast rising zip. */
  public playTether() {
    if (!this.ctx) return;
    // Recorded: a grapple line shooting out
    if (this.fx("fx_grapple", { gain: 0.45, rate: this.vary(0.05) })) return;
    const t = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(300, t);
    osc.frequency.exponentialRampToValueAtTime(1400, t + 0.18);
    gain.gain.setValueAtTime(0.16, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.25);
    osc.connect(gain);
    gain.connect(this.out);
    osc.start(t);
    osc.stop(t + 0.27);
  }

  /** The tether caught something and hauls it in: the line reeling back. */
  public playTetherReel() {
    this.fx("fx_reel", { gain: 0.4, rate: 1.15 });
  }

  /** One cutter shot; `heat` (0–1) pitches the zap up as the barrel gets hot. */
  public playArcFire(heat = 0) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    // A recorded electrical arc (its pitch climbing with the heat) over a low thump
    if (this.fx("fx_zap", { gain: 0.42, rate: (1 + 0.25 * heat * heat) * this.vary(0.05) })) {
      this.drop(this.out, t, 140, 55, 0.09, 0.14);
      return;
    }
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = "sawtooth";
    osc.frequency.setValueAtTime(1900 * (1 + 0.22 * heat * heat), t);
    osc.frequency.exponentialRampToValueAtTime(320, t + 0.09);
    gain.gain.setValueAtTime(0.14, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.11);
    osc.connect(gain);
    gain.connect(this.out);
    osc.start(t);
    osc.stop(t + 0.12);

    // A crack of noise and a low thump under the zap: weight, not a beep
    const noise = this.getNoiseBuffer();
    if (noise) {
      const src = this.ctx.createBufferSource();
      src.buffer = noise;
      const bp = this.ctx.createBiquadFilter();
      bp.type = "bandpass";
      bp.frequency.setValueAtTime(3200, t);
      bp.Q.value = 0.8;
      const ng = this.ctx.createGain();
      ng.gain.setValueAtTime(0.19, t);
      ng.gain.exponentialRampToValueAtTime(0.001, t + 0.05);
      src.connect(bp);
      bp.connect(ng);
      ng.connect(this.out);
      src.start(t);
      src.stop(t + 0.06);
    }
    const body = this.ctx.createOscillator();
    const bg = this.ctx.createGain();
    body.type = "sine";
    body.frequency.setValueAtTime(140, t);
    body.frequency.exponentialRampToValueAtTime(55, t + 0.08);
    bg.gain.setValueAtTime(0.17, t);
    bg.gain.exponentialRampToValueAtTime(0.001, t + 0.09);
    body.connect(bg);
    bg.connect(this.out);
    body.start(t);
    body.stop(t + 0.1);
  }

  /** The cutter locks hot: a valve knocks shut and steam hisses out of it. */
  public playVent() {
    if (!this.ctx) return;
    // The arc's power falling away (recorded) as the valve vents
    this.fx("fx_powerdown", { gain: 0.24, rate: 1.3, dur: 0.8 });
    const t = this.ctx.currentTime;
    const knock = this.ctx.createOscillator();
    const kg = this.ctx.createGain();
    knock.type = "sine";
    knock.frequency.setValueAtTime(190, t);
    knock.frequency.exponentialRampToValueAtTime(60, t + 0.12);
    kg.gain.setValueAtTime(0.2, t);
    kg.gain.exponentialRampToValueAtTime(0.001, t + 0.16);
    knock.connect(kg);
    kg.connect(this.out);
    knock.start(t);
    knock.stop(t + 0.17);
    const noise = this.getNoiseBuffer();
    if (!noise) return;
    const src = this.ctx.createBufferSource();
    src.buffer = noise;
    src.loop = true;
    const hp = this.ctx.createBiquadFilter();
    hp.type = "highpass";
    hp.frequency.value = 1800;
    const bp = this.ctx.createBiquadFilter();
    bp.type = "bandpass";
    bp.Q.value = 0.7;
    bp.frequency.setValueAtTime(6500, t);
    bp.frequency.exponentialRampToValueAtTime(2400, t + 1.2);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(0.085, t + 0.05);
    g.gain.exponentialRampToValueAtTime(0.001, t + 1.3);
    src.connect(hp);
    hp.connect(bp);
    bp.connect(g);
    g.connect(this.out);
    src.start(t);
    src.stop(t + 1.35);
  }

  /** Vented: two dry ticks, it fires again. */
  public playCutterReady() {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    if (this.fx("fx_powerup", { gain: 0.22, rate: 1.6, dur: 0.45 })) return;
    [0, 0.075].forEach((d, i) => {
      const o = this.ctx!.createOscillator();
      const g = this.ctx!.createGain();
      o.type = "square";
      o.frequency.value = i ? 2600 : 2100;
      g.gain.setValueAtTime(0.035, t + d);
      g.gain.exponentialRampToValueAtTime(0.001, t + d + 0.035);
      o.connect(g);
      g.connect(this.out);
      o.start(t + d);
      o.stop(t + d + 0.04);
    });
  }

  // The charge: a whine that climbs while the shot builds, held at the top
  private chargeOsc: OscillatorNode | null = null;
  private chargeGain: GainNode | null = null;
  private chargeFull = false;
  /** Recorded: the build-up, then a held electrical hum at the top. */
  private chargeRec: { src: AudioBufferSourceNode; gain: GainNode }[] = [];

  /** Called every tick with the charge (0 when not charging). */
  public chargeHum(level: number) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    if (level <= 0) {
      for (const r of this.chargeRec) {
        r.gain.gain.cancelScheduledValues(t);
        r.gain.gain.setTargetAtTime(0.0001, t, 0.02);
        r.src.stop(t + 0.12);
      }
      this.chargeRec = [];
      if (this.chargeOsc && this.chargeGain) {
        this.chargeGain.gain.cancelScheduledValues(t);
        this.chargeGain.gain.setTargetAtTime(0.0001, t, 0.02);
        this.chargeOsc.stop(t + 0.12);
        this.chargeOsc = null;
        this.chargeGain = null;
      }
      this.chargeFull = false;
      return;
    }
    if (!this.chargeOsc && !this.chargeRec.length) {
      // Recorded: a charge building (its rise fitted to the charge time)
      const l = this.score?.loopable("fx_charge_up");
      if (l) {
        const src = this.ctx.createBufferSource();
        src.buffer = l.buf;
        src.playbackRate.value = 1.2;
        const g = this.ctx.createGain();
        g.gain.value = 0.24;
        src.connect(g);
        g.connect(this.out);
        src.start(t, l.start);
        this.chargeRec.push({ src, gain: g });
      }
    }
    if (!this.chargeOsc && !this.chargeRec.length) {
      this.chargeOsc = this.ctx.createOscillator();
      this.chargeOsc.type = "triangle";
      this.chargeOsc.frequency.value = 260;
      this.chargeGain = this.ctx.createGain();
      this.chargeGain.gain.value = 0.0001;
      this.chargeOsc.connect(this.chargeGain);
      this.chargeGain.connect(this.out);
      this.chargeOsc.start(t);
    }
    if (this.chargeOsc) {
      this.chargeOsc.frequency.setTargetAtTime(260 + 900 * level * level, t, 0.03);
      this.chargeGain!.gain.setTargetAtTime(0.012 + 0.03 * level, t, 0.04);
    }
    if (level >= 1 && !this.chargeFull && this.chargeRec.length) {
      // Full: a hand chime (release now), and the cell humming while it is held
      this.chargeFull = true;
      this.score?.play({ inst: "chimes", midi: 84, t, vel: 0.7 }, { dest: this.out, gain: 0.3 });
      const hold = this.loopFx("fx_hum", this.out, 0, 2.2);
      if (hold) {
        hold.gain.gain.setTargetAtTime(0.05, t, 0.15);
        this.chargeRec.push(hold);
      }
    }
    if (level >= 1 && !this.chargeFull) {
      this.chargeFull = true; // a ping: release now
      const o = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      o.type = "sine";
      o.frequency.value = 1760;
      g.gain.setValueAtTime(0.07, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.25);
      o.connect(g);
      g.connect(this.out);
      o.start(t);
      o.stop(t + 0.26);
    }
  }

  /** The cutter connecting: a glassy tick on crystal, a dull knock on rock. */
  public playShotImpact(kind: "crystal" | "rock", killed = false, pos?: { x: number; y: number; z: number }) {
    if (!this.ctx) return;
    const dest = pos ? this.spot(pos, 18) : this.out;
    // Recorded: crystal rings like glass struck; rock spits grit
    if (kind === "crystal" ? this.fx("fx_glass_tink", { dest, gain: killed ? 0.5 : 0.34, rate: this.vary(0.15) }) : this.fx("fx_stones", { dest, gain: 0.3, rate: 1.3 * this.vary(0.1) })) {
      this.fx("fx_elec_hit", { dest, gain: 0.12, rate: 1.4 });
      return;
    }
    const t = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    if (kind === "crystal") {
      osc.type = "triangle";
      osc.frequency.setValueAtTime(killed ? 2600 : 2200, t);
      osc.frequency.exponentialRampToValueAtTime(killed ? 900 : 1500, t + 0.06);
      g.gain.setValueAtTime(killed ? 0.3 : 0.2, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.08);
    } else {
      osc.type = "sine";
      osc.frequency.setValueAtTime(220, t);
      osc.frequency.exponentialRampToValueAtTime(90, t + 0.05);
      g.gain.setValueAtTime(0.12, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.06);
    }
    osc.connect(g);
    g.connect(dest);
    osc.start(t);
    osc.stop(t + 0.1);
  }

  private inhaleGain: GainNode | null = null;
  private inhaleSrc: AudioBufferSourceNode | null = null;
  private inhaleRec: { src: AudioBufferSourceNode; gain: GainNode } | null = null;

  /**
   * The Warden breathing in: air rushing toward it, rising through the
   * tell and roaring through the pull.
   */
  public playInhale(pos: { x: number; y: number; z: number }, tell: number, hold: number) {
    if (!this.ctx) return;
    const buffer = this.getNoiseBuffer();
    if (!buffer) return;
    this.stopInhale();
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.loop = true;
    const bp = ctx.createBiquadFilter();
    bp.type = "bandpass";
    bp.Q.value = 1.1;
    bp.frequency.setValueAtTime(200, t);
    bp.frequency.exponentialRampToValueAtTime(1300, t + tell);
    bp.frequency.linearRampToValueAtTime(800, t + tell + hold);
    const g = ctx.createGain();
    // Recorded: a monster's breath run backwards (air drawn in), timed to
    // end as the pull starts; the rush of air stays under it, lower
    const l = this.score?.loopable("fx_monster_inhale");
    let peak = 0.32;
    if (l) {
      const len = l.end - l.start;
      const r = Math.min(1.3, Math.max(0.75, len / tell));
      const rs = ctx.createBufferSource();
      rs.buffer = l.buf;
      rs.playbackRate.value = r;
      const rg = ctx.createGain();
      rg.gain.value = 0.45;
      rs.connect(rg);
      rg.connect(this.spot(pos, 30));
      const skip = Math.max(0, len - tell * r);
      rs.start(t + Math.max(0, tell - len / r), l.start + skip);
      rs.stop(t + tell + 0.05);
      this.inhaleRec = { src: rs, gain: rg };
      peak = 0.18;
    }
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(peak, t + tell);
    g.gain.setValueAtTime(peak, t + tell + hold - 0.3);
    g.gain.exponentialRampToValueAtTime(0.0001, t + tell + hold);
    src.connect(bp);
    bp.connect(g);
    g.connect(this.spot(pos, 30));
    src.start(t);
    src.stop(t + tell + hold + 0.05);
    this.inhaleSrc = src;
    this.inhaleGain = g;
  }

  /** Cut the inhale short (it choked, or the fight ended). */
  public stopInhale() {
    if (this.ctx && this.inhaleRec) {
      const t = this.ctx.currentTime;
      this.inhaleRec.gain.gain.cancelScheduledValues(t);
      this.inhaleRec.gain.gain.setTargetAtTime(0.0001, t, 0.04);
      try {
        this.inhaleRec.src.stop(t + 0.25);
      } catch {
        /* already stopped */
      }
      this.inhaleRec = null;
    }
    if (!this.ctx || !this.inhaleGain || !this.inhaleSrc) return;
    const t = this.ctx.currentTime;
    this.inhaleGain.gain.cancelScheduledValues(t);
    this.inhaleGain.gain.setTargetAtTime(0.0001, t, 0.04);
    try {
      this.inhaleSrc.stop(t + 0.25);
    } catch {
      /* already stopped */
    }
    this.inhaleSrc = null;
    this.inhaleGain = null;
  }

  /** A beam into a flaring throat: glass cracking, and a ping falling away. */
  public playCoreCrack(pos?: { x: number; y: number; z: number }) {
    if (!this.ctx) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const dest = pos ? this.spot(pos, 20) : this.out;
    // Recorded: ice cracking, and glass breaking up after it
    if (this.fx("fx_crack", { dest, gain: 0.55 })) {
      if (this.score?.has("glass")) this.score.play({ inst: "glass", midi: null, t: t + 0.03, vel: 0.7 }, { dest, rate: 1.3, gain: 0.3 });
      return;
    }
    const buffer = this.getNoiseBuffer();
    if (buffer) {
      const n = ctx.createBufferSource();
      n.buffer = buffer;
      const hp = ctx.createBiquadFilter();
      hp.type = "highpass";
      hp.frequency.value = 2600;
      const ng = ctx.createGain();
      ng.gain.setValueAtTime(0.45, t);
      ng.gain.exponentialRampToValueAtTime(0.001, t + 0.12);
      n.connect(hp);
      hp.connect(ng);
      ng.connect(dest);
      n.start(t);
      n.stop(t + 0.13);
    }
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = "sine";
    o.frequency.setValueAtTime(1900, t);
    o.frequency.exponentialRampToValueAtTime(640, t + 0.38);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.28, t + 0.005);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.42);
    o.connect(g);
    g.connect(dest);
    o.start(t);
    o.stop(t + 0.44);
  }

  /** Low dissonant rumble-chirp when storm-spawn vent from the ground. */
  public playCreatureAlert(pos?: { x: number; y: number; z: number }) {
    if (!this.ctx) return;
    const dest = pos ? this.spot(pos, 18) : this.out;
    if (this.fx("fx_alien", { dest, gain: 0.32, rate: 0.75 * this.vary(0.1) })) return;
    const t = this.ctx.currentTime;
    [92, 118].forEach((freq, i) => {
      const osc = this.ctx!.createOscillator();
      const gain = this.ctx!.createGain();
      osc.type = "square";
      osc.frequency.setValueAtTime(freq, t);
      osc.frequency.exponentialRampToValueAtTime(freq * 1.6, t + 0.6);
      gain.gain.setValueAtTime(0.0001, t + i * 0.05);
      gain.gain.exponentialRampToValueAtTime(0.07, t + 0.15 + i * 0.05);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.8);
      osc.connect(gain);
      gain.connect(dest);
      osc.start(t);
      osc.stop(t + 0.85);
    });
  }

  /** Glassy shatter when a storm-spawn dies. */
  public playCreatureDeath(pos?: { x: number; y: number; z: number }) {
    if (!this.ctx) return;
    const dest = pos ? this.spot(pos, 18) : this.out;
    // Its cry cut off, and the crystal of it breaking (recordings)
    if (this.fx("fx_die", { dest, gain: 0.3, rate: 0.8 * this.vary(0.1) })) {
      this.fx("glass", { dest, gain: 0.32, rate: 0.9 * this.vary(0.12), t: this.ctx.currentTime + 0.05 });
      return;
    }
    const noise = this.getNoiseBuffer();
    if (!noise) return;
    const t = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = noise;
    const filter = this.ctx.createBiquadFilter();
    filter.type = "highpass";
    filter.frequency.setValueAtTime(2400, t);
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.14, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.3);
    src.connect(filter);
    filter.connect(gain);
    gain.connect(dest);
    src.start(t);
    src.stop(t + 0.32);

    // A falling chime under the shatter
    const osc = this.ctx.createOscillator();
    const og = this.ctx.createGain();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(1320, t);
    osc.frequency.exponentialRampToValueAtTime(440, t + 0.25);
    og.gain.setValueAtTime(0.08, t);
    og.gain.exponentialRampToValueAtTime(0.001, t + 0.28);
    osc.connect(og);
    og.connect(dest);
    osc.start(t);
    osc.stop(t + 0.3);
  }

  public playUIClick() {
    if (!this.ctx) return;
    if (this.fx("fx_click", { dest: this.helmetOut, gain: 0.3 })) return;
    try {
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      
      osc.type = 'sine';
      osc.frequency.setValueAtTime(800, this.ctx.currentTime);
      osc.frequency.exponentialRampToValueAtTime(1200, this.ctx.currentTime + 0.05);
      
      gain.gain.setValueAtTime(0.08, this.ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, this.ctx.currentTime + 0.05);
      
      osc.connect(gain);
      gain.connect(this.helmetOut);
      
      osc.start();
      osc.stop(this.ctx.currentTime + 0.06);
    } catch (e) {
      console.warn("Error playing UI click", e);
    }
  }
}

export const audioManager = new AudioManager();
