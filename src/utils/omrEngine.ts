import type { Hand, NoteEvent, Piece, SourceFormat } from '../types/music';
import { recomputePieceMeasures } from './practiceEngine';

export interface OmrPageImage {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

export interface DetectedStaff {
  lineYs: number[]; // 5 Y coordinates from top line to bottom line
  lineSpacing: number;
  topY: number;
  bottomY: number;
  clef: 'treble' | 'bass';
}

const TREBLE_DIATONIC_MIDI = [60, 62, 64, 65, 67, 69, 71, 72, 74, 76, 77, 79, 81, 83, 84]; // C4..C6
const BASS_DIATONIC_MIDI = [40, 41, 43, 45, 47, 48, 50, 52, 53, 55, 57, 59, 60]; // E2..C4

/**
 * Converts a diatonic staff offset relative to the top line of a 5-line staff to MIDI pitch.
 * offset = 0 -> top line (F5 in treble, A3 in bass).
 * offset = 8 -> bottom line (E4 in treble, G2 in bass).
 */
export function staffOffsetToMidi(offsetFromTopLine: number, clef: 'treble' | 'bass'): number {
  const rounded = Math.round(offsetFromTopLine);
  if (clef === 'treble') {
    // Top line is F5 (MIDI 77, index 10 in TREBLE_DIATONIC_MIDI)
    const idx = 10 - rounded;
    const clampedIdx = Math.max(0, Math.min(TREBLE_DIATONIC_MIDI.length - 1, idx));
    return TREBLE_DIATONIC_MIDI[clampedIdx];
  } else {
    // Top line is A3 (MIDI 57, index 10 in BASS_DIATONIC_MIDI)
    const idx = 10 - rounded;
    const clampedIdx = Math.max(0, Math.min(BASS_DIATONIC_MIDI.length - 1, idx));
    return BASS_DIATONIC_MIDI[clampedIdx];
  }
}

/**
 * Builds grayscale binary mask (1 = ink, 0 = paper) using adaptive row brightness threshold.
 */
function binarizeImage(page: OmrPageImage): { binary: Uint8Array; width: number; height: number } {
  const { width, height, data } = page;
  const gray = new Uint8Array(width * height);
  let sum = 0;

  for (let i = 0; i < width * height; i++) {
    const p = i * 4;
    const lum = Math.round(0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2]);
    gray[i] = lum;
    sum += lum;
  }

  const mean = sum / Math.max(1, width * height);
  const threshold = Math.min(205, Math.max(70, mean * 0.72));
  const binary = new Uint8Array(width * height);

  for (let i = 0; i < gray.length; i++) {
    binary[i] = gray[i] < threshold ? 1 : 0;
  }

  return { binary, width, height };
}

/**
 * Detects 5-line musical staves via horizontal ink projection profile.
 */
export function detectStavesFromBinary(
  binary: Uint8Array,
  width: number,
  height: number
): DetectedStaff[] {
  const rowCounts = new Float32Array(height);
  for (let y = 0; y < height; y++) {
    let count = 0;
    const rowOffset = y * width;
    for (let x = 0; x < width; x++) {
      count += binary[rowOffset + x];
    }
    rowCounts[y] = count / Math.max(1, width);
  }

  // Staff lines typically span >= 35% of the page width
  const linePeakIndices: number[] = [];
  let y = 1;
  while (y < height - 1) {
    if (rowCounts[y] >= 0.34 && rowCounts[y] >= rowCounts[y - 1] && rowCounts[y] >= rowCounts[y + 1]) {
      // Cluster adjacent thick line pixels into one center Y
      let sumY = y;
      let countY = 1;
      let ny = y + 1;
      while (ny < height && rowCounts[ny] >= 0.30) {
        sumY += ny;
        countY++;
        ny++;
      }
      linePeakIndices.push(Math.round(sumY / countY));
      y = ny + 1;
    } else {
      y++;
    }
  }

  // Group consecutive groups of 5 evenly-spaced lines
  const staves: DetectedStaff[] = [];
  let i = 0;
  while (i + 4 < linePeakIndices.length) {
    const candidate = linePeakIndices.slice(i, i + 5);
    const diffs = [
      candidate[1] - candidate[0],
      candidate[2] - candidate[1],
      candidate[3] - candidate[2],
      candidate[4] - candidate[3],
    ];
    const avgSpacing = diffs.reduce((a, b) => a + b, 0) / 4;
    const maxDev = Math.max(...diffs.map((d) => Math.abs(d - avgSpacing)));

    if (avgSpacing >= 3 && avgSpacing <= 48 && maxDev <= Math.max(3, avgSpacing * 0.4)) {
      staves.push({
        lineYs: candidate,
        lineSpacing: avgSpacing,
        topY: candidate[0],
        bottomY: candidate[4],
        clef: staves.length % 2 === 0 ? 'treble' : 'bass',
      });
      i += 5;
    } else {
      i += 1;
    }
  }

  return staves;
}

/**
 * Extracts notehead blobs along detected staves and maps them to NoteEvents.
 */
