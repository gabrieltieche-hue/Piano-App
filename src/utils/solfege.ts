import type { NoteEvent } from '../types/music';

export const MIN_PIANO_MIDI = 21; // La0
export const MAX_PIANO_MIDI = 108; // Do8

const SOLFEGE_SHARP = [
  'Do',
  'Do♯',
  'Ré',
  'Ré♯',
  'Mi',
  'Fa',
  'Fa♯',
  'Sol',
  'Sol♯',
  'La',
  'La♯',
  'Si',
] as const;

const SOLFEGE_FLAT = [
  'Do',
  'Ré♭',
  'Ré',
  'Mi♭',
  'Mi',
  'Fa',
  'Sol♭',
  'Sol',
  'La♭',
  'La',
  'Si♭',
  'Si',
] as const;

const BLACK_NOTE_INDICES = new Set([1, 3, 6, 8, 10]);

export function isBlackKey(midi: number): boolean {
  const mod = ((midi % 12) + 12) % 12;
  return BLACK_NOTE_INDICES.has(mod);
}

/**
 * Converts a MIDI pitch (21..108) exclusively to French Do Ré Mi notation.
 */
export function midiToSolfege(
  midi: number,
  options: { includeOctave?: boolean; preferFlats?: boolean } = {}
): string {
  const { includeOctave = true, preferFlats = false } = options;
  const clamped = Math.max(0, Math.min(127, Math.round(midi)));
  const noteIdx = ((clamped % 12) + 12) % 12;
  const octave = Math.floor(clamped / 12) - 1;
  const name = preferFlats ? SOLFEGE_FLAT[noteIdx] : SOLFEGE_SHARP[noteIdx];
  return includeOctave ? `${name}${octave}` : name;
}

export interface PianoKeyLayout {
  midi: number;
  isBlack: boolean;
  label: string;
  shortLabel: string;
  isC: boolean;
  /** Position in white-key width units from the left edge of the range */
  xWhiteUnits: number;
  /** Width in white-key width units (1.0 for white, ~0.62 for black) */
  widthUnits: number;
}

export interface KeyboardRange {
  minMidi: number;
  maxMidi: number;
  totalWhiteKeys: number;
  keys: PianoKeyLayout[];
}

/**
 * Computes the MIDI bounds for either full 88-key piano or auto-zoomed piece range.
 */
export function computeKeyboardRange(
  notes: NoteEvent[],
  mode: '88' | 'auto'
): { minMidi: number; maxMidi: number } {
  if (mode === '88' || notes.length === 0) {
    return { minMidi: MIN_PIANO_MIDI, maxMidi: MAX_PIANO_MIDI };
  }

  let minFound = MAX_PIANO_MIDI;
  let maxFound = MIN_PIANO_MIDI;
  for (const n of notes) {
    if (n.midi < minFound) minFound = n.midi;
    if (n.midi > maxFound) maxFound = n.midi;
  }

  // Pad by at least 3 semitones and snap outer bounds to white keys for clean edges
  let minMidi = Math.max(MIN_PIANO_MIDI, minFound - 3);
  let maxMidi = Math.min(MAX_PIANO_MIDI, maxFound + 3);

  while (isBlackKey(minMidi) && minMidi > MIN_PIANO_MIDI) minMidi--;
  while (isBlackKey(maxMidi) && maxMidi < MAX_PIANO_MIDI) maxMidi++;

  // Ensure minimum readable span of at least 2 octaves (24 semitones)
  while (maxMidi - minMidi < 24) {
    if (minMidi > MIN_PIANO_MIDI) {
      minMidi--;
      while (isBlackKey(minMidi) && minMidi > MIN_PIANO_MIDI) minMidi--;
    }
    if (maxMidi - minMidi < 24 && maxMidi < MAX_PIANO_MIDI) {
      maxMidi++;
      while (isBlackKey(maxMidi) && maxMidi < MAX_PIANO_MIDI) maxMidi++;
    }
    if (minMidi === MIN_PIANO_MIDI && maxMidi === MAX_PIANO_MIDI) break;
  }

  return { minMidi, maxMidi };
}

/**
 * Builds deterministic piano key geometry for both the 2D canvas waterfall and HTML virtual keyboard.
 */
export function buildKeyboardLayout(minMidi: number, maxMidi: number): KeyboardRange {
  const keys: PianoKeyLayout[] = [];
  let whiteCount = 0;

  // First pass: assign white keys
  const whiteIndexByMidi = new Map<number, number>();
  for (let m = minMidi; m <= maxMidi; m++) {
    if (!isBlackKey(m)) {
      whiteIndexByMidi.set(m, whiteCount);
      whiteCount++;
    }
  }

  // Black key offset adjustments relative to preceding white key (authentic piano proportions)
  const blackOffsetFromPrevWhite = (midi: number): number => {
    const mod = ((midi % 12) + 12) % 12;
    switch (mod) {
      case 1: // Do#
        return 0.65;
      case 3: // Ré#
        return 0.72;
      case 6: // Fa#
        return 0.63;
      case 8: // Sol#
        return 0.69;
      case 10: // La#
        return 0.74;
      default:
        return 0.68;
    }
  };

  for (let m = minMidi; m <= maxMidi; m++) {
    const black = isBlackKey(m);
    const label = midiToSolfege(m, { includeOctave: true });
    const shortLabel = midiToSolfege(m, { includeOctave: false });
    const isC = ((m % 12) + 12) % 12 === 0;

    if (!black) {
      const idx = whiteIndexByMidi.get(m) ?? 0;
      keys.push({
        midi: m,
        isBlack: false,
        label,
        shortLabel,
        isC,
        xWhiteUnits: idx,
        widthUnits: 1.0,
      });
    } else {
      const prevWhiteIdx = whiteIndexByMidi.get(m - 1);
      const xWhiteUnits =
        prevWhiteIdx !== undefined
          ? prevWhiteIdx + blackOffsetFromPrevWhite(m) - 0.31
          : 0;
      keys.push({
        midi: m,
        isBlack: true,
        label,
        shortLabel,
        isC: false,
        xWhiteUnits,
        widthUnits: 0.62,
      });
    }
  }

  return {
    minMidi,
    maxMidi,
    totalWhiteKeys: Math.max(1, whiteCount),
    keys,
  };
}

/**
 * Maps MIDI note to Treble/Bass staff diatonic step relative to Do4 (MIDI 60 = step 0).
 * C4=0, D4=1, E4=2, F4=3, G4=4, A4=5, B4=6, C5=7 ...
 */
const DIATONIC_STEP_IN_OCTAVE = [0, 0, 1, 1, 2, 3, 3, 4, 4, 5, 5, 6];
const CHROMATIC_IS_SHARP = [false, true, false, true, false, false, true, false, true, false, true, false];

export function midiToDiatonicStep(midi: number): { stepFromC4: number; isSharp: boolean } {
  const octave = Math.floor(midi / 12) - 1;
  const mod = ((midi % 12) + 12) % 12;
  const stepFromC4 = (octave - 4) * 7 + DIATONIC_STEP_IN_OCTAVE[mod];
  return {
    stepFromC4,
    isSharp: CHROMATIC_IS_SHARP[mod],
  };
}
