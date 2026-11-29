import React from 'react';
import {
  Drum,
  Eraser,
  Pause,
  Play,
  Repeat,
  RotateCcw,
  Save,
  Sparkles,
  TrendingUp,
} from 'lucide-react';
import type { PracticeMode, VisualIntensity } from '../types/music';

interface PracticeControlsBarProps {
  practiceMode: PracticeMode;
  isPlaying: boolean;
  isPausedByWait: boolean;
  isLoopPausing: boolean;
  tempoPercent: number;
  baseBpm: number;
  currentMeasure: number;
  totalMeasures: number;
  loopEnabled: boolean;
  loopStartMeasure: number;
  loopEndMeasure: number;
  autoProgressEnabled: boolean;
  metronomeEnabled: boolean;
  micActive: boolean;
  visualIntensity: VisualIntensity;
  freeLiveNotesCount: number;
  onTogglePlay: () => void;
  onRestart: () => void;
  onChangeTempo: (pct: number) => void;
  onToggleLoop: () => void;
  onToggleMeasureRail: () => void;
  onToggleAutoProgress: () => void;
  onToggleMetronome: () => void;
  onCycleVisualIntensity: () => void;
  onClearFreeNotes: () => void;
  onSaveFreeRecording: () => void;
}

const INTENSITY_LABELS: Record<VisualIntensity, string> = {
  full: 'Effets : Max',
  subtle: 'Effets : Doux',
  minimal: 'Effets : Épuré',
};

