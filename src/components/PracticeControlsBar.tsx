import React from 'react';
import { Drum, Pause, Play, RotateCcw, Sparkles, TrendingUp } from 'lucide-react';
import type { VisualIntensity } from '../types/music';

interface PracticeControlsBarProps {
  isPlaying: boolean;
  isPausedByWait: boolean;
  preCountDisplay: number | null;
  tempoPercent: number;
  baseBpm: number;
  autoProgressEnabled: boolean;
  metronomeEnabled: boolean;
  visualIntensity: VisualIntensity;
  onTogglePlay: () => void;
  onRestart: () => void;
  onChangeTempo: (pct: number) => void;
  onToggleAutoProgress: () => void;
  onToggleMetronome: () => void;
  onCycleVisualIntensity: () => void;
}

const INTENSITY_LABELS: Record<VisualIntensity, string> = {
  full: 'Effets : Max',
  subtle: 'Effets : Doux',
  minimal: 'Effets : Épuré',
};

export const PracticeControlsBar: React.FC<PracticeControlsBarProps> = ({
  isPlaying,
  isPausedByWait,
  preCountDisplay,
  tempoPercent,
  baseBpm,
  autoProgressEnabled,
  metronomeEnabled,
  visualIntensity,
  onTogglePlay,
  onRestart,
  onChangeTempo,
  onToggleAutoProgress,
  onToggleMetronome,
  onCycleVisualIntensity,
}) => {
  const effectiveBpm = Math.round((baseBpm * tempoPercent) / 100);

  return (
    <div className="w-full h-[52px] px-4 bg-[#070B16]/95 border-t border-white/[0.07] flex items-center justify-between gap-4 overflow-x-auto dark-scroll shrink-0">
      {/* Left: Transport */}
      <div className="flex items-center gap-2.5 shrink-0">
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
          aria-label={isPlaying ? 'Mettre en pause' : 'Lancer la lecture'}
        >
          {isPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5 fill-current" />}
          <span>{isPlaying ? 'Pause' : 'Jouer'}</span>
        </button>

        {preCountDisplay !== null && (
          <span className="font-mono-tabular text-xs font-bold text-amber-300 pl-1">
            Décompte : {preCountDisplay}
          </span>
        )}
        {preCountDisplay === null && isPausedByWait && (
          <span className="text-xs font-medium text-sky-300 whitespace-nowrap pl-1">
            Attente de votre note…
          </span>
        )}
      </div>

      {/* Center: Clean Tempo & BPM */}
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

      {/* Right: Studio Toggles */}
      <div className="flex items-center gap-1 shrink-0">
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

        <button
          type="button"
          onClick={onToggleMetronome}
          aria-pressed={metronomeEnabled}
          className={`flex items-center gap-1.5 px-3 py-1.5 min-h-[34px] rounded-full text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
            metronomeEnabled
              ? 'bg-amber-500/20 text-amber-300'
              : 'text-slate-400 hover:text-white hover:bg-white/[0.06]'
          }`}
          title="Activer ou couper le métronome"
        >
          <Drum className="w-3.5 h-3.5" />
          <span className="hidden md:inline">Métronome</span>
        </button>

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
