import { events } from "../utils/EventBus";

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

  // Generative music: a sparse pentatonic arpeggio scheduled just ahead of
  // the clock; density and register shift with the act.
  private musicTimer: number | null = null;
  private musicAct = 0;
  private nextNoteTime = 0;

  // States
  private isJetpacking = false;

  constructor() {
    // Feel SFX are event-driven; every handler no-ops until init() runs
    // (which happens on the start-screen click, satisfying autoplay policy).
    events.on("player:footstep", () => this.playFootstep());
    events.on("player:land", (impactSpeed) =>
      this.playLanding(Math.min(1, impactSpeed / 20)),
    );
    events.on("player:jump", () => this.playJump());
    events.on("player:dodge", () => this.playDodge());
    events.on("player:evaded", () => this.playEvade());
    events.on("pickup:collected", () => this.playPickup());
    events.on("datapad:collected", () => this.playPickup());
    events.on("beacon:collected", () => this.playBeaconActivate());
  }

  public init() {
    if (this.isInitialized) return;
    try {
      this.ctx = new (window.AudioContext || (window as any).webkitAudioContext)();
      this.isInitialized = true;
      
      this.setupJetpackNode();
    } catch (e) {
      console.warn("Web Audio API not supported", e);
    }
  }

  public startAmbientDrone() {
    if (!this.ctx) return;

    // Create a deep, low frequency drone with layered oscillators
    const osc1 = this.ctx.createOscillator();
    const osc2 = this.ctx.createOscillator();

    osc1.type = 'sine';
    osc2.type = 'triangle';

    osc1.frequency.value = 55.0; // Low A1
    osc2.frequency.value = 55.5; // Slight detune for phasing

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
    this.ambientGain.connect(this.ctx.destination);
    
    osc1.start();
    osc2.start();
    lfo.start();
    this.startMusic();
  }

  /** Sparse generative melody over the drone — A-minor pentatonic. */
  private startMusic() {
    if (!this.ctx || this.musicTimer !== null) return;
    this.nextNoteTime = this.ctx.currentTime + 2;
    this.musicTimer = window.setInterval(() => this.scheduleMusic(), 200);
  }

  private scheduleMusic() {
    if (!this.ctx) return;
    // A3 C4 D4 E4 G4 — calm; Act III drops an octave and quickens
    const SCALE = [220.0, 261.63, 293.66, 329.63, 392.0];
    const interval = [2.4, 1.5, 0.9][this.musicAct] ?? 2.4;
    const octave = this.musicAct === 2 ? 0.5 : 1;

    while (this.nextNoteTime < this.ctx.currentTime + 0.7) {
      if (Math.random() < 0.72) {
        const freq = SCALE[Math.floor(Math.random() * SCALE.length)] * octave;
        this.playMusicNote(freq, this.nextNoteTime);
        // Occasionally a soft fifth above, for width
        if (Math.random() < 0.25) this.playMusicNote(freq * 1.5, this.nextNoteTime + 0.06);
      }
      this.nextNoteTime += interval * (0.75 + Math.random() * 0.5);
    }
  }

  private playMusicNote(freq: number, t: number) {
    if (!this.ctx) return;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = "triangle";
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(0.035, t + 0.08);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 2.2);
    osc.connect(gain);
    gain.connect(this.ctx.destination);
    osc.start(t);
    osc.stop(t + 2.3);
  }

  public playScannerPing() {
    if (!this.ctx) return;
    
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    
    osc.type = 'sine';
    osc.frequency.setValueAtTime(880, this.ctx.currentTime); // High pitch ping
    osc.frequency.exponentialRampToValueAtTime(110, this.ctx.currentTime + 0.5);
    
    gain.gain.setValueAtTime(0.5, this.ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.01, this.ctx.currentTime + 0.8);
    
    // Add delay/echo
    const delay = this.ctx.createDelay();
    delay.delayTime.value = 0.3;
    const feedback = this.ctx.createGain();
    feedback.gain.value = 0.4;
    
    delay.connect(feedback);
    feedback.connect(delay);
    
    osc.connect(gain);
    gain.connect(this.ctx.destination);
    gain.connect(delay);
    delay.connect(this.ctx.destination);
    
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
    this.jetpackGain.connect(this.ctx.destination);
    
    noise.start();
  }

  public setJetpackActive(active: boolean) {
    if (!this.ctx || !this.jetpackGain || this.isJetpacking === active) return;
    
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

  public playLowOxygenWarning() {
    if (!this.ctx) return;
    
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    
    osc.type = 'square';
    osc.frequency.setValueAtTime(400, this.ctx.currentTime);
    osc.frequency.setValueAtTime(600, this.ctx.currentTime + 0.1); // Harsh two-tone beep
    
    gain.gain.setValueAtTime(0.15, this.ctx.currentTime);
    gain.gain.linearRampToValueAtTime(0.0, this.ctx.currentTime + 0.3); // Quick fade out
    
    osc.connect(gain);
    gain.connect(this.ctx.destination);
    
    osc.start();
    osc.stop(this.ctx.currentTime + 0.4);
  }

  /** Cached 0.3s white-noise buffer shared by the percussive SFX. */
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
  public playFootstep() {
    if (!this.ctx) return;
    const buffer = this.getNoiseBuffer();
    if (!buffer) return;

    const src = this.ctx.createBufferSource();
    src.buffer = buffer;

    const filter = this.ctx.createBiquadFilter();
    filter.type = "bandpass";
    filter.frequency.value = 320 + Math.random() * 280; // vary each step
    filter.Q.value = 1.2;

    const gain = this.ctx.createGain();
    const t = this.ctx.currentTime;
    gain.gain.setValueAtTime(0.07, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.09);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.ctx.destination);
    src.start(t);
    src.stop(t + 0.1);
  }

  /** Weighty thump scaled by impact: low sine drop + noise crunch. */
  public playLanding(intensity: number) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;

    const osc = this.ctx.createOscillator();
    osc.type = "sine";
    osc.frequency.setValueAtTime(90, t);
    osc.frequency.exponentialRampToValueAtTime(38, t + 0.2);

    const oscGain = this.ctx.createGain();
    oscGain.gain.setValueAtTime(0.25 * intensity, t);
    oscGain.gain.exponentialRampToValueAtTime(0.001, t + 0.25);

    osc.connect(oscGain);
    oscGain.connect(this.ctx.destination);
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
      gain.connect(this.ctx.destination);
      src.start(t);
      src.stop(t + 0.16);
    }
  }

  /** Airy upward whoosh on takeoff. */
  public playJump() {
    if (!this.ctx) return;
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
    gain.gain.setValueAtTime(0.06, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.18);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.ctx.destination);
    src.start(t);
    src.stop(t + 0.2);
  }

  /** A roll: a low cloth-and-suit swish sweeping down, a soft shoulder thump. */
  public playDodge() {
    if (!this.ctx) return;
    const buffer = this.getNoiseBuffer();
    if (!buffer) return;
    const t = this.ctx.currentTime;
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
    gain.connect(this.ctx.destination);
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
    tg.connect(this.ctx.destination);
    thump.start(t);
    thump.stop(t + 0.34);
  }

  // --- Breathing inside the helmet ---
  private breathEffort = 0; // 0 calm .. 1 winded, smoothed
  private breathClock = 0; // seconds into the current breath
  private breathLength = 4.2;

  /**
   * Per frame while playing: the breath follows effort (it climbs fast and
   * stays heavy a while after a sprint) and the air left (short and ragged
   * on a low tank). Quiet: it is the sound of the inside of a helmet.
   */
  public breathe(delta: number, effort: number, o2: number) {
    if (!this.ctx) return;
    const rate = effort > this.breathEffort ? 1.6 : 0.12;
    this.breathEffort += (effort - this.breathEffort) * Math.min(1, rate * delta);
    this.breathClock += delta;
    if (this.breathClock < this.breathLength) return;
    this.breathClock = 0;
    const low = o2 < 0.25 ? (0.25 - Math.max(0, o2)) / 0.25 : 0;
    const e = Math.max(this.breathEffort, low * 0.85);
    this.breathLength = 4.4 - 2.7 * e + (Math.random() - 0.5) * (0.25 + low * 0.9);
    const len = this.breathLength;
    this.playBreath(len * 0.38, true, e, 0);
    this.playBreath(len * 0.46, false, e, len * 0.4);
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
    const peak = (0.01 + 0.032 * effort) * (inhale ? 0.75 : 1);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(peak, t + duration * 0.35);
    g.gain.linearRampToValueAtTime(0.0001, t + duration);
    src.connect(bp);
    bp.connect(lp);
    lp.connect(g);
    g.connect(this.ctx.destination);
    src.start(t);
    src.stop(t + duration + 0.05);
  }

  /** Loose cargo knocked about: a hollow metal clank, louder the harder. */
  public playClank(intensity: number) {
    if (!this.ctx || intensity < 0.04) return;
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
      g.connect(this.ctx.destination);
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
    rg.connect(this.ctx.destination);
    ring.start(t);
    ring.stop(t + 0.32);
  }

  /** Something passed right through where you were: a thin falling whistle. */
  public playEvade() {
    if (!this.ctx) return;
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
    gain.connect(this.ctx.destination);
    osc.start(t);
    osc.stop(t + 0.26);
  }

  /** Bright two-note chime for oxygen canisters. */
  public playPickup() {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    [660, 990].forEach((freq, i) => {
      const osc = this.ctx!.createOscillator();
      const gain = this.ctx!.createGain();
      osc.type = "sine";
      osc.frequency.value = freq;
      const start = t + i * 0.09;
      gain.gain.setValueAtTime(0.12, start);
      gain.gain.exponentialRampToValueAtTime(0.001, start + 0.25);
      osc.connect(gain);
      gain.connect(this.ctx!.destination);
      osc.start(start);
      osc.stop(start + 0.3);
    });
  }

  /** Rising triad with echo — a beacon coming online is a big moment. */
  public playBeaconActivate() {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;

    const delay = this.ctx.createDelay();
    delay.delayTime.value = 0.25;
    const feedback = this.ctx.createGain();
    feedback.gain.value = 0.35;
    delay.connect(feedback);
    feedback.connect(delay);
    delay.connect(this.ctx.destination);

    [440, 554, 659, 880].forEach((freq, i) => {
      const osc = this.ctx!.createOscillator();
      const gain = this.ctx!.createGain();
      osc.type = "triangle";
      osc.frequency.value = freq;
      const start = t + i * 0.12;
      gain.gain.setValueAtTime(0.14, start);
      gain.gain.exponentialRampToValueAtTime(0.001, start + 0.5);
      osc.connect(gain);
      gain.connect(this.ctx!.destination);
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
    const freq = act === 1 ? 62 : act === 2 ? 46 : 55;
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
      this.windGain.connect(this.ctx.destination);
      src.start();
      lfo.start();
    } else if (!on && this.windGain) {
      this.windGain.gain.exponentialRampToValueAtTime(0.0001, t + 3);
      this.windGain = null; // source keeps running silent; next run recreates
    }
  }

  /** Two harsh low blips — suit taking damage. */
  private lastAlarm = 0;
  public playDamageAlarm() {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    if (t - this.lastAlarm < 0.5) return;
    this.lastAlarm = t;
    [0, 0.13].forEach((offset) => {
      const osc = this.ctx!.createOscillator();
      const gain = this.ctx!.createGain();
      osc.type = "square";
      osc.frequency.setValueAtTime(210, t + offset);
      osc.frequency.exponentialRampToValueAtTime(140, t + offset + 0.1);
      gain.gain.setValueAtTime(0.09, t + offset);
      gain.gain.exponentialRampToValueAtTime(0.001, t + offset + 0.12);
      osc.connect(gain);
      gain.connect(this.ctx!.destination);
      osc.start(t + offset);
      osc.stop(t + offset + 0.14);
    });
  }

  /** Snappy descending zap for the arc cutter. */
  /** The charged cutter shot: a deep two-voice sweep with a long tail. */
  public playChargeShot() {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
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
      gain.connect(this.ctx.destination);
      osc.start(t);
      osc.stop(t + 0.5);
    }
  }

  /** The pulse: a low thump that drops away. */
  public playPulse() {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(160, t);
    osc.frequency.exponentialRampToValueAtTime(38, t + 0.4);
    gain.gain.setValueAtTime(0.5, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.5);
    osc.connect(gain);
    gain.connect(this.ctx.destination);
    osc.start(t);
    osc.stop(t + 0.55);
  }

  /** The stalker's tell: three dry clicks, close together. */
  public playStalkerClick() {
    if (!this.ctx) return;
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
      gain.connect(this.ctx.destination);
      osc.start(t);
      osc.stop(t + 0.04);
    }
  }

  /** A burrower about to come up: a low rumble under the feet. */
  public playBurrowerRumble() {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = "sawtooth";
    osc.frequency.setValueAtTime(48, t);
    osc.frequency.linearRampToValueAtTime(70, t + 1.0);
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.linearRampToValueAtTime(0.28, t + 0.6);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 1.15);
    osc.connect(gain);
    gain.connect(this.ctx.destination);
    osc.start(t);
    osc.stop(t + 1.2);
  }

  /** Mites: a dry hiss of many small things. */
  public playMiteHiss() {
    if (!this.ctx) return;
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
    gain.gain.setValueAtTime(0.18, t);
    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.ctx.destination);
    src.start(t);
  }

  /** The tether firing: a fast rising zip. */
  public playTether() {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(300, t);
    osc.frequency.exponentialRampToValueAtTime(1400, t + 0.18);
    gain.gain.setValueAtTime(0.16, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.25);
    osc.connect(gain);
    gain.connect(this.ctx.destination);
    osc.start(t);
    osc.stop(t + 0.27);
  }

  public playArcFire() {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = "sawtooth";
    osc.frequency.setValueAtTime(1900, t);
    osc.frequency.exponentialRampToValueAtTime(320, t + 0.09);
    gain.gain.setValueAtTime(0.09, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.11);
    osc.connect(gain);
    gain.connect(this.ctx.destination);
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
      ng.gain.setValueAtTime(0.12, t);
      ng.gain.exponentialRampToValueAtTime(0.001, t + 0.05);
      src.connect(bp);
      bp.connect(ng);
      ng.connect(this.ctx.destination);
      src.start(t);
      src.stop(t + 0.06);
    }
    const body = this.ctx.createOscillator();
    const bg = this.ctx.createGain();
    body.type = "sine";
    body.frequency.setValueAtTime(140, t);
    body.frequency.exponentialRampToValueAtTime(55, t + 0.08);
    bg.gain.setValueAtTime(0.11, t);
    bg.gain.exponentialRampToValueAtTime(0.001, t + 0.09);
    body.connect(bg);
    bg.connect(this.ctx.destination);
    body.start(t);
    body.stop(t + 0.1);
  }

  /** The cutter connecting: a glassy tick on crystal, a dull knock on rock. */
  public playShotImpact(kind: "crystal" | "rock", killed = false) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    if (kind === "crystal") {
      osc.type = "triangle";
      osc.frequency.setValueAtTime(killed ? 2600 : 2200, t);
      osc.frequency.exponentialRampToValueAtTime(killed ? 900 : 1500, t + 0.06);
      g.gain.setValueAtTime(killed ? 0.13 : 0.08, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.08);
    } else {
      osc.type = "sine";
      osc.frequency.setValueAtTime(220, t);
      osc.frequency.exponentialRampToValueAtTime(90, t + 0.05);
      g.gain.setValueAtTime(0.05, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.06);
    }
    osc.connect(g);
    g.connect(this.ctx.destination);
    osc.start(t);
    osc.stop(t + 0.1);
  }

  /** Low dissonant rumble-chirp when storm-spawn vent from the ground. */
  public playCreatureAlert() {
    if (!this.ctx) return;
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
      gain.connect(this.ctx!.destination);
      osc.start(t);
      osc.stop(t + 0.85);
    });
  }

  /** Glassy shatter when a storm-spawn dies. */
  public playCreatureDeath() {
    if (!this.ctx) return;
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
    gain.connect(this.ctx.destination);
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
    og.connect(this.ctx.destination);
    osc.start(t);
    osc.stop(t + 0.3);
  }

  public playUIClick() {
    if (!this.ctx) return;
    try {
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      
      osc.type = 'sine';
      osc.frequency.setValueAtTime(800, this.ctx.currentTime);
      osc.frequency.exponentialRampToValueAtTime(1200, this.ctx.currentTime + 0.05);
      
      gain.gain.setValueAtTime(0.08, this.ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, this.ctx.currentTime + 0.05);
      
      osc.connect(gain);
      gain.connect(this.ctx.destination);
      
      osc.start();
      osc.stop(this.ctx.currentTime + 0.06);
    } catch (e) {
      console.warn("Error playing UI click", e);
    }
  }
}

export const audioManager = new AudioManager();
