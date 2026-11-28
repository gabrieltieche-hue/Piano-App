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

export function staffOffsetToMidi(offsetFromTopLine: number, clef: 'treble' | 'bass'): number {
  const rounded = Math.round(offsetFromTopLine);
  if (clef === 'treble') {
    const idx = 10 - rounded;
    const clampedIdx = Math.max(0, Math.min(TREBLE_DIATONIC_MIDI.length - 1, idx));
    return TREBLE_DIATONIC_MIDI[clampedIdx];
  } else {
    const idx = 10 - rounded;
    const clampedIdx = Math.max(0, Math.min(BASS_DIATONIC_MIDI.length - 1, idx));
    return BASS_DIATONIC_MIDI[clampedIdx];
  }
}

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
 * Estimates small page tilt (-6° to +6°) by maximizing horizontal staff line projection peak energy
 * and rotates the binary mask back upright when |angle| >= 0.4°.
 */
function deskewBinary(
  binary: Uint8Array,
  width: number,
  height: number
): Uint8Array {
  // Downsample points for fast angle search on tablets
  const stepX = Math.max(2, Math.floor(width / 220));
  const stepY = Math.max(2, Math.floor(height / 220));
  const cx = width * 0.5;
  const cy = height * 0.5;

  let bestAngleDeg = 0;
  let bestScore = -1;

  for (let deg = -6; deg <= 6; deg += 0.5) {
    const rad = (deg * Math.PI) / 180;
    const sinA = Math.sin(rad);
    const cosA = Math.cos(rad);
    const hist = new Float32Array(height);

    for (let y = 0; y < height; y += stepY) {
      const dy = y - cy;
      const rowOff = y * width;
      for (let x = 0; x < width; x += stepX) {
        if (binary[rowOff + x] === 1) {
          const yr = Math.round(-(x - cx) * sinA + dy * cosA + cy);
          if (yr >= 0 && yr < height) {
            hist[yr] += 1;
          }
        }
      }
    }

    // Score sharpness of horizontal projection peaks
    let score = 0;
    for (let i = 0; i < height; i++) {
      score += hist[i] * hist[i];
    }
    if (score > bestScore) {
      bestScore = score;
      bestAngleDeg = deg;
    }
  }

  if (Math.abs(bestAngleDeg) < 0.4) {
    return binary;
  }

  // Inverse rotate binary image by bestAngleDeg
  const rad = (bestAngleDeg * Math.PI) / 180;
  const cosA = Math.cos(rad);
  const sinA = Math.sin(rad);
  const out = new Uint8Array(width * height);

  for (let y = 0; y < height; y++) {
    const dy = y - cy;
    const dstOff = y * width;
    for (let x = 0; x < width; x++) {
      const dx = x - cx;
      const sx = Math.round(dx * cosA - dy * sinA + cx);
      const sy = Math.round(dx * sinA + dy * cosA + cy);
      if (sx >= 0 && sx < width && sy >= 0 && sy < height) {
        out[dstOff + x] = binary[sy * width + sx];
      }
    }
  }

  return out;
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

  const linePeakIndices: number[] = [];
  let y = 1;
  while (y < height - 1) {
    if (rowCounts[y] >= 0.30 && rowCounts[y] >= rowCounts[y - 1] && rowCounts[y] >= rowCounts[y + 1]) {
      let sumY = y;
      let countY = 1;
      let ny = y + 1;
      while (ny < height && rowCounts[ny] >= 0.26) {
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

    if (avgSpacing >= 3 && avgSpacing <= 48 && maxDev <= Math.max(3, avgSpacing * 0.42)) {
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
 * Extracts BOTH solid noteheads (noires/croches) AND hollow noteheads (blanches/rondes)
 * along detected staves, rejecting narrow barlines/stems and clef margins.
 */
function detectNotesInStaff(
  binary: Uint8Array,
  width: number,
  height: number,
  staff: DetectedStaff,
  systemOffsetSec: number,
  bpm: number,
  beatsPerSystem: number
): NoteEvent[] {
  const spacing = staff.lineSpacing;
  const searchTop = Math.max(0, Math.round(staff.topY - spacing * 2.5));
  const searchBottom = Math.min(height - 1, Math.round(staff.bottomY + spacing * 2.5));
  const minX = Math.round(width * 0.09); // Skip clef / key sig / time sig margin
  const maxX = Math.round(width * 0.96);

  const radiusY = Math.max(2, Math.round(spacing * 0.42));
  const radiusX = Math.max(2, Math.round(spacing * 0.56));
  const innerRY = Math.max(1, Math.floor(radiusY * 0.45));
  const innerRX = Math.max(1, Math.floor(radiusX * 0.45));

  const candidates: { x: number; y: number; score: number; isHollow: boolean }[] = [];
  const stepX = Math.max(2, Math.round(spacing * 0.35));
  const stepY = Math.max(1, Math.round(spacing * 0.25));

  for (let x = minX; x < maxX; x += stepX) {
    for (let y = searchTop; y <= searchBottom; y += stepY) {
      let outerInk = 0;
      let outerTotal = 0;
      let ringInk = 0;
      let ringTotal = 0;
      let innerInk = 0;
      let innerTotal = 0;

      for (let dy = -radiusY; dy <= radiusY; dy++) {
        const py = y + dy;
        if (py < 0 || py >= height) continue;
        const row = py * width;
        const inInnerY = Math.abs(dy) <= innerRY;
        for (let dx = -radiusX; dx <= radiusX; dx++) {
          const px = x + dx;
          if (px < 0 || px >= width) continue;
          const ink = binary[row + px];
          outerTotal++;
          outerInk += ink;
          if (inInnerY && Math.abs(dx) <= innerRX) {
            innerTotal++;
            innerInk += ink;
          } else {
            ringTotal++;
            ringInk += ink;
          }
        }
      }

      const outerDensity = outerInk / Math.max(1, outerTotal);
      const ringDensity = ringInk / Math.max(1, ringTotal);
      const innerDensity = innerInk / Math.max(1, innerTotal);

      // 1. Solid notehead (filled noir blob)
      if (outerDensity >= 0.46) {
        candidates.push({ x, y, score: outerDensity, isHollow: false });
      }
      // 2. Hollow notehead (blanche / ronde: dark oval ring around lighter center)
      else if (ringDensity >= 0.44 && innerDensity <= 0.34 && outerDensity >= 0.28) {
        candidates.push({ x, y, score: ringDensity * 0.92, isHollow: true });
      }
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  const kept: { x: number; y: number; isHollow: boolean }[] = [];
  const minDistX = Math.max(4, spacing * 1.15);
  const minDistY = Math.max(3, spacing * 0.6);

  for (const c of candidates) {
    const overlaps = kept.some(
      (k) => Math.abs(k.x - c.x) < minDistX && Math.abs(k.y - c.y) < minDistY
    );
    if (!overlaps) {
      kept.push({ x: c.x, y: c.y, isHollow: c.isHollow });
    }
  }

  kept.sort((a, b) => a.x - b.x || a.y - b.y);

  const quarterSec = 60 / Math.max(30, bpm);
  const spanX = Math.max(1, maxX - minX);
  const hand: Hand = staff.clef === 'treble' ? 'right' : 'left';

  return kept.map((pt, idx) => {
    const offsetSteps = (pt.y - staff.topY) / (spacing * 0.5);
    const midi = staffOffsetToMidi(offsetSteps, staff.clef);
    const relX = (pt.x - minX) / spanX;
    const rawBeats = relX * beatsPerSystem;
    const quantizedBeats = Math.round(rawBeats * 2) / 2;
    const time = systemOffsetSec + quantizedBeats * quarterSec;

    return {
      id: `omr-${staff.clef}-${idx}-${midi}`,
      midi,
      time,
      duration: pt.isHollow ? quarterSec * 1.9 : quarterSec * 0.9,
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
 * Runs 100% local OMR across one or more rendered score pages (PDF or Photo),
 * with automatic page deskewing and solid + hollow notehead recognition.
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
  const beatsPerMeasureQuarter = timeSignature[0] * (4 / timeSignature[1]);
  const beatsPerSystem = beatsPerMeasureQuarter * 4;
  const systemDuration = beatsPerSystem * quarterSec;

  const allNotes: NoteEvent[] = [];
  let totalStaves = 0;
  let systemTimeOffset = 0;

  for (const page of pages) {
    const { binary: rawBinary, width, height } = binarizeImage(page);
    const binary = deskewBinary(rawBinary, width, height);
    const staves = detectStavesFromBinary(binary, width, height);
    totalStaves += staves.length;

    for (let s = 0; s < staves.length; s += 2) {
      const treble = staves[s];
      treble.clef = 'treble';
      const bass = staves[s + 1];
      if (bass) bass.clef = 'bass';

      allNotes.push(
        ...detectNotesInStaff(binary, width, height, treble, systemTimeOffset, bpm, beatsPerSystem)
      );
      if (bass) {
        allNotes.push(
          ...detectNotesInStaff(binary, width, height, bass, systemTimeOffset, bpm, beatsPerSystem)
        );
      }

      systemTimeOffset += systemDuration;
    }
  }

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
