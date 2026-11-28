import type { Hand, NoteEvent, Piece, SourceFormat } from '../types/music';
import { recomputePieceMeasures } from './practiceEngine';

export interface OmrPageImage {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

export interface DetectedStaff {
  lineYs: number[]; // 5 Y coordinates from top line to bottom line
  lineThickness: number;
  lineSpacing: number;
  topY: number;
  bottomY: number;
  clef: 'treble' | 'bass';
}

const MAJOR_DIATONIC_OFFSETS = [0, 2, 4, 5, 7, 9, 11] as const; // C D E F G A B
const SHARP_ORDER_PCS = [5, 0, 7, 2, 9, 4, 11]; // Fa, Do, Sol, Ré, La, Mi, Si
const FLAT_ORDER_PCS = [11, 4, 9, 2, 7, 0, 5]; // Si, Mi, La, Ré, Sol, Do, Fa

/**
 * Full diatonic pitch mapping with generous ledger lines above & below Treble and Bass staves.
 * `offsetFromTopLine` is measured in half-spaces downward (0 = top line, 8 = bottom line).
 * Treble top line = F5 (step 10 above C4=0); Bass top line = A3 (step -2 relative to C4=0).
 */
export function staffOffsetToMidi(
  offsetFromTopLine: number,
  clef: 'treble' | 'bass',
  keySigAlterations?: Map<number, number>,
  localAccidental: -1 | 0 | 1 = 0
): number {
  const halfStepsDown = Math.round(offsetFromTopLine);
  const topLineStepFromC4 = clef === 'treble' ? 10 : -2;
  const diatonicStep = topLineStepFromC4 - halfStepsDown;

  const octaveOffset = Math.floor(diatonicStep / 7);
  const stepInOct = ((diatonicStep % 7) + 7) % 7;
  const baseMidi = 60 + octaveOffset * 12 + MAJOR_DIATONIC_OFFSETS[stepInOct];
  const naturalPc = ((baseMidi % 12) + 12) % 12;

  const alt =
    localAccidental !== 0
      ? localAccidental
      : keySigAlterations?.get(naturalPc) ?? 0;

  return Math.max(21, Math.min(108, baseMidi + alt));
}

/**
 * Integral-image adaptive Bradley thresholding.
 * Handles both crisp high-res MuseScore/IMSLP PDFs and unevenly lit tablet camera photos.
 */
function binarizeImage(page: OmrPageImage): {
  binary: Uint8Array;
  width: number;
  height: number;
} {
  const { width, height, data } = page;
  const total = width * height;
  const gray = new Uint8Array(total);
  const integral = new Float64Array(total);

  for (let y = 0; y < height; y++) {
    let rowSum = 0;
    const rowOff = y * width;
    for (let x = 0; x < width; x++) {
      const idx = rowOff + x;
      const p = idx * 4;
      const lum = Math.round(
        0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2]
      );
      gray[idx] = lum;
      rowSum += lum;
      integral[idx] = rowSum + (y > 0 ? integral[idx - width] : 0);
    }
  }

  const radius = Math.max(8, Math.min(28, Math.round(width / 42)));
  const binary = new Uint8Array(total);

  for (let y = 0; y < height; y++) {
    const y1 = Math.max(0, y - radius);
    const y2 = Math.min(height - 1, y + radius);
    const rowOff = y * width;
    for (let x = 0; x < width; x++) {
      const x1 = Math.max(0, x - radius);
      const x2 = Math.min(width - 1, x + radius);
      const area = (x2 - x1 + 1) * (y2 - y1 + 1);

      const sum =
        integral[y2 * width + x2] -
        (x1 > 0 ? integral[y2 * width + (x1 - 1)] : 0) -
        (y1 > 0 ? integral[(y1 - 1) * width + x2] : 0) +
        (x1 > 0 && y1 > 0 ? integral[(y1 - 1) * width + (x1 - 1)] : 0);

      const localMean = sum / area;
      const lum = gray[rowOff + x];
      // Require BOTH local darkness contrast AND absolute ink darkness below light paper
      binary[rowOff + x] = lum < localMean * 0.83 && lum < 218 ? 1 : 0;
    }
  }

