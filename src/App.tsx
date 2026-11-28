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
  type NoteJudgmentRecord,
  type Piece,
  type PracticeMode,
  type PracticeSettings,
  type SessionRecord,
  type VisualIntensity,
} from './types/music';
import {
  applySplitPointToNotes,
  calculateSessionSummary,
  computeNextAutoProgressTempo,
  evaluateRhythmKeyPress,
  evaluateWaitMode,
  getLoopTimeRange,
  getMeasureDurationSec,
  isHandActive,
} from './utils/practiceEngine';
import {
  buildKeyboardLayout,
  computeKeyboardRange,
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
  const [preCountDisplay, setPreCountDisplay] = useState<number | null>(null);
  const [currentMeasure, setCurrentMeasure] = useState<number>(1);
  const [sheetTime, setSheetTime] = useState<number>(0);

  // Visual key feedback state
  const [activeHeldMidis, setActiveHeldMidis] = useState<Set<number>>(new Set());
  const [expectedWaitMidis, setExpectedWaitMidis] = useState<Set<number>>(new Set());
  const [sustainDown, setSustainDown] = useState<boolean>(false);
  const [measureErrors, setMeasureErrors] = useState<Record<number, number>>({});
  const [sessionHistory, setSessionHistory] = useState<SessionRecord[]>([]);

  // Overlays & UI state
  const [toolbarCollapsed, setToolbarCollapsed] = useState<boolean>(false);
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
    judgments: new Map(),
    tempoScale: 1,
    sustainDown: false,
  });

  const satisfiedWaitIdsRef = useRef<Set<string>>(new Set());
  const triggeredListenIdsRef = useRef<Set<string>>(new Set());
  const judgedNoteIdsRef = useRef<Set<string>>(new Set());
  const judgmentRecordsRef = useRef<NoteJudgmentRecord[]>([]);
  const wrongKeyCountRef = useRef<number>(0);
  const measureErrorsRef = useRef<Record<number, number>>({});
  const lastMetronomeBeatRef = useRef<number>(-1);
  const preCountTimerRef = useRef<number | null>(null);
  const bannerTimerRef = useRef<number | null>(null);
  const micHoldExpiryRef = useRef<Map<number, number>>(new Map());

  const activePiece = useMemo(
    () => pieces.find((p) => p.id === activePieceId) ?? pieces[0],
    [pieces, activePieceId]
  );

  const keyboardLayout = useMemo(() => {
    const range = computeKeyboardRange(
      activePiece.notes,
      settings.keyboardZoomMode
    );
    return buildKeyboardLayout(range.minMidi, range.maxMidi);
  }, [activePiece.notes, settings.keyboardZoomMode]);

  const expectedHandByMidi = useMemo(() => {
    const map = new Map<number, Hand>();
    for (const n of activePiece.notes) {
      if (!map.has(n.midi)) map.set(n.midi, n.hand);
    }
    return map;
  }, [activePiece.notes]);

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

  const clearPreCount = useCallback(() => {
    if (preCountTimerRef.current !== null) {
      window.clearTimeout(preCountTimerRef.current);
      preCountTimerRef.current = null;
    }
    setPreCountDisplay(null);
  }, []);

  const resetTracking = useCallback(
    (targetTime: number) => {
      playbackRef.current.currentTime = targetTime;
      playbackRef.current.isPausedByWait = false;
      playbackRef.current.expectedWaitMidis = new Set();
      playbackRef.current.judgments = new Map();
      satisfiedWaitIdsRef.current.clear();
      triggeredListenIdsRef.current.clear();
      judgedNoteIdsRef.current.clear();
      judgmentRecordsRef.current = [];
      wrongKeyCountRef.current = 0;
      measureErrorsRef.current = {};
      lastMetronomeBeatRef.current = -1;
      micHoldExpiryRef.current.clear();

      setMeasureErrors({});
      setExpectedWaitMidis(new Set());
      setIsPausedByWait(false);
      setSheetTime(targetTime);

      const mDur = getMeasureDurationSec(activePiece.bpm, activePiece.timeSignature);
      setCurrentMeasure(Math.max(1, Math.floor(targetTime / mDur) + 1));
    },
    [activePiece.bpm, activePiece.timeSignature]
  );

  const stopPlayback = useCallback(() => {
    clearPreCount();
    playbackRef.current.isPlaying = false;
    setIsPlaying(false);
    setIsPausedByWait(false);
    audioEngine.stopAll();
  }, [clearPreCount]);

  const startPlayback = useCallback(
    (withPauseSec = 0) => {
      audioEngine.unlock();
      clearPreCount();

      const startTransportNow = () => {
        playbackRef.current.isPlaying = true;
        setIsPlaying(true);
        setPreCountDisplay(null);
      };

      const doPreCount = () => {
        if (!settings.preCountEnabled) {
          startTransportNow();
          return;
        }
        const beats = activePiece.timeSignature[0] || 4;
        const effectiveBpm = Math.max(25, (activePiece.bpm * tempoPercent) / 100);
        const beatMs = (60 / effectiveBpm) * 1000;
        let step = 1;

        const tickCount = () => {
          if (step > beats) {
            startTransportNow();
            return;
          }
          setPreCountDisplay(step);
          audioEngine.playMetronomeClick(step === 1);
          step++;
          preCountTimerRef.current = window.setTimeout(tickCount, beatMs);
        };
        tickCount();
      };

      if (withPauseSec > 0) {
        playbackRef.current.isPlaying = false;
        setIsPlaying(false);
        preCountTimerRef.current = window.setTimeout(doPreCount, withPauseSec * 1000);
      } else {
        doPreCount();
      }
    },
    [
      activePiece.bpm,
      activePiece.timeSignature,
      clearPreCount,
      settings.preCountEnabled,
      tempoPercent,
    ]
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

  const recordCurrentSession = useCallback(async () => {
    const summary = buildLiveSummary();
    if (summary.notesTotal === 0 || judgmentRecordsRef.current.length === 0) {
      return summary;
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
  }, [activePiece.id, buildLiveSummary, practiceMode, settings.handMode, tempoPercent]);

  // User Key On / Off handler (shared by Web MIDI, Acoustic Mic, touch keyboard, and laptop keyboard)
  const handleUserKeyOn = useCallback(
    (midi: number, velocity: number, source: 'midi' | 'mic' | 'touch') => {
      if (midi < 21 || midi > 108) return;

      // Pure audio rule:
      // NEVER emit tablet synth audio for physical Yamaha (MIDI or Mic listening)!
      // Only play Web Audio synth for touch/mouse fallback when away from the piano.
      if (source === 'touch' && !midiStatus.connected && !micStatus.active) {
        audioEngine.unlock();
        audioEngine.playNote(`user-${midi}`, midi, velocity, 0.9);
      }

      playbackRef.current.activeHeldMidis.add(midi);
      setActiveHeldMidis(new Set(playbackRef.current.activeHeldMidis));

      if (practiceMode === 'rhythm' && playbackRef.current.isPlaying) {
        const res = evaluateRhythmKeyPress({
          playedMidi: midi,
          currentTime: playbackRef.current.currentTime,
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
          const mDur = getMeasureDurationSec(
            activePiece.bpm,
            activePiece.timeSignature
          );
          const curM = Math.max(
            1,
            Math.floor(playbackRef.current.currentTime / mDur) + 1
          );
          measureErrorsRef.current[curM] =
            (measureErrorsRef.current[curM] || 0) + 1;
          setMeasureErrors({ ...measureErrorsRef.current });
        }
      }
    },
    [
      activePiece.bpm,
      activePiece.notes,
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
      if (source === 'touch' && !midiStatus.connected && !micStatus.active) {
        audioEngine.releaseNote(`user-${midi}`);
      }
      playbackRef.current.activeHeldMidis.delete(midi);
      setActiveHeldMidis(new Set(playbackRef.current.activeHeldMidis));
    },
    [micStatus.active, midiStatus.connected]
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

  // Computer keyboard fallback
  useEffect(() => {
    const downKeys = new Set<string>();
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement ||
        isLocked
      ) {
        return;
      }
      if (e.code === 'Space') {
        e.preventDefault();
        if (playbackRef.current.isPlaying) {
          stopPlayback();
        } else {
          startPlayback(0);
        }
        return;
      }
      const key = e.key.toLowerCase();
      if (KEY_TO_MIDI[key] !== undefined && !downKeys.has(key)) {
        downKeys.add(key);
        keyOnRef.current(KEY_TO_MIDI[key], 90, 'touch');
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      const key = e.key.toLowerCase();
      if (KEY_TO_MIDI[key] !== undefined) {
        downKeys.delete(key);
        keyOffRef.current(KEY_TO_MIDI[key], 'touch');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [isLocked, startPlayback, stopPlayback]);

  // Core 60fps Practice Transport + Acoustic Mic Monitoring Loop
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

      // Expire temporary visual key highlights generated by mic attack detection
      if (tp.micActive && micHoldExpiryRef.current.size > 0) {
        let expiredAny = false;
        for (const [m, exp] of micHoldExpiryRef.current.entries()) {
          if (nowMs >= exp) {
            micHoldExpiryRef.current.delete(m);
            pb.activeHeldMidis.delete(m);
            expiredAny = true;
          }
        }
        if (expiredAny) {
          setActiveHeldMidis(new Set(pb.activeHeldMidis));
        }
      }

      // Partition-guided Acoustic Microphone polling (when playing in Wait or Rhythm mode without USB cable)
      let latestMicLevel = 0;
      if (
        tp.micActive &&
        !tp.midiConnected &&
        pb.isPlaying &&
        tp.practiceMode !== 'listen'
      ) {
        const lookWindow =
          tp.practiceMode === 'wait'
            ? tp.settings.waitChordToleranceMs / 1000 + 0.08
            : 0.28 * Math.max(0.5, tempoScale);

        const candidateMidis = new Set<number>();
        if (tp.practiceMode === 'wait') {
          // Find earliest unsatisfied active-hand note(s) near currentTime
          const nextUnmet = tp.activePiece.notes.find(
            (n) =>
              isHandActive(n.hand, tp.settings.handMode) &&
              !satisfiedWaitIdsRef.current.has(n.id) &&
              n.time >= (tp.loopEnabled ? tp.loopBounds.startTime - 0.01 : 0)
          );
          if (nextUnmet && nextUnmet.time <= pb.currentTime + 0.08) {
            for (const n of tp.activePiece.notes) {
              if (
                isHandActive(n.hand, tp.settings.handMode) &&
                !satisfiedWaitIdsRef.current.has(n.id) &&
                n.time >= nextUnmet.time &&
                n.time <= nextUnmet.time + lookWindow
              ) {
                candidateMidis.add(n.midi);
              }
            }
          }
        } else {
          // Rhythm mode: monitor unjudged target notes within timing window
          for (const n of tp.activePiece.notes) {
            if (
              isHandActive(n.hand, tp.settings.handMode) &&
              !judgedNoteIdsRef.current.has(n.id) &&
              Math.abs(n.time - pb.currentTime) <= lookWindow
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
          micHoldExpiryRef.current.set(midi, nowMs + 220);
          keyOnRef.current(midi, 92, 'mic');
        }
      } else if (tp.micActive) {
        const micRes = micAudioInputService.pollTargetNotes([]);
        latestMicLevel = micRes.liveLevel;
      }

      if (pb.isPlaying) {
        let canAdvance = true;

        // 1. Wait Mode check (attack-only automatically when mic is active!)
        if (tp.practiceMode === 'wait') {
          const requireHoldEffective =
            tp.micActive && !tp.midiConnected ? false : tp.settings.waitRequireHold;

          const waitRes = evaluateWaitMode({
            currentTime: pb.currentTime,
            notes: tp.activePiece.notes,
            handMode: tp.settings.handMode,
            satisfiedIds: satisfiedWaitIdsRef.current,
            activeHeldMidis: pb.activeHeldMidis,
            requireHold: requireHoldEffective,
            chordToleranceSec: tp.settings.waitChordToleranceMs / 1000,
            loopStartTime: tp.loopEnabled ? tp.loopBounds.startTime : 0,
            loopEndTime: tp.loopEnabled ? tp.loopBounds.endTime : Infinity,
          });

          for (const id of waitRes.newlySatisfiedIds) {
            satisfiedWaitIdsRef.current.add(id);
          }

          if (waitRes.shouldWait) {
            canAdvance = false;
            const expectedSet = new Set([
              ...waitRes.requiredAttackMidis,
              ...waitRes.requiredHoldMidis,
            ]);
            pb.expectedWaitMidis = expectedSet;
            if (!pb.isPausedByWait) {
              pb.isPausedByWait = true;
              setIsPausedByWait(true);
              setExpectedWaitMidis(expectedSet);
            } else if (expectedSet.size !== pb.expectedWaitMidis.size) {
              setExpectedWaitMidis(expectedSet);
            }
          } else if (pb.isPausedByWait) {
            pb.isPausedByWait = false;
            pb.expectedWaitMidis = new Set();
            setIsPausedByWait(false);
            setExpectedWaitMidis(new Set());
          }
        }

        // 2. Advance score clock
        if (canAdvance) {
          const prevTime = pb.currentTime;
          pb.currentTime += dtReal * tempoScale;

          // Trigger Mode Écoute OR Other-Hand Accompaniment audio
          for (const n of tp.activePiece.notes) {
            if (n.time >= prevTime && n.time < pb.currentTime) {
              const active = isHandActive(n.hand, tp.settings.handMode);
              const shouldAutoPlay =
                (tp.practiceMode === 'listen' && active) ||
                (tp.practiceMode !== 'listen' &&
                  !active &&
                  tp.settings.otherHandAccompaniment &&
                  tp.settings.handMode !== 'both' &&
                  !tp.micActive);

              if (shouldAutoPlay && !triggeredListenIdsRef.current.has(n.id)) {
                triggeredListenIdsRef.current.add(n.id);
                const vol = active ? 0.9 : tp.settings.otherHandVolume;
                audioEngine.playNote(
                  `auto-${n.id}`,
                  n.midi,
                  n.velocity,
                  vol,
                  n.duration / Math.max(0.1, tempoScale)
                );
              }
            }
          }

          // Metronome click
          if (tp.settings.metronomeEnabled) {
            const quarterSec = 60 / Math.max(20, tp.activePiece.bpm);
            const beatIdx = Math.floor(pb.currentTime / quarterSec);
            if (beatIdx !== lastMetronomeBeatRef.current && beatIdx >= 0) {
              lastMetronomeBeatRef.current = beatIdx;
              const isDownbeat = beatIdx % tp.activePiece.timeSignature[0] === 0;
              audioEngine.playMetronomeClick(isDownbeat);
            }
          }

          // Rhythm mode missed-note check
          if (tp.practiceMode === 'rhythm') {
            const missThreshold = 0.28 * Math.max(0.5, tempoScale);
            for (const n of tp.activePiece.notes) {
              if (!isHandActive(n.hand, tp.settings.handMode)) continue;
              if (judgedNoteIdsRef.current.has(n.id)) continue;
              if (pb.currentTime - n.time > missThreshold) {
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
                setMeasureErrors({ ...measureErrorsRef.current });
              }
            }
          }

          // Check Loop end or Piece end
          const endLimit = tp.loopEnabled
            ? tp.loopBounds.endTime
            : tp.activePiece.duration + 0.6;

          if (pb.currentTime >= endLimit) {
            if (tp.loopEnabled) {
              if (tp.settings.autoProgressEnabled && tp.practiceMode === 'rhythm') {
                const summary = calculateSessionSummary({
                  judgments: judgmentRecordsRef.current,
                  wrongKeyCount: wrongKeyCountRef.current,
                  totalTargetNotes: tp.activePiece.notes.filter(
                    (n) =>
                      isHandActive(n.hand, tp.settings.handMode) &&
                      n.time >= tp.loopBounds.startTime - 0.01 &&
                      n.time <= tp.loopBounds.endTime + 0.01
                  ).length,
                  measureErrors: measureErrorsRef.current,
                });
                const missed = judgmentRecordsRef.current.filter(
                  (j) => j.judgment === 'miss'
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
                    `Boucle réussie (${summary.overallAccuracy}%) · Vitesse +${tp.settings.autoProgressStep}% → ${prog.nextTempoPercent}%`
                  );
                }
              } else if (
                tp.settings.autoProgressEnabled &&
                tp.practiceMode === 'wait'
              ) {
                const prog = computeNextAutoProgressTempo({
                  currentTempoPercent: tp.tempoPercent,
                  accuracyPercent: 100,
                  missedNotesCount: 0,
                  step: tp.settings.autoProgressStep,
                });
                if (prog.advanced) {
                  setTempoPercent(prog.nextTempoPercent);
                  tp.showNotice(
                    `Boucle validée · Vitesse +${tp.settings.autoProgressStep}% → ${prog.nextTempoPercent}%`
                  );
                }
              }

              tp.resetTracking(tp.loopBounds.startTime);
              if (tp.settings.loopPauseSeconds > 0 || tp.settings.preCountEnabled) {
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

      // Throttled UI sync (~15Hz)
      if (nowMs - lastUiSyncMs > 65) {
        lastUiSyncMs = nowMs;
        const mDur = getMeasureDurationSec(
          tp.activePiece.bpm,
          tp.activePiece.timeSignature
        );
        const curM = Math.max(1, Math.floor(pb.currentTime / mDur) + 1);
        setCurrentMeasure((prev) => (prev === curM ? prev : curM));
        if (tp.settings.showSheetMusic) {
          setSheetTime(pb.currentTime);
        }
        if (tp.micActive) {
          setMicStatus((prev) =>
            Math.abs(prev.liveLevel - latestMicLevel) > 0.04
              ? { ...prev, liveLevel: latestMicLevel }
              : prev
          );
        }
        if (pb.isPlaying && tp.practiceMode === 'listen') {
          const lit = new Set<number>();
          for (const n of tp.activePiece.notes) {
            if (
              isHandActive(n.hand, tp.settings.handMode) &&
              n.time <= pb.currentTime &&
              n.time + n.duration >= pb.currentTime
            ) {
              lit.add(n.midi);
            }
          }
          const prevLit = pb.activeHeldMidis;
          let changed = lit.size !== prevLit.size;
          if (!changed) {
            for (const m of lit) {
              if (!prevLit.has(m)) {
                changed = true;
                break;
              }
            }
          }
          if (changed) {
            pb.activeHeldMidis = lit;
            setActiveHeldMidis(lit);
          }
        }
      }

      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, []);

  // Handlers
  const handleSelectPiece = (piece: Piece) => {
    stopPlayback();
    setActivePieceId(piece.id);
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

  const handleScrubDelta = (deltaSec: number) => {
    const next = Math.max(
      0,
      Math.min(activePiece.duration, playbackRef.current.currentTime + deltaSec)
    );
    playbackRef.current.currentTime = next;
    satisfiedWaitIdsRef.current.clear();
    triggeredListenIdsRef.current.clear();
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
    showNotice(`Séparation appliquée à partir de ${newSplit}`);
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
      className="h-screen w-screen overflow-hidden flex flex-col bg-[#03050B] text-slate-100 select-none relative"
    >
      {/* Sleek Studio Top Toolbar */}
      <TopToolbar
        piece={activePiece}
        midiStatus={midiStatus}
        micStatus={micStatus}
        practiceMode={practiceMode}
        handMode={settings.handMode}
        showSheetMusic={settings.showSheetMusic}
        collapsed={toolbarCollapsed}
        onToggleCollapse={() => setToolbarCollapsed((c) => !c)}
        onChangeMode={(m) => {
          stopPlayback();
          setPracticeMode(m);
          resetTracking(loopEnabled ? loopBounds.startTime : 0);
        }}
        onChangeHand={(h) => {
          updateSettings({ handMode: h });
          persistPiecePreferences({ lastHandSelection: h });
        }}
        onToggleSheetMusic={() =>
          updateSettings({ showSheetMusic: !settings.showSheetMusic })
        }
        onOpenLibrary={() => setShowLibrary(true)}
        onOpenMicCalibration={() => setShowMicModal(true)}
        onOpenEditor={() => setShowEditor(true)}
        onOpenSettings={() => setShowSettings(true)}
        onOpenScore={() => setShowScoreModal(true)}
        onLockScreen={() => setIsLocked(true)}
      />

      {/* Minimal Measure & Loop Scrubber Rail */}
      {!toolbarCollapsed && (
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

      {/* Optional Synchronized Sheet Music (Sol / Fa) */}
      {settings.showSheetMusic && (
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

      {/* Main Falling Notes Stage */}
      <main className="flex-1 min-h-0 relative overflow-hidden">
        <FallingNotesCanvas
          notes={activePiece.notes}
          keyboardLayout={keyboardLayout}
          playbackRef={playbackRef}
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
          isPlaying={isPlaying}
          syncTime={sheetTime}
          onScrubDeltaSec={handleScrubDelta}
        />

        {/* Centered Pre-Count Overlay */}
        {preCountDisplay !== null && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center z-20">
            <div className="liquid-glass-elevated px-9 py-6 rounded-3xl shadow-2xl text-center">
              <div className="text-xs text-slate-300 font-medium">
                Préparez vos mains
              </div>
              <div className="text-5xl font-bold font-mono-tabular text-sky-300 mt-1">
                {preCountDisplay}
              </div>
            </div>
          </div>
        )}

        {/* Transient Notice Toast */}
        {bannerMessage && (
          <div
            role="status"
            className="pointer-events-none absolute top-3 left-1/2 -translate-x-1/2 z-30 liquid-glass-elevated px-4 py-2 rounded-full text-xs font-medium text-sky-200 shadow-xl"
          >
            {bannerMessage}
          </div>
        )}
      </main>

      {/* Sleek Studio Transport Console */}
      <PracticeControlsBar
        isPlaying={isPlaying}
        isPausedByWait={isPausedByWait}
        preCountDisplay={preCountDisplay}
        tempoPercent={tempoPercent}
        baseBpm={activePiece.bpm}
        autoProgressEnabled={settings.autoProgressEnabled}
        metronomeEnabled={settings.metronomeEnabled}
        visualIntensity={settings.visualIntensity}
        onTogglePlay={() => {
          if (isPlaying || preCountDisplay !== null) {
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
        onToggleAutoProgress={() =>
          updateSettings({ autoProgressEnabled: !settings.autoProgressEnabled })
        }
        onToggleMetronome={() =>
          updateSettings({ metronomeEnabled: !settings.metronomeEnabled })
        }
        onCycleVisualIntensity={cycleVisualIntensity}
      />

      {/* Sculpted Virtual Piano Keyboard with Crimson Felt Strip */}
      <VirtualKeyboard
        layout={keyboardLayout}
        activeHeldMidis={activeHeldMidis}
        expectedHandByMidi={expectedHandByMidi}
        expectedWaitMidis={expectedWaitMidis}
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

      {/* Cable-free Microphone Calibration Modal */}
      {showMicModal && (
        <CalibrationMicroModal
          micStatus={micStatus}
          onMicActivated={(st) => {
            setMicStatus(st);
            showNotice('Micro sans câble activé (flux brut)');
          }}
          onMicStopped={() => {
            setMicStatus({
              active: false,
              calibrated: micAudioInputService.isCalibrated(),
              permissionError: null,
              liveLevel: 0,
              sampleRate: 48000,
            });
            showNotice('Microphone coupé');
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
          liveSummary={buildLiveSummary()}
          history={sessionHistory}
          onLoopMeasure={(m) => handleSetLoopRange(m, m, true)}
          onClose={() => setShowScoreModal(false)}
        />
      )}
    </div>
  );
}
