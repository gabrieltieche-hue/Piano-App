import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CalibrationMicroModal } from './components/CalibrationMicroModal';
import {
  FallingNotesCanvas,
  type CanvasPlaybackRef,
} from './components/FallingNotesCanvas';
import { LibraryImportModal } from './components/LibraryImportModal';
import { LockOverlay } from './components/LockOverlay';
import { MeasureTimeline } from './components/MeasureTimeline';
import { NoteRetouchEditor } from './components/NoteRetouchEditor';
import { OfflineIndicator } from './components/OfflineIndicator';
import { PracticeControlsBar } from './components/PracticeControlsBar';
import { ScoreProgressModal } from './components/ScoreProgressModal';
import { SettingsDrawer } from './components/SettingsDrawer';
import { SheetMusicStrip } from './components/SheetMusicStrip';
import { TopToolbar } from './components/TopToolbar';
import { VirtualKeyboard } from './components/VirtualKeyboard';
import { useWakeLock } from './hooks/useWakeLock';
import { audioEngine } from './services/audioEngine';
import {
  deletePieceFromDb,
  loadAllPieces,
  loadPracticeSettings,
  loadSessionsForPiece,
  savePiece,
  savePracticeSettings,
  saveSessionRecord,
} from './services/libraryDb';
import {
  micAudioInputService,
  type MicInputStatus,
} from './services/micAudioInputService';
import {
  type MidiDeviceStatus,
  webMidiService,
} from './services/webMidiService';
import {
  type Hand,
  type LivePlayedNote,
  type NoteEvent,
  type NoteJudgmentRecord,
  type Piece,
  type PracticeMode,
  type PracticeSettings,
  type SessionRecord,
  type VisualIntensity,
} from './types/music';
import { identifyChordFrench } from './utils/acousticPitchEngine';
import {
  applySplitPointToNotes,
  calculateSessionSummary,
  computeNextAutoProgressTempo,
  evaluateRhythmKeyPress,
  evaluateWaitMode,
  getBeatDurationSec,
  getLoopTimeRange,
  getMeasureDurationSec,
  isHandActive,
  recomputePieceMeasures,
  type SessionSummary,
} from './utils/practiceEngine';
import {
  computeMaxNoteDuration,
  lowerBoundTime,
  NoteCursor,
  upperBoundTime,
} from './utils/noteTimeline';
import {
  buildKeyboardLayout,
  computeKeyboardRange,
  midiToSolfege,
} from './utils/solfege';
import { STARTER_PIECES } from './utils/starterPieces';

// Computer keyboard fallback mapping around Do4 (MIDI 60)
const KEY_TO_MIDI: Record<string, number> = {
  a: 60,
  w: 61,
  s: 62,
  e: 63,
  d: 64,
  f: 65,
  t: 66,
  g: 67,
  y: 68,
  h: 69,
  u: 70,
  j: 71,
  k: 72,
  o: 73,
  l: 74,
};

function setsEqual(a: Set<number>, b: Set<number>): boolean {
  if (a.size !== b.size) return false;
  for (const item of a) {
    if (!b.has(item)) return false;
  }
  return true;
}

