export type Hand = 'right' | 'left';
export type HandSelection = 'both' | 'right' | 'left';
export type PracticeMode = 'free' | 'listen' | 'wait' | 'rhythm';
export type InputMode = 'midi' | 'mic';
export type VisualIntensity = 'full' | 'subtle' | 'minimal';
export type SourceFormat = 'starter' | 'midi' | 'musicxml' | 'pdf' | 'image';

export interface NoteEvent {
  id: string;
  midi: number; // 21 (La0) .. 108 (Do8)
  time: number; // start time in seconds at 100% tempo
  duration: number; // duration in seconds at 100% tempo
  velocity: number; // 1..127
  hand: Hand;
  fingering?: number; // 1..5 ONLY when present in imported file
  measure: number; // 1-indexed measure number
  voice?: number;
}

export interface LivePlayedNote {
  id: string;
  midi: number;
  startRealMs: number;
  endRealMs: number | null; // null while key is still held
  hand: Hand;
  velocity: number;
}

export interface Piece {
  id: string;
  title: string;
  composer: string;
  sourceFormat: SourceFormat;
  createdAt: number;
  updatedAt: number;
  bpm: number;
  timeSignature: [number, number]; // e.g. [4, 4], [3, 4], [3, 8], [6, 8]
  totalMeasures: number;
  duration: number; // seconds at 100% tempo
  splitPoint: number; // MIDI note number (default 60 = Do4)
  hasFingerings: boolean;
  notes: NoteEvent[];
  // Persisted per-piece user practice preferences
  lastTempoPercent?: number;
  lastLoopStartMeasure?: number;
  lastLoopEndMeasure?: number;
  lastLoopEnabled?: boolean;
  lastHandSelection?: HandSelection;
}

export type RhythmJudgment = 'perfect' | 'good' | 'late' | 'wrong' | 'miss';

export interface NoteJudgmentRecord {
  noteId: string;
  measure: number;
  judgment: RhythmJudgment;
  deltaMs: number;
}

export interface SessionRecord {
  id: string;
  pieceId: string;
  date: number;
  mode: PracticeMode;
  handMode: HandSelection;
  tempoPercent: number;
  overallAccuracy: number; // 0..100
  pitchAccuracy: number; // 0..100
  rhythmAccuracy: number; // 0..100
  notesHit: number;
  notesTotal: number;
  measureErrors: Record<number, number>;
}

export interface PracticeSettings {
  inputMode: InputMode;
  rightHandColor: string;
  leftHandColor: string;
  keyboardZoomMode: '88' | 'auto';
  showNoteNamesOnBars: boolean;
  showNoteNamesOnKeys: boolean;
  showFingerings: boolean;
  showSheetMusic: boolean;
  visualIntensity: VisualIntensity;
  handMode: HandSelection;
  otherHandAccompaniment: boolean;
  otherHandVolume: number; // 0..1
  waitRequireHold: boolean;
  waitChordToleranceMs: number; // e.g. 120
  audioLatencyMs: number; // 0..200 ms Android speaker latency compensation
  metronomeEnabled: boolean;
  loopPauseSeconds: number; // 0..4
  fallSpeedMultiplier: number; // 0.5..2.5
  autoProgressEnabled: boolean;
  autoProgressStep: number; // default 5 (%)
}

export const DEFAULT_PRACTICE_SETTINGS: PracticeSettings = {
  inputMode: 'midi',
  rightHandColor: '#38BDF8', // Opal Cyan
  leftHandColor: '#F59E0B', // Warm Amber Gold
  keyboardZoomMode: '88',
  showNoteNamesOnBars: true,
  showNoteNamesOnKeys: true,
  showFingerings: true,
  showSheetMusic: false,
  visualIntensity: 'full',
  handMode: 'both',
  otherHandAccompaniment: false,
  otherHandVolume: 0.45,
  waitRequireHold: true,
  waitChordToleranceMs: 120,
  audioLatencyMs: 45,
  metronomeEnabled: false,
  loopPauseSeconds: 1,
  fallSpeedMultiplier: 1.0,
  autoProgressEnabled: false,
  autoProgressStep: 5,
};
