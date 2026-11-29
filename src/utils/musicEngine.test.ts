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
  getBeatDurationSec,
  getLoopTimeRange,
  getMeasureDurationSec,
} from './practiceEngine';
import { parseMidiBuffer } from './midiParser';
import { parseMusicXmlString } from './musicXmlParser';
import { analyzeScoreImagesLocally } from './omrEngine';
import { STARTER_PIECES } from './starterPieces';
import {
  buildCalibrationFromMeasurements,
  createFreePlayTrackerState,
  detectChromaticNoteFromAudio,
  detectExpectedNotesFromAudio,
  detectPolyphonicFreeNotesFromAudio,
  hasPhysicalEvidenceForNote,
  identifyChordFrench,
  midiToFrequency,
} from './acousticPitchEngine';
import { DEFAULT_PRACTICE_SETTINGS } from '../types/music';
import { TARGET_ONSET_WINDOW_MS } from '../services/micAudioInputService';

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

test('Wait Mode supports chord tolerance, sustain pedal holds, and early hit catch-up', () => {
  const notes = [
    { id: 'lh-hold', midi: 48, time: 0, duration: 2.0, velocity: 80, hand: 'left' as const, measure: 1 },
    { id: 'rh-1', midi: 60, time: 0.04, duration: 0.5, velocity: 80, hand: 'right' as const, measure: 1 },
    { id: 'rh-2', midi: 64, time: 0.6, duration: 0.5, velocity: 80, hand: 'right' as const, measure: 1 },
  ];

  // 1. At t=0.01, both lh-hold (48) and rh-1 (60) fall within 120ms chord tolerance
  const wait1 = evaluateWaitMode({
    currentTime: 0.01,
    notes,
    handMode: 'both',
    satisfiedIds: new Set(),
    activeHeldMidis: new Set([48]),
    requireHold: true,
    chordToleranceSec: 0.12,
  });
  assert.equal(wait1.shouldWait, true);
  assert.deepEqual(wait1.requiredAttackMidis.sort((a, b) => a - b), [48, 60]);

  // 2. Early-hit anticipation: user presses 64 at t=0.45 (150ms BEFORE 0.6s!) while holding 48
  const earlyPass = evaluateWaitMode({
    currentTime: 0.45,
    notes,
    handMode: 'both',
    satisfiedIds: new Set(['lh-hold', 'rh-1']),
    activeHeldMidis: new Set([48, 64]),
    requireHold: true,
    chordToleranceSec: 0.12,
    earlyAcceptanceSec: 0.22,
  });
  assert.equal(earlyPass.shouldWait, false);
  assert.deepEqual(earlyPass.newlySatisfiedIds, ['rh-2']);
  assert.equal(earlyPass.catchUpTime, 0.6);

  // 3. Sustain pedal holds earlier bass note even when finger releases 48
  const pedalPass = evaluateWaitMode({
    currentTime: 0.6,
    notes,
    handMode: 'both',
    satisfiedIds: new Set(['lh-hold', 'rh-1']),
    activeHeldMidis: new Set([64]),
    requireHold: true,
    sustainDown: true,
    chordToleranceSec: 0.12,
  });
  assert.equal(pedalPass.shouldWait, false);
  assert.deepEqual(pedalPass.newlySatisfiedIds, ['rh-2']);

  // 4. Without sustain pedal and requireHold=true, releasing 48 waits specifically in requiredHoldMidis
  const waitHold = evaluateWaitMode({
    currentTime: 0.6,
    notes,
    handMode: 'both',
    satisfiedIds: new Set(['lh-hold', 'rh-1']),
    activeHeldMidis: new Set([64]),
    requireHold: true,
    sustainDown: false,
    chordToleranceSec: 0.12,
  });
  assert.equal(waitHold.shouldWait, true);
  assert.deepEqual(waitHold.requiredHoldMidis, [48]);
});

test('Time signature beat durations work accurately for 3/8, 6/8, 2/2, and 4/4', () => {
  // At 120 BPM, quarter note = 0.5s. In 3/8, 1 eighth beat = 0.25s, measure = 0.75s
  assert.equal(getBeatDurationSec(120, [3, 8]), 0.25);
  assert.equal(getMeasureDurationSec(120, [3, 8]), 0.75);
  assert.equal(getMeasureDurationSec(120, [6, 8]), 1.5);
  assert.equal(getBeatDurationSec(120, [2, 2]), 1.0);
  assert.equal(getMeasureDurationSec(120, [4, 4]), 2.0);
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
});

