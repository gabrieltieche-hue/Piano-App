import React, { useEffect, useRef, useState } from 'react';
import { CheckCircle2, Mic, MicOff, Volume2, X } from 'lucide-react';
import { micAudioInputService, type MicInputStatus } from '../services/micAudioInputService';
import type { CalibrationProfile } from '../utils/acousticPitchEngine';

interface CalibrationMicroModalProps {
  micStatus: MicInputStatus;
  onMicActivated: (status: MicInputStatus) => void;
  onMicStopped: () => void;
  onCalibrationSaved: (profile: CalibrationProfile) => void;
  onClose: () => void;
}

type CalibStep = 'idle' | 'silence' | 'piano' | 'done';

export const CalibrationMicroModal: React.FC<CalibrationMicroModalProps> = ({
  micStatus,
  onMicActivated,
  onMicStopped,
  onCalibrationSaved,
  onClose,
}) => {
  const [step, setStep] = useState<CalibStep>('idle');
  const [progress, setProgress] = useState(0);
  const [liveRms, setLiveRms] = useState(0);
  const [errorMsg, setErrorMsg] = useState<string | null>(micStatus.permissionError);
  const [sensitivity, setSensitivity] = useState<number>(
    micAudioInputService.getCalibration().sensitivity
  );

  const silenceSamplesRef = useRef<number[]>([]);
  const pianoSamplesRef = useRef<number[]>([]);
  const timerRef = useRef<number | null>(null);

  // Live VU meter polling while modal is open and mic is active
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
    if (micAudioInputService.isActive()) return true;
    const status = await micAudioInputService.start();
    onMicActivated(status);
    if (!status.active) {
      setErrorMsg(status.permissionError || 'Impossible d’accéder au microphone.');
      return false;
    }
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

  const liveBarPct = Math.min(100, Math.round(liveRms * 450));
  const calib = micAudioInputService.getCalibration();
  const engineInfo = micAudioInputService.getEngineInfo();

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-3 sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-label="Écoute sans câble par microphone"
    >
      <div className="w-full max-w-xl rounded-3xl liquid-glass-elevated shadow-2xl overflow-hidden flex flex-col">
        {/* Header */}
        <div className="px-6 py-5 border-b border-white/10 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="h-10 w-10 rounded-2xl bg-sky-500/15 border border-sky-400/30 flex items-center justify-center text-sky-300">
              <Mic className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base font-semibold text-white">
                Capteur micro sans câble
              </h2>
              <p className="text-xs text-slate-400">
                Audio brut sans filtrage Android · Guidé par la partition
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="h-10 w-10 rounded-full hover:bg-white/10 text-slate-400 hover:text-white flex items-center justify-center transition-colors"
            aria-label="Fermer la calibration micro"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-6 space-y-5 text-sm">
          {/* Placement tip */}
          <div className="rounded-2xl bg-white/[0.04] border border-white/10 p-4 text-xs text-slate-300 leading-relaxed">
            <strong className="text-white block mb-1">
              Positionnement sur votre Yamaha :
            </strong>
            Posez votre tablette sur le pupitre en veillant à ne pas obstruer le trou du microphone contre le rebord. Le détecteur neuronal écoute toutes les notes jouées en même temps et les compare à la partition : <strong>Attente</strong> et <strong>Rythme</strong> valident dès l’attaque, <strong>Libre</strong> et <strong>Écoute</strong> suivent vos accords.
          </div>

          {/* Detection engine actually running */}
          <div className="rounded-2xl bg-white/[0.03] border border-white/10 px-4 py-3 text-xs leading-relaxed">
            {engineInfo.engine === 'neural' ? (
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-emerald-300">
                <span className="h-2 w-2 shrink-0 rounded-full bg-emerald-400 animate-pulse" />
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
                {' · '}modèle piano 545 Ko · chargé à l’activation du micro.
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
                  {step === 'silence' && '1/2 · Restez silencieux 1,5 seconde…'}
                  {step === 'piano' && '2/2 · Jouez 2 ou 3 notes sur votre Yamaha !'}
                  {step === 'done' && 'Calibration terminée avec succès ✓'}
                </span>
                <span className="font-mono-tabular text-sky-300">{progress}%</span>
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
              onChange={(e) => handleSensitivityChange(Number(e.target.value))}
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
                Calibré · Seuil d’émergence +{calib.attackThresholdDb} dB au-dessus du bruit ambiant
              </span>
            </div>
          )}

          {/* Action buttons */}
          <div className="flex items-center justify-between gap-3 pt-2">
            {micStatus.active ? (
              <button
                type="button"
                onClick={() => {
                  micAudioInputService.stop();
                  onMicStopped();
                  setStep('idle');
                }}
                className="px-4 py-2.5 rounded-xl bg-white/5 hover:bg-white/10 text-xs font-medium text-rose-300 flex items-center gap-1.5 transition-colors"
              >
                <MicOff className="w-4 h-4" />
                Couper le micro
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
              className="px-5 py-2.5 rounded-xl bg-sky-500 hover:bg-sky-400 disabled:opacity-50 text-slate-950 text-xs font-semibold flex items-center gap-2 transition-colors shadow-lg shadow-sky-500/20"
            >
              <Mic className="w-4 h-4" />
              {step === 'done'
                ? 'Recalibrer (4 s)'
                : 'Lancer la calibration express (4 s)'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
