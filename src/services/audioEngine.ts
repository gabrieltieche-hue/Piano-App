interface ActiveVoice {
  stop: (releaseSec?: number) => void;
  sustained: boolean;
}

/**
 * Warm, polyphonic Concert Grand Piano synthesizer built on Web Audio API.
 * Supports shared AudioContext for mic coexistence and sample-accurate future
 * scheduling (`delaySec`) to compensate Android speaker hardware latency.
 */
class PianoAudioEngine {
  private ctx: AudioContext | null = null;
  private dryGain: GainNode | null = null;
  private wetGain: GainNode | null = null;
  private compressor: DynamicsCompressorNode | null = null;
  private pianoWave: PeriodicWave | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private activeVoices = new Map<string, ActiveVoice>();
  private sustainDown = false;

  public ensureContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext })
          .webkitAudioContext;
      if (!AudioCtx) return null;

      const ctx = new AudioCtx();
      this.ctx = ctx;

      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -14;
      comp.knee.value = 18;
      comp.ratio.value = 4;
      comp.attack.value = 0.004;
      comp.release.value = 0.18;

      const master = ctx.createGain();
      master.gain.value = 0.85;

      const dry = ctx.createGain();
      dry.gain.value = 0.84;

      const wet = ctx.createGain();
      wet.gain.value = 0.22;

      const convolver = ctx.createConvolver();
      convolver.buffer = this.createHallImpulse(ctx, 1.35, 3.2);

      const reverbFilter = ctx.createBiquadFilter();
      reverbFilter.type = 'lowpass';
      reverbFilter.frequency.value = 2600;

      dry.connect(comp);
      wet.connect(convolver);
      convolver.connect(reverbFilter);
      reverbFilter.connect(comp);
      comp.connect(master);
      master.connect(ctx.destination);

      this.compressor = comp;
      this.dryGain = dry;
      this.wetGain = wet;

      const real = new Float32Array([0, 0, 0, 0, 0, 0, 0, 0, 0]);
      const imag = new Float32Array([
        0,
        1.0,
        0.52,
        0.24,
        0.13,
        0.07,
        0.035,
        0.015,
        0.008,
      ]);
      this.pianoWave = ctx.createPeriodicWave(real, imag, { disableNormalization: false });

      const noiseLen = Math.floor(ctx.sampleRate * 0.035);
      const nb = ctx.createBuffer(1, noiseLen, ctx.sampleRate);
      const ch = nb.getChannelData(0);
      for (let i = 0; i < noiseLen; i++) {
        const env = Math.exp(-i / (ctx.sampleRate * 0.006));
        ch[i] = (Math.random() * 2 - 1) * env;
      }
      this.noiseBuffer = nb;
    }

    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  public getSharedContext(): AudioContext | null {
    return this.ensureContext();
  }

  public getContext(): AudioContext | null {
    return this.ctx;
  }

  private createHallImpulse(
    ctx: AudioContext,
    durationSec: number,
    decay: number
  ): AudioBuffer {
    const length = Math.floor(ctx.sampleRate * durationSec);
    const impulse = ctx.createBuffer(2, length, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const data = impulse.getChannelData(ch);
      let lp = 0;
      for (let i = 0; i < length; i++) {
        const t = i / length;
        const env = Math.pow(1 - t, decay);
        const white = (Math.random() * 2 - 1) * env;
        lp = lp * 0.72 + white * 0.28;
        data[i] = lp;
      }
    }
    return impulse;
  }

  public unlock(): void {
    this.ensureContext();
  }

  public setSustain(down: boolean): void {
    this.sustainDown = down;
    if (!down) {
      for (const [key, voice] of this.activeVoices.entries()) {
        if (voice.sustained) {
          voice.stop(0.32);
          this.activeVoices.delete(key);
        }
      }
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
    if (!ctx || !this.dryGain || !this.wetGain || !this.pianoWave) return;

    const prev = this.activeVoices.get(keyId);
    if (prev) {
      prev.stop(0.05);
      this.activeVoices.delete(keyId);
    }

    const startTime = ctx.currentTime + Math.max(0, delaySec);
    const freq = 440 * Math.pow(2, (midi - 69) / 12);
    const velNorm = Math.max(0.08, Math.min(1, velocity / 127));

    const registerBalance =
      midi < 48 ? 1.12 : midi > 84 ? 0.78 : 1.0;
    const peakGain = velNorm * 0.26 * volumeMultiplier * registerBalance;
    const decayTime = Math.max(1.2, 4.8 - ((midi - 21) / 87) * 3.1);

    const voiceGain = ctx.createGain();
    voiceGain.gain.setValueAtTime(0.0001, startTime);
    voiceGain.gain.linearRampToValueAtTime(peakGain, startTime + 0.006);
    voiceGain.gain.exponentialRampToValueAtTime(
      Math.max(0.0001, peakGain * 0.42),
      startTime + 0.18
    );
    voiceGain.gain.exponentialRampToValueAtTime(0.0001, startTime + decayTime);

    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.Q.value = 0.7;
    const startCutoff = Math.min(
      9500,
      Math.max(900, freq * (3.2 + velNorm * 5.2))
    );
    const sustainCutoff = Math.min(4200, Math.max(320, freq * 2.1));
    filter.frequency.setValueAtTime(startCutoff, startTime);
    filter.frequency.exponentialRampToValueAtTime(
      sustainCutoff,
      startTime + Math.min(1.4, decayTime * 0.45)
    );

    const pan = ctx.createStereoPanner();
    pan.pan.value = Math.max(-0.48, Math.min(0.48, ((midi - 64) / 44) * 0.48));

    const oscA = ctx.createOscillator();
    oscA.setPeriodicWave(this.pianoWave);
    oscA.frequency.setValueAtTime(freq, startTime);
    oscA.detune.value = -1.6;

    const oscB = ctx.createOscillator();
    oscB.setPeriodicWave(this.pianoWave);
    oscB.frequency.setValueAtTime(freq, startTime);
    oscB.detune.value = +1.8;

    const bodyOsc = ctx.createOscillator();
    bodyOsc.type = 'sine';
    bodyOsc.frequency.setValueAtTime(freq, startTime);
    const bodyGain = ctx.createGain();
    bodyGain.gain.value = 0.34;

    oscA.connect(filter);
    oscB.connect(filter);
    bodyOsc.connect(bodyGain);
    bodyGain.connect(filter);

    let noiseSrc: AudioBufferSourceNode | null = null;
    if (this.noiseBuffer) {
      noiseSrc = ctx.createBufferSource();
      noiseSrc.buffer = this.noiseBuffer;
      const hammerFilter = ctx.createBiquadFilter();
      hammerFilter.type = 'bandpass';
      hammerFilter.frequency.value = Math.min(3200, Math.max(240, freq * 2.2));
      hammerFilter.Q.value = 1.4;
      const hammerGain = ctx.createGain();
      hammerGain.gain.value = peakGain * 0.28 * velNorm;
      noiseSrc.connect(hammerFilter);
      hammerFilter.connect(hammerGain);
      hammerGain.connect(voiceGain);
      noiseSrc.start(startTime);
    }

    filter.connect(voiceGain);
    voiceGain.connect(pan);
    pan.connect(this.dryGain);
    pan.connect(this.wetGain);

    oscA.start(startTime);
    oscB.start(startTime);
    bodyOsc.start(startTime);

    let stopped = false;
    const stop = (releaseSec = 0.28) => {
      if (stopped) return;
      stopped = true;
      const t = Math.max(ctx.currentTime, startTime);
      voiceGain.gain.cancelScheduledValues(t);
      voiceGain.gain.setValueAtTime(Math.max(0.0001, voiceGain.gain.value), t);
      voiceGain.gain.exponentialRampToValueAtTime(0.0001, t + releaseSec);
      setTimeout(() => {
        try {
          oscA.stop();
          oscB.stop();
          bodyOsc.stop();
          noiseSrc?.stop();
          pan.disconnect();
        } catch {
          // Already stopped
        }
      }, Math.max(0, (t - ctx.currentTime + releaseSec) * 1000 + 50));
    };

    this.activeVoices.set(keyId, { stop, sustained: false });

    if (autoStopSec !== undefined && autoStopSec > 0) {
      setTimeout(() => {
        this.releaseNote(keyId);
      }, (Math.max(0, delaySec) + autoStopSec) * 1000);
    }
  }

  public releaseNote(keyId: string): void {
    const voice = this.activeVoices.get(keyId);
    if (!voice) return;
    if (this.sustainDown) {
      voice.sustained = true;
      return;
    }
    voice.stop(0.28);
    this.activeVoices.delete(keyId);
  }

  public stopAll(): void {
    for (const voice of this.activeVoices.values()) {
      voice.stop(0.08);
    }
    this.activeVoices.clear();
  }

  public playMetronomeClick(accent: boolean, delaySec = 0): void {
    const ctx = this.ensureContext();
    if (!ctx || !this.dryGain) return;

    const startTime = ctx.currentTime + Math.max(0, delaySec);
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(accent ? 1240 : 860, startTime);
    osc.frequency.exponentialRampToValueAtTime(accent ? 620 : 440, startTime + 0.03);
    gain.gain.setValueAtTime(accent ? 0.22 : 0.12, startTime);
    gain.gain.exponentialRampToValueAtTime(0.0001, startTime + 0.045);
    osc.connect(gain);
    gain.connect(this.dryGain);
    osc.start(startTime);
    osc.stop(startTime + 0.05);
  }
}

export const audioEngine = new PianoAudioEngine();
