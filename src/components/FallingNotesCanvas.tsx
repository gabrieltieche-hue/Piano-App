import React, { useEffect, useRef } from 'react';
import type {
  HandSelection,
  NoteEvent,
  PracticeMode,
  RhythmJudgment,
  VisualIntensity,
} from '../types/music';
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
  judgments: Map<string, RhythmJudgment>;
  tempoScale: number;
  sustainDown: boolean;
}

interface FallingNotesCanvasProps {
  notes: NoteEvent[];
  keyboardLayout: KeyboardRange;
  playbackRef: React.MutableRefObject<CanvasPlaybackRef>;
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
  const lastTimeRef = useRef<number>(0);
  const scheduleDrawRef = useRef<() => void>(() => {});

  // Store latest props in refs so RAF loop mounts once without tearing down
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

  // Touch drag vertical scrubbing on the waterfall
  const dragStateRef = useRef<{ active: boolean; lastY: number }>({
    active: false,
    lastY: 0,
  });

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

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
      scheduleDrawRef.current();
    };

    resize();
    const ro = new ResizeObserver(resize);
    if (canvas.parentElement) ro.observe(canvas.parentElement);

    let rafId = 0;
    let lastFrameMs = performance.now();

    const draw = (nowMs: number) => {
      const dt = Math.min(0.05, Math.max(0.001, (nowMs - lastFrameMs) / 1000));
      lastFrameMs = nowMs;

      const ctx = canvas.getContext('2d');
      if (!ctx) {
        rafId = requestAnimationFrame(draw);
        return;
      }

      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const width = canvas.width / dpr;
      const height = canvas.height / dpr;
      if (width <= 0 || height <= 0) {
        rafId = requestAnimationFrame(draw);
        return;
      }

      const p = propsRef.current;
      const pb = playbackRef.current;
      const currentTime = pb.currentTime;

      // Reset particle impact triggers if user scrubbed backward or restarted
      if (Math.abs(currentTime - lastTimeRef.current) > 0.35 || currentTime < lastTimeRef.current) {
        triggeredImpactIdsRef.current.clear();
      }
      lastTimeRef.current = currentTime;

      ctx.save();
      ctx.scale(dpr, dpr);

      // 1. Deep midnight anti-glare background
      const bgGrad = ctx.createLinearGradient(0, 0, 0, height);
      bgGrad.addColorStop(0, '#03050B');
      bgGrad.addColorStop(0.65, '#060A16');
      bgGrad.addColorStop(1, '#0B1326');
      ctx.fillStyle = bgGrad;
      ctx.fillRect(0, 0, width, height);

      if (p.visualIntensity !== 'minimal') {
        const horizonGrad = ctx.createLinearGradient(0, height - 70, 0, height);
        horizonGrad.addColorStop(0, 'rgba(56, 189, 248, 0)');
        horizonGrad.addColorStop(1, 'rgba(56, 189, 248, 0.06)');
        ctx.fillStyle = horizonGrad;
        ctx.fillRect(0, height - 70, width, 70);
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
          if (k.isC) {
            ctx.strokeStyle = 'rgba(148, 163, 184, 0.14)';
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(kx, 0);
            ctx.lineTo(kx, height);
            ctx.stroke();
          } else {
            ctx.strokeStyle = 'rgba(148, 163, 184, 0.04)';
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(kx, 0);
            ctx.lineTo(kx, height);
            ctx.stroke();
          }
        } else {
          ctx.fillStyle = 'rgba(2, 4, 10, 0.32)';
          ctx.fillRect(kx, 0, kw, height);
        }
      }

      // Pixels per second of score time
      const pxPerSec = Math.max(90, 175 * p.fallSpeedMultiplier);
      const hitLineY = height - 4;
      const visibleWindowSec = height / pxPerSec + 0.5;

      // 3. Measure & beat grid lines
      const safeBpm = Math.max(20, p.bpm || 100);
      const quarterSec = 60 / safeBpm;
      const measureDur = p.timeSignature[0] * (4 / p.timeSignature[1]) * quarterSec;
      const firstBeatIdx = Math.max(0, Math.floor((currentTime - 0.5) / quarterSec));
      const lastBeatIdx = Math.ceil((currentTime + visibleWindowSec) / quarterSec);

      for (let b = firstBeatIdx; b <= lastBeatIdx; b++) {
        const beatTime = b * quarterSec;
        const y = hitLineY - (beatTime - currentTime) * pxPerSec;
        if (y < -20 || y > height + 10) continue;

        const isMeasureStart = b % p.timeSignature[0] === 0;
        ctx.strokeStyle = isMeasureStart
          ? 'rgba(226, 232, 240, 0.16)'
          : 'rgba(148, 163, 184, 0.055)';
        ctx.lineWidth = isMeasureStart ? 1.2 : 1;
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(width, y);
        ctx.stroke();

        if (isMeasureStart) {
          const measureNum = Math.round(b / p.timeSignature[0]) + 1;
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

      // 5. Active key vertical light beams (only when visualIntensity !== 'minimal')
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

      // 6. Falling Notes (Liquid Glass / Opal style)
      for (const note of p.notes) {
        const noteEnd = note.time + note.duration;
        if (noteEnd < currentTime - 0.15 || note.time > currentTime + visibleWindowSec) {
          continue;
        }

        const keyGeom = keyMap.get(note.midi);
        if (!keyGeom) continue;

        const isActiveHand =
          p.handMode === 'both' || note.hand === p.handMode;

        const bottomY = hitLineY - (note.time - currentTime) * pxPerSec;
        const topY = hitLineY - (noteEnd - currentTime) * pxPerSec;
        const rawH = Math.max(10, bottomY - topY);
        const padX = Math.max(1.2, keyGeom.w * 0.08);
        const nx = keyGeom.x + padX;
        const nw = Math.max(4, keyGeom.w - padX * 2);
        const ny = topY;
        const nh = rawH;
        const radius = Math.min(7, nw * 0.38, nh * 0.45);

        let baseColor = note.hand === 'right' ? p.rightHandColor : p.leftHandColor;
        const judgment = pb.judgments.get(note.id);
        if (p.practiceMode === 'rhythm' && judgment) {
          if (judgment === 'perfect' || judgment === 'good') {
            baseColor = '#10B981'; // Emerald
          } else if (judgment === 'miss' || judgment === 'wrong' || judgment === 'late') {
            baseColor = '#EF4444'; // Coral red
          }
        }

        const isHitting = note.time <= currentTime && noteEnd >= currentTime;
        const isWaitExpected = pb.expectedWaitMidis.has(note.midi) && Math.abs(note.time - currentTime) < 0.12;
        const opacity = isActiveHand ? 0.94 : 0.28;

        // Spawn impact particles once when note reaches hitLineY
        if (
          isHitting &&
          isActiveHand &&
          pb.isPlaying &&
          p.visualIntensity === 'full' &&
          !triggeredImpactIdsRef.current.has(note.id)
        ) {
          triggeredImpactIdsRef.current.add(note.id);
          const centerX = nx + nw / 2;
          const burstCount = isBlackKey(note.midi) ? 8 : 11;
          for (let i = 0; i < burstCount; i++) {
            const angle = -Math.PI * (0.1 + Math.random() * 0.8);
            const speed = 45 + Math.random() * 145;
            particlesRef.current.push({
              x: centerX + (Math.random() - 0.5) * nw * 0.6,
              y: hitLineY - 2,
              vx: Math.cos(angle) * speed,
              vy: Math.sin(angle) * speed,
              radius: 1.5 + Math.random() * 2.5,
              color: baseColor,
              alpha: 0.95,
              life: 0,
              maxLife: 0.45 + Math.random() * 0.35,
            });
          }
        }

        // Glow halo on hitting or expected wait note (fast dual-layer without shadowBlur)
        if ((isHitting || isWaitExpected) && isActiveHand && p.visualIntensity !== 'minimal') {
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

        const noteGrad = ctx.createLinearGradient(nx, ny, nx, ny + nh);
        noteGrad.addColorStop(0, hexToRgba(baseColor, opacity * 0.85));
        noteGrad.addColorStop(0.5, hexToRgba(baseColor, opacity));
        noteGrad.addColorStop(1, hexToRgba(baseColor, Math.min(1, opacity * 1.05)));
        ctx.fillStyle = noteGrad;
        ctx.beginPath();
        ctx.roundRect(nx, ny, nw, nh, radius);
        ctx.fill();

        // Opal specular glass edge
        if (p.visualIntensity !== 'minimal' && nw >= 8 && nh >= 12) {
          ctx.strokeStyle = isHitting
            ? 'rgba(255, 255, 255, 0.72)'
            : 'rgba(255, 255, 255, 0.25)';
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.roundRect(nx + 0.5, ny + 0.5, nw - 1, nh - 1, Math.max(1, radius - 0.5));
          ctx.stroke();
        }

        // Note label (Do Ré Mi) & optional authentic Fingering inside bar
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
            ctx.fillText(noteText, nx + nw / 2, Math.min(hitLineY - 2, ny + nh - 3), nw - 3);
          }

          if (hasFinger && (!showLabel || nh >= 34)) {
            const badgeRadius = Math.min(7.5, Math.max(5.5, nw * 0.28));
            const cx = nx + nw / 2;
            const cy = showLabel
              ? Math.max(ny + badgeRadius + 3, Math.min(hitLineY - 19, ny + nh - 20))
              : Math.min(hitLineY - badgeRadius - 3, ny + nh - badgeRadius - 4);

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

      // 7. Update & render particles
      if (p.visualIntensity === 'full' && particlesRef.current.length > 0) {
        const alive: Particle[] = [];
        for (const pt of particlesRef.current) {
          pt.life += dt;
          if (pt.life >= pt.maxLife) continue;
          pt.x += pt.vx * dt;
          pt.y += pt.vy * dt;
          pt.vy += 240 * dt; // subtle gravity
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
      const lineGrad = ctx.createLinearGradient(0, 0, width, 0);
      lineGrad.addColorStop(0, 'rgba(56, 189, 248, 0.15)');
      lineGrad.addColorStop(0.5, 'rgba(125, 211, 252, 0.65)');
      lineGrad.addColorStop(1, 'rgba(245, 158, 11, 0.25)');
      ctx.fillStyle = lineGrad;
      ctx.fillRect(0, height - 3, width, 3);

      // Measure duration reference to silence unused lint if any
      void measureDur;

      ctx.restore();
      const hasActiveParticles = particlesRef.current.length > 0;
      if (pb.isPlaying || hasActiveParticles) {
        rafId = requestAnimationFrame(draw);
      } else {
        rafId = 0;
      }
    };

    const scheduleDraw = () => {
      if (rafId === 0) {
        lastFrameMs = performance.now();
        rafId = requestAnimationFrame(draw);
      }
    };

    scheduleDrawRef.current = scheduleDraw;
    scheduleDraw();

    return () => {
      if (rafId !== 0) cancelAnimationFrame(rafId);
      scheduleDrawRef.current = () => {};
      ro.disconnect();
    };
  }, [playbackRef]);

  // Trigger redraw whenever visual props or layout change while paused
  useEffect(() => {
    scheduleDrawRef.current();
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
    loopEnabled,
    loopStartTime,
    loopEndTime,
    isPlaying,
    syncTime,
  ]);

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    dragStateRef.current = { active: true, lastY: e.clientY };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!dragStateRef.current.active) return;
    const dy = e.clientY - dragStateRef.current.lastY;
    dragStateRef.current.lastY = e.clientY;
    const pxPerSec = Math.max(90, 175 * fallSpeedMultiplier);
    // Dragging down moves forward/backward intuitively (pulling notes down advances time)
    onScrubDeltaSec(dy / pxPerSec);
    scheduleDrawRef.current();
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    dragStateRef.current.active = false;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  };

  const handleWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    const pxPerSec = Math.max(90, 175 * fallSpeedMultiplier);
    onScrubDeltaSec(-e.deltaY / pxPerSec);
    scheduleDrawRef.current();
  };

  return (
    <canvas
      ref={canvasRef}
      data-testid="falling-notes-canvas"
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      onWheel={handleWheel}
      className="w-full h-full block touch-none cursor-ns-resize"
      aria-label="Cascade lumineuse des notes — glissez verticalement pour avancer ou reculer dans le morceau"
    />
  );
};
