/**
 * Turns the per-frame key probabilities of the neural polyphonic detector into
 * the note-on / note-off events the practice engine consumes.
 *
 * The detector already applies its own on/off hysteresis per key. This layer
 * adds what a training app needs on top:
 *  - a sensitivity gate (probability below which a new key is ignored),
 *  - a confirmation window: a key must stay on for two frames before it
 *    sounds, which removes single-frame ghosts from pedal noise and attacks
 *    without delaying the judged timestamp (it stays the first frame's),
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
  /**
   * Physical check for a *new* key, run once when it is about to sound:
   * enough energy in the room, a real fundamental at that pitch. A vetoed
   * candidate never sounds and is retried on the next frame.
   */
  accept?: (midi: number) => boolean;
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
  maxHoldMs?: number;
  confirmFrames?: number;
  releaseCooldownMs?: number;
}

export const DEFAULT_TRACKER_OPTIONS = {
  acceptProb: 0.58,
  // 3 frames (~36 ms): a single uncertain frame from a decaying note must not
  // release it, otherwise the return of the key shows up as a second note.
  releaseFrames: 3,
  // Piano notes ring for seconds; a shorter cap cut real sustained chords.
  maxHoldMs: 10000,
  // PitchPlease already applies stabilityFrames: 2 in the worklet; confirming on
  // 1 tracker frame avoids double-filtering fast notes and saves latency.
  confirmFrames: 1,
  // A transient at note-off (damper thump, knock, cable click) can make the
  // model re-hear the notes that just stopped. 85 ms blocks ringing artefacts
  // without swallowing rapid repeated notes.
  releaseCooldownMs: 85,
};

const MIN_MIDI = 21;
const MAX_MIDI = 108;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * Maps the calibration slider (0.5 .. 2.0) onto the probability a key must
 * reach. 1.0 sits at 0.58 so soft notes and rich chords pass reliably without
 * PitchPlease double-filtering; the slider spans 0.46 (soft playing) to 0.72 (noisy room).
 */
export function sensitivityToAcceptProb(sensitivity: number): number {
  const sens = clamp(sensitivity || 1, 0.4, 2.2);
  return clamp(0.58 / Math.pow(sens, 0.35), 0.46, 0.72);
}

interface ActiveKey {
  onsetMs: number;
  lastProb: number;
  missFrames: number;
  pendingFrames: number;
  confirmed: boolean;
}

