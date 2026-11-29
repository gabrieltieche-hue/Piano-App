import React, { useEffect, useRef, useState } from 'react';
import {
  Cable,
  CheckCircle2,
  Mic,
  MicOff,
  Piano,
  RefreshCw,
  Volume2,
  X,
} from 'lucide-react';
import {
  micAudioInputService,
  type MicInputStatus,
} from '../services/micAudioInputService';
import type { MidiDeviceStatus } from '../services/webMidiService';
import type { InputMode } from '../types/music';
import type { CalibrationProfile } from '../utils/acousticPitchEngine';

interface CalibrationMicroModalProps {
  inputMode: InputMode;
  midiStatus: MidiDeviceStatus;
  micStatus: MicInputStatus;
  onSelectInputMode: (mode: InputMode) => void;
  onRefreshMidi: () => Promise<void>;
  onMicActivated: (status: MicInputStatus) => void;
  onMicStopped: () => void;
  onCalibrationSaved: (profile: CalibrationProfile) => void;
  onClose: () => void;
}

type CalibStep = 'idle' | 'silence' | 'piano' | 'done';

export const CalibrationMicroModal: React.FC<CalibrationMicroModalProps> = ({
  inputMode,
  midiStatus,
  micStatus,
  onSelectInputMode,
  onRefreshMidi,
  onMicActivated,
  onMicStopped,
  onCalibrationSaved,
  onClose,
}) => {
  const [activeTab, setActiveTab] = useState<InputMode>(inputMode);
  const [step, setStep] = useState<CalibStep>('idle');
  const [progress, setProgress] = useState(0);
  const [liveRms, setLiveRms] = useState(0);
  const [errorMsg, setErrorMsg] = useState<string | null>(
    micStatus.permissionError
  );
  const [sensitivity, setSensitivity] = useState<number>(
    micAudioInputService.getCalibration().sensitivity
  );
  const [scanningMidi, setScanningMidi] = useState(false);

  const silenceSamplesRef = useRef<number[]>([]);
  const pianoSamplesRef = useRef<number[]>([]);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    if (!micStatus.active) return;
    const interval = window.setInterval(() => {
      setLiveRms(micAudioInputService.sampleCurrentRms());
    }, 60);
    return () => window.clearInterval(interval);
  }, [micStatus.active]);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearInterval(timerRef.current);
      }
    };
  }, []);

  const ensureMicRunning = async (): Promise<boolean> => {
    setErrorMsg(null);
    if (micAudioInputService.isActive()) {
      onSelectInputMode('mic');
      return true;
    }
    const status = await micAudioInputService.start();
    onMicActivated(status);
    if (!status.active) {
      setErrorMsg(
        status.permissionError || 'Impossible d’accéder au microphone.'
      );
      return false;
    }
    onSelectInputMode('mic');
    return true;
  };

  const startExpressCalibration = async () => {
    const ok = await ensureMicRunning();
    if (!ok) return;

    silenceSamplesRef.current = [];
    pianoSamplesRef.current = [];
    setStep('silence');
    setProgress(0);

    const silenceDurationMs = 1500;
    const pianoDurationMs = 2600;
    const startTs = performance.now();

    if (timerRef.current !== null) window.clearInterval(timerRef.current);

    timerRef.current = window.setInterval(() => {
      const elapsed = performance.now() - startTs;
      const rms = micAudioInputService.sampleCurrentRms();
      setLiveRms(rms);

      if (elapsed < silenceDurationMs) {
        silenceSamplesRef.current.push(rms);
        setProgress(Math.round((elapsed / silenceDurationMs) * 100));
      } else if (elapsed < silenceDurationMs + pianoDurationMs) {
        setStep('piano');
        pianoSamplesRef.current.push(rms);
        const pElapsed = elapsed - silenceDurationMs;
        setProgress(Math.round((pElapsed / pianoDurationMs) * 100));
      } else {
        if (timerRef.current !== null) {
          window.clearInterval(timerRef.current);
          timerRef.current = null;
        }
        const profile = micAudioInputService.finalizeCalibration(
          silenceSamplesRef.current,
          pianoSamplesRef.current,
          sensitivity
        );
        onCalibrationSaved(profile);
        setStep('done');
        setProgress(100);
      }
    }, 45);
  };

  const handleSensitivityChange = (val: number) => {
    setSensitivity(val);
    const updated = micAudioInputService.setSensitivity(val);
    onCalibrationSaved(updated);
  };

  const handleMidiRescan = async () => {
    setScanningMidi(true);
    try {
      await onRefreshMidi();
    } finally {
      setScanningMidi(false);
    }
  };

  const liveBarPct = Math.min(100, Math.round(liveRms * 450));
  const calib = micAudioInputService.getCalibration();
  const engineInfo = micAudioInputService.getEngineInfo();

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-3 sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-label="Source d'entrée piano et calibration"
    >
      <div className="w-full max-w-xl rounded-3xl liquid-glass-elevated shadow-2xl overflow-hidden flex flex-col max-h-[92vh]">
        {/* Header */}
        <div className="px-6 py-4 border-b border-white/10 flex items-center justify-between shrink-0">
          <div className="flex items-center gap-3">
            <div className="h-10 w-10 rounded-2xl bg-sky-500/15 border border-sky-400/30 flex items-center justify-center text-sky-300">
              {activeTab === 'midi' ? (
                <Cable className="w-5 h-5" />
              ) : (
                <Mic className="w-5 h-5" />
              )}
            </div>
            <div>
              <h2 className="text-base font-semibold text-white">
                Connexion au piano
              </h2>
              <p className="text-xs text-slate-400">
                Câble MIDI par défaut · Mode micro audio disponible sans câble
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="h-10 w-10 rounded-full hover:bg-white/10 text-slate-400 hover:text-white flex items-center justify-center transition-colors"
            aria-label="Fermer la fenêtre de connexion"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Source switcher */}
        <div className="px-6 pt-4 shrink-0">
          <div className="grid grid-cols-2 gap-1.5 p-1 rounded-2xl bg-black/40 border border-white/10">
            <button
              type="button"
              onClick={() => setActiveTab('midi')}
              className={`py-2 px-3 rounded-xl text-xs font-semibold flex items-center justify-center gap-2 transition-colors ${
                activeTab === 'midi'
                  ? 'bg-sky-400 text-slate-950'
                  : 'text-slate-300 hover:text-white'
              }`}
            >
              <Cable className="w-4 h-4" />
              <span>Câble MIDI (Défaut)</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('mic')}
              className={`py-2 px-3 rounded-xl text-xs font-semibold flex items-center justify-center gap-2 transition-colors ${
                activeTab === 'mic'
                  ? 'bg-sky-400 text-slate-950'
                  : 'text-slate-300 hover:text-white'
              }`}
            >
              <Mic className="w-4 h-4" />
              <span>Micro audio (Sans câble)</span>
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="p-6 space-y-4 text-sm overflow-y-auto dark-scroll">
          {activeTab === 'midi' ? (
            <>
              <div
                className={`rounded-2xl border p-4 text-xs leading-relaxed ${
                  midiStatus.connected
                    ? 'bg-emerald-500/10 border-emerald-400/30 text-emerald-200'
                    : 'bg-white/[0.04] border-white/10 text-slate-300'
                }`}
              >
                <div className="flex items-center gap-2 font-semibold text-sm mb-1.5">
                  <Piano className="w-4 h-4 text-sky-300" />
                  <span>
                    {midiStatus.connected
                      ? `Clavier MIDI connecté : ${midiStatus.deviceNames.join(', ')}`
                      : midiStatus.supported
                        ? 'En attente d’un câble MIDI USB…'
                        : 'Web MIDI non pris en charge par ce navigateur'}
                  </span>
                </div>
                <p className="text-slate-300">
                  {midiStatus.connected
                    ? 'Liaison directe active : précision à 100 %, latence nulle, polyphonie illimitée et pédale de sustain (CC 64) reconnue.'
                    : 'Branchez simplement votre piano numérique à votre tablette ou ordinateur avec un câble USB-B vers USB-C (ou un adaptateur USB-OTG). La détection est immédiate dès le branchement.'}
                </p>
              </div>

              <div className="rounded-2xl bg-white/[0.03] border border-white/10 p-4 text-xs text-slate-300 space-y-2">
                <div className="font-semibold text-white">
                  Pourquoi le câble MIDI est le mode par défaut :
                </div>
                <p className="text-slate-400 leading-relaxed">
                  Un câble USB transmet chaque note et la pédale de sustain numériquement sans erreur, même dans les morceaux rapides à deux mains. Le microphone reste disponible dans l’onglet voisin pour les morceaux lents sans câble.
                </p>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                <button
                  type="button"
                  onClick={handleMidiRescan}
                  disabled={scanningMidi}
                  className="px-4 py-2.5 rounded-xl bg-white/5 hover:bg-white/10 text-xs font-medium text-slate-200 flex items-center gap-2 transition-colors"
                >
                  <RefreshCw
                    className={`w-4 h-4 text-sky-400 ${scanningMidi ? 'animate-spin' : ''}`}
                  />
                  Actualiser la détection MIDI
                </button>

                <button
                  type="button"
                  onClick={() => {
                    if (micAudioInputService.isActive()) {
                      micAudioInputService.stop();
                      onMicStopped();
                    }
                    onSelectInputMode('midi');
                    onClose();
                  }}
                  className="px-5 py-2.5 rounded-xl bg-sky-400 hover:bg-sky-300 text-slate-950 text-xs font-semibold flex items-center gap-2 transition-colors"
                >
                  <CheckCircle2 className="w-4 h-4" />
                  {inputMode === 'midi'
                    ? 'Continuer en Câble MIDI'
                    : 'Revenir au Câble MIDI (défaut)'}
                </button>
              </div>
            </>
          ) : (
            <>
              {/* Placement tip */}
              <div className="rounded-2xl bg-white/[0.04] border border-white/10 p-4 text-xs text-slate-300 leading-relaxed">
                <strong className="text-white block mb-1">
                  Mode audio sans câble (idéal morceaux lents / modérés) :
                </strong>
                Posez votre tablette sur le pupitre sans obstruer le micro. PitchPlease écoute sans filtre bloquant et valide dès l’attaque en <strong>Attente</strong> et <strong>Rythme</strong>. Pour les morceaux rapides à deux mains avec pédale, préférez le câble MIDI.
              </div>

              {/* Detection engine actually running */}
              <div className="rounded-2xl bg-white/[0.03] border border-white/10 px-4 py-3 text-xs leading-relaxed">
                {engineInfo.engine === 'neural' ? (
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-emerald-300">
                    <span className="font-semibold">Détection neuronale active</span>
                    <span className="text-emerald-200/70">
                      {engineInfo.modelLabel
                        ? `modèle ${engineInfo.modelLabel}`
                        : 'modèle piano'}
                      {engineInfo.kernel ? ` · ${engineInfo.kernel}` : ''}
                      {engineInfo.latencyMs ? ` · ${engineInfo.latencyMs} ms` : ''}
                      {engineInfo.cpuLoad > 0
                        ? ` · ${Math.round(engineInfo.cpuLoad * 100)} % CPU audio`
                        : ''}
                    </span>
                  </div>
                ) : engineInfo.engine === 'dsp' ? (
                  <div className="text-amber-300">
                    <span className="font-semibold">Repli spectral (DSP).</span>{' '}
                    <span className="text-amber-200/70">
                      Le détecteur neuronal n’a pas pu démarrer
                      {engineInfo.fallbackReason
                        ? ` : ${engineInfo.fallbackReason}`
                        : '.'}
                    </span>
                  </div>
                ) : (
                  <div className="text-slate-400">
                    Détecteur neuronal{' '}
                    <strong className="text-slate-200">PitchPlease</strong> prêt
                    {' · '}modèle piano chargé à l’activation du micro.
                  </div>
                )}
              </div>

              {/* Live VU Meter */}
              <div className="space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="text-slate-300 flex items-center gap-1.5">
                    <Volume2 className="w-4 h-4 text-sky-400" />
                    Niveau capté en direct
                  </span>
                  <span className="font-mono-tabular text-slate-400">
                    {micStatus.active
                      ? `Flux brut · ${(micStatus.sampleRate / 1000).toFixed(1)} kHz`
                      : 'Micro en veille'}
                  </span>
                </div>
                <div className="h-3 w-full rounded-full bg-white/5 overflow-hidden border border-white/10">
                  <div
                    className="h-full rounded-full bg-gradient-to-r from-emerald-400 via-sky-400 to-amber-400 transition-all duration-75"
                    style={{ width: `${liveBarPct}%` }}
                  />
                </div>
              </div>

              {/* Calibration Progress */}
              {step !== 'idle' && (
                <div className="rounded-2xl bg-sky-500/10 border border-sky-400/25 p-4 space-y-2">
                  <div className="flex items-center justify-between text-xs font-semibold">
                    <span className="text-sky-200">
                      {step === 'silence' &&
                        '1/2 · Restez silencieux 1,5 seconde…'}
                      {step === 'piano' &&
                        '2/2 · Jouez 2 ou 3 notes sur votre piano !'}
                      {step === 'done' && 'Calibration terminée avec succès ✓'}
                    </span>
                    <span className="font-mono-tabular text-sky-300">
                      {progress}%
                    </span>
                  </div>
                  <div className="h-2 w-full rounded-full bg-black/40 overflow-hidden">
                    <div
                      className="h-full bg-sky-400 transition-all duration-75"
                      style={{ width: `${progress}%` }}
                    />
                  </div>
                </div>
              )}

              {errorMsg && (
                <div className="rounded-xl bg-rose-500/15 border border-rose-400/30 px-4 py-3 text-xs text-rose-200">
                  {errorMsg}
                </div>
              )}

              {/* Sensitivity slider */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="text-slate-300">Sensibilité de détection</span>
                  <span className="font-mono-tabular font-semibold text-white">
                    {sensitivity.toFixed(1)}×
                  </span>
                </div>
                <input
                  type="range"
                  min={0.5}
                  max={2.0}
                  step={0.1}
                  value={sensitivity}
                  onChange={(e) =>
                    handleSensitivityChange(Number(e.target.value))
                  }
                  className="w-full accent-sky-400"
                />
                <div className="flex justify-between text-[11px] text-slate-500">
                  <span>Pièce bruyante</span>
                  <span>Équilibré</span>
                  <span>Jeu très doux</span>
                </div>
              </div>

              {micStatus.calibrated && (
                <div className="flex items-center gap-2 text-xs text-emerald-300">
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  <span>
                    Calibré · Seuil d’émergence +{calib.attackThresholdDb} dB
                    au-dessus du bruit ambiant
                  </span>
                </div>
              )}

              {/* Action buttons */}
              <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                {micStatus.active ? (
                  <button
                    type="button"
                    onClick={() => {
                      micAudioInputService.stop();
                      onMicStopped();
                      onSelectInputMode('midi');
                      setStep('idle');
                    }}
                    className="px-4 py-2.5 rounded-xl bg-white/5 hover:bg-white/10 text-xs font-medium text-rose-300 flex items-center gap-1.5 transition-colors"
                  >
                    <MicOff className="w-4 h-4" />
                    Couper le micro (Câble MIDI)
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={ensureMicRunning}
                    className="px-4 py-2.5 rounded-xl bg-white/5 hover:bg-white/10 text-xs font-medium text-slate-200 flex items-center gap-1.5 transition-colors"
                  >
                    <Mic className="w-4 h-4 text-sky-400" />
                    Activer sans calibrer
                  </button>
                )}

                <button
                  type="button"
                  onClick={startExpressCalibration}
                  disabled={step === 'silence' || step === 'piano'}
                  className="px-5 py-2.5 rounded-xl bg-sky-400 hover:bg-sky-300 disabled:opacity-50 text-slate-950 text-xs font-semibold flex items-center gap-2 transition-colors"
                >
                  <Mic className="w-4 h-4" />
                  {step === 'done'
                    ? 'Recalibrer (4 s)'
                    : 'Calibrer le micro (4 s)'}
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
