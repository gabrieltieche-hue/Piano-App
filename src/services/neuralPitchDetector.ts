/**
 * Neural polyphonic piano detector (PitchPlease, MIT).
 *
 * A small trained network runs in an AudioWorklet on top of WASM SIMD; it
 * reports the 88 key probabilities every ~12 ms, with a 40 ms median onset
 * latency for the `piano` model (F1 0.729 on held-out MAESTRO excerpts, versus
 * 0.375 for the FFT picker the app used before). This service wraps it:
 *  - converts its frames into note-on / note-off events,
 *  - compensates the detector latency so rhythm judgments line up with the
 *    physical key strike,
 *  - self-hosts the worklet / WASM / weights through `assetBaseUrl` (the
 *    library resolves them relative to its own bundled module otherwise),
 *  - downgrades `piano` -> `fast` when the audio thread stays saturated,
 *  - reports failures so the caller can fall back to the spectral DSP.
 */

import type {
  Detector,
  Frame,
  ModelId,
  ModelInfo,
  Note,
} from '@markusstrasser/pitchplease';
import {
  NoteEventTracker,
  sensitivityToAcceptProb,
  type NoteEvent,
} from '../utils/noteEventTracker';

export interface NeuralPitchDetectorState {
  running: boolean;
  model: ModelId | null;
  kernel: string | null;
  cpuLoad: number;
  framesPerSecond: number;
  sampleRate: number;
  latencyMs: number | null;
  error: string | null;
}

export interface NeuralStartResult {
  ok: boolean;
  error: string | null;
}

/**
 * `fast` by default: half the audio-thread cost of `piano` (1× vs 2.1×),
 * 50 ms median onset latency, F1 0.679 — still far above the old FFT picker
 * (0.375). On a machine with headroom the service upgrades once to `piano`
 * (40 ms, F1 0.729) and falls straight back if the probe is too expensive.
 */
const START_MODEL: ModelId = 'fast';
const UPGRADE_MODEL: ModelId = 'piano';
const UPGRADE_CPU_LOAD_MAX = 0.28;
const MIN_FRAMES_BEFORE_UPGRADE = 140; // ~1.6 s à 86 trames/s
const MIN_CORES_FOR_UPGRADE = 4;
const PROBE_FRAMES = 90; // ~1 s pour juger le modèle lourd
const PROBE_CPU_LOAD_MAX = 0.48;
const CPU_LOAD_CEILING = 0.62;
const HIGH_LOAD_FRAMES_BEFORE_DOWNGRADE = 45;
const MAX_REPORTED_LATENCY_MS = 150;

export class NeuralPitchDetector {
  private detector: Detector | null = null;
  private modulePromise: Promise<typeof import('@markusstrasser/pitchplease')> | null =
    null;
  private readonly tracker = new NoteEventTracker();
  private onsets: NoteEvent[] = [];
  private releases: NoteEvent[] = [];
  private activeMidis = new Set<number>();
  private frameCount = 0;
  private highLoadFrames = 0;
  private upgradeAttempted = false;
  private probeFrames = 0;
  private probeDone = true;
  private modelInfos: readonly ModelInfo[] | null = null;
  private error: string | null = null;
  private failureHandler: ((message: string) => void) | null = null;
  private evidenceProvider: ((midi: number) => boolean) | null = null;

  public setFailureHandler(handler: ((message: string) => void) | null): void {
    this.failureHandler = handler;
  }

  /**
   * Physical check applied to each new key (energy floor, real fundamental).
   * The model alone can name a note from a breath of air; this closes that gap.
   */
  public setEvidenceProvider(provider: ((midi: number) => boolean) | null): void {
    this.evidenceProvider = provider;
  }

