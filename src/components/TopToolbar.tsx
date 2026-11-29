import React from 'react';
import {
  BarChart3,
  Cable,
  ChevronDown,
  ChevronUp,
  FileMusic,
  ListMusic,
  Lock,
  Mic,
  Piano,
  SlidersHorizontal,
  Wand2,
} from 'lucide-react';
import type { HandSelection, InputMode, Piece, PracticeMode } from '../types/music';
import type { MicInputStatus } from '../services/micAudioInputService';
import type { MidiDeviceStatus } from '../services/webMidiService';
import { PWAInstallButton } from './PWAInstallButton';

interface TopToolbarProps {
  piece: Piece;
  inputMode: InputMode;
  midiStatus: MidiDeviceStatus;
  micStatus: MicInputStatus;
  practiceMode: PracticeMode;
  handMode: HandSelection;
  showSheetMusic: boolean;
  showMeasureRail: boolean;
  collapsed: boolean;
  onToggleCollapse: () => void;
  onChangeMode: (mode: PracticeMode) => void;
  onChangeHand: (hand: HandSelection) => void;
  onToggleSheetMusic: () => void;
  onToggleMeasureRail: () => void;
  onOpenLibrary: () => void;
  onOpenInputModal: () => void;
  onOpenEditor: () => void;
  onOpenSettings: () => void;
  onOpenScore: () => void;
  onLockScreen: () => void;
}

