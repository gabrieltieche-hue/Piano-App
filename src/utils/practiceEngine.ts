import type {
  HandSelection,
  NoteEvent,
  NoteJudgmentRecord,
  Piece,
  RhythmJudgment,
} from '../types/music';

/**
 * Duration of one notated beat (the denominator of timeSignature) in seconds at 100% tempo.
 * In 4/4 or 3/4, beatType=4 -> 1 quarter note = 60/bpm.
 * In 3/8 or 6/8, beatType=8 -> 1 eighth note = (60/bpm) * 0.5.
 * In 2/2, beatType=2 -> 1 half note = (60/bpm) * 2.
 */
export function getBeatDurationSec(bpm: number, timeSignature: [number, number]): number {
  const safeBpm = Math.max(20, Math.min(300, bpm || 100));
  const beatType = Math.max(1, timeSignature[1] || 4);
  const quarterSec = 60 / safeBpm;
  return quarterSec * (4 / beatType);
}

export function getMeasureDurationSec(bpm: number, timeSignature: [number, number]): number {
  const beats = Math.max(1, timeSignature[0] || 4);
  return beats * getBeatDurationSec(bpm, timeSignature);
}

/**
 * Recomputes measure indices (1-based) and totalMeasures/duration for a note list.
 */
export function recomputePieceMeasures(
  notes: NoteEvent[],
  bpm: number,
  timeSignature: [number, number]
): { notes: NoteEvent[]; totalMeasures: number; duration: number } {
  const measureDur = getMeasureDurationSec(bpm, timeSignature);
  let maxEnd = 0;
  let maxMeasure = 1;

  const updated = notes
    .map((n) => {
      const safeTime = Math.max(0, n.time);
      const safeDur = Math.max(0.05, n.duration);
      const measure = Math.floor((safeTime + 0.005) / measureDur) + 1;
      if (safeTime + safeDur > maxEnd) maxEnd = safeTime + safeDur;
      if (measure > maxMeasure) maxMeasure = measure;
      return {
        ...n,
        time: safeTime,
        duration: safeDur,
        measure,
      };
    })
    .sort((a, b) => a.time - b.time || a.midi - b.midi);

  return {
    notes: updated,
    totalMeasures: Math.max(1, maxMeasure),
    duration: Math.max(measureDur, maxEnd),
  };
}

/**
 * Re-splits notes into right (>= splitPoint) and left (< splitPoint) hands.
 */
export function applySplitPointToNotes(notes: NoteEvent[], splitPoint: number): NoteEvent[] {
  return notes.map((n) => ({
    ...n,
    hand: n.midi >= splitPoint ? 'right' : 'left',
  }));
}

export function getLoopTimeRange(
  bpm: number,
  timeSignature: [number, number],
  startMeasure: number,
  endMeasure: number
): { startTime: number; endTime: number } {
  const measureDur = getMeasureDurationSec(bpm, timeSignature);
  const s = Math.max(1, Math.min(startMeasure, endMeasure));
  const e = Math.max(s, endMeasure);
  return {
    startTime: (s - 1) * measureDur,
    endTime: e * measureDur,
  };
}

export function isHandActive(noteHand: 'right' | 'left', handMode: HandSelection): boolean {
  if (handMode === 'both') return true;
  return noteHand === handMode;
}

export interface WaitEvaluationResult {
  shouldWait: boolean;
  nextTargetTime: number | null;
  catchUpTime: number | null;
  newlySatisfiedIds: string[];
  requiredAttackMidis: number[];
  requiredHoldMidis: number[];
}

/**
 * Adaptive Wait Mode evaluator:
 * - Accepts early hits within `earlyAcceptanceSec` (smoothly catches score clock up to `nextNote.time`)
 * - Groups chords starting within `chordToleranceSec`
 * - Respects sustain pedal (`sustainDown`): sustained earlier notes stay satisfied while pedaled
 * - Distinguishes `requiredAttackMidis` (keys to strike now) from `requiredHoldMidis` (keys to keep holding)
 */
