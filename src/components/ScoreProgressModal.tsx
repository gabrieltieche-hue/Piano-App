import React from 'react';
import { AlertTriangle, Award, Repeat, TrendingUp, X } from 'lucide-react';
import type { Piece, SessionRecord } from '../types/music';
import type { SessionSummary } from '../utils/practiceEngine';

interface ScoreProgressModalProps {
  piece: Piece;
  liveSummary: SessionSummary;
  history: SessionRecord[];
  onLoopMeasure: (measure: number) => void;
  onClose: () => void;
}

export const ScoreProgressModal: React.FC<ScoreProgressModalProps> = ({
  piece,
  liveSummary,
  history,
  onLoopMeasure,
  onClose,
}) => {
  const recentHistory = history.slice(-12);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-3 sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-label="Tableau de score et suivi des progrès"
    >
      <div className="w-full max-w-3xl max-h-[90vh] rounded-2xl liquid-glass-elevated flex flex-col overflow-hidden shadow-2xl">
        <div className="px-5 py-4 border-b border-white/10 flex items-center justify-between shrink-0">
          <div>
            <h2 className="text-lg font-semibold text-white">
              Score & Progrès — {piece.title}
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Bilan de votre séance, radar des mesures difficiles et évolution
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="h-10 w-10 rounded-xl bg-white/5 border border-white/10 text-slate-300 hover:text-white flex items-center justify-center"
            aria-label="Fermer le tableau de score"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto dark-scroll p-5 space-y-6">
          {/* 3 primary metrics */}
          <div className="grid grid-cols-3 gap-3">
            <div className="rounded-xl bg-white/5 border border-white/10 p-4">
              <div className="flex items-center gap-1.5 text-xs text-slate-400">
                <Award className="w-4 h-4 text-sky-400" />
                Précision globale
              </div>
              <div className="text-2xl font-bold text-white font-mono-tabular mt-1">
                {liveSummary.overallAccuracy}%
              </div>
              <div className="text-[11px] text-slate-400 font-mono-tabular mt-0.5">
                {liveSummary.notesHit} / {liveSummary.notesTotal} notes
              </div>
            </div>

            <div className="rounded-xl bg-white/5 border border-white/10 p-4">
              <div className="text-xs text-slate-400">Justesse des notes</div>
              <div className="text-2xl font-bold text-emerald-400 font-mono-tabular mt-1">
                {liveSummary.pitchAccuracy}%
              </div>
              <div className="text-[11px] text-slate-400 mt-0.5">
                Hauteur & lecture
              </div>
            </div>

            <div className="rounded-xl bg-white/5 border border-white/10 p-4">
              <div className="text-xs text-slate-400">Respect du rythme</div>
              <div className="text-2xl font-bold text-amber-300 font-mono-tabular mt-1">
                {liveSummary.rhythmAccuracy}%
              </div>
              <div className="text-[11px] text-slate-400 mt-0.5">
                Précision tempo
              </div>
            </div>
          </div>

          {/* Radar des mesures difficiles */}
          <div className="space-y-2.5">
            <div className="flex items-center gap-2 text-sm font-semibold text-white">
              <AlertTriangle className="w-4 h-4 text-amber-400" />
              Radar des mesures difficiles
            </div>

            {liveSummary.difficultMeasures.length === 0 ? (
              <div className="rounded-xl bg-white/[0.03] border border-white/10 p-4 text-xs text-slate-300">
                Aucune mesure problématique détectée sur cette séance. Jouez en mode Rythme ou Attente pour identifier automatiquement vos passages à retravailler.
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {liveSummary.difficultMeasures.slice(0, 6).map((item) => (
                  <div
                    key={item.measure}
                    className="rounded-xl bg-rose-500/10 border border-rose-400/25 px-3.5 py-2.5 flex items-center justify-between gap-2"
                  >
                    <div>
                      <div className="text-xs font-semibold text-white font-mono-tabular">
                        Mesure {item.measure}
                      </div>
                      <div className="text-[11px] text-rose-200 font-mono-tabular">
                        {item.errors} erreur{item.errors > 1 ? 's' : ''} / hésitation{item.errors > 1 ? 's' : ''}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        onLoopMeasure(item.measure);
                        onClose();
                      }}
                      className="px-3 py-1.5 rounded-lg bg-rose-500 hover:bg-rose-400 text-slate-950 text-xs font-semibold flex items-center gap-1"
                    >
                      <Repeat className="w-3.5 h-3.5" />
                      Boucler M{item.measure}
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Historique par morceau */}
          <div className="space-y-3">
            <div className="flex items-center gap-2 text-sm font-semibold text-white">
              <TrendingUp className="w-4 h-4 text-sky-400" />
              Historique sur ce morceau ({history.length} séance{history.length > 1 ? 's' : ''})
            </div>

            {recentHistory.length === 0 ? (
              <div className="rounded-xl bg-white/[0.03] border border-white/10 p-4 text-xs text-slate-400">
                Votre historique apparaîtra ici dès que vous aurez terminé ou enregistré une séance sur ce morceau.
              </div>
            ) : (
              <div className="rounded-xl bg-white/[0.03] border border-white/10 p-4 space-y-4">
                {/* Bar trend chart */}
                <div className="h-28 flex items-end gap-2">
                  {recentHistory.map((s) => (
                    <div
                      key={s.id}
                      className="flex-1 flex flex-col items-center justify-end gap-1 h-full"
                    >
                      <span className="text-[10px] font-mono-tabular text-slate-300">
                        {s.overallAccuracy}%
                      </span>
                      <div
                        className="w-full max-w-[32px] rounded-t-md bg-gradient-to-t from-sky-600 to-sky-400 transition-all"
                        style={{ height: `${Math.max(8, s.overallAccuracy * 0.72)}%` }}
                      />
                      <span className="text-[9px] font-mono-tabular text-slate-500">
                        {s.tempoPercent}%
                      </span>
                    </div>
                  ))}
                </div>

                {/* Chronological table */}
                <div className="divide-y divide-white/10 text-xs">
                  {[...recentHistory].reverse().slice(0, 5).map((s) => (
                    <div
                      key={s.id}
                      className="py-2 flex items-center justify-between gap-2 text-slate-300"
                    >
                      <span>
                        {new Date(s.date).toLocaleDateString('fr-FR', {
                          day: '2-digit',
                          month: 'short',
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </span>
                      <span className="text-slate-400">
                        {s.mode === 'rhythm'
                          ? 'Rythme'
                          : s.mode === 'wait'
                            ? 'Attente'
                            : s.mode === 'free'
                              ? 'Libre'
                              : 'Écoute'}
                        {' · '}
                        <span className="font-mono-tabular">{s.tempoPercent}%</span>
                      </span>
                      <span className="font-mono-tabular font-semibold text-sky-300">
                        {s.overallAccuracy}% ({s.notesHit}/{s.notesTotal})
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