  public async start(
    stream: MediaStream,
    sensitivity: number
  ): Promise<NeuralStartResult> {
    this.stop();
    this.tracker.setAcceptProb(sensitivityToAcceptProb(sensitivity));
    this.error = null;
    this.frameCount = 0;
    this.highLoadFrames = 0;
    this.upgradeAttempted = false;
    this.probeFrames = 0;
    this.probeDone = true;

    try {
      this.modulePromise ??= import('@markusstrasser/pitchplease');
      const pitchplease = await this.modulePromise;

      // public/pitchplease/ holds engine/ and models/, copied from the package.
      const assetBaseUrl = new URL(
        `${import.meta.env.BASE_URL}pitchplease/`,
        document.baseURI
      ).href;

      const detector = pitchplease.create({
        model: START_MODEL,
        kernel: 'auto',
        assetBaseUrl,
        clearAfterMs: 220,
        stabilityFrames: 2,
        onNotes: (notes, frame) => this.handleFrame(notes, frame),
        onError: (detectorError) => this.handleError(detectorError.message),
      });

      this.modelInfos = pitchplease.models;

      this.detector = detector;
      const started = await detector.start(stream);
      if (!started) {
        this.detector = null;
        return {
          ok: false,
          error:
            this.error ?? 'Le détecteur neuronal n’a pas pu démarrer.',
        };
      }

      this.error = null;
      return { ok: true, error: null };
    } catch (error) {
      this.detector = null;
      const message =
        error instanceof Error
          ? error.message
          : 'Chargement du détecteur neuronal impossible.';
      this.error = message;
      return { ok: false, error: message };
    }
  }

  public stop(): void {
    const detector = this.detector;
    this.detector = null;
    if (detector) {
      try {
        detector.stop();
      } catch {
        // already stopped
      }
    }
    this.onsets = [];
    this.releases = [];
    this.activeMidis.clear();
    this.tracker.flush(performance.now());
  }

  public isRunning(): boolean {
    return this.detector?.running ?? false;
  }

  public setSensitivity(sensitivity: number): void {
    this.tracker.setAcceptProb(sensitivityToAcceptProb(sensitivity));
  }

  /** Explicit gate, used to be stricter in Free mode than in score modes. */
  public setAcceptProb(prob: number): void {
    this.tracker.setAcceptProb(prob);
  }

  /**
   * Stops the model from burning audio-thread time while the app is not
   * listening (Écoute playback, transport stopped). Resuming is instant and
   * the tracker is cleared so a key held across the pause cannot stick.
   */
  public setPaused(paused: boolean): void {
    const detector = this.detector;
    if (!detector || !detector.running) return;
    if (detector.paused === paused) return;
    detector.togglePause();
    if (!paused) return;
    this.tracker.flush(performance.now());
    this.onsets = [];
    this.releases = [];
    this.activeMidis.clear();
  }

  /** Drains every note event produced since the previous call. */
  public drain(): {
    onsets: NoteEvent[];
    releases: NoteEvent[];
    activeMidis: number[];
  } {
    const onsets = this.onsets;
    const releases = this.releases;
    this.onsets = [];
    this.releases = [];
    return {
      onsets,
      releases,
      activeMidis: Array.from(this.activeMidis).sort((a, b) => a - b),
    };
  }

  /** Releases every sounding key and drops pending events. */
  public reset(atMs = performance.now()): number[] {
    const releases = this.tracker.flush(atMs);
    for (const event of releases) this.activeMidis.delete(event.midi);
    this.onsets = [];
    this.releases = [];
    return releases.map((event) => event.midi);
  }

  public getState(): NeuralPitchDetectorState {
    const detector = this.detector;
    let stats: Detector['stats'] | null = null;
    try {
      stats = detector?.stats ?? null;
    } catch {
      stats = null;
    }
    const model = detector?.model ?? null;
    const latencyMs =
      this.modelInfos?.find((info) => info.id === model)?.latencyMs ?? null;
    return {
      running: detector?.running ?? false,
      model,
      kernel: stats?.kernel ?? null,
      cpuLoad: stats?.cpuLoad ?? 0,
      framesPerSecond: stats?.framesPerSecond ?? 0,
      sampleRate: stats?.sampleRate ?? 0,
      latencyMs,
      error: this.error,
    };
  }

