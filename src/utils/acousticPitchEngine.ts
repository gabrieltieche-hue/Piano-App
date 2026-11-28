/**
 * Pure DSP engine for partition-guided & chromatic free-play piano acoustic detection
 * via tablet microphone.
 */

import { midiToSolfege } from './solfege';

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
 * over the trailing `windowLength` samples of a mono buffer.
 */
export function goertzelMagnitude(
  samples: Float32Array,
  sampleRate: number,
  targetFreqHz: number,
  windowLength = samples.length
): number {
  const N = Math.min(samples.length, Math.max(256, windowLength));
  if (N === 0 || targetFreqHz <= 0 || targetFreqHz >= sampleRate * 0.48) return 0;

  const startIdx = samples.length - N;
  const omega = (2 * Math.PI * targetFreqHz) / sampleRate;
  const coeff = 2 * Math.cos(omega);
  let s0 = 0;
  let s1 = 0;
  let s2 = 0;

  const invNMinus1 = N > 1 ? 1 / (N - 1) : 1;
  for (let i = 0; i < N; i++) {
    const win = 0.5 * (1 - Math.cos(2 * Math.PI * i * invNMinus1));
    s0 = samples[startIdx + i] * win + coeff * s1 - s2;
    s2 = s1;
    s1 = s0;
  }

  const power = Math.max(0, s1 * s1 + s2 * s2 - coeff * s1 * s2);
  return Math.sqrt(power) / Math.max(1, N * 0.25);
}

export function computeRms(samples: Float32Array, tailLength = samples.length): number {
  const N = Math.min(samples.length, Math.max(1, tailLength));
  if (N === 0) return 0;
  const start = samples.length - N;
  let sumSq = 0;
  for (let i = start; i < samples.length; i++) {
    sumSq += samples[i] * samples[i];
  }
  return Math.sqrt(sumSq / N);
}

/**
 * Computes harmonic-weighted energy for any candidate MIDI note.
 * For bass notes (MIDI < 52), uses full buffer (8192 samples when available) and weighs
 * harmonics 2f..4f strongly so neighboring low semitones (55Hz vs 58.2Hz) resolve cleanly.
 */
function computeHarmonicCombo(
  samples: Float32Array,
  sampleRate: number,
  midi: number,
  windowLen: number
): { total: number; fundamental: number } {
  const f0 = midiToFrequency(midi);
  const e1 = goertzelMagnitude(samples, sampleRate, f0, windowLen);
  const e2 = goertzelMagnitude(samples, sampleRate, f0 * 2, windowLen);
  const e3 = goertzelMagnitude(samples, sampleRate, f0 * 3, windowLen);
  const e4 = midi < 48 ? goertzelMagnitude(samples, sampleRate, f0 * 4, windowLen) : 0;

  if (midi < 48) {
    return {
      total: 0.24 * e1 + 0.34 * e2 + 0.26 * e3 + 0.16 * e4,
      fundamental: e1,
    };
  }
  return {
    total: 0.62 * e1 + 0.26 * e2 + 0.12 * e3,
    fundamental: e1,
  };
}

/**
 * Scores target piano MIDI pitch against neighboring semitones (+/-1)
 * AND checks lower-octave fundamental energy (f0 / 2) to prevent false octave-up triggers
 * (e.g. playing Do4 triggering Do5 via 2nd harmonic).
 */
