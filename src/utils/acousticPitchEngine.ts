/**
 * Pure DSP engine for partition-guided & polyphonic chromatic free-play piano
 * acoustic detection via tablet microphone.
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

/**
 * Physical plausibility of a note the neural model just proposed.
 *
 * A trained detector recognises piano *timbre*, so it can name a note from a
 * breath of air, and it can mistake the strong second partial of a note for
 * the note an octave below. Both are refused here from the raw signal:
 *  - a real strike has energy well above the measured room noise,
 *  - a real note has a fundamental at its own pitch, not only harmonics.
 * Held keys are never re-checked, so a decaying note is not cut off.
 */
export function hasPhysicalEvidenceForNote(
  samples: Float32Array,
  sampleRate: number,
  midi: number,
  minimumRms: number
): boolean {
  const rms = computeRms(samples, Math.min(samples.length, 2048));
  // Below the calibrated floor the room is silent: nothing may sound.
  if (rms < Math.max(0.0015, minimumRms)) return false;

  // Below A2 the microphone rolls off and piano fundamentals are genuinely
  // weaker than their harmonics: the spectrum cannot arbitrate there.
  if (midi < 45) return true;

  const f0 = midiToFrequency(midi);
  if (f0 * 3 >= sampleRate * 0.45) return true;

  const fundamental = goertzelMagnitude(samples, sampleRate, f0, samples.length);
  const second = goertzelMagnitude(samples, sampleRate, f0 * 2, samples.length);
  const third = goertzelMagnitude(samples, sampleRate, f0 * 3, samples.length);
  const harmonics = Math.max(second, third);

  // Nothing at all at that pitch (silence, or a note further away than the
  // neighbouring semitones): not a note.
  if (fundamental < Math.max(0.0015, rms * 0.04)) return false;

  // A sub-octave ghost has energy at 2f0/3f0 but almost none at its own f0.
  if (harmonics > 0 && fundamental < harmonics * 0.12) return false;

  // Highest octave: a real string has a sharp fundamental peak, while a click
  // or a voice spreads its energy across the neighbouring semitones.
  if (midi >= 84) {
    const below = goertzelMagnitude(
      samples,
      sampleRate,
      f0 * Math.pow(2, -2 / 12),
      samples.length
    );
    const above = goertzelMagnitude(
      samples,
      sampleRate,
      f0 * Math.pow(2, 2 / 12),
      samples.length
    );
    if (fundamental < Math.max(below, above) * 1.35) return false;
  }

  return true;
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

// Scratch buffers reused between polls: allocating three 8192-sample arrays
// ~38 times per second created megabytes of garbage per second on tablets.
let fftScratchRe = new Float32Array(0);
let fftScratchIm = new Float32Array(0);
let fftScratchMag = new Float32Array(0);

/**
 * Fast in-place Radix-2 Cooley-Tukey FFT returning normalized magnitude spectrum [0..N/2].
 * Used for real-time polyphonic free-play harmonic comb analysis (<0.4ms for 8192 samples).
 *
 * NOTE: the returned array is a shared scratch buffer - copy it if you need to
 * keep it across calls.
 */
export function computeMagnitudeSpectrum(
  samples: Float32Array,
  fftSize = 8192
): Float32Array {
  const N = Math.min(fftSize, 1 << Math.floor(Math.log2(Math.max(256, samples.length))));
  if (fftScratchRe.length !== N) {
    fftScratchRe = new Float32Array(N);
    fftScratchIm = new Float32Array(N);
    fftScratchMag = new Float32Array(N >> 1);
  }
  const re = fftScratchRe;
  const im = fftScratchIm;
  im.fill(0);

  const start = samples.length - N;
  const invNMinus1 = 1 / (N - 1);
  for (let i = 0; i < N; i++) {
    const win = 0.5 * (1 - Math.cos(2 * Math.PI * i * invNMinus1));
    re[i] = samples[start + i] * win;
  }

  // Bit-reversal permutation
  let j = 0;
  for (let i = 1; i < N; i++) {
    let bit = N >> 1;
    while (j & bit) {
      j ^= bit;
      bit >>= 1;
    }
    j ^= bit;
    if (i < j) {
      const tmp = re[i];
      re[i] = re[j];
      re[j] = tmp;
    }
  }

  // Butterfly stages
  for (let len = 2; len <= N; len <<= 1) {
    const half = len >> 1;
    const stepAngle = (-2 * Math.PI) / len;
    const wStepRe = Math.cos(stepAngle);
    const wStepIm = Math.sin(stepAngle);

    for (let i = 0; i < N; i += len) {
      let wRe = 1;
      let wIm = 0;
      for (let k = 0; k < half; k++) {
        const evenIdx = i + k;
        const oddIdx = evenIdx + half;
        const tRe = wRe * re[oddIdx] - wIm * im[oddIdx];
        const tIm = wRe * im[oddIdx] + wIm * re[oddIdx];
        re[oddIdx] = re[evenIdx] - tRe;
        im[oddIdx] = im[evenIdx] - tIm;
        re[evenIdx] += tRe;
        im[evenIdx] += tIm;

        const nextWRe = wRe * wStepRe - wIm * wStepIm;
        wIm = wRe * wStepIm + wIm * wStepRe;
        wRe = nextWRe;
      }
    }
  }

  const halfN = N >> 1;
  const mag = fftScratchMag;
  const norm = 1 / Math.max(1, N * 0.25);
  for (let i = 0; i < halfN; i++) {
    mag[i] = Math.hypot(re[i], im[i]) * norm;
  }
  return mag;
}

/**
 * Computes harmonic-weighted energy for any candidate MIDI note.
 * For bass notes (MIDI < 48), uses full 8192 buffer and weighs harmonics 2f..4f strongly.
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
  const windowLen = midi < 54 ? samples.length : Math.min(samples.length, 3072);

  const target = computeHarmonicCombo(samples, sampleRate, midi, windowLen);
  const lowNeighbor = computeHarmonicCombo(samples, sampleRate, midi - 1, windowLen);
  const highNeighbor = computeHarmonicCombo(samples, sampleRate, midi + 1, windowLen);

  const neighborAvg = Math.max(1e-6, (lowNeighbor.total + highNeighbor.total) * 0.5);
  const contrastRatio = target.total / neighborAvg;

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
 * Partition-guided onset detector (Wait & Rhythm modes).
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

// ---------- Polyphonic Free-Play Harmonic Comb + Temporal Stability Engine ----------

export interface FreePlayTrackerState {
  candidateHits: Map<number, number>;
  activeNotes: Map<
    number,
    { onsetMs: number; missFrames: number; lastEnergy: number }
  >;
  prevRms: number;
}

export function createFreePlayTrackerState(): FreePlayTrackerState {
  return {
    candidateHits: new Map(),
    activeNotes: new Map(),
    prevRms: 0,
  };
}

export interface PolyphonicFreeResult {
  onsets: number[];
  releases: number[];
  activeMidis: number[];
  rms: number;
}

function sampleSpectrumInterpolated(
  mag: Float32Array,
  binHz: number,
  freqHz: number
): number {
  const exactBin = freqHz / binHz;
  const b0 = Math.max(1, Math.min(mag.length - 2, Math.floor(exactBin)));
  const frac = Math.max(0, Math.min(1, exactBin - b0));
  return mag[b0] * (1 - frac) + mag[b0 + 1] * frac;
}

function sampleSpectrumTight(
  mag: Float32Array,
  binHz: number,
  freqHz: number
): number {
  return Math.max(
    sampleSpectrumInterpolated(mag, binHz, freqHz * 0.993),
    sampleSpectrumInterpolated(mag, binHz, freqHz),
    sampleSpectrumInterpolated(mag, binHz, freqHz * 1.007)
  );
}

function suppressHarmonicInResidual(
  residual: Float32Array,
  binHz: number,
  f0: number,
  maxHarmonic = 5
): void {
  for (let h = 1; h <= maxHarmonic; h++) {
    const hf = f0 * h;
    const center = hf / binHz;
    if (center >= residual.length - 1) break;
    const spread = Math.max(1, Math.ceil((hf * 0.022) / binHz));
    const b0 = Math.max(1, Math.floor(center) - spread);
    const b1 = Math.min(residual.length - 1, Math.ceil(center) + spread);
    const atten = h === 1 ? 0.03 : h <= 3 ? 0.08 : 0.18;
    for (let b = b0; b <= b1; b++) {
      residual[b] *= atten;
    }
  }
}

/**
 * Polyphonic chromatic pitch detector for Libre / Écoute Free-Play mode.
 * Supports simultaneous chords (up to 4 voices), fast melodic runs,
 * harmonic subtraction (eliminates octave/fifth ghosts), multi-frame confirmation,
 * and clean release events so no notes stay stuck on screen.
 */
export function detectPolyphonicFreeNotesFromAudio(params: {
  samples: Float32Array;
  sampleRate: number;
  calibration: CalibrationProfile;
  state: FreePlayTrackerState;
  nowMs: number;
  maxPolyphony?: number;
}): PolyphonicFreeResult {
  const {
    samples,
    sampleRate,
    calibration,
    state,
    nowMs,
    maxPolyphony = 4,
  } = params;

  const recentRms = computeRms(samples, Math.min(samples.length, 2048));
  const sens = Math.max(0.4, Math.min(2.2, calibration.sensitivity || 1.0));
  const noiseGate = Math.max(0.0055, calibration.noiseFloorRms * (2.8 / sens));
  const dynamicSpan = Math.max(0.025, calibration.pianoPeakRms - calibration.noiseFloorRms);
  const onsetEnergyThreshold = Math.max(
    noiseGate * 1.4,
    calibration.noiseFloorRms + (dynamicSpan * 0.16) / sens
  );
  const sustainEnergyThreshold = onsetEnergyThreshold * 0.42;

  const onsets: number[] = [];
  const releases: number[] = [];

  if (recentRms < noiseGate * 0.85 || samples.length < 2048) {
    state.candidateHits.clear();
    for (const [midi, info] of state.activeNotes.entries()) {
      info.missFrames += 1;
      if (info.missFrames >= 2) {
        state.activeNotes.delete(midi);
        releases.push(midi);
      }
    }
    state.prevRms = recentRms;
    return {
      onsets,
      releases,
      activeMidis: Array.from(state.activeNotes.keys()),
      rms: recentRms,
    };
  }

  // Compute single 8192-point FFT magnitude spectrum (<0.4ms)
  const fftLen = Math.min(8192, 1 << Math.floor(Math.log2(samples.length)));
  const mag = computeMagnitudeSpectrum(samples, fftLen);
  const residual = new Float32Array(mag);
  const binHz = sampleRate / fftLen;

  // Estimate broadband spectral median/noise level to reject percussive / noisy mic bumps
  let totalSpecSum = 0;
  const scanMaxBin = Math.min(mag.length - 1, Math.floor(3200 / binHz));
  for (let b = 2; b <= scanMaxBin; b++) totalSpecSum += mag[b];
  const avgBinMag = totalSpecSum / Math.max(1, scanMaxBin - 1);

  const MIN_FREE_MIDI = 28; // Mi1
  const MAX_FREE_MIDI = 96; // Do7

  // Score all active notes first so currently held voices keep tracking smoothly
  const detectedFrameMidis = new Set<number>();
  const detectedEnergies = new Map<number, number>();

  // Greedy iterative harmonic matching pursuit (picks up to maxPolyphony distinct fundamentals)
  for (let voiceIdx = 0; voiceIdx < maxPolyphony; voiceIdx++) {
    let bestMidi = -1;
    let bestScore = 0;
    let bestE1 = 0;
    let bestE2 = 0;

    for (let m = MIN_FREE_MIDI; m <= MAX_FREE_MIDI; m++) {
      if (detectedFrameMidis.has(m)) continue;
      const f0 = midiToFrequency(m);
      if (f0 * 2 >= sampleRate * 0.45) continue;

      const e1 = sampleSpectrumTight(residual, binHz, f0);
      const e2 = sampleSpectrumTight(residual, binHz, f0 * 2);
      const e3 = sampleSpectrumTight(residual, binHz, f0 * 3);
      const e4 = m < 52 ? sampleSpectrumTight(residual, binHz, f0 * 4) : 0;

      // Fundamental must be genuinely present (except very low bass strings < 75 Hz)
      if (m >= 40 && e1 < onsetEnergyThreshold * 0.25) continue;

      const score =
        m < 48
          ? 0.28 * e1 + 0.34 * e2 + 0.24 * e3 + 0.14 * e4
          : 0.62 * e1 + 0.26 * e2 + 0.12 * e3;

      if (score > bestScore) {
        bestScore = score;
        bestMidi = m;
        bestE1 = e1;
        bestE2 = e2;
      }
    }

    const minVoiceThreshold =
      voiceIdx === 0 ? sustainEnergyThreshold : onsetEnergyThreshold * 0.72;
    if (bestMidi === -1 || bestScore < minVoiceThreshold) break;

    // Harmonicity & exact semitone contrast check against interpolated neighbors (+/- 1 semitone)
    const fBest = midiToFrequency(bestMidi);
    const fLow = midiToFrequency(bestMidi - 1);
    const fHigh = midiToFrequency(bestMidi + 1);
    const lowNeighbour =
      bestMidi < 48
        ? 0.28 * sampleSpectrumInterpolated(residual, binHz, fLow) +
          0.34 * sampleSpectrumInterpolated(residual, binHz, fLow * 2) +
          0.24 * sampleSpectrumInterpolated(residual, binHz, fLow * 3) +
          0.14 * sampleSpectrumInterpolated(residual, binHz, fLow * 4)
        : 0.62 * sampleSpectrumInterpolated(residual, binHz, fLow) +
          0.38 * sampleSpectrumInterpolated(residual, binHz, fLow * 2);
    const highNeighbour =
      bestMidi < 48
        ? 0.28 * sampleSpectrumInterpolated(residual, binHz, fHigh) +
          0.34 * sampleSpectrumInterpolated(residual, binHz, fHigh * 2) +
          0.24 * sampleSpectrumInterpolated(residual, binHz, fHigh * 3) +
          0.14 * sampleSpectrumInterpolated(residual, binHz, fHigh * 4)
        : 0.62 * sampleSpectrumInterpolated(residual, binHz, fHigh) +
          0.38 * sampleSpectrumInterpolated(residual, binHz, fHigh * 2);
    const contrast = bestScore / Math.max(1e-6, (lowNeighbour + highNeighbour) * 0.5);

    // Reject octave-up ghost if bestMidi-12 has strong fundamental in original spectrum
    let isOctaveGhost = false;
    if (bestMidi - 12 >= MIN_FREE_MIDI && !detectedFrameMidis.has(bestMidi - 12)) {
      const fSub = midiToFrequency(bestMidi - 12);
      const subE1 = sampleSpectrumTight(mag, binHz, fSub);
      if (subE1 > bestE1 * 1.1 && subE1 > sustainEnergyThreshold * 0.6) {
        isOctaveGhost = true;
      }
    }

    // Reject broadband non-tonal noise (speech/room rustle where peak barely exceeds average spectrum)
    const peakToMean = Math.max(bestE1, bestE2) / Math.max(1e-6, avgBinMag);
    const minContrast = bestMidi < 43 ? 1.18 : 1.34;

    if (!isOctaveGhost && contrast >= minContrast && peakToMean >= 2.6) {
      detectedFrameMidis.add(bestMidi);
      detectedEnergies.set(bestMidi, bestScore);
      suppressHarmonicInResidual(residual, binHz, fBest, 6);
    } else {
      // Mask out spurious peak so remaining real chord notes can still be evaluated
      suppressHarmonicInResidual(residual, binHz, fBest, 2);
    }
  }

  // Update active notes (detect releases & re-attacks)
  for (const [midi, info] of state.activeNotes.entries()) {
    const curEnergy = detectedEnergies.get(midi) ?? 0;
    const heldTooLong = nowMs - info.onsetMs > 3200;

    if (curEnergy >= sustainEnergyThreshold && !heldTooLong) {
      // Check for crisp re-attack of same key (energy jumped >= +55% over ringing tail)
      if (
        nowMs - info.onsetMs >= 165 &&
        curEnergy >= onsetEnergyThreshold &&
        curEnergy > info.lastEnergy * 1.55
      ) {
        releases.push(midi);
        onsets.push(midi);
        info.onsetMs = nowMs;
      }
      info.missFrames = 0;
      info.lastEnergy = curEnergy;
    } else {
      info.missFrames += 1;
      if (info.missFrames >= 3 || heldTooLong) {
        state.activeNotes.delete(midi);
        releases.push(midi);
      }
    }
  }

  // Confirm new candidate notes (2 consecutive frames or strong unambiguous onset)
  const nextCandidates = new Map<number, number>();
  const sharpRmsRise = recentRms > state.prevRms * 1.35;

  for (const midi of detectedFrameMidis) {
    if (state.activeNotes.has(midi)) continue;
    const energy = detectedEnergies.get(midi) ?? 0;
    if (energy < onsetEnergyThreshold) continue;

    const prevHits = state.candidateHits.get(midi) ?? 0;
    const hits = prevHits + 1;

    // Fast transient plays confirm immediately when energy is clear & RMS jumped;
    // normal/softer attacks wait for 2 consecutive frames (~32-50ms) to block transient glitches!
    const fastClearAttack = sharpRmsRise && energy >= onsetEnergyThreshold * 1.75;

    if (hits >= 2 || fastClearAttack) {
      state.activeNotes.set(midi, {
        onsetMs: nowMs,
        missFrames: 0,
        lastEnergy: energy,
      });
      onsets.push(midi);
    } else {
      nextCandidates.set(midi, hits);
    }
  }

  state.candidateHits = nextCandidates;
  state.prevRms = recentRms;

  return {
    onsets,
    releases,
    activeMidis: Array.from(state.activeNotes.keys()),
    rms: recentRms,
  };
}

/**
 * Legacy helper retained for single-note compatibility tests — wraps polyphonic detector.
 */
export function detectChromaticNoteFromAudio(params: {
  samples: Float32Array;
  sampleRate: number;
  calibration: CalibrationProfile;
  previousMidi: number | null;
  lastTriggerTimeMs: number;
  nowMs: number;
}): { midi: number | null; rms: number; isNewOnset: boolean } {
  const state = createFreePlayTrackerState();
  if (params.previousMidi !== null) {
    state.activeNotes.set(params.previousMidi, {
      onsetMs: params.lastTriggerTimeMs,
      missFrames: 0,
      lastEnergy: 0.05,
    });
  }
  // Prime candidate across a pass with doubled confidence check by copying samples cleanly
  const res1 = detectPolyphonicFreeNotesFromAudio({
    samples: params.samples,
    sampleRate: params.sampleRate,
    calibration: params.calibration,
    state,
    nowMs: params.nowMs,
    maxPolyphony: 2,
  });
  const res2 =
    res1.activeMidis.length === 0
      ? detectPolyphonicFreeNotesFromAudio({
          samples: params.samples,
          sampleRate: params.sampleRate,
          calibration: params.calibration,
          state,
          nowMs: params.nowMs + 20,
          maxPolyphony: 2,
        })
      : res1;

  const midi = res2.onsets[0] ?? res2.activeMidis[0] ?? null;
  const isNewOnset =
    midi !== null &&
    (midi !== params.previousMidi || params.nowMs - params.lastTriggerTimeMs >= 220);

  return { midi, rms: res2.rms, isNewOnset };
}

/**
 * Identifies simple piano chords in French (e.g. "Do majeur", "La mineur", "Sol7").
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
  const attackThresholdDb = Math.max(
    6,
    Math.min(24, Math.round(20 * Math.log10(snrRatio) * 0.45))
  );

  return {
    noiseFloorRms,
    pianoPeakRms: maxPeak,
    attackThresholdDb,
    sensitivity,
    sampleRate,
  };
}
