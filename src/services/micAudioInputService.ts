import {
  buildCalibrationFromMeasurements,
  computeRms,
  DEFAULT_CALIBRATION,
  detectChromaticNoteFromAudio,
  detectExpectedNotesFromAudio,
  type CalibrationProfile,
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
 * Captures raw mono microphone audio using the single shared AudioContext
 * (preventing Android audio profile switching / sample-rate resets).
 * Supports both partition-guided 8192-sample detection and chromatic Free-Play pitch detection.
 */
class MicAudioInputService {
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private stream: MediaStream | null = null;
  private analyser: AnalyserNode | null = null;
  private timeDomainBuffer: Float32Array<ArrayBuffer> | null = null;
  private calibration: CalibrationProfile = loadSavedCalibration();
  private previousEnergies = new Map<number, number>();
  private lastTriggerTimesMs = new Map<number, number>();
  private lastFreeMidi: number | null = null;
  private lastFreeTriggerMs = 0;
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

      // Reuse shared AudioContext from audioEngine so Android keeps one consistent profile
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
      // 8192 samples (~170ms at 48kHz) resolves low bass notes cleanly while sliding every frame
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
      this.lastFreeMidi = null;
      this.lastFreeTriggerMs = 0;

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
    this.lastFreeMidi = null;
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
    const liveLevel = Math.min(1, result.currentRms / peakRef);

    return {
      triggeredMidis: result.triggeredMidis,
      liveLevel,
    };
  }

  /**
   * Free-play chromatic detection when playing without an imposed score.
   */
  public pollFreeChromaticNote(): {
    activeMidi: number | null;
    isNewOnset: boolean;
    liveLevel: number;
  } {
    if (!this.active || !this.analyser || !this.timeDomainBuffer) {
      return { activeMidi: null, isNewOnset: false, liveLevel: 0 };
    }

    this.analyser.getFloatTimeDomainData(this.timeDomainBuffer);
    const nowMs = performance.now();

    const res = detectChromaticNoteFromAudio({
      samples: this.timeDomainBuffer,
      sampleRate: this.sampleRate,
      calibration: this.calibration,
      previousMidi: this.lastFreeMidi,
      lastTriggerTimeMs: this.lastFreeTriggerMs,
      nowMs,
    });

    if (res.midi !== null) {
      if (res.isNewOnset) {
        this.lastFreeTriggerMs = nowMs;
      }
      this.lastFreeMidi = res.midi;
    } else {
      this.lastFreeMidi = null;
    }

    const peakRef = Math.max(0.05, this.calibration.pianoPeakRms);
    return {
      activeMidi: res.midi,
      isNewOnset: res.isNewOnset,
      liveLevel: Math.min(1, res.rms / peakRef),
    };
  }
}

export const micAudioInputService = new MicAudioInputService();
