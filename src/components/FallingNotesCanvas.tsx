import React, { useEffect, useRef } from 'react';
import type {
  HandSelection,
  LivePlayedNote,
  NoteEvent,
  PracticeMode,
  RhythmJudgment,
  VisualIntensity,
} from '../types/music';
import { lowerBoundTime, upperBoundTime } from '../utils/noteTimeline';
import { getBeatDurationSec, getMeasureDurationSec } from '../utils/practiceEngine';
import {
  isBlackKey,
  midiToSolfege,
  type KeyboardRange,
} from '../utils/solfege';

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  color: string;
  alpha: number;
  life: number;
  maxLife: number;
}

export interface CanvasPlaybackRef {
  currentTime: number;
  isPlaying: boolean;
  isPausedByWait: boolean;
  activeHeldMidis: Set<number>;
  expectedWaitMidis: Set<number>;
  expectedHoldMidis: Set<number>;
  satisfiedWaitIds: Set<string>;
  judgments: Map<string, RhythmJudgment>;
  tempoScale: number;
  sustainDown: boolean;
  liveNotes: LivePlayedNote[];
}

interface FallingNotesCanvasProps {
  notes: NoteEvent[];
  keyboardLayout: KeyboardRange;
  playbackRef: React.MutableRefObject<CanvasPlaybackRef>;
  canvasDrawCallbackRef: React.MutableRefObject<((nowMs: number) => void) | null>;
  rightHandColor: string;
  leftHandColor: string;
  handMode: HandSelection;
  practiceMode: PracticeMode;
  visualIntensity: VisualIntensity;
  showNoteNamesOnBars: boolean;
  showFingerings: boolean;
  fallSpeedMultiplier: number;
  bpm: number;
  timeSignature: [number, number];
  loopEnabled: boolean;
  loopStartTime: number;
  loopEndTime: number;
  isPlaying: boolean;
  syncTime: number;
  onScrubDeltaSec: (deltaSec: number) => void;
}

