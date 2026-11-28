import React, { useEffect, useRef, useState } from 'react';
import type { HandSelection, NoteEvent } from '../types/music';
import { getMeasureDurationSec } from '../utils/practiceEngine';
import { midiToDiatonicStep } from '../utils/solfege';

interface SheetMusicStripProps {
  notes: NoteEvent[];
  currentTime: number;
  bpm: number;
  timeSignature: [number, number];
  rightHandColor: string;
  leftHandColor: string;
  handMode: HandSelection;
}

/**
 * Synchronized Grand Staff (Clé de Sol + Clé de Fa) SVG strip:
 * - Uses ResizeObserver so SVG aspect ratio matches physical pixel width (no stretched noteheads!)
 * - Clips scrolling notes behind an opaque left Clef/Meter gutter (x = 0..64)
 * - Draws all upper & lower ledger lines accurately (e.g. Do4, La5, Mi2)
 */
export const SheetMusicStrip: React.FC<SheetMusicStripProps> = ({
  notes,
  currentTime,
  bpm,
  timeSignature,
  rightHandColor,
  leftHandColor,
  handMode,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [containerWidth, setContainerWidth] = useState<number>(1100);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const update = () => {
      if (el.clientWidth > 0) setContainerWidth(el.clientWidth);
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const measureDur = getMeasureDurationSec(bpm, timeSignature);
  const windowMeasures = 4;
  const windowSec = measureDur * windowMeasures;

  const clefGutterWidth = 66;
  const playableWidth = Math.max(200, containerWidth - clefGutterWidth);
  const leadSec = windowSec * 0.16;
  const startWindow = currentTime - leadSec;
  const endWindow = startWindow + windowSec;

  const height = 148;
  const trebleTopY = 28;
  const bassTopY = 92;
  const lineSpacing = 8; // 4 spaces -> 32px per staff

  const timeToX = (t: number) =>
    clefGutterWidth + ((t - startWindow) / windowSec) * playableWidth;
  const playheadX = timeToX(currentTime);

  const firstMeasure = Math.max(1, Math.floor(startWindow / measureDur) + 1);
  const lastMeasure = Math.ceil(endWindow / measureDur) + 1;
  const measureIndices: number[] = [];
  for (let m = firstMeasure; m <= lastMeasure; m++) {
    measureIndices.push(m);
  }

  const visibleNotes = notes.filter(
    (n) => n.time + n.duration >= startWindow - 0.25 && n.time <= endWindow + 0.25
  );

  const stepToY = (stepFromC4: number, staff: 'treble' | 'bass'): number => {
    const halfStep = lineSpacing / 2;
    if (staff === 'treble') {
      // Bottom treble line = E4 (stepFromC4 = 2)
      const bottomLineY = trebleTopY + 4 * lineSpacing;
      return bottomLineY - (stepFromC4 - 2) * halfStep;
    } else {
      // Top bass line = A3 (stepFromC4 = -2)
      return bassTopY - (stepFromC4 - -2) * halfStep;
    }
  };

  // Compute all required diatonic ledger-line steps for a note on its staff
  const getLedgerSteps = (stepFromC4: number, staff: 'treble' | 'bass'): number[] => {
    const lines: number[] = [];
    if (staff === 'treble') {
      // Staff lines occupy even steps 2(E4), 4(G4), 6(B4), 8(D5), 10(F5)
      if (stepFromC4 <= 0) {
        for (let s = 0; s >= stepFromC4; s -= 2) lines.push(s);
      } else if (stepFromC4 >= 12) {
        for (let s = 12; s <= stepFromC4; s += 2) lines.push(s);
      }
    } else {
      // Bass staff lines occupy even steps -2(A3), -4(F3), -6(D3), -8(B2), -10(G2)
      if (stepFromC4 >= 0) {
        for (let s = 0; s <= stepFromC4; s += 2) lines.push(s);
      } else if (stepFromC4 <= -12) {
        for (let s = -12; s >= stepFromC4; s -= 2) lines.push(s);
      }
    }
    return lines;
  };

  return (
    <div
      ref={containerRef}
      data-testid="sheet-music-strip"
      className="w-full h-[148px] bg-[#080C18]/95 border-b border-white/10 relative overflow-hidden shrink-0"
      aria-label="Partition synchronisée en clés de Sol et de Fa"
    >
      <svg
        viewBox={`0 0 ${containerWidth} ${height}`}
        className="w-full h-full block"
      >
        <defs>
          <clipPath id="sheet-scroll-clip">
            <rect x={clefGutterWidth} y={0} width={playableWidth} height={height} />
          </clipPath>
        </defs>

        {/* 5 Treble staff lines */}
        {[0, 1, 2, 3, 4].map((i) => (
          <line
            key={`t-${i}`}
            x1={8}
            y1={trebleTopY + i * lineSpacing}
            x2={containerWidth}
            y2={trebleTopY + i * lineSpacing}
            stroke="rgba(226, 232, 240, 0.22)"
            strokeWidth={1}
          />
        ))}
        {/* 5 Bass staff lines */}
        {[0, 1, 2, 3, 4].map((i) => (
          <line
            key={`b-${i}`}
            x1={8}
            y1={bassTopY + i * lineSpacing}
            x2={containerWidth}
            y2={bassTopY + i * lineSpacing}
            stroke="rgba(226, 232, 240, 0.22)"
            strokeWidth={1}
          />
        ))}

        {/* Grand staff brace & divider */}
        <line
          x1={8}
          y1={trebleTopY}
          x2={8}
          y2={bassTopY + 4 * lineSpacing}
          stroke="rgba(226, 232, 240, 0.45)"
          strokeWidth={2}
        />

        {/* Clipped scrolling area so notes never collide with Clefs */}
        <g clipPath="url(#sheet-scroll-clip)">
          {/* Measure barlines */}
          {measureIndices.map((m) => {
            const x = timeToX((m - 1) * measureDur);
            if (x < clefGutterWidth - 10 || x > containerWidth) return null;
            return (
              <g key={`m-${m}`}>
                <line
                  x1={x}
                  y1={trebleTopY}
                  x2={x}
                  y2={bassTopY + 4 * lineSpacing}
                  stroke="rgba(148, 163, 184, 0.28)"
                  strokeWidth={1.2}
                />
                <text
                  x={x + 5}
                  y={trebleTopY - 7}
                  fill="rgba(148, 163, 184, 0.68)"
                  fontSize="10"
                  fontFamily="JetBrains Mono, monospace"
                >
                  {m}
                </text>
              </g>
            );
          })}

          {/* Notes */}
          {visibleNotes.map((n) => {
            const x = timeToX(n.time);
            const staff = n.hand === 'right' ? 'treble' : 'bass';
            const { stepFromC4, isSharp } = midiToDiatonicStep(n.midi);
            const y = stepToY(stepFromC4, staff);
            const ledgerSteps = getLedgerSteps(stepFromC4, staff);
            const color = n.hand === 'right' ? rightHandColor : leftHandColor;
            const activeHand = handMode === 'both' || handMode === n.hand;
            const isCurrent = n.time <= currentTime && n.time + n.duration >= currentTime;
            const opacity = activeHand ? 0.95 : 0.25;
            const stemUp = staff === 'treble' ? y > trebleTopY + 16 : y > bassTopY + 16;

            return (
              <g key={n.id} opacity={opacity}>
                {ledgerSteps.map((ls) => (
                  <line
                    key={ls}
                    x1={x - 8}
                    y1={stepToY(ls, staff)}
                    x2={x + 8}
                    y2={stepToY(ls, staff)}
                    stroke="rgba(226, 232, 240, 0.52)"
                    strokeWidth={1.1}
                  />
                ))}
                {isSharp && (
                  <text
                    x={x - 13}
                    y={y + 3.5}
                    fill={color}
                    fontSize="11"
                    fontWeight="700"
                  >
                    ♯
                  </text>
                )}
                <ellipse
                  cx={x}
                  cy={y}
                  rx={5.2}
                  ry={3.8}
                  transform={`rotate(-18 ${x} ${y})`}
                  fill={isCurrent ? '#FFFFFF' : color}
                  stroke={color}
                  strokeWidth={1.5}
                />
                <line
                  x1={stemUp ? x + 4.5 : x - 4.5}
                  y1={y}
                  x2={stemUp ? x + 4.5 : x - 4.5}
                  y2={stemUp ? y - 22 : y + 22}
                  stroke={isCurrent ? '#FFFFFF' : color}
                  strokeWidth={1.4}
                />
              </g>
            );
          })}

          {/* Live advancing cursor */}
          <line
            x1={playheadX}
            y1={6}
            x2={playheadX}
            y2={height - 6}
            stroke="#38BDF8"
            strokeWidth={2}
          />
          <polygon
            points={`${playheadX - 5},4 ${playheadX + 5},4 ${playheadX},11`}
            fill="#38BDF8"
          />
        </g>

        {/* Left Clef & Meter Gutter Backdrop */}
        <rect x={9} y={0} width={clefGutterWidth - 10} height={height} fill="#080C18" fillOpacity={0.94} />
        {[0, 1, 2, 3, 4].map((i) => (
          <line
            key={`gt-${i}`}
            x1={9}
            y1={trebleTopY + i * lineSpacing}
            x2={clefGutterWidth}
            y2={trebleTopY + i * lineSpacing}
            stroke="rgba(226, 232, 240, 0.22)"
            strokeWidth={1}
          />
        ))}
        {[0, 1, 2, 3, 4].map((i) => (
          <line
            key={`gb-${i}`}
            x1={9}
            y1={bassTopY + i * lineSpacing}
            x2={clefGutterWidth}
            y2={bassTopY + i * lineSpacing}
            stroke="rgba(226, 232, 240, 0.22)"
            strokeWidth={1}
          />
        ))}
        <line
          x1={clefGutterWidth}
          y1={trebleTopY}
          x2={clefGutterWidth}
          y2={bassTopY + 4 * lineSpacing}
          stroke="rgba(148, 163, 184, 0.25)"
          strokeWidth={1}
        />

        {/* Crisp Clefs & Time Signature */}
        <text
          x={14}
          y={trebleTopY + 26}
          fill="rgba(241, 245, 249, 0.78)"
          fontSize="26"
          fontFamily="serif"
        >
          𝄞
        </text>
        <text
          x={14}
          y={bassTopY + 24}
          fill="rgba(241, 245, 249, 0.78)"
          fontSize="22"
          fontFamily="serif"
        >
          𝄢
        </text>
        <text
          x={46}
          y={trebleTopY + 14}
          fill="rgba(148, 163, 184, 0.85)"
          fontSize="12"
          fontWeight="700"
          fontFamily="JetBrains Mono, monospace"
        >
          {timeSignature[0]}
        </text>
        <text
          x={46}
          y={trebleTopY + 28}
          fill="rgba(148, 163, 184, 0.85)"
          fontSize="12"
          fontWeight="700"
          fontFamily="JetBrains Mono, monospace"
        >
          {timeSignature[1]}
        </text>
        <text
          x={46}
          y={bassTopY + 14}
          fill="rgba(148, 163, 184, 0.85)"
          fontSize="12"
          fontWeight="700"
          fontFamily="JetBrains Mono, monospace"
        >
          {timeSignature[0]}
        </text>
        <text
          x={46}
          y={bassTopY + 28}
          fill="rgba(148, 163, 184, 0.85)"
          fontSize="12"
          fontWeight="700"
          fontFamily="JetBrains Mono, monospace"
        >
          {timeSignature[1]}
        </text>
      </svg>
    </div>
  );
};
