interface ActiveVoice {
  keyId: string;
  midi: number;
  createdAtMs: number;
  sustained: boolean;
  stop: (releaseSec?: number) => void;
}

const MAX_POLYPHONY = 28;
const MAX_SAME_MIDI_VOICES = 2;

/**
 * Low-CPU, click-free Concert Grand Piano synthesizer built on Web Audio API.
 * Features voice stealing (28 voices max), master dynamics headroom, lightweight
 * stereo early-reflection hall ambience (zero heavy ConvolverNode spikes),
 * and sample-accurate future scheduling (`delaySec`).
 */
class PianoAudioEngine {
  private ctx: AudioContext | null = null;
  private dryGain: GainNode | null = null;
  private wetGain: GainNode | null = null;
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

      const ctx = new AudioCtx({ latencyHint: 'interactive' });
      this.ctx = ctx;

      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -12;
      comp.knee.value = 16;
      comp.ratio.value = 6;
      comp.attack.value = 0.002;
      comp.release.value = 0.14;

      const master = ctx.createGain();
      master.gain.value = 0.80;

      const dry = ctx.createGain();
      dry.gain.value = 0.88;

      // Lightweight warm concert hall ambience (2 cross-filtered delay taps instead of heavy ConvolverNode)
      const wet = ctx.createGain();
      wet.gain.value = 0.16;

      const delayL = ctx.createDelay(0.1);
      delayL.delayTime.value = 0.029;
      const delayR = ctx.createDelay(0.1);
      delayR.delayTime.value = 0.043;

      const fbL = ctx.createGain();
      fbL.gain.value = 0.24;
      const fbR = ctx.createGain();
      fbR.gain.value = 0.22;

      const hallFilter = ctx.createBiquadFilter();
      hallFilter.type = 'lowpass';
      hallFilter.frequency.value = 2400;

      const merger = ctx.createChannelMerger(2);

      dry.connect(comp);
      wet.connect(hallFilter);
      hallFilter.connect(delayL);
      hallFilter.connect(delayR);
      delayL.connect(fbR);
      fbR.connect(delayR);
      delayR.connect(fbL);
      fbL.connect(delayL);
      delayL.connect(merger, 0, 0);
      delayR.connect(merger, 0, 1);
      merger.connect(comp);

      comp.connect(master);
      master.connect(ctx.destination);

      this.dryGain = dry;
      this.wetGain = wet;

      const real = new Float32Array([0, 0, 0, 0, 0, 0, 0, 0, 0]);
      const imag = new Float32Array([
        0,
        1.0,
        0.50,
        0.22,
        0.12,
        0.06,
        0.03,
        0.014,
        0.006,
      ]);
      this.pianoWave = ctx.createPeriodicWave(real, imag, {
        disableNormalization: false,
      });

