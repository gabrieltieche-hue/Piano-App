import {
  buildCalibrationFromMeasurements,
  computeRms,
  createFreePlayTrackerState,
  DEFAULT_CALIBRATION,
  detectExpectedNotesFromAudio,
  detectPolyphonicFreeNotesFromAudio,
  hasPhysicalEvidenceForNote,
  type CalibrationProfile,
  type FreePlayTrackerState,
} from '../utils/acousticPitchEngine';
import { sensitivityToAcceptProb } from '../utils/noteEventTracker';
import { audioEngine } from './audioEngine';
import { NeuralPitchDetector } from './neuralPitchDetector';

export interface MicInputStatus {
  active: boolean;
  calibrated: boolean;
  permissionError: string | null;
  liveLevel: number; // 0..1 normalized VU level
  sampleRate: number;
}

export interface MicEngineInfo {
  engine: 'neural' | 'dsp' | 'idle';
  modelLabel: string | null;
  kernel: string | null;
  cpuLoad: number;
  latencyMs: number | null;
  fallbackReason: string | null;
}

const CALIBRATION_STORAGE_KEY = 'midee-mic-calibration-v1';

/**
 * A note must have been detected this recently to validate a score note. Kept
 * short (a few animation frames) so a buffered onset can never distort the
 * rhythm judgment, which uses the onset timestamp below.
 */
const TARGET_ONSET_WINDOW_MS = 120;
const TARGET_COOLDOWN_MS = 140;
const ONSET_LOG_TTL_MS = 800;

const MODEL_LABELS: Record<string, string> = {
  fast: 'Rapide',
  piano: 'Piano',
  voice: 'Voix',
  fft: 'FFT',
};

export function loadSavedCalibration(): CalibrationProfile {
  try {
    const raw = localStorage.getItem(CALIBRATION_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_CALIBRATION };
    return { ...DEFAULT_CALIBRATION, ...JSON.parse(raw) };
  } catch {
    return { ...DEFAULT_CALIBRATION };
  }
}

export function saveCalibration(profile: CalibrationProfile): void {
  try {
    localStorage.setItem(CALIBRATION_STORAGE_KEY, JSON.stringify(profile));
  } catch {
    // Ignore storage quota errors
  }
}

interface BufferedOnset {
  id: number;
  midi: number;
  atMs: number;
  prob: number;
  consumed: boolean;
}

/**
 * Captures raw mono microphone audio using the single shared AudioContext.
 *
 * Detection runs on the neural PitchPlease engine when it is available, and
 * falls back to the in-house spectral DSP when the AudioWorklet, WASM or the
 * model files cannot be used. Either way the caller polls the same two entry
 * points, so the practice modes do not care which engine answered.
 */
class MicAudioInputService {
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private stream: MediaStream | null = null;
  private analyser: AnalyserNode | null = null;
  private timeDomainBuffer: Float32Array<ArrayBuffer> | null = null;
  private calibration: CalibrationProfile = loadSavedCalibration();
  private previousEnergies = new Map<number, number>();
  private lastTriggerTimesMs = new Map<number, number>();
  private freeTracker: FreePlayTrackerState = createFreePlayTrackerState();
  private lastFreePollMs = 0;
  private lastLiveLevel = 0;
  private synthMuteUntilMs = 0;
  private active = false;
  private calibrated = false;
  private sampleRate = 48000;
  private lastLevelAtMs = 0;
  private cachedLevel = 0;
  private silenceSinceMs = 0;

  private readonly neural = new NeuralPitchDetector();
  private neuralActive = false;
  private detectionActive = true;
  private lastNeuralGate = -1;
  private fallbackReason: string | null = null;
  private activeNeuralMidis = new Set<number>();
  private onsetLog: BufferedOnset[] = [];
  private nextOnsetId = 1;

  constructor() {
    this.neural.setFailureHandler((message) => {
      this.neuralActive = false;
      this.fallbackReason = message;
      this.activeNeuralMidis.clear();
      this.onsetLog = [];
      this.previousEnergies.clear();
    });
  }