export const PracticeControlsBar: React.FC<PracticeControlsBarProps> = ({
  practiceMode,
  isPlaying,
  isPausedByWait,
  isLoopPausing,
  tempoPercent,
  baseBpm,
  currentMeasure,
  totalMeasures,
  loopEnabled,
  loopStartMeasure,
  loopEndMeasure,
  autoProgressEnabled,
  metronomeEnabled,
  micActive,
  visualIntensity,
  freeLiveNotesCount,
  onTogglePlay,
  onRestart,
  onChangeTempo,
  onToggleLoop,
  onToggleMeasureRail,
  onToggleAutoProgress,
  onToggleMetronome,
  onCycleVisualIntensity,
  onClearFreeNotes,
  onSaveFreeRecording,
}) => {
  const effectiveBpm = Math.round((baseBpm * tempoPercent) / 100);
  const isFree = practiceMode === 'free';

  return (
    <div className="w-full h-[42px] px-3 bg-[#070B16]/85 border-t border-white/[0.08] backdrop-blur-xl flex items-center justify-between gap-3 shrink-0 overflow-x-auto no-scrollbar">
      {/* Left: Transport OR Free-Play status */}
      <div className="flex items-center gap-2 shrink-0">
        {isFree ? (
          <>
            <span className="inline-flex items-center gap-2 text-xs font-semibold text-emerald-300 whitespace-nowrap">
              Jeu libre actif — jouez n’importe quelle note
            </span>

            {freeLiveNotesCount > 0 && (
              <>
                <button
                  type="button"
                  onClick={onClearFreeNotes}
                  className="h-7 px-2.5 rounded-full bg-white/[0.06] hover:bg-white/[0.12] text-slate-300 hover:text-white text-xs font-medium flex items-center gap-1.5 transition-colors whitespace-nowrap"
                >
                  <Eraser className="w-3.5 h-3.5" />
                  Effacer
                </button>
                <button
                  type="button"
                  onClick={onSaveFreeRecording}
                  className="h-7 px-3 rounded-full bg-emerald-400 hover:bg-emerald-300 text-slate-950 text-xs font-semibold flex items-center gap-1.5 transition-colors whitespace-nowrap"
                >
                  <Save className="w-3.5 h-3.5" />
                  Enregistrer en morceau
                </button>
              </>
            )}
          </>
        ) : (
          <>
            <button
              type="button"
              onClick={onRestart}
              className="h-8 w-8 rounded-full text-slate-400 hover:text-white hover:bg-white/[0.08] flex items-center justify-center transition-colors shrink-0"
              aria-label="Recommencer au début"
              title="Recommencer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
            </button>

            <button
              type="button"
              onClick={onTogglePlay}
              className="h-8 px-4 rounded-full bg-sky-400 hover:bg-sky-300 text-slate-950 font-semibold text-xs flex items-center gap-1.5 transition-all whitespace-nowrap shrink-0"
              aria-label={isPlaying || isLoopPausing ? 'Mettre en pause' : 'Lancer la lecture'}
            >
              {isPlaying || isLoopPausing ? (
                <Pause className="w-3.5 h-3.5" />
              ) : (
                <Play className="w-3.5 h-3.5 fill-current" />
              )}
              <span>{isPlaying || isLoopPausing ? 'Pause' : 'Jouer'}</span>
            </button>

            <button
              type="button"
              onClick={onToggleMeasureRail}
              className="px-2 py-1 rounded-full font-mono-tabular text-[11px] font-semibold text-slate-300 hover:text-white hover:bg-white/[0.06] transition-colors whitespace-nowrap shrink-0"
              title="Ouvrir le sélecteur de mesures"
            >
              M{currentMeasure}/{totalMeasures}
            </button>

            {isLoopPausing && (
              <span className="font-mono-tabular text-[11px] font-semibold text-amber-300 whitespace-nowrap">
                Pause boucle…
              </span>
            )}
            {!isLoopPausing && isPausedByWait && (
              <span className="text-[11px] font-medium text-sky-300 whitespace-nowrap hidden md:inline">
                Attente de votre note…
              </span>
            )}
          </>
        )}
      </div>

      {/* Center: Compact Tempo & BPM */}
      {!isFree && (
        <div className="flex items-center gap-2.5 shrink-0">
          <div className="hidden lg:flex items-center gap-0.5 bg-white/[0.04] rounded-full p-0.5">
            {[50, 75, 100].map((pct) => (
              <button
                key={pct}
                type="button"
                onClick={() => onChangeTempo(pct)}
                className={`px-2 py-0.5 rounded-full font-mono-tabular text-[11px] font-semibold transition-colors whitespace-nowrap shrink-0 ${
                  tempoPercent === pct
                    ? 'bg-white/15 text-white'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                {pct}%
              </button>
            ))}
          </div>

          <label className="flex items-center gap-2">
            <span className="sr-only">Vitesse du morceau</span>
            <input
              type="range"
              min={10}
              max={150}
              step={5}
              value={tempoPercent}
              onChange={(e) => onChangeTempo(Number(e.target.value))}
              className="w-20 sm:w-28 accent-sky-400 cursor-pointer"
            />
          </label>

          <div className="font-mono-tabular text-[11px] text-slate-300 whitespace-nowrap shrink-0">
            <span className="font-semibold text-white">{tempoPercent}%</span>
            <span className="text-slate-600 mx-1">·</span>
            <span className="text-slate-400">{effectiveBpm} BPM</span>
          </div>
        </div>
      )}

      {/* Right: Loop + Studio Toggles */}
      <div className="flex items-center gap-1 shrink-0">
        {!isFree && (
          <button
            type="button"
            onClick={onToggleLoop}
            aria-pressed={loopEnabled}
            className={`flex items-center gap-1 px-2.5 py-1 min-h-[30px] rounded-full text-[11px] font-semibold transition-colors whitespace-nowrap shrink-0 ${
              loopEnabled
                ? 'bg-sky-400/20 text-sky-300'
                : 'text-slate-400 hover:text-white hover:bg-white/[0.06]'
            }`}
            title="Activer ou couper la boucle A-B"
          >
            <Repeat className="w-3.5 h-3.5" />
            <span className="font-mono-tabular hidden sm:inline">
              M{loopStartMeasure}→{loopEndMeasure}
            </span>
          </button>
        )}

        {!isFree && (
          <button
            type="button"
            onClick={onToggleAutoProgress}
            aria-pressed={autoProgressEnabled}
            className={`flex items-center gap-1 px-2.5 py-1 min-h-[30px] rounded-full text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 ${
              autoProgressEnabled
                ? 'bg-emerald-500/20 text-emerald-300'
                : 'text-slate-400 hover:text-white hover:bg-white/[0.06]'
            }`}
            title="Progression auto (+5% après chaque boucle réussie)"
          >
            <TrendingUp className="w-3.5 h-3.5" />
            <span className="hidden xl:inline">Prog. auto</span>
          </button>
        )}

        {!isFree && (
          <button
            type="button"
            onClick={onToggleMetronome}
            aria-pressed={metronomeEnabled}
            className={`flex items-center gap-1 px-2.5 py-1 min-h-[30px] rounded-full text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 ${
              metronomeEnabled
                ? 'bg-amber-500/20 text-amber-300'
                : 'text-slate-400 hover:text-white hover:bg-white/[0.06]'
            }`}
            title={
              micActive
                ? 'Métronome visuel (silencieux tant que le micro écoute)'
                : 'Activer ou couper le métronome'
            }
          >
            <Drum className="w-3.5 h-3.5" />
            <span className="hidden xl:inline">
              {micActive ? 'Visuel' : 'Métronome'}
            </span>
          </button>
        )}

        <button
          type="button"
          onClick={onCycleVisualIntensity}
          className="flex items-center gap-1 px-2.5 py-1 min-h-[30px] rounded-full text-[11px] font-medium text-slate-400 hover:text-white hover:bg-white/[0.06] transition-colors whitespace-nowrap shrink-0"
          title="Régler l'intensité des particules et halos"
        >
          <Sparkles className="w-3.5 h-3.5 text-sky-300" />
          <span className="hidden xl:inline">{INTENSITY_LABELS[visualIntensity]}</span>
        </button>
      </div>
    </div>
  );
};
