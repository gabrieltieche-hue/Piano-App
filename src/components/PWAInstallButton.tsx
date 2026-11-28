import React, { useState } from 'react';
import { Download } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';

export const PWAInstallButton: React.FC = () => {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  if (isInstalled) {
    return null;
  }

  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={install}
        className="flex items-center gap-1.5 rounded-lg bg-sky-500/20 border border-sky-400/35 px-3 py-1.5 min-h-[38px] text-xs font-semibold text-sky-200 hover:bg-sky-500/30 transition-colors whitespace-nowrap shrink-0"
        title="Installer l'application en plein écran sur votre tablette"
      >
        <Download className="w-3.5 h-3.5" />
        Installer
      </button>
    );
  }

  if (isIOS) {
    return (
      <>
        <button
          type="button"
          onClick={() => setShowIOSGuide(true)}
          className="flex items-center gap-1.5 rounded-lg border border-white/15 bg-white/5 px-3 py-1.5 min-h-[38px] text-xs font-medium text-slate-200 hover:bg-white/10 transition-colors whitespace-nowrap shrink-0"
        >
          <Download className="w-3.5 h-3.5" />
          Installer
        </button>

        {showIOSGuide && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4">
            <div className="w-full max-w-sm rounded-2xl liquid-glass-elevated p-6 shadow-2xl">
              <h3 className="text-base font-semibold text-white">
                Installer sur l’écran d’accueil
              </h3>
              <p className="mt-2 text-sm text-slate-300 leading-relaxed">
                1. Touchez le bouton <strong>Partager</strong> dans Safari.
                <br />
                2. Sélectionnez <strong>Sur l’écran d’accueil</strong> pour ouvrir Midee Piano sans barre de navigateur.
              </p>
              <button
                type="button"
                onClick={() => setShowIOSGuide(false)}
                className="mt-4 w-full rounded-xl bg-sky-500 py-2.5 text-sm font-semibold text-slate-950 hover:bg-sky-400 transition-colors"
              >
                Fermer
              </button>
            </div>
          </div>
        )}
      </>
    );
  }

  return null;
};