  public getCalibration(): CalibrationProfile {
    return this.calibration;
  }

  public setSensitivity(sensitivity: number): CalibrationProfile {
    this.calibration = {
      ...this.calibration,
      sensitivity,
    };
    this.lastNeuralGate = -1;
    this.neural.setSensitivity(sensitivity);
    saveCalibration(this.calibration);
    return this.calibration;
  }

  public isActive(): boolean {
    return this.active;
  }

  public isCalibrated(): boolean {
    return this.calibrated;
  }

  /** Which engine actually answers the polls, for the calibration sheet. */
  public getEngineInfo(): MicEngineInfo {
    const neuralState = this.neural.getState();
    if (this.neuralActive) {
      return {
        engine: 'neural',
        modelLabel: neuralState.model
          ? MODEL_LABELS[neuralState.model] ?? neuralState.model
          : null,
        kernel: neuralState.kernel,
        cpuLoad: neuralState.cpuLoad,
        latencyMs: neuralState.latencyMs,
        fallbackReason: null,
      };
    }
    return {
      engine: this.active ? 'dsp' : 'idle',
      modelLabel: null,
      kernel: null,
      cpuLoad: 0,
      latencyMs: null,
      fallbackReason: this.fallbackReason,
    };
  }

  /**
   * Tells the neural engine whether the current mode actually needs it. The
   * app calls this every frame; it is a no-op unless the state flips.
   */
  public setDetectionActive(active: boolean): void {
    if (this.detectionActive === active) return;
    this.detectionActive = active;
    if (!this.neuralActive) return;
    this.neural.setPaused(!active);
    if (!active) {
      this.activeNeuralMidis.clear();
      this.onsetLog = [];
    }
  }

  public resetTargetTracking(): void {
    this.previousEnergies.clear();
    this.onsetLog = [];
  }

  public resetFreeTracking(): number[] {
    if (this.isNeuralReady()) {
      const released = this.neural.reset();
      this.activeNeuralMidis.clear();
      this.onsetLog = [];
      return released;
    }
    const stuckActive = Array.from(this.freeTracker.activeNotes.keys());
    this.freeTracker = createFreePlayTrackerState();
    this.lastFreePollMs = 0;
    return stuckActive;
  }

  /**
   * Temporarily suppresses mic onset triggers when tablet speakers emit demo notes.
   */
  public notifySynthPlayback(durationMs = 240): void {
    this.synthMuteUntilMs = Math.max(
      this.synthMuteUntilMs,
      performance.now() + durationMs
    );
  }

