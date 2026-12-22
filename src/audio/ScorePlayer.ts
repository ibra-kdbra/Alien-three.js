/**
 * Plays the score's recordings: loads the notes, picks the nearest sampled
 * pitch (at most a few semitones off, so a note keeps its own colour),
 * rotates through the round-robin takes so a repeated note never machine-
 * guns, and seats each section where an orchestra sits (violins left, the
 * low strings right, brass centre-left, the timpani at the back).
 *
 * Works on any BaseAudioContext: the game's, or an offline one to render
 * and measure the music.
 */
import type { NoteEvent } from "./FightScore";
import { SCORE_SAMPLES, type Zone } from "./ScoreSamples";

/** Level and seat of each instrument (the samples are levelled per instrument at -1 dBFS). */
const SEATS: Record<string, { gain: number; pan: number }> = {
  violin_spic: { gain: 0.36, pan: -0.42 },
  violin_trem: { gain: 0.22, pan: -0.38 },
  viola_spic: { gain: 0.36, pan: 0.12 },
  cello_spic: { gain: 0.5, pan: 0.3 },
  cello_trem: { gain: 0.36, pan: 0.32 },
  cello_sus: { gain: 0.36, pan: 0.3 },
  bass_spic: { gain: 0.45, pan: 0.45 },
  bass_sus: { gain: 0.42, pan: 0.45 },
  horn_stac: { gain: 0.46, pan: -0.22 },
  horn_sus: { gain: 0.36, pan: -0.22 },
  horn_mute: { gain: 0.34, pan: -0.18 },
  trumpet_stac: { gain: 0.26, pan: -0.08 },
  trumpet_sus: { gain: 0.24, pan: -0.08 },
  tbn_stac: { gain: 0.4, pan: 0.18 },
  tbn_sus: { gain: 0.34, pan: 0.18 },
  tuba_stac: { gain: 0.44, pan: 0.3 },
  tuba_sus: { gain: 0.38, pan: 0.3 },
  timp_hit: { gain: 0.55, pan: -0.12 },
  timp_roll: { gain: 0.4, pan: -0.12 },
  bdrum: { gain: 0.6, pan: 0.04 },
  snare: { gain: 0.3, pan: 0.1 },
  snare_roll: { gain: 0.26, pan: 0.1 },
  crash: { gain: 0.3, pan: -0.25 },
  swell: { gain: 0.32, pan: 0.2 },
  cymbal_bow: { gain: 0.3, pan: 0.25 },
  gong: { gain: 0.46, pan: 0.22 },
  gong_scrape: { gain: 0.36, pan: 0.22 },
  anvil: { gain: 0.3, pan: -0.32 },
  brake: { gain: 0.26, pan: 0.36 },
  glass: { gain: 0.6, pan: 0 },
  metal_hit: { gain: 0.5, pan: 0 },
  glock_gliss: { gain: 0.5, pan: 0 },
  // The exploration music: the voice near the centre, the bed wide and low
  piano: { gain: 0.5, pan: -0.05 },
  harp: { gain: 0.55, pan: -0.15 },
  chimes: { gain: 0.34, pan: 0.18 },
  cello_pad: { gain: 0.3, pan: 0.3 },
  bass_pad: { gain: 0.36, pan: -0.25 },
};

/** The furthest a note is stretched from its recording, in semitones. */
export const MAX_SHIFT = 3;

interface Loaded {
  buf: AudioBuffer;
  /** Where the sound starts in the decoded buffer (past any codec padding). */
  start: number;
}

export interface PlayOptions {
  /** Send here instead of the instrument's seat (effects: a positional chain). */
  dest?: AudioNode;
  /** Seat it as usual, but on this bus instead of the player's own (the exploration music). */
  bus?: AudioNode;
  /** Playback rate on top of the pitch (effects: a variation). */
  rate?: number;
  gain?: number;
}

export class ScorePlayer {
  private loaded = new Map<string, Loaded>();
  private decoders = new Map<number, BaseAudioContext>();
  private seats = new Map<AudioNode, Map<string, GainNode>>();
  private rr = new Map<string, number>();
  private warned = false;

  constructor(private ctx: BaseAudioContext, private out: AudioNode, private base: string) {}

