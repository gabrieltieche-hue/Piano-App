import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildKeyboardLayout,
  computeKeyboardRange,
  isBlackKey,
  midiToDiatonicStep,
  midiToSolfege,
} from './solfege';
import {
  applySplitPointToNotes,
  calculateSessionSummary,
  computeNextAutoProgressTempo,
  evaluateRhythmKeyPress,
  evaluateWaitMode,
  getLoopTimeRange,
} from './practiceEngine';
import { parseMidiBuffer } from './midiParser';
import { parseMusicXmlString } from './musicXmlParser';
import { analyzeScoreImagesLocally, detectStavesFromBinary } from './omrEngine';
import { STARTER_PIECES } from './starterPieces';
import {
  buildCalibrationFromMeasurements,
  detectExpectedNotesFromAudio,
  midiToFrequency,
} from './acousticPitchEngine';

test('solfege notation is strictly Do Ré Mi in French', () => {
  assert.equal(midiToSolfege(60), 'Do4');
  assert.equal(midiToSolfege(61), 'Do♯4');
  assert.equal(midiToSolfege(62), 'Ré4');
  assert.equal(midiToSolfege(64), 'Mi4');
  assert.equal(midiToSolfege(65), 'Fa4');
  assert.equal(midiToSolfege(67), 'Sol4');
  assert.equal(midiToSolfege(69), 'La4');
  assert.equal(midiToSolfege(71), 'Si4');
  assert.equal(midiToSolfege(21, { includeOctave: false }), 'La');
  assert.equal(isBlackKey(60), false);
  assert.equal(isBlackKey(61), true);
});

test('88-key layout and auto-zoom keyboard range compute exact white key counts', () => {
  const full = buildKeyboardLayout(21, 108);
  assert.equal(full.keys.length, 88);
  assert.equal(full.totalWhiteKeys, 52);

  const sampleNotes = [
    { id: '1', midi: 60, time: 0, duration: 1, velocity: 80, hand: 'right' as const, measure: 1 },
    { id: '2', midi: 67, time: 1, duration: 1, velocity: 80, hand: 'right' as const, measure: 1 },
  ];
  const autoRange = computeKeyboardRange(sampleNotes, 'auto');
  assert.ok(autoRange.minMidi <= 57);
  assert.ok(autoRange.maxMidi >= 70);
  assert.ok(autoRange.maxMidi - autoRange.minMidi >= 24);
});

test('Wait Mode requires chord tolerance and optional sustained hold', () => {
  const notes = [
    { id: 'lh-hold', midi: 48, time: 0, duration: 2.0, velocity: 80, hand: 'left' as const, measure: 1 },
    { id: 'rh-1', midi: 60, time: 0.04, duration: 0.5, velocity: 80, hand: 'right' as const, measure: 1 },
    { id: 'rh-2', midi: 64, time: 0.6, duration: 0.5, velocity: 80, hand: 'right' as const, measure: 1 },
  ];

  // Step 1: At t=0.0, both lh-hold (48) and rh-1 (60) fall within 120ms chord tolerance
  const wait1 = evaluateWaitMode({
    currentTime: 0.01,
    notes,
    handMode: 'both',
    satisfiedIds: new Set(),
    activeHeldMidis: new Set([48]), // Missing 60
    requireHold: true,
    chordToleranceSec: 0.12,
  });
  assert.equal(wait1.shouldWait, true);
  assert.deepEqual(wait1.requiredAttackMidis.sort((a, b) => a - b), [48, 60]);

  // Press both 48 and 60 -> satisfied!
  const pass1 = evaluateWaitMode({
    currentTime: 0.01,
    notes,
    handMode: 'both',
    satisfiedIds: new Set(),
    activeHeldMidis: new Set([48, 60]),
    requireHold: true,
    chordToleranceSec: 0.12,
  });
  assert.equal(pass1.shouldWait, false);
  assert.equal(pass1.newlySatisfiedIds.length, 2);

  // Step 2: At t=0.6, rh-2 (64) arrives while lh-hold (48) is still sounding.
  // If requireHold is true and user released 48, it waits!
  const waitHold = evaluateWaitMode({
    currentTime: 0.6,
    notes,
    handMode: 'both',
    satisfiedIds: new Set(['lh-hold', 'rh-1']),
    activeHeldMidis: new Set([64]), // Released 48 early!
    requireHold: true,
    chordToleranceSec: 0.12,
  });
  assert.equal(waitHold.shouldWait, true);
  assert.deepEqual(waitHold.requiredHoldMidis, [48]);

  // If requireHold is false, pressing 64 alone advances!
  const passAttackOnly = evaluateWaitMode({
    currentTime: 0.6,
    notes,
    handMode: 'both',
    satisfiedIds: new Set(['lh-hold', 'rh-1']),
    activeHeldMidis: new Set([64]),
    requireHold: false,
    chordToleranceSec: 0.12,
  });
  assert.equal(passAttackOnly.shouldWait, false);
  assert.deepEqual(passAttackOnly.newlySatisfiedIds, ['rh-2']);
});

