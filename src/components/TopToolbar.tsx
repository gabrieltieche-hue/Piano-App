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
          className="h-10 px-3.5 rounded-full bg-[#0B1121]/90 border border-white/15 text-slate-200 hover:text-white flex items-center gap-1.5 text-xs font-medium shadow-xl"
          aria-label="Verrouiller l'écran"
        >
          <Lock className="w-3.5 h-3.5" />
          Verrouiller
        </button>
        <button
          type="button"
          onClick={onToggleCollapse}
          className="h-10 px-3.5 rounded-full bg-[#0B1121]/90 border border-white/15 text-slate-200 hover:text-white flex items-center gap-1.5 text-xs font-medium shadow-xl"
          aria-label="Afficher la barre d'outils"
        >
          <ChevronDown className="w-4 h-4" />
          Outils
        </button>
      </div>
    );
  }

  return (
    <header className="w-full h-[54px] px-4 bg-[#060913]/95 border-b border-white/[0.07] flex items-center justify-between gap-4 overflow-x-auto dark-scroll shrink-0">
      {/* Left: Piece selector + Cable-free Mic / MIDI sensor */}
      <div className="flex items-center gap-3 min-w-0 shrink-0">
        <button
          type="button"
          onClick={onOpenLibrary}
          className="group flex items-center gap-2 py-1 pr-2 rounded-xl hover:bg-white/[0.06] transition-colors text-left max-w-[230px]"
          title="Ouvrir la bibliothèque et importer un morceau"
        >
          <div className="min-w-0">
            <div className="text-[13px] font-semibold text-white truncate flex items-center gap-1.5">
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
            className="flex items-center gap-1.5 text-xs font-medium px-3 py-1.5 rounded-full bg-emerald-500/15 text-emerald-300 whitespace-nowrap shrink-0"
            title={`Périphérique MIDI : ${midiStatus.deviceNames.join(', ')}`}
          >
            <Piano className="w-3.5 h-3.5" />
            <span>{midiStatus.isYamaha ? 'Yamaha USB ✓' : `${midiStatus.deviceNames[0]} ✓`}</span>
          </div>
        ) : (
          <button
            type="button"
            onClick={onOpenMicCalibration}
            className={`flex items-center gap-2 text-xs font-medium px-3 py-1.5 min-h-[36px] rounded-full transition-colors whitespace-nowrap shrink-0 ${
              micStatus.active
                ? 'bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25'
                : 'bg-sky-500/15 text-sky-200 hover:bg-sky-500/25'
            }`}
            title="Configurer l'écoute acoustique sans câble via le micro de votre tablette"
          >
            <Mic className="w-3.5 h-3.5 shrink-0" />
            <span>
              {micStatus.active
                ? micStatus.calibrated
                  ? 'Micro actif · Calibré'
                  : 'Micro actif'
                : 'Micro sans câble'}
            </span>
            {micStatus.active && (
              <span className="w-8 h-1.5 rounded-full bg-black/40 overflow-hidden">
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
      <div className="flex items-center gap-2.5 shrink-0">
        <div
          className="flex items-center p-1 rounded-full bg-white/[0.04]"
          role="group"
          aria-label="Mode de pratique"
        >
          {(
            [
              { id: 'listen', label: 'Écoute' },
              { id: 'wait', label: 'Attente' },
              { id: 'rhythm', label: 'Rythme' },
            ] as const
          ).map((m) => (
            <button
              key={m.id}
              type="button"
              onClick={() => onChangeMode(m.id)}
              className={`px-3.5 py-1.5 min-h-[32px] rounded-full text-xs font-semibold transition-all whitespace-nowrap shrink-0 ${
                practiceMode === m.id
                  ? 'bg-sky-400 text-slate-950 shadow-sm'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              {m.label}
            </button>
          ))}
        </div>

        <div
          className="flex items-center p-1 rounded-full bg-white/[0.04]"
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
              className={`px-3 py-1.5 min-h-[32px] rounded-full text-xs font-semibold transition-all whitespace-nowrap shrink-0 ${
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
      <div className="flex items-center gap-1 shrink-0">
        <PWAInstallButton />

        <button
          type="button"
          onClick={onToggleSheetMusic}
          aria-pressed={showSheetMusic}
          className={`flex items-center gap-1.5 px-3 py-1.5 min-h-[38px] rounded-full text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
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
          className="flex items-center gap-1.5 px-3 py-1.5 min-h-[38px] rounded-full text-xs font-medium text-slate-300 hover:bg-white/[0.07] hover:text-white transition-colors whitespace-nowrap shrink-0"
          title="Retoucher les notes"
        >
          <Wand2 className="w-4 h-4 text-amber-300" />
          <span className="hidden xl:inline">Retoucher</span>
        </button>

        <button
          type="button"
          onClick={onOpenScore}
          className="flex items-center gap-1.5 px-3 py-1.5 min-h-[38px] rounded-full text-xs font-medium text-slate-300 hover:bg-white/[0.07] hover:text-white transition-colors whitespace-nowrap shrink-0"
          title="Score, radar et progrès"
        >
          <BarChart3 className="w-4 h-4 text-emerald-400" />
          <span className="hidden xl:inline">Progrès</span>
        </button>

        <button
          type="button"
          onClick={onOpenSettings}
          className="flex items-center justify-center w-9 h-9 rounded-full text-slate-300 hover:bg-white/[0.07] hover:text-white transition-colors shrink-0"
          aria-label="Réglages"
          title="Réglages"
        >
          <SlidersHorizontal className="w-4 h-4" />
        </button>

        <button
          type="button"
          onClick={onLockScreen}
          className="flex items-center justify-center w-9 h-9 rounded-full text-slate-300 hover:bg-white/[0.07] hover:text-white transition-colors shrink-0"
          aria-label="Verrouiller l'écran"
          title="Verrouiller l'écran tactile sur le pupitre"
        >
          <Lock className="w-4 h-4" />
        </button>

        <button
          type="button"
          onClick={onToggleCollapse}
          className="flex items-center justify-center w-9 h-9 rounded-full text-slate-400 hover:bg-white/[0.07] hover:text-white transition-colors shrink-0"
          aria-label="Escamoter la barre d'outils"
          title="Escamoter la barre"
        >
          <ChevronUp className="w-4 h-4" />
        </button>
      </div>
    </header>
  );
};
