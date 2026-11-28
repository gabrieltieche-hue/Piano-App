import {
  buildCalibrationFromMeasurements,
  computeRms,
  DEFAULT_CALIBRATION,
  detectExpectedNotesFromAudio,
  type CalibrationProfile,
} from '../utils/acousticPitchEngine';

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
 * Captures raw mono microphone audio (disabling Android call processing filters:
 * echoCancellation: false, noiseSuppression: false, autoGainControl: false)
 * and runs partition-guided spectral emergence detection.
 */
class MicAudioInputService {
  private ctx: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private analyser: AnalyserNode | null = null;
  private timeDomainBuffer: Float32Array<ArrayBuffer> | null = null;
  private calibration: CalibrationProfile = loadSavedCalibration();
  private previousEnergies = new Map<number, number>();
  private lastTriggerTimesMs = new Map<number, number>();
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
      // CRITICAL: Disable Android call-processing filters so sustained piano notes
      // are never attenuated or suppressed as "background noise"
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
          channelCount: 1,
        },
        video: false,
      });

      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext })
          .webkitAudioContext;
      const ctx = new AudioCtx();
      if (ctx.state === 'suspended') {
        await ctx.resume();
      }

      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      // 4096 samples gives ~85ms window at 48kHz — ideal for low piano frequencies + crisp onset
      analyser.fftSize = 4096;
      analyser.smoothingTimeConstant = 0;

      source.connect(analyser);

      this.ctx = ctx;
      this.stream = stream;
      this.analyser = analyser;
      this.sampleRate = ctx.sampleRate;
      this.timeDomainBuffer = new Float32Array(
        new ArrayBuffer(analyser.fftSize * 4)
      );
      this.active = true;
      this.previousEnergies.clear();
      this.lastTriggerTimesMs.clear();

      // Check if user already calibrated previously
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
    if (this.stream) {
      this.stream.getTracks().forEach((t) => t.stop());
      this.stream = null;
    }
    if (this.ctx) {
      this.ctx.close().catch(() => {});
      this.ctx = null;
    }
    this.analyser = null;
    this.timeDomainBuffer = null;
    this.active = false;
    this.previousEnergies.clear();
    this.lastTriggerTimesMs.clear();
  }

  public sampleCurrentRms(): number {
    if (!this.active || !this.analyser || !this.timeDomainBuffer) return 0;
    this.analyser.getFloatTimeDomainData(this.timeDomainBuffer);
    return computeRms(this.timeDomainBuffer);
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

  /**
   * Monitors ONLY the expected target MIDI notes at the current score position.
   * Returns newly detected attack onsets and current live input level.
   */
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
      cooldownMs: 170,
    });

    for (const [midi, energy] of result.activeEnergies.entries()) {
      this.previousEnergies.set(midi, energy);
    }
    for (const midi of result.triggeredMidis) {
      this.lastTriggerTimesMs.set(midi, nowMs);
    }

    // Normalize RMS for visual VU meter (0..1)
    const peakRef = Math.max(0.05, this.calibration.pianoPeakRms);
    const liveLevel = Math.min(1, result.currentRms / peakRef);

    return {
      triggeredMidis: result.triggeredMidis,
      liveLevel,
    };
  }
}

export const micAudioInputService = new MicAudioInputService();
