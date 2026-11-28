import React from 'react';
import { X } from 'lucide-react';
import type { PracticeSettings, VisualIntensity } from '../types/music';
import { midiToSolfege } from '../utils/solfege';

interface SettingsDrawerProps {
  settings: PracticeSettings;
  splitPoint: number;
  hasFingeringsInPiece: boolean;
  onUpdateSettings: (patch: Partial<PracticeSettings>) => void;
  onChangeSplitPoint: (midi: number) => void;
  onApplySplitPointToPiece: (midi: number) => void;
  onClose: () => void;
}

const COLOR_SWATCHES = [
  { label: 'Cyan Opale', hex: '#38BDF8' },
  { label: 'Ambre Or', hex: '#F59E0B' },
  { label: 'Émeraude', hex: '#34D399' },
  { label: 'Lavande', hex: '#A78BFA' },
  { label: 'Corail', hex: '#FB7185' },
  { label: 'Glacier', hex: '#E2E8F0' },
];

export const SettingsDrawer: React.FC<SettingsDrawerProps> = ({
  settings,
  splitPoint,
  hasFingeringsInPiece,
  onUpdateSettings,
  onChangeSplitPoint,
  onApplySplitPointToPiece,
  onClose,
}) => {
  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/70"
      role="dialog"
      aria-modal="true"
      aria-label="Réglages de l'atelier"
    >
      <div className="w-full max-w-md h-full liquid-glass-elevated border-l border-white/15 flex flex-col shadow-2xl">
        <div className="px-5 py-4 border-b border-white/10 flex items-center justify-between shrink-0">
          <h2 className="text-base font-semibold text-white">
            Réglages de la séance
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="h-10 w-10 rounded-xl bg-white/5 border border-white/10 text-slate-300 hover:text-white flex items-center justify-center"
            aria-label="Fermer les réglages"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto dark-scroll p-5 space-y-6 text-sm">
          {/* 1. Clavier & Repères Do Ré Mi */}
          <section className="space-y-3">
            <h3 className="text-xs font-semibold text-slate-400 tracking-wide">
              Clavier & Repères Do Ré Mi
            </h3>

            <div className="flex items-center justify-between gap-2">
              <span className="text-slate-200">Plage du clavier</span>
              <div className="flex p-1 rounded-xl bg-white/5 border border-white/10">
                <button
                  type="button"
                  onClick={() => onUpdateSettings({ keyboardZoomMode: '88' })}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold ${
                    settings.keyboardZoomMode === '88'
                      ? 'bg-sky-500 text-slate-950'
                      : 'text-slate-300'
                  }`}
                >
                  88 touches
                </button>
                <button
                  type="button"
                  onClick={() => onUpdateSettings({ keyboardZoomMode: 'auto' })}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold ${
                    settings.keyboardZoomMode === 'auto'
                      ? 'bg-sky-500 text-slate-950'
                      : 'text-slate-300'
                  }`}
                >
                  Zoom auto
                </button>
              </div>
            </div>

            <label className="flex items-center justify-between gap-3 py-1 cursor-pointer">
              <span className="text-slate-200">Noms Do Ré Mi sur les barres</span>
              <input
                type="checkbox"
                checked={settings.showNoteNamesOnBars}
                onChange={(e) =>
                  onUpdateSettings({ showNoteNamesOnBars: e.target.checked })
                }
                className="w-5 h-5 accent-sky-400 rounded"
              />
            </label>

            <label className="flex items-center justify-between gap-3 py-1 cursor-pointer">
              <span className="text-slate-200">Noms Do Ré Mi sur les touches</span>
              <input
                type="checkbox"
                checked={settings.showNoteNamesOnKeys}
                onChange={(e) =>
                  onUpdateSettings({ showNoteNamesOnKeys: e.target.checked })
                }
                className="w-5 h-5 accent-sky-400 rounded"
              />
            </label>

            <label className="flex items-center justify-between gap-3 py-1 cursor-pointer">
              <div>
                <div className="text-slate-200">Doigtés (1 à 5)</div>
                <div className="text-[11px] text-slate-400">
                  {hasFingeringsInPiece
                    ? 'Présents dans ce morceau'
                    : 'Aucun doigté dans ce fichier (jamais inventés)'}
                </div>
              </div>
              <input
                type="checkbox"
                checked={settings.showFingerings}
                onChange={(e) =>
                  onUpdateSettings({ showFingerings: e.target.checked })
                }
                className="w-5 h-5 accent-sky-400 rounded"
              />
            </label>
          </section>

          <hr className="border-white/10" />

          {/* 2. Couleurs MD / MG & Intensité visuelle */}
          <section className="space-y-3">
            <h3 className="text-xs font-semibold text-slate-400 tracking-wide">
              Couleurs & Ambiance lumineuse
            </h3>

            <div className="space-y-1.5">
              <div className="text-xs text-slate-300">Couleur Main Droite</div>
              <div className="flex items-center gap-2">
                {COLOR_SWATCHES.map((sw) => (
                  <button
                    key={`rh-${sw.hex}`}
                    type="button"
                    onClick={() => onUpdateSettings({ rightHandColor: sw.hex })}
                    aria-label={`Main Droite ${sw.label}`}
                    style={{ backgroundColor: sw.hex }}
                    className={`w-7 h-7 rounded-full transition-transform ${
                      settings.rightHandColor === sw.hex
                        ? 'ring-2 ring-white scale-110'
                        : 'opacity-70 hover:opacity-100'
                    }`}
                  />
                ))}
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="text-xs text-slate-300">Couleur Main Gauche</div>
              <div className="flex items-center gap-2">
                {COLOR_SWATCHES.map((sw) => (
                  <button
                    key={`lh-${sw.hex}`}
                    type="button"
                    onClick={() => onUpdateSettings({ leftHandColor: sw.hex })}
                    aria-label={`Main Gauche ${sw.label}`}
                    style={{ backgroundColor: sw.hex }}
                    className={`w-7 h-7 rounded-full transition-transform ${
                      settings.leftHandColor === sw.hex
                        ? 'ring-2 ring-white scale-110'
                        : 'opacity-70 hover:opacity-100'
                    }`}
                  />
                ))}
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="text-xs text-slate-300">Intensité des effets</div>
              <div className="grid grid-cols-3 gap-1.5 p-1 rounded-xl bg-white/5 border border-white/10">
                {(
                  [
                    { id: 'full', label: 'Complet' },
                    { id: 'subtle', label: 'Discret' },
                    { id: 'minimal', label: 'Épuré' },
                  ] as { id: VisualIntensity; label: string }[]
                ).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => onUpdateSettings({ visualIntensity: item.id })}
                    className={`py-2 rounded-lg text-xs font-semibold transition-colors ${
                      settings.visualIntensity === item.id
                        ? 'bg-sky-500 text-slate-950'
                        : 'text-slate-300 hover:text-white'
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>
          </section>

          <hr className="border-white/10" />

          {/* 3. Mains, Séparation & Accompagnement */}
          <section className="space-y-3">
            <h3 className="text-xs font-semibold text-slate-400 tracking-wide">
              Séparation & Accompagnement
            </h3>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs">
                <span className="text-slate-200">Point de séparation (Split)</span>
                <span className="font-mono-tabular font-semibold text-amber-300">
                  {midiToSolfege(splitPoint)}
                </span>
              </div>
              <div className="flex items-center gap-2">
                <input
                  type="range"
                  min={36}
                  max={84}
                  value={splitPoint}
                  onChange={(e) => onChangeSplitPoint(Number(e.target.value))}
                  className="flex-1 accent-amber-400"
                />
                <button
                  type="button"
                  onClick={() => onApplySplitPointToPiece(splitPoint)}
                  className="px-2.5 py-1.5 rounded-lg bg-white/10 text-xs font-medium text-white hover:bg-white/15 whitespace-nowrap"
                >
                  Appliquer
                </button>
              </div>
            </div>

            <label className="flex items-center justify-between gap-3 py-1 cursor-pointer">
              <div>
                <div className="text-slate-200">Accompagnement de l’autre main</div>
                <div className="text-[11px] text-slate-400">
                  Joue en fond l’autre main quand vous ne travaillez qu’une main
                </div>
              </div>
              <input
                type="checkbox"
                checked={settings.otherHandAccompaniment}
                onChange={(e) =>
                  onUpdateSettings({ otherHandAccompaniment: e.target.checked })
                }
                className="w-5 h-5 accent-sky-400 rounded"
              />
            </label>

            {settings.otherHandAccompaniment && (
              <div className="space-y-1">
                <div className="flex items-center justify-between text-xs text-slate-300">
                  <span>Volume de l’autre main</span>
                  <span className="font-mono-tabular">
                    {Math.round(settings.otherHandVolume * 100)}%
                  </span>
                </div>
                <input
                  type="range"
                  min={10}
                  max={100}
                  value={Math.round(settings.otherHandVolume * 100)}
                  onChange={(e) =>
                    onUpdateSettings({ otherHandVolume: Number(e.target.value) / 100 })
                  }
                  className="w-full accent-sky-400"
                />
              </div>
            )}
          </section>

          <hr className="border-white/10" />

          {/* 4. Attente stricte, Boucles & Lisibilité */}
          <section className="space-y-3">
            <h3 className="text-xs font-semibold text-slate-400 tracking-wide">
              Mode Attente, Boucles & Lisibilité
            </h3>

            <label className="flex items-center justify-between gap-3 py-1 cursor-pointer">
              <div>
                <div className="text-slate-200">Exiger le maintien des notes longues</div>
                <div className="text-[11px] text-slate-400">
                  Blanches et rondes doivent rester tenues pendant que l’autre main joue
                </div>
              </div>
              <input
                type="checkbox"
                checked={settings.waitRequireHold}
                onChange={(e) =>
                  onUpdateSettings({ waitRequireHold: e.target.checked })
                }
                className="w-5 h-5 accent-sky-400 rounded"
              />
            </label>

            <div className="space-y-1">
              <div className="flex items-center justify-between text-xs text-slate-300">
                <span>Tolérance d’accord (Attente)</span>
                <span className="font-mono-tabular">{settings.waitChordToleranceMs} ms</span>
              </div>
              <input
                type="range"
                min={40}
                max={240}
                step={10}
                value={settings.waitChordToleranceMs}
                onChange={(e) =>
                  onUpdateSettings({ waitChordToleranceMs: Number(e.target.value) })
                }
                className="w-full accent-sky-400"
              />
            </div>

            <label className="flex items-center justify-between gap-3 py-1 cursor-pointer">
              <span className="text-slate-200">Pré-compte (1, 2, 3, 4) avant boucle</span>
              <input
                type="checkbox"
                checked={settings.preCountEnabled}
                onChange={(e) =>
                  onUpdateSettings({ preCountEnabled: e.target.checked })
                }
                className="w-5 h-5 accent-sky-400 rounded"
              />
            </label>

            <div className="space-y-1">
              <div className="flex items-center justify-between text-xs text-slate-300">
                <span>Pause entre chaque boucle</span>
                <span className="font-mono-tabular">{settings.loopPauseSeconds} s</span>
              </div>
              <input
                type="range"
                min={0}
                max={4}
                step={0.5}
                value={settings.loopPauseSeconds}
                onChange={(e) =>
                  onUpdateSettings({ loopPauseSeconds: Number(e.target.value) })
                }
                className="w-full accent-sky-400"
              />
            </div>

            <div className="space-y-1">
              <div className="flex items-center justify-between text-xs text-slate-300">
                <span>Vitesse de chute (espacement vertical)</span>
                <span className="font-mono-tabular">
                  {settings.fallSpeedMultiplier.toFixed(1)}×
                </span>
              </div>
              <input
                type="range"
                min={0.5}
                max={2.5}
                step={0.1}
                value={settings.fallSpeedMultiplier}
                onChange={(e) =>
                  onUpdateSettings({ fallSpeedMultiplier: Number(e.target.value) })
                }
                className="w-full accent-sky-400"
              />
            </div>

            <div className="space-y-1">
              <div className="flex items-center justify-between text-xs text-slate-300">
                <div>
                  <div>Compensation latence audio Android</div>
                  <div className="text-[11px] text-slate-400">
                    Anticipe le son sur le visuel (40–100 ms sur haut-parleurs tablette)
                  </div>
                </div>
                <span className="font-mono-tabular text-sky-300">
                  {settings.audioLatencyMs} ms
                </span>
              </div>
              <input
                type="range"
                min={0}
                max={200}
                step={5}
                value={settings.audioLatencyMs}
                onChange={(e) =>
                  onUpdateSettings({ audioLatencyMs: Number(e.target.value) })
                }
                className="w-full accent-sky-400"
              />
            </div>
          </section>
        </div>
      </div>
    </div>
  );
};
