import React, { useRef, useState } from 'react';
import { LockOpen } from 'lucide-react';

interface LockOverlayProps {
  onUnlock: () => void;
}

/**
 * Prevents accidental screen taps while tablet rests on the Yamaha music stand.
 * Unlocks via double-tap OR 1.2s long-press on the padlock button.
 */
export const LockOverlay: React.FC<LockOverlayProps> = ({ onUnlock }) => {
  const [holdProgress, setHoldProgress] = useState(0);
  const lastTapRef = useRef<number>(0);
  const timerRef = useRef<number | null>(null);

  const startHold = () => {
    const now = Date.now();
    if (now - lastTapRef.current < 380) {
      // Double tap unlocked!
      cancelHold();
      onUnlock();
      return;
    }
    lastTapRef.current = now;

    const start = performance.now();
    const duration = 1100;
    const step = () => {
      const elapsed = performance.now() - start;
      const pct = Math.min(100, (elapsed / duration) * 100);
      setHoldProgress(pct);
      if (pct >= 100) {
        cancelHold();
        onUnlock();
      } else {
        timerRef.current = requestAnimationFrame(step);
      }
    };
    timerRef.current = requestAnimationFrame(step);
  };

  const cancelHold = () => {
    if (timerRef.current !== null) {
      cancelAnimationFrame(timerRef.current);
      timerRef.current = null;
    }
    setHoldProgress(0);
  };

  return (
    <div
      data-testid="lock-overlay"
      className="fixed inset-0 z-50 bg-transparent pointer-events-auto flex items-start justify-end p-4"
      aria-label="Écran verrouillé"
    >
      <div className="liquid-glass-elevated rounded-2xl p-3 flex items-center gap-3 shadow-2xl">
        <div className="text-xs text-slate-300 leading-snug">
          <div className="font-semibold text-white">Écran verrouillé</div>
          <div className="text-[11px] text-slate-400">
            Double-tap ou appui long pour déverrouiller
          </div>
        </div>

        <button
          type="button"
          onPointerDown={startHold}
          onPointerUp={cancelHold}
          onPointerCancel={cancelHold}
          onPointerLeave={cancelHold}
          onDoubleClick={onUnlock}
          className="relative h-12 w-12 rounded-xl bg-amber-400/20 border border-amber-400/50 text-amber-200 flex items-center justify-center hover:bg-amber-400/30 transition-colors"
          aria-label="Déverrouiller l'écran (double-tap ou appui long)"
        >
          <LockOpen className="w-5 h-5 relative z-10" />
          {holdProgress > 0 && (
            <span
              className="absolute bottom-0 left-0 right-0 bg-amber-400/40 rounded-b-xl transition-none"
              style={{ height: `${holdProgress}%` }}
            />
          )}
        </button>
      </div>
    </div>
  );
};