export function evaluateWaitMode(params: {
  currentTime: number;
  notes: NoteEvent[];
  handMode: HandSelection;
  satisfiedIds: Set<string>;
  activeHeldMidis: Set<number>;
  consumedMidis?: Set<number>;
  requireHold: boolean;
  chordToleranceSec: number;
  earlyAcceptanceSec?: number;
  sustainDown?: boolean;
  loopStartTime?: number;
  loopEndTime?: number;
}): WaitEvaluationResult {
  const {
    currentTime,
    notes,
    handMode,
    satisfiedIds,
    activeHeldMidis,
    consumedMidis,
    requireHold,
    chordToleranceSec,
    earlyAcceptanceSec = 0.2,
    sustainDown = false,
    loopStartTime = 0,
    loopEndTime = Infinity,
  } = params;

  const activeNotes = notes.filter(
    (n) =>
      isHandActive(n.hand, handMode) &&
      n.time >= loopStartTime - 0.01 &&
      n.time < loopEndTime - 0.01
  );

  // Find earliest unsatisfied note
  const nextNote = activeNotes.find((n) => !satisfiedIds.has(n.id));
  if (!nextNote) {
    return {
      shouldWait: false,
      nextTargetTime: null,
      catchUpTime: null,
      newlySatisfiedIds: [],
      requiredAttackMidis: [],
      requiredHoldMidis: [],
    };
  }

  // Too far ahead of next note: keep scrolling freely
  if (currentTime + earlyAcceptanceSec < nextNote.time) {
    return {
      shouldWait: false,
      nextTargetTime: nextNote.time,
      catchUpTime: null,
      newlySatisfiedIds: [],
      requiredAttackMidis: [],
      requiredHoldMidis: [],
    };
  }

  // Group chord notes starting within chordToleranceSec of nextNote.time
  const chordGroup = activeNotes.filter(
    (n) =>
      !satisfiedIds.has(n.id) &&
      n.time >= nextNote.time &&
      n.time <= nextNote.time + chordToleranceSec
  );

  const requiredAttackMidis = Array.from(new Set(chordGroup.map((n) => n.midi)));

  // Already-satisfied notes still sounding at nextNote.time (unless sustain pedal is holding them)
  const requiredHoldMidis =
    requireHold && !sustainDown
      ? Array.from(
          new Set(
            activeNotes
              .filter(
                (n) =>
                  satisfiedIds.has(n.id) &&
                  n.time < nextNote.time - 0.02 &&
                  n.time + n.duration > nextNote.time + 0.08 &&
                  !requiredAttackMidis.includes(n.midi)
              )
              .map((n) => n.midi)
          )
        )
      : [];

  const attacksMet = requiredAttackMidis.every(
    (m) => activeHeldMidis.has(m) && !consumedMidis?.has(m)
  );
  const holdsMet = requiredHoldMidis.every((m) => activeHeldMidis.has(m));

  // Hit satisfied either right on time or within early acceptance window!
  if (attacksMet && holdsMet) {
    const catchUpTime =
      currentTime < nextNote.time ? nextNote.time : null;
    return {
      shouldWait: false,
      nextTargetTime: nextNote.time,
      catchUpTime,
      newlySatisfiedIds: chordGroup.map((n) => n.id),
      requiredAttackMidis,
      requiredHoldMidis,
    };
  }

  // Not yet played: keep scrolling smoothly until we hit the pause line (nextNote.time - 0.015)
  if (currentTime + 0.015 < nextNote.time) {
    return {
      shouldWait: false,
      nextTargetTime: nextNote.time,
      catchUpTime: null,
      newlySatisfiedIds: [],
      requiredAttackMidis: [],
      requiredHoldMidis: [],
    };
  }

  return {
    shouldWait: true,
    nextTargetTime: nextNote.time,
    catchUpTime: null,
    newlySatisfiedIds: [],
    requiredAttackMidis,
    requiredHoldMidis,
  };
}

export interface RhythmHitResult {
  matchedNoteId: string | null;
  measure: number | null;
  judgment: RhythmJudgment;
  deltaMs: number;
  upcomingEarlyMatch: boolean;
}

/**
 * Evaluates a user key press in Rhythm / Continuous Flow mode.
 * Avoids double-penalizing slightly early hits by checking an extended anticipation horizon.
 */
