import React, { useRef, useState } from 'react';
import {
  Camera,
  FileAudio,
  FileText,
  FolderOpen,
  Image as ImageIcon,
  Play,
  Trash2,
  Upload,
  Wand2,
  X,
} from 'lucide-react';
import type { Piece } from '../types/music';
import { parseMidiBuffer } from '../utils/midiParser';
import { parseMusicXmlOrMxlFile } from '../utils/musicXmlParser';
import { importImageLocally, importPdfLocally } from '../services/pdfImportService';

interface LibraryImportModalProps {
  pieces: Piece[];
  activePieceId: string;
  splitPoint: number;
  onSelectPiece: (piece: Piece) => void;
  onImportPiece: (piece: Piece, openEditorAfter: boolean) => void;
  onDeletePiece: (pieceId: string) => void;
  onClose: () => void;
}

const FORMAT_LABELS: Record<Piece['sourceFormat'], string> = {
  starter: 'Répertoire',
  midi: 'MIDI',
  musicxml: 'MusicXML',
  pdf: 'PDF local',
  image: 'Photo / OMR',
};

export const LibraryImportModal: React.FC<LibraryImportModalProps> = ({
  pieces,
  activePieceId,
  splitPoint,
  onSelectPiece,
  onImportPiece,
  onDeletePiece,
  onClose,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const cameraInputRef = useRef<HTMLInputElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);

  const [busyMessage, setBusyMessage] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [cameraActive, setCameraActive] = useState(false);

  const stopCamera = () => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    setCameraActive(false);
  };

  const handleClose = () => {
    stopCamera();
    onClose();
  };

  const processFile = async (file: File) => {
    setErrorMsg(null);
    const name = file.name.toLowerCase();

    try {
      if (name.endsWith('.mid') || name.endsWith('.midi')) {
        setBusyMessage('Analyse du fichier MIDI…');
        const buf = await file.arrayBuffer();
        const piece = parseMidiBuffer(buf, file.name, splitPoint);
        if (piece.notes.length === 0) {
          throw new Error('Aucune note jouable trouvée dans ce fichier MIDI.');
        }
        onImportPiece(piece, false);
        handleClose();
      } else if (
        name.endsWith('.musicxml') ||
        name.endsWith('.xml') ||
        name.endsWith('.mxl')
      ) {
        setBusyMessage('Lecture de la partition MusicXML…');
        const buf = await file.arrayBuffer();
        const piece = await parseMusicXmlOrMxlFile(buf, file.name, splitPoint);
        if (piece.notes.length === 0) {
          throw new Error('Aucune note trouvée dans ce fichier MusicXML.');
        }
        onImportPiece(piece, false);
        handleClose();
      } else if (name.endsWith('.pdf')) {
        setBusyMessage('Analyse optique locale du PDF sur votre tablette…');
        const result = await importPdfLocally(file, splitPoint);
        if (result.notesDetected === 0) {
          throw new Error(
            'Aucune portée ou note détectée dans ce PDF (essayez une page plus contrastée ou un fichier MusicXML/MIDI).'
          );
        }
        onImportPiece(result.piece, true);
        handleClose();
      } else if (
        name.endsWith('.png') ||
        name.endsWith('.jpg') ||
        name.endsWith('.jpeg') ||
        name.endsWith('.webp') ||
        file.type.startsWith('image/')
      ) {
        setBusyMessage('Reconnaissance optique locale de la photo…');
        const result = await importImageLocally(file, file.name, splitPoint);
        if (result.notesDetected === 0) {
          throw new Error(
            'Aucune portée ou note lisible sur cette photo. Cadrez bien les portées à plat avec un bon éclairage.'
          );
        }
        onImportPiece(result.piece, true);
        handleClose();
      } else {
        throw new Error(
          'Format non pris en charge. Utilisez .mid, .musicxml, .mxl, .pdf, .jpg ou .png.'
        );
      }
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Erreur lors de l’import du fichier.'
      );
    } finally {
      setBusyMessage(null);
    }
  };

  const startLiveCamera = async () => {
    setErrorMsg(null);
    if (!navigator.mediaDevices?.getUserMedia) {
      // Fallback to native Android camera file capture
      cameraInputRef.current?.click();
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'environment' },
      });
      streamRef.current = stream;
      setCameraActive(true);
      setTimeout(() => {
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          videoRef.current.play().catch(() => {});
        }
      }, 60);
    } catch {
      cameraInputRef.current?.click();
    }
  };

  const captureCameraFrame = async () => {
    const video = videoRef.current;
    if (!video) return;
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth || 1280;
    canvas.height = video.videoHeight || 720;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    stopCamera();

    setBusyMessage('Conversion locale de la partition photographiée…');
    try {
      const blob = await new Promise<Blob | null>((res) =>
        canvas.toBlob(res, 'image/jpeg', 0.92)
      );
      if (!blob) throw new Error('Capture photo impossible.');
      const res = await importImageLocally(
        blob,
        `Photo ${new Date().toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}`,
        splitPoint
      );
      if (res.notesDetected === 0) {
        throw new Error(
          'Aucune note détectée sur la photo. Placez la partition bien à plat sous un bon éclairage.'
        );
      }
      onImportPiece(res.piece, true);
      handleClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Erreur photo.');
    } finally {
      setBusyMessage(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-3 sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-label="Bibliothèque et import de partitions"
    >
      <div className="w-full max-w-4xl max-h-[90vh] rounded-2xl liquid-glass-elevated flex flex-col overflow-hidden shadow-2xl">
        {/* Header */}
        <div className="px-5 py-4 border-b border-white/10 flex items-center justify-between gap-4 shrink-0">
          <div>
            <h2 className="text-lg font-semibold text-white">
              Bibliothèque & Import local
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              100 % autonome sur votre tablette · MIDI, MusicXML/MXL, PDF ou Photo
            </p>
          </div>
          <button
            type="button"
            onClick={handleClose}
            className="h-10 w-10 rounded-xl bg-white/5 border border-white/10 text-slate-300 hover:text-white flex items-center justify-center"
            aria-label="Fermer la bibliothèque"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto dark-scroll p-5 space-y-6">
          {/* Live Camera Viewfinder if active */}
          {cameraActive && (
            <div className="rounded-xl bg-black border border-sky-400/30 p-3 space-y-3">
              <video
                ref={videoRef}
                playsInline
                muted
                className="w-full max-h-[260px] object-contain rounded-lg bg-black"
              />
              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={stopCamera}
                  className="px-4 py-2 rounded-xl bg-white/10 text-xs font-medium text-slate-200"
                >
                  Annuler
                </button>
                <button
                  type="button"
                  onClick={captureCameraFrame}
                  className="px-4 py-2 rounded-xl bg-sky-500 text-slate-950 text-xs font-semibold flex items-center gap-1.5"
                >
                  <Camera className="w-4 h-4" />
                  Capturer et convertir
                </button>
              </div>
            </div>
          )}

          {/* Import actions */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <input
              ref={fileInputRef}
              type="file"
              accept=".mid,.midi,.musicxml,.xml,.mxl,.pdf,image/*"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) processFile(file);
                e.target.value = '';
              }}
            />
            <input
              ref={cameraInputRef}
              type="file"
              accept="image/*"
              capture="environment"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) processFile(file);
                e.target.value = '';
              }}
            />

            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={Boolean(busyMessage)}
              className="flex items-center gap-3 p-4 rounded-xl bg-sky-500/15 border border-sky-400/30 hover:bg-sky-500/25 transition-colors text-left"
            >
              <div className="h-10 w-10 rounded-xl bg-sky-500/20 text-sky-300 flex items-center justify-center shrink-0">
                <Upload className="w-5 h-5" />
              </div>
              <div>
                <div className="text-sm font-semibold text-white">
                  Importer un fichier
                </div>
                <div className="text-[11px] text-slate-300">
                  MIDI, MusicXML, MXL ou PDF
                </div>
              </div>
            </button>

            <button
              type="button"
              onClick={startLiveCamera}
              disabled={Boolean(busyMessage)}
              className="flex items-center gap-3 p-4 rounded-xl bg-amber-500/15 border border-amber-400/30 hover:bg-amber-500/25 transition-colors text-left"
            >
              <div className="h-10 w-10 rounded-xl bg-amber-500/20 text-amber-300 flex items-center justify-center shrink-0">
                <Camera className="w-5 h-5" />
              </div>
              <div>
                <div className="text-sm font-semibold text-white">
                  Photo / Caméra
                </div>
                <div className="text-[11px] text-slate-300">
                  Photographier une partition papier
                </div>
              </div>
            </button>

            <button
              type="button"
              onClick={() => cameraInputRef.current?.click()}
              disabled={Boolean(busyMessage)}
              className="flex items-center gap-3 p-4 rounded-xl bg-white/5 border border-white/10 hover:bg-white/10 transition-colors text-left"
            >
              <div className="h-10 w-10 rounded-xl bg-white/10 text-slate-200 flex items-center justify-center shrink-0">
                <ImageIcon className="w-5 h-5" />
              </div>
              <div>
                <div className="text-sm font-semibold text-white">
                  Image JPG / PNG
                </div>
                <div className="text-[11px] text-slate-300">
                  Conversion locale + retouche tactile
                </div>
              </div>
            </button>
          </div>

          {busyMessage && (
            <div className="rounded-xl bg-sky-500/15 border border-sky-400/30 px-4 py-3 text-xs font-medium text-sky-200">
              {busyMessage}
            </div>
          )}

          {errorMsg && (
            <div className="rounded-xl bg-rose-500/15 border border-rose-400/35 px-4 py-3 text-xs font-medium text-rose-200">
              {errorMsg}
            </div>
          )}

          {/* Saved pieces list */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-200">
                Morceaux enregistrés ({pieces.length})
              </h3>
            </div>

            <div className="divide-y divide-white/10 rounded-xl border border-white/10 bg-white/[0.02]">
              {pieces.map((p) => {
                const isActive = p.id === activePieceId;
                return (
                  <div
                    key={p.id}
                    className={`p-3.5 flex items-center justify-between gap-3 ${
                      isActive ? 'bg-sky-500/10' : ''
                    }`}
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="h-10 w-10 rounded-xl bg-white/5 border border-white/10 flex items-center justify-center text-sky-300 shrink-0">
                        {p.sourceFormat === 'midi' ? (
                          <FileAudio className="w-5 h-5" />
                        ) : p.sourceFormat === 'pdf' ? (
                          <FileText className="w-5 h-5" />
                        ) : (
                          <FolderOpen className="w-5 h-5" />
                        )}
                      </div>
                      <div className="min-w-0">
                        <div className="text-sm font-semibold text-white truncate">
                          {p.title}
                        </div>
                        <div className="text-xs text-slate-400 flex items-center gap-1.5 flex-wrap">
                          <span>{p.composer}</span>
                          <span aria-hidden="true">·</span>
                          <span>{FORMAT_LABELS[p.sourceFormat]}</span>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono-tabular">
                            {p.totalMeasures} mes.
                          </span>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono-tabular">{p.bpm} BPM</span>
                          {p.lastTempoPercent && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="text-sky-300 font-mono-tabular">
                                Réglage {p.lastTempoPercent}%
                              </span>
                            </>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => {
                          onSelectPiece(p);
                          handleClose();
                        }}
                        className="px-3 py-2 min-h-[38px] rounded-xl bg-sky-500 hover:bg-sky-400 text-slate-950 text-xs font-semibold flex items-center gap-1.5 transition-colors"
                      >
                        <Play className="w-3.5 h-3.5" />
                        Ouvrir
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          onImportPiece(p, true);
                          handleClose();
                        }}
                        className="p-2 min-h-[38px] min-w-[38px] rounded-xl bg-white/5 border border-white/10 text-amber-300 hover:bg-white/10 flex items-center justify-center"
                        aria-label={`Retoucher ${p.title}`}
                        title="Retoucher les notes"
                      >
                        <Wand2 className="w-4 h-4" />
                      </button>

                      {pieces.length > 1 && (
                        <button
                          type="button"
                          onClick={() => onDeletePiece(p.id)}
                          className="p-2 min-h-[38px] min-w-[38px] rounded-xl bg-white/5 border border-white/10 text-rose-300 hover:bg-rose-500/20 flex items-center justify-center"
                          aria-label={`Supprimer ${p.title}`}
                          title="Supprimer ce morceau"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
