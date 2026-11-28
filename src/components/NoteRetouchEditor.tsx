import React, { useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Check,
  Hand as HandIcon,
  Plus,
  Scissors,
  Trash2,
  Volume2,
  X,
} from 'lucide-react';
import { audioEngine } from '../services/audioEngine';
import type { NoteEvent, Piece } from '../types/music';
import {
  applySplitPointToNotes,
  getBeatDurationSec,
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

const TIME_SIG_OPTIONS: { label: string; value: [number, number] }[] = [
  { label: '4/4', value: [4, 4] },
  { label: '3/4', value: [3, 4] },
  { label: '2/4', value: [2, 4] },
  { label: '3/8', value: [3, 8] },
  { label: '6/8', value: [6, 8] },
  { label: '2/2', value: [2, 2] },
];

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
  const [bpm, setBpm] = useState<number>(piece.bpm || 92);
  const [timeSignature, setTimeSignature] = useState<[number, number]>(
    piece.timeSignature || [4, 4]
  );
  const [addMode, setAddMode] = useState(false);
  const [addHand, setAddHand] = useState<'right' | 'left'>('right');
  const [title, setTitle] = useState(piece.title);

  const previewNoteAudio = (midi: number) => {
    audioEngine.unlock();
    audioEngine.playNote(`editor-${midi}`, midi, 92, 0.85, 0.55);
  };

  const selectedNote = useMemo(
    () => notes.find((n) => n.id === selectedId) ?? null,
    [notes, selectedId]
  );

  const measureDur = getMeasureDurationSec(bpm, timeSignature);
  const beatDur = getBeatDurationSec(bpm, timeSignature);
  const maxNoteEnd = notes.reduce((acc, n) => Math.max(acc, n.time + n.duration), 0);
  const totalSec = Math.max(measureDur * 2, maxNoteEnd + measureDur);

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
    const nextMidi = Math.max(21, Math.min(108, selectedNote.midi + deltaSemitones));
    updateNote(selectedNote.id, (n) => ({
      ...n,
      midi: nextMidi,
    }));
    previewNoteAudio(nextMidi);
  };

  const handleShiftTime = (deltaBeats: number) => {
    if (!selectedNote) return;
    const stepSec = beatDur * deltaBeats;
    updateNote(selectedNote.id, (n) => ({
      ...n,
      time: Math.max(0, n.time + stepSec),
    }));
  };

  const handleSetDurationBeats = (beats: number) => {
    if (!selectedNote) return;
    updateNote(selectedNote.id, (n) => ({
      ...n,
      duration: Math.max(0.08, beatDur * beats * 0.95),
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

    const rawTime = Math.max(0, x / pxPerSec);
    const snappedTime = Math.round((rawTime / beatDur) * 2) * (beatDur / 2);

    const rowIdx = Math.min(
      midiRows.length - 1,
      Math.max(0, Math.floor(y / rowHeight))
    );
    const midi = midiRows[rowIdx];

    const newNote: NoteEvent = {
      id: `edit-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      midi,
      time: snappedTime,
      duration: beatDur * 0.9,
      velocity: 88,
      hand: addHand,
      measure: 1,
    };
    setNotes((prev) => [...prev, newNote]);
    setSelectedId(newNote.id);
    setAddMode(false);
    previewNoteAudio(midi);
  };

  const handleSave = () => {
    const safeBpm = Math.max(25, Math.min(240, bpm || 92));
    const computed = recomputePieceMeasures(notes, safeBpm, timeSignature);
    const hasFingerings = computed.notes.some((n) => n.fingering !== undefined);
    onSavePiece({
      ...piece,
      title: title.trim() || piece.title,
      bpm: safeBpm,
      timeSignature,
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
          <div className="flex items-center gap-3 flex-wrap min-w-0">
            <h2 className="text-base font-semibold text-white whitespace-nowrap">
              Mini-éditeur tactile
            </h2>
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              aria-label="Titre du morceau"
              className="px-3 py-1.5 rounded-lg bg-white/5 border border-white/10 text-xs font-medium text-white w-44 sm:w-56 focus:outline-none focus:border-sky-400"
            />
            <label className="flex items-center gap-1.5 text-xs text-slate-300">
              <span>BPM</span>
              <input
                type="number"
                min={25}
                max={240}
                value={bpm}
                onChange={(e) => setBpm(Number(e.target.value) || 92)}
                aria-label="Tempo BPM du morceau"
                className="w-16 px-2 py-1 rounded-lg bg-white/5 border border-white/10 text-xs font-mono-tabular text-white focus:outline-none focus:border-sky-400"
              />
            </label>
            <label className="flex items-center gap-1.5 text-xs text-slate-300">
              <span>Mesure</span>
              <select
                value={`${timeSignature[0]}/${timeSignature[1]}`}
                onChange={(e) => {
                  const found = TIME_SIG_OPTIONS.find((o) => o.label === e.target.value);
                  if (found) setTimeSignature(found.value);
                }}
                aria-label="Signature rythmique"
                className="px-2 py-1 rounded-lg bg-[#0D1322] border border-white/15 text-xs font-mono-tabular text-white focus:outline-none focus:border-sky-400"
              >
                {TIME_SIG_OPTIONS.map((opt) => (
                  <option key={opt.label} value={opt.label}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </label>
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

        {/* Touch Action Toolbar */}
        <div className="px-4 py-2.5 bg-white/[0.03] border-b border-white/10 flex items-center justify-between gap-3 flex-wrap shrink-0">
          <div className="flex items-center gap-2 flex-wrap">
            {selectedNote ? (
              <>
                <button
                  type="button"
                  onClick={() => previewNoteAudio(selectedNote.midi)}
                  className="px-2.5 py-1.5 min-h-[36px] rounded-lg bg-sky-500/20 border border-sky-400/30 text-xs font-semibold text-sky-200 font-mono-tabular flex items-center gap-1.5"
                  title="Écouter cette note"
                >
                  <Volume2 className="w-3.5 h-3.5" />
                  {midiToSolfege(selectedNote.midi)} · M{selectedNote.measure}
                </button>

                <button
                  type="button"
                  onClick={handleToggleHand}
                  className="px-3 py-1.5 min-h-[36px] rounded-lg bg-white/10 hover:bg-white/15 text-xs font-semibold text-white flex items-center gap-1.5"
                >
                  <HandIcon className="w-3.5 h-3.5 text-sky-300" />
                  {selectedNote.hand === 'right' ? '→ MG' : '→ MD'}
                </button>

                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => handleShiftPitch(1)}
                    className="px-2 py-1.5 min-h-[36px] rounded-lg bg-white/5 border border-white/10 text-xs font-medium text-slate-200 hover:bg-white/10 flex items-center gap-0.5"
                  >
                    <ArrowUp className="w-3.5 h-3.5" />
                    ½
                  </button>
                  <button
                    type="button"
                    onClick={() => handleShiftPitch(-1)}
                    className="px-2 py-1.5 min-h-[36px] rounded-lg bg-white/5 border border-white/10 text-xs font-medium text-slate-200 hover:bg-white/10 flex items-center gap-0.5"
                  >
                    <ArrowDown className="w-3.5 h-3.5" />
                    ½
                  </button>
                  <button
                    type="button"
                    onClick={() => handleShiftPitch(2)}
                    className="px-2 py-1.5 min-h-[36px] rounded-lg bg-white/5 border border-white/10 text-xs font-medium text-slate-200 hover:bg-white/10"
                  >
                    +1 ligne
                  </button>
                  <button
                    type="button"
                    onClick={() => handleShiftPitch(-2)}
                    className="px-2 py-1.5 min-h-[36px] rounded-lg bg-white/5 border border-white/10 text-xs font-medium text-slate-200 hover:bg-white/10"
                  >
                    -1 ligne
                  </button>
                </div>

                {/* Duration selector */}
                <div className="flex items-center gap-1 bg-white/[0.04] rounded-lg p-0.5 border border-white/10">
                  {[
                    { label: 'Croche', beats: 0.5 },
                    { label: 'Noire', beats: 1 },
                    { label: 'Blanche', beats: 2 },
                    { label: 'Ronde', beats: 4 },
                  ].map((d) => (
                    <button
                      key={d.label}
                      type="button"
                      onClick={() => handleSetDurationBeats(d.beats)}
                      className="px-2 py-1 rounded-md text-[11px] font-medium text-slate-200 hover:bg-white/15"
                    >
                      {d.label}
                    </button>
                  ))}
                </div>

                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => handleShiftTime(-0.5)}
                    className="px-2 py-1.5 min-h-[36px] rounded-lg bg-white/5 border border-white/10 text-xs text-slate-300 hover:bg-white/10"
                  >
                    ← ½t
                  </button>
                  <button
                    type="button"
                    onClick={() => handleShiftTime(0.5)}
                    className="px-2 py-1.5 min-h-[36px] rounded-lg bg-white/5 border border-white/10 text-xs text-slate-300 hover:bg-white/10"
                  >
                    ½t →
                  </button>
                </div>

                <button
                  type="button"
                  onClick={handleDeleteSelected}
                  className="px-2.5 py-1.5 min-h-[36px] rounded-lg bg-rose-500/20 border border-rose-400/35 text-xs font-semibold text-rose-200 hover:bg-rose-500/30 flex items-center gap-1"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Suppr.
                </button>
              </>
            ) : (
              <span className="text-xs text-slate-400">
                Touchez une note pour l’écouter, changer sa durée, sa main ou sa hauteur.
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

          <div
            onClick={handleGridClick}
            style={{ width: gridWidth, height: gridHeight }}
            className={`relative shrink-0 ${addMode ? 'cursor-crosshair' : ''}`}
          >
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
                    previewNoteAudio(n.midi);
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