export function evaluateRhythmKeyPress(params: {
  playedMidi: number;
  currentTime: number;
  notes: NoteEvent[];
  handMode: HandSelection;
  judgedNoteIds: Set<string>;
  tempoScale?: number;
  timingWindowSec?: number;
}): RhythmHitResult {
  const {
    playedMidi,
    currentTime,
    notes,
    handMode,
    judgedNoteIds,
    tempoScale = 1,
    timingWindowSec = 0.32,
  } = params;

  const scoreWindow = timingWindowSec * Math.max(0.5, tempoScale);
  const earlyHorizon = Math.max(scoreWindow, 0.42 * Math.max(0.5, tempoScale));

  let bestNote: NoteEvent | null = null;
  let bestAbsDelta = Infinity;
  let bestDelta = 0;

  for (const n of notes) {
    if (!isHandActive(n.hand, handMode)) continue;
    if (judgedNoteIds.has(n.id)) continue;
    if (n.midi !== playedMidi) continue;

    // delta < 0 means played early (currentTime < n.time)
    const delta = currentTime - n.time;
    const absDelta = Math.abs(delta);
    const maxAllowed = delta < 0 ? earlyHorizon : scoreWindow;

    if (absDelta <= maxAllowed && absDelta < bestAbsDelta) {
      bestAbsDelta = absDelta;
      bestDelta = delta;
      bestNote = n;
    }
  }

  if (!bestNote) {
    return {
      matchedNoteId: null,
      measure: null,
      judgment: 'wrong',
      deltaMs: 0,
      upcomingEarlyMatch: false,
    };
  }

  const realDeltaMs = Math.round((bestDelta / Math.max(0.1, tempoScale)) * 1000);
  const absRealMs = Math.abs(realDeltaMs);
  const judgment: RhythmJudgment =
    absRealMs <= 105 ? 'perfect' : absRealMs <= 215 ? 'good' : 'late';

  return {
    matchedNoteId: bestNote.id,
    measure: bestNote.measure,
    judgment,
    deltaMs: realDeltaMs,
    upcomingEarlyMatch: realDeltaMs < -240,
  };
}

export interface SessionSummary {
  overallAccuracy: number;
  pitchAccuracy: number;
  rhythmAccuracy: number;
  notesHit: number;
  notesTotal: number;
  difficultMeasures: { measure: number; errors: number }[];
}

export function calculateSessionSummary(params: {
  judgments: NoteJudgmentRecord[];
  wrongKeyCount: number;
  totalTargetNotes: number;
  measureErrors: Record<number, number>;
}): SessionSummary {
  const { judgments, wrongKeyCount, totalTargetNotes, measureErrors } = params;

  const safeTotal = Math.max(1, totalTargetNotes);
  const hitRecords = judgments.filter(
    (j) => j.judgment === 'perfect' || j.judgment === 'good' || j.judgment === 'late'
  );
  const onTimeRecords = judgments.filter(
    (j) => j.judgment === 'perfect' || j.judgment === 'good'
  );

  const notesHit = hitRecords.length;
  const pitchDenominator = Math.max(1, safeTotal + wrongKeyCount);
  const pitchAccuracy = Math.round(
    Math.max(0, Math.min(100, (notesHit / pitchDenominator) * 100))
  );
  const rhythmAccuracy =
    notesHit > 0
      ? Math.round((onTimeRecords.length / notesHit) * 100)
      : 0;
  const overallAccuracy = Math.round(pitchAccuracy * 0.6 + rhythmAccuracy * 0.4);

  const difficultMeasures = Object.entries(measureErrors)
    .map(([m, errors]) => ({ measure: Number(m), errors }))
    .filter((item) => item.errors > 0)
    .sort((a, b) => b.errors - a.errors || a.measure - b.measure);

  return {
    overallAccuracy,
    pitchAccuracy,
    rhythmAccuracy,
    notesHit,
    notesTotal: totalTargetNotes,
    difficultMeasures,
  };
}

export function computeNextAutoProgressTempo(params: {
  currentTempoPercent: number;
  accuracyPercent: number;
  missedNotesCount: number;
  step?: number;
  maxTempoPercent?: number;
}): { nextTempoPercent: number; advanced: boolean } {
  const {
    currentTempoPercent,
    accuracyPercent,
    missedNotesCount,
    step = 5,
    maxTempoPercent = 100,
  } = params;

  if (currentTempoPercent >= maxTempoPercent) {
    return { nextTempoPercent: currentTempoPercent, advanced: false };
  }

  const passed = accuracyPercent >= 90 && missedNotesCount <= 1;
  if (!passed) {
    return { nextTempoPercent: currentTempoPercent, advanced: false };
  }

  return {
    nextTempoPercent: Math.min(maxTempoPercent, currentTempoPercent + step),
    advanced: true,
  };
}

export function getActiveMeasuresList(piece: Piece): number[] {
  return Array.from({ length: piece.totalMeasures }, (_, i) => i + 1);
}
