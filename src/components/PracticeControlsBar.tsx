import React from 'react';
import {
  Drum,
  Eraser,
  Pause,
  Play,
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
  preCountDisplay: number | null;
  tempoPercent: number;
  baseBpm: number;
  autoProgressEnabled: boolean;
  metronomeEnabled: boolean;
  micActive: boolean;
  visualIntensity: VisualIntensity;
  freeLiveNotesCount: number;
  onTogglePlay: () => void;
  onRestart: () => void;
  onChangeTempo: (pct: number) => void;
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
  preCountDisplay,
  tempoPercent,
  baseBpm,
  autoProgressEnabled,
  metronomeEnabled,
  micActive,
  visualIntensity,
  freeLiveNotesCount,
  onTogglePlay,
  onRestart,
  onChangeTempo,
  onToggleAutoProgress,
  onToggleMetronome,
  onCycleVisualIntensity,
  onClearFreeNotes,
  onSaveFreeRecording,
}) => {
  const effectiveBpm = Math.round((baseBpm * tempoPercent) / 100);
  const isFree = practiceMode === 'free';

  return (
    <div className="w-full h-[52px] px-4 bg-[#070B16]/95 border-t border-white/[0.07] flex items-center justify-between gap-4 overflow-x-auto dark-scroll shrink-0">
      {/* Left: Transport OR Free-Play status */}
      <div className="flex items-center gap-2.5 shrink-0">
        {isFree ? (
          <>
            <span className="inline-flex items-center gap-2 text-xs font-semibold text-emerald-300 whitespace-nowrap">
              <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
              Jeu libre actif — jouez n’importe quelle note
            </span>

            {freeLiveNotesCount > 0 && (
              <>
                <button
                  type="button"
                  onClick={onClearFreeNotes}
                  className="h-8 px-3 rounded-full bg-white/[0.06] hover:bg-white/[0.12] text-slate-300 hover:text-white text-xs font-medium flex items-center gap-1.5 transition-colors whitespace-nowrap"
                >
                  <Eraser className="w-3.5 h-3.5" />
                  Effacer
                </button>
                <button
                  type="button"
                  onClick={onSaveFreeRecording}
                  className="h-8 px-3.5 rounded-full bg-emerald-400 hover:bg-emerald-300 text-slate-950 text-xs font-semibold flex items-center gap-1.5 transition-colors whitespace-nowrap"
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
              className="h-9 w-9 rounded-full text-slate-400 hover:text-white hover:bg-white/[0.08] flex items-center justify-center transition-colors shrink-0"
              aria-label="Recommencer au début"
              title="Recommencer"
            >
              <RotateCcw className="w-4 h-4" />
            </button>

            <button
              type="button"
              onClick={onTogglePlay}
              className="h-9 px-5 rounded-full bg-sky-400 hover:bg-sky-300 text-slate-950 font-semibold text-xs flex items-center gap-1.5 transition-all whitespace-nowrap shrink-0 shadow-[0_0_18px_rgba(56,189,248,0.28)]"
              aria-label={isPlaying || isLoopPausing || preCountDisplay !== null ? 'Mettre en pause' : 'Lancer la lecture'}
            >
              {isPlaying || isLoopPausing || preCountDisplay !== null ? (
                <Pause className="w-3.5 h-3.5" />
              ) : (
                <Play className="w-3.5 h-3.5 fill-current" />
              )}
              <span>
                {isPlaying || isLoopPausing || preCountDisplay !== null ? 'Pause' : 'Jouer'}
              </span>
            </button>

            {isLoopPausing && (
              <span className="font-mono-tabular text-xs font-semibold text-amber-300 pl-1 whitespace-nowrap">
                Pause boucle…
              </span>
            )}
            {!isLoopPausing && preCountDisplay !== null && (
              <span className="font-mono-tabular text-xs font-bold text-amber-300 pl-1 whitespace-nowrap">
                Décompte : {preCountDisplay}
              </span>
            )}
            {!isLoopPausing && preCountDisplay === null && isPausedByWait && (
              <span className="text-xs font-medium text-sky-300 whitespace-nowrap pl-1">
                Attente de votre note…
              </span>
            )}
          </>
        )}
      </div>

      {/* Center: Clean Tempo & BPM */}
      {!isFree && (
        <div className="flex items-center gap-3 shrink-0">
          <div className="hidden sm:flex items-center gap-0.5 bg-white/[0.04] rounded-full p-0.5">
            {[25, 50, 75, 100].map((pct) => (
              <button
                key={pct}
                type="button"
                onClick={() => onChangeTempo(pct)}
                className={`px-2.5 py-1 rounded-full font-mono-tabular text-[11px] font-semibold transition-colors whitespace-nowrap shrink-0 ${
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
              className="w-24 sm:w-32 accent-sky-400 cursor-pointer"
            />
          </label>

          <div className="font-mono-tabular text-xs text-slate-300 whitespace-nowrap shrink-0">
            <span className="font-semibold text-white">{tempoPercent}%</span>
            <span className="text-slate-600 mx-1.5">·</span>
            <span className="text-slate-400">{effectiveBpm} BPM</span>
          </div>
        </div>
      )}

      {/* Right: Studio Toggles */}
      <div className="flex items-center gap-1 shrink-0">
        {!isFree && (
          <button
            type="button"
            onClick={onToggleAutoProgress}
            aria-pressed={autoProgressEnabled}
            className={`flex items-center gap-1.5 px-3 py-1.5 min-h-[34px] rounded-full text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
              autoProgressEnabled
                ? 'bg-emerald-500/20 text-emerald-300'
                : 'text-slate-400 hover:text-white hover:bg-white/[0.06]'
            }`}
            title="Augmente automatiquement de +5 % après chaque boucle réussie"
          >
            <TrendingUp className="w-3.5 h-3.5" />
            <span className="hidden md:inline">Progression auto</span>
          </button>
        )}

        {!isFree && (
          <button
            type="button"
            onClick={onToggleMetronome}
            aria-pressed={metronomeEnabled}
            className={`flex items-center gap-1.5 px-3 py-1.5 min-h-[34px] rounded-full text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
              metronomeEnabled
                ? 'bg-amber-500/20 text-amber-300'
                : 'text-slate-400 hover:text-white hover:bg-white/[0.06]'
            }`}
            title={
              micActive
                ? 'Métronome visuel (silencieux tant que le micro sans câble écoute)'
                : 'Activer ou couper le métronome'
            }
          >
            <Drum className="w-3.5 h-3.5" />
            <span className="hidden md:inline">
              {micActive ? 'Métronome visuel' : 'Métronome'}
            </span>
          </button>
        )}

        <button
          type="button"
          onClick={onCycleVisualIntensity}
          className="flex items-center gap-1.5 px-3 py-1.5 min-h-[34px] rounded-full text-xs font-medium text-slate-400 hover:text-white hover:bg-white/[0.06] transition-colors whitespace-nowrap shrink-0"
          title="Régler l'intensité des particules et halos"
        >
          <Sparkles className="w-3.5 h-3.5 text-sky-300" />
          <span className="hidden lg:inline">{INTENSITY_LABELS[visualIntensity]}</span>
        </button>
      </div>
    </div>
  );
};