  public getError(): string | null {
    return this.error;
  }

  // ---------------------------------------------------------------- internals --

  private handleFrame(notes: Note[], frame: Frame): void {
    if (!this.detector) return;

    // `emitTime - time` is the detector's own latency: shift the event back so
    // rhythm judging and the visual ribbon match the physical key strike.
    const latencyMs = Math.max(
      0,
      Math.min(MAX_REPORTED_LATENCY_MS, (frame.emitTime - frame.time) * 1000)
    );
    const atMs = performance.now() - latencyMs;

    const batch = this.tracker.update({
      atMs,
      notes: notes.map((note) => ({ midi: note.midi, prob: note.prob })),
      accept: this.evidenceProvider ?? undefined,
    });

    for (const event of batch.onsets) {
      this.onsets.push(event);
      this.activeMidis.add(event.midi);
    }
    for (const event of batch.releases) {
      this.releases.push(event);
      this.activeMidis.delete(event.midi);
    }

    this.monitorCpuLoad();
  }

  private monitorCpuLoad(): void {
    this.frameCount += 1;

    const detector = this.detector;
    if (!detector) return;

    let stats: Detector['stats'];
    try {
      stats = detector.stats;
    } catch {
      return;
    }
    if (!stats) return;

    const model = detector.model;

    // On the JavaScript kernel `piano` runs at 6.6× real time: never use it.
    if (stats.kernel === 'js' && model !== 'fast') {
      this.switchModel('fast');
      return;
    }

    if (model === UPGRADE_MODEL) {
      // Judge the heavy model for one second, then give the CPU back if the
      // probe was too optimistic (Safari runs `piano` ~5× slower than `fast`).
      if (!this.probeDone) {
        this.probeFrames += 1;
        if (this.probeFrames >= PROBE_FRAMES) {
          this.probeDone = true;
          if (stats.cpuLoad > PROBE_CPU_LOAD_MAX) {
            this.switchModel('fast');
            return;
          }
        }
      }
      if (stats.cpuLoad > CPU_LOAD_CEILING) {
        this.highLoadFrames += 1;
      } else {
        this.highLoadFrames = Math.max(0, this.highLoadFrames - 2);
      }
      if (this.highLoadFrames >= HIGH_LOAD_FRAMES_BEFORE_DOWNGRADE) {
        this.switchModel('fast');
      }
      return;
    }

    // `fast` is running: try the accurate model exactly once, only when the
    // audio thread is mostly idle and no key is sounding (the swap has a gap).
    if (this.upgradeAttempted) return;
    if (this.frameCount < MIN_FRAMES_BEFORE_UPGRADE) return;
    if (this.frameCount > MIN_FRAMES_BEFORE_UPGRADE * 2) {
      this.upgradeAttempted = true;
      return;
    }

    const cores = navigator.hardwareConcurrency ?? 4;
    if (
      cores >= MIN_CORES_FOR_UPGRADE &&
      stats.cpuLoad < UPGRADE_CPU_LOAD_MAX &&
      this.activeMidis.size === 0
    ) {
      this.upgradeAttempted = true;
      this.probeFrames = 0;
      this.probeDone = false;
      this.highLoadFrames = 0;
      void detector.setModel(UPGRADE_MODEL).catch(() => {});
    }
  }

  private switchModel(model: ModelId): void {
    const detector = this.detector;
    if (!detector || detector.model === model) return;
    this.upgradeAttempted = true;
    this.probeDone = true;
    this.highLoadFrames = 0;
    void detector.setModel(model).catch(() => {});
  }

  private handleError(message: string): void {
    this.error = message;
    const detector = this.detector;
    const wasRunning = detector?.running ?? false;
    if (!detector || !wasRunning) return;

    this.detector = null;
    try {
      detector.stop();
    } catch {
      // already stopped
    }
    this.onsets = [];
    this.releases = [];
    this.activeMidis.clear();
    this.tracker.flush(performance.now());
    this.failureHandler?.(message);
  }
}