function detectNotesInStaff(
  binary: Uint8Array,
  width: number,
  height: number,
  staff: DetectedStaff,
  systemOffsetSec: number,
  bpm: number
): NoteEvent[] {
  const spacing = staff.lineSpacing;
  const searchTop = Math.max(0, Math.round(staff.topY - spacing * 2.5));
  const searchBottom = Math.min(height - 1, Math.round(staff.bottomY + spacing * 2.5));
  const minX = Math.round(width * 0.08); // Skip clef / key sig margin
  const maxX = Math.round(width * 0.96);

  const radiusY = Math.max(2, Math.round(spacing * 0.42));
  const radiusX = Math.max(2, Math.round(spacing * 0.55));

  // Scan columns for dark notehead clusters (avoiding thin staff lines alone)
  const candidates: { x: number; y: number; score: number }[] = [];
  const stepX = Math.max(2, Math.round(spacing * 0.35));
  const stepY = Math.max(1, Math.round(spacing * 0.25));

  for (let x = minX; x < maxX; x += stepX) {
    for (let y = searchTop; y <= searchBottom; y += stepY) {
      // Skip if right on a thin horizontal line with no vertical body
      let inkCount = 0;
      let total = 0;
      for (let dy = -radiusY; dy <= radiusY; dy++) {
        const py = y + dy;
        if (py < 0 || py >= height) continue;
        const row = py * width;
        for (let dx = -radiusX; dx <= radiusX; dx++) {
          const px = x + dx;
          if (px < 0 || px >= width) continue;
          total++;
          if (binary[row + px] === 1) inkCount++;
        }
      }
      const density = inkCount / Math.max(1, total);
      // Noteheads have high compact density (0.48..0.95) whereas an empty staff line is ~0.18..0.28
      if (density >= 0.46) {
        candidates.push({ x, y, score: density });
      }
    }
  }

  // Non-maximum suppression: merge candidates closer than ~0.85 * spacing
  candidates.sort((a, b) => b.score - a.score);
  const kept: { x: number; y: number }[] = [];
  const minDistX = Math.max(4, spacing * 1.15);
  const minDistY = Math.max(3, spacing * 0.6);

  for (const c of candidates) {
    const overlaps = kept.some(
      (k) => Math.abs(k.x - c.x) < minDistX && Math.abs(k.y - c.y) < minDistY
    );
    if (!overlaps) {
      kept.push({ x: c.x, y: c.y });
    }
  }

  kept.sort((a, b) => a.x - b.x || a.y - b.y);

  const quarterSec = 60 / Math.max(30, bpm);
  const systemDurationSec = 16 * quarterSec; // ~4 measures per system row
  const spanX = Math.max(1, maxX - minX);
  const hand: Hand = staff.clef === 'treble' ? 'right' : 'left';

  return kept.map((pt, idx) => {
    const offsetSteps = (pt.y - staff.topY) / (spacing * 0.5);
    const midi = staffOffsetToMidi(offsetSteps, staff.clef);
    const relX = (pt.x - minX) / spanX;
    // Quantize to eighth-note grid
    const rawBeats = relX * 16;
    const quantizedBeats = Math.round(rawBeats * 2) / 2;
    const time = systemOffsetSec + quantizedBeats * quarterSec;

    return {
      id: `omr-${staff.clef}-${idx}-${midi}`,
      midi,
      time,
      duration: quarterSec * 0.9,
      velocity: 85,
      hand,
      measure: 1,
    };
  });
}

export interface OmrAnalysisResult {
  piece: Piece;
  stavesDetected: number;
  notesDetected: number;
}

/**
 * Runs 100% local OMR across one or more rendered score pages (PDF or Photo).
 */
export function analyzeScoreImagesLocally(
  pages: OmrPageImage[],
  options: {
    title: string;
    sourceFormat: SourceFormat;
    bpm?: number;
    timeSignature?: [number, number];
    splitPoint?: number;
  }
): OmrAnalysisResult {
  const bpm = options.bpm ?? 92;
  const timeSignature: [number, number] = options.timeSignature ?? [4, 4];
  const splitPoint = options.splitPoint ?? 60;
  const quarterSec = 60 / bpm;
  const systemDuration = 16 * quarterSec;

  const allNotes: NoteEvent[] = [];
  let totalStaves = 0;
  let systemTimeOffset = 0;

  for (const page of pages) {
    const { binary, width, height } = binarizeImage(page);
    const staves = detectStavesFromBinary(binary, width, height);
    totalStaves += staves.length;

    // Pair staves into Grand Staff systems (Treble + Bass)
    for (let s = 0; s < staves.length; s += 2) {
      const treble = staves[s];
      treble.clef = 'treble';
      const bass = staves[s + 1];
      if (bass) bass.clef = 'bass';

      allNotes.push(...detectNotesInStaff(binary, width, height, treble, systemTimeOffset, bpm));
      if (bass) {
        allNotes.push(...detectNotesInStaff(binary, width, height, bass, systemTimeOffset, bpm));
      }

      systemTimeOffset += systemDuration;
    }
  }

  // Deduplicate simultaneous identical pitches caused by stems
  const deduped: NoteEvent[] = [];
  for (const n of allNotes) {
    const dup = deduped.some(
      (d) => d.midi === n.midi && Math.abs(d.time - n.time) < 0.08 && d.hand === n.hand
    );
    if (!dup) deduped.push(n);
  }

  const computed = recomputePieceMeasures(deduped, bpm, timeSignature);
  const now = Date.now();

  const piece: Piece = {
    id: `piece-${now}-${Math.random().toString(36).slice(2, 7)}`,
    title: options.title,
    composer: options.sourceFormat === 'pdf' ? 'Import PDF local' : 'Import Photo local',
    sourceFormat: options.sourceFormat,
    createdAt: now,
    updatedAt: now,
    bpm,
    timeSignature,
    totalMeasures: computed.totalMeasures,
    duration: computed.duration,
    splitPoint,
    hasFingerings: false,
    notes: computed.notes,
  };

  return {
    piece,
    stavesDetected: totalStaves,
    notesDetected: computed.notes.length,
  };
}