export const TopToolbar: React.FC<TopToolbarProps> = ({
  piece,
  inputMode,
  midiStatus,
  micStatus,
  practiceMode,
  handMode,
  showSheetMusic,
  showMeasureRail,
  collapsed,
  onToggleCollapse,
  onChangeMode,
  onChangeHand,
  onToggleSheetMusic,
  onToggleMeasureRail,
  onOpenLibrary,
  onOpenInputModal,
  onOpenEditor,
  onOpenSettings,
  onOpenScore,
  onLockScreen,
}) => {
  if (collapsed) {
    return (
      <div className="fixed top-2.5 right-3 z-30 flex items-center gap-2">
        <button
          type="button"
          onClick={onLockScreen}
          className="h-9 px-3 rounded-full glass-pill text-slate-200 hover:text-white flex items-center gap-1.5 text-xs font-medium shadow-xl whitespace-nowrap"
          aria-label="Verrouiller l'écran"
        >
          <Lock className="w-3.5 h-3.5" />
          Verrouiller
        </button>
        <button
          type="button"
          onClick={onToggleCollapse}
          className="h-9 px-3 rounded-full glass-pill text-slate-200 hover:text-white flex items-center gap-1.5 text-xs font-medium shadow-xl whitespace-nowrap"
          aria-label="Afficher la barre d'outils"
        >
          <ChevronDown className="w-4 h-4" />
          Outils
        </button>
      </div>
    );
  }

  const showMicBadge = inputMode === 'mic' && !midiStatus.connected;

  return (
    <header className="w-full h-11 px-2.5 sm:px-3 glass-bar flex items-center justify-between gap-2 shrink-0 overflow-x-auto no-scrollbar">
      {/* Zone 1: Brand + Piece + Input source (MIDI Cable by default) */}
      <div className="flex items-center gap-1.5 sm:gap-2 min-w-0 shrink-0">
        <div className="hidden xl:flex items-center gap-1.5 pr-0.5 select-none shrink-0">
          <span className="text-[15px] wordmark">midee</span>
          <span className="w-1.5 h-1.5 rounded-full bg-sky-300 wordmark-dot" />
        </div>

        <div className="hidden xl:block h-4 w-px bg-white/10 shrink-0" />

        <button
          type="button"
          onClick={onOpenLibrary}
          className="group flex items-center gap-1 py-1 px-1.5 rounded-lg hover:bg-white/[0.06] transition-colors text-left max-w-[130px] sm:max-w-[175px] xl:max-w-[220px] shrink-0"
          title={`${piece.title} — ${piece.composer} (ouvrir la bibliothèque)`}
        >
          <span className="text-xs sm:text-[13px] font-semibold text-white truncate">
            {piece.title}
          </span>
          <ChevronDown className="w-3.5 h-3.5 text-slate-400 group-hover:text-sky-300 shrink-0" />
        </button>

        <div className="h-4 w-px bg-white/10 shrink-0" />

        {midiStatus.connected ? (
          <button
            type="button"
            onClick={onOpenInputModal}
            className="flex items-center gap-1.5 text-xs font-medium px-2.5 py-1 min-h-[32px] rounded-full bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25 transition-colors whitespace-nowrap shrink-0"
            title={`Câble MIDI connecté : ${midiStatus.deviceNames.join(', ')}`}
          >
            <Piano className="w-3.5 h-3.5 shrink-0" />
            <span>
              {midiStatus.isYamaha ? 'Yamaha USB ✓' : `${midiStatus.deviceNames[0]} ✓`}
            </span>
          </button>
        ) : showMicBadge ? (
          <button
            type="button"
            onClick={onOpenInputModal}
            className={`flex items-center gap-1.5 text-xs font-medium px-2.5 py-1 min-h-[32px] rounded-full transition-colors whitespace-nowrap shrink-0 ${
              micStatus.active
                ? 'bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25'
                : 'bg-amber-500/15 text-amber-200 hover:bg-amber-500/25'
            }`}
            title="Mode microphone audio (cliquez pour régler ou repasser en Câble MIDI)"
          >
            <Mic className="w-3.5 h-3.5 shrink-0" />
            <span className="hidden md:inline">
              {micStatus.active ? 'Micro actif' : 'Mode Micro'}
            </span>
            {micStatus.active && (
              <span className="w-6 h-1.5 rounded-full bg-black/40 overflow-hidden">
                <span
                  className="block h-full bg-emerald-400 transition-all duration-75"
                  style={{
                    width: `${Math.min(100, Math.round(micStatus.liveLevel * 100))}%`,
                  }}
                />
              </span>
            )}
          </button>
        ) : (
          <button
            type="button"
            onClick={onOpenInputModal}
            className="flex items-center gap-1.5 text-xs font-medium px-2.5 py-1 min-h-[32px] rounded-full bg-sky-500/15 text-sky-200 hover:bg-sky-500/25 transition-colors whitespace-nowrap shrink-0"
            title="Entrée par défaut : Câble MIDI (USB-B vers USB-C / OTG). Cliquez pour vérifier ou passer en mode Micro."
          >
            <Cable className="w-3.5 h-3.5 shrink-0 text-sky-300" />
            <span className="hidden sm:inline">Câble MIDI</span>
          </button>
        )}
      </div>

      {/* Zone 2: Mode & Hands segmented controls (always single-row) */}
      <div className="flex items-center gap-1.5 shrink-0">
        <div
          className="flex items-center p-0.5 rounded-full bg-black/35 border border-white/[0.06]"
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
              className={`px-2 xl:px-2.5 py-1 min-h-[28px] rounded-full text-xs font-semibold transition-all whitespace-nowrap shrink-0 ${
                practiceMode === m.id
                  ? m.id === 'free'
                    ? 'bg-emerald-400 text-slate-950'
                    : 'bg-sky-400 text-slate-950'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              {m.label}
            </button>
          ))}
        </div>

        <div
          className="flex items-center p-0.5 rounded-full bg-black/35 border border-white/[0.06]"
          role="group"
          aria-label="Sélection des mains"
        >
          {(
            [
              { id: 'left', label: 'MG', activeClass: 'bg-amber-400 text-slate-950' },
              { id: 'both', label: '2M', activeClass: 'bg-white text-slate-950' },
              { id: 'right', label: 'MD', activeClass: 'bg-sky-400 text-slate-950' },
            ] as const
          ).map((h) => (
            <button
              key={h.id}
              type="button"
              onClick={() => onChangeHand(h.id)}
              className={`px-2 py-1 min-h-[28px] rounded-full text-xs font-semibold transition-all whitespace-nowrap shrink-0 ${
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

      {/* Zone 3: Compact Workspace Actions */}
      <div className="flex items-center gap-0.5 shrink-0">
        <PWAInstallButton />

        {practiceMode !== 'free' && (
          <button
            type="button"
            onClick={onToggleMeasureRail}
            aria-pressed={showMeasureRail}
            aria-label="Mesures et boucle"
            className={`flex items-center gap-1 px-2 py-1 min-h-[32px] rounded-full text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
              showMeasureRail
                ? 'bg-sky-500/20 text-sky-300'
                : 'text-slate-300 hover:bg-white/[0.07] hover:text-white'
            }`}
            title="Afficher ou masquer la barre des mesures et boucles A-B"
          >
            <ListMusic className="w-4 h-4" />
            <span className="hidden 2xl:inline">Mesures</span>
          </button>
        )}

        <button
          type="button"
          onClick={onToggleSheetMusic}
          aria-pressed={showSheetMusic}
          aria-label="Partition"
          className={`flex items-center gap-1 px-2 py-1 min-h-[32px] rounded-full text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
            showSheetMusic
              ? 'bg-sky-500/20 text-sky-300'
              : 'text-slate-300 hover:bg-white/[0.07] hover:text-white'
          }`}
          title="Afficher la partition synchronisée (Sol / Fa)"
        >
          <FileMusic className="w-4 h-4" />
          <span className="hidden 2xl:inline">Partition</span>
        </button>

        <button
          type="button"
          onClick={onOpenEditor}
          aria-label="Retoucher"
          className="flex items-center gap-1 px-2 py-1 min-h-[32px] rounded-full text-xs font-medium text-slate-300 hover:bg-white/[0.07] hover:text-white transition-colors whitespace-nowrap shrink-0"
          title="Retoucher les notes"
        >
          <Wand2 className="w-4 h-4 text-amber-300" />
          <span className="hidden 2xl:inline">Retoucher</span>
        </button>

        <button
          type="button"
          onClick={onOpenScore}
          aria-label="Progrès"
          className="flex items-center gap-1 px-2 py-1 min-h-[32px] rounded-full text-xs font-medium text-slate-300 hover:bg-white/[0.07] hover:text-white transition-colors whitespace-nowrap shrink-0"
          title="Score, radar et progrès"
        >
          <BarChart3 className="w-4 h-4 text-emerald-400" />
          <span className="hidden 2xl:inline">Progrès</span>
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
          title="Mode plein écran pupitre"
        >
          <ChevronUp className="w-4 h-4" />
        </button>
      </div>
    </header>
  );
};