test('Rhythm mode scoring, session summary, and auto-progression (+5% up to 100%)', () => {
  const notes = [
    { id: 'n1', midi: 60, time: 1.0, duration: 0.5, velocity: 80, hand: 'right' as const, measure: 1 },
    { id: 'n2', midi: 62, time: 1.5, duration: 0.5, velocity: 80, hand: 'right' as const, measure: 2 },
  ];

  const hit = evaluateRhythmKeyPress({
    playedMidi: 60,
    currentTime: 1.03,
    notes,
    handMode: 'right',
    judgedNoteIds: new Set(),
    tempoScale: 1,
  });
  assert.equal(hit.matchedNoteId, 'n1');
  assert.equal(hit.judgment, 'perfect');

  const wrong = evaluateRhythmKeyPress({
    playedMidi: 61,
    currentTime: 1.03,
    notes,
    handMode: 'right',
    judgedNoteIds: new Set(['n1']),
    tempoScale: 1,
  });
  assert.equal(wrong.judgment, 'wrong');

  const summary = calculateSessionSummary({
    judgments: [
      { noteId: 'n1', measure: 1, judgment: 'perfect', deltaMs: 30 },
      { noteId: 'n2', measure: 2, judgment: 'miss', deltaMs: 0 },
    ],
    wrongKeyCount: 0,
    totalTargetNotes: 2,
    measureErrors: { 2: 1 },
  });
  assert.equal(summary.notesHit, 1);
  assert.equal(summary.difficultMeasures[0].measure, 2);

  const progPass = computeNextAutoProgressTempo({
    currentTempoPercent: 50,
    accuracyPercent: 95,
    missedNotesCount: 0,
    step: 5,
  });
  assert.equal(progPass.advanced, true);
  assert.equal(progPass.nextTempoPercent, 55);

  const progCap = computeNextAutoProgressTempo({
    currentTempoPercent: 100,
    accuracyPercent: 100,
    missedNotesCount: 0,
    step: 5,
  });
  assert.equal(progCap.advanced, false);
  assert.equal(progCap.nextTempoPercent, 100);
});

test('MIDI binary parser parses Format 1 tracks, tempo, and assigns hands', () => {
  // Minimal valid SMF Format 1 with 2 tracks: Track 0 (tempo 120), Track 1 (C4 note on/off)
  const midiBytes = new Uint8Array([
    0x4d, 0x54, 0x68, 0x64, // MThd
    0x00, 0x00, 0x00, 0x06, // header len 6
    0x00, 0x01, // format 1
    0x00, 0x02, // 2 tracks
    0x01, 0xe0, // 480 ppqn
    // Track 0: tempo 120 BPM (500000 us = 0x07A120)
    0x4d, 0x54, 0x72, 0x6b,
    0x00, 0x00, 0x00, 0x0b,
    0x00, 0xff, 0x51, 0x03, 0x07, 0xa1, 0x20,
    0x00, 0xff, 0x2f, 0x00,
    // Track 1: Note On C4 (60) vel 90 at 0, Note Off C4 at delta 480 (0x83 0x60)
    0x4d, 0x54, 0x72, 0x6b,
    0x00, 0x00, 0x00, 0x0d,
    0x00, 0x90, 60, 90,
    0x83, 0x60, 0x80, 60, 0,
    0x00, 0xff, 0x2f, 0x00,
  ]);

  const piece = parseMidiBuffer(midiBytes, 'Test.mid', 60);
  assert.equal(piece.bpm, 120);
  assert.equal(piece.notes.length, 1);
  assert.equal(piece.notes[0].midi, 60);
  assert.equal(piece.notes[0].hand, 'right');
  assert.ok(Math.abs(piece.notes[0].duration - 0.5) < 0.02);
});