export function scoreTargetNoteEnergy(
  samples: Float32Array,
  sampleRate: number,
  midi: number,
  targetMidisSet?: Set<number>
): { targetEnergy: number; contrastRatio: number; isSubOctaveShadow: boolean } {
  // Use long window (up to full 8192 buffer) for bass resolution, shorter crisp window for treble
  const windowLen = midi < 54 ? samples.length : Math.min(samples.length, 3072);

  const target = computeHarmonicCombo(samples, sampleRate, midi, windowLen);
  const lowNeighbor = computeHarmonicCombo(samples, sampleRate, midi - 1, windowLen);
  const highNeighbor = computeHarmonicCombo(samples, sampleRate, midi + 1, windowLen);

  const neighborAvg = Math.max(1e-6, (lowNeighbor.total + highNeighbor.total) * 0.5);
  const contrastRatio = target.total / neighborAvg;

  // Check if sub-octave (midi - 12) has dominant fundamental energy while NOT expected itself
  let isSubOctaveShadow = false;
  if (midi - 12 >= 21 && (!targetMidisSet || !targetMidisSet.has(midi - 12))) {
    const fSub = midiToFrequency(midi - 12);
    const subFundamental = goertzelMagnitude(samples, sampleRate, fSub, samples.length);
    if (subFundamental > target.fundamental * 1.15 && subFundamental > 0.008) {
      isSubOctaveShadow = true;
    }
  }

  return {
    targetEnergy: target.total,
    contrastRatio,
    isSubOctaveShadow,
  };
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
 * Detects emerging attack onsets while rejecting sustained resonance beats,
 * wrong neighboring pitches, and octave-up harmonic shadows.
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
    cooldownMs = 175,
  } = input;

  const recentTail = Math.min(samples.length, 2048);
  const currentRms = computeRms(samples, recentTail);
  const activeEnergies = new Map<number, number>();
  const triggeredMidis: number[] = [];

  if (targetMidis.length === 0) {
    return { triggeredMidis, activeEnergies, currentRms };
  }

  const sens = Math.max(0.4, Math.min(2.2, calibration.sensitivity || 1.0));
  const noiseGate = Math.max(0.0035, calibration.noiseFloorRms * (2.2 / sens));
  const dynamicSpan = Math.max(0.02, calibration.pianoPeakRms - calibration.noiseFloorRms);
  const absEnergyThreshold = Math.max(
    noiseGate,
    calibration.noiseFloorRms + (dynamicSpan * 0.13) / sens
  );

  if (currentRms < noiseGate * 0.85) {
    for (const midi of targetMidis) {
      activeEnergies.set(midi, 0);
    }
    return { triggeredMidis, activeEnergies, currentRms };
  }

  const targetSet = new Set(targetMidis);

  for (const midi of targetMidis) {
    const { targetEnergy, contrastRatio, isSubOctaveShadow } = scoreTargetNoteEnergy(
      samples,
      sampleRate,
      midi,
      targetSet
    );
    activeEnergies.set(midi, targetEnergy);

    if (isSubOctaveShadow) continue;

    const prevEnergy = previousEnergies.get(midi) ?? 0;
    const lastTrig = lastTriggerTimesMs.get(midi) ?? -Infinity;
    const isCooledDown = nowMs - lastTrig >= cooldownMs;

    // Strict transient attack requirement: prevents string beating from re-triggering repeated notes
    const attackDelta = targetEnergy - prevEnergy;
    const isRepeatedWhileRinging = prevEnergy >= absEnergyThreshold * 0.65;
    const hasAttackSpike = isRepeatedWhileRinging
      ? attackDelta > Math.max(absEnergyThreshold * 0.55, prevEnergy * 0.34)
      : attackDelta > absEnergyThreshold * 0.40 ||
        (prevEnergy < absEnergyThreshold * 0.65 && targetEnergy >= absEnergyThreshold);

    const minContrast = midi < 48 ? 1.24 : 1.32;
    const hasPitchSpecificity = contrastRatio >= minContrast;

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

/**
 * Chromatic monophonic/dominant pitch detector (YIN-style CMNDF) for Free-Play / Écoute mode
 * when the user plays freely without choosing an imposed score!
 */
export function detectChromaticNoteFromAudio(params: {
  samples: Float32Array;
  sampleRate: number;
  calibration: CalibrationProfile;
  previousMidi: number | null;
  lastTriggerTimeMs: number;
  nowMs: number;
}): { midi: number | null; rms: number; isNewOnset: boolean } {
  const { samples, sampleRate, calibration, previousMidi, lastTriggerTimeMs, nowMs } = params;
  const N = Math.min(samples.length, 4096);
  const start = samples.length - N;
  const rms = computeRms(samples, Math.min(samples.length, 2048));
  const sens = Math.max(0.4, Math.min(2.2, calibration.sensitivity || 1.0));
  const gate = Math.max(0.006, calibration.noiseFloorRms * (3.0 / sens));

  if (rms < gate || N < 1024) {
    return { midi: null, rms, isNewOnset: false };
  }

  const halfN = Math.floor(N / 2);
  const minTau = Math.max(12, Math.floor(sampleRate / 2100)); // ~C7
  const maxTau = Math.min(halfN - 2, Math.floor(sampleRate / 48)); // ~G1

  const cmndf = new Float32Array(maxTau + 1);
  cmndf[0] = 1;
  let runningSum = 0;

  for (let tau = 1; tau <= maxTau; tau++) {
    let diff = 0;
    for (let j = 0; j < halfN; j++) {
      const d = samples[start + j] - samples[start + j + tau];
      diff += d * d;
    }
    runningSum += diff;
    cmndf[tau] = runningSum > 0 ? (diff * tau) / runningSum : 1;
  }

  let bestTau = -1;
  let bestVal = 1;
  const threshold = 0.16;

  for (let tau = minTau; tau <= maxTau; tau++) {
    if (cmndf[tau] < threshold) {
      while (tau + 1 <= maxTau && cmndf[tau + 1] < cmndf[tau]) {
        tau++;
      }
      bestTau = tau;
      bestVal = cmndf[tau];
      break;
    }
  }

  if (bestTau === -1) {
    for (let tau = minTau; tau <= maxTau; tau++) {
      if (cmndf[tau] < bestVal) {
        bestVal = cmndf[tau];
        bestTau = tau;
      }
    }
  }

  if (bestTau <= 0 || bestVal > 0.24) {
    return { midi: null, rms, isNewOnset: false };
  }

  // Parabolic interpolation around bestTau
  const x0 = Math.max(minTau, bestTau - 1);
  const x2 = Math.min(maxTau, bestTau + 1);
  let refinedTau = bestTau;
  if (x0 < bestTau && bestTau < x2) {
    const s0 = cmndf[x0];
    const s1 = cmndf[bestTau];
    const s2 = cmndf[x2];
    const denom = 2 * (2 * s1 - s2 - s0);
    if (Math.abs(denom) > 1e-6) {
      refinedTau = bestTau + (s2 - s0) / denom;
    }
  }

  const freq = sampleRate / refinedTau;
  const midi = Math.round(69 + 12 * Math.log2(freq / 440));
  if (midi < 28 || midi > 96) {
    return { midi: null, rms, isNewOnset: false };
  }

  const isNewOnset =
    midi !== previousMidi || nowMs - lastTriggerTimeMs >= 260;

  return { midi, rms, isNewOnset };
}

/**
 * Identifies simple piano chords in French (e.g. "Do majeur", "La mineur", "Sol 7").
 */
export function identifyChordFrench(midis: number[]): string | null {
  const unique = Array.from(new Set(midis.map((m) => ((m % 12) + 12) % 12)));
  if (unique.length < 3) return null;

  for (const root of unique) {
    const intervals = new Set(unique.map((pc) => (pc - root + 12) % 12));
    const rootName = midiToSolfege(60 + root, { includeOctave: false });
    if (intervals.has(4) && intervals.has(7)) {
      if (intervals.has(10)) return `${rootName}7`;
      if (intervals.has(11)) return `${rootName} maj7`;
      return `${rootName} majeur`;
    }
    if (intervals.has(3) && intervals.has(7)) {
      if (intervals.has(10)) return `${rootName} m7`;
      return `${rootName} mineur`;
    }
  }
  return null;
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
