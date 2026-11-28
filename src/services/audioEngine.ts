/**
 * Midee-grade piano engine.
 *
 * Design goals (replacing the previous per-note 2-oscillator synth):
 *  - NEVER drop a note because of polyphony: 96 voices, gentle stealing only
 *    when a real ceiling is reached, and no per-pitch voice cap of 2.
 *  - Sample-accurate scheduling: every note is started with an absolute
 *    AudioContext timestamp (`when`), never with a JS timer.
 *  - Real piano timbre: a bank of additive piano samples (inharmonic partials,
 *    hammer noise, per-partial decay, two detuned strings) rendered once in the
 *    background with OfflineAudioContext, then played back through a single
 *    AudioBufferSourceNode per note - far richer AND far cheaper than live
 *    oscillator stacks at 60 fps.
 *  - Lightweight stereo hall (delay network, no ConvolverNode spikes) and a
 *    master limiter so dense passages stay clean.
 *  - Graceful degradation: a procedural voice is used for the first few ms
 *    while the sample bank is still rendering, and on any browser that refuses
 *    OfflineAudioContext.
 */

interface Voice {
  keyId: string;
  midi: number;
  startMs: number;
  gain: GainNode;
  pan: StereoPannerNode;
  sources: AudioScheduledSourceNode[];
  released: boolean;
  sustained: boolean;
  stop: (releaseSec?: number) => void;
}

interface SampleEntry {
  base: number;
  buffer: AudioBuffer;
}

const MIN_MIDI = 21;
const MAX_MIDI = 108;
const SAMPLE_STEP = 3;
const MAX_VOICES = 96;
const MAX_SAME_PITCH = 6;
const RELEASE_SEC = 0.18;

class PianoAudioEngine {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private limiter: DynamicsCompressorNode | null = null;
  private dryGain: GainNode | null = null;
  private wetGain: GainNode | null = null;
  private sampleBank = new Map<number, AudioBuffer>();
  private bankOrder: number[] = [];
  private bankPromise: Promise<void> | null = null;
  private bankIndex = 0;
  private activeVoices = new Map<string, Voice>();
  private fallbackWave: PeriodicWave | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private sustainDown = false;

  // ---------------------------------------------------------------- context --