  /**
   * The library to hold: these instruments, fetched in the order given (the
   * first are needed soonest); anything loaded and not in the list is let go
   * (its memory freed). A newer call takes over from one still loading.
   */
  want(insts: string[]): Promise<void> {
    const keep = new Set(insts.flatMap((i) => (SCORE_SAMPLES[i] ?? []).map((z) => z.url)));
    for (const url of [...this.loaded.keys()]) if (!keep.has(url)) this.loaded.delete(url);
    this.wanted = keep;
    return this.load(insts);
  }

  private generation = 0;
  private wanted: Set<string> | null = null;

  /** Fetch and decode instruments (in order, a few at a time). Missing files warn once and are skipped. */
  async load(insts: string[] = Object.keys(SCORE_SAMPLES)): Promise<void> {
    const gen = ++this.generation;
    const queue = [...new Set(insts.flatMap((i) => (SCORE_SAMPLES[i] ?? []).map((z) => z.url)))].filter((u) => !this.loaded.has(u));
    const work = async () => {
      for (let url = queue.shift(); url && gen === this.generation; url = queue.shift()) {
        try {
          const res = await fetch(this.base + url);
          if (!res.ok) throw new Error(`${res.status}`);
          const buf = await this.decoder(url).decodeAudioData(await res.arrayBuffer());
          // Not if the library moved on while it decoded
          if (!this.wanted || this.wanted.has(url)) this.loaded.set(url, { buf, start: onset(buf) });
        } catch (e) {
          if (!this.warned) console.warn("Score sample unavailable; the music plays without it:", url, e);
          this.warned = true;
        }
      }
    };
    await Promise.all([work(), work(), work(), work(), work(), work()]);
  }

  /**
   * A loaded recording to loop (the wind, the jetpack): its buffer, where
   * its sound starts, and where it ends before any codec padding.
   */
  loopable(inst: string): { buf: AudioBuffer; start: number; end: number } | null {
    const zones = (SCORE_SAMPLES[inst] ?? []).filter((z) => this.loaded.has(z.url));
    if (!zones.length) return null;
    const n = this.rr.get(inst) ?? 0;
    this.rr.set(inst, n + 1);
    const l = this.loaded.get(zones[n % zones.length].url)!;
    return { buf: l.buf, start: l.start, end: tail(l.buf) };
  }