      const noiseLen = Math.floor(ctx.sampleRate * 0.024);
      const nb = ctx.createBuffer(1, noiseLen, ctx.sampleRate);
      const ch = nb.getChannelData(0);
      for (let i = 0; i < noiseLen; i++) {
        const env = Math.exp(-i / (ctx.sampleRate * 0.005));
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

  public unlock(): void {
    this.ensureContext();
  }

  public setSustain(down: boolean): void {
    this.sustainDown = down;
    if (!down) {
      for (const [key, voice] of this.activeVoices.entries()) {
        if (voice.sustained) {
          this.activeVoices.delete(key);
          voice.stop(0.28);
        }
      }
    }
  }

  private enforcePolyphonyLimits(midi: number): void {
    // 1. Cap overlapping voices on exact same pitch (rapid repeats)
    const sameMidiVoices: ActiveVoice[] = [];
    for (const v of this.activeVoices.values()) {
      if (v.midi === midi) sameMidiVoices.push(v);
    }
    if (sameMidiVoices.length >= MAX_SAME_MIDI_VOICES) {
      sameMidiVoices.sort((a, b) => a.createdAtMs - b.createdAtMs);
      const toSteal = sameMidiVoices.slice(
        0,
        sameMidiVoices.length - MAX_SAME_MIDI_VOICES + 1
      );
      for (const v of toSteal) {
        this.activeVoices.delete(v.keyId);
        v.stop(0.035);
      }
    }

    // 2. Cap total active voices cleanly so tablet CPU never drops frames or crackles
    if (this.activeVoices.size >= MAX_POLYPHONY) {
      const oldest = Array.from(this.activeVoices.values()).sort(
        (a, b) => a.createdAtMs - b.createdAtMs
      );
      const excess = this.activeVoices.size - MAX_POLYPHONY + 1;
      for (let i = 0; i < excess; i++) {
        const victim = oldest[i];
        if (!victim) break;
        this.activeVoices.delete(victim.keyId);
        victim.stop(0.04);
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
      this.activeVoices.delete(keyId);
      prev.stop(0.035);
    }

    this.enforcePolyphonyLimits(midi);

    const startTime = ctx.currentTime + Math.max(0, delaySec);
    const freq = 440 * Math.pow(2, (midi - 69) / 12);
    const velNorm = Math.max(0.08, Math.min(1, velocity / 127));

    const registerBalance = midi < 48 ? 1.08 : midi > 84 ? 0.76 : 1.0;
    const peakGain = velNorm * 0.24 * volumeMultiplier * registerBalance;
    const decayTime = Math.max(1.0, 4.2 - ((midi - 21) / 87) * 2.8);

    const voiceGain = ctx.createGain();
    voiceGain.gain.setValueAtTime(0.0001, startTime);
    voiceGain.gain.linearRampToValueAtTime(peakGain, startTime + 0.005);
    voiceGain.gain.exponentialRampToValueAtTime(
      Math.max(0.0001, peakGain * 0.40),
      startTime + 0.16
    );
    voiceGain.gain.exponentialRampToValueAtTime(0.0001, startTime + decayTime);

    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.Q.value = 0.65;
    const startCutoff = Math.min(9000, Math.max(850, freq * (3.1 + velNorm * 4.8)));
    const sustainCutoff = Math.min(3800, Math.max(300, freq * 2.0));
    filter.frequency.setValueAtTime(startCutoff, startTime);
    filter.frequency.exponentialRampToValueAtTime(
      sustainCutoff,
      startTime + Math.min(1.2, decayTime * 0.42)
    );

    const pan = ctx.createStereoPanner();
    pan.pan.value = Math.max(-0.45, Math.min(0.45, ((midi - 64) / 44) * 0.45));

    const oscA = ctx.createOscillator();
    oscA.setPeriodicWave(this.pianoWave);
    oscA.frequency.setValueAtTime(freq, startTime);
    oscA.detune.value = -1.4;

    const oscB = ctx.createOscillator();
    oscB.setPeriodicWave(this.pianoWave);
    oscB.frequency.setValueAtTime(freq, startTime);
    oscB.detune.value = +1.5;

    oscA.connect(filter);
    oscB.connect(filter);

    let noiseSrc: AudioBufferSourceNode | null = null;
    if (this.noiseBuffer && velNorm > 0.25) {
      noiseSrc = ctx.createBufferSource();
      noiseSrc.buffer = this.noiseBuffer;
      const hammerFilter = ctx.createBiquadFilter();
      hammerFilter.type = 'bandpass';
      hammerFilter.frequency.value = Math.min(3000, Math.max(240, freq * 2.1));
      hammerFilter.Q.value = 1.3;
      const hammerGain = ctx.createGain();
      hammerGain.gain.value = peakGain * 0.22 * velNorm;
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
    oscA.stop(startTime + decayTime + 0.08);
    oscB.stop(startTime + decayTime + 0.08);

    let stopped = false;
    let autoStopTimer: number | null = null;

    const cleanupNodes = () => {
      try {
        oscA.disconnect();
        oscB.disconnect();
        filter.disconnect();
        voiceGain.disconnect();
        pan.disconnect();
      } catch {
        // Already cleaned up
      }
      const cur = this.activeVoices.get(keyId);
      if (cur && cur.stop === stop) {
        this.activeVoices.delete(keyId);
      }
    };

    oscA.onended = cleanupNodes;

    const stop = (releaseSec = 0.24) => {
      if (stopped) return;
      stopped = true;
      if (autoStopTimer !== null) {
        window.clearTimeout(autoStopTimer);
        autoStopTimer = null;
      }

      const now = ctx.currentTime;
      const releaseStart = Math.max(now, startTime);
      const tau = Math.max(0.012, releaseSec / 3.5);

      try {
        voiceGain.gain.cancelScheduledValues(releaseStart);
        // Safe exponential decay using setTargetAtTime — never pops or clicks mid-ramp!
        voiceGain.gain.setTargetAtTime(0.00001, releaseStart, tau);
        const stopAt = releaseStart + releaseSec + 0.04;
        oscA.stop(stopAt);
        oscB.stop(stopAt);
        if (noiseSrc) {
          try {
            noiseSrc.stop(stopAt);
          } catch {
            // Already ended
          }
        }
      } catch {
        cleanupNodes();
      }
    };

    const voice: ActiveVoice = {
      keyId,
      midi,
      createdAtMs: performance.now(),
      sustained: false,
      stop,
    };

    this.activeVoices.set(keyId, voice);

    if (autoStopSec !== undefined && autoStopSec > 0) {
      autoStopTimer = window.setTimeout(() => {
        autoStopTimer = null;
        if (this.activeVoices.get(keyId) === voice) {
          this.releaseNote(keyId);
        }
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
    this.activeVoices.delete(keyId);
    voice.stop(0.24);
  }

  public stopAll(): void {
    const voices = Array.from(this.activeVoices.values());
    this.activeVoices.clear();
    for (const voice of voices) {
      voice.stop(0.06);
    }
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
    gain.gain.setValueAtTime(accent ? 0.20 : 0.11, startTime);
    gain.gain.exponentialRampToValueAtTime(0.0001, startTime + 0.045);
    osc.connect(gain);
    gain.connect(this.dryGain);
    osc.start(startTime);
    osc.stop(startTime + 0.05);
    osc.onended = () => {
      try {
        osc.disconnect();
        gain.disconnect();
      } catch {
        // ignore
      }
    };
  }
}

export const audioEngine = new PianoAudioEngine();