test('MusicXML parser extracts notes, staves, and ONLY existing fingerings', () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
  <score-partwise version="3.1">
    <work><work-title>Gamme de Do</work-title></work>
    <part id="P1">
      <measure number="1">
        <attributes>
          <divisions>1</divisions>
          <time><beats>4</beats><beat-type>4</beat-type></time>
        </attributes>
        <direction><sound tempo="100"/></direction>
        <note>
          <pitch><step>C</step><octave>4</octave></pitch>
          <duration>1</duration>
          <staff>1</staff>
          <notations><technical><fingering>1</fingering></technical></notations>
        </note>
        <note>
          <pitch><step>C</step><octave>3</octave></pitch>
          <duration>1</duration>
          <staff>2</staff>
        </note>
      </measure>
    </part>
  </score-partwise>`;

  const piece = parseMusicXmlString(xml);
  assert.equal(piece.title, 'Gamme de Do');
  assert.equal(piece.bpm, 100);
  assert.equal(piece.hasFingerings, true);
  assert.equal(piece.notes.length, 2);
  assert.equal(piece.notes[0].hand, 'right');
  assert.equal(piece.notes[0].fingering, 1);
  assert.equal(piece.notes[1].hand, 'left');
  assert.equal(piece.notes[1].fingering, undefined);
});

test('OMR engine detects synthetic 5-line grand staff and noteheads locally', () => {
  const width = 200;
  const height = 160;
  const rgba = new Uint8ClampedArray(width * height * 4);
  rgba.fill(255); // White paper

  const drawDarkPixel = (x: number, y: number) => {
    const idx = (y * width + x) * 4;
    rgba[idx] = 15;
    rgba[idx + 1] = 15;
    rgba[idx + 2] = 15;
    rgba[idx + 3] = 255;
  };

  // Draw Treble staff (5 lines at y=20, 28, 36, 44, 52) and Bass staff (y=90, 98, 106, 114, 122)
  const trebleYs = [20, 28, 36, 44, 52];
  const bassYs = [90, 98, 106, 114, 122];
  for (const ly of [...trebleYs, ...bassYs]) {
    for (let x = 10; x < 190; x++) {
      drawDarkPixel(x, ly);
    }
  }

  // Draw a notehead blob on treble middle line (y=36, x=80) and bass middle line (y=106, x=80)
  for (let dy = -3; dy <= 3; dy++) {
    for (let dx = -4; dx <= 4; dx++) {
      drawDarkPixel(80 + dx, 36 + dy);
      drawDarkPixel(80 + dx, 106 + dy);
    }
  }

  const res = analyzeScoreImagesLocally([{ width, height, data: rgba }], {
    title: 'Test Photo',
    sourceFormat: 'image',
  });

  assert.equal(res.stavesDetected, 2);
  assert.ok(res.notesDetected >= 2);
  assert.ok(res.piece.notes.some((n) => n.hand === 'right'));
  assert.ok(res.piece.notes.some((n) => n.hand === 'left'));
});

test('Starter pieces, split point, loop bounds, and diatonic steps are valid', () => {
  assert.equal(STARTER_PIECES.length, 4);
  const bach = STARTER_PIECES[0];
  assert.ok(bach.notes.length > 40);
  assert.equal(bach.hasFingerings, true);

  const loop = getLoopTimeRange(120, [4, 4], 1, 2);
  assert.equal(loop.startTime, 0);
  assert.equal(loop.endTime, 4);

  const resplit = applySplitPointToNotes(bach.notes, 72);
  assert.ok(resplit.every((n) => (n.midi >= 72 ? n.hand === 'right' : n.hand === 'left')));

  assert.equal(midiToDiatonicStep(60).stepFromC4, 0);
  assert.equal(midiToDiatonicStep(64).stepFromC4, 2);
});

test('Acoustic DSP detects expected piano pitch attack while rejecting wrong pitch and noise floor', () => {
  const sampleRate = 48000;
  const N = 4096;
  const samples = new Float32Array(N);
  const fDo4 = midiToFrequency(60);

  // Synthesize realistic Do4 (fundamental + 2nd + 3rd harmonic) + gentle room noise
  for (let i = 0; i < N; i++) {
    const t = i / sampleRate;
    const harmonic =
      0.16 * Math.sin(2 * Math.PI * fDo4 * t) +
      0.08 * Math.sin(2 * Math.PI * fDo4 * 2 * t) +
      0.04 * Math.sin(2 * Math.PI * fDo4 * 3 * t);
    const noise = 0.003 * Math.sin(i * 1.7);
    samples[i] = harmonic + noise;
  }

  const calibration = buildCalibrationFromMeasurements([0.004, 0.005], [0.16], sampleRate, 1.0);
  assert.ok(calibration.noiseFloorRms < 0.01);

  // When target is [60, 64] and Do4 is played -> detects 60, not 64
  const resRight = detectExpectedNotesFromAudio({
    samples,
    sampleRate,
    targetMidis: [60, 64],
    previousEnergies: new Map(),
    lastTriggerTimesMs: new Map(),
    nowMs: 1000,
    calibration,
  });
  assert.deepEqual(resRight.triggeredMidis, [60]);

  // When target is [61] (Do#4) and user plays Do4 (60) -> rejects wrong note!
  const resWrong = detectExpectedNotesFromAudio({
    samples,
    sampleRate,
    targetMidis: [61],
    previousEnergies: new Map(),
    lastTriggerTimesMs: new Map(),
    nowMs: 1000,
    calibration,
  });
  assert.deepEqual(resWrong.triggeredMidis, []);
});