  public ensureContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;

    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext })
          .webkitAudioContext;
      if (!AudioCtx) return null;

      let ctx: AudioContext;
      try {
        ctx = new AudioCtx({ latencyHint: 'interactive' });
      } catch {
        ctx = new AudioCtx();
      }
      this.ctx = ctx;
      this.buildGraph(ctx);
      this.bankOrder = this.buildBankOrder();

      // Kick sample rendering off as soon as we have a context: it is async and
      // chunked so the first interaction never blocks.
      void this.warmup();
    }

    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  private buildGraph(ctx: AudioContext): void {
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -6;
    limiter.knee.value = 8;
    limiter.ratio.value = 5;
    limiter.attack.value = 0.002;
    limiter.release.value = 0.18;

    const master = ctx.createGain();
    master.gain.value = 0.92;

    const dry = ctx.createGain();
    dry.gain.value = 0.9;

    const wet = ctx.createGain();
    wet.gain.value = 0.26;

    // --- Warm stereo hall: pre-delay + damped delay network (cheap, stable) ---
    const pre = ctx.createGain();
    pre.gain.value = 0.62;

    const damp = ctx.createBiquadFilter();
    damp.type = 'lowpass';
    damp.frequency.value = 3400;
    damp.Q.value = 0.4;

    const tapTimes = [0.023, 0.037, 0.053, 0.071];
    const delays = tapTimes.map((t) => {
      const d = ctx.createDelay(0.25);
      d.delayTime.value = t;
      return d;
    });
    const feedback = [0.34, 0.31, 0.28, 0.26];
    const fbs = delays.map((_, i) => {
      const f = ctx.createGain();
      f.gain.value = feedback[i];
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 2600 + i * 260;
      return { f, lp };
    });

    dry.connect(master);
    wet.connect(master);

    pre.connect(damp);
    for (let i = 0; i < 4; i++) {
      damp.connect(delays[i]);
      delays[i].connect(fbs[i].f);
      fbs[i].f.connect(fbs[i].lp);
      fbs[i].lp.connect(delays[(i + 1) % 4]);
    }

    const merger = ctx.createChannelMerger(2);
    delays[0].connect(merger, 0, 0);
    delays[2].connect(merger, 0, 0);
    delays[1].connect(merger, 0, 1);
    delays[3].connect(merger, 0, 1);
    merger.connect(wet);

    master.connect(limiter);
    limiter.connect(ctx.destination);

    this.limiter = limiter;
    this.master = master;
    this.dryGain = dry;
    this.wetGain = wet;
    this.hallSend = pre;

    // Bright, piano-like harmonic series used only by the fallback voice.
    const real = new Float32Array([0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    const imag = new Float32Array([
      0, 1, 0.62, 0.34, 0.2, 0.13, 0.085, 0.055, 0.035, 0.022,
    ]);
    this.fallbackWave = ctx.createPeriodicWave(real, imag, {
      disableNormalization: false,
    });

    // Short hammer/attack noise, reused by the fallback voice.
    const len = Math.floor(ctx.sampleRate * 0.03);
    const nb = ctx.createBuffer(1, len, ctx.sampleRate);
    const ch = nb.getChannelData(0);
    for (let i = 0; i < len; i++) {
      const env = Math.exp(-i / (ctx.sampleRate * 0.0055));
      ch[i] = (Math.random() * 2 - 1) * env;
    }
    this.noiseBuffer = nb;
  }

  private hallSend: GainNode | null = null;

  public getSharedContext(): AudioContext | null {
    return this.ensureContext();
  }

  public getContext(): AudioContext | null {
    return this.ctx;
  }

  /** Must be called from a user gesture on iOS/Android. */
  public unlock(): void {
    this.ensureContext();
  }

  public isSampleBankReady(): boolean {
    return this.sampleBank.size >= this.bankOrder.length && this.bankOrder.length > 0;
  }

  public getSampleBankProgress(): { ready: number; total: number } {
    return { ready: this.sampleBank.size, total: this.bankOrder.length };
  }

  /** Starts (or resumes) the one-time background rendering of the piano bank. */
  public warmup(): Promise<void> {
    if (this.bankPromise) return this.bankPromise;
    const ctx = this.ctx;
    if (!ctx) return Promise.resolve();

    this.bankPromise = this.renderBank(ctx).catch(() => {
      // Sample rendering is a bonus: the procedural voice keeps working.
    });
    return this.bankPromise;
  }

  // ------------------------------------------------------------------- bank --

  private buildBankOrder(): number[] {
    const bases: number[] = [];
    for (let m = MIN_MIDI; m <= MAX_MIDI; m += SAMPLE_STEP) bases.push(m);
    // Middle register first so the most-used octaves are available immediately.
    return bases.sort((a, b) => Math.abs(a - 60) - Math.abs(b - 60));
  }

  private async renderBank(ctx: AudioContext): Promise<void> {
    const order = this.bankOrder.slice(this.bankIndex);
    for (let i = 0; i < order.length; i++) {
      const midi = order[i];
      const buffer = await this.renderNote(ctx, midi).catch(() => null);
      if (buffer) this.sampleBank.set(midi, buffer);
      this.bankIndex++;
      // Yield every few samples so scrolling/typing stays perfectly smooth.
      if (i % 3 === 2) {
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
      }
    }
  }

  private async renderNote(ctx: AudioContext, midi: number): Promise<AudioBuffer | null> {
    if (typeof OfflineAudioContext === 'undefined') return null;
    const rate = ctx.sampleRate;
    const bass = midi < 42;
    const lowMid = midi < 60;
    const duration = bass ? 3.8 : lowMid ? 3.0 : midi < 84 ? 2.2 : 1.6;
    const length = Math.max(1, Math.ceil(duration * rate));

    const offline = new OfflineAudioContext(1, length, rate);
    const f0 = 440 * Math.pow(2, (midi - 69) / 12);

    const tone = offline.createBiquadFilter();
    tone.type = 'lowpass';
    tone.frequency.value = Math.min(rate * 0.42, Math.max(1800, f0 * 14));
    tone.Q.value = 0.35;

    const out = offline.createGain();
    out.gain.value = 1;
    tone.connect(out);
    out.connect(offline.destination);

    const partials = bass ? 18 : lowMid ? 14 : midi < 84 ? 10 : 7;
    const inharmonicity = bass ? 0.00035 : 0.00075;
    const brightDecay = bass ? 3.5 : lowMid ? 2.7 : 1.9;

    for (let n = 1; n <= partials; n++) {
      const partialFreq = f0 * n * Math.sqrt(1 + inharmonicity * n * n);
      if (partialFreq > rate * 0.44) break;

      const amplitude = 1 / Math.pow(n, n === 1 ? 1.05 : 1.35);
      const decay = brightDecay / (1 + 0.55 * (n - 1));
      // Two slightly detuned strings for the first partials = real piano beating.
      const detunes = n <= 3 ? [-1.1, 1.1] : [0];

      for (const detune of detunes) {
        const osc = offline.createOscillator();
        osc.type = 'sine';
        osc.frequency.value = partialFreq;
        osc.detune.value = detune - n * 0.35;

        const g = offline.createGain();
        const amp = amplitude * (detune === 0 ? 1 : 0.6);
        const attack = 0.003 + n * 0.0006;
        g.gain.setValueAtTime(0.0001, 0);
        g.gain.linearRampToValueAtTime(amp, attack);
        g.gain.exponentialRampToValueAtTime(
          Math.max(0.0002, amp * 0.3),
          Math.max(0.06, decay * 0.2)
        );
        g.gain.exponentialRampToValueAtTime(0.0001, decay);

        osc.connect(g);
        g.connect(tone);
        osc.start(0);
        osc.stop(duration);
      }
    }

    // Hammer strike: short filtered noise burst above the fundamental.
    const noiseLen = Math.floor(rate * 0.05);
    const noise = offline.createBuffer(1, noiseLen, rate);
    const noiseData = noise.getChannelData(0);
    for (let i = 0; i < noiseLen; i++) {
      noiseData[i] =
        (Math.random() * 2 - 1) * Math.exp(-i / (rate * 0.008));
    }
    const hammer = offline.createBufferSource();
    hammer.buffer = noise;
    const hammerFilter = offline.createBiquadFilter();
    hammerFilter.type = 'bandpass';
    hammerFilter.frequency.value = Math.min(rate * 0.4, Math.max(320, f0 * 2.4));
    hammerFilter.Q.value = 1.1;
    const hammerGain = offline.createGain();
    hammerGain.gain.value = bass ? 0.09 : 0.055;
    hammer.connect(hammerFilter);
    hammerFilter.connect(hammerGain);
    hammerGain.connect(out);
    hammer.start(0);

    const rendered = await offline.startRendering();

    // Normalize the rendered sample so voices mix predictably.
    const data = rendered.getChannelData(0);
    let peak = 0;
    for (let i = 0; i < data.length; i++) {
      const v = Math.abs(data[i]);
      if (v > peak) peak = v;
    }
    if (peak > 0.0001) {
      const scale = 0.86 / peak;
      for (let i = 0; i < data.length; i++) data[i] *= scale;
    }
    return rendered;
  }

  private findSample(midi: number): SampleEntry | null {
    if (this.sampleBank.size === 0) return null;
    const ideal =
      MIN_MIDI + Math.round((midi - MIN_MIDI) / SAMPLE_STEP) * SAMPLE_STEP;
    const offsets = [0, -3, 3, -6, 6, -9, 9, -12, 12, -15, 15];
    for (const offset of offsets) {
      const buffer = this.sampleBank.get(ideal + offset);
      if (buffer) return { base: ideal + offset, buffer };
    }
    const fallbackKey = Array.from(this.sampleBank.keys())[0];
    if (fallbackKey === undefined) return null;
    return { base: fallbackKey, buffer: this.sampleBank.get(fallbackKey)! };
  }

  // ---------------------------------------------------------------- voices ---

  private enforcePolyphony(midi: number): void {
    // Same pitch: allow generous repeats (fast trills/octave doubling) but never
    // let one key eat the whole voice budget.
    const samePitch: Voice[] = [];
    for (const v of this.activeVoices.values()) {
      if (v.midi === midi && !v.released) samePitch.push(v);
    }
    if (samePitch.length >= MAX_SAME_PITCH) {
      samePitch.sort((a, b) => a.startMs - b.startMs);
      for (const victim of samePitch.slice(0, samePitch.length - MAX_SAME_PITCH + 1)) {
        this.activeVoices.delete(victim.keyId);
        victim.stop(0.03);
      }
    }

    if (this.activeVoices.size < MAX_VOICES) return;

    // Prefer stealing already-released tails, then the quietest oldest voices.
    const victims = Array.from(this.activeVoices.values()).sort((a, b) => {
      if (a.released !== b.released) return a.released ? -1 : 1;
      return a.startMs - b.startMs;
    });
    const excess = this.activeVoices.size - MAX_VOICES + 1;
    for (let i = 0; i < excess && i < victims.length; i++) {
      const victim = victims[i];
      this.activeVoices.delete(victim.keyId);
      victim.stop(0.04);
    }
  }

  public playNote(
    keyId: string,
    midi: number,
    velocity = 85,
    volumeMultiplier = 1.0,
    autoStopSec?: number,
    delaySec = 0
  ): void {
    const ctx = this.ensureContext();
    if (!ctx || !this.dryGain || !this.wetGain || !this.hallSend) return;
    if (midi < 0 || midi > 127) return;

    const previous = this.activeVoices.get(keyId);
    if (previous) {
      this.activeVoices.delete(keyId);
      previous.stop(0.02);
    }

    this.enforcePolyphony(midi);

    const startTime = ctx.currentTime + Math.max(0, delaySec);
    const safeVelocity = Math.max(1, Math.min(127, velocity));
    const velNorm = Math.pow(safeVelocity / 127, 1.5);
    const registerGain = midi < 48 ? 1.05 : midi > 84 ? 0.82 : 1;
    const peak = Math.max(
      0.0008,
      velNorm * 0.55 * Math.max(0.02, volumeMultiplier) * registerGain
    );

    const pan = ctx.createStereoPanner();
    const panValue = Math.max(-0.55, Math.min(0.55, ((midi - 64) / 44) * 0.5));
    pan.pan.setValueAtTime(panValue, startTime);
    pan.connect(this.dryGain);
    if (this.hallSend) pan.connect(this.hallSend);

    const sample = this.findSample(midi);
    if (sample) {
      this.startSampledVoice({
        ctx,
        keyId,
        midi,
        startTime,
        peak,
        pan,
        sample,
        autoStopSec,
      });
    } else {
      this.startProceduralVoice({
        ctx,
        keyId,
        midi,
        startTime,
        peak,
        pan,
        autoStopSec,
        velNorm,
      });
    }

    if (this.sustainDown) {
      const voice = this.activeVoices.get(keyId);
      if (voice) voice.sustained = true;
    }
  }

  private registerVoice(
    keyId: string,
    midi: number,
    gain: GainNode,
    pan: StereoPannerNode,
    sources: AudioScheduledSourceNode[],
    stop: (releaseSec?: number) => void
  ): Voice {
    const voice: Voice = {
      keyId,
      midi,
      startMs: performance.now(),
      gain,
      pan,
      sources,
      released: false,
      sustained: false,
      stop,
    };
    this.activeVoices.set(keyId, voice);
    return voice;
  }

  /**
   * Fades an AudioParam to silence from its *actual scheduled* value, without
   * ever reading a stale `.value` (which used to cut short notes to a click).
   */
  private fadeOutAt(param: AudioParam, at: number, tau: number): void {
    const holdable = param as AudioParam & {
      cancelAndHoldAtTime?: (time: number) => AudioParam;
    };
    if (typeof holdable.cancelAndHoldAtTime === 'function') {
      holdable.cancelAndHoldAtTime(at);
    } else {
      param.cancelScheduledValues(at);
    }
    param.setTargetAtTime(0.0001, at, Math.max(0.004, tau));
  }

  private finalize(keyId: string, voice: Voice, disconnect: () => void): void {
    const current = this.activeVoices.get(keyId);
    if (current === voice) this.activeVoices.delete(keyId);
    try {
      disconnect();
    } catch {
      // already disconnected
    }
  }

  private startSampledVoice(params: {
    ctx: AudioContext;
    keyId: string;
    midi: number;
    startTime: number;
    peak: number;
    pan: StereoPannerNode;
    sample: SampleEntry;
    autoStopSec?: number;
  }): void {
    const { ctx, keyId, midi, startTime, peak, pan, sample, autoStopSec } = params;

    const source = ctx.createBufferSource();
    source.buffer = sample.buffer;
    source.playbackRate.value = Math.pow(2, (midi - sample.base) / 12);

    const tone = ctx.createBiquadFilter();
    tone.type = 'lowpass';
    tone.Q.value = 0.5;
    const brightness = Math.min(15500, Math.max(1400, 1200 + peak * 21000));
    tone.frequency.setValueAtTime(brightness, startTime);
    tone.frequency.setTargetAtTime(
      Math.max(900, brightness * 0.6),
      startTime + 0.09,
      0.6
    );

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, startTime);
    gain.gain.linearRampToValueAtTime(peak, startTime + 0.005);

    const realDuration = sample.buffer.duration / source.playbackRate.value;
    let stopAt = startTime + realDuration + 0.05;
    if (autoStopSec !== undefined && autoStopSec > 0) {
      const offAt = startTime + Math.max(0.03, autoStopSec);
      this.fadeOutAt(gain.gain, offAt, 0.03);
      stopAt = Math.min(stopAt, offAt + 0.3);
    }

    source.connect(tone);
    tone.connect(gain);
    gain.connect(pan);

    source.start(startTime);
    try {
      source.stop(stopAt);
    } catch {
      // ignore
    }

    let stopped = false;
    const stop = (releaseSec = RELEASE_SEC) => {
      if (stopped) return;
      stopped = true;
      const now = ctx.currentTime;
      const releaseStart = Math.max(now, startTime);
      try {
        this.fadeOutAt(gain.gain, releaseStart, Math.max(0.008, releaseSec / 3));
        source.stop(releaseStart + releaseSec + 0.06);
      } catch {
        // already stopping
      }
    };

    const voice = this.registerVoice(keyId, midi, gain, pan, [source], stop);

    source.onended = () => {
      this.finalize(keyId, voice, () => {
        source.disconnect();
        tone.disconnect();
        gain.disconnect();
        pan.disconnect();
      });
    };
  }

  private startProceduralVoice(params: {
    ctx: AudioContext;
    keyId: string;
    midi: number;
    startTime: number;
    peak: number;
    pan: StereoPannerNode;
    autoStopSec?: number;
    velNorm: number;
  }): void {
    const { ctx, keyId, midi, startTime, peak, pan, autoStopSec, velNorm } = params;
    if (!this.fallbackWave) return;

    const freq = 440 * Math.pow(2, (midi - 69) / 12);
    const decay = Math.max(1.1, 4.0 - ((midi - 21) / 87) * 2.6);

    const tone = ctx.createBiquadFilter();
    tone.type = 'lowpass';
    tone.Q.value = 0.6;
    const cutoff = Math.min(12000, Math.max(900, freq * (3 + velNorm * 5)));
    tone.frequency.setValueAtTime(cutoff, startTime);
    tone.frequency.exponentialRampToValueAtTime(
      Math.max(400, freq * 1.8),
      startTime + Math.min(1.1, decay * 0.45)
    );

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, startTime);
    gain.gain.linearRampToValueAtTime(peak * 0.8, startTime + 0.006);
    gain.gain.exponentialRampToValueAtTime(
      Math.max(0.0001, peak * 0.32),
      startTime + 0.18
    );
    gain.gain.exponentialRampToValueAtTime(0.0001, startTime + decay);

    const sources: AudioScheduledSourceNode[] = [];
    for (const detune of [-1.5, 1.5]) {
      const osc = ctx.createOscillator();
      osc.setPeriodicWave(this.fallbackWave);
      osc.frequency.setValueAtTime(freq, startTime);
      osc.detune.value = detune;
      osc.connect(tone);
      osc.start(startTime);
      sources.push(osc);
    }

    let stopAt = startTime + decay + 0.08;
    if (autoStopSec !== undefined && autoStopSec > 0) {
      const offAt = startTime + Math.max(0.03, autoStopSec);
      this.fadeOutAt(gain.gain, offAt, 0.03);
      stopAt = Math.min(stopAt, offAt + 0.3);
    }

    tone.connect(gain);
    gain.connect(pan);
    for (const source of sources) {
      try {
        source.stop(stopAt);
      } catch {
        // ignore
      }
    }

    const stop = (releaseSec = RELEASE_SEC) => {
      const now = ctx.currentTime;
      const releaseStart = Math.max(now, startTime);
      try {
        this.fadeOutAt(gain.gain, releaseStart, Math.max(0.008, releaseSec / 3));
        for (const source of sources) source.stop(releaseStart + releaseSec + 0.06);
      } catch {
        // already stopping
      }
    };

    const voice = this.registerVoice(keyId, midi, gain, pan, sources, stop);
    const first = sources[0];
    first.onended = () => {
      this.finalize(keyId, voice, () => {
        tone.disconnect();
        gain.disconnect();
        pan.disconnect();
        for (const source of sources) source.disconnect();
      });
    };
  }

  // ------------------------------------------------------------ performance --

  public setSustain(down: boolean): void {
    this.sustainDown = down;
    if (down) return;
    for (const [keyId, voice] of Array.from(this.activeVoices.entries())) {
      if (!voice.sustained) continue;
      this.activeVoices.delete(keyId);
      voice.stop(RELEASE_SEC);
    }
  }

  public releaseNote(keyId: string): void {
    const voice = this.activeVoices.get(keyId);
    if (!voice) return;
    if (this.sustainDown) {
      voice.sustained = true;
      return;
    }
    voice.released = true;
    this.activeVoices.delete(keyId);
    voice.stop(RELEASE_SEC);
  }

  public stopAll(): void {
    const voices = Array.from(this.activeVoices.values());
    this.activeVoices.clear();
    for (const voice of voices) voice.stop(0.05);
  }

  public playMetronomeClick(accent: boolean, delaySec = 0): void {
    const ctx = this.ensureContext();
    if (!ctx || !this.dryGain) return;

    const startTime = ctx.currentTime + Math.max(0, delaySec);
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(accent ? 1320 : 880, startTime);
    osc.frequency.exponentialRampToValueAtTime(accent ? 660 : 440, startTime + 0.03);
    gain.gain.setValueAtTime(accent ? 0.18 : 0.09, startTime);
    gain.gain.exponentialRampToValueAtTime(0.0001, startTime + 0.05);
    osc.connect(gain);
    gain.connect(this.dryGain);
    osc.start(startTime);
    osc.stop(startTime + 0.06);
    osc.onended = () => {
      try {
        osc.disconnect();
        gain.disconnect();
      } catch {
        // ignore
      }
    };
  }

  /** Number of currently ringing voices (diagnostics / tests). */
  public getVoiceCount(): number {
    return this.activeVoices.size;
  }
}

export const audioEngine = new PianoAudioEngine();