test('MIDI binary parser parses Format 1 tracks, tempo, and assigns hands', () => {
  const midiBytes = new Uint8Array([
    0x4d, 0x54, 0x68, 0x64,
    0x00, 0x00, 0x00, 0x06,
    0x00, 0x01,
    0x00, 0x02,
    0x01, 0xe0,
    0x4d, 0x54, 0x72, 0x6b,
    0x00, 0x00, 0x00, 0x0b,
    0x00, 0xff, 0x51, 0x03, 0x07, 0xa1, 0x20,
    0x00, 0xff, 0x2f, 0x00,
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

test('OMR engine detects synthetic 5-line grand staff, solid & hollow noteheads locally', () => {
  const width = 220;
  const height = 160;
  const rgba = new Uint8ClampedArray(width * height * 4);
  rgba.fill(255);

  const drawDarkPixel = (x: number, y: number) => {
    const idx = (y * width + x) * 4;
    rgba[idx] = 15;
    rgba[idx + 1] = 15;
    rgba[idx + 2] = 15;
    rgba[idx + 3] = 255;
  };

  const trebleYs = [20, 28, 36, 44, 52];
  const bassYs = [90, 98, 106, 114, 122];
  for (const ly of [...trebleYs, ...bassYs]) {
    for (let x = 10; x < 210; x++) {
      drawDarkPixel(x, ly);
    }
  }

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

test('Starter pieces, Lettre à Élise 3/8 meter, split point, loop bounds, and diatonic steps are valid', () => {
  assert.equal(STARTER_PIECES.length, 4);
  const bach = STARTER_PIECES[0];
  assert.ok(bach.notes.length > 40);
  assert.equal(bach.hasFingerings, true);

  const elise = STARTER_PIECES[1];
  assert.deepEqual(elise.timeSignature, [3, 8]);

  const loop = getLoopTimeRange(120, [4, 4], 1, 2);
  assert.equal(loop.startTime, 0);
  assert.equal(loop.endTime, 4);

  const resplit = applySplitPointToNotes(bach.notes, 72);
  assert.ok(resplit.every((n) => (n.midi >= 72 ? n.hand === 'right' : n.hand === 'left')));

  assert.equal(midiToDiatonicStep(60).stepFromC4, 0);
  assert.equal(midiToDiatonicStep(64).stepFromC4, 2);
});

test('Acoustic DSP detects Do4 & bass La1 cleanly while rejecting sub-octave Do5 shadow and wrong notes', () => {
  const sampleRate = 48000;
  const N = 8192;
  const calibration = buildCalibrationFromMeasurements([0.004, 0.005], [0.16], sampleRate, 1.0);

  // 1. Play Do4 (60) with strong 2nd harmonic (Do5=72)
  const samplesDo4 = new Float32Array(N);
  const fDo4 = midiToFrequency(60);
  for (let i = 0; i < N; i++) {
    const t = i / sampleRate;
    samplesDo4[i] =
      0.16 * Math.sin(2 * Math.PI * fDo4 * t) +
      0.09 * Math.sin(2 * Math.PI * fDo4 * 2 * t) +
      0.04 * Math.sin(2 * Math.PI * fDo4 * 3 * t);
  }

  // Sub-octave shadow guard: targeting Do5 (72) when user plays Do4 (60) must NOT falsely validate Do5!
  const resOctaveTrap = detectExpectedNotesFromAudio({
    samples: samplesDo4,
    sampleRate,
    targetMidis: [72],
    previousEnergies: new Map(),
    lastTriggerTimesMs: new Map(),
    nowMs: 1000,
    calibration,
  });
  assert.deepEqual(resOctaveTrap.triggeredMidis, []);

  // Targeting [60, 64] -> validates Do4 (60)
  const resDo4 = detectExpectedNotesFromAudio({
    samples: samplesDo4,
    sampleRate,
    targetMidis: [60, 64],
    previousEnergies: new Map(),
    lastTriggerTimesMs: new Map(),
    nowMs: 1000,
    calibration,
  });
  assert.deepEqual(resDo4.triggeredMidis, [60]);

  // 2. Bass left-hand note La1 (MIDI 33 = 55 Hz) with realistic piano harmonics resolves cleanly against Sib1 (34)
  const samplesLa1 = new Float32Array(N);
  const fLa1 = midiToFrequency(33);
  for (let i = 0; i < N; i++) {
    const t = i / sampleRate;
    samplesLa1[i] =
      0.07 * Math.sin(2 * Math.PI * fLa1 * t) +
      0.11 * Math.sin(2 * Math.PI * fLa1 * 2 * t) +
      0.09 * Math.sin(2 * Math.PI * fLa1 * 3 * t) +
      0.05 * Math.sin(2 * Math.PI * fLa1 * 4 * t);
  }
  const resBass = detectExpectedNotesFromAudio({
    samples: samplesLa1,
    sampleRate,
    targetMidis: [33],
    previousEnergies: new Map(),
    lastTriggerTimesMs: new Map(),
    nowMs: 1000,
    calibration,
  });
  assert.deepEqual(resBass.triggeredMidis, [33]);

  // 3. Free-play chromatic YIN detector + French chord namer
  const chrom = detectChromaticNoteFromAudio({
    samples: samplesDo4,
    sampleRate,
    calibration,
    previousMidi: null,
    lastTriggerTimeMs: 0,
    nowMs: 1000,
  });
  assert.equal(chrom.midi, 60);
  assert.equal(chrom.isNewOnset, true);
  assert.equal(identifyChordFrench([60, 64, 67]), 'Do majeur');
  assert.equal(identifyChordFrench([57, 60, 64]), 'La mineur');
});

test('Polyphonic Free-Play DSP detects Do major triad without octave ghosts, releases on silence, and rejects noise', () => {
  const sampleRate = 48000;
  const N = 8192;
  const calibration = buildCalibrationFromMeasurements([0.004, 0.005], [0.16], sampleRate, 1.0);
  const tracker = createFreePlayTrackerState();

  // Play Do4 (60) + Mi4 (64) + Sol4 (67) chord with realistic 2nd harmonics
  const chordSamples = new Float32Array(N);
  const f60 = midiToFrequency(60);
  const f64 = midiToFrequency(64);
  const f67 = midiToFrequency(67);
  for (let i = 0; i < N; i++) {
    const t = i / sampleRate;
    chordSamples[i] =
      0.11 * Math.sin(2 * Math.PI * f60 * t) + 0.045 * Math.sin(2 * Math.PI * f60 * 2 * t) +
      0.10 * Math.sin(2 * Math.PI * f64 * t) + 0.04 * Math.sin(2 * Math.PI * f64 * 2 * t) +
      0.10 * Math.sin(2 * Math.PI * f67 * t) + 0.04 * Math.sin(2 * Math.PI * f67 * 2 * t);
  }

  // Two consecutive frames confirm chord onset cleanly
  const f1 = detectPolyphonicFreeNotesFromAudio({
    samples: chordSamples,
    sampleRate,
    calibration,
    state: tracker,
    nowMs: 100,
    maxPolyphony: 4,
  });
  const f2 = detectPolyphonicFreeNotesFromAudio({
    samples: chordSamples,
    sampleRate,
    calibration,
    state: tracker,
    nowMs: 130,
    maxPolyphony: 4,
  });
  const combinedActive = new Set([...f1.activeMidis, ...f2.activeMidis]);
  assert.equal(combinedActive.has(60), true);
  assert.equal(combinedActive.has(64), true);
  assert.equal(combinedActive.has(67), true);
  assert.equal(combinedActive.has(72), false); // No octave ghost Do5!

  // Silence releases all active notes cleanly so none remain stuck on screen
  const silence = new Float32Array(N);
  detectPolyphonicFreeNotesFromAudio({
    samples: silence,
    sampleRate,
    calibration,
    state: tracker,
    nowMs: 300,
  });
  const rel2 = detectPolyphonicFreeNotesFromAudio({
    samples: silence,
    sampleRate,
    calibration,
    state: tracker,
    nowMs: 330,
  });
  assert.equal(tracker.activeNotes.size, 0);
  assert.ok(rel2.releases.length >= 1);

  // Broadband noise must NOT hallucinate piano notes
  const noiseTracker = createFreePlayTrackerState();
  const noise = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    noise[i] = ((Math.sin(i * 12.9898) * 43758.5453) % 1) * 0.03;
  }
  detectPolyphonicFreeNotesFromAudio({
    samples: noise,
    sampleRate,
    calibration,
    state: noiseTracker,
    nowMs: 100,
  });
  const noiseRes = detectPolyphonicFreeNotesFromAudio({
    samples: noise,
    sampleRate,
    calibration,
    state: noiseTracker,
    nowMs: 130,
  });
  assert.equal(noiseRes.onsets.length, 0);
});

test('Upgraded OMR separates measures via vertical barlines, ignores stems/beams, and reads ledger lines', () => {
  const width = 420;
  const height = 160;
  const rgba = new Uint8ClampedArray(width * height * 4);
  rgba.fill(255);

  const ink = (x: number, y: number) => {
    if (x < 0 || x >= width || y < 0 || y >= height) return;
    const idx = (y * width + x) * 4;
    rgba[idx] = 10;
    rgba[idx + 1] = 10;
    rgba[idx + 2] = 10;
    rgba[idx + 3] = 255;
  };

  // Single treble staff (spacing = 8, topY = 40..72)
  const ys = [40, 48, 56, 64, 72];
  for (const ly of ys) {
    for (let x = 15; x < 405; x++) ink(x, ly);
  }
  // Vertical barline splitting measure 1 (left) and measure 2 (right) at x=220
  for (let y = 40; y <= 72; y++) {
    ink(220, y);
    ink(404, y);
  }
  // Measure 1 noteheads with vertical stems: Sol4 (y=64) at x=120, Do4 ledger note (y=80) at x=165
  for (let dy = -3; dy <= 3; dy++) {
    for (let dx = -4; dx <= 4; dx++) {
      if ((dx * dx) / 16 + (dy * dy) / 9 <= 1) {
        ink(120 + dx, 64 + dy);
        ink(165 + dx, 80 + dy);
      }
    }
  }
  for (let y = 34; y <= 64; y++) ink(124, y); // stem 1
  for (let y = 50; y <= 80; y++) ink(169, y); // stem 2
  // Horizontal beam connecting top of stems (must NOT trigger fake notes!)
  for (let x = 124; x <= 169; x++) {
    ink(x, 34);
    ink(x, 35);
    ink(x, 36);
  }

  // Measure 2 notehead at x=300, Fa5 (y=40)
  for (let dy = -3; dy <= 3; dy++) {
    for (let dx = -4; dx <= 4; dx++) {
      if ((dx * dx) / 16 + (dy * dy) / 9 <= 1) ink(300 + dx, 40 + dy);
    }
  }
  for (let y = 40; y <= 68; y++) ink(296, y);

  const res = analyzeScoreImagesLocally([{ width, height, data: rgba }], {
    title: 'OMR Barline Test',
    sourceFormat: 'pdf',
  });

  assert.equal(res.stavesDetected, 1);
  assert.ok(res.notesDetected >= 3);
  assert.ok(res.piece.notes.some((n) => n.midi === 60)); // Do4 ledger note!
  assert.ok(res.piece.notes.some((n) => n.midi === 67)); // Sol4
  assert.ok(res.piece.notes.some((n) => n.midi === 77 && n.measure === 2)); // Fa5 in Measure 2!
});

test('Wait Mode consumedMidis prevents swallowing consecutive identical notes while allowing held bass notes', () => {
  const notes = [
    { id: 'lh-hold', midi: 48, time: 0, duration: 2.0, velocity: 80, hand: 'left' as const, measure: 1 },
    { id: 'rh-1', midi: 64, time: 0.0, duration: 0.14, velocity: 80, hand: 'right' as const, measure: 1 },
    { id: 'rh-2', midi: 64, time: 0.16, duration: 0.5, velocity: 80, hand: 'right' as const, measure: 1 },
  ];

  // After rh-1 is satisfied, finger stays down on 64 (consumed) and 48 (held)
  const swallowedCheck = evaluateWaitMode({
    currentTime: 0.16,
    notes,
    handMode: 'both',
    satisfiedIds: new Set(['lh-hold', 'rh-1']),
    activeHeldMidis: new Set([48, 64]),
    consumedMidis: new Set([48, 64]),
    requireHold: true,
    chordToleranceSec: 0.06,
    earlyAcceptanceSec: 0.22,
  });
  assert.equal(swallowedCheck.shouldWait, true);
  assert.deepEqual(swallowedCheck.newlySatisfiedIds, []);
  assert.deepEqual(swallowedCheck.requiredAttackMidis, [64]);

  // After lifting and re-striking 64 (64 removed from consumedMidis, 48 still held & consumed), rh-2 validates!
  const restrikePass = evaluateWaitMode({
    currentTime: 0.16,
    notes,
    handMode: 'both',
    satisfiedIds: new Set(['lh-hold', 'rh-1']),
    activeHeldMidis: new Set([48, 64]),
    consumedMidis: new Set([48]),
    requireHold: true,
    chordToleranceSec: 0.06,
    earlyAcceptanceSec: 0.22,
  });
  assert.equal(restrikePass.shouldWait, false);
  assert.deepEqual(restrikePass.newlySatisfiedIds, ['rh-2']);
});

test('Polyphonic Free-Play DSP detects bass Fa1 (< Sol2) and rejects 3rd-harmonic Sol5 fifth ghost on loud Do4', () => {
  const sampleRate = 48000;
  const N = 8192;
  const calibration = buildCalibrationFromMeasurements([0.004, 0.005], [0.16], sampleRate, 1.0);

  // 1. Bass Fa1 (MIDI 29 = ~43.65 Hz) with piano overtone profile
  const bassSamples = new Float32Array(N);
  const fFa1 = midiToFrequency(29);
  for (let i = 0; i < N; i++) {
    const t = i / sampleRate;
    bassSamples[i] =
      0.06 * Math.sin(2 * Math.PI * fFa1 * t) +
      0.11 * Math.sin(2 * Math.PI * fFa1 * 2 * t) +
      0.09 * Math.sin(2 * Math.PI * fFa1 * 3 * t) +
      0.06 * Math.sin(2 * Math.PI * fFa1 * 4 * t);
  }
  const bassTracker = createFreePlayTrackerState();
  const b1 = detectPolyphonicFreeNotesFromAudio({
    samples: bassSamples,
    sampleRate,
    calibration,
    state: bassTracker,
    nowMs: 100,
  });
  const b2 = detectPolyphonicFreeNotesFromAudio({
    samples: bassSamples,
    sampleRate,
    calibration,
    state: bassTracker,
    nowMs: 130,
  });
  const bassActive = new Set([...b1.activeMidis, ...b2.activeMidis]);
  assert.equal(bassActive.has(29), true);

  // 2. Loud Do4 (60) with strong 2nd (Do5=72) & 3rd (Sol5=79) harmonics must NOT hallucinate Sol5 (79)!
  const loudDo4 = new Float32Array(N);
  const fDo4 = midiToFrequency(60);
  for (let i = 0; i < N; i++) {
    const t = i / sampleRate;
    loudDo4[i] =
      0.20 * Math.sin(2 * Math.PI * fDo4 * t) +
      0.11 * Math.sin(2 * Math.PI * fDo4 * 2 * t) +
      0.08 * Math.sin(2 * Math.PI * fDo4 * 3 * t);
  }
  const fifthTracker = createFreePlayTrackerState();
  detectPolyphonicFreeNotesFromAudio({
    samples: loudDo4,
    sampleRate,
    calibration,
    state: fifthTracker,
    nowMs: 100,
    maxPolyphony: 4,
  });
  const fRes = detectPolyphonicFreeNotesFromAudio({
    samples: loudDo4,
    sampleRate,
    calibration,
    state: fifthTracker,
    nowMs: 130,
    maxPolyphony: 4,
  });
  assert.equal(fRes.activeMidis.includes(60), true);
  assert.equal(fRes.activeMidis.includes(72), false);
  assert.equal(fRes.activeMidis.includes(79), false);
});

test('OMR avoids duplicating middle Do4 between close Treble/Bass staves and preserves chord seconds', () => {
  const width = 320;
  const height = 160;
  const rgba = new Uint8ClampedArray(width * height * 4);
  rgba.fill(255);

  const ink = (x: number, y: number) => {
    if (x < 0 || x >= width || y < 0 || y >= height) return;
    const idx = (y * width + x) * 4;
    rgba[idx] = 10;
    rgba[idx + 1] = 10;
    rgba[idx + 2] = 10;
    rgba[idx + 3] = 255;
  };

  // Close grand staff: spacing = 8. Treble topY=20..52, Bass topY=76..108 (gap = 24px = 3*spacing!)
  const trebleYs = [20, 28, 36, 44, 52];
  const bassYs = [76, 84, 92, 100, 108];
  for (const ly of [...trebleYs, ...bassYs]) {
    for (let x = 15; x < 305; x++) ink(x, ly);
  }
  // Shared grand barline at x=290
  for (let y = 20; y <= 108; y++) ink(290, y);

  // Single middle Do4 ledger note in treble zone (y = 60, above midGrandY = 64)
  for (let dy = -3; dy <= 3; dy++) {
    for (let dx = -4; dx <= 4; dx++) {
      if ((dx * dx) / 16 + (dy * dy) / 9 <= 1) ink(120 + dx, 60 + dy);
    }
  }
  for (let y = 32; y <= 60; y++) ink(124, y);

  // Chord second on Treble at x=210: Mi5 (y=24) and Fa5 (y=20) — 0.5*spacing = 4px vertical apart!
  for (let dy = -3; dy <= 3; dy++) {
    for (let dx = -4; dx <= 4; dx++) {
      if ((dx * dx) / 16 + (dy * dy) / 9 <= 1) {
        ink(206 + dx, 24 + dy);
        ink(213 + dx, 20 + dy);
      }
    }
  }
  for (let y = 20; y <= 50; y++) ink(210, y);

  const res = analyzeScoreImagesLocally([{ width, height, data: rgba }], {
    title: 'Close Grand Staff & Seconds',
    sourceFormat: 'pdf',
  });

  // Middle Do4 (60) must appear only once (treble), never duplicated in bass!
  const middleDoNotes = res.piece.notes.filter((n) => n.midi === 60);
  assert.equal(middleDoNotes.length, 1);

  // Second interval Mi5 (76) + Fa5 (77) must both be preserved
  assert.equal(res.piece.notes.some((n) => n.midi === 76), true);
  assert.equal(res.piece.notes.some((n) => n.midi === 77), true);
});


test('physical evidence refuses octave ghosts and inaudible noise but keeps real octaves', () => {
  const sampleRate = 48000;
  const N = 8192;
  const tone = (partials: Array<[number, number]>) => {
    const buffer = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      const t = i / sampleRate;
      for (const [freq, amp] of partials) {
        buffer[i] += amp * Math.sin(2 * Math.PI * freq * t);
      }
    }
    return buffer;
  };

  const do4 = midiToFrequency(60);
  const realDo4 = tone([
    [do4, 0.12],
    [do4 * 2, 0.06],
    [do4 * 3, 0.03],
  ]);
  assert.equal(hasPhysicalEvidenceForNote(realDo4, sampleRate, 60, 0.008), true);
  // Same signal, candidate one octave below: no energy at its own fundamental.
  assert.equal(hasPhysicalEvidenceForNote(realDo4, sampleRate, 48, 0.008), false);

  // A real octave C4 + C5 must keep both notes.
  const realOctave = tone([
    [do4, 0.12],
    [do4 * 2, 0.1],
    [do4 * 4, 0.03],
  ]);
  assert.equal(hasPhysicalEvidenceForNote(realOctave, sampleRate, 60, 0.008), true);
  assert.equal(hasPhysicalEvidenceForNote(realOctave, sampleRate, 72, 0.008), true);

  // Nearly inaudible noise: no physical evidence.
  const quiet = new Float32Array(N);
  for (let i = 0; i < N; i++) quiet[i] = (i % 7 === 0 ? 1 : -1) * 0.0004;
  assert.equal(hasPhysicalEvidenceForNote(quiet, sampleRate, 60, 0.008), false);

  // High register: a real peak passes, a neighbouring semitone does not.
  const do7 = midiToFrequency(96);
  const realDo7 = tone([
    [do7, 0.2],
    [do7 * 2, 0.05],
  ]);
  assert.equal(hasPhysicalEvidenceForNote(realDo7, sampleRate, 96, 0.008), true);
  assert.equal(hasPhysicalEvidenceForNote(realDo7, sampleRate, 97, 0.008), false);
});

test('MIDI cable is the default input mode and mic onset window accommodates PitchPlease latency', () => {
  assert.equal(DEFAULT_PRACTICE_SETTINGS.inputMode, 'midi');
  assert.ok(TARGET_ONSET_WINDOW_MS >= 350);
});
