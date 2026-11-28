import {
  buildCalibrationFromMeasurements,
  computeRms,
  createFreePlayTrackerState,
  DEFAULT_CALIBRATION,
  detectExpectedNotesFromAudio,
  detectPolyphonicFreeNotesFromAudio,
  type CalibrationProfile,
  type FreePlayTrackerState,
} from '../utils/acousticPitchEngine';
import { audioEngine } from './audioEngine';

export interface MicInputStatus {
  active: boolean;
  calibrated: boolean;
  permissionError: string | null;
  liveLevel: number; // 0..1 normalized VU level
  sampleRate: number;
}

const CALIBRATION_STORAGE_KEY = 'midee-mic-calibration-v1';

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

/**
 * Captures raw mono microphone audio using the single shared AudioContext.
 * Supports both partition-guided 8192-sample detection and polyphonic Free-Play detection.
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

  public getCalibration(): CalibrationProfile {
    return this.calibration;
  }

  public setSensitivity(sensitivity: number): CalibrationProfile {
    this.calibration = {
      ...this.calibration,
      sensitivity,
    };
    saveCalibration(this.calibration);
    return this.calibration;
  }

  public isActive(): boolean {
    return this.active;
  }

  public isCalibrated(): boolean {
    return this.calibrated;
  }

  public resetTargetTracking(): void {
    this.previousEnergies.clear();
  }

  public resetFreeTracking(): number[] {
    const stuckActive = Array.from(this.freeTracker.activeNotes.keys());
    this.freeTracker = createFreePlayTrackerState();
    this.lastFreePollMs = 0;
    return stuckActive;
  }

  /**
   * Temporarily suppresses mic onset triggers when tablet speakers emit demo notes.
   */
  public notifySynthPlayback(durationMs = 240): void {
    this.synthMuteUntilMs = Math.max(this.synthMuteUntilMs, performance.now() + durationMs);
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
    this.previousEnergies.clear();
    this.lastTriggerTimesMs.clear();
    this.freeTracker = createFreePlayTrackerState();
    this.lastLiveLevel = 0;
  }

  public sampleCurrentRms(): number {
    if (!this.active || !this.analyser || !this.timeDomainBuffer) return 0;
    this.analyser.getFloatTimeDomainData(this.timeDomainBuffer);
    return computeRms(this.timeDomainBuffer, Math.min(this.timeDomainBuffer.length, 2048));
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
    saveCalibration(profile);
    return profile;
  }

  public pollTargetNotes(targetMidis: number[]): {
    triggeredMidis: number[];
    liveLevel: number;
  } {
    if (!this.active || !this.analyser || !this.timeDomainBuffer) {
      return { triggeredMidis: [], liveLevel: 0 };
    }

    this.analyser.getFloatTimeDomainData(this.timeDomainBuffer);
    const nowMs = performance.now();

    if (nowMs < this.synthMuteUntilMs) {
      const rms = computeRms(this.timeDomainBuffer, 2048);
      const peakRef = Math.max(0.05, this.calibration.pianoPeakRms);
      this.lastLiveLevel = Math.min(1, rms / peakRef);
      return { triggeredMidis: [], liveLevel: this.lastLiveLevel };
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

    const peakRef = Math.max(0.05, this.calibration.pianoPeakRms);
    this.lastLiveLevel = Math.min(1, result.currentRms / peakRef);
    return {
      triggeredMidis: result.triggeredMidis,
      liveLevel: this.lastLiveLevel,
    };
  }

  /**
   * Polyphonic Free-Play chromatic detection with onset + release tracking (~36 Hz cadence).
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
}

export const micAudioInputService = new MicAudioInputService();
