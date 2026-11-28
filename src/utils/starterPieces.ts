import type { Hand, NoteEvent, Piece } from '../types/music';
import { recomputePieceMeasures } from './practiceEngine';

interface RawSpec {
  midi: number;
  beat: number; // 0-indexed in quarter notes
  beats: number;
  hand: Hand;
  fingering?: number;
}

function buildStarterPiece(params: {
  id: string;
  title: string;
  composer: string;
  bpm: number;
  timeSignature: [number, number];
  specs: RawSpec[];
  splitPoint?: number;
}): Piece {
  const quarterSec = 60 / params.bpm;
  let hasFingerings = false;
  const notes: NoteEvent[] = params.specs.map((s, idx) => {
    if (s.fingering !== undefined) hasFingerings = true;
    return {
      id: `${params.id}-${idx}`,
      midi: s.midi,
      time: s.beat * quarterSec,
      duration: Math.max(0.1, s.beats * quarterSec),
      velocity: s.hand === 'right' ? 90 : 76,
      hand: s.hand,
      fingering: s.fingering,
      measure: 1,
    };
  });

  const computed = recomputePieceMeasures(notes, params.bpm, params.timeSignature);
  const now = 1700000000000;
  return {
    id: params.id,
    title: params.title,
    composer: params.composer,
    sourceFormat: 'starter',
    createdAt: now,
    updatedAt: now,
    bpm: params.bpm,
    timeSignature: params.timeSignature,
    totalMeasures: computed.totalMeasures,
    duration: computed.duration,
    splitPoint: params.splitPoint ?? 60,
    hasFingerings,
    notes: computed.notes,
  };
}

// 1. Prélude en Do majeur (BWV 846) — J.S. Bach (8 premières mesures avec doigtés authentiques)
function createBachPreludeSpecs(): RawSpec[] {
  const measures: { lh: [number, number]; rh: [number, number, number]; lhF: [number, number]; rhF: [number, number, number] }[] = [
    { lh: [48, 52], rh: [55, 60, 64], lhF: [5, 3], rhF: [1, 2, 5] }, // M1 Do maj
    { lh: [48, 50], rh: [57, 62, 65], lhF: [5, 3], rhF: [1, 3, 5] }, // M2 Rém7
    { lh: [47, 50], rh: [55, 62, 65], lhF: [5, 3], rhF: [1, 3, 5] }, // M3 Sol7
    { lh: [48, 52], rh: [55, 60, 64], lhF: [5, 3], rhF: [1, 2, 5] }, // M4 Do maj
    { lh: [48, 52], rh: [57, 64, 69], lhF: [5, 3], rhF: [1, 3, 5] }, // M5 Lam
    { lh: [48, 50], rh: [54, 57, 62], lhF: [5, 3], rhF: [1, 2, 5] }, // M6 Ré7
    { lh: [47, 50], rh: [55, 62, 67], lhF: [5, 3], rhF: [1, 3, 5] }, // M7 Sol maj
    { lh: [47, 48], rh: [52, 55, 60], lhF: [5, 3], rhF: [1, 2, 5] }, // M8 Do maj7/Si
  ];

  const specs: RawSpec[] = [];
  measures.forEach((m, mIdx) => {
    const mStart = mIdx * 4;
    // Two half-measure arpeggio cycles per 4/4 measure
    for (let half = 0; half < 2; half++) {
      const b0 = mStart + half * 2;
      // Left hand holds root (2 beats) and 3rd/2nd (1.75 beats)
      specs.push({ midi: m.lh[0], beat: b0, beats: 1.95, hand: 'left', fingering: m.lhF[0] });
      specs.push({ midi: m.lh[1], beat: b0 + 0.25, beats: 1.7, hand: 'left', fingering: m.lhF[1] });
      // Right hand 16th-note style arpeggio (here eighth-note steps at 80 BPM for approachable sight reading)
      specs.push({ midi: m.rh[0], beat: b0 + 0.5, beats: 0.45, hand: 'right', fingering: m.rhF[0] });
      specs.push({ midi: m.rh[1], beat: b0 + 0.75, beats: 0.45, hand: 'right', fingering: m.rhF[1] });
      specs.push({ midi: m.rh[2], beat: b0 + 1.0, beats: 0.45, hand: 'right', fingering: m.rhF[2] });
      specs.push({ midi: m.rh[0], beat: b0 + 1.25, beats: 0.45, hand: 'right', fingering: m.rhF[0] });
      specs.push({ midi: m.rh[1], beat: b0 + 1.5, beats: 0.45, hand: 'right', fingering: m.rhF[1] });
      specs.push({ midi: m.rh[2], beat: b0 + 1.75, beats: 0.25, hand: 'right', fingering: m.rhF[2] });
    }
  });
  return specs;
}

