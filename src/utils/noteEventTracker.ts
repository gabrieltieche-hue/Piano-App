/**
 * Turns the per-frame key probabilities of the neural polyphonic detector into
 * the note-on / note-off events the practice engine consumes.
 *
 * The detector already applies its own on/off hysteresis per key. This layer
 * adds what a training app needs on top:
 *  - a sensitivity gate (probability below which a key is ignored),
 *  - a short release debounce so one uncertain frame cannot flicker a key,
 *  - re-attack detection when a key drops for a frame and comes back,
 *  - a hard safety release so a key can never stay stuck on screen.
 */

export interface KeyProbability {
  midi: number;
  prob: number;
}

export interface KeyFrame {
  /** Timestamp of the audible frame, in the performance.now() domain (ms). */
  atMs: number;
  /** Keys currently above the detector's own hysteresis, with their probability. */
  notes: KeyProbability[];
}

export interface NoteEvent {
  midi: number;
  atMs: number;
  prob: number;
}

export interface NoteEventBatch {
  onsets: NoteEvent[];
  releases: NoteEvent[];
  activeMidis: number[];
}

export interface NoteEventTrackerOptions {
  acceptProb?: number;
  releaseFrames?: number;
  reattackMinGapMs?: number;
  maxHoldMs?: number;
}

export const DEFAULT_TRACKER_OPTIONS = {
  acceptProb: 0.6,
  releaseFrames: 2,
  reattackMinGapMs: 165,
  maxHoldMs: 6000,
};

const MIN_MIDI = 21;
const MAX_MIDI = 108;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * Maps the calibration slider (0.5 .. 2.0) onto the probability a key must
 * reach. 1.0 keeps the model's own calibrated operating point (0.60).
 */
export function sensitivityToAcceptProb(sensitivity: number): number {
  const sens = clamp(sensitivity || 1, 0.4, 2.2);
  return clamp(0.6 / Math.pow(sens, 0.55), 0.48, 0.78);
}

interface ActiveKey {
  onsetMs: number;
  lastProb: number;
  missFrames: number;
}

export class NoteEventTracker {
  private readonly active = new Map<number, ActiveKey>();
  private acceptProb: number;
  private readonly releaseFrames: number;
  private readonly reattackMinGapMs: number;
  private readonly maxHoldMs: number;

  constructor(options: NoteEventTrackerOptions = {}) {
    this.acceptProb = clamp(
      options.acceptProb ?? DEFAULT_TRACKER_OPTIONS.acceptProb,
      0.3,
      0.95
    );
    this.releaseFrames = Math.max(
      1,
      Math.round(options.releaseFrames ?? DEFAULT_TRACKER_OPTIONS.releaseFrames)
    );
    this.reattackMinGapMs = Math.max(
      40,
      options.reattackMinGapMs ?? DEFAULT_TRACKER_OPTIONS.reattackMinGapMs
    );
    this.maxHoldMs = Math.max(
      500,
      options.maxHoldMs ?? DEFAULT_TRACKER_OPTIONS.maxHoldMs
    );
  }

  public setAcceptProb(prob: number): void {
    this.acceptProb = clamp(prob, 0.3, 0.95);
  }

  public getAcceptProb(): number {
    return this.acceptProb;
  }

  public getActiveMidis(): number[] {
    return Array.from(this.active.keys()).sort((a, b) => a - b);
  }

  public update(frame: KeyFrame): NoteEventBatch {
    // `frame.notes` already honours the model's own on/off hysteresis. The
    // acceptance gate only decides whether a *new* key may sound: applying it
    // to held keys too made them flicker around the threshold, which produced
    // phantom releases and re-attacks on every sustained note.
    const probs = new Map<number, number>();
    for (const note of frame.notes) {
      if (!Number.isFinite(note.prob)) continue;
      if (note.midi < MIN_MIDI || note.midi > MAX_MIDI) continue;
      const previous = probs.get(note.midi);
      if (previous === undefined || note.prob > previous) {
        probs.set(note.midi, note.prob);
      }
    }

    const onsets: NoteEvent[] = [];
    const releases: NoteEvent[] = [];

    for (const [midi, info] of Array.from(this.active.entries())) {
      const prob = probs.get(midi);

      if (prob === undefined) {
        info.missFrames += 1;
        const heldTooLong = frame.atMs - info.onsetMs >= this.maxHoldMs;
        if (info.missFrames >= this.releaseFrames || heldTooLong) {
          this.active.delete(midi);
          releases.push({ midi, atMs: frame.atMs, prob: 0 });
        }
        continue;
      }

      const heldMs = frame.atMs - info.onsetMs;
      if (heldMs >= this.maxHoldMs) {
        this.active.delete(midi);
        releases.push({ midi, atMs: frame.atMs, prob });
        continue;
      }

      // The model briefly dropped the key (single uncertain frame): the same
      // physical key struck again, so this is a fresh attack, not a new note.
      const wasMissing = info.missFrames > 0;
      if (wasMissing && heldMs >= this.reattackMinGapMs) {
        onsets.push({ midi, atMs: frame.atMs, prob });
        info.onsetMs = frame.atMs;
      }

      info.missFrames = 0;
      info.lastProb = prob;
    }

    for (const [midi, prob] of probs) {
      if (this.active.has(midi)) continue;
      if (prob < this.acceptProb) continue;
      this.active.set(midi, {
        onsetMs: frame.atMs,
        lastProb: prob,
        missFrames: 0,
      });
      onsets.push({ midi, atMs: frame.atMs, prob });
    }

    onsets.sort((a, b) => a.midi - b.midi);
    releases.sort((a, b) => a.midi - b.midi);

    return {
      onsets,
      releases,
      activeMidis: this.getActiveMidis(),
    };
  }

  /** Releases everything currently sounding (microphone stop, synth masking). */
  public flush(atMs: number): NoteEvent[] {
    const releases = this.getActiveMidis().map((midi) => ({
      midi,
      atMs,
      prob: 0,
    }));
    this.active.clear();
    return releases;
  }
}
