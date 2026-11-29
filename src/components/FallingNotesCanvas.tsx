import React, { useEffect, useRef } from 'react';
import {
  autoDetectRenderer,
  Container,
  Graphics,
  Sprite,
  Text,
  Texture,
  type Renderer,
} from 'pixi.js';
import type {
  HandSelection,
  LivePlayedNote,
  NoteEvent,
  PracticeMode,
  RhythmJudgment,
  VisualIntensity,
} from '../types/music';
import { lowerBoundTime, upperBoundTime } from '../utils/noteTimeline';
import { getBeatDurationSec } from '../utils/practiceEngine';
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
  colorHex: string;
  colorNum: number;
  alpha: number;
  life: number;
  maxLife: number;
}

interface ImpactFlash {
  x: number;
  w: number;
  colorNum: number;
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
  pieceDuration: number;
  splitPoint?: number;
  isPlaying: boolean;
  syncTime: number;
  onScrubDeltaSec: (deltaSec: number) => void;
}

function hexToNumber(hex: string): number {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return 0x38bdf8;
  const parsed = parseInt(clean, 16);
  return Number.isFinite(parsed) ? parsed : 0x38bdf8;
}

function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return `rgba(56, 189, 248, ${alpha})`;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function createProceduralTextures(): {
  glowCircle: Texture;
  bloomRect: Texture;
  beam: Texture;
  horizon: Texture;
} {
  // 1. Soft radial glow circle for GPU particles & hit flares
  const c1 = document.createElement('canvas');
  c1.width = 96;
  c1.height = 96;
  const g1 = c1.getContext('2d')!;
  const rad = g1.createRadialGradient(48, 48, 0, 48, 48, 48);
  rad.addColorStop(0, 'rgba(255, 255, 255, 1)');
  rad.addColorStop(0.28, 'rgba(255, 255, 255, 0.72)');
  rad.addColorStop(0.65, 'rgba(255, 255, 255, 0.16)');
  rad.addColorStop(1, 'rgba(255, 255, 255, 0)');
  g1.fillStyle = rad;
  g1.fillRect(0, 0, 96, 96);

  // 2. Soft rounded-rectangle aura behind luminous falling notes
  const c2 = document.createElement('canvas');
  c2.width = 64;
  c2.height = 64;
  const g2 = c2.getContext('2d')!;
  const rectRad = g2.createRadialGradient(32, 32, 4, 32, 32, 32);
  rectRad.addColorStop(0, 'rgba(255, 255, 255, 0.9)');
  rectRad.addColorStop(0.5, 'rgba(255, 255, 255, 0.35)');
  rectRad.addColorStop(1, 'rgba(255, 255, 255, 0)');
  g2.fillStyle = rectRad;
  g2.fillRect(0, 0, 64, 64);

  // 3. Vertical light column beam rising from pressed keys
  const c3 = document.createElement('canvas');
  c3.width = 32;
  c3.height = 256;
  const g3 = c3.getContext('2d')!;
  const vGrad = g3.createLinearGradient(0, 0, 0, 256);
  vGrad.addColorStop(0, 'rgba(255, 255, 255, 0)');
  vGrad.addColorStop(0.45, 'rgba(255, 255, 255, 0.22)');
  vGrad.addColorStop(0.85, 'rgba(255, 255, 255, 0.65)');
  vGrad.addColorStop(1, 'rgba(255, 255, 255, 0.95)');
  g3.fillStyle = vGrad;
  g3.fillRect(0, 0, 32, 256);

  // 4. Horizontal strike horizon glow
  const c4 = document.createElement('canvas');
  c4.width = 32;
  c4.height = 64;
  const g4 = c4.getContext('2d')!;
  const hGrad = g4.createLinearGradient(0, 0, 0, 64);
  hGrad.addColorStop(0, 'rgba(255, 255, 255, 0)');
  hGrad.addColorStop(1, 'rgba(255, 255, 255, 0.8)');
  g4.fillStyle = hGrad;
  g4.fillRect(0, 0, 32, 64);

  return {
    glowCircle: Texture.from(c1),
    bloomRect: Texture.from(c2),
    beam: Texture.from(c3),
    horizon: Texture.from(c4),
  };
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
  pieceDuration,
  splitPoint = 60,
  isPlaying,
  syncTime,
  onScrubDeltaSec,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const particlesRef = useRef<Particle[]>([]);
  const flashesRef = useRef<ImpactFlash[]>([]);
  const triggeredImpactIdsRef = useRef<Set<string>>(new Set());
  const triggeredLiveIdsRef = useRef<Set<string>>(new Set());
  const noteTimingRef = useRef<{ maxDuration: number }>({ maxDuration: 0 });
  const lastTimeRef = useRef<number>(0);
  const lastFrameMsRef = useRef<number>(performance.now());
  const dirtyRef = useRef<boolean>(true);
  const drawOnceRef = useRef<(nowMs: number, forceRender?: boolean) => void>(() => {});
  const lastActiveSignatureRef = useRef<string>('');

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
    pieceDuration,
    splitPoint,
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
    pieceDuration,
    splitPoint,
  };

  useEffect(() => {
    let max = 0;
    for (const n of notes) if (n.duration > max) max = n.duration;
    noteTimingRef.current.maxDuration = max;
    dirtyRef.current = true;
  }, [notes]);

  const dragStateRef = useRef<{ active: boolean; lastY: number }>({
    active: false,
    lastY: 0,
  });

  useEffect(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;

    let disposed = false;
    let renderer: Renderer | null = null;
    let pixiReady = false;
    let use2DFallback = false;

    const stage = new Container();
    const bgGfx = new Graphics();
    const beamLayer = new Container();
    const glowLayer = new Container();
    const notesGfx = new Graphics();
    const labelLayer = new Container();
    const particleLayer = new Container();
    const strikeGfx = new Graphics();
    const progressGfx = new Graphics();

    stage.addChild(
      bgGfx,
      beamLayer,
      glowLayer,
      notesGfx,
      labelLayer,
      particleLayer,
      strikeGfx,
      progressGfx
    );

    let textures: ReturnType<typeof createProceduralTextures> | null = null;
    const beamPool: Sprite[] = [];
    const glowPool: Sprite[] = [];
    const particlePool: Sprite[] = [];
    const textPool: Text[] = [];
    let horizonSprite: Sprite | null = null;

    const getBeamSprite = (idx: number): Sprite | null => {
      if (!textures) return null;
      while (beamPool.length <= idx) {
        const s = new Sprite(textures.beam);
        s.blendMode = 'add';
        s.visible = false;
        beamLayer.addChild(s);
        beamPool.push(s);
      }
      return beamPool[idx];
    };

    const getGlowSprite = (idx: number): Sprite | null => {
      if (!textures) return null;
      while (glowPool.length <= idx) {
        const s = new Sprite(textures.bloomRect);
        s.blendMode = 'add';
        s.visible = false;
        glowLayer.addChild(s);
        glowPool.push(s);
      }
      return glowPool[idx];
    };

    const getParticleSprite = (idx: number): Sprite | null => {
      if (!textures) return null;
      while (particlePool.length <= idx) {
        const s = new Sprite(textures.glowCircle);
        s.blendMode = 'add';
        s.anchor.set(0.5);
        s.visible = false;
        particleLayer.addChild(s);
        particlePool.push(s);
      }
      return particlePool[idx];
    };

    const getTextSprite = (idx: number): Text => {
      while (textPool.length <= idx) {
        const t = new Text({
          text: '',
          style: {
            fontFamily: '"Plus Jakarta Sans", sans-serif',
            fontSize: 10,
            fontWeight: '700',
            fill: 0x060a14,
          },
        });
        t.visible = false;
        labelLayer.addChild(t);
        textPool.push(t);
      }
      return textPool[idx];
    };

    const spawnParticlesAtKey = (
      nx: number,
      nw: number,
      hitLineY: number,
      midi: number,
      colorHex: string
    ) => {
      const colorNum = hexToNumber(colorHex);
      const centerX = nx + nw / 2;
      const burstCount = isBlackKey(midi) ? 10 : 14;
      for (let i = 0; i < burstCount; i++) {
        const angle = -Math.PI * (0.08 + Math.random() * 0.84);
        const speed = 55 + Math.random() * 175;
        particlesRef.current.push({
          x: centerX + (Math.random() - 0.5) * nw * 0.65,
          y: hitLineY - 2,
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed,
          radius: 3 + Math.random() * 4.5,
          colorHex,
          colorNum,
          alpha: 0.95,
          life: 0,
          maxLife: 0.48 + Math.random() * 0.36,
        });
      }
      flashesRef.current.push({
        x: nx,
        w: nw,
        colorNum,
        life: 0,
        maxLife: 0.28,
      });
      if (particlesRef.current.length > 260) {
        particlesRef.current.splice(0, particlesRef.current.length - 260);
      }
      if (flashesRef.current.length > 36) {
        flashesRef.current.splice(0, flashesRef.current.length - 36);
      }
    };

    const buildKeyMap = (width: number, layout: KeyboardRange) => {
      const whiteKeyWidth = width / layout.totalWhiteKeys;
      const keyMap = new Map<number, { x: number; w: number; isBlack: boolean }>();
      for (const k of layout.keys) {
        keyMap.set(k.midi, {
          x: k.xWhiteUnits * whiteKeyWidth,
          w: k.widthUnits * whiteKeyWidth,
          isBlack: k.isBlack,
        });
      }
      return { whiteKeyWidth, keyMap };
    };

    const drawCanvas2DFallback = (
      nowMs: number,
      dt: number,
      width: number,
      height: number
    ) => {
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const targetW = Math.floor(width * dpr);
      const targetH = Math.floor(height * dpr);
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }

      const p = propsRef.current;
      const pb = playbackRef.current;
      const currentTime = pb.currentTime;

      ctx.save();
      ctx.scale(dpr, dpr);

      const bgGrad = ctx.createLinearGradient(0, 0, 0, height);
      bgGrad.addColorStop(0, '#04060D');
      bgGrad.addColorStop(0.6, '#070B16');
      bgGrad.addColorStop(1, '#090F1E');
      ctx.fillStyle = bgGrad;
      ctx.fillRect(0, 0, width, height);

      const { whiteKeyWidth, keyMap } = buildKeyMap(width, p.keyboardLayout);
      for (const k of p.keyboardLayout.keys) {
        const kx = k.xWhiteUnits * whiteKeyWidth;
        const kw = k.widthUnits * whiteKeyWidth;
        if (!k.isBlack) {
          ctx.strokeStyle = k.isC
            ? 'rgba(148, 163, 184, 0.14)'
            : 'rgba(148, 163, 184, 0.04)';
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(kx, 0);
          ctx.lineTo(kx, height);
          ctx.stroke();
        } else {
          ctx.fillStyle = 'rgba(2, 4, 10, 0.34)';
          ctx.fillRect(kx, 0, kw, height);
        }
      }

      const pxPerSec = Math.max(90, 175 * p.fallSpeedMultiplier);
      const hitLineY = height - 4;
      const visibleWindowSec = height / pxPerSec + 0.5;

      if (p.practiceMode !== 'free') {
        const beatSec = getBeatDurationSec(p.bpm, p.timeSignature);
        const beatsPerMeasure = Math.max(1, p.timeSignature[0] || 4);
        const firstBeatIdx = Math.max(0, Math.floor((currentTime - 0.5) / beatSec));
        const lastBeatIdx = Math.ceil((currentTime + visibleWindowSec) / beatSec);
        for (let b = firstBeatIdx; b <= lastBeatIdx; b++) {
          const y = hitLineY - (b * beatSec - currentTime) * pxPerSec;
          if (y < -20 || y > height + 10) continue;
          const isMeasureStart = b % beatsPerMeasure === 0;
          ctx.strokeStyle = isMeasureStart
            ? 'rgba(226, 232, 240, 0.16)'
            : 'rgba(148, 163, 184, 0.05)';
          ctx.lineWidth = isMeasureStart ? 1.2 : 1;
          ctx.beginPath();
          ctx.moveTo(0, y);
          ctx.lineTo(width, y);
          ctx.stroke();
        }

        const firstIdx = lowerBoundTime(
          p.notes,
          currentTime - 0.05 - noteTimingRef.current.maxDuration
        );
        const lastIdx = upperBoundTime(p.notes, currentTime + visibleWindowSec);
        for (let i = firstIdx; i < lastIdx; i++) {
          const note = p.notes[i];
          const noteEnd = note.time + note.duration;
          if (noteEnd < currentTime - 0.05) continue;
          const kg = keyMap.get(note.midi);
          if (!kg) continue;
          const rawBottomY = hitLineY - (note.time - currentTime) * pxPerSec;
          const rawTopY = hitLineY - (noteEnd - currentTime) * pxPerSec;
          const clampedBottomY = Math.min(hitLineY, rawBottomY);
          const clampedTopY = Math.min(clampedBottomY, rawTopY);
          const visibleH = clampedBottomY - clampedTopY;
          if (visibleH < 2) continue;
          const padX = Math.max(1.2, kg.w * 0.08);
          const nx = kg.x + padX;
          const nw = Math.max(4, kg.w - padX * 2);
          const nh = Math.max(6, visibleH);
          const radius = Math.min(7, nw * 0.38, nh * 0.45);
          const isActiveHand = p.handMode === 'both' || note.hand === p.handMode;
          const color = note.hand === 'right' ? p.rightHandColor : p.leftHandColor;
          ctx.fillStyle = hexToRgba(color, isActiveHand ? 0.94 : 0.28);
          ctx.beginPath();
          ctx.roundRect(nx, clampedTopY, nw, nh, radius);
          ctx.fill();
        }
      }

      if ((p.practiceMode === 'free' || p.practiceMode === 'listen') && pb.liveNotes.length > 0) {
        for (const ln of pb.liveNotes) {
          const kg = keyMap.get(ln.midi);
          if (!kg) continue;
          const startAge = Math.max(0, (nowMs - ln.startRealMs) / 1000);
          const endAge =
            ln.endRealMs === null ? 0 : Math.max(0, (nowMs - ln.endRealMs) / 1000);
          const bottomY = hitLineY - endAge * pxPerSec;
          const topY = hitLineY - startAge * pxPerSec;
          if (bottomY < -20) continue;
          const visTop = Math.max(-10, topY);
          const visBottom = Math.min(hitLineY, bottomY);
          const nh = Math.max(10, visBottom - visTop);
          const padX = Math.max(1.2, kg.w * 0.08);
          const nx = kg.x + padX;
          const nw = Math.max(4, kg.w - padX * 2);
          const color = ln.hand === 'right' ? p.rightHandColor : p.leftHandColor;
          ctx.fillStyle = hexToRgba(color, 0.92);
          ctx.beginPath();
          ctx.roundRect(nx, visTop, nw, nh, Math.min(7, nw * 0.38, nh * 0.45));
          ctx.fill();
        }
      }

      for (let i = particlesRef.current.length - 1; i >= 0; i--) {
        const pt = particlesRef.current[i];
        pt.life += dt;
        if (pt.life >= pt.maxLife) {
          particlesRef.current.splice(i, 1);
          continue;
        }
        pt.x += pt.vx * dt;
        pt.y += pt.vy * dt;
        pt.vy += 240 * dt;
        const alpha = (1 - pt.life / pt.maxLife) * pt.alpha;
        ctx.fillStyle = hexToRgba(pt.colorHex, alpha);
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, pt.radius * 0.5, 0, Math.PI * 2);
        ctx.fill();
      }

      ctx.fillStyle = 'rgba(186, 230, 253, 0.78)';
      ctx.fillRect(0, height - 2.5, width, 2.5);
      ctx.restore();
    };

    const drawPixiFrame = (nowMs: number, forceRender = false) => {
      const dt = Math.min(0.05, Math.max(0.001, (nowMs - lastFrameMsRef.current) / 1000));
      lastFrameMsRef.current = nowMs;

      const width = container.clientWidth;
      const height = container.clientHeight;
      if (width <= 0 || height <= 0) return;

      const p = propsRef.current;
      const pb = playbackRef.current;
      const currentTime = pb.currentTime;

      if (Math.abs(currentTime - lastTimeRef.current) > 0.35 || currentTime < lastTimeRef.current) {
        triggeredImpactIdsRef.current.clear();
      }
      lastTimeRef.current = currentTime;

      // Check if anything changed since last static frame (saves CPU in SwiftShader / idle pause!)
      const activeSig = `${pb.activeHeldMidis.size}|${pb.expectedWaitMidis.size}|${pb.expectedHoldMidis.size}|${pb.liveNotes.length}|${currentTime.toFixed(4)}`;
      const hasAnimation =
        pb.isPlaying ||
        particlesRef.current.length > 0 ||
        flashesRef.current.length > 0 ||
        ((p.practiceMode === 'free' || p.practiceMode === 'listen') &&
          pb.liveNotes.some((ln) => nowMs - (ln.endRealMs ?? nowMs) < 12000));

      if (!forceRender && !dirtyRef.current && !hasAnimation && activeSig === lastActiveSignatureRef.current) {
        return;
      }
      lastActiveSignatureRef.current = activeSig;
      dirtyRef.current = false;

      if (use2DFallback) {
        drawCanvas2DFallback(nowMs, dt, width, height);
        return;
      }

      if (!pixiReady || !renderer || !textures) return;

      // 1. Background, lanes, measure & beat grid
      bgGfx.clear();
      bgGfx.rect(0, 0, width, height).fill({ color: 0x04060d });

      const { whiteKeyWidth, keyMap } = buildKeyMap(width, p.keyboardLayout);
      for (const k of p.keyboardLayout.keys) {
        const kx = k.xWhiteUnits * whiteKeyWidth;
        const kw = k.widthUnits * whiteKeyWidth;
        if (!k.isBlack) {
          bgGfx
            .moveTo(kx, 0)
            .lineTo(kx, height)
            .stroke({
              width: 1,
              color: 0x94a3b8,
              alpha: k.isC ? 0.14 : 0.04,
            });
        } else {
          bgGfx.rect(kx, 0, kw, height).fill({ color: 0x02040a, alpha: 0.34 });
        }
      }

      const pxPerSec = Math.max(90, 175 * p.fallSpeedMultiplier);
      const hitLineY = height - 4;
      const visibleWindowSec = height / pxPerSec + 0.5;

      let textIdx = 0;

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
          bgGfx
            .moveTo(0, y)
            .lineTo(width, y)
            .stroke({
              width: isMeasureStart ? 1.2 : 1,
              color: isMeasureStart ? 0xe2e8f0 : 0x94a3b8,
              alpha: isMeasureStart ? 0.16 : 0.05,
            });

          if (isMeasureStart && y > 18) {
            const measureNum = Math.round(b / beatsPerMeasure) + 1;
            const t = getTextSprite(textIdx++);
            t.text = `M${measureNum}`;
            t.style.fontFamily = '"JetBrains Mono", monospace';
            t.style.fontSize = 10;
            t.style.fontWeight = '600';
            t.style.fill = 0x94a3b8;
            t.alpha = 0.52;
            t.anchor.set(0, 1);
            t.position.set(10, y - 3);
            t.visible = true;
          }
        }

        if (p.loopEnabled) {
          const yStart = hitLineY - (p.loopStartTime - currentTime) * pxPerSec;
          const yEnd = hitLineY - (p.loopEndTime - currentTime) * pxPerSec;
          if (yStart >= 0 && yStart <= height) {
            bgGfx
              .moveTo(0, yStart)
              .lineTo(width, yStart)
              .stroke({ width: 1.5, color: 0x38bdf8, alpha: 0.55 });
          }
          if (yEnd >= 0 && yEnd <= height) {
            bgGfx
              .moveTo(0, yEnd)
              .lineTo(width, yEnd)
              .stroke({ width: 1.5, color: 0xf59e0b, alpha: 0.6 });
          }
        }
      }

      // 2. Active key vertical additive light columns
      let beamIdx = 0;
      if (p.visualIntensity !== 'minimal') {
        const beamAlpha = p.visualIntensity === 'full' ? 0.34 : 0.18;
        for (const midi of pb.activeHeldMidis) {
          const rect = keyMap.get(midi);
          if (!rect) continue;
          const sp = getBeamSprite(beamIdx++);
          if (!sp) continue;
          const isRight = midi >= p.splitPoint;
          sp.tint = hexToNumber(isRight ? p.rightHandColor : p.leftHandColor);
          sp.alpha = beamAlpha;
          sp.position.set(rect.x - rect.w * 0.15, height * 0.32);
          sp.width = rect.w * 1.3;
          sp.height = height * 0.68;
          sp.visible = true;
        }
      }
      for (let i = beamIdx; i < beamPool.length; i++) beamPool[i].visible = false;

      // 3. Falling Score Notes + Additive Bloom Halos
      notesGfx.clear();
      let glowIdx = 0;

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

          let baseHex = note.hand === 'right' ? p.rightHandColor : p.leftHandColor;
          const judgment = pb.judgments.get(note.id);
          if ((p.practiceMode === 'rhythm' || p.practiceMode === 'wait') && judgment) {
            if (judgment === 'perfect' || judgment === 'good') {
              if (p.practiceMode === 'rhythm') baseHex = '#10B981';
            } else if (judgment === 'miss' || judgment === 'wrong' || judgment === 'late') {
              baseHex = '#EF4444';
            }
          }
          const colorNum = hexToNumber(baseHex);

          const isHitting = note.time <= currentTime && noteEnd >= currentTime;
          const isWaitSatisfiedNow =
            p.practiceMode === 'wait' &&
            pb.satisfiedWaitIds.has(note.id) &&
            Math.abs(note.time - currentTime) <= 0.25;
          const isWaitAttackExpected =
            pb.expectedWaitMidis.has(note.midi) && Math.abs(note.time - currentTime) < 0.22;
          const isWaitHoldExpected =
            pb.expectedHoldMidis.has(note.midi) && isHitting;
          const opacity = isActiveHand ? 0.94 : 0.25;

          if (
            (isHitting || isWaitSatisfiedNow) &&
            isActiveHand &&
            (pb.isPlaying || isWaitSatisfiedNow) &&
            p.visualIntensity === 'full' &&
            !triggeredImpactIdsRef.current.has(note.id)
          ) {
            triggeredImpactIdsRef.current.add(note.id);
            spawnParticlesAtKey(nx, nw, hitLineY, note.midi, baseHex);
          }

          // WebGL additive glow aura around active / approaching notes
          const nearStrike = clampedBottomY > hitLineY - 210;
          if (
            isActiveHand &&
            p.visualIntensity !== 'minimal' &&
            (isHitting || isWaitAttackExpected || (nearStrike && p.visualIntensity === 'full'))
          ) {
            const gSp = getGlowSprite(glowIdx++);
            if (gSp) {
              const expandX = isHitting || isWaitAttackExpected ? nw * 0.75 : nw * 0.42;
              const expandY = isHitting || isWaitAttackExpected ? 18 : 10;
              gSp.tint = colorNum;
              gSp.alpha =
                isHitting || isWaitAttackExpected
                  ? p.visualIntensity === 'full'
                    ? 0.72
                    : 0.42
                  : 0.26;
              gSp.position.set(nx - expandX, ny - expandY);
              gSp.width = nw + expandX * 2;
              gSp.height = nh + expandY * 2;
              gSp.visible = true;
            }
          }

          // Note body + subtle top cap sheen
          notesGfx.roundRect(nx, ny, nw, nh, radius).fill({ color: colorNum, alpha: opacity });
          if (nw >= 6 && nh >= 10) {
            notesGfx
              .roundRect(nx + 1.5, ny + 1.5, nw - 3, Math.min(3, nh * 0.22), 1.5)
              .fill({ color: 0xffffff, alpha: isActiveHand ? 0.28 : 0.1 });
          }
          if (isWaitHoldExpected) {
            notesGfx
              .roundRect(nx + 0.75, ny + 0.75, nw - 1.5, nh - 1.5, Math.max(1, radius - 0.75))
              .stroke({ width: 1.8, color: 0xffffff, alpha: 0.9 });
          } else if (p.visualIntensity !== 'minimal' && nw >= 8 && nh >= 12) {
            notesGfx
              .roundRect(nx + 0.5, ny + 0.5, nw - 1, nh - 1, Math.max(1, radius - 0.5))
              .stroke({ width: 1, color: 0xffffff, alpha: isHitting ? 0.78 : 0.26 });
          }

          // Crisp note label & fingering
          if (isActiveHand && nh >= 18 && nw >= 14) {
            if (p.showNoteNamesOnBars) {
              const noteText = midiToSolfege(note.midi, { includeOctave: nw >= 28 });
              const t = getTextSprite(textIdx++);
              t.text = noteText;
              t.style.fontFamily = '"Plus Jakarta Sans", sans-serif';
              t.style.fontSize = Math.min(11, Math.max(8, Math.floor(nw * 0.46)));
              t.style.fontWeight = '700';
              t.style.fill = 0x060a14;
              t.alpha = 0.94;
              t.anchor.set(0.5, 1);
              t.position.set(nx + nw / 2, clampedBottomY - 3);
              t.visible = true;
            }

            if (
              p.showFingerings &&
              note.fingering !== undefined &&
              (!p.showNoteNamesOnBars || nh >= 34)
            ) {
              const badgeRadius = Math.min(7.5, Math.max(5.5, nw * 0.28));
              const cx = nx + nw / 2;
              const cy = p.showNoteNamesOnBars
                ? Math.max(ny + badgeRadius + 3, clampedBottomY - 21)
                : Math.max(ny + badgeRadius + 2, clampedBottomY - badgeRadius - 4);
              if (cy - badgeRadius >= ny + 2) {
                notesGfx
                  .circle(cx, cy, badgeRadius)
                  .fill({ color: 0x060a14, alpha: 0.68 })
                  .stroke({ width: 0.9, color: 0xffffff, alpha: 0.5 });

                const ft = getTextSprite(textIdx++);
                ft.text = `${note.fingering}`;
                ft.style.fontFamily = '"JetBrains Mono", monospace';
                ft.style.fontSize = Math.max(8, Math.floor(badgeRadius * 1.25));
                ft.style.fontWeight = '700';
                ft.style.fill = 0xf8fafc;
                ft.alpha = 1;
                ft.anchor.set(0.5, 0.5);
                ft.position.set(cx, cy + 0.5);
                ft.visible = true;
              }
            }
          }
        }
      }

      // 4. Live Played Notes (Free Play or Écoute mode)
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
          const liveHex = ln.hand === 'right' ? p.rightHandColor : p.leftHandColor;
          const liveColorNum = hexToNumber(liveHex);

          if (p.visualIntensity === 'full' && !triggeredLiveIdsRef.current.has(ln.id)) {
            triggeredLiveIdsRef.current.add(ln.id);
            spawnParticlesAtKey(nx, nw, hitLineY, ln.midi, liveHex);
          }

          if (ln.endRealMs === null && p.visualIntensity !== 'minimal') {
            const gSp = getGlowSprite(glowIdx++);
            if (gSp) {
              gSp.tint = liveColorNum;
              gSp.alpha = 0.65;
              gSp.position.set(nx - nw * 0.55, visTop - 10);
              gSp.width = nw * 2.1;
              gSp.height = nh + 20;
              gSp.visible = true;
            }
          }

          notesGfx.roundRect(nx, visTop, nw, nh, radius).fill({ color: liveColorNum, alpha: 0.94 });
          if (nw >= 6 && nh >= 10) {
            notesGfx
              .roundRect(nx + 1.5, visTop + 1.5, nw - 3, Math.min(3, nh * 0.22), 1.5)
              .fill({ color: 0xffffff, alpha: 0.28 });
          }

          if (nw >= 14 && nh >= 16 && p.showNoteNamesOnBars) {
            const t = getTextSprite(textIdx++);
            t.text = midiToSolfege(ln.midi, { includeOctave: nw >= 26 });
            t.style.fontFamily = '"Plus Jakarta Sans", sans-serif';
            t.style.fontSize = Math.min(11, Math.max(8, Math.floor(nw * 0.46)));
            t.style.fontWeight = '700';
            t.style.fill = 0x060a14;
            t.alpha = 0.94;
            t.anchor.set(0.5, 1);
            t.position.set(nx + nw / 2, visBottom - 3);
            t.visible = true;
          }
        }
      }

      // 5. Strike-line impact shockwaves
      for (let i = flashesRef.current.length - 1; i >= 0; i--) {
        const fl = flashesRef.current[i];
        fl.life += dt;
        if (fl.life >= fl.maxLife) {
          flashesRef.current.splice(i, 1);
          continue;
        }
        const prog = fl.life / fl.maxLife;
        const gSp = getGlowSprite(glowIdx++);
        if (gSp) {
          gSp.tint = fl.colorNum;
          gSp.alpha = (1 - prog) * 0.85;
          const expand = fl.w * (0.8 + prog * 0.9);
          gSp.position.set(fl.x - expand * 0.5, hitLineY - 26);
          gSp.width = fl.w + expand;
          gSp.height = 46;
          gSp.visible = true;
        }
      }

      for (let i = glowIdx; i < glowPool.length; i++) glowPool[i].visible = false;
      for (let i = textIdx; i < textPool.length; i++) textPool[i].visible = false;

      // 6. Additive GPU Particles
      let pIdx = 0;
      if (p.visualIntensity === 'full' && particlesRef.current.length > 0) {
        for (let i = particlesRef.current.length - 1; i >= 0; i--) {
          const pt = particlesRef.current[i];
          pt.life += dt;
          if (pt.life >= pt.maxLife) {
            particlesRef.current.splice(i, 1);
            continue;
          }
          pt.x += pt.vx * dt;
          pt.y += pt.vy * dt;
          pt.vy += 240 * dt;
          const progress = pt.life / pt.maxLife;
          const sp = getParticleSprite(pIdx++);
          if (sp) {
            sp.tint = pt.colorNum;
            sp.alpha = (1 - progress) * pt.alpha;
            const size = pt.radius * 3.4 * (1 - progress * 0.45);
            sp.position.set(pt.x, pt.y);
            sp.width = size;
            sp.height = size * (1 + Math.min(0.9, Math.abs(pt.vy) / 220));
            sp.visible = true;
          }
        }
      } else if (p.visualIntensity !== 'full') {
        particlesRef.current = [];
      }
      for (let i = pIdx; i < particlePool.length; i++) particlePool[i].visible = false;

      // 7. Luminous strike line + horizon glow
      if (horizonSprite) {
        horizonSprite.visible = p.visualIntensity !== 'minimal';
        horizonSprite.position.set(0, height - 34);
        horizonSprite.width = width;
        horizonSprite.height = 34;
        horizonSprite.alpha = p.visualIntensity === 'full' ? 0.22 : 0.1;
      }

      strikeGfx.clear();
      strikeGfx.rect(0, height - 2.5, width, 2.5).fill({ color: 0xbae6fd, alpha: 0.72 });

      // 8. Ultra-thin 2px progress hairline at top edge (zero extra layout height!)
      progressGfx.clear();
      if (p.practiceMode !== 'free' && p.pieceDuration > 0) {
        const pct = Math.max(0, Math.min(1, currentTime / p.pieceDuration));
        progressGfx.rect(0, 0, width, 2).fill({ color: 0xffffff, alpha: 0.06 });
        if (p.loopEnabled) {
          const sx = Math.max(0, Math.min(1, p.loopStartTime / p.pieceDuration)) * width;
          const ex = Math.max(0, Math.min(1, p.loopEndTime / p.pieceDuration)) * width;
          progressGfx.rect(sx, 0, Math.max(2, ex - sx), 2).fill({ color: 0xf59e0b, alpha: 0.5 });
        }
        progressGfx.rect(0, 0, width * pct, 2).fill({ color: 0x38bdf8, alpha: 0.85 });
      }

      renderer.render(stage);
    };

    const drawFrame = (nowMs: number, forceRender = false) => {
      drawPixiFrame(nowMs, forceRender);
    };

    drawOnceRef.current = drawFrame;
    canvasDrawCallbackRef.current = (nowMs: number) => drawFrame(nowMs, false);

    const resize = () => {
      if (disposed) return;
      const w = container.clientWidth;
      const h = container.clientHeight;
      if (w <= 0 || h <= 0) return;
      if (renderer && pixiReady) {
        renderer.resize(w, h);
      }
      dirtyRef.current = true;
      drawFrame(performance.now(), true);
    };

    const ro = new ResizeObserver(resize);
    ro.observe(container);

    // Initialize PixiJS 8 WebGL renderer asynchronously with graceful Canvas2D fallback
    (async () => {
      try {
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const w = Math.max(1, container.clientWidth);
        const h = Math.max(1, container.clientHeight);

        const r = await autoDetectRenderer({
          canvas,
          width: w,
          height: h,
          backgroundColor: 0x04060d,
          antialias: true,
          powerPreference: 'high-performance',
          preference: 'webgl',
          resolution: dpr,
          autoDensity: true,
        });

        if (disposed) {
          r.destroy(true);
          return;
        }

        renderer = r;
        textures = createProceduralTextures();
        horizonSprite = new Sprite(textures.horizon);
        horizonSprite.blendMode = 'add';
        horizonSprite.tint = 0x38bdf8;
        const strikeIdx = stage.getChildIndex(strikeGfx);
        stage.addChildAt(horizonSprite, strikeIdx);
        pixiReady = true;
        canvas.dataset.renderer = 'webgl-pixi8';
        resize();
      } catch {
        if (!disposed) {
          use2DFallback = true;
          canvas.dataset.renderer = 'canvas2d-fallback';
          dirtyRef.current = true;
          drawFrame(performance.now(), true);
        }
      }
    })();

    return () => {
      disposed = true;
      canvasDrawCallbackRef.current = null;
      drawOnceRef.current = () => {};
      ro.disconnect();
      if (textures) {
        textures.glowCircle.destroy(true);
        textures.bloomRect.destroy(true);
        textures.beam.destroy(true);
        textures.horizon.destroy(true);
      }
      stage.destroy({ children: true });
      if (renderer) {
        renderer.destroy(false);
        renderer = null;
      }
    };
  }, [canvasDrawCallbackRef, playbackRef]);

  useEffect(() => {
    dirtyRef.current = true;
    drawOnceRef.current(performance.now(), true);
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
    pieceDuration,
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
    dirtyRef.current = true;
    drawOnceRef.current(performance.now(), true);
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
    dirtyRef.current = true;
    drawOnceRef.current(performance.now(), true);
  };

  return (
    <div ref={containerRef} className="w-full h-full relative overflow-hidden">
      <canvas
        ref={canvasRef}
        data-testid="falling-notes-canvas"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onWheel={handleWheel}
        className="block w-full h-full touch-none cursor-grab active:cursor-grabbing"
        aria-label="Cascade lumineuse des notes"
      />
    </div>
  );
};