// 2. Lettre à Élise (thème principal) — L. van Beethoven (en 3/8 avec levée authentique)
function createFurEliseSpecs(): RawSpec[] {
  const s: RawSpec[] = [];
  // Unit = 1 croche (eighth note = 0.5 quarter note in our RawSpec).
  // Pickup measure (2 croches on beats 1..2 of M1 -> real downbeat at beat 1.5 = M2 beat 1!)
  const motif = (start: number) => {
    // Pickup Mi5 - Ré#5 (2 sixteenth/eighth feel)
    s.push({ midi: 76, beat: start, beats: 0.45, hand: 'right', fingering: 5 });
    s.push({ midi: 75, beat: start + 0.5, beats: 0.45, hand: 'right', fingering: 4 });
    // Downbeat Mi5 - Ré#5 - Mi5 - Si4 - Ré5 - Do5
    s.push({ midi: 76, beat: start + 1.0, beats: 0.45, hand: 'right', fingering: 5 });
    s.push({ midi: 75, beat: start + 1.5, beats: 0.45, hand: 'right', fingering: 4 });
    s.push({ midi: 76, beat: start + 2.0, beats: 0.45, hand: 'right', fingering: 5 });
    s.push({ midi: 71, beat: start + 2.5, beats: 0.45, hand: 'right', fingering: 2 });
    s.push({ midi: 74, beat: start + 3.0, beats: 0.45, hand: 'right', fingering: 4 });
    s.push({ midi: 72, beat: start + 3.5, beats: 0.45, hand: 'right', fingering: 3 });
    // Downbeat La4 + LH Am arpeggio
    s.push({ midi: 69, beat: start + 4.0, beats: 0.95, hand: 'right', fingering: 1 });
    s.push({ midi: 45, beat: start + 4.0, beats: 0.45, hand: 'left', fingering: 5 });
    s.push({ midi: 52, beat: start + 4.5, beats: 0.45, hand: 'left', fingering: 2 });
    s.push({ midi: 57, beat: start + 5.0, beats: 0.45, hand: 'left', fingering: 1 });
  };

  // Start after 1 beat pickup offset so barlines fall cleanly on downbeats
  const p = 0.5;
  motif(p);
  // Cadence 1 (Do-Mi-La | Si)
  s.push({ midi: 60, beat: p + 5.5, beats: 0.45, hand: 'right', fingering: 1 });
  s.push({ midi: 64, beat: p + 6.0, beats: 0.45, hand: 'right', fingering: 2 });
  s.push({ midi: 69, beat: p + 6.5, beats: 0.45, hand: 'right', fingering: 4 });
  s.push({ midi: 71, beat: p + 7.0, beats: 0.95, hand: 'right', fingering: 5 });
  s.push({ midi: 40, beat: p + 7.0, beats: 0.45, hand: 'left', fingering: 5 });
  s.push({ midi: 52, beat: p + 7.5, beats: 0.45, hand: 'left', fingering: 2 });
  s.push({ midi: 56, beat: p + 8.0, beats: 0.45, hand: 'left', fingering: 1 });

  // Mi-Sol#-Si | Do
  s.push({ midi: 64, beat: p + 8.5, beats: 0.45, hand: 'right', fingering: 1 });
  s.push({ midi: 68, beat: p + 9.0, beats: 0.45, hand: 'right', fingering: 2 });
  s.push({ midi: 71, beat: p + 9.5, beats: 0.45, hand: 'right', fingering: 4 });
  s.push({ midi: 72, beat: p + 10.0, beats: 0.95, hand: 'right', fingering: 5 });
  s.push({ midi: 45, beat: p + 10.0, beats: 0.45, hand: 'left', fingering: 5 });
  s.push({ midi: 52, beat: p + 10.5, beats: 0.45, hand: 'left', fingering: 2 });
  s.push({ midi: 57, beat: p + 11.0, beats: 0.45, hand: 'left', fingering: 1 });

  motif(p + 12);
  // Final resolution
  s.push({ midi: 60, beat: p + 17.5, beats: 0.45, hand: 'right', fingering: 1 });
  s.push({ midi: 64, beat: p + 18.0, beats: 0.45, hand: 'right', fingering: 2 });
  s.push({ midi: 69, beat: p + 18.5, beats: 0.45, hand: 'right', fingering: 4 });
  s.push({ midi: 71, beat: p + 19.0, beats: 0.95, hand: 'right', fingering: 5 });
  s.push({ midi: 40, beat: p + 19.0, beats: 0.45, hand: 'left', fingering: 5 });
  s.push({ midi: 52, beat: p + 19.5, beats: 0.45, hand: 'left', fingering: 2 });
  s.push({ midi: 56, beat: p + 20.0, beats: 0.45, hand: 'left', fingering: 1 });
  s.push({ midi: 64, beat: p + 20.5, beats: 0.45, hand: 'right', fingering: 1 });
  s.push({ midi: 72, beat: p + 21.0, beats: 0.45, hand: 'right', fingering: 4 });
  s.push({ midi: 71, beat: p + 21.5, beats: 0.45, hand: 'right', fingering: 3 });
  s.push({ midi: 69, beat: p + 22.0, beats: 1.9, hand: 'right', fingering: 2 });
  s.push({ midi: 45, beat: p + 22.0, beats: 1.9, hand: 'left', fingering: 5 });
  s.push({ midi: 57, beat: p + 22.0, beats: 1.9, hand: 'left', fingering: 1 });

  return s;
}