export default function App() {
  const [pieces, setPieces] = useState<Piece[]>(STARTER_PIECES);
  const [activePieceId, setActivePieceId] = useState<string>(STARTER_PIECES[0].id);
  const [settings, setSettings] = useState<PracticeSettings>(() =>
    loadPracticeSettings()
  );

  // Per-session transport & training state
  const [practiceMode, setPracticeMode] = useState<PracticeMode>('wait');
  const [tempoPercent, setTempoPercent] = useState<number>(100);
  const [loopEnabled, setLoopEnabled] = useState<boolean>(false);
  const [loopStartMeasure, setLoopStartMeasure] = useState<number>(1);
  const [loopEndMeasure, setLoopEndMeasure] = useState<number>(1);

  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [isPausedByWait, setIsPausedByWait] = useState<boolean>(false);
  const [isLoopPausing, setIsLoopPausing] = useState<boolean>(false);
  const [currentMeasure, setCurrentMeasure] = useState<number>(1);
  const [sheetTime, setSheetTime] = useState<number>(0);
  const [metronomeVisualBeat, setMetronomeVisualBeat] = useState<{
    tick: number;
    accent: boolean;
  } | null>(null);

  // Visual key feedback state
  const [activeHeldMidis, setActiveHeldMidis] = useState<Set<number>>(new Set());
  const [expectedWaitMidis, setExpectedWaitMidis] = useState<Set<number>>(new Set());
  const [expectedHoldMidis, setExpectedHoldMidis] = useState<Set<number>>(new Set());
  const [freeLiveNotesCount, setFreeLiveNotesCount] = useState<number>(0);
  const [sustainDown, setSustainDown] = useState<boolean>(false);
  const [measureErrors, setMeasureErrors] = useState<Record<number, number>>({});
  const [sessionHistory, setSessionHistory] = useState<SessionRecord[]>([]);
  const [lastLoopSummary, setLastLoopSummary] = useState<SessionSummary | null>(null);

  // Overlays & UI state
  const [toolbarCollapsed, setToolbarCollapsed] = useState<boolean>(false);
  const [showMeasureRail, setShowMeasureRail] = useState<boolean>(false);
  const [isLocked, setIsLocked] = useState<boolean>(false);
  const [showLibrary, setShowLibrary] = useState<boolean>(false);
  const [showMicModal, setShowMicModal] = useState<boolean>(false);
  const [showEditor, setShowEditor] = useState<boolean>(false);
  const [showSettings, setShowSettings] = useState<boolean>(false);
  const [showScoreModal, setShowScoreModal] = useState<boolean>(false);
  const [bannerMessage, setBannerMessage] = useState<string | null>(null);

  const [midiStatus, setMidiStatus] = useState<MidiDeviceStatus>({
    supported: false,
    connected: false,
    deviceNames: [],
    isYamaha: false,
  });

  const [micStatus, setMicStatus] = useState<MicInputStatus>({
    active: false,
    calibrated: false,
    permissionError: null,
    liveLevel: 0,
    sampleRate: 48000,
  });

  // High-frequency mutable engine refs
  const playbackRef = useRef<CanvasPlaybackRef>({
    currentTime: 0,
    isPlaying: false,
    isPausedByWait: false,
    activeHeldMidis: new Set(),
    expectedWaitMidis: new Set(),
    expectedHoldMidis: new Set(),
    satisfiedWaitIds: new Set(),
    judgments: new Map(),
    tempoScale: 1,
    sustainDown: false,
    liveNotes: [],
  });

  const canvasDrawCallbackRef = useRef<((nowMs: number) => void) | null>(null);
  const satisfiedWaitIdsRef = useRef<Set<string>>(new Set());
  const triggeredListenIdsRef = useRef<Set<string>>(new Set());
  const judgedNoteIdsRef = useRef<Set<string>>(new Set());
  const judgmentRecordsRef = useRef<NoteJudgmentRecord[]>([]);
  const wrongKeyCountRef = useRef<number>(0);
  const stepHadErrorRef = useRef<boolean>(false);
  const waitStartMsRef = useRef<number | null>(null);
  const measureErrorsRef = useRef<Record<number, number>>({});
  const lastMetronomeBeatRef = useRef<number>(-1);
  const loopPauseTimerRef = useRef<number | null>(null);
  const bannerTimerRef = useRef<number | null>(null);
  const micHoldExpiryRef = useRef<Map<number, number>>(new Map());
  const latchedWaitMicMidisRef = useRef<Set<number>>(new Set());
  const consumedWaitMidisRef = useRef<Set<number>>(new Set());
  const lastSavedLoopMetaRef = useRef<{
    key: string;
    accuracy: number;
    tempo: number;
    timestamp: number;
  } | null>(null);
  const userHeldMidisRef = useRef<Set<number>>(new Set());
  const downKeysRef = useRef<Set<string>>(new Set());

  const activePiece = useMemo(
    () => pieces.find((p) => p.id === activePieceId) ?? pieces[0],
    [pieces, activePieceId]
  );

  // Sorted timeline + widest note: every per-frame lookup becomes a binary
  // search instead of a scan over the whole score (the main source of lag).
  const sortedNotes = useMemo(() => {
    const source = activePiece.notes;
    for (let i = 1; i < source.length; i++) {
      if (source[i].time < source[i - 1].time) {
        return [...source].sort((a, b) => a.time - b.time || a.midi - b.midi);
      }
    }
    return source;
  }, [activePiece.notes]);
  const maxNoteDuration = useMemo(
    () => computeMaxNoteDuration(sortedNotes),
    [sortedNotes]
  );

  const timelineRef = useRef<{ notes: NoteEvent[]; maxDuration: number }>({
    notes: [],
    maxDuration: 0,
  });
  timelineRef.current = { notes: sortedNotes, maxDuration: maxNoteDuration };

  const autoCursorRef = useRef(new NoteCursor());
  const rhythmMissCursorRef = useRef(new NoteCursor());
  const lastScheduledTimeRef = useRef<number>(-1);

  // Keep Lenovo tablet display awake whenever actively practicing or listening
  useWakeLock(
    isPlaying ||
      isLoopPausing ||
      midiStatus.connected ||
      micStatus.active ||
      practiceMode === 'free'
  );

  const keyboardLayout = useMemo(() => {
    const range = computeKeyboardRange(
      activePiece.notes,
      practiceMode === 'free' ? '88' : settings.keyboardZoomMode
    );
    return buildKeyboardLayout(range.minMidi, range.maxMidi);
  }, [activePiece.notes, practiceMode, settings.keyboardZoomMode]);

  // Dynamic hand color map based on notes near current playback position
  const expectedHandByMidi = useMemo(() => {
    const map = new Map<number, Hand>();
    if (practiceMode === 'free') {
      for (let m = 21; m <= 108; m++) {
        map.set(m, m >= activePiece.splitPoint ? 'right' : 'left');
      }
      return map;
    }
    // Pass 1: global fallback
    for (const n of activePiece.notes) {
      if (!map.has(n.midi)) map.set(n.midi, n.hand);
    }
    // Pass 2: override with notes closest to current window [sheetTime - 0.15 .. sheetTime + 2.5]
    for (const n of activePiece.notes) {
      if (n.time + n.duration >= sheetTime - 0.15 && n.time <= sheetTime + 2.5) {
        if (isHandActive(n.hand, settings.handMode)) {
          map.set(n.midi, n.hand);
        }
      }
    }
    return map;
  }, [activePiece.notes, activePiece.splitPoint, practiceMode, settings.handMode, sheetTime]);

  const loopBounds = useMemo(
    () =>
      getLoopTimeRange(
        activePiece.bpm,
        activePiece.timeSignature,
        loopStartMeasure,
        loopEndMeasure
      ),
    [activePiece.bpm, activePiece.timeSignature, loopStartMeasure, loopEndMeasure]
  );

  // Live Do Ré Mi & Chord readout during Free Play / Écoute
  const livePlayReadout = useMemo(() => {
    if ((practiceMode !== 'free' && practiceMode !== 'listen') || activeHeldMidis.size === 0) {
      return null;
    }
    const sorted = Array.from(activeHeldMidis).sort((a, b) => a - b);
    const noteNames = sorted.map((m) => midiToSolfege(m)).join(' · ');
    const chord = identifyChordFrench(sorted);
    return { noteNames, chord };
  }, [activeHeldMidis, practiceMode]);

  const showNotice = useCallback((msg: string) => {
    setBannerMessage(msg);
    if (bannerTimerRef.current !== null) {
      window.clearTimeout(bannerTimerRef.current);
    }
    bannerTimerRef.current = window.setTimeout(() => {
      setBannerMessage(null);
    }, 3200);
  }, []);

  // Load saved library & sessions on mount
  useEffect(() => {
    let mounted = true;
    loadAllPieces().then((loaded) => {
      if (!mounted || loaded.length === 0) return;
      setPieces(loaded);
      const first = loaded[0];
      setActivePieceId(first.id);
      setTempoPercent(first.lastTempoPercent ?? 100);
      setLoopStartMeasure(first.lastLoopStartMeasure ?? 1);
      setLoopEndMeasure(first.lastLoopEndMeasure ?? Math.min(2, first.totalMeasures));
      setLoopEnabled(first.lastLoopEnabled ?? false);
      if (first.lastHandSelection) {
        setSettings((prev) => ({ ...prev, handMode: first.lastHandSelection! }));
      }
    });
    return () => {
      mounted = false;
      micAudioInputService.stop();
    };
  }, []);

  useEffect(() => {
    loadSessionsForPiece(activePiece.id).then(setSessionHistory);
  }, [activePiece.id]);

  const updateSettings = useCallback((patch: Partial<PracticeSettings>) => {
    setSettings((prev) => {
      const next = { ...prev, ...patch };
      savePracticeSettings(next);
      return next;
    });
  }, []);

  const persistPiecePreferences = useCallback(
    (patch: Partial<Piece>) => {
      setPieces((prev) =>
        prev.map((p) => {
          if (p.id !== activePiece.id) return p;
          const updated = { ...p, ...patch };
          savePiece(updated);
          return updated;
        })
      );
    },
    [activePiece.id]
  );

  const clearLoopPause = useCallback(() => {
    if (loopPauseTimerRef.current !== null) {
      window.clearTimeout(loopPauseTimerRef.current);
      loopPauseTimerRef.current = null;
    }
    setIsLoopPausing(false);
  }, []);

  const resetTracking = useCallback(
    (targetTime: number, preserveLoopSummary = false) => {
      playbackRef.current.currentTime = targetTime;
      playbackRef.current.isPausedByWait = false;
      playbackRef.current.expectedWaitMidis = new Set();
      playbackRef.current.expectedHoldMidis = new Set();
      playbackRef.current.satisfiedWaitIds = new Set();
      playbackRef.current.judgments = new Map();
      satisfiedWaitIdsRef.current.clear();
      triggeredListenIdsRef.current.clear();
      judgedNoteIdsRef.current.clear();
      judgmentRecordsRef.current = [];
      wrongKeyCountRef.current = 0;
      stepHadErrorRef.current = false;
      waitStartMsRef.current = null;
      measureErrorsRef.current = {};
      lastMetronomeBeatRef.current = -1;
      micHoldExpiryRef.current.clear();
      latchedWaitMicMidisRef.current.clear();
      consumedWaitMidisRef.current.clear();
      micAudioInputService.resetTargetTracking();
      autoCursorRef.current.seek(timelineRef.current.notes, targetTime - 0.02);
      rhythmMissCursorRef.current.seek(timelineRef.current.notes, targetTime - 0.02);
      lastScheduledTimeRef.current = targetTime;

      if (!preserveLoopSummary) {
        setLastLoopSummary(null);
        lastSavedLoopMetaRef.current = null;
      }
      setMeasureErrors({});
      setExpectedWaitMidis(new Set());
      setExpectedHoldMidis(new Set());
      setIsPausedByWait(false);
      setMetronomeVisualBeat(null);
      setSheetTime(targetTime);

      const mDur = getMeasureDurationSec(activePiece.bpm, activePiece.timeSignature);
      setCurrentMeasure(Math.max(1, Math.floor(targetTime / mDur) + 1));
    },
    [activePiece.bpm, activePiece.timeSignature]
  );

  const closeAllLiveNotes = useCallback((clearKeys = true) => {
    const nowReal = performance.now();
    for (const ln of playbackRef.current.liveNotes) {
      if (ln.endRealMs === null) {
        ln.endRealMs = nowReal;
      }
    }
    if (clearKeys) {
      userHeldMidisRef.current.clear();
      micHoldExpiryRef.current.clear();
      micAudioInputService.resetFreeTracking();
      playbackRef.current.activeHeldMidis.clear();
      setActiveHeldMidis(new Set());
    }
  }, []);

  const stopPlayback = useCallback(() => {
    clearLoopPause();
    playbackRef.current.isPlaying = false;
    setIsPlaying(false);
    setIsPausedByWait(false);
    setMetronomeVisualBeat(null);
    closeAllLiveNotes(true);
    audioEngine.stopAll();
  }, [clearLoopPause, closeAllLiveNotes]);

  const startPlayback = useCallback(
    (withPauseSec = 0) => {
      audioEngine.unlock();
      clearLoopPause();

      const startTransportNow = () => {
        setIsLoopPausing(false);
        playbackRef.current.isPlaying = true;
        setIsPlaying(true);
      };

      if (withPauseSec > 0) {
        playbackRef.current.isPlaying = false;
        setIsPlaying(false);
        setIsLoopPausing(true);
        loopPauseTimerRef.current = window.setTimeout(
          startTransportNow,
          withPauseSec * 1000
        );
      } else {
        startTransportNow();
      }
    },
    [clearLoopPause]
  );

  const buildLiveSummary = useCallback(() => {
    const startT = loopEnabled ? loopBounds.startTime : 0;
    const endT = loopEnabled ? loopBounds.endTime : activePiece.duration;
    const targetNotes = activePiece.notes.filter(
      (n) =>
        isHandActive(n.hand, settings.handMode) &&
        n.time >= startT - 0.01 &&
        n.time <= endT + 0.01
    );
    return calculateSessionSummary({
      judgments: judgmentRecordsRef.current,
      wrongKeyCount: wrongKeyCountRef.current,
      totalTargetNotes: targetNotes.length,
      measureErrors: measureErrorsRef.current,
    });
  }, [
    activePiece.duration,
    activePiece.notes,
    loopBounds.endTime,
    loopBounds.startTime,
    loopEnabled,
    settings.handMode,
  ]);

  const recordCurrentSession = useCallback(
    async (options?: { isLoopPass?: boolean }) => {
      const summary = buildLiveSummary();
      if (summary.notesTotal === 0 || judgmentRecordsRef.current.length === 0) {
        return summary;
      }

      if (options?.isLoopPass) {
        const key = `${activePiece.id}|${practiceMode}|${settings.handMode}|${loopStartMeasure}-${loopEndMeasure}`;
        const prev = lastSavedLoopMetaRef.current;
        const now = Date.now();
        const shouldSaveLoop =
          !prev ||
          prev.key !== key ||
          prev.tempo !== tempoPercent ||
          summary.overallAccuracy > prev.accuracy ||
          (now - prev.timestamp >= 45000 && summary.overallAccuracy !== prev.accuracy);

        if (!shouldSaveLoop) {
          return summary;
        }
        lastSavedLoopMetaRef.current = {
          key,
          accuracy: summary.overallAccuracy,
          tempo: tempoPercent,
          timestamp: now,
        };
      }

      const rec: SessionRecord = {
        id: `sess-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        pieceId: activePiece.id,
        date: Date.now(),
        mode: practiceMode,
        handMode: settings.handMode,
        tempoPercent,
        overallAccuracy: summary.overallAccuracy,
        pitchAccuracy: summary.pitchAccuracy,
        rhythmAccuracy: summary.rhythmAccuracy,
        notesHit: summary.notesHit,
        notesTotal: summary.notesTotal,
        measureErrors: { ...measureErrorsRef.current },
      };
      await saveSessionRecord(rec);
      const updated = await loadSessionsForPiece(activePiece.id);
      setSessionHistory(updated);
      return summary;
    },
    [
      activePiece.id,
      buildLiveSummary,
      loopEndMeasure,
      loopStartMeasure,
      practiceMode,
      settings.handMode,
      tempoPercent,
    ]
  );

  // User Key On / Off handler (shared by Web MIDI, Acoustic Mic, touch keyboard, and laptop keyboard)
  const handleUserKeyOn = useCallback(
    (
      midi: number,
      velocity: number,
      source: 'midi' | 'mic' | 'touch',
      detectedAtMs?: number
    ) => {
      if (midi < 21 || midi > 108) return;

      // The neural detector reports a note ~40 ms after it was struck. Its
      // onset timestamp is latency-compensated, so judging at the physical
      // strike time keeps « parfait / en retard » honest.
      const strikeDelaySec =
        detectedAtMs !== undefined
          ? Math.min(0.25, Math.max(0, (performance.now() - detectedAtMs) / 1000))
          : 0;
      const judgedScoreTime =
        playbackRef.current.currentTime - strikeDelaySec * (tempoPercent / 100);

      if (source === 'touch') {
        if (!midiStatus.connected) {
          audioEngine.unlock();
          audioEngine.playNote(`user-${midi}`, midi, velocity, 0.9);
          if (micStatus.active) {
            micAudioInputService.notifySynthPlayback(320);
          }
        }
      }

      consumedWaitMidisRef.current.delete(midi);
      userHeldMidisRef.current.add(midi);
      playbackRef.current.activeHeldMidis.add(midi);
      setActiveHeldMidis(new Set(playbackRef.current.activeHeldMidis));

      // Record live visual ribbon note in Libre OR Écoute modes!
      if (practiceMode === 'free' || practiceMode === 'listen') {
        const nowReal = performance.now();
        // Close any still-open note on same pitch
        for (const ln of playbackRef.current.liveNotes) {
          if (ln.midi === midi && ln.endRealMs === null) {
            ln.endRealMs = nowReal;
          }
        }
        playbackRef.current.liveNotes.push({
          id: `live-${nowReal}-${midi}-${Math.random().toString(36).slice(2, 5)}`,
          midi,
          startRealMs: nowReal,
          endRealMs: null,
          hand: midi >= activePiece.splitPoint ? 'right' : 'left',
          velocity,
        });
        // Keep last 120 live notes in buffer
        if (playbackRef.current.liveNotes.length > 120) {
          playbackRef.current.liveNotes = playbackRef.current.liveNotes.slice(-120);
        }
        if (practiceMode === 'free') {
          setFreeLiveNotesCount(playbackRef.current.liveNotes.length);
        }
      }

      const mDur = getMeasureDurationSec(activePiece.bpm, activePiece.timeSignature);
      const curM = Math.max(1, Math.floor(playbackRef.current.currentTime / mDur) + 1);

      // Track errors in Wait Mode too!
      if (
        practiceMode === 'wait' &&
        playbackRef.current.isPlaying &&
        source !== 'mic'
      ) {
        const expectedAtk = playbackRef.current.expectedWaitMidis;
        const expectedHold = playbackRef.current.expectedHoldMidis;
        if (
          playbackRef.current.isPausedByWait &&
          !expectedAtk.has(midi) &&
          !expectedHold.has(midi)
        ) {
          wrongKeyCountRef.current += 1;
          stepHadErrorRef.current = true;
          measureErrorsRef.current[curM] = (measureErrorsRef.current[curM] || 0) + 1;
          setMeasureErrors({ ...measureErrorsRef.current });
        }
      }

      // Rhythm Mode evaluation
      if (practiceMode === 'rhythm' && playbackRef.current.isPlaying) {
        const res = evaluateRhythmKeyPress({
          playedMidi: midi,
          currentTime: judgedScoreTime,
          notes: activePiece.notes,
          handMode: settings.handMode,
          judgedNoteIds: judgedNoteIdsRef.current,
          tempoScale: tempoPercent / 100,
        });

        if (res.matchedNoteId && res.measure !== null) {
          judgedNoteIdsRef.current.add(res.matchedNoteId);
          playbackRef.current.judgments.set(res.matchedNoteId, res.judgment);
          judgmentRecordsRef.current.push({
            noteId: res.matchedNoteId,
            measure: res.measure,
            judgment: res.judgment,
            deltaMs: res.deltaMs,
          });
          if (res.judgment === 'late') {
            measureErrorsRef.current[res.measure] =
              (measureErrorsRef.current[res.measure] || 0) + 1;
            setMeasureErrors({ ...measureErrorsRef.current });
          }
        } else if (source !== 'mic') {
          wrongKeyCountRef.current += 1;
          measureErrorsRef.current[curM] =
            (measureErrorsRef.current[curM] || 0) + 1;
          setMeasureErrors({ ...measureErrorsRef.current });
        }
      }
    },
    [
      activePiece.bpm,
      activePiece.notes,
      activePiece.splitPoint,
      activePiece.timeSignature,
      micStatus.active,
      midiStatus.connected,
      practiceMode,
      settings.handMode,
      tempoPercent,
    ]
  );

  const handleUserKeyOff = useCallback(
    (midi: number, source: 'midi' | 'mic' | 'touch') => {
      if (source === 'touch' && !midiStatus.connected) {
        audioEngine.releaseNote(`user-${midi}`);
      }
      consumedWaitMidisRef.current.delete(midi);
      userHeldMidisRef.current.delete(midi);
      playbackRef.current.activeHeldMidis.delete(midi);
      setActiveHeldMidis(new Set(playbackRef.current.activeHeldMidis));

      const nowReal = performance.now();
      for (const ln of playbackRef.current.liveNotes) {
        if (ln.midi === midi && ln.endRealMs === null) {
          ln.endRealMs = nowReal;
        }
      }
    },
    [midiStatus.connected]
  );

  const keyOnRef = useRef(handleUserKeyOn);
  const keyOffRef = useRef(handleUserKeyOff);
  keyOnRef.current = handleUserKeyOn;
  keyOffRef.current = handleUserKeyOff;

  // Web MIDI lifecycle
  useEffect(() => {
    webMidiService.init({
      onNoteOn: (midi, vel) => keyOnRef.current(midi, vel, 'midi'),
      onNoteOff: (midi) => keyOffRef.current(midi, 'midi'),
      onSustainChange: (down) => {
        playbackRef.current.sustainDown = down;
        setSustainDown(down);
        audioEngine.setSustain(down);
      },
      onStatusChange: setMidiStatus,
    });
    return () => webMidiService.dispose();
  }, []);

  // Computer keyboard fallback (ref-backed to prevent stuck keys across re-renders or blur)
  useEffect(() => {
    const releaseAllComputerKeys = () => {
      if (downKeysRef.current.size === 0) return;
      for (const key of downKeysRef.current) {
        const midi = KEY_TO_MIDI[key];
        if (midi !== undefined) {
          keyOffRef.current(midi, 'touch');
        }
      }
      downKeysRef.current.clear();
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement ||
        e.target instanceof HTMLSelectElement ||
        isLocked
      ) {
        return;
      }
      if (e.code === 'Space' && practiceMode !== 'free') {
        e.preventDefault();
        if (playbackRef.current.isPlaying || isLoopPausing) {
          stopPlayback();
        } else {
          startPlayback(0);
        }
        return;
      }
      const key = e.key.toLowerCase();
      if (KEY_TO_MIDI[key] !== undefined && !downKeysRef.current.has(key)) {
        downKeysRef.current.add(key);
        keyOnRef.current(KEY_TO_MIDI[key], 90, 'touch');
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      const key = e.key.toLowerCase();
      if (KEY_TO_MIDI[key] !== undefined && downKeysRef.current.has(key)) {
        downKeysRef.current.delete(key);
        keyOffRef.current(KEY_TO_MIDI[key], 'touch');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', releaseAllComputerKeys);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', releaseAllComputerKeys);
    };
  }, [isLocked, isLoopPausing, practiceMode, startPlayback, stopPlayback]);

  // Master Unified 60/90Hz Loop (Drives Transport + Mic + SheetMusicStrip + FallingNotesCanvas)
  const transportPropsRef = useRef({
    activePiece,
    practiceMode,
    tempoPercent,
    loopEnabled,
    loopBounds,
    settings,
    micActive: micStatus.active,
    midiConnected: midiStatus.connected,
    startPlayback,
    stopPlayback,
    resetTracking,
    recordCurrentSession,
    buildLiveSummary,
    showNotice,
  });

  transportPropsRef.current = {
    activePiece,
    practiceMode,
    tempoPercent,
    loopEnabled,
    loopBounds,
    settings,
    micActive: micStatus.active,
    midiConnected: midiStatus.connected,
    startPlayback,
    stopPlayback,
    resetTracking,
    recordCurrentSession,
    buildLiveSummary,
    showNotice,
  };

  useEffect(() => {
    let rafId = 0;
    let lastMs = performance.now();
    let lastUiSyncMs = 0;

    const tick = (nowMs: number) => {
      const dtReal = Math.min(0.05, Math.max(0.001, (nowMs - lastMs) / 1000));
      lastMs = nowMs;

      const tp = transportPropsRef.current;
      const pb = playbackRef.current;
      const tempoScale = tp.tempoPercent / 100;
      pb.tempoScale = tempoScale;

      // Safety invariant: never allow dangling open liveNotes when pitch is not actually held!
      if (pb.liveNotes.length > 0) {
        for (const ln of pb.liveNotes) {
          if (ln.endRealMs === null && !userHeldMidisRef.current.has(ln.midi)) {
            ln.endRealMs = nowMs;
          }
        }
        const hasExpired = pb.liveNotes.some(
          (ln) => ln.endRealMs !== null && nowMs - ln.endRealMs > 16000
        );
        if (hasExpired) {
          pb.liveNotes = pb.liveNotes.filter(
            (ln) => ln.endRealMs === null || nowMs - ln.endRealMs <= 16000
          );
          if (tp.practiceMode === 'free') {
            setFreeLiveNotesCount(pb.liveNotes.length);
          }
        }
      }

      // Expire temporary visual key flash highlights generated by Wait/Rhythm mic triggers
      if (tp.micActive && micHoldExpiryRef.current.size > 0) {
        let expiredAny = false;
        for (const [m, exp] of micHoldExpiryRef.current.entries()) {
          if (nowMs >= exp) {
            micHoldExpiryRef.current.delete(m);
            userHeldMidisRef.current.delete(m);
            pb.activeHeldMidis.delete(m);
            for (const ln of pb.liveNotes) {
              if (ln.midi === m && ln.endRealMs === null) {
                ln.endRealMs = nowMs;
              }
            }
            expiredAny = true;
          }
        }
        if (expiredAny) {
          setActiveHeldMidis(new Set(pb.activeHeldMidis));
        }
      }

      // Acoustic Microphone Polling:
      // 1) Free-Play / Écoute polyphonic mode with explicit onsets AND releases
      // 2) Partition-guided Wait / Rhythm mode with Wait-chord latching!
      let latestMicLevel = 0;
      // The neural model is expensive: only let it run when the current mode
      // is actually listening, and pause it during Écoute playback or when
      // the transport is idle. setDetectionActive is a cheap no-op otherwise.
      const micShouldListen =
        tp.settings.inputMode === 'mic' &&
        tp.micActive &&
        !tp.midiConnected &&
        (tp.practiceMode === 'free' ||
          (tp.practiceMode === 'listen' && !pb.isPlaying) ||
          (pb.isPlaying &&
            (tp.practiceMode === 'wait' || tp.practiceMode === 'rhythm')));
      micAudioInputService.setDetectionActive(micShouldListen);
      if (tp.settings.inputMode === 'mic' && tp.micActive && !tp.midiConnected) {
        if (tp.practiceMode === 'free' || (tp.practiceMode === 'listen' && !pb.isPlaying)) {
          const freeMic = micAudioInputService.pollFreePolyphonicNotes();
          if (freeMic.liveLevel > 0) latestMicLevel = freeMic.liveLevel;
          for (const relMidi of freeMic.releases) {
            keyOffRef.current(relMidi, 'mic');
          }
          for (const onsetMidi of freeMic.onsets) {
            keyOnRef.current(onsetMidi, 92, 'mic');
          }
        } else if (pb.isPlaying && (tp.practiceMode === 'wait' || tp.practiceMode === 'rhythm')) {
          const lookWindow =
            tp.practiceMode === 'wait'
              ? tp.settings.waitChordToleranceMs / 1000 + 0.22
              : 0.34 * Math.max(0.5, tempoScale);

          const candidateMidis = new Set<number>();
          const micNotes = timelineRef.current.notes;
          if (tp.practiceMode === 'wait') {
            const loopStart = tp.loopEnabled ? tp.loopBounds.startTime - 0.01 : 0;
            const loopEnd = tp.loopEnabled ? tp.loopBounds.endTime - 0.01 : Infinity;
            let nextUnmetIndex = -1;
            for (let i = lowerBoundTime(micNotes, loopStart); i < micNotes.length; i++) {
              const n = micNotes[i];
              if (n.time >= loopEnd) break;
              if (
                isHandActive(n.hand, tp.settings.handMode) &&
                !satisfiedWaitIdsRef.current.has(n.id)
              ) {
                nextUnmetIndex = i;
                break;
              }
            }
            if (
              nextUnmetIndex >= 0 &&
              micNotes[nextUnmetIndex].time <= pb.currentTime + 0.22
            ) {
              const windowEnd = micNotes[nextUnmetIndex].time + lookWindow;
              for (
                let i = nextUnmetIndex;
                i < micNotes.length && micNotes[i].time <= windowEnd;
                i++
              ) {
                const n = micNotes[i];
                if (
                  isHandActive(n.hand, tp.settings.handMode) &&
                  !satisfiedWaitIdsRef.current.has(n.id)
                ) {
                  candidateMidis.add(n.midi);
                }
              }
            }
          } else {
            const windowEnd = pb.currentTime + lookWindow;
            for (
              let i = lowerBoundTime(micNotes, pb.currentTime - lookWindow);
              i < micNotes.length && micNotes[i].time <= windowEnd;
              i++
            ) {
              const n = micNotes[i];
              if (
                isHandActive(n.hand, tp.settings.handMode) &&
                !judgedNoteIdsRef.current.has(n.id)
              ) {
                candidateMidis.add(n.midi);
              }
            }
          }

          const micRes = micAudioInputService.pollTargetNotes(
            Array.from(candidateMidis)
          );
          latestMicLevel = micRes.liveLevel;

          for (const midi of micRes.triggeredMidis) {
            // Latch detected pitch for Wait Mode so multi-finger chords never expire mid-hesitation!
            if (tp.practiceMode === 'wait') {
              latchedWaitMicMidisRef.current.add(midi);
            }
            micHoldExpiryRef.current.set(midi, nowMs + 260);
            keyOnRef.current(midi, 92, 'mic', micRes.triggeredAtMs.get(midi));
          }
        } else {
          const micRes = micAudioInputService.pollTargetNotes([]);
          latestMicLevel = micRes.liveLevel;
        }
      }

      if (pb.isPlaying && tp.practiceMode !== 'free') {
        let canAdvance = true;

        // 1. Adaptive Wait Mode Evaluation
        if (tp.practiceMode === 'wait') {
          const isMicOnly =
            tp.settings.inputMode === 'mic' && tp.micActive && !tp.midiConnected;
          const requireHoldEffective = isMicOnly ? false : tp.settings.waitRequireHold;
          const effectiveHeldMidis = isMicOnly
            ? new Set([...pb.activeHeldMidis, ...latchedWaitMicMidisRef.current])
            : pb.activeHeldMidis;

          const waitRes = evaluateWaitMode({
            currentTime: pb.currentTime,
            notes: tp.activePiece.notes,
            handMode: tp.settings.handMode,
            satisfiedIds: satisfiedWaitIdsRef.current,
            activeHeldMidis: effectiveHeldMidis,
            consumedMidis: consumedWaitMidisRef.current,
            requireHold: requireHoldEffective,
            chordToleranceSec: tp.settings.waitChordToleranceMs / 1000,
            earlyAcceptanceSec: 0.22,
            sustainDown: pb.sustainDown,
            loopStartTime: tp.loopEnabled ? tp.loopBounds.startTime : 0,
            loopEndTime: tp.loopEnabled ? tp.loopBounds.endTime : Infinity,
          });

          if (waitRes.newlySatisfiedIds.length > 0) {
            const hesitatedLong =
              waitStartMsRef.current !== null && nowMs - waitStartMsRef.current > 2400;
            const judgedAs =
              stepHadErrorRef.current || hesitatedLong ? 'late' : 'perfect';

            for (const id of waitRes.newlySatisfiedIds) {
              satisfiedWaitIdsRef.current.add(id);
              pb.satisfiedWaitIds.add(id);
              const matchedNote = tp.activePiece.notes.find((n) => n.id === id);
              if (matchedNote) {
                pb.judgments.set(id, judgedAs);
                judgmentRecordsRef.current.push({
                  noteId: id,
                  measure: matchedNote.measure,
                  judgment: judgedAs,
                  deltaMs: 0,
                });
              }
            }

            // Mark struck keys as consumed so holding or mic ringing cannot swallow the next identical note!
            for (const m of waitRes.requiredAttackMidis) {
              consumedWaitMidisRef.current.add(m);
              if (isMicOnly) {
                latchedWaitMicMidisRef.current.delete(m);
                const curExp = micHoldExpiryRef.current.get(m);
                if (curExp !== undefined) {
                  micHoldExpiryRef.current.set(m, Math.min(curExp, nowMs + 120));
                }
              }
            }

            // Reset Wait chord latch & step error flags cleanly for next chord
            latchedWaitMicMidisRef.current.clear();
            micAudioInputService.resetTargetTracking();
            stepHadErrorRef.current = false;
            waitStartMsRef.current = null;

            // Smooth clock catch-up if user struck early!
            if (waitRes.catchUpTime !== null && waitRes.catchUpTime > pb.currentTime) {
              pb.currentTime = waitRes.catchUpTime;
            }
          }

          if (waitRes.shouldWait) {
            canAdvance = false;
            if (waitStartMsRef.current === null) {
              waitStartMsRef.current = nowMs;
            }
            const nextAttackSet = new Set(waitRes.requiredAttackMidis);
            const nextHoldSet = new Set(waitRes.requiredHoldMidis);
            const attackChanged = !setsEqual(nextAttackSet, pb.expectedWaitMidis);
            const holdChanged = !setsEqual(nextHoldSet, pb.expectedHoldMidis);

            pb.expectedWaitMidis = nextAttackSet;
            pb.expectedHoldMidis = nextHoldSet;

            if (!pb.isPausedByWait) {
              pb.isPausedByWait = true;
              setIsPausedByWait(true);
              setExpectedWaitMidis(nextAttackSet);
              setExpectedHoldMidis(nextHoldSet);
            } else {
              if (attackChanged) setExpectedWaitMidis(nextAttackSet);
              if (holdChanged) setExpectedHoldMidis(nextHoldSet);
            }
          } else if (pb.isPausedByWait) {
            pb.isPausedByWait = false;
            pb.expectedWaitMidis = new Set();
            pb.expectedHoldMidis = new Set();
            waitStartMsRef.current = null;
            setIsPausedByWait(false);
            setExpectedWaitMidis(new Set());
            setExpectedHoldMidis(new Set());
          }
        }

        // 2. Advance score clock + latency-compensated Web Audio scheduling
        if (canAdvance) {
          pb.currentTime += dtReal * tempoScale;

          const hardwareLatencySec = Math.max(
            0,
            Math.min(0.25, (tp.settings.audioLatencyMs || 0) / 1000)
          );
          const musicalTempo = Math.max(0.1, tempoScale);
          // Schedule the audio graph ~180 ms ahead on the AudioContext clock.
          // A late animation frame can no longer make notes disappear: each
          // note is visited exactly once by the forward cursor.
          const lookAheadScoreSec = Math.max(
            0.08,
            (0.18 + hardwareLatencySec) * musicalTempo
          );
          const schedulingNotes = timelineRef.current.notes;

          if (Math.abs(pb.currentTime - lastScheduledTimeRef.current) > 0.35) {
            autoCursorRef.current.seek(schedulingNotes, pb.currentTime - 0.02);
            triggeredListenIdsRef.current.clear();
          }
          lastScheduledTimeRef.current = pb.currentTime;

          const scheduleLimit = pb.currentTime + lookAheadScoreSec;
          autoCursorRef.current.skipToIfFarBehind(
            schedulingNotes,
            scheduleLimit,
            400
          );

          autoCursorRef.current.drain(schedulingNotes, scheduleLimit, (n) => {
            const active = isHandActive(n.hand, tp.settings.handMode);
            const micListeningNow =
              tp.settings.inputMode === 'mic' && tp.micActive && !tp.midiConnected;
            const shouldAutoPlay =
              (tp.practiceMode === 'listen' && active) ||
              (tp.practiceMode !== 'listen' &&
                !active &&
                tp.settings.otherHandAccompaniment &&
                tp.settings.handMode !== 'both' &&
                !micListeningNow);

            if (!shouldAutoPlay) return;
            if (triggeredListenIdsRef.current.has(n.id)) return;
            triggeredListenIdsRef.current.add(n.id);

            const vol = active ? 0.9 : tp.settings.otherHandVolume;
            const delayRealSec = Math.max(
              0,
              (n.time - pb.currentTime) / musicalTempo - hardwareLatencySec
            );
            if (micListeningNow) {
              micAudioInputService.notifySynthPlayback(320);
            }
            audioEngine.playNote(
              `auto-${n.id}`,
              n.midi,
              n.velocity,
              vol,
              n.duration / musicalTempo,
              delayRealSec
            );
          });

          // Time-signature accurate Metronome (using beatType via getBeatDurationSec!)
          if (tp.settings.metronomeEnabled) {
            const beatSec = getBeatDurationSec(
              tp.activePiece.bpm,
              tp.activePiece.timeSignature
            );
            const beatsPerBar = Math.max(1, tp.activePiece.timeSignature[0] || 4);
            const beatIdx = Math.floor(pb.currentTime / beatSec);
            if (beatIdx !== lastMetronomeBeatRef.current && beatIdx >= 0) {
              lastMetronomeBeatRef.current = beatIdx;
              const isDownbeat = beatIdx % beatsPerBar === 0;
              // Mute audible speaker metronome when cable-free Mic is listening (visual pulse instead!)
              if (tp.settings.inputMode !== 'mic' || !tp.micActive || tp.midiConnected) {
                audioEngine.playMetronomeClick(isDownbeat);
              }
              setMetronomeVisualBeat({ tick: (beatIdx % beatsPerBar) + 1, accent: isDownbeat });
            }
          }

          // Rhythm mode missed-note check (forward cursor, no full-score scan)
          if (tp.practiceMode === 'rhythm') {
            const missThreshold = 0.30 * Math.max(0.5, tempoScale);
            const rhythmNotes = timelineRef.current.notes;
            const missLimit = pb.currentTime - missThreshold;
            rhythmMissCursorRef.current.skipToIfFarBehind(
              rhythmNotes,
              missLimit,
              400
            );
            let errorsChanged = false;
            rhythmMissCursorRef.current.drain(rhythmNotes, missLimit, (n) => {
              if (!isHandActive(n.hand, tp.settings.handMode)) return;
              if (judgedNoteIdsRef.current.has(n.id)) return;
              judgedNoteIdsRef.current.add(n.id);
              pb.judgments.set(n.id, 'miss');
              judgmentRecordsRef.current.push({
                noteId: n.id,
                measure: n.measure,
                judgment: 'miss',
                deltaMs: 0,
              });
              measureErrorsRef.current[n.measure] =
                (measureErrorsRef.current[n.measure] || 0) + 1;
              errorsChanged = true;
            });
            if (errorsChanged) setMeasureErrors({ ...measureErrorsRef.current });
          }

          // Check Loop end or Piece end
          const endLimit = tp.loopEnabled
            ? tp.loopBounds.endTime
            : tp.activePiece.duration + 0.6;

          if (pb.currentTime >= endLimit) {
            if (tp.loopEnabled) {
              // Preserve completed loop summary for Progrès modal & deduplicate history!
              const summary = tp.buildLiveSummary();
              setLastLoopSummary(summary);
              tp.recordCurrentSession({ isLoopPass: true });

              if (tp.settings.autoProgressEnabled) {
                const missed = judgmentRecordsRef.current.filter(
                  (j) => j.judgment === 'miss' || j.judgment === 'late'
                ).length;
                const prog = computeNextAutoProgressTempo({
                  currentTempoPercent: tp.tempoPercent,
                  accuracyPercent: summary.overallAccuracy,
                  missedNotesCount: missed,
                  step: tp.settings.autoProgressStep,
                });
                if (prog.advanced) {
                  setTempoPercent(prog.nextTempoPercent);
                  tp.showNotice(
                    `Boucle validée (${summary.overallAccuracy}%) · Vitesse +${tp.settings.autoProgressStep}% → ${prog.nextTempoPercent}%`
                  );
                }
              }

              tp.resetTracking(tp.loopBounds.startTime, true);
              if (tp.settings.loopPauseSeconds > 0) {
                tp.startPlayback(tp.settings.loopPauseSeconds);
              }
            } else {
              tp.stopPlayback();
              tp.recordCurrentSession().then(() => {
                setShowScoreModal(true);
              });
            }
          }
        }
      }

      // Smooth 60fps synchronized SheetMusicStrip cursor while playing
      if (tp.settings.showSheetMusic && pb.isPlaying && tp.practiceMode !== 'free') {
        setSheetTime(pb.currentTime);
      }

      // Throttled UI metadata sync (~15Hz) for measure pill, VU meter & Écoute keyboard highlights
      if (nowMs - lastUiSyncMs > 65) {
        lastUiSyncMs = nowMs;
        if (tp.practiceMode !== 'free') {
          const mDur = getMeasureDurationSec(
            tp.activePiece.bpm,
            tp.activePiece.timeSignature
          );
          const curM = Math.max(1, Math.floor(pb.currentTime / mDur) + 1);
          setCurrentMeasure((prev) => (prev === curM ? prev : curM));
        }

        if (tp.micActive) {
          setMicStatus((prev) =>
            Math.abs(prev.liveLevel - latestMicLevel) > 0.04
              ? { ...prev, liveLevel: latestMicLevel }
              : prev
          );
        }

        if (pb.isPlaying && tp.practiceMode === 'listen') {
          const lit = new Set<number>(userHeldMidisRef.current);
          const listenNotes = timelineRef.current.notes;
          const lastIndex = upperBoundTime(listenNotes, pb.currentTime);
          const firstIndex = lowerBoundTime(
            listenNotes,
            pb.currentTime - timelineRef.current.maxDuration
          );
          for (let i = firstIndex; i < lastIndex; i++) {
            const n = listenNotes[i];
            if (
              isHandActive(n.hand, tp.settings.handMode) &&
              n.time + n.duration >= pb.currentTime
            ) {
              lit.add(n.midi);
            }
          }
          if (!setsEqual(lit, pb.activeHeldMidis)) {
            pb.activeHeldMidis = lit;
            setActiveHeldMidis(lit);
          }
        }
      }

      // Synchronously render FallingNotesCanvas in the exact same single RAF tick!
      canvasDrawCallbackRef.current?.(nowMs);

      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, []);

  // Handlers
  const handleSelectPiece = (piece: Piece) => {
    stopPlayback();
    setActivePieceId(piece.id);
    if (practiceMode === 'free') {
      setPracticeMode('wait');
    }
    setTempoPercent(piece.lastTempoPercent ?? 100);
    const lStart = piece.lastLoopStartMeasure ?? 1;
    const lEnd = piece.lastLoopEndMeasure ?? Math.min(2, piece.totalMeasures);
    setLoopStartMeasure(lStart);
    setLoopEndMeasure(lEnd);
    setLoopEnabled(piece.lastLoopEnabled ?? false);
    if (piece.lastHandSelection) {
      updateSettings({ handMode: piece.lastHandSelection });
    }
    const range = getLoopTimeRange(piece.bpm, piece.timeSignature, lStart, lEnd);
    resetTracking(piece.lastLoopEnabled ? range.startTime : 0);
  };

  const handleImportPiece = async (piece: Piece, openEditorAfter: boolean) => {
    stopPlayback();
    await savePiece(piece);
    setPieces((prev) => {
      const exists = prev.some((p) => p.id === piece.id);
      return exists
        ? prev.map((p) => (p.id === piece.id ? piece : p))
        : [piece, ...prev];
    });
    setActivePieceId(piece.id);
    if (practiceMode === 'free') setPracticeMode('wait');
    setLoopStartMeasure(1);
    setLoopEndMeasure(Math.min(2, piece.totalMeasures));
    setLoopEnabled(false);
    resetTracking(0);
    if (openEditorAfter) {
      setShowEditor(true);
      showNotice('Partition convertie · Retouchez les notes si besoin');
    } else {
      showNotice(`« ${piece.title} » ajouté à votre bibliothèque`);
    }
  };

  const handleDeletePiece = async (pieceId: string) => {
    await deletePieceFromDb(pieceId);
    setPieces((prev) => {
      const remaining = prev.filter((p) => p.id !== pieceId);
      if (pieceId === activePieceId && remaining.length > 0) {
        handleSelectPiece(remaining[0]);
      }
      return remaining;
    });
  };

  const handleSaveEditedPiece = async (updated: Piece) => {
    await savePiece(updated);
    setPieces((prev) => prev.map((p) => (p.id === updated.id ? updated : p)));
    resetTracking(0);
    showNotice('Retouches enregistrées localement');
  };

  const handleSaveFreeRecording = async () => {
    const live = playbackRef.current.liveNotes;
    if (live.length === 0) return;
    const t0 = live[0].startRealMs;
    const nowReal = performance.now();
    const rawNotes: NoteEvent[] = live.map((ln, idx) => {
      const startSec = Math.max(0, (ln.startRealMs - t0) / 1000);
      const endSec = ln.endRealMs !== null ? ln.endRealMs : nowReal;
      const durSec = Math.max(0.18, (endSec - ln.startRealMs) / 1000);
      return {
        id: `rec-${Date.now()}-${idx}`,
        midi: ln.midi,
        time: startSec,
        duration: durSec,
        velocity: ln.velocity,
        hand: ln.hand,
        measure: 1,
      };
    });
    const computed = recomputePieceMeasures(rawNotes, 96, [4, 4]);
    const piece: Piece = {
      id: `free-${Date.now()}`,
      title: `Improvisation ${new Date().toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}`,
      composer: 'Jeu libre enregistré',
      sourceFormat: 'starter',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      bpm: 96,
      timeSignature: [4, 4],
      totalMeasures: computed.totalMeasures,
      duration: computed.duration,
      splitPoint: activePiece.splitPoint,
      hasFingerings: false,
      notes: computed.notes,
    };
    await savePiece(piece);
    setPieces((prev) => [piece, ...prev]);
    setActivePieceId(piece.id);
    setPracticeMode('wait');
    playbackRef.current.liveNotes = [];
    setFreeLiveNotesCount(0);
    resetTracking(0);
    showNotice(`« ${piece.title} » enregistré dans votre bibliothèque !`);
  };

  const handleScrubDelta = (deltaSec: number) => {
    const next = Math.max(
      0,
      Math.min(activePiece.duration, playbackRef.current.currentTime + deltaSec)
    );
    playbackRef.current.currentTime = next;
    satisfiedWaitIdsRef.current.clear();
    consumedWaitMidisRef.current.clear();
    playbackRef.current.satisfiedWaitIds.clear();
    triggeredListenIdsRef.current.clear();
    autoCursorRef.current.seek(timelineRef.current.notes, next - 0.02);
    rhythmMissCursorRef.current.seek(timelineRef.current.notes, next - 0.02);
    lastScheduledTimeRef.current = next;
    setSheetTime(next);
    const mDur = getMeasureDurationSec(activePiece.bpm, activePiece.timeSignature);
    setCurrentMeasure(Math.max(1, Math.floor(next / mDur) + 1));
  };

  const handleJumpToMeasure = (measure: number) => {
    const mDur = getMeasureDurationSec(activePiece.bpm, activePiece.timeSignature);
    const target = Math.max(0, (measure - 1) * mDur);
    resetTracking(target);
  };

  const handleSetLoopRange = (start: number, end: number, enable = true) => {
    setLoopStartMeasure(start);
    setLoopEndMeasure(end);
    setLoopEnabled(enable);
    persistPiecePreferences({
      lastLoopStartMeasure: start,
      lastLoopEndMeasure: end,
      lastLoopEnabled: enable,
    });
    if (enable) {
      const r = getLoopTimeRange(activePiece.bpm, activePiece.timeSignature, start, end);
      resetTracking(r.startTime);
    }
  };

  const handleToggleLoop = () => {
    const next = !loopEnabled;
    setLoopEnabled(next);
    persistPiecePreferences({ lastLoopEnabled: next });
    if (next) {
      const r = getLoopTimeRange(
        activePiece.bpm,
        activePiece.timeSignature,
        loopStartMeasure,
        loopEndMeasure
      );
      resetTracking(r.startTime);
    }
  };

  const handleApplySplitPointToPiece = (newSplit: number) => {
    const updatedNotes = applySplitPointToNotes(activePiece.notes, newSplit);
    const updated: Piece = {
      ...activePiece,
      splitPoint: newSplit,
      updatedAt: Date.now(),
      notes: updatedNotes,
    };
    savePiece(updated);
    setPieces((prev) => prev.map((p) => (p.id === updated.id ? updated : p)));
    showNotice(`Séparation appliquée à partir de ${midiToSolfege(newSplit)}`);
  };

  const cycleVisualIntensity = () => {
    const order: VisualIntensity[] = ['full', 'subtle', 'minimal'];
    const next =
      order[(order.indexOf(settings.visualIntensity) + 1) % order.length];
    updateSettings({ visualIntensity: next });
  };

  return (
    <div
      data-state={isPlaying ? 'playing' : 'paused'}
      data-mode={practiceMode}
      className="app-shell h-dvh w-screen overflow-hidden flex flex-col text-slate-100 select-none relative"
    >
      <div className="app-aurora" aria-hidden />

      {/* Sleek Studio Top Toolbar */}
      <TopToolbar
        piece={activePiece}
        inputMode={settings.inputMode}
        midiStatus={midiStatus}
        micStatus={micStatus}
        practiceMode={practiceMode}
        handMode={settings.handMode}
        showSheetMusic={settings.showSheetMusic}
        showMeasureRail={showMeasureRail}
        collapsed={toolbarCollapsed}
        onToggleCollapse={() => setToolbarCollapsed((c) => !c)}
        onChangeMode={(m) => {
          stopPlayback();
          setPracticeMode(m);
          if (m !== 'free') {
            resetTracking(loopEnabled ? loopBounds.startTime : 0);
          }
        }}
        onChangeHand={(h) => {
          updateSettings({ handMode: h });
          persistPiecePreferences({ lastHandSelection: h });
        }}
        onToggleSheetMusic={() =>
          updateSettings({ showSheetMusic: !settings.showSheetMusic })
        }
        onToggleMeasureRail={() => setShowMeasureRail((v) => !v)}
        onOpenLibrary={() => setShowLibrary(true)}
        onOpenInputModal={() => setShowMicModal(true)}
        onOpenEditor={() => setShowEditor(true)}
        onOpenSettings={() => setShowSettings(true)}
        onOpenScore={() => setShowScoreModal(true)}
        onLockScreen={() => setIsLocked(true)}
      />

      {/* Optional Synchronized Sheet Music (Sol / Fa) */}
      {settings.showSheetMusic && practiceMode !== 'free' && (
        <SheetMusicStrip
          notes={activePiece.notes}
          currentTime={sheetTime}
          bpm={activePiece.bpm}
          timeSignature={activePiece.timeSignature}
          rightHandColor={settings.rightHandColor}
          leftHandColor={settings.leftHandColor}
          handMode={settings.handMode}
        />
      )}

      {/* Main Falling Notes / Live Free-Play Stage (~80% height with WebGL PixiJS 8) */}
      <main className="flex-1 min-h-0 relative overflow-hidden">
        <FallingNotesCanvas
          notes={sortedNotes}
          keyboardLayout={keyboardLayout}
          playbackRef={playbackRef}
          canvasDrawCallbackRef={canvasDrawCallbackRef}
          rightHandColor={settings.rightHandColor}
          leftHandColor={settings.leftHandColor}
          handMode={settings.handMode}
          practiceMode={practiceMode}
          visualIntensity={settings.visualIntensity}
          showNoteNamesOnBars={settings.showNoteNamesOnBars}
          showFingerings={settings.showFingerings}
          fallSpeedMultiplier={settings.fallSpeedMultiplier}
          bpm={activePiece.bpm}
          timeSignature={activePiece.timeSignature}
          loopEnabled={loopEnabled}
          loopStartTime={loopBounds.startTime}
          loopEndTime={loopBounds.endTime}
          pieceDuration={activePiece.duration}
          splitPoint={activePiece.splitPoint}
          isPlaying={isPlaying}
          syncTime={sheetTime}
          onScrubDeltaSec={handleScrubDelta}
        />

        {/* Collapsible Measure & Loop Scrubber Overlay (hidden in Free-Play mode) */}
        {showMeasureRail && !toolbarCollapsed && practiceMode !== 'free' && (
          <MeasureTimeline
            piece={activePiece}
            currentMeasure={currentMeasure}
            loopEnabled={loopEnabled}
            loopStartMeasure={loopStartMeasure}
            loopEndMeasure={loopEndMeasure}
            measureErrors={measureErrors}
            onToggleLoop={handleToggleLoop}
            onSetLoopRange={handleSetLoopRange}
            onJumpToMeasure={handleJumpToMeasure}
          />
        )}

        {/* Live Do Ré Mi & Chord Readout in Free-Play or Écoute when playing keys */}
        {livePlayReadout && (
          <div
            className={`pointer-events-none absolute left-1/2 -translate-x-1/2 z-20 flex items-center gap-2.5 px-4 py-1.5 rounded-full glass-pill shadow-2xl ${
              showMeasureRail && practiceMode !== 'free' ? 'top-11' : 'top-3'
            }`}
          >
            <span className="text-xs font-bold text-white font-mono-tabular">
              {livePlayReadout.noteNames}
            </span>
            {livePlayReadout.chord && (
              <>
                <span className="text-slate-500">·</span>
                <span className="text-xs font-semibold text-emerald-300">
                  {livePlayReadout.chord}
                </span>
              </>
            )}
          </div>
        )}

        {/* Visual Metronome Beat Flash Indicator (active especially when Mic mutes audio clicks) */}
        {settings.metronomeEnabled && metronomeVisualBeat && (
          <div className="pointer-events-none absolute top-3 right-4 z-20 flex items-center gap-2 px-3 py-1 rounded-full glass-pill">
            <span
              className={`w-2.5 h-2.5 rounded-full transition-transform ${
                metronomeVisualBeat.accent
                  ? 'bg-amber-400 scale-125'
                  : 'bg-sky-400 scale-100'
              }`}
            />
            <span className="text-[11px] font-mono-tabular font-semibold text-slate-200">
              Temps {metronomeVisualBeat.tick}
            </span>
          </div>
        )}

        {/* Loop Pause Overlay */}
        {isLoopPausing && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center z-20">
            <div className="liquid-glass-elevated px-8 py-5 rounded-3xl shadow-2xl text-center">
              <div className="text-xs text-amber-300 font-medium">
                Respiration avant la reprise…
              </div>
              <div className="text-xl font-bold font-mono-tabular text-white mt-1">
                Pause boucle ({settings.loopPauseSeconds}s)
              </div>
            </div>
          </div>
        )}

        {/* Transient Notice Toast */}
        {bannerMessage && (
          <div
            role="status"
            className="pointer-events-none absolute top-14 left-1/2 -translate-x-1/2 z-30 liquid-glass-elevated px-4 py-2 rounded-full text-xs font-medium text-sky-200 shadow-xl"
          >
            {bannerMessage}
          </div>
        )}
      </main>

      {/* Sleek Studio Transport Console */}
      <PracticeControlsBar
        practiceMode={practiceMode}
        isPlaying={isPlaying}
        isPausedByWait={isPausedByWait}
        isLoopPausing={isLoopPausing}
        tempoPercent={tempoPercent}
        baseBpm={activePiece.bpm}
        currentMeasure={currentMeasure}
        totalMeasures={activePiece.totalMeasures}
        loopEnabled={loopEnabled}
        loopStartMeasure={loopStartMeasure}
        loopEndMeasure={loopEndMeasure}
        autoProgressEnabled={settings.autoProgressEnabled}
        metronomeEnabled={settings.metronomeEnabled}
        micActive={settings.inputMode === 'mic' && micStatus.active}
        visualIntensity={settings.visualIntensity}
        freeLiveNotesCount={freeLiveNotesCount}
        onTogglePlay={() => {
          if (isPlaying || isLoopPausing) {
            stopPlayback();
          } else {
            startPlayback(0);
          }
        }}
        onRestart={() => {
          stopPlayback();
          resetTracking(loopEnabled ? loopBounds.startTime : 0);
        }}
        onChangeTempo={(pct) => {
          setTempoPercent(pct);
          persistPiecePreferences({ lastTempoPercent: pct });
        }}
        onToggleLoop={handleToggleLoop}
        onToggleMeasureRail={() => setShowMeasureRail((v) => !v)}
        onToggleAutoProgress={() =>
          updateSettings({ autoProgressEnabled: !settings.autoProgressEnabled })
        }
        onToggleMetronome={() =>
          updateSettings({ metronomeEnabled: !settings.metronomeEnabled })
        }
        onCycleVisualIntensity={cycleVisualIntensity}
        onClearFreeNotes={() => {
          playbackRef.current.liveNotes = [];
          setFreeLiveNotesCount(0);
          canvasDrawCallbackRef.current?.(performance.now());
        }}
        onSaveFreeRecording={handleSaveFreeRecording}
      />

      {/* Sculpted Virtual Piano Keyboard with Crimson Felt Strip */}
      <VirtualKeyboard
        layout={keyboardLayout}
        activeHeldMidis={activeHeldMidis}
        expectedHandByMidi={expectedHandByMidi}
        expectedWaitMidis={expectedWaitMidis}
        expectedHoldMidis={expectedHoldMidis}
        rightHandColor={settings.rightHandColor}
        leftHandColor={settings.leftHandColor}
        showNoteNamesOnKeys={settings.showNoteNamesOnKeys}
        visualIntensity={settings.visualIntensity}
        sustainDown={sustainDown}
        onPressKey={(midi) => handleUserKeyOn(midi, 92, 'touch')}
        onReleaseKey={(midi) => handleUserKeyOff(midi, 'touch')}
      />

      {/* Offline PWA status badge */}
      <OfflineIndicator />

      {/* Screen Lock Guard */}
      {isLocked && <LockOverlay onUnlock={() => setIsLocked(false)} />}

      {/* Piano Input Source Modal (MIDI Cable default + Cable-free Acoustic Mic) */}
      {showMicModal && (
        <CalibrationMicroModal
          inputMode={settings.inputMode}
          midiStatus={midiStatus}
          micStatus={micStatus}
          onSelectInputMode={(mode) => {
            updateSettings({ inputMode: mode });
            if (mode === 'midi' && micAudioInputService.isActive()) {
              micAudioInputService.stop();
              setMicStatus((prev) => ({ ...prev, active: false, liveLevel: 0 }));
            }
          }}
          onRefreshMidi={async () => {
            const st = await webMidiService.rescan();
            setMidiStatus(st);
            showNotice(
              st.connected
                ? `Câble MIDI détecté : ${st.deviceNames.join(', ')}`
                : 'Aucun câble MIDI détecté pour le moment'
            );
          }}
          onMicActivated={(st) => {
            setMicStatus(st);
            if (st.active) {
              updateSettings({ inputMode: 'mic' });
              showNotice('Micro sans câble activé (détection PitchPlease)');
            }
          }}
          onMicStopped={() => {
            setMicStatus({
              active: false,
              calibrated: micAudioInputService.isCalibrated(),
              permissionError: null,
              liveLevel: 0,
              sampleRate: 48000,
            });
            showNotice('Microphone coupé · Câble MIDI actif');
          }}
          onCalibrationSaved={() => {
            setMicStatus((prev) => ({
              ...prev,
              active: micAudioInputService.isActive(),
              calibrated: true,
            }));
            showNotice('Calibration micro enregistrée ✓');
          }}
          onClose={() => setShowMicModal(false)}
        />
      )}

      {/* Library & Universal Local Import Modal */}
      {showLibrary && (
        <LibraryImportModal
          pieces={pieces}
          activePieceId={activePiece.id}
          splitPoint={activePiece.splitPoint}
          onSelectPiece={handleSelectPiece}
          onImportPiece={handleImportPiece}
          onDeletePiece={handleDeletePiece}
          onClose={() => setShowLibrary(false)}
        />
      )}

      {/* Touch Note Retouch Editor */}
      {showEditor && (
        <NoteRetouchEditor
          piece={activePiece}
          rightHandColor={settings.rightHandColor}
          leftHandColor={settings.leftHandColor}
          onSavePiece={handleSaveEditedPiece}
          onClose={() => setShowEditor(false)}
        />
      )}

      {/* Settings Drawer */}
      {showSettings && (
        <SettingsDrawer
          settings={settings}
          splitPoint={activePiece.splitPoint}
          hasFingeringsInPiece={activePiece.hasFingerings}
          onUpdateSettings={updateSettings}
          onChangeSplitPoint={(midi) => {
            setPieces((prev) =>
              prev.map((p) =>
                p.id === activePiece.id ? { ...p, splitPoint: midi } : p
              )
            );
          }}
          onApplySplitPointToPiece={handleApplySplitPointToPiece}
          onClose={() => setShowSettings(false)}
        />
      )}

      {/* Score & Difficult Measures Radar Modal */}
      {showScoreModal && (
        <ScoreProgressModal
          piece={activePiece}
          liveSummary={
            judgmentRecordsRef.current.length === 0 &&
            wrongKeyCountRef.current === 0 &&
            lastLoopSummary
              ? lastLoopSummary
              : buildLiveSummary()
          }
          history={sessionHistory}
          onLoopMeasure={(m) => handleSetLoopRange(m, m, true)}
          onClose={() => setShowScoreModal(false)}
        />
      )}
    </div>
  );
}
