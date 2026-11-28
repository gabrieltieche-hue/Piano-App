import React from 'react';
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
 * Synchronized Grand Staff (Clé de Sol + Clé de Fa) SVG strip rendered above the waterfall
 * when the user activates "Afficher la partition".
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
  const measureDur = getMeasureDurationSec(bpm, timeSignature);
  const windowMeasures = 4;
  const windowSec = measureDur * windowMeasures;

  // Keep playhead around 22% from left so user sees upcoming measures clearly
  const leadSec = windowSec * 0.22;
  const startWindow = currentTime - leadSec;
  const endWindow = startWindow + windowSec;

  const width = 1000;
  const height = 148;
  const trebleTopY = 26;
  const bassTopY = 88;
  const lineSpacing = 8; // 4 spaces -> 32px per staff

  const timeToX = (t: number) => ((t - startWindow) / windowSec) * width;
  const playheadX = timeToX(currentTime);

  // Measure lines inside window
  const firstMeasure = Math.max(1, Math.floor(startWindow / measureDur) + 1);
  const lastMeasure = Math.ceil(endWindow / measureDur) + 1;
  const measureIndices: number[] = [];
  for (let m = firstMeasure; m <= lastMeasure; m++) {
    measureIndices.push(m);
  }

  const visibleNotes = notes.filter(
    (n) => n.time + n.duration >= startWindow - 0.2 && n.time <= endWindow + 0.2
  );

  const stepToY = (midi: number, staff: 'treble' | 'bass'): number => {
    const { stepFromC4 } = midiToDiatonicStep(midi);
    // Treble bottom line = E4 (stepFromC4 = 2) -> y = trebleTopY + 4 * lineSpacing
    // Bass top line = A3 (stepFromC4 = -2) -> y = bassTopY
    const halfStep = lineSpacing / 2;
    if (staff === 'treble') {
      const bottomLineY = trebleTopY + 4 * lineSpacing;
      return bottomLineY - (stepFromC4 - 2) * halfStep;
    } else {
      return bassTopY - (stepFromC4 - -2) * halfStep;
    }
  };

  return (
    <div
      data-testid="sheet-music-strip"
      className="w-full h-[142px] bg-[#080C18]/95 border-b border-white/10 relative overflow-hidden shrink-0"
      aria-label="Partition synchronisée en clés de Sol et de Fa"
    >
      <svg
        viewBox={`0 0 ${width} ${height}`}
        preserveAspectRatio="none"
        className="w-full h-full block"
      >
        {/* 5 Treble staff lines */}
        {[0, 1, 2, 3, 4].map((i) => (
          <line
            key={`t-${i}`}
            x1={0}
            y1={trebleTopY + i * lineSpacing}
            x2={width}
            y2={trebleTopY + i * lineSpacing}
            stroke="rgba(226, 232, 240, 0.22)"
            strokeWidth={1}
          />
        ))}
        {/* 5 Bass staff lines */}
        {[0, 1, 2, 3, 4].map((i) => (
          <line
            key={`b-${i}`}
            x1={0}
            y1={bassTopY + i * lineSpacing}
            x2={width}
            y2={bassTopY + i * lineSpacing}
            stroke="rgba(226, 232, 240, 0.22)"
            strokeWidth={1}
          />
        ))}

        {/* Clef labels */}
        <text
          x={14}
          y={trebleTopY + 26}
          fill="rgba(241, 245, 249, 0.65)"
          fontSize="26"
          fontFamily="serif"
        >
          𝄞
        </text>
        <text
          x={14}
          y={bassTopY + 24}
          fill="rgba(241, 245, 249, 0.65)"
          fontSize="22"
          fontFamily="serif"
        >
          𝄢
        </text>

        {/* Measure barlines */}
        {measureIndices.map((m) => {
          const x = timeToX((m - 1) * measureDur);
          if (x < 0 || x > width) return null;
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
                y={trebleTopY - 6}
                fill="rgba(148, 163, 184, 0.65)"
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
          const y = stepToY(n.midi, staff);
          const { isSharp } = midiToDiatonicStep(n.midi);
          const color = n.hand === 'right' ? rightHandColor : leftHandColor;
          const activeHand = handMode === 'both' || handMode === n.hand;
          const isCurrent = n.time <= currentTime && n.time + n.duration >= currentTime;
          const opacity = activeHand ? 0.95 : 0.25;
          const stemUp = staff === 'treble' ? y > trebleTopY + 16 : y > bassTopY + 16;

          // Ledger line for middle C (Do4 = 60)
          const needsMiddleCLedger = n.midi === 60 || n.midi === 61;

          return (
            <g key={n.id} opacity={opacity}>
              {needsMiddleCLedger && (
                <line
                  x1={x - 8}
                  y1={y}
                  x2={x + 8}
                  y2={y}
                  stroke="rgba(226, 232, 240, 0.45)"
                  strokeWidth={1.1}
                />
              )}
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
      </svg>
    </div>
  );
};