// 3. Gymnopédie n°1 (extrait) — Erik Satie
function createGymnopedieSpecs(): RawSpec[] {
  const s: RawSpec[] = [];
  const addBar = (mIdx: number, bass: number, chord: number[], melody?: { beat: number; midi: number; dur: number }[]) => {
    const b = mIdx * 3;
    s.push({ midi: bass, beat: b, beats: 2.9, hand: 'left' });
    for (const c of chord) {
      s.push({ midi: c, beat: b + 1, beats: 1.9, hand: 'left' });
    }
    if (melody) {
      for (const mel of melody) {
        s.push({ midi: mel.midi, beat: b + mel.beat, beats: mel.dur, hand: 'right' });
      }
    }
  };

  addBar(0, 43, [59, 62, 66]); // Gmaj7
  addBar(1, 38, [57, 61, 66]); // Dmaj7
  addBar(2, 43, [59, 62, 66]);
  addBar(3, 38, [57, 61, 66]);
  addBar(4, 43, [59, 62, 66], [
    { beat: 1, midi: 78, dur: 0.95 },
    { beat: 2, midi: 81, dur: 0.95 },
  ]);
  addBar(5, 38, [57, 61, 66], [
    { beat: 0, midi: 79, dur: 0.95 },
    { beat: 1, midi: 78, dur: 0.95 },
    { beat: 2, midi: 73, dur: 0.95 },
  ]);
  addBar(6, 43, [59, 62, 66], [
    { beat: 0, midi: 71, dur: 0.95 },
    { beat: 1, midi: 73, dur: 0.95 },
    { beat: 2, midi: 74, dur: 0.95 },
  ]);
  addBar(7, 38, [57, 61, 66], [
    { beat: 0, midi: 69, dur: 2.9 },
  ]);
  return s;
}

// 4. Au Clair de la Lune (Initiation 2 mains)
function createClairDeLaLuneSpecs(): RawSpec[] {
  const s: RawSpec[] = [];
  // M1: Do Do Do Ré | Mi - Ré -
  const rh: [number, number, number, number][] = [
    [60, 0, 0.9, 1], [60, 1, 0.9, 1], [60, 2, 0.9, 1], [62, 3, 0.9, 2],
    [64, 4, 1.9, 3], [62, 6, 1.9, 2],
    [60, 8, 0.9, 1], [64, 9, 0.9, 3], [62, 10, 0.9, 2], [62, 11, 0.9, 2],
    [60, 12, 3.8, 1],
  ];
  const lh: [number, number, number, number][] = [
    [48, 0, 3.8, 5], [55, 0, 3.8, 1],
    [48, 4, 1.9, 5], [55, 6, 1.9, 2],
    [48, 8, 1.9, 5], [43, 10, 1.9, 5],
    [48, 12, 3.8, 5], [52, 12, 3.8, 3], [55, 12, 3.8, 1],
  ];
  rh.forEach(([midi, beat, beats, fingering]) => s.push({ midi, beat, beats, hand: 'right', fingering }));
  lh.forEach(([midi, beat, beats, fingering]) => s.push({ midi, beat, beats, hand: 'left', fingering }));
  return s;
}

export const STARTER_PIECES: Piece[] = [
  buildStarterPiece({
    id: 'starter-bach-bwv846',
    title: 'Prélude en Do majeur (BWV 846)',
    composer: 'Johann Sebastian Bach',
    bpm: 76,
    timeSignature: [4, 4],
    specs: createBachPreludeSpecs(),
  }),
  buildStarterPiece({
    id: 'starter-beethoven-elise',
    title: 'Lettre à Élise (Thème)',
    composer: 'Ludwig van Beethoven',
    bpm: 80,
    timeSignature: [3, 8],
    specs: createFurEliseSpecs(),
  }),
  buildStarterPiece({
    id: 'starter-satie-gymnopedie',
    title: 'Gymnopédie n°1 (Extrait)',
    composer: 'Erik Satie',
    bpm: 72,
    timeSignature: [3, 4],
    specs: createGymnopedieSpecs(),
  }),
  buildStarterPiece({
    id: 'starter-clair-lune',
    title: 'Au Clair de la Lune (Initiation)',
    composer: 'Traditionnel français',
    bpm: 96,
    timeSignature: [4, 4],
    specs: createClairDeLaLuneSpecs(),
  }),
];
