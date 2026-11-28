import React from 'react';
import {
  BarChart3,
  ChevronDown,
  ChevronUp,
  FileMusic,
  Lock,
  Mic,
  Piano,
  SlidersHorizontal,
  Wand2,
} from 'lucide-react';
import type { HandSelection, Piece, PracticeMode } from '../types/music';
import type { MicInputStatus } from '../services/micAudioInputService';
import type { MidiDeviceStatus } from '../services/webMidiService';
import { PWAInstallButton } from './PWAInstallButton';

interface TopToolbarProps {
  piece: Piece;
  midiStatus: MidiDeviceStatus;
  micStatus: MicInputStatus;
  practiceMode: PracticeMode;
  handMode: HandSelection;
  showSheetMusic: boolean;
  collapsed: boolean;
  onToggleCollapse: () => void;
  onChangeMode: (mode: PracticeMode) => void;
  onChangeHand: (hand: HandSelection) => void;
  onToggleSheetMusic: () => void;
  onOpenLibrary: () => void;
  onOpenMicCalibration: () => void;
  onOpenEditor: () => void;
  onOpenSettings: () => void;
  onOpenScore: () => void;
  onLockScreen: () => void;
}

export const TopToolbar: React.FC<TopToolbarProps> = ({
  piece,
  midiStatus,
  micStatus,
  practiceMode,
  handMode,
  showSheetMusic,
  collapsed,
  onToggleCollapse,
  onChangeMode,
  onChangeHand,
  onToggleSheetMusic,
  onOpenLibrary,
  onOpenMicCalibration,
  onOpenEditor,
  onOpenSettings,
  onOpenScore,
  onLockScreen,
}) => {
  if (collapsed) {
    return (
      <div className="fixed top-3 right-4 z-30 flex items-center gap-2">
        <button
          type="button"
          onClick={onLockScreen}
          className="h-10 px-3.5 rounded-full glass-pill text-slate-200 hover:text-white flex items-center gap-1.5 text-xs font-medium shadow-xl"
          aria-label="Verrouiller l'écran"
        >
          <Lock className="w-3.5 h-3.5" />
          Verrouiller
        </button>
        <button
          type="button"
          onClick={onToggleCollapse}
          className="h-10 px-3.5 rounded-full glass-pill text-slate-200 hover:text-white flex items-center gap-1.5 text-xs font-medium shadow-xl"
          aria-label="Afficher la barre d'outils"
        >
          <ChevronDown className="w-4 h-4" />
          Outils
        </button>
      </div>
    );
  }

  return (
    <header className="w-full px-3 py-1.5 glass-bar flex flex-wrap items-center justify-between gap-x-2 gap-y-1.5 shrink-0">
      {/* Left: Wordmark + Piece selector + Cable-free Mic / MIDI sensor */}
      <div className="order-1 flex items-center gap-2 min-w-0 shrink-0">
        <div className="hidden 2xl:flex items-center gap-1.5 pr-1 select-none shrink-0">
          <span className="text-[15px] wordmark">midee</span>
          <span className="w-1.5 h-1.5 rounded-full bg-sky-300 wordmark-dot" />
        </div>

        <div className="hidden 2xl:block h-5 w-px bg-white/10 shrink-0" />
        <button
          type="button"
          onClick={onOpenLibrary}
          className="group flex items-center gap-1.5 py-1 px-1.5 rounded-xl hover:bg-white/[0.06] transition-colors text-left max-w-[150px] xl:max-w-[210px] 2xl:max-w-[260px]"
          title="Ouvrir la bibliothèque et importer un morceau"
        >
          <div className="min-w-0">
            <div className="text-[13px] font-semibold text-white truncate flex items-center gap-1">
              <span className="truncate">{piece.title}</span>
              <ChevronDown className="w-3.5 h-3.5 text-slate-400 group-hover:text-sky-300 shrink-0" />
            </div>
            <div className="text-[11px] text-slate-400 truncate">
              {piece.composer}
            </div>
          </div>
        </button>

        <div className="h-5 w-px bg-white/10 shrink-0" />

        {midiStatus.connected ? (
          <div
            className="flex items-center gap-1.5 text-xs font-medium px-2.5 py-1.5 rounded-full bg-emerald-500/15 text-emerald-300 whitespace-nowrap shrink-0"
            title={`Périphérique MIDI : ${midiStatus.deviceNames.join(', ')}`}
          >
            <Piano className="w-3.5 h-3.5" />
            <span>{midiStatus.isYamaha ? 'Yamaha USB ✓' : `${midiStatus.deviceNames[0]} ✓`}</span>
          </div>
        ) : (
          <button
            type="button"
            onClick={onOpenMicCalibration}
            className={`flex items-center gap-1.5 text-xs font-medium px-2.5 py-1.5 min-h-[34px] rounded-full transition-colors whitespace-nowrap shrink-0 ${
              micStatus.active
                ? 'bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25'
                : 'bg-sky-500/15 text-sky-200 hover:bg-sky-500/25'
            }`}
            title="Configurer l'écoute acoustique sans câble via le micro de votre tablette"
          >
            <Mic className="w-3.5 h-3.5 shrink-0" />
            <span className="hidden xl:inline">
              {micStatus.active
                ? micStatus.calibrated
                  ? 'Micro actif · Calibré'
                  : 'Micro actif'
                : 'Micro sans câble'}
            </span>
            {micStatus.active && (
              <span className="w-7 h-1.5 rounded-full bg-black/40 overflow-hidden">
                <span
                  className="block h-full bg-emerald-400 transition-all duration-75"
                  style={{ width: `${Math.min(100, Math.round(micStatus.liveLevel * 100))}%` }}
                />
              </span>
            )}
          </button>
        )}
      </div>

      {/* Center: Mode & Hands sleek segmented tracks */}
      <div className="order-3 w-full max-w-full justify-center flex flex-wrap items-center gap-1 sm:gap-1.5 xl:gap-2 shrink-0 lg:order-2 lg:w-auto lg:justify-start">
        <div
          className="flex items-center p-0.5 rounded-full bg-black/30 border border-white/[0.06] backdrop-blur-md"
          role="group"
          aria-label="Mode de pratique"
        >
          {(
            [
              { id: 'free', label: 'Libre' },
              { id: 'listen', label: 'Écoute' },
              { id: 'wait', label: 'Attente' },
              { id: 'rhythm', label: 'Rythme' },
            ] as const
          ).map((m) => (
            <button
              key={m.id}
              type="button"
              onClick={() => onChangeMode(m.id)}
              className={`px-1.5 sm:px-2 xl:px-2.5 py-1.5 min-h-[32px] rounded-full text-xs font-semibold transition-all whitespace-nowrap shrink-0 ${
                practiceMode === m.id
                  ? m.id === 'free'
                    ? 'bg-gradient-to-b from-emerald-300 to-emerald-400 text-slate-950 shadow-[0_0_18px_-2px_rgba(52,211,153,0.6)]'
                    : 'bg-gradient-to-b from-sky-300 to-sky-400 text-slate-950 shadow-[0_0_18px_-2px_rgba(56,189,248,0.65)]'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              {m.label}
            </button>
          ))}
        </div>

        <div
          className="flex items-center p-0.5 rounded-full bg-black/30 border border-white/[0.06] backdrop-blur-md"
          role="group"
          aria-label="Sélection des mains"
        >
          {(
            [
              { id: 'left', label: 'MG', activeClass: 'bg-amber-400 text-slate-950 shadow-sm' },
              { id: 'both', label: '2 Mains', activeClass: 'bg-white text-slate-950 shadow-sm' },
              { id: 'right', label: 'MD', activeClass: 'bg-sky-400 text-slate-950 shadow-sm' },
            ] as const
          ).map((h) => (
            <button
              key={h.id}
              type="button"
              onClick={() => onChangeHand(h.id)}
              className={`px-1.5 sm:px-2 xl:px-2.5 py-1.5 min-h-[32px] rounded-full text-xs font-semibold transition-all whitespace-nowrap shrink-0 ${
                handMode === h.id
                  ? h.activeClass
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              {h.label}
            </button>
          ))}
        </div>
      </div>

      {/* Right: Clean icon-first workspace actions */}
      <div className="order-2 flex items-center gap-0.5 shrink-0 lg:order-3">
        <PWAInstallButton />

        <button
          type="button"
          onClick={onToggleSheetMusic}
          aria-pressed={showSheetMusic}
          aria-label="Partition"
          className={`flex items-center gap-1.5 px-2.5 py-1.5 min-h-[36px] rounded-full text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
            showSheetMusic
              ? 'bg-sky-500/20 text-sky-300'
              : 'text-slate-300 hover:bg-white/[0.07] hover:text-white'
          }`}
          title="Afficher la partition synchronisée (Sol / Fa)"
        >
          <FileMusic className="w-4 h-4" />
          <span className="hidden xl:inline">Partition</span>
        </button>

        <button
          type="button"
          onClick={onOpenEditor}
          aria-label="Retoucher"
          className="flex items-center gap-1.5 px-2.5 py-1.5 min-h-[36px] rounded-full text-xs font-medium text-slate-300 hover:bg-white/[0.07] hover:text-white transition-colors whitespace-nowrap shrink-0"
          title="Retoucher les notes"
        >
          <Wand2 className="w-4 h-4 text-amber-300" />
          <span className="hidden xl:inline">Retoucher</span>
        </button>

        <button
          type="button"
          onClick={onOpenScore}
          aria-label="Progrès"
          className="flex items-center gap-1.5 px-2.5 py-1.5 min-h-[36px] rounded-full text-xs font-medium text-slate-300 hover:bg-white/[0.07] hover:text-white transition-colors whitespace-nowrap shrink-0"
          title="Score, radar et progrès"
        >
          <BarChart3 className="w-4 h-4 text-emerald-400" />
          <span className="hidden xl:inline">Progrès</span>
        </button>

        <button
          type="button"
          onClick={onOpenSettings}
          className="flex items-center justify-center w-8 h-8 rounded-full text-slate-300 hover:bg-white/[0.07] hover:text-white transition-colors shrink-0"
          aria-label="Réglages"
          title="Réglages"
        >
          <SlidersHorizontal className="w-4 h-4" />
        </button>

        <button
          type="button"
          onClick={onLockScreen}
          className="flex items-center justify-center w-8 h-8 rounded-full text-slate-300 hover:bg-white/[0.07] hover:text-white transition-colors shrink-0"
          aria-label="Verrouiller l'écran"
          title="Verrouiller l'écran tactile sur le pupitre"
        >
          <Lock className="w-4 h-4" />
        </button>

        <button
          type="button"
          onClick={onToggleCollapse}
          className="flex items-center justify-center w-8 h-8 rounded-full text-slate-400 hover:bg-white/[0.07] hover:text-white transition-colors shrink-0"
          aria-label="Escamoter la barre d'outils"
          title="Escamoter la barre"
        >
          <ChevronUp className="w-4 h-4" />
        </button>
      </div>
    </header>
  );
};
