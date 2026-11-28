import React, { useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Check,
  Hand as HandIcon,
  Plus,
  Scissors,
  Trash2,
  X,
} from 'lucide-react';
import type { NoteEvent, Piece } from '../types/music';
import {
  applySplitPointToNotes,
  getMeasureDurationSec,
  recomputePieceMeasures,
} from '../utils/practiceEngine';
import { midiToSolfege } from '../utils/solfege';

interface NoteRetouchEditorProps {
  piece: Piece;
  rightHandColor: string;
  leftHandColor: string;
  onSavePiece: (updated: Piece) => void;
  onClose: () => void;
}

export const NoteRetouchEditor: React.FC<NoteRetouchEditorProps> = ({
  piece,
  rightHandColor,
  leftHandColor,
  onSavePiece,
  onClose,
}) => {
  const [notes, setNotes] = useState<NoteEvent[]>(() => [...piece.notes]);
  const [selectedId, setSelectedId] = useState<string | null>(
    piece.notes[0]?.id ?? null
  );
  const [splitPoint, setSplitPoint] = useState<number>(piece.splitPoint || 60);
  const [addMode, setAddMode] = useState(false);
  const [addHand, setAddHand] = useState<'right' | 'left'>('right');
  const [title, setTitle] = useState(piece.title);

  const selectedNote = useMemo(
    () => notes.find((n) => n.id === selectedId) ?? null,
    [notes, selectedId]
  );

  const measureDur = getMeasureDurationSec(piece.bpm, piece.timeSignature);
  const totalSec = Math.max(measureDur * 2, piece.duration + measureDur);

  // Pitch window for editor piano-roll (covers notes + generous padding)
  const { minMidi, maxMidi } = useMemo(() => {
    if (notes.length === 0) return { minMidi: 48, maxMidi: 76 };
    let lo = 108;
    let hi = 21;
    for (const n of notes) {
      if (n.midi < lo) lo = n.midi;
      if (n.midi > hi) hi = n.midi;
    }
    return {
      minMidi: Math.max(21, lo - 4),
      maxMidi: Math.min(108, hi + 4),
    };
  }, [notes]);

  const midiRows = useMemo(() => {
    const arr: number[] = [];
    for (let m = maxMidi; m >= minMidi; m--) arr.push(m);
    return arr;
  }, [minMidi, maxMidi]);

  const rowHeight = 20;
  const pxPerSec = 140;
  const gridWidth = Math.max(760, Math.ceil(totalSec * pxPerSec));
  const gridHeight = midiRows.length * rowHeight;

  const updateNote = (id: string, updater: (n: NoteEvent) => NoteEvent) => {
    setNotes((prev) => prev.map((n) => (n.id === id ? updater(n) : n)));
  };

  const handleToggleHand = () => {
    if (!selectedNote) return;
    updateNote(selectedNote.id, (n) => ({
      ...n,
      hand: n.hand === 'right' ? 'left' : 'right',
    }));
  };

  const handleShiftPitch = (deltaSemitones: number) => {
    if (!selectedNote) return;
    updateNote(selectedNote.id, (n) => ({
      ...n,
      midi: Math.max(21, Math.min(108, n.midi + deltaSemitones)),
    }));
  };

  const handleShiftTime = (deltaBeats: number) => {
    if (!selectedNote) return;
    const stepSec = (60 / Math.max(20, piece.bpm)) * deltaBeats;
    updateNote(selectedNote.id, (n) => ({
      ...n,
      time: Math.max(0, n.time + stepSec),
    }));
  };

  const handleDeleteSelected = () => {
    if (!selectedNote) return;
    const next = notes.filter((n) => n.id !== selectedNote.id);
    setNotes(next);
    setSelectedId(next[0]?.id ?? null);
  };

  const handleApplyGlobalSplit = () => {
    setNotes((prev) => applySplitPointToNotes(prev, splitPoint));
  };

  const handleGridClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!addMode) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;

    const quarterSec = 60 / Math.max(20, piece.bpm);
    const rawTime = Math.max(0, x / pxPerSec);
    const snappedTime = Math.round((rawTime / quarterSec) * 2) * (quarterSec / 2);

    const rowIdx = Math.min(
      midiRows.length - 1,
      Math.max(0, Math.floor(y / rowHeight))
    );
    const midi = midiRows[rowIdx];

    const newNote: NoteEvent = {
      id: `edit-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      midi,
      time: snappedTime,
      duration: quarterSec * 0.9,
      velocity: 88,
      hand: addHand,
      measure: 1,
    };
    setNotes((prev) => [...prev, newNote]);
    setSelectedId(newNote.id);
    setAddMode(false);
  };

  const handleSave = () => {
    const computed = recomputePieceMeasures(notes, piece.bpm, piece.timeSignature);
    const hasFingerings = computed.notes.some((n) => n.fingering !== undefined);
    onSavePiece({
      ...piece,
      title: title.trim() || piece.title,
      updatedAt: Date.now(),
      splitPoint,
      totalMeasures: computed.totalMeasures,
      duration: computed.duration,
      hasFingerings,
      notes: computed.notes,
    });
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-2 sm:p-5"
      role="dialog"
      aria-modal="true"
      aria-label="Mini-éditeur tactile de retouche des notes"
    >
      <div className="w-full max-w-6xl h-[92vh] rounded-2xl liquid-glass-elevated flex flex-col overflow-hidden shadow-2xl">
        {/* Header */}
        <div className="px-4 py-3 border-b border-white/10 flex items-center justify-between gap-3 flex-wrap shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <h2 className="text-base font-semibold text-white whitespace-nowrap">
              Mini-éditeur tactile
            </h2>
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              aria-label="Titre du morceau"
              className="px-3 py-1.5 rounded-lg bg-white/5 border border-white/10 text-xs font-medium text-white w-48 sm:w-64 focus:outline-none focus:border-sky-400"
            />
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onClose}
              className="px-3 py-2 min-h-[38px] rounded-xl bg-white/5 border border-white/10 text-xs font-medium text-slate-300 hover:text-white flex items-center gap-1"
            >
              <X className="w-4 h-4" />
              Annuler
            </button>
            <button
              type="button"
              onClick={handleSave}
              className="px-4 py-2 min-h-[38px] rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-semibold flex items-center gap-1.5"
            >
              <Check className="w-4 h-4" />
              Enregistrer ({notes.length} notes)
            </button>
          </div>
        </div>

        {/* Touch Action Toolbar for selected note & split point */}
        <div className="px-4 py-2.5 bg-white/[0.03] border-b border-white/10 flex items-center justify-between gap-3 flex-wrap shrink-0">
          <div className="flex items-center gap-2 flex-wrap">
            {selectedNote ? (
              <>
                <span className="text-xs font-semibold text-white font-mono-tabular px-2">
                  {midiToSolfege(selectedNote.midi)} · M{selectedNote.measure}
                </span>

                <button
                  type="button"
                  onClick={handleToggleHand}
                  className="px-3 py-1.5 min-h-[36px] rounded-lg bg-white/10 hover:bg-white/15 text-xs font-semibold text-white flex items-center gap-1.5"
                >
                  <HandIcon className="w-3.5 h-3.5 text-sky-300" />
                  {selectedNote.hand === 'right'
                    ? 'Basculer → Main Gauche'
                    : 'Basculer → Main Droite'}
                </button>

                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => handleShiftPitch(1)}
                    className="px-2.5 py-1.5 min-h-[36px] rounded-lg bg-white/5 border border-white/10 text-xs font-medium text-slate-200 hover:bg-white/10 flex items-center gap-1"
                    title="Monter d'un demi-ton"
                  >
                    <ArrowUp className="w-3.5 h-3.5" />
                    +½ ton
                  </button>
                  <button
                    type="button"
                    onClick={() => handleShiftPitch(-1)}
                    className="px-2.5 py-1.5 min-h-[36px] rounded-lg bg-white/5 border border-white/10 text-xs font-medium text-slate-200 hover:bg-white/10 flex items-center gap-1"
                    title="Descendre d'un demi-ton"
                  >
                    <ArrowDown className="w-3.5 h-3.5" />
                    -½ ton
                  </button>
                  <button
                    type="button"
                    onClick={() => handleShiftPitch(2)}
                    className="px-2.5 py-1.5 min-h-[36px] rounded-lg bg-white/5 border border-white/10 text-xs font-medium text-slate-200 hover:bg-white/10"
                    title="Monter d'une ligne/ton"
                  >
                    +1 ligne
                  </button>
                  <button
                    type="button"
                    onClick={() => handleShiftPitch(-2)}
                    className="px-2.5 py-1.5 min-h-[36px] rounded-lg bg-white/5 border border-white/10 text-xs font-medium text-slate-200 hover:bg-white/10"
                    title="Descendre d'une ligne/ton"
                  >
                    -1 ligne
                  </button>
                </div>

                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => handleShiftTime(-0.5)}
                    className="px-2 py-1.5 min-h-[36px] rounded-lg bg-white/5 border border-white/10 text-xs text-slate-300 hover:bg-white/10"
                  >
                    ← ½ temps
                  </button>
                  <button
                    type="button"
                    onClick={() => handleShiftTime(0.5)}
                    className="px-2 py-1.5 min-h-[36px] rounded-lg bg-white/5 border border-white/10 text-xs text-slate-300 hover:bg-white/10"
                  >
                    ½ temps →
                  </button>
                </div>

                <button
                  type="button"
                  onClick={handleDeleteSelected}
                  className="px-3 py-1.5 min-h-[36px] rounded-lg bg-rose-500/20 border border-rose-400/35 text-xs font-semibold text-rose-200 hover:bg-rose-500/30 flex items-center gap-1"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Supprimer
                </button>
              </>
            ) : (
              <span className="text-xs text-slate-400">
                Touchez une note sur la grille pour modifier sa main, sa hauteur ou la supprimer.
              </span>
            )}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setAddMode((v) => !v)}
              className={`px-3 py-1.5 min-h-[36px] rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-colors ${
                addMode
                  ? 'bg-sky-500 text-slate-950'
                  : 'bg-white/5 border border-white/10 text-slate-200 hover:bg-white/10'
              }`}
            >
              <Plus className="w-3.5 h-3.5" />
              {addMode ? 'Touchez la grille pour poser' : 'Ajouter une note'}
            </button>

            {addMode && (
              <button
                type="button"
                onClick={() => setAddHand((h) => (h === 'right' ? 'left' : 'right'))}
                className="px-2.5 py-1.5 min-h-[36px] rounded-lg bg-white/10 text-xs font-semibold text-white"
              >
                {addHand === 'right' ? 'Main Droite' : 'Main Gauche'}
              </button>
            )}
          </div>
        </div>

        {/* Global Split Point Tool */}
        <div className="px-4 py-2 bg-[#070B16] border-b border-white/10 flex items-center justify-between gap-4 flex-wrap shrink-0">
          <div className="flex items-center gap-3 text-xs text-slate-300">
            <Scissors className="w-3.5 h-3.5 text-amber-300" />
            <span>
              Point de coupure MD / MG :{' '}
              <strong className="text-white font-mono-tabular">
                {midiToSolfege(splitPoint)}
              </strong>
            </span>
            <input
              type="range"
              min={36}
              max={84}
              value={splitPoint}
              onChange={(e) => setSplitPoint(Number(e.target.value))}
              aria-label="Curseur point de coupure"
              className="w-36 accent-amber-400"
            />
            <button
              type="button"
              onClick={handleApplyGlobalSplit}
              className="px-3 py-1 rounded-lg bg-amber-500/20 border border-amber-400/35 text-amber-200 text-xs font-medium hover:bg-amber-500/30"
            >
              Appliquer la coupure
            </button>
          </div>
        </div>

        {/* Piano-roll grid */}
        <div className="flex-1 overflow-auto dark-scroll relative flex bg-[#050811]">
          {/* Sticky left pitch labels */}
          <div className="sticky left-0 z-20 w-14 shrink-0 bg-[#080D1B] border-r border-white/10">
            {midiRows.map((m) => (
              <div
                key={m}
                style={{ height: rowHeight }}
                className={`px-1.5 flex items-center justify-end text-[10px] font-mono-tabular border-b border-white/[0.04] ${
                  m === splitPoint
                    ? 'bg-amber-500/20 text-amber-300 font-bold'
                    : m % 12 === 0
                      ? 'text-slate-200 font-semibold'
                      : 'text-slate-500'
                }`}
              >
                {midiToSolfege(m)}
              </div>
            ))}
          </div>

          {/* Note canvas grid */}
          <div
            onClick={handleGridClick}
            style={{ width: gridWidth, height: gridHeight }}
            className={`relative shrink-0 ${addMode ? 'cursor-crosshair' : ''}`}
          >
            {/* Row lines */}
            {midiRows.map((m, idx) => (
              <div
                key={m}
                style={{ top: idx * rowHeight, height: rowHeight }}
                className={`absolute left-0 right-0 border-b ${
                  m === splitPoint
                    ? 'border-amber-400/40 bg-amber-400/[0.04]'
                    : 'border-white/[0.04]'
                }`}
              />
            ))}

            {/* Measure vertical dividers */}
            {Array.from({ length: Math.ceil(totalSec / measureDur) }, (_, i) => (
              <div
                key={i}
                style={{ left: i * measureDur * pxPerSec }}
                className="absolute top-0 bottom-0 border-l border-white/15 pointer-events-none"
              >
                <span className="text-[10px] font-mono-tabular text-slate-400 pl-1 pt-0.5 block">
                  M{i + 1}
                </span>
              </div>
            ))}

            {/* Notes */}
            {notes.map((n) => {
              const rowIdx = maxMidi - n.midi;
              if (rowIdx < 0 || rowIdx >= midiRows.length) return null;
              const isSelected = n.id === selectedId;
              const bg = n.hand === 'right' ? rightHandColor : leftHandColor;

              return (
                <button
                  key={n.id}
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setSelectedId(n.id);
                    setAddMode(false);
                  }}
                  style={{
                    left: n.time * pxPerSec,
                    top: rowIdx * rowHeight + 2,
                    width: Math.max(18, n.duration * pxPerSec),
                    height: rowHeight - 4,
                    backgroundColor: bg,
                  }}
                  className={`absolute rounded-md px-1 text-[10px] font-bold text-slate-950 flex items-center justify-center truncate transition-transform ${
                    isSelected ? 'ring-2 ring-white scale-[1.04] z-10' : 'opacity-90'
                  }`}
                >
                  {midiToSolfege(n.midi, { includeOctave: false })}
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
};