  public async start(): Promise<MicInputStatus> {
    if (this.active && this.analyser) {
      return {
        active: true,
        calibrated: this.calibrated,
        permissionError: null,
        liveLevel: 0,
        sampleRate: this.sampleRate,
      };
    }

    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices?.getUserMedia
    ) {
      return {
        active: false,
        calibrated: false,
        permissionError:
          'Capture microphone non prise en charge par ce navigateur.',
        liveLevel: 0,
        sampleRate: 48000,
      };
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
          channelCount: 1,
        },
        video: false,
      });

      const ctx = audioEngine.getSharedContext();
      if (!ctx) {
        stream.getTracks().forEach((t) => t.stop());
        throw new Error('AudioContext indisponible.');
      }
      if (ctx.state === 'suspended') {
        await ctx.resume();
      }

      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 8192;
      analyser.smoothingTimeConstant = 0;

      source.connect(analyser);

      this.sourceNode = source;
      this.stream = stream;
      this.analyser = analyser;
      this.sampleRate = ctx.sampleRate;
      this.timeDomainBuffer = new Float32Array(
        new ArrayBuffer(analyser.fftSize * 4)
      );
      this.active = true;
      this.previousEnergies.clear();
      this.lastTriggerTimesMs.clear();
      this.freeTracker = createFreePlayTrackerState();
      this.lastFreePollMs = 0;
      this.onsetLog = [];
      this.activeNeuralMidis.clear();
      this.synthMuteUntilMs = 0;
      this.fallbackReason = null;
      this.neuralActive = false;
      this.detectionActive = true;
      this.lastNeuralGate = -1;

      // The stream is already open, so the neural engine can reuse it instead
      // of prompting again. If anything about it fails, the DSP keeps working.
      this.neural.setEvidenceProvider((midi) => this.acceptNeuralNote(midi));
      const neuralResult = await this.neural.start(
        stream,
        this.calibration.sensitivity
      );
      if (!neuralResult.ok) this.neural.setEvidenceProvider(null);
      this.neuralActive = neuralResult.ok;
      this.fallbackReason = neuralResult.ok ? null : neuralResult.error;
      this.lastLevelAtMs = 0;
      // 8192 samples (170 ms) give the physical check enough frequency
      // resolution to separate a fundamental from its octave. The VU meter
      // still only reads the trailing 2048 samples, so this costs nothing.
      this.configureAnalyser(8192);

      try {
        if (localStorage.getItem(CALIBRATION_STORAGE_KEY)) {
          this.calibrated = true;
          this.calibration = {
            ...this.calibration,
            sampleRate: ctx.sampleRate,
          };
        }
      } catch {
        // ignore
      }

      return {
        active: true,
        calibrated: this.calibrated,
        permissionError: null,
        liveLevel: 0,
        sampleRate: ctx.sampleRate,
      };
    } catch {
      return {
        active: false,
        calibrated: false,
        permissionError:
          'Autorisez l’accès au microphone dans votre navigateur pour écouter votre piano sans câble.',
        liveLevel: 0,
        sampleRate: 48000,
      };
    }
  }

  public stop(): void {
    this.neural.setEvidenceProvider(null);
    this.neural.stop();
    this.neuralActive = false;
    this.detectionActive = true;
    this.lastNeuralGate = -1;
    this.activeNeuralMidis.clear();
    this.onsetLog = [];
    this.fallbackReason = null;

    if (this.sourceNode) {
      try {
        this.sourceNode.disconnect();
      } catch {
        // ignore
      }
      this.sourceNode = null;
    }
    if (this.stream) {
      this.stream.getTracks().forEach((t) => t.stop());
      this.stream = null;
    }
    this.analyser = null;
    this.timeDomainBuffer = null;
    this.active = false;
    this.lastLevelAtMs = 0;
    this.cachedLevel = 0;
    this.silenceSinceMs = 0;
    this.previousEnergies.clear();
    this.lastTriggerTimesMs.clear();
    this.freeTracker = createFreePlayTrackerState();
    this.lastLiveLevel = 0;
    this.synthMuteUntilMs = 0;
  }

  public sampleCurrentRms(): number {
    if (!this.active || !this.analyser || !this.timeDomainBuffer) return 0;
    this.analyser.getFloatTimeDomainData(this.timeDomainBuffer);
    return computeRms(
      this.timeDomainBuffer,
      Math.min(this.timeDomainBuffer.length, 2048)
    );
  }

  public finalizeCalibration(
    silenceSamples: number[],
    pianoSamples: number[],
    sensitivity = 1.0
  ): CalibrationProfile {
    const profile = buildCalibrationFromMeasurements(
      silenceSamples,
      pianoSamples,
      this.sampleRate,
      sensitivity
    );
    this.calibration = profile;
    this.calibrated = true;
    this.lastNeuralGate = -1;
    this.neural.setSensitivity(profile.sensitivity);
    saveCalibration(profile);
    return profile;
  }

  public pollTargetNotes(targetMidis: number[]): {
    triggeredMidis: number[];
    /** When each triggered note was actually struck (performance.now ms). */
    triggeredAtMs: Map<number, number>;
    liveLevel: number;
  } {
    if (!this.active || !this.analyser || !this.timeDomainBuffer) {
      return { triggeredMidis: [], triggeredAtMs: new Map(), liveLevel: 0 };
    }

    const nowMs = performance.now();
    const peakRef = Math.max(0.05, this.calibration.pianoPeakRms);

    if (this.isNeuralReady()) {
      this.applyNeuralGate(false);
      // 20 Hz level refresh: copying 8 KiB per animation frame just to move a
      // VU meter was pure main-thread waste.
      this.lastLiveLevel = Math.min(
        1,
        this.sampleLevelThrottled(nowMs) / peakRef
      );

      if (nowMs < this.synthMuteUntilMs) {
        this.neural.drain();
        this.onsetLog = [];
        return {
          triggeredMidis: [],
          triggeredAtMs: new Map(),
          liveLevel: this.lastLiveLevel,
        };
      }

      const matched = this.matchNeuralTargets(targetMidis, nowMs);
      const triggeredAtMs = new Map<number, number>();
      for (const onset of matched) triggeredAtMs.set(onset.midi, onset.atMs);
      return {
        triggeredMidis: matched.map((onset) => onset.midi),
        triggeredAtMs,
        liveLevel: this.lastLiveLevel,
      };
    }

    this.analyser.getFloatTimeDomainData(this.timeDomainBuffer);
    const rms = computeRms(
      this.timeDomainBuffer,
      Math.min(this.timeDomainBuffer.length, 2048)
    );
    this.lastLiveLevel = Math.min(1, rms / peakRef);

    if (nowMs < this.synthMuteUntilMs) {
      this.neural.drain();
      this.onsetLog = [];
      return {
        triggeredMidis: [],
        triggeredAtMs: new Map(),
        liveLevel: this.lastLiveLevel,
      };
    }

    const result = detectExpectedNotesFromAudio({
      samples: this.timeDomainBuffer,
      sampleRate: this.sampleRate,
      targetMidis,
      previousEnergies: this.previousEnergies,
      lastTriggerTimesMs: this.lastTriggerTimesMs,
      nowMs,
      calibration: this.calibration,
      cooldownMs: 175,
    });

    for (const [midi, energy] of result.activeEnergies.entries()) {
      this.previousEnergies.set(midi, energy);
    }
    for (const midi of result.triggeredMidis) {
      this.lastTriggerTimesMs.set(midi, nowMs);
    }

    this.lastLiveLevel = Math.min(1, result.currentRms / peakRef);
    return {
      triggeredMidis: result.triggeredMidis,
      triggeredAtMs: new Map(result.triggeredMidis.map((midi) => [midi, nowMs])),
      liveLevel: this.lastLiveLevel,
    };
  }

  /**
   * Polyphonic Free-Play chromatic detection with onset + release tracking.
   * Neural engine: ~86 frames/s. DSP fallback: ~38 Hz polling.
   */
  public pollFreePolyphonicNotes(): {
    onsets: number[];
    releases: number[];
    activeMidis: number[];
    liveLevel: number;
  } {
    if (!this.active || !this.analyser || !this.timeDomainBuffer) {
      this.lastLiveLevel = 0;
      return { onsets: [], releases: [], activeMidis: [], liveLevel: 0 };
    }

    const nowMs = performance.now();

    if (this.isNeuralReady()) {
      this.applyNeuralGate(true);
      const peakRef = Math.max(0.05, this.calibration.pianoPeakRms);
      const rms = this.sampleLevelThrottled(nowMs);
      this.lastLiveLevel = Math.min(1, rms / peakRef);

      // The model's per-key hysteresis can keep a key on from room noise or
      // from a harmonic after the note is gone, which left keys lit for up to
      // maxHoldMs. If the room is actually silent, nothing may stay sounding.
      const releaseFloor = this.neuralSilenceFloor();
      if (rms < releaseFloor) {
        if (!this.silenceSinceMs) this.silenceSinceMs = nowMs;
        if (nowMs - this.silenceSinceMs > 120) {
          const releases = this.neural.reset();
          this.activeNeuralMidis.clear();
          this.onsetLog = [];
          return {
            onsets: [],
            releases,
            activeMidis: [],
            liveLevel: this.lastLiveLevel,
          };
        }
      } else {
        this.silenceSinceMs = 0;
      }

      if (nowMs < this.synthMuteUntilMs) {
        const releases = this.neural.reset();
        this.activeNeuralMidis.clear();
        this.onsetLog = [];
        return {
          onsets: [],
          releases,
          activeMidis: [],
          liveLevel: this.lastLiveLevel,
        };
      }

      const drained = this.neural.drain();
      for (const event of drained.onsets) this.activeNeuralMidis.add(event.midi);
      for (const event of drained.releases) {
        this.activeNeuralMidis.delete(event.midi);
      }

      return {
        onsets: drained.onsets.map((event) => event.midi),
        releases: drained.releases.map((event) => event.midi),
        activeMidis: Array.from(this.activeNeuralMidis).sort((a, b) => a - b),
        liveLevel: this.lastLiveLevel,
      };
    }

    // ~26ms polling cadence keeps 8192 FFT light on tablet CPUs while staying < 30ms responsive
    if (nowMs - this.lastFreePollMs < 26) {
      return {
        onsets: [],
        releases: [],
        activeMidis: Array.from(this.freeTracker.activeNotes.keys()),
        liveLevel: this.lastLiveLevel,
      };
    }
    this.lastFreePollMs = nowMs;

    this.analyser.getFloatTimeDomainData(this.timeDomainBuffer);

    if (nowMs < this.synthMuteUntilMs) {
      const releases = this.resetFreeTracking();
      const rms = computeRms(this.timeDomainBuffer, 2048);
      const peakRef = Math.max(0.05, this.calibration.pianoPeakRms);
      this.lastLiveLevel = Math.min(1, rms / peakRef);
      return {
        onsets: [],
        releases,
        activeMidis: [],
        liveLevel: this.lastLiveLevel,
      };
    }

    const res = detectPolyphonicFreeNotesFromAudio({
      samples: this.timeDomainBuffer,
      sampleRate: this.sampleRate,
      calibration: this.calibration,
      state: this.freeTracker,
      nowMs,
      maxPolyphony: 4,
    });

    const peakRef = Math.max(0.05, this.calibration.pianoPeakRms);
    this.lastLiveLevel = Math.min(1, res.rms / peakRef);
    return {
      onsets: res.onsets,
      releases: res.releases,
      activeMidis: res.activeMidis,
      liveLevel: this.lastLiveLevel,
    };
  }

  // ---------------------------------------------------------------- internals --

  /**
   * Keeps the neural path honest: an engine that stopped after starting (mic
   * unplugged, worklet crash) hands control back to the spectral DSP.
   */
  private isNeuralReady(): boolean {
    if (!this.neuralActive) return false;
    if (this.neural.isRunning()) return true;

    this.neuralActive = false;
    this.fallbackReason =
      this.neural.getError() ?? 'Détecteur neuronal interrompu.';
    this.neural.stop();
    this.activeNeuralMidis.clear();
    this.onsetLog = [];
    this.previousEnergies.clear();
    // The spectral fallback analyses 8192 samples again.
    this.configureAnalyser(8192);
    return false;
  }

  /**
   * Free play shows every note on screen, so a ghost is a visible mistake:
   * the gate is 0.06 stricter there. Wait/Rhythm match against the score only,
   * so they keep the more sensitive gate for soft attacks.
   */
  /**
   * Physical veto applied to every new key the network proposes.
   *
   * The model recognises piano *timbre*; it can therefore name a note from a
   * breath of air, and it can hear the strong second partial of a note as the
   * note an octave below. Both are refused here, with the raw microphone
   * signal: a real strike has energy above the measured room noise, and a real
   * note has a fundamental at its own pitch. Held keys are never re-checked,
   * so a decaying note is not cut off.
   */
  private acceptNeuralNote(midi: number): boolean {
    if (!this.analyser || !this.timeDomainBuffer) return true;
    this.analyser.getFloatTimeDomainData(this.timeDomainBuffer);
    return hasPhysicalEvidenceForNote(
      this.timeDomainBuffer,
      this.sampleRate,
      midi,
      this.neuralSilenceFloor()
    );
  }

  /**
   * Level below which the room counts as silent. It follows the measured room
   * noise (+10 dB), but is also capped relative to the piano's own peak so a
   * badly calibrated or noisy room does not make soft playing inaudible.
   */
  private neuralSilenceFloor(): number {
    const fromNoise = this.calibration.noiseFloorRms * 3;
    const fromPeak = Math.max(0.05, this.calibration.pianoPeakRms) * 0.05;
    return Math.max(0.0015, Math.min(fromNoise, fromPeak));
  }

  private applyNeuralGate(freePlay: boolean): void {
    const base = sensitivityToAcceptProb(this.calibration.sensitivity);
    const gate = freePlay ? Math.min(0.85, base + 0.06) : base;
    if (gate === this.lastNeuralGate) return;
    this.lastNeuralGate = gate;
    this.neural.setAcceptProb(gate);
  }

  private configureAnalyser(fftSize: number): void {
    if (!this.analyser) return;
    if (this.analyser.fftSize !== fftSize) {
      this.analyser.fftSize = fftSize;
    }
    if (!this.timeDomainBuffer || this.timeDomainBuffer.length !== fftSize) {
      this.timeDomainBuffer = new Float32Array(new ArrayBuffer(fftSize * 4));
    }
  }

  private sampleLevelThrottled(nowMs: number): number {
    if (nowMs - this.lastLevelAtMs < 50) return this.cachedLevel;
    this.lastLevelAtMs = nowMs;
    this.cachedLevel = this.sampleCurrentRms();
    return this.cachedLevel;
  }

  /**
   * Matches recent neural onsets against the score notes that are currently
   * acceptable. The onset log keeps a short history because the candidate set
   * is recomputed on every animation frame, while onsets arrive at ~86 Hz.
   */
  private matchNeuralTargets(
    targetMidis: number[],
    nowMs: number
  ): Array<{ midi: number; atMs: number }> {
    const drained = this.neural.drain();

    for (const event of drained.onsets) {
      this.onsetLog.push({
        id: this.nextOnsetId++,
        midi: event.midi,
        atMs: event.atMs,
        prob: event.prob,
        consumed: false,
      });
      this.activeNeuralMidis.add(event.midi);
    }
    for (const event of drained.releases) {
      this.activeNeuralMidis.delete(event.midi);
    }

    const triggered: Array<{ midi: number; atMs: number }> = [];
    if (targetMidis.length > 0) {
      const targets = new Set(targetMidis);
      for (const onset of this.onsetLog) {
        if (onset.consumed || !targets.has(onset.midi)) continue;
        if (onset.atMs < nowMs - TARGET_ONSET_WINDOW_MS) continue;
        const lastTrigger = this.lastTriggerTimesMs.get(onset.midi) ?? -Infinity;
        if (nowMs - lastTrigger < TARGET_COOLDOWN_MS) continue;
        onset.consumed = true;
        this.lastTriggerTimesMs.set(onset.midi, nowMs);
        triggered.push({ midi: onset.midi, atMs: onset.atMs });
      }
    }

    this.pruneOnsetLog(nowMs);
    return triggered;
  }

  private pruneOnsetLog(nowMs: number): void {
    if (this.onsetLog.length === 0) return;
    const cutoff = nowMs - ONSET_LOG_TTL_MS;
    this.onsetLog = this.onsetLog.filter((onset) => onset.atMs >= cutoff);
  }
}

export const micAudioInputService = new MicAudioInputService();