export class NoteEventTracker {
  private readonly active = new Map<number, ActiveKey>();
  private acceptProb: number;
  private readonly releaseFrames: number;
  private readonly maxHoldMs: number;
  private readonly confirmFrames: number;
  private readonly releaseCooldownMs: number;
  private readonly lastReleaseAt = new Map<number, number>();
  private readonly suppressed = new Set<number>();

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
    this.maxHoldMs = Math.max(
      500,
      options.maxHoldMs ?? DEFAULT_TRACKER_OPTIONS.maxHoldMs
    );
    this.confirmFrames = Math.max(
      1,
      Math.round(options.confirmFrames ?? DEFAULT_TRACKER_OPTIONS.confirmFrames)
    );
    this.releaseCooldownMs = Math.max(
      0,
      options.releaseCooldownMs ?? DEFAULT_TRACKER_OPTIONS.releaseCooldownMs
    );
  }

  public setAcceptProb(prob: number): void {
    this.acceptProb = clamp(prob, 0.3, 0.95);
  }

  public getAcceptProb(): number {
    return this.acceptProb;
  }

  /** Only keys that survived confirmation; pending keys are not visible yet. */
  public getActiveMidis(): number[] {
    const midis: number[] = [];
    for (const [midi, info] of this.active) {
      if (info.confirmed) midis.push(midi);
    }
    return midis.sort((a, b) => a - b);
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
        // A key that never survived confirmation simply disappears: it never
        // sounded, so it must not produce a release either.
        if (!info.confirmed) {
          this.active.delete(midi);
          continue;
        }
        info.missFrames += 1;
        const heldTooLong = frame.atMs - info.onsetMs >= this.maxHoldMs;
        if (info.missFrames >= this.releaseFrames || heldTooLong) {
          this.active.delete(midi);
          this.lastReleaseAt.set(midi, frame.atMs);
          releases.push({ midi, atMs: frame.atMs, prob: 0 });
        }
        continue;
      }

      const heldMs = frame.atMs - info.onsetMs;

      if (!info.confirmed) {
        info.pendingFrames += 1;
        info.lastProb = Math.max(info.lastProb, prob);
        if (info.pendingFrames >= this.confirmFrames) {
          // Judge the gate on the best probability of the window: a soft
          // attack that starts below 0.75 but reaches it one frame later is
          // still a real note, and still gets its first-frame timestamp.
          const releasedAt = this.lastReleaseAt.get(midi);
          const tooSoon =
            releasedAt !== undefined &&
            frame.atMs - releasedAt < this.releaseCooldownMs;

          if (tooSoon) {
            // Same physical note still ringing: suppress it until the model
            // drops the key, so it cannot come back a frame later.
            this.suppressed.add(midi);
            this.active.delete(midi);
          } else if (
            info.lastProb >= this.acceptProb &&
            this.isAccepted(frame, midi)
          ) {
            info.confirmed = true;
            onsets.push({ midi, atMs: info.onsetMs, prob: info.lastProb });
          } else {
            this.active.delete(midi);
          }
        }
        continue;
      }

      if (heldMs >= this.maxHoldMs) {
        this.active.delete(midi);
        this.lastReleaseAt.set(midi, frame.atMs);
        releases.push({ midi, atMs: frame.atMs, prob });
        continue;
      }

      // A key that dropped for a single frame and came back is still the same
      // physical note: it must not sound a second time. Only a full release
      // (releaseFrames missed frames) ends it; a later strike starts fresh.
      info.missFrames = 0;
      info.lastProb = prob;
    }

    for (const [midi, prob] of probs) {
      if (this.active.has(midi) || this.suppressed.has(midi)) continue;

      if (this.confirmFrames <= 1) {
        const releasedAt = this.lastReleaseAt.get(midi);
        const tooSoon =
          releasedAt !== undefined &&
          frame.atMs - releasedAt < this.releaseCooldownMs;
        if (tooSoon) {
          this.suppressed.add(midi);
          continue;
        }
        if (prob < this.acceptProb || !this.isAccepted(frame, midi)) continue;
        this.active.set(midi, {
          onsetMs: frame.atMs,
          lastProb: prob,
          missFrames: 0,
          pendingFrames: 1,
          confirmed: true,
        });
        onsets.push({ midi, atMs: frame.atMs, prob });
        continue;
      }

      // Start tracking a candidate below the gate (attacks are rarely at
      // their peak on the first frame); confirmation decides with the max.
      if (prob < this.acceptProb * 0.75) continue;
      this.active.set(midi, {
        onsetMs: frame.atMs,
        lastProb: prob,
        missFrames: 0,
        pendingFrames: 1,
        confirmed: false,
      });
    }

    // A suppressed key is forgotten as soon as the model stops reporting it:
    // the next deliberate strike starts from a clean slate.
    for (const midi of this.suppressed) {
      if (!probs.has(midi)) this.suppressed.delete(midi);
    }
    for (const [midi, atMs] of this.lastReleaseAt) {
      if (frame.atMs - atMs > 2000) this.lastReleaseAt.delete(midi);
    }

    onsets.sort((a, b) => a.midi - b.midi);
    releases.sort((a, b) => a.midi - b.midi);

    return {
      onsets,
      releases,
      activeMidis: this.getActiveMidis(),
    };
  }

  private isAccepted(frame: KeyFrame, midi: number): boolean {
    return frame.accept ? frame.accept(midi) : true;
  }

  /** Releases everything currently sounding (microphone stop, synth masking). */
  public flush(atMs: number): NoteEvent[] {
    const releases = this.getActiveMidis().map((midi) => ({
      midi,
      atMs,
      prob: 0,
    }));
    this.active.clear();
    this.suppressed.clear();
    return releases;
  }
}
