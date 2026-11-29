import React, { useEffect, useRef } from 'react';
import type { Hand, VisualIntensity } from '../types/music';
import type { KeyboardRange } from '../utils/solfege';

interface VirtualKeyboardProps {
  layout: KeyboardRange;
  activeHeldMidis: Set<number>;
  expectedHandByMidi: Map<number, Hand>;
  expectedWaitMidis: Set<number>;
  expectedHoldMidis: Set<number>;
  rightHandColor: string;
  leftHandColor: string;
  showNoteNamesOnKeys: boolean;
  visualIntensity: VisualIntensity;
  sustainDown: boolean;
  onPressKey: (midi: number) => void;
  onReleaseKey: (midi: number) => void;
}

export const VirtualKeyboard: React.FC<VirtualKeyboardProps> = ({
  layout,
  activeHeldMidis,
  expectedHandByMidi,
  expectedWaitMidis,
  expectedHoldMidis,
  rightHandColor,
  leftHandColor,
  showNoteNamesOnKeys,
  visualIntensity,
  sustainDown,
  onPressKey,
  onReleaseKey,
}) => {
  const activePointersRef = useRef<Map<number, number>>(new Map());

  const whiteKeys = layout.keys.filter((k) => !k.isBlack);
  const blackKeys = layout.keys.filter((k) => k.isBlack);
  const totalWhite = layout.totalWhiteKeys;

  const getKeyHighlightColor = (midi: number): string | null => {
    const isPressed = activeHeldMidis.has(midi);
    const isAttack = expectedWaitMidis.has(midi);
    const isHold = expectedHoldMidis.has(midi);
    const hand = expectedHandByMidi.get(midi);
    if (isPressed || isAttack || isHold) {
      return hand === 'left' ? leftHandColor : rightHandColor;
    }
    return null;
  };

  const handleDown = (e: React.PointerEvent, midi: number) => {
    e.stopPropagation();
    try {
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    } catch {
      // Synthetic or mouse-emulated pointer events may lack an active native pointerId
    }
    activePointersRef.current.set(e.pointerId, midi);
    onPressKey(midi);
  };

  const releaseAllPointers = () => {
    if (activePointersRef.current.size === 0) return;
    const midis = Array.from(activePointersRef.current.values());
    activePointersRef.current.clear();
    for (const m of midis) {
      onReleaseKey(m);
    }
  };

  useEffect(() => {
    const onBlur = () => releaseAllPointers();
    window.addEventListener('blur', onBlur);
    return () => window.removeEventListener('blur', onBlur);
  });

  const handleUp = (e: React.PointerEvent) => {
    e.stopPropagation();
    const midi = activePointersRef.current.get(e.pointerId);
    if (midi !== undefined) {
      activePointersRef.current.delete(e.pointerId);
      try {
        if ((e.currentTarget as HTMLElement).hasPointerCapture?.(e.pointerId)) {
          (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
        }
      } catch {
        // Ignore
      }
      onReleaseKey(midi);
    }
  };

  return (
    <div
      data-testid="virtual-keyboard"
      className="relative w-full h-[116px] sm:h-[130px] md:h-[142px] bg-[#04060B] select-none touch-none shrink-0 flex flex-col"
      aria-label={`Clavier virtuel ${layout.keys.length} touches en Do Ré Mi`}
    >
      {/* Classic Grand Piano Crimson Velvet Felt Strip */}
      <div
        className="w-full h-[5px] shrink-0 transition-shadow"
        style={{
          background: sustainDown
            ? 'linear-gradient(90deg, #B45309 0%, #FCD34D 50%, #B45309 100%)'
            : 'linear-gradient(180deg, #3B0808 0%, #861F1F 55%, #150303 100%)',
          boxShadow: sustainDown
            ? '0 0 18px rgba(251, 191, 36, 0.55), inset 0 1px 0 rgba(255,255,255,0.35)'
            : 'inset 0 1px 0 rgba(255,255,255,0.12), 0 1px 2px rgba(0,0,0,0.8)',
        }}
        aria-label={sustainDown ? 'Pédale de sustain enfoncée' : undefined}
      />

      {/* Keybed */}
      <div className="relative flex-1 w-full">
        {/* White keys */}
        <div className="relative w-full h-full flex">
          {whiteKeys.map((k) => {
            const isPressed = activeHeldMidis.has(k.midi);
            const isAttackExpected = expectedWaitMidis.has(k.midi);
            const isHoldExpected = !isAttackExpected && expectedHoldMidis.has(k.midi);
            const highlight = getKeyHighlightColor(k.midi);
            const showFullOnWide = totalWhite <= 56;
            const showAlways =
              showNoteNamesOnKeys &&
              (totalWhite <= 32 || k.isC || isPressed || isAttackExpected || isHoldExpected);

            return (
              <button
                key={k.midi}
                type="button"
                data-midi={k.midi}
                aria-label={`Touche ${k.label}`}
                onPointerDown={(e) => handleDown(e, k.midi)}
                onPointerUp={handleUp}
                onPointerCancel={handleUp}
                onLostPointerCapture={handleUp}
                style={{
                  width: `${100 / totalWhite}%`,
                  background: isPressed
                    ? `linear-gradient(180deg, ${highlight || '#38BDF8'}E6 0%, ${highlight || '#38BDF8'} 62%, ${highlight || '#38BDF8'}CC 100%)`
                    : isAttackExpected
                      ? `linear-gradient(180deg, #FFFFFF 0%, #E7EEF8 45%, ${highlight}77 100%)`
                      : isHoldExpected
                        ? `linear-gradient(180deg, #FFFFFF 0%, #F3F7FC 55%, ${highlight}33 100%)`
                        : 'linear-gradient(180deg, #FFFFFF 0%, #F6F9FE 46%, #E4EBF5 82%, #D3DDEB 100%)',
                  boxShadow:
                    (isPressed || isAttackExpected) &&
                    visualIntensity !== 'minimal' &&
                    highlight
                      ? `0 0 28px ${highlight}99, 0 10px 22px -12px ${highlight}CC, inset 0 -6px 12px rgba(0,0,0,0.28)`
                      : 'inset 0 1px 0 rgba(255,255,255,0.95), inset 0 -7px 12px rgba(15,23,42,0.13), 0 2px 3px rgba(0,0,0,0.35)',
                }}
                className="piano-white-key relative h-full border-r border-slate-900/60 last:border-r-0 rounded-b-[7px] transition-transform duration-75 active:scale-y-[0.985] origin-top flex flex-col justify-end items-center pb-1.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
              >
                {isAttackExpected && !isPressed && highlight && (
                  <span
                    className="w-2.5 h-2.5 rounded-full mb-1 ring-2 ring-white/70"
                    style={{ backgroundColor: highlight }}
                    title="À frapper"
                  />
                )}
                {isHoldExpected && !isPressed && highlight && (
                  <span
                    className="w-3 h-1 rounded-full mb-1 border border-slate-900/40"
                    style={{ backgroundColor: highlight }}
                    title="Maintenir la note"
                  />
                )}
                {showNoteNamesOnKeys && (showAlways || showFullOnWide) && (
                  <span
                    className={`font-semibold leading-none tracking-tight ${
                      showAlways ? 'inline' : 'hidden md:inline'
                    } ${
                      totalWhite > 40
                        ? 'text-[6.5px] md:text-[7px] xl:text-[7.5px] 2xl:text-[8.5px]'
                        : 'text-[10px] sm:text-[11px]'
                    } ${
                      isPressed
                        ? 'text-slate-950 font-bold'
                        : k.midi === 60
                          ? 'text-sky-700 font-bold'
                          : k.isC
                            ? 'text-slate-700'
                            : 'text-slate-400'
                    }`}
                  >
                    {k.isC || totalWhite <= 32 ? k.label : k.shortLabel}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {/* Sculpted Ebony Black keys */}
        {blackKeys.map((k) => {
          const isPressed = activeHeldMidis.has(k.midi);
          const isAttackExpected = expectedWaitMidis.has(k.midi);
          const isHoldExpected = !isAttackExpected && expectedHoldMidis.has(k.midi);
          const highlight = getKeyHighlightColor(k.midi);
          const leftPct = (k.xWhiteUnits / totalWhite) * 100;
          const widthPct = (k.widthUnits / totalWhite) * 100;

          return (
            <button
              key={k.midi}
              type="button"
              data-midi={k.midi}
              aria-label={`Touche ${k.label}`}
              onPointerDown={(e) => handleDown(e, k.midi)}
              onPointerUp={handleUp}
              onPointerCancel={handleUp}
              onLostPointerCapture={handleUp}
              style={{
                left: `${leftPct}%`,
                width: `${widthPct}%`,
                background: isPressed
                  ? `linear-gradient(180deg, ${highlight || '#38BDF8'}FF 0%, ${highlight || '#38BDF8'} 100%)`
                  : isAttackExpected
                    ? `linear-gradient(180deg, #263449 0%, ${highlight} 100%)`
                    : isHoldExpected
                      ? `linear-gradient(180deg, #131C2C 0%, ${highlight}99 100%)`
                      : 'linear-gradient(180deg, #1C2536 0%, #0B1220 62%, #060A12 90%, #03060C 100%)',
                boxShadow:
                  (isPressed || isAttackExpected) &&
                  visualIntensity !== 'minimal' &&
                  highlight
                    ? `0 0 24px ${highlight}CC, 0 8px 16px -6px rgba(0,0,0,0.9)`
                    : '0 7px 12px -2px rgba(0,0,0,0.85), inset 0 1px 1px rgba(255,255,255,0.2), inset 0 -6px 6px rgba(0,0,0,0.55)',
              }}
              className="piano-black-key absolute top-0 h-[63%] z-20 rounded-b-[6px] border-x border-b border-black/95 flex flex-col justify-end items-center pb-2 transition-transform duration-75 active:scale-y-[0.98] origin-top focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
            >
              {showNoteNamesOnKeys && totalWhite <= 32 && (
                <span
                  className={`text-[7px] sm:text-[8px] font-semibold leading-none ${
                    isPressed ? 'text-slate-950' : 'text-slate-300'
                  }`}
                >
                  {k.shortLabel}
                </span>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
};
