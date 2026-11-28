/**
 * Pure DSP engine for partition-guided piano acoustic detection via tablet microphone.
 * Instead of blind 88-key transcription, it monitors the exact target frequencies
 * (fundamental + 2nd/3rd harmonics) of the upcoming expected notes/chord and detects
 * spectral emergence + attack onset spikes above the calibrated room noise floor.
 */

export interface CalibrationProfile {
  noiseFloorRms: number; // Measured room silence RMS (0..1)
  pianoPeakRms: number; // Measured piano strike RMS (0..1)
  attackThresholdDb: number; // Minimum emergence above noise floor in dB
  sensitivity: number; // User multiplier 0.5 .. 2.0 (default 1.0)
  sampleRate: number;
}

export const DEFAULT_CALIBRATION: CalibrationProfile = {
  noiseFloorRms: 0.008,
  pianoPeakRms: 0.14,
  attackThresholdDb: 10,
  sensitivity: 1.0,
  sampleRate: 48000,
};

export function midiToFrequency(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

/**
 * Computes normalized Goertzel magnitude at an exact target frequency in Hz
 * from a time-domain mono buffer. Much more accurate at low piano frequencies
 * (La0..Do3) than coarse FFT bins!
 */
export function goertzelMagnitude(
  samples: Float32Array,
  sampleRate: number,
  targetFreqHz: number
): number {
  const N = samples.length;
  if (N === 0 || targetFreqHz <= 0 || targetFreqHz >= sampleRate * 0.48) return 0;

  const omega = (2 * Math.PI * targetFreqHz) / sampleRate;
  const coeff = 2 * Math.cos(omega);
  let s0 = 0;
  let s1 = 0;
  let s2 = 0;

  // Apply Hann window inline to minimize spectral leakage from neighboring keys
  const invNMinus1 = N > 1 ? 1 / (N - 1) : 1;
  for (let i = 0; i < N; i++) {
    const win = 0.5 * (1 - Math.cos(2 * Math.PI * i * invNMinus1));
    s0 = samples[i] * win + coeff * s1 - s2;
    s2 = s1;
    s1 = s0;
  }

  const power = Math.max(0, s1 * s1 + s2 * s2 - coeff * s1 * s2);
  // Normalize by half-window coherent gain (~0.25 * N)
  return Math.sqrt(power) / Math.max(1, N * 0.25);
}

export function computeRms(samples: Float32Array): number {
  if (samples.length === 0) return 0;
  let sumSq = 0;
  for (let i = 0; i < samples.length; i++) {
    sumSq += samples[i] * samples[i];
  }
  return Math.sqrt(sumSq / samples.length);
}

/**
 * Computes a weighted harmonic score for a candidate piano MIDI pitch.
 * Uses fundamental f0 + 2*f0 + 3*f0 (crucial for tablet speakers/mics on bass notes)
 * minus neighboring semitone/quarter-tone off-pitch energy to reject wrong notes!
 */
export function scoreTargetNoteEnergy(
  samples: Float32Array,
  sampleRate: number,
  midi: number
): { targetEnergy: number; contrastRatio: number } {
  const f0 = midiToFrequency(midi);
  const f2 = f0 * 2;
  const f3 = f0 * 3;

  // For bass notes (MIDI < 48), tablet mics pick up 2nd & 3rd harmonics strongly
  const w1 = midi < 48 ? 0.42 : 0.65;
  const w2 = midi < 48 ? 0.38 : 0.25;
  const w3 = 0.20;

  const e1 = goertzelMagnitude(samples, sampleRate, f0);
  const e2 = goertzelMagnitude(samples, sampleRate, f2);
  const e3 = goertzelMagnitude(samples, sampleRate, f3);
  const targetEnergy = w1 * e1 + w2 * e2 + w3 * e3;

  // Measure immediate off-pitch neighbors (+/- 1 semitone) to avoid false triggers
  // when the user hits an adjacent wrong note
  const neighborLow = goertzelMagnitude(samples, sampleRate, midiToFrequency(midi - 1));
  const neighborHigh = goertzelMagnitude(samples, sampleRate, midiToFrequency(midi + 1));
  const neighborAvg = Math.max(1e-6, (neighborLow + neighborHigh) * 0.5);

  const contrastRatio = targetEnergy / neighborAvg;
  return { targetEnergy, contrastRatio };
}

export interface TargetDetectionInput {
  samples: Float32Array;
  sampleRate: number;
  targetMidis: number[];
  previousEnergies: Map<number, number>;
  lastTriggerTimesMs: Map<number, number>;
  nowMs: number;
  calibration: CalibrationProfile;
  cooldownMs?: number;
}

export interface TargetDetectionResult {
  triggeredMidis: number[];
  activeEnergies: Map<number, number>;
  currentRms: number;
}

/**
 * Evaluates a live audio buffer against ONLY the expected target MIDI notes.
 * Detects emerging attack onsets while ignoring sustained resonance and wrong notes.
 */
export function detectExpectedNotesFromAudio(
  input: TargetDetectionInput
): TargetDetectionResult {
  const {
    samples,
    sampleRate,
    targetMidis,
    previousEnergies,
    lastTriggerTimesMs,
    nowMs,
    calibration,
    cooldownMs = 170,
  } = input;

  const currentRms = computeRms(samples);
  const activeEnergies = new Map<number, number>();
  const triggeredMidis: number[] = [];

  if (targetMidis.length === 0) {
    return { triggeredMidis, activeEnergies, currentRms };
  }

  // Adaptive energy floor derived from room silence calibration & user sensitivity
  const sens = Math.max(0.4, Math.min(2.2, calibration.sensitivity || 1.0));
  const noiseGate = Math.max(0.004, calibration.noiseFloorRms * (2.4 / sens));
  const dynamicSpan = Math.max(0.02, calibration.pianoPeakRms - calibration.noiseFloorRms);
  const absEnergyThreshold = Math.max(noiseGate, calibration.noiseFloorRms + (dynamicSpan * 0.14) / sens);

  // If overall room signal is below noise gate, nothing struck
  if (currentRms < noiseGate * 0.85) {
    for (const midi of targetMidis) {
      activeEnergies.set(midi, 0);
    }
    return { triggeredMidis, activeEnergies, currentRms };
  }

  for (const midi of targetMidis) {
    const { targetEnergy, contrastRatio } = scoreTargetNoteEnergy(samples, sampleRate, midi);
    activeEnergies.set(midi, targetEnergy);

    const prevEnergy = previousEnergies.get(midi) ?? 0;
    const lastTrig = lastTriggerTimesMs.get(midi) ?? -Infinity;
    const isCooledDown = nowMs - lastTrig >= cooldownMs;

    // Attack emergence: either clear jump over previous frame OR strong clean peak above threshold
    const attackDelta = targetEnergy - prevEnergy;
    const hasAttackSpike =
      attackDelta > absEnergyThreshold * 0.42 ||
      (prevEnergy < absEnergyThreshold * 0.7 && targetEnergy >= absEnergyThreshold);

    const hasPitchSpecificity = contrastRatio >= 1.35;

    if (
      isCooledDown &&
      targetEnergy >= absEnergyThreshold &&
      hasAttackSpike &&
      hasPitchSpecificity
    ) {
      triggeredMidis.push(midi);
    }
  }

  return { triggeredMidis, activeEnergies, currentRms };
}

export function buildCalibrationFromMeasurements(
  silenceRmsSamples: number[],
  pianoPeakRmsSamples: number[],
  sampleRate: number,
  sensitivity = 1.0
): CalibrationProfile {
  const validSilence = silenceRmsSamples.filter((v) => Number.isFinite(v) && v >= 0);
  const noiseFloorRms =
    validSilence.length > 0
      ? Math.max(
          0.002,
          validSilence.reduce((a, b) => a + b, 0) / validSilence.length
        )
      : DEFAULT_CALIBRATION.noiseFloorRms;

  const validPeaks = pianoPeakRmsSamples.filter((v) => Number.isFinite(v) && v > noiseFloorRms);
  const maxPeak =
    validPeaks.length > 0
      ? Math.max(...validPeaks)
      : Math.max(noiseFloorRms * 6, DEFAULT_CALIBRATION.pianoPeakRms);

  const snrRatio = maxPeak / Math.max(1e-5, noiseFloorRms);
  const attackThresholdDb = Math.max(6, Math.min(24, Math.round(20 * Math.log10(snrRatio) * 0.45)));

  return {
    noiseFloorRms,
    pianoPeakRms: maxPeak,
    attackThresholdDb,
    sensitivity,
    sampleRate,
  };
}