  return { binary, width, height };
}

/**
 * Estimates small tilt (-5° to +5°) and rotates binary back upright if tilted >= 0.4°.
 */
function deskewBinary(
  binary: Uint8Array,
  width: number,
  height: number
): Uint8Array {
  const stepX = Math.max(2, Math.floor(width / 220));
  const stepY = Math.max(2, Math.floor(height / 220));
  const cx = width * 0.5;
  const cy = height * 0.5;

  let bestAngleDeg = 0;
  let bestScore = -1;

  for (let deg = -5; deg <= 5; deg += 0.5) {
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
 * Detects 5-line musical staves via horizontal ink projection + horizontal span validation
 * (rejecting short text blocks / title lines).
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

  const lineCandidates: { y: number; thickness: number }[] = [];
  let y = 1;
  while (y < height - 1) {
    if (rowCounts[y] >= 0.30 && rowCounts[y] >= rowCounts[y - 1] && rowCounts[y] >= rowCounts[y + 1]) {
      let sumY = y;
      let countY = 1;
      let ny = y + 1;
      while (ny < height && rowCounts[ny] >= 0.25) {
        sumY += ny;
        countY++;
        ny++;
      }
      const centerY = Math.round(sumY / countY);

      // Validate longest horizontal segment (real staff lines span a continuous wide width)
      let maxRun = 0;
      let curRun = 0;
      const off = centerY * width;
      for (let x = 0; x < width; x++) {
        if (binary[off + x] === 1) {
          curRun++;
          if (curRun > maxRun) maxRun = curRun;
        } else {
          curRun = 0;
        }
      }

      if (maxRun >= width * 0.22 || rowCounts[centerY] >= 0.45) {
        lineCandidates.push({ y: centerY, thickness: Math.max(1, countY) });
      }
      y = ny + 1;
    } else {
      y++;
    }
  }

  const staves: DetectedStaff[] = [];
  let i = 0;
  while (i + 4 < lineCandidates.length) {
    const slice = lineCandidates.slice(i, i + 5);
    const ys = slice.map((s) => s.y);
    const diffs = [ys[1] - ys[0], ys[2] - ys[1], ys[3] - ys[2], ys[4] - ys[3]];
    const avgSpacing = diffs.reduce((a, b) => a + b, 0) / 4;
    const maxDev = Math.max(...diffs.map((d) => Math.abs(d - avgSpacing)));
    const avgThick = slice.reduce((a, s) => a + s.thickness, 0) / 5;

    if (avgSpacing >= 3 && avgSpacing <= 52 && maxDev <= Math.max(3, avgSpacing * 0.36)) {
      staves.push({
        lineYs: ys,
        lineThickness: avgThick,
        lineSpacing: avgSpacing,
        topY: ys[0],
        bottomY: ys[4],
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
 * Surgically erases ONLY horizontal staff-line pixels where vertical ink thickness
 * matches the thin staff line, leaving all noteheads, stems, beams, barlines & accidentals intact!
 */
function removeStaffLinesFromBinary(
  binary: Uint8Array,
  width: number,
  height: number,
  staves: DetectedStaff[]
): Uint8Array {
  const cleaned = new Uint8Array(binary);

  for (const staff of staves) {
    const maxLineSpan = Math.max(2, Math.round(staff.lineThickness + 1.5));
    const searchHalf = Math.max(2, Math.ceil(staff.lineThickness * 0.8 + 1));

    for (const ly of staff.lineYs) {
      for (let x = 0; x < width; x++) {
        // Check vertical ink run crossing this staff line at column x
        let topRun = ly;
        while (topRun > 0 && topRun >= ly - searchHalf - 3 && binary[(topRun - 1) * width + x] === 1) {
          topRun--;
        }
        let botRun = ly;
        while (botRun < height - 1 && botRun <= ly + searchHalf + 3 && binary[(botRun + 1) * width + x] === 1) {
          botRun++;
        }
        const runLen = botRun - topRun + 1;
        if (runLen <= maxLineSpan) {
          for (let ry = topRun; ry <= botRun; ry++) {
            cleaned[ry * width + x] = 0;
          }
        }
      }
    }
  }

  return cleaned;
}

/**
 * Finds thin vertical barlines spanning a staff cleanly on the staffless binary image.
 */
function detectBarlinesInStaff(
  staffless: Uint8Array,
  width: number,
  staff: DetectedStaff
): number[] {
  const top = Math.max(0, staff.topY);
  const bot = staff.bottomY;
  const span = Math.max(1, bot - top + 1);
  const radCheck = Math.max(3, Math.round(staff.lineSpacing * 0.45));

  const barXs: number[] = [];
  let x = 0;
  while (x < width) {
    let ink = 0;
    let thinRows = 0;
    for (let y = top; y <= bot; y++) {
      if (staffless[y * width + x] === 1) {
        ink++;
        // Check horizontal thickness at this row so a stem touching a notehead isn't flagged
        const leftBlob = x - radCheck >= 0 ? staffless[y * width + (x - radCheck)] : 0;
        const rightBlob = x + radCheck < width ? staffless[y * width + (x + radCheck)] : 0;
        if (leftBlob === 0 || rightBlob === 0) thinRows++;
      }
    }
    const touchesTop = staffless[top * width + x] === 1 || staffless[(top + 1) * width + x] === 1;
    const touchesBot = staffless[bot * width + x] === 1 || staffless[Math.max(0, bot - 1) * width + x] === 1;

    if (ink / span >= 0.90 && touchesTop && touchesBot && thinRows / span >= 0.72) {
      let endX = x + 1;
      while (endX < width && endX - x <= Math.max(6, staff.lineSpacing * 0.7)) {
        let colInk = 0;
        for (let y = top; y <= bot; y++) colInk += staffless[y * width + endX];
        if (colInk / span < 0.72) break;
        endX++;
      }
      const runWidth = endX - x;
      if (runWidth <= Math.max(5, staff.lineSpacing * 0.55)) {
        barXs.push(Math.round((x + endX - 1) / 2));
      }
      x = endX + Math.max(4, Math.round(staff.lineSpacing * 1.2));
    } else {
      x++;
    }
  }

  return barXs;
}

/**
 * Groups consecutive staves into Piano Grand Systems [treble, bass] only when genuinely paired
 * by proximity and shared vertical barlines.
 */
function groupGrandStaves(
  staffless: Uint8Array,
  width: number,
  staves: DetectedStaff[]
): { treble: DetectedStaff; bass: DetectedStaff | null }[] {
  const systems: { treble: DetectedStaff; bass: DetectedStaff | null }[] = [];
  let i = 0;

  while (i < staves.length) {
    const s1 = staves[i];
    const s2 = staves[i + 1];

    if (s2) {
      const gap = s2.topY - s1.bottomY;
      const spacingRatio =
        Math.max(s1.lineSpacing, s2.lineSpacing) /
        Math.max(1, Math.min(s1.lineSpacing, s2.lineSpacing));

      // Check if vertical ink connects s1.bottomY to s2.topY (shared piano barline/brace)
      let connectedBars = 0;
      if (gap > 0 && gap <= s1.lineSpacing * 9 && spacingRatio < 1.35) {
        for (let x = Math.round(width * 0.04); x < Math.round(width * 0.96); x += 2) {
          let ink = 0;
          for (let y = s1.bottomY; y <= s2.topY; y++) {
            ink += staffless[y * width + x];
          }
          if (ink / Math.max(1, gap) >= 0.78) {
            connectedBars++;
            x += 10;
          }
        }
      }

      const isPairedPianoSystem =
        (gap > 0 && gap <= s1.lineSpacing * 5.2 && spacingRatio < 1.35) ||
        connectedBars >= 1;

      if (isPairedPianoSystem) {
        s1.clef = 'treble';
        s2.clef = 'bass';
        systems.push({ treble: s1, bass: s2 });
        i += 2;
        continue;
      }
    }

    s1.clef = 'treble';
    systems.push({ treble: s1, bass: null });
    i += 1;
  }

  return systems;
}

/**
 * Builds a stem suppression mask marking tall thin vertical strokes so stems & barlines
 * do not trigger phantom noteheads.
 */
function buildStemMask(
  staffless: Uint8Array,
  width: number,
  height: number,
  topY: number,
  bottomY: number,
  spacing: number
): Uint8Array {
  const mask = new Uint8Array(width * height);
  const minStemHeight = Math.max(8, Math.round(spacing * 1.9));
  const yStart = Math.max(0, topY);
  const yEnd = Math.min(height - 1, bottomY);

  for (let x = 0; x < width; x++) {
    let y = yStart;
    while (y <= yEnd) {
      if (staffless[y * width + x] === 1) {
        let endY = y;
        while (endY + 1 <= yEnd && staffless[(endY + 1) * width + x] === 1) {
          endY++;
        }
        const runH = endY - y + 1;
        if (runH >= minStemHeight) {
          // Verify column neighborhood is thin horizontally (a stem/barline, not a wide chord cluster)
          let wideRows = 0;
          const stepSample = Math.max(1, Math.floor(runH / 6));
          let sampled = 0;
          for (let sy = y; sy <= endY; sy += stepSample) {
            sampled++;
            const leftInk = x > 2 ? staffless[sy * width + x - 2] : 0;
            const rightInk = x + 2 < width ? staffless[sy * width + x + 2] : 0;
            if (leftInk === 1 && rightInk === 1) wideRows++;
          }
          if (wideRows <= sampled * 0.45) {
            for (let sy = y; sy <= endY; sy++) {
              mask[sy * width + x] = 1;
            }
          }
        }
        y = endY + 1;
      } else {
        y++;
      }
    }
  }
  return mask;
}

/**
 * Estimates key signature alterations (# or b) right after the clef zone.
 */
function detectKeySignature(
  staffless: Uint8Array,
  width: number,
  height: number,
  staff: DetectedStaff,
  clefStartX: number,
  contentStartX: number
): Map<number, number> {
  const map = new Map<number, number>();
  const zoneStart = Math.round(clefStartX + staff.lineSpacing * 2.8);
  const zoneEnd = Math.round(contentStartX - staff.lineSpacing * 1.5);
  if (zoneEnd - zoneStart < staff.lineSpacing * 1.2) return map;

  const yTop = Math.max(0, Math.round(staff.topY - staff.lineSpacing));
  const yBot = Math.min(height - 1, Math.round(staff.bottomY + staff.lineSpacing));

  // Count distinct glyph columns in the key signature region
  let glyphCols = 0;
  let inGlyph = false;
  let sharpScore = 0;
  let flatScore = 0;
  let xStartGlyph = 0;

  for (let x = zoneStart; x <= zoneEnd; x++) {
    let colInk = 0;
    for (let y = yTop; y <= yBot; y++) colInk += staffless[y * width + x];
    if (colInk >= 2) {
      if (!inGlyph) {
        inGlyph = true;
        xStartGlyph = x;
      }
    } else if (inGlyph) {
      inGlyph = false;
      const gw = x - xStartGlyph;
      if (gw >= Math.max(3, staff.lineSpacing * 0.45) && gw <= staff.lineSpacing * 1.8) {
        glyphCols++;
        // Sharps typically have 2 symmetric vertical legs; flats have 1 tall left leg + lower loop
        let leftMass = 0;
        let rightMass = 0;
        const midX = Math.floor((xStartGlyph + x) / 2);
        for (let y = yTop; y <= yBot; y++) {
          for (let gx = xStartGlyph; gx < midX; gx++) leftMass += staffless[y * width + gx];
          for (let gx = midX; gx < x; gx++) rightMass += staffless[y * width + gx];
        }
        if (Math.abs(leftMass - rightMass) <= (leftMass + rightMass) * 0.28) {
          sharpScore++;
        } else if (leftMass > rightMass * 1.25) {
          flatScore++;
        }
      }
    }
  }

  const count = Math.min(4, glyphCols);
  if (count === 0) return map;

  if (sharpScore >= flatScore) {
    for (let i = 0; i < count; i++) map.set(SHARP_ORDER_PCS[i], 1);
  } else {
    for (let i = 0; i < count; i++) map.set(FLAT_ORDER_PCS[i], -1);
  }
  return map;
}

/**
 * Checks immediately left of a notehead for a local sharp/flat accidental glyph.
 */
function detectLocalAccidental(
  staffless: Uint8Array,
  width: number,
  height: number,
  cx: number,
  cy: number,
  spacing: number
): -1 | 0 | 1 {
  const x0 = Math.max(0, Math.round(cx - spacing * 2.1));
  const x1 = Math.max(0, Math.round(cx - spacing * 0.72));
  const y0 = Math.max(0, Math.round(cy - spacing * 1.1));
  const y1 = Math.min(height - 1, Math.round(cy + spacing * 1.0));
  if (x1 - x0 < 3 || y1 - y0 < 4) return 0;

  let ink = 0;
  let upperLeft = 0;
  let lowerLeft = 0;
  let rightSide = 0;
  const midX = Math.floor((x0 + x1) / 2);
  const midY = Math.floor((y0 + y1) / 2);

  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const v = staffless[y * width + x];
      ink += v;
      if (x < midX) {
        if (y < midY) upperLeft += v;
        else lowerLeft += v;
      } else {
        rightSide += v;
      }
    }
  }

  const area = (x1 - x0 + 1) * (y1 - y0 + 1);
  const density = ink / Math.max(1, area);
  if (density < 0.14 || density > 0.62) return 0;

  // Flat: tall left ascender + heavier lower bowl
  if (upperLeft + lowerLeft > rightSide * 1.55 && lowerLeft >= upperLeft) {
    return -1;
  }
  // Sharp: balanced vertical legs on both halves
  if (Math.abs(upperLeft + lowerLeft - rightSide) <= ink * 0.30 && ink >= spacing * 2.2) {
    return 1;
  }
  return 0;
}

/**
 * Extracts elliptical solid & hollow noteheads from the staffless, stem-masked image,
 * verifies vertical clearance / adjacent stems, and maps timing per detected barline.
 */
function detectNotesInStaff(
  staffless: Uint8Array,
  width: number,
  height: number,
  staff: DetectedStaff,
  barlines: number[],
  systemOffsetSec: number,
  bpm: number,
  timeSignature: [number, number],
  bounds?: { minY?: number; maxY?: number }
): { notes: NoteEvent[]; measureCount: number } {
  const spacing = staff.lineSpacing;
  const searchTop = Math.max(
    bounds?.minY ?? 0,
    0,
    Math.round(staff.topY - spacing * 3.5)
  );
  const searchBottom = Math.min(
    bounds?.maxY ?? height - 1,
    height - 1,
    Math.round(staff.bottomY + spacing * 3.5)
  );

  const stemMask = buildStemMask(
    staffless,
    width,
    height,
    Math.max(0, searchTop - Math.round(spacing * 3)),
    Math.min(height - 1, searchBottom + Math.round(spacing * 3)),
    spacing
  );

  // Locate where real music content begins (skip clef + key sig + time sig cleanly)
  const firstInnerBar = barlines.find((bx) => bx > width * 0.14);
  const minMarginX = Math.round(width * 0.085);
  const contentStartX = firstInnerBar
    ? Math.max(minMarginX, Math.min(Math.round(width * 0.19), Math.round(firstInnerBar * 0.52)))
    : Math.round(width * 0.12);
  const maxX = Math.round(width * 0.96);

  const keySigAlterations = detectKeySignature(
    staffless,
    width,
    height,
    staff,
    Math.round(width * 0.03),
    contentStartX
  );

  const radiusY = Math.max(2, Math.round(spacing * 0.43));
  const radiusX = Math.max(2, Math.round(spacing * 0.56));
  const innerRY = Math.max(1, Math.floor(radiusY * 0.44));
  const innerRX = Math.max(1, Math.floor(radiusX * 0.44));

  const candidates: { x: number; y: number; score: number; isHollow: boolean }[] = [];
  const stepX = Math.max(1, Math.round(spacing * 0.28));
  const stepY = Math.max(1, Math.round(spacing * 0.22));

  for (let x = contentStartX; x < maxX; x += stepX) {
    // Skip columns right on detected vertical barlines
    if (barlines.some((bx) => Math.abs(bx - x) <= Math.max(2, spacing * 0.42))) {
      continue;
    }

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
        const normY = dy / radiusY;
        const inInnerY = Math.abs(dy) <= innerRY;

        for (let dx = -radiusX; dx <= radiusX; dx++) {
          const px = x + dx;
          if (px < 0 || px >= width) continue;
          const normX = dx / radiusX;
          if (normX * normX + normY * normY > 1.12) continue;

          const idx = row + px;
          // Exclude pure stem pixels from notehead mass so stems don't masquerade as notes!
          const ink = staffless[idx] === 1 && stemMask[idx] === 0 ? 1 : 0;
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

      if (outerTotal === 0) continue;
      const outerDensity = outerInk / outerTotal;
      const ringDensity = ringInk / Math.max(1, ringTotal);
      const innerDensity = innerInk / Math.max(1, innerTotal);

      const isSolid = outerDensity >= 0.48;
      const isHollow =
        !isSolid && ringDensity >= 0.42 && innerDensity <= 0.28 && outerDensity >= 0.25;
      if (!isSolid && !isHollow) continue;

      // Require genuine vertical oval extent (reject flat horizontal beams/ties that only cover middle rows)
      const capDy = Math.max(1, Math.floor(radiusY * 0.65));
      let topCapInk = 0;
      let botCapInk = 0;
      for (let dx = -Math.max(1, Math.floor(radiusX * 0.5)); dx <= Math.max(1, Math.floor(radiusX * 0.5)); dx++) {
        const px = x + dx;
        if (px < 0 || px >= width) continue;
        if (y - capDy >= 0) topCapInk += staffless[(y - capDy) * width + px];
        if (y + capDy < height) botCapInk += staffless[(y + capDy) * width + px];
      }
      if (topCapInk === 0 || botCapInk === 0) continue;

      // Reject wide horizontal beams/slurs/text if EITHER left or right flank continues horizontally
      const flankDist = Math.round(radiusX * 1.6);
      let leftFlankInk = 0;
      let rightFlankInk = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const fy = y + dy;
        if (fy < 0 || fy >= height) continue;
        if (x - flankDist >= 0) leftFlankInk += staffless[fy * width + (x - flankDist)];
        if (x + flankDist < width) rightFlankInk += staffless[fy * width + (x + flankDist)];
      }
      if (leftFlankInk >= 2 || rightFlankInk >= 2) {
        continue;
      }

      // Check vertical stem attachment near left or right edge of notehead
      let hasStem = false;
      const stemCheckX0 = Math.max(0, x - radiusX - 2);
      const stemCheckX1 = Math.min(width - 1, x + radiusX + 2);
      const stemCheckY0 = Math.max(0, y - Math.round(spacing * 2.2));
      const stemCheckY1 = Math.min(height - 1, y + Math.round(spacing * 2.2));
      for (let sy = stemCheckY0; sy <= stemCheckY1 && !hasStem; sy += 2) {
        for (let sx = stemCheckX0; sx <= stemCheckX1; sx++) {
          if (stemMask[sy * width + sx] === 1) {
            hasStem = true;
            break;
          }
        }
      }

      // Solid noteheads almost always carry a stem (unless synthetic test image has stemless dots)
      const baseScore = isSolid ? outerDensity : ringDensity * 0.94;
      const score = baseScore + (hasStem ? 0.18 : 0);
      candidates.push({ x, y, score, isHollow });
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  const kept: { x: number; y: number; isHollow: boolean }[] = [];
  const minDistX = Math.max(4, spacing * 1.05);
  const minDistY = Math.max(2, spacing * 0.36);

  for (const c of candidates) {
    const overlaps = kept.some(
      (k) => Math.abs(k.x - c.x) < minDistX && Math.abs(k.y - c.y) < minDistY
    );
    if (!overlaps) {
      kept.push({ x: c.x, y: c.y, isHollow: c.isHollow });
    }
  }

  kept.sort((a, b) => a.x - b.x || a.y - b.y);

  // Build real measure intervals from detected barlines
  const innerBars = barlines.filter(
    (bx) => bx > contentStartX + spacing * 2 && bx < maxX - spacing
  );
  const boundaries = [contentStartX, ...innerBars, maxX];
  const measureCount = Math.max(1, boundaries.length - 1);

  const quarterSec = 60 / Math.max(30, bpm);
  const beatsPerMeasureQuarter = timeSignature[0] * (4 / timeSignature[1]);
  const measureDurationSec = beatsPerMeasureQuarter * quarterSec;
  const hand: Hand = staff.clef === 'treble' ? 'right' : 'left';

  const notes: NoteEvent[] = kept.map((pt, idx) => {
    const offsetSteps = (pt.y - staff.topY) / (spacing * 0.5);
    const localAcc = detectLocalAccidental(
      staffless,
      width,
      height,
      pt.x,
      pt.y,
      spacing
    );
    const midi = staffOffsetToMidi(
      offsetSteps,
      staff.clef,
      keySigAlterations,
      localAcc
    );

    // Map note X cleanly into its actual barline-bounded measure!
    let mIdx = 0;
    for (let b = 0; b < boundaries.length - 1; b++) {
      if (pt.x >= boundaries[b] && pt.x <= boundaries[b + 1]) {
        mIdx = b;
        break;
      }
    }
    const mStart = boundaries[mIdx];
    const mSpan = Math.max(1, boundaries[mIdx + 1] - mStart);
    const relInMeasure = Math.max(0, Math.min(0.96, (pt.x - mStart) / mSpan));
    const quantizedQuarterBeats =
      Math.round(relInMeasure * beatsPerMeasureQuarter * 2) / 2;
    const time =
      systemOffsetSec + mIdx * measureDurationSec + quantizedQuarterBeats * quarterSec;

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

  return { notes, measureCount };
}

export interface OmrAnalysisResult {
  piece: Piece;
  stavesDetected: number;
  notesDetected: number;
}

function processSingleOmrPage(
  page: OmrPageImage,
  systemTimeOffsetRef: { value: number },
  bpm: number,
  timeSignature: [number, number]
): { notes: NoteEvent[]; stavesCount: number } {
  const quarterSec = 60 / bpm;
  const beatsPerMeasureQuarter = timeSignature[0] * (4 / timeSignature[1]);
  const measureDurationSec = beatsPerMeasureQuarter * quarterSec;

  const { binary: rawBinary, width, height } = binarizeImage(page);
  const binary = deskewBinary(rawBinary, width, height);
  const staves = detectStavesFromBinary(binary, width, height);
  if (staves.length === 0) {
    return { notes: [], stavesCount: 0 };
  }

  const staffless = removeStaffLinesFromBinary(binary, width, height, staves);
  const systems = groupGrandStaves(staffless, width, staves);
  const pageNotes: NoteEvent[] = [];

  for (const sys of systems) {
    const trebleBars = detectBarlinesInStaff(staffless, width, sys.treble);
    const bassBars = sys.bass
      ? detectBarlinesInStaff(staffless, width, sys.bass)
      : [];
    const mergedBars = Array.from(new Set([...trebleBars, ...bassBars])).sort(
      (a, b) => a - b
    );

    const midGrandY = sys.bass
      ? Math.round((sys.treble.bottomY + sys.bass.topY) / 2)
      : undefined;

    const trebleRes = detectNotesInStaff(
      staffless,
      width,
      height,
      sys.treble,
      mergedBars,
      systemTimeOffsetRef.value,
      bpm,
      timeSignature,
      midGrandY !== undefined ? { maxY: midGrandY } : undefined
    );
    pageNotes.push(...trebleRes.notes);

    let maxMeasuresInSystem = trebleRes.measureCount;
    if (sys.bass) {
      const bassRes = detectNotesInStaff(
        staffless,
        width,
        height,
        sys.bass,
        mergedBars,
        systemTimeOffsetRef.value,
        bpm,
        timeSignature,
        midGrandY !== undefined ? { minY: midGrandY + 1 } : undefined
      );
      pageNotes.push(...bassRes.notes);
      maxMeasuresInSystem = Math.max(maxMeasuresInSystem, bassRes.measureCount);
    }

    systemTimeOffsetRef.value += Math.max(1, maxMeasuresInSystem) * measureDurationSec;
  }

  return { notes: pageNotes, stavesCount: staves.length };
}

function finalizeOmrPiece(
  allNotes: NoteEvent[],
  totalStaves: number,
  options: {
    title: string;
    sourceFormat: SourceFormat;
    bpm: number;
    timeSignature: [number, number];
    splitPoint: number;
  }
): OmrAnalysisResult {
  const deduped: NoteEvent[] = [];
  for (const n of allNotes) {
    const dup = deduped.some(
      (d) => d.midi === n.midi && Math.abs(d.time - n.time) < 0.08 && d.hand === n.hand
    );
    if (!dup) deduped.push(n);
  }

  const computed = recomputePieceMeasures(deduped, options.bpm, options.timeSignature);
  const now = Date.now();

  const piece: Piece = {
    id: `piece-${now}-${Math.random().toString(36).slice(2, 7)}`,
    title: options.title,
    composer: options.sourceFormat === 'pdf' ? 'Import PDF local' : 'Import Photo local',
    sourceFormat: options.sourceFormat,
    createdAt: now,
    updatedAt: now,
    bpm: options.bpm,
    timeSignature: options.timeSignature,
    totalMeasures: computed.totalMeasures,
    duration: computed.duration,
    splitPoint: options.splitPoint,
    hasFingerings: false,
    notes: computed.notes,
  };

  return {
    piece,
    stavesDetected: totalStaves,
    notesDetected: computed.notes.length,
  };
}

/**
 * Runs 100% local multi-stage OMR across rendered score pages (PDF or Photo):
 * Adaptive Bradley binarization -> Deskew -> 5-line Staff Detection ->
 * Surgical Staff-Line Erasure -> Grand-Staff System Grouping ->
 * Vertical Barline Measure Segmentation -> Stem-Rejected Notehead & Accidental Recognition.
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

  const allNotes: NoteEvent[] = [];
  let totalStaves = 0;
  const systemTimeOffsetRef = { value: 0 };

  for (const page of pages) {
    const res = processSingleOmrPage(page, systemTimeOffsetRef, bpm, timeSignature);
    totalStaves += res.stavesCount;
    allNotes.push(...res.notes);
  }

  return finalizeOmrPiece(allNotes, totalStaves, {
    title: options.title,
    sourceFormat: options.sourceFormat,
    bpm,
    timeSignature,
    splitPoint,
  });
}

/**
 * Asynchronous multi-page OMR yielding to the browser event loop between pages
 * so multi-page high-resolution PDF imports never freeze the tablet UI.
 */
export async function analyzeScoreImagesLocallyAsync(
  pages: OmrPageImage[],
  options: {
    title: string;
    sourceFormat: SourceFormat;
    bpm?: number;
    timeSignature?: [number, number];
    splitPoint?: number;
  }
): Promise<OmrAnalysisResult> {
  const bpm = options.bpm ?? 92;
  const timeSignature: [number, number] = options.timeSignature ?? [4, 4];
  const splitPoint = options.splitPoint ?? 60;

  const allNotes: NoteEvent[] = [];
  let totalStaves = 0;
  const systemTimeOffsetRef = { value: 0 };

  for (let i = 0; i < pages.length; i++) {
    if (i > 0) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
    const res = processSingleOmrPage(pages[i], systemTimeOffsetRef, bpm, timeSignature);
    totalStaves += res.stavesCount;
    allNotes.push(...res.notes);
  }

  return finalizeOmrPiece(allNotes, totalStaves, {
    title: options.title,
    sourceFormat: options.sourceFormat,
    bpm,
    timeSignature,
    splitPoint,
  });
}