  /**
   * Where a file is decoded. Decoded audio is memory (four bytes a sample),
   * so each is kept at the rate it needs rather than the device's: the low
   * instruments, the wind, rumbles and breath at 24 kHz (nothing they play
   * is above 12; the breath is heard through a helmet),
   * everything else at 32 kHz (the files stop at 16). About 97 MB, not 170.
   */
  private decoder(url: string): BaseAudioContext {
    const name = url.replace(/^.*\//, "");
    const low = /^(bass_|cello_|tuba_|tbn_sus|timp_|bdrum|gong|fx_(wind|breath|heart|hum|pit|rumble|storm|creak|grind|thud|monster))/.test(name);
    const rate = low ? 24000 : 32000;
    let d = this.decoders.get(rate);
    if (!d) {
      const Offline = (globalThis as any).OfflineAudioContext ?? (globalThis as any).webkitOfflineAudioContext;
      d = Offline ? (new Offline(1, 1, rate) as BaseAudioContext) : this.ctx;
      this.decoders.set(rate, d);
    }
    return d;
  }

  /** Whether an instrument has at least one note loaded. */
  has(inst: string): boolean {
    return (SCORE_SAMPLES[inst] ?? []).some((z) => this.loaded.has(z.url));
  }

  private seat(inst: string, out: AudioNode = this.out): AudioNode {
    let seats = this.seats.get(out);
    if (!seats) this.seats.set(out, (seats = new Map()));
    let g = seats.get(inst);
    if (!g) {
      const s = SEATS[inst] ?? { gain: 0.4, pan: 0 };
      g = this.ctx.createGain();
      g.gain.value = s.gain;
      if (s.pan !== 0 && "createStereoPanner" in this.ctx) {
        const p = this.ctx.createStereoPanner();
        p.pan.value = s.pan;
        g.connect(p);
        p.connect(out);
      } else g.connect(out);
      seats.set(inst, g);
    }
    return g;
  }

  /** The recording to play for this pitch and velocity, rotating takes. */
  private pick(inst: string, midi: number | null, vel: number): Zone | null {
    const zones = (SCORE_SAMPLES[inst] ?? []).filter((z) => this.loaded.has(z.url));
    if (!zones.length) return null;
    let cands = zones;
    if (midi !== null) {
      const best = Math.min(...zones.map((z) => Math.abs((z.midi ?? midi) - midi)));
      if (best > MAX_SHIFT + 0.6) return null; // too far from anything recorded: leave it out
      cands = zones.filter((z) => Math.abs((z.midi ?? midi) - midi) <= best + 0.01);
    }
    const vels = [...new Set(cands.map((z) => z.vel))];
    if (vels.length > 1) {
      // The softer layer below 0.7
      const want = vel < 0.7 ? Math.min(...vels) : Math.max(...vels);
      cands = cands.filter((z) => z.vel === want);
    }
    const n = this.rr.get(inst) ?? 0;
    this.rr.set(inst, n + 1);
    return cands[n % cands.length];
  }

  /** Play one note of the score; how long it sounds (seconds from its start), 0 if it was left out. */
  play(ev: NoteEvent, opts: PlayOptions = {}): number {
    const zone = this.pick(ev.inst, ev.midi, ev.vel);
    if (!zone) return 0;
    const l = this.loaded.get(zone.url)!;
    const ctx = this.ctx;
    const src = ctx.createBufferSource();
    src.buffer = l.buf;
    const shift = ev.midi !== null && zone.midi !== null ? ev.midi - zone.midi : 0;
    const rate = Math.pow(2, shift / 12) * (opts.rate ?? 1);
    src.playbackRate.value = rate;
    const g = ctx.createGain();
    const level = Math.pow(Math.max(0, Math.min(1, ev.vel)), 1.4) * (opts.gain ?? 1);
    let t = ev.t;
    let offset = l.start;
    // A swell starts early enough for its peak to land on the beat
    if (ev.swellTo !== undefined && zone.peakAt !== undefined) t = ev.swellTo - zone.peakAt / rate;
    const now = ctx.currentTime;
    if (t < now) {
      offset += (now - t) * rate;
      t = now;
    }
    if (offset >= l.buf.duration) return 0;
    if (ev.ramp && ev.dur) {
      g.gain.setValueAtTime(level * ev.ramp[0], t);
      g.gain.linearRampToValueAtTime(level * ev.ramp[1], t + ev.dur);
      g.gain.linearRampToValueAtTime(0, t + ev.dur + 0.04);
    } else if (ev.dur) {
      if (ev.attack) {
        g.gain.setValueAtTime(0, t);
        g.gain.linearRampToValueAtTime(level, t + ev.attack);
      } else g.gain.setValueAtTime(level, t);
      g.gain.setValueAtTime(level, t + Math.max(ev.dur, ev.attack ?? 0));
      g.gain.linearRampToValueAtTime(0, t + Math.max(ev.dur, ev.attack ?? 0) + 0.35);
    } else g.gain.value = level;
    src.connect(g);
    g.connect(opts.dest ?? this.seat(ev.inst, opts.bus));
    src.start(t, offset);
    const ends = ev.dur ? t + ev.dur + (ev.ramp ? 0.05 : 0.4) : t + (l.buf.duration - offset) / rate;
    src.stop(ends);
    return ends - t;
  }
}

/** The last sound in a decoded buffer (codecs pad the end with silence too). */
function tail(buf: AudioBuffer): number {
  const d = buf.getChannelData(0);
  for (let i = d.length - 1; i > 0; i--) if (Math.abs(d[i]) > 1e-4) return (i + 1) / buf.sampleRate;
  return buf.duration;
}

/** The first sound in a decoded buffer (codecs pad the start with silence). */
function onset(buf: AudioBuffer): number {
  const d = buf.getChannelData(0);
  let peak = 0;
  for (let i = 0; i < d.length; i++) peak = Math.max(peak, Math.abs(d[i]));
  const thr = peak * 0.001;
  for (let i = 0; i < d.length; i++) if (Math.abs(d[i]) > thr) return Math.max(0, i / buf.sampleRate - 0.001);
  return 0;
}
