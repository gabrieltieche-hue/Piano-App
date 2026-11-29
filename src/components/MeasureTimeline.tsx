import React, { useState } from 'react';
import { ChevronRight, Plus, Repeat, RotateCcw } from 'lucide-react';
import type { Piece } from '../types/music';

interface MeasureTimelineProps {
  piece: Piece;
  currentMeasure: number;
  loopEnabled: boolean;
  loopStartMeasure: number;
  loopEndMeasure: number;
  measureErrors: Record<number, number>;
  onToggleLoop: () => void;
  onSetLoopRange: (start: number, end: number, enable?: boolean) => void;
  onJumpToMeasure: (measure: number) => void;
}

export const MeasureTimeline: React.FC<MeasureTimelineProps> = ({
  piece,
  currentMeasure,
  loopEnabled,
  loopStartMeasure,
  loopEndMeasure,
  measureErrors,
  onToggleLoop,
  onSetLoopRange,
  onJumpToMeasure,
}) => {
  const [selectingAnchor, setSelectingAnchor] = useState<number | null>(null);
  const total = Math.max(1, piece.totalMeasures);
  const measures = Array.from({ length: total }, (_, i) => i + 1);

  const handleMeasureTap = (m: number) => {
    if (selectingAnchor === null) {
      setSelectingAnchor(m);
      onJumpToMeasure(m);
    } else {
      const a = Math.min(selectingAnchor, m);
      const b = Math.max(selectingAnchor, m);
      onSetLoopRange(a, b, true);
      setSelectingAnchor(null);
    }
  };

  const handleIsolateM1 = () => {
    setSelectingAnchor(null);
    onSetLoopRange(1, 1, true);
    onJumpToMeasure(1);
  };

  const handlePlusOneMeasure = () => {
    setSelectingAnchor(null);
    const nextEnd = Math.min(total, loopEndMeasure + 1);
    onSetLoopRange(loopStartMeasure, nextEnd, true);
  };

  const handleNextMeasure = () => {
    setSelectingAnchor(null);
    const span = Math.max(0, loopEndMeasure - loopStartMeasure);
    const nextStart = Math.min(total, loopEndMeasure + 1);
    const nextEnd = Math.min(total, nextStart + span);
    onSetLoopRange(nextStart, nextEnd, true);
    onJumpToMeasure(nextStart);
  };

  return (
    <div className="absolute top-0 left-0 right-0 z-20 h-[34px] px-3 bg-[#070B16]/90 border-b border-white/[0.08] backdrop-blur-md flex items-center gap-2.5">
      {/* Minimal loop controls */}
      <div className="flex items-center gap-1 shrink-0">
        <button
          type="button"
          onClick={onToggleLoop}
          className={`flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold transition-colors whitespace-nowrap shrink-0 ${
            loopEnabled
              ? 'bg-sky-400/20 text-sky-300'
              : 'text-slate-400 hover:text-slate-200 hover:bg-white/[0.05]'
          }`}
          aria-pressed={loopEnabled}
          title="Activer ou désactiver la boucle A-B"
        >
          <Repeat className="w-3 h-3" />
          <span className="font-mono-tabular hidden sm:inline">
            Boucle M{loopStartMeasure}→{loopEndMeasure}
          </span>
        </button>

        <button
          type="button"
          onClick={handleIsolateM1}
          className="flex items-center gap-1 px-2 py-1 rounded-full text-[11px] font-medium text-slate-400 hover:text-white hover:bg-white/[0.05] transition-colors whitespace-nowrap shrink-0"
          title="Isoler la mesure 1 en boucle"
        >
          <RotateCcw className="w-3 h-3 text-sky-400" />
          <span className="hidden sm:inline">M1 → 1</span>
        </button>

        <button
          type="button"
          onClick={handlePlusOneMeasure}
          disabled={loopEndMeasure >= total}
          className="flex items-center gap-0.5 px-2 py-1 rounded-full text-[11px] font-medium text-slate-400 hover:text-white hover:bg-white/[0.05] disabled:opacity-35 transition-colors whitespace-nowrap shrink-0"
          title="Élargir la boucle d'une mesure"
        >
          <Plus className="w-3 h-3 text-emerald-400" />
          <span className="hidden sm:inline">1 mesure</span>
        </button>

        <button
          type="button"
          onClick={handleNextMeasure}
          disabled={loopEndMeasure >= total}
          className="flex items-center gap-0.5 px-2 py-1 rounded-full text-[11px] font-medium text-slate-400 hover:text-white hover:bg-white/[0.05] disabled:opacity-35 transition-colors whitespace-nowrap shrink-0"
          title="Passer à la mesure suivante"
        >
          <span className="hidden sm:inline">Suivante</span>
          <ChevronRight className="w-3 h-3" />
        </button>
      </div>

      <div className="h-3.5 w-px bg-white/10 shrink-0" />

      {/* Clean horizontal measure scrubber */}
      <div className="flex items-center gap-1 flex-1 min-w-0 overflow-x-auto no-scrollbar">
        {measures.map((m) => {
          const isCurrent = m === currentMeasure;
          const inLoop = loopEnabled && m >= loopStartMeasure && m <= loopEndMeasure;
          const isAnchor = selectingAnchor === m;
          const errCount = measureErrors[m] || 0;

          return (
            <button
              key={m}
              type="button"
              onClick={() => handleMeasureTap(m)}
              title={
                selectingAnchor !== null
                  ? `Définir M${m} comme fin de boucle`
                  : `Mesure ${m} (touchez 2 mesures pour boucler A→B)`
              }
              className={`relative min-w-[28px] h-[24px] px-1.5 rounded-full font-mono-tabular text-[11px] font-semibold transition-all shrink-0 flex items-center justify-center ${
                isAnchor
                  ? 'bg-amber-400 text-slate-950'
                  : isCurrent
                    ? 'bg-sky-400 text-slate-950'
                    : inLoop
                      ? 'bg-sky-400/20 text-sky-200'
                      : 'text-slate-500 hover:text-slate-200 hover:bg-white/[0.05]'
              }`}
            >
              {m}
              {errCount > 0 && (
                <span
                  className="absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full bg-rose-500"
                  aria-label={`${errCount} erreur(s) dans la mesure ${m}`}
                />
              )}
            </button>
          );
        })}
      </div>

      {selectingAnchor !== null && (
        <span className="text-[11px] text-amber-300 font-medium whitespace-nowrap shrink-0">
          Touchez la mesure B…
        </span>
      )}
    </div>
  );
};