function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return `rgba(56, 189, 248, ${alpha})`;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export const FallingNotesCanvas: React.FC<FallingNotesCanvasProps> = ({
  notes,
  keyboardLayout,
  playbackRef,
  canvasDrawCallbackRef,
  rightHandColor,
  leftHandColor,
  handMode,
  practiceMode,
  visualIntensity,
  showNoteNamesOnBars,
  showFingerings,
  fallSpeedMultiplier,
  bpm,
  timeSignature,
  loopEnabled,
  loopStartTime,
  loopEndTime,
  isPlaying,
  syncTime,
  onScrubDeltaSec,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const particlesRef = useRef<Particle[]>([]);
  const triggeredImpactIdsRef = useRef<Set<string>>(new Set());
  const triggeredLiveIdsRef = useRef<Set<string>>(new Set());
  const noteTimingRef = useRef<{ maxDuration: number }>({ maxDuration: 0 });
  const lastTimeRef = useRef<number>(0);
  const lastFrameMsRef = useRef<number>(performance.now());
  const drawOnceRef = useRef<(nowMs: number) => void>(() => {});

  const propsRef = useRef({
    notes,
    keyboardLayout,
    rightHandColor,
    leftHandColor,
    handMode,
    practiceMode,
    visualIntensity,
    showNoteNamesOnBars,
    showFingerings,
    fallSpeedMultiplier,
    bpm,
    timeSignature,
    loopEnabled,
    loopStartTime,
    loopEndTime,
  });

  propsRef.current = {
    notes,
    keyboardLayout,
    rightHandColor,
    leftHandColor,
    handMode,
    practiceMode,
    visualIntensity,
    showNoteNamesOnBars,
    showFingerings,
    fallSpeedMultiplier,
    bpm,
    timeSignature,
    loopEnabled,
    loopStartTime,
    loopEndTime,
  };

  // Widest note duration, so the visible slice can be found with a binary search.
  useEffect(() => {
    let max = 0;
    for (const n of notes) if (n.duration > max) max = n.duration;
    noteTimingRef.current.maxDuration = max;
  }, [notes]);

  const dragStateRef = useRef<{ active: boolean; lastY: number }>({
    active: false,
    lastY: 0,
  });

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const spawnParticlesAtKey = (
      nx: number,
      nw: number,
      hitLineY: number,
      midi: number,
      color: string
    ) => {
      const centerX = nx + nw / 2;
      const burstCount = isBlackKey(midi) ? 8 : 11;
      for (let i = 0; i < burstCount; i++) {
        const angle = -Math.PI * (0.1 + Math.random() * 0.8);
        const speed = 50 + Math.random() * 145;
        particlesRef.current.push({
          x: centerX + (Math.random() - 0.5) * nw * 0.6,
          y: hitLineY - 2,
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed,
          radius: 1.5 + Math.random() * 2.5,
          color,
          alpha: 0.95,
          life: 0,
          maxLife: 0.45 + Math.random() * 0.35,
        });
      }
    };

    const drawFrame = (nowMs: number) => {
      const dt = Math.min(0.05, Math.max(0.001, (nowMs - lastFrameMsRef.current) / 1000));
      lastFrameMsRef.current = nowMs;

      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const width = canvas.width / dpr;
      const height = canvas.height / dpr;
      if (width <= 0 || height <= 0) return;

      const p = propsRef.current;
      const pb = playbackRef.current;
      const currentTime = pb.currentTime;

      if (Math.abs(currentTime - lastTimeRef.current) > 0.35 || currentTime < lastTimeRef.current) {
        triggeredImpactIdsRef.current.clear();
      }
      lastTimeRef.current = currentTime;

      ctx.save();
      ctx.scale(dpr, dpr);

      // 1. Deep midnight stage with soft aurora bloom
      const bgGrad = ctx.createLinearGradient(0, 0, 0, height);
      bgGrad.addColorStop(0, '#04060D');
      bgGrad.addColorStop(0.55, '#070B16');
      bgGrad.addColorStop(1, '#0A1020');
      ctx.fillStyle = bgGrad;
      ctx.fillRect(0, 0, width, height);

      if (p.visualIntensity !== 'minimal') {
        const bloomA = ctx.createRadialGradient(
          width * 0.24,
          height * 0.02,
          0,
          width * 0.24,
          height * 0.02,
          Math.max(width, height) * 0.7
        );
        bloomA.addColorStop(0, 'rgba(56, 189, 248, 0.13)');
        bloomA.addColorStop(0.5, 'rgba(56, 189, 248, 0.035)');
        bloomA.addColorStop(1, 'rgba(56, 189, 248, 0)');
        ctx.fillStyle = bloomA;
        ctx.fillRect(0, 0, width, height);

        const bloomB = ctx.createRadialGradient(
          width * 0.82,
          height * 0.12,
          0,
          width * 0.82,
          height * 0.12,
          Math.max(width, height) * 0.55
        );
        bloomB.addColorStop(0, 'rgba(245, 158, 11, 0.09)');
        bloomB.addColorStop(1, 'rgba(245, 158, 11, 0)');
        ctx.fillStyle = bloomB;
        ctx.fillRect(0, 0, width, height);

        const horizonGrad = ctx.createLinearGradient(0, height - 90, 0, height);
        horizonGrad.addColorStop(0, 'rgba(56, 189, 248, 0)');
        horizonGrad.addColorStop(1, 'rgba(56, 189, 248, 0.07)');
        ctx.fillStyle = horizonGrad;
        ctx.fillRect(0, height - 90, width, 90);
      }

      const whiteKeyWidth = width / p.keyboardLayout.totalWhiteKeys;
      const keyMap = new Map<number, { x: number; w: number; isBlack: boolean }>();
      for (const k of p.keyboardLayout.keys) {
        keyMap.set(k.midi, {
          x: k.xWhiteUnits * whiteKeyWidth,
          w: k.widthUnits * whiteKeyWidth,
          isBlack: k.isBlack,
        });
      }

      // 2. Subtle octave & black-key lane guides
      for (const k of p.keyboardLayout.keys) {
        const kx = k.xWhiteUnits * whiteKeyWidth;
        const kw = k.widthUnits * whiteKeyWidth;
        if (!k.isBlack) {
          ctx.strokeStyle = k.isC ? 'rgba(148, 163, 184, 0.14)' : 'rgba(148, 163, 184, 0.04)';
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(kx, 0);
          ctx.lineTo(kx, height);
          ctx.stroke();
        } else {
          ctx.fillStyle = 'rgba(2, 4, 10, 0.32)';
          ctx.fillRect(kx, 0, kw, height);
        }
      }

      const pxPerSec = Math.max(90, 175 * p.fallSpeedMultiplier);
      const hitLineY = height - 4;
      const visibleWindowSec = height / pxPerSec + 0.5;

      // 3. Measure & beat grid lines (only when following a piece, skipped in pure Free Play)
      if (p.practiceMode !== 'free') {
        const beatSec = getBeatDurationSec(p.bpm, p.timeSignature);
        const beatsPerMeasure = Math.max(1, p.timeSignature[0] || 4);
        const firstBeatIdx = Math.max(0, Math.floor((currentTime - 0.5) / beatSec));
        const lastBeatIdx = Math.ceil((currentTime + visibleWindowSec) / beatSec);

        for (let b = firstBeatIdx; b <= lastBeatIdx; b++) {
          const beatTime = b * beatSec;
          const y = hitLineY - (beatTime - currentTime) * pxPerSec;
          if (y < -20 || y > height + 10) continue;

          const isMeasureStart = b % beatsPerMeasure === 0;
          ctx.strokeStyle = isMeasureStart
            ? 'rgba(226, 232, 240, 0.16)'
            : 'rgba(148, 163, 184, 0.055)';
          ctx.lineWidth = isMeasureStart ? 1.2 : 1;
          ctx.beginPath();
          ctx.moveTo(0, y);
          ctx.lineTo(width, y);
          ctx.stroke();

          if (isMeasureStart) {
            const measureNum = Math.round(b / beatsPerMeasure) + 1;
            ctx.fillStyle = 'rgba(148, 163, 184, 0.45)';
            ctx.font = '600 11px "JetBrains Mono", monospace';
            ctx.textAlign = 'left';
            ctx.textBaseline = 'bottom';
            ctx.fillText(`M${measureNum}`, 10, y - 4);
          }
        }

        // 4. Loop A-B boundary indicators
        if (p.loopEnabled) {
          const yStart = hitLineY - (p.loopStartTime - currentTime) * pxPerSec;
          const yEnd = hitLineY - (p.loopEndTime - currentTime) * pxPerSec;
          if (yStart >= 0 && yStart <= height) {
            ctx.strokeStyle = 'rgba(56, 189, 248, 0.5)';
            ctx.setLineDash([6, 4]);
            ctx.beginPath();
            ctx.moveTo(0, yStart);
            ctx.lineTo(width, yStart);
            ctx.stroke();
            ctx.setLineDash([]);
          }
          if (yEnd >= 0 && yEnd <= height) {
            ctx.strokeStyle = 'rgba(245, 158, 11, 0.55)';
            ctx.setLineDash([6, 4]);
            ctx.beginPath();
            ctx.moveTo(0, yEnd);
            ctx.lineTo(width, yEnd);
            ctx.stroke();
            ctx.setLineDash([]);
          }
        }
      }

      // 5. Active key vertical light beams
      if (p.visualIntensity !== 'minimal') {
        for (const midi of pb.activeHeldMidis) {
          const rect = keyMap.get(midi);
          if (!rect) continue;
          const beamAlpha = p.visualIntensity === 'full' ? 0.18 : 0.09;
          const beamGrad = ctx.createLinearGradient(0, height * 0.35, 0, height);
          beamGrad.addColorStop(0, 'rgba(56, 189, 248, 0)');
          beamGrad.addColorStop(1, `rgba(125, 211, 252, ${beamAlpha})`);
          ctx.fillStyle = beamGrad;
          ctx.fillRect(rect.x, height * 0.35, rect.w, height * 0.65);
        }
      }

      // 6. Falling Score Notes (only the on-screen slice is visited)
      if (p.practiceMode !== 'free') {
        const firstVisibleIndex = lowerBoundTime(
          p.notes,
          currentTime - 0.05 - noteTimingRef.current.maxDuration
        );
        const lastVisibleIndex = upperBoundTime(
          p.notes,
          currentTime + visibleWindowSec
        );
        for (let noteIndex = firstVisibleIndex; noteIndex < lastVisibleIndex; noteIndex++) {
          const note = p.notes[noteIndex];
          const noteEnd = note.time + note.duration;
          if (noteEnd < currentTime - 0.05) continue;

          const keyGeom = keyMap.get(note.midi);
          if (!keyGeom) continue;

          const isActiveHand = p.handMode === 'both' || note.hand === p.handMode;

          const rawBottomY = hitLineY - (note.time - currentTime) * pxPerSec;
          const rawTopY = hitLineY - (noteEnd - currentTime) * pxPerSec;

          // Clamp bottom to hitLineY so played bars dissolve cleanly at strike line instead of stretching below it!
          const clampedBottomY = Math.min(hitLineY, rawBottomY);
          const clampedTopY = Math.min(clampedBottomY, rawTopY);
          const visibleH = clampedBottomY - clampedTopY;
          if (visibleH < 2) continue;

          const padX = Math.max(1.2, keyGeom.w * 0.08);
          const nx = keyGeom.x + padX;
          const nw = Math.max(4, keyGeom.w - padX * 2);
          const ny = clampedTopY;
          const nh = Math.max(6, visibleH);
          const radius = Math.min(7, nw * 0.38, nh * 0.45);

          let baseColor = note.hand === 'right' ? p.rightHandColor : p.leftHandColor;
          const judgment = pb.judgments.get(note.id);
          if ((p.practiceMode === 'rhythm' || p.practiceMode === 'wait') && judgment) {
            if (judgment === 'perfect' || judgment === 'good') {
              baseColor = note.hand === 'right' ? p.rightHandColor : p.leftHandColor;
              if (p.practiceMode === 'rhythm') baseColor = '#10B981';
            } else if (judgment === 'miss' || judgment === 'wrong' || judgment === 'late') {
              baseColor = '#EF4444';
            }
          }

          const isHitting = note.time <= currentTime && noteEnd >= currentTime;
          const isWaitSatisfiedNow =
            p.practiceMode === 'wait' &&
            pb.satisfiedWaitIds.has(note.id) &&
            Math.abs(note.time - currentTime) <= 0.25;
          const isWaitAttackExpected =
            pb.expectedWaitMidis.has(note.midi) && Math.abs(note.time - currentTime) < 0.22;
          const isWaitHoldExpected =
            pb.expectedHoldMidis.has(note.midi) && isHitting;
          const opacity = isActiveHand ? 0.94 : 0.28;

          // Trigger particles immediately on strike OR Wait-mode satisfaction!
          if (
            (isHitting || isWaitSatisfiedNow) &&
            isActiveHand &&
            (pb.isPlaying || isWaitSatisfiedNow) &&
            p.visualIntensity === 'full' &&
            !triggeredImpactIdsRef.current.has(note.id)
          ) {
            triggeredImpactIdsRef.current.add(note.id);
            spawnParticlesAtKey(nx, nw, hitLineY, note.midi, baseColor);
          }

          if (
            (isHitting || isWaitAttackExpected) &&
            isActiveHand &&
            p.visualIntensity !== 'minimal'
          ) {
            const haloExpand = p.visualIntensity === 'full' ? 3.5 : 2;
            ctx.fillStyle = hexToRgba(baseColor, p.visualIntensity === 'full' ? 0.32 : 0.18);
            ctx.beginPath();
            ctx.roundRect(
              nx - haloExpand,
              ny - haloExpand,
              nw + haloExpand * 2,
              nh + haloExpand * 2,
              radius + haloExpand
            );
            ctx.fill();
          }

          // Soft bloom as the bar approaches the keyboard (midee-style glow)
          const nearStrike = clampedBottomY > hitLineY - 190;
          if (isActiveHand && nearStrike && p.visualIntensity === 'full') {
            const bloom = ctx.createLinearGradient(nx, ny, nx, ny + nh);
            bloom.addColorStop(0, hexToRgba(baseColor, 0));
            bloom.addColorStop(0.7, hexToRgba(baseColor, 0.14));
            bloom.addColorStop(1, hexToRgba(baseColor, 0.3));
            ctx.fillStyle = bloom;
            ctx.beginPath();
            ctx.roundRect(nx - 2.5, ny - 2.5, nw + 5, nh + 5, radius + 2.5);
            ctx.fill();
          }

          const noteGrad = ctx.createLinearGradient(nx, ny, nx, ny + nh);
          noteGrad.addColorStop(0, hexToRgba(baseColor, Math.min(1, opacity * 0.7)));
          noteGrad.addColorStop(0.18, hexToRgba(baseColor, Math.min(1, opacity * 1.02)));
          noteGrad.addColorStop(0.82, hexToRgba(baseColor, opacity));
          noteGrad.addColorStop(1, hexToRgba(baseColor, Math.min(1, opacity * 0.75)));
          ctx.fillStyle = noteGrad;
          ctx.beginPath();
          ctx.roundRect(nx, ny, nw, nh, radius);
          ctx.fill();

          // Glassy top highlight
          if (nw >= 6 && nh >= 10) {
            ctx.fillStyle = 'rgba(255, 255, 255, 0.22)';
            ctx.beginPath();
            ctx.roundRect(nx + 1.5, ny + 1.5, nw - 3, Math.min(2.5, nh * 0.2), 1.5);
            ctx.fill();
          }

          // Distinct dashed pulse indicator if note must be held (not re-struck)
          if (isWaitHoldExpected) {
            ctx.strokeStyle = 'rgba(255, 255, 255, 0.85)';
            ctx.lineWidth = 1.6;
            ctx.setLineDash([4, 3]);
            ctx.beginPath();
            ctx.roundRect(nx + 1, ny + 1, nw - 2, nh - 2, Math.max(1, radius - 1));
            ctx.stroke();
            ctx.setLineDash([]);
          } else if (p.visualIntensity !== 'minimal' && nw >= 8 && nh >= 12) {
            ctx.strokeStyle = isHitting
              ? 'rgba(255, 255, 255, 0.72)'
              : 'rgba(255, 255, 255, 0.25)';
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.roundRect(nx + 0.5, ny + 0.5, nw - 1, nh - 1, Math.max(1, radius - 0.5));
            ctx.stroke();
          }

          // Note label (Do Ré Mi) & authentic Fingering inside clamped bar bounds
          if (isActiveHand && nh >= 18 && nw >= 14) {
            const showLabel = p.showNoteNamesOnBars;
            const hasFinger = p.showFingerings && note.fingering !== undefined;

            if (showLabel) {
              const noteText = midiToSolfege(note.midi, { includeOctave: nw >= 28 });
              ctx.fillStyle = 'rgba(6, 10, 20, 0.94)';
              const fontSize = Math.min(11, Math.max(8, Math.floor(nw * 0.46)));
              ctx.font = `700 ${fontSize}px "Plus Jakarta Sans", sans-serif`;
              ctx.textAlign = 'center';
              ctx.textBaseline = 'bottom';
              ctx.fillText(noteText, nx + nw / 2, clampedBottomY - 3, nw - 3);
            }

            if (hasFinger && (!showLabel || nh >= 34)) {
              const badgeRadius = Math.min(7.5, Math.max(5.5, nw * 0.28));
              const cx = nx + nw / 2;
              const cy = showLabel
                ? Math.max(ny + badgeRadius + 3, clampedBottomY - 21)
                : Math.max(ny + badgeRadius + 2, clampedBottomY - badgeRadius - 4);

              if (cy - badgeRadius >= ny + 2) {
                ctx.fillStyle = 'rgba(6, 10, 20, 0.62)';
                ctx.beginPath();
                ctx.arc(cx, cy, badgeRadius, 0, Math.PI * 2);
                ctx.fill();

                ctx.strokeStyle = 'rgba(255, 255, 255, 0.45)';
                ctx.lineWidth = 0.85;
                ctx.stroke();

                ctx.fillStyle = '#F8FAFC';
                const fingerSize = Math.max(7.5, Math.floor(badgeRadius * 1.25));
                ctx.font = `700 ${fingerSize}px "JetBrains Mono", monospace`;
                ctx.textAlign = 'center';
                ctx.textBaseline = 'middle';
                ctx.fillText(`${note.fingering}`, cx, cy + 0.5);
              }
            }
          }
        }
      }

      // 6b. Live User-Played Notes (Free-Play mode OR live improvisation in Écoute mode!)
      if ((p.practiceMode === 'free' || p.practiceMode === 'listen') && pb.liveNotes.length > 0) {
        for (const ln of pb.liveNotes) {
          const keyGeom = keyMap.get(ln.midi);
          if (!keyGeom) continue;

          const startAgeSec = Math.max(0, (nowMs - ln.startRealMs) / 1000);
          const endAgeSec =
            ln.endRealMs === null ? 0 : Math.max(0, (nowMs - ln.endRealMs) / 1000);

          const bottomY = hitLineY - endAgeSec * pxPerSec;
          const topY = hitLineY - startAgeSec * pxPerSec;
          if (bottomY < -20) continue;

          const visTop = Math.max(-10, topY);
          const visBottom = Math.min(hitLineY, bottomY);
          const nh = Math.max(10, visBottom - visTop);

          const padX = Math.max(1.2, keyGeom.w * 0.08);
          const nx = keyGeom.x + padX;
          const nw = Math.max(4, keyGeom.w - padX * 2);
          const radius = Math.min(7, nw * 0.38, nh * 0.45);
          const liveColor = ln.hand === 'right' ? p.rightHandColor : p.leftHandColor;

          if (p.visualIntensity === 'full' && !triggeredLiveIdsRef.current.has(ln.id)) {
            triggeredLiveIdsRef.current.add(ln.id);
            spawnParticlesAtKey(nx, nw, hitLineY, ln.midi, liveColor);
          }

          if (ln.endRealMs === null && p.visualIntensity !== 'minimal') {
            ctx.fillStyle = hexToRgba(liveColor, 0.32);
            ctx.beginPath();
            ctx.roundRect(nx - 3, visTop - 3, nw + 6, nh + 6, radius + 3);
            ctx.fill();
          }

          const g = ctx.createLinearGradient(nx, visTop, nx, visBottom);
          g.addColorStop(0, hexToRgba(liveColor, 0.85));
          g.addColorStop(1, hexToRgba(liveColor, 0.98));
          ctx.fillStyle = g;
          ctx.beginPath();
          ctx.roundRect(nx, visTop, nw, nh, radius);
          ctx.fill();

          if (nw >= 14 && nh >= 16 && p.showNoteNamesOnBars) {
            const label = midiToSolfege(ln.midi, { includeOctave: nw >= 26 });
            ctx.fillStyle = 'rgba(6, 10, 20, 0.94)';
            const fontSize = Math.min(11, Math.max(8, Math.floor(nw * 0.46)));
            ctx.font = `700 ${fontSize}px "Plus Jakarta Sans", sans-serif`;
            ctx.textAlign = 'center';
            ctx.textBaseline = 'bottom';
            ctx.fillText(label, nx + nw / 2, visBottom - 3, nw - 3);
          }
        }
      }

      // 7. Update & render particles
      if (p.visualIntensity === 'full' && particlesRef.current.length > 0) {
        const alive: Particle[] = [];
        for (const pt of particlesRef.current) {
          pt.life += dt;
          if (pt.life >= pt.maxLife) continue;
          pt.x += pt.vx * dt;
          pt.y += pt.vy * dt;
          pt.vy += 240 * dt;
          const progress = pt.life / pt.maxLife;
          const alpha = (1 - progress) * pt.alpha;

          ctx.fillStyle = hexToRgba(pt.color, alpha);
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, pt.radius * (1 - progress * 0.4), 0, Math.PI * 2);
          ctx.fill();
          alive.push(pt);
        }
        particlesRef.current = alive;
      } else if (p.visualIntensity !== 'full') {
        particlesRef.current = [];
      }

      // 8. Luminous strike line above keyboard
      if (p.visualIntensity !== 'minimal') {
        const glowBand = ctx.createLinearGradient(0, height - 26, 0, height);
        glowBand.addColorStop(0, 'rgba(125, 211, 252, 0)');
        glowBand.addColorStop(1, 'rgba(125, 211, 252, 0.16)');
        ctx.fillStyle = glowBand;
        ctx.fillRect(0, height - 26, width, 26);
      }
      const lineGrad = ctx.createLinearGradient(0, 0, width, 0);
      lineGrad.addColorStop(0, 'rgba(56, 189, 248, 0.12)');
      lineGrad.addColorStop(0.5, 'rgba(186, 230, 253, 0.85)');
      lineGrad.addColorStop(1, 'rgba(245, 158, 11, 0.28)');
      ctx.fillStyle = lineGrad;
      ctx.fillRect(0, height - 2.5, width, 2.5);

      ctx.restore();
    };

    drawOnceRef.current = drawFrame;
    canvasDrawCallbackRef.current = drawFrame;

    const resize = () => {
      const parent = canvas.parentElement;
      if (!parent) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = parent.clientWidth;
      const h = parent.clientHeight;
      if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
        canvas.width = Math.floor(w * dpr);
        canvas.height = Math.floor(h * dpr);
      }
      drawFrame(performance.now());
    };

    resize();
    const ro = new ResizeObserver(resize);
    if (canvas.parentElement) ro.observe(canvas.parentElement);

    return () => {
      canvasDrawCallbackRef.current = null;
      drawOnceRef.current = () => {};
      ro.disconnect();
    };
  }, [canvasDrawCallbackRef, playbackRef]);

  // Trigger synchronous redraw whenever visual props or scrub time change while paused
  useEffect(() => {
    drawOnceRef.current(performance.now());
  }, [
    notes,
    keyboardLayout,
    rightHandColor,
    leftHandColor,
    handMode,
    practiceMode,
    visualIntensity,
    showNoteNamesOnBars,
    showFingerings,
    fallSpeedMultiplier,
    bpm,
    timeSignature,
    loopEnabled,
    loopStartTime,
    loopEndTime,
    isPlaying,
    syncTime,
  ]);

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (practiceMode === 'free') return;
    dragStateRef.current = { active: true, lastY: e.clientY };
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore synthetic pointer capture failure
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!dragStateRef.current.active || practiceMode === 'free') return;
    const dy = e.clientY - dragStateRef.current.lastY;
    dragStateRef.current.lastY = e.clientY;
    const pxPerSec = Math.max(90, 175 * fallSpeedMultiplier);
    onScrubDeltaSec(dy / pxPerSec);
    drawOnceRef.current(performance.now());
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    dragStateRef.current.active = false;
    try {
      if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // Ignore
    }
  };

  const handleWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    if (practiceMode === 'free') return;
    const pxPerSec = Math.max(90, 175 * fallSpeedMultiplier);
    onScrubDeltaSec(-e.deltaY / pxPerSec);
    drawOnceRef.current(performance.now());
  };

  return (
    <canvas
      ref={canvasRef}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      onWheel={handleWheel}
      className="block w-full h-full touch-none cursor-grab active:cursor-grabbing"
      aria-label="Cascade lumineuse des notes"
    />
  );
};
