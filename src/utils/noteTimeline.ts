import type { NoteEvent } from '../types/music';

/**
 * Binary-search helpers over a note list sorted by `time`.
 *
 * The renderer and the audio scheduler used to scan every note on every frame
 * (60 Hz x several passes). With a big MIDI file that is tens of thousands of
 * iterations per second and is the main cause of UI lag. These helpers turn
 * every per-frame lookup into O(log n) + O(visible notes).
 */

/** First index whose note.time >= t. */
export function lowerBoundTime(notes: NoteEvent[], t: number): number {
  let lo = 0;
  let hi = notes.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (notes[mid].time < t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** First index whose note.time > t. */
export function upperBoundTime(notes: NoteEvent[], t: number): number {
  let lo = 0;
  let hi = notes.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (notes[mid].time <= t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export function computeMaxNoteDuration(notes: NoteEvent[]): number {
  let max = 0;
  for (let i = 0; i < notes.length; i++) {
    if (notes[i].duration > max) max = notes[i].duration;
  }
  return max;
}

/**
 * Forward-only cursor used by the audio scheduler.
 *
 * Every note is visited exactly once between two seeks, no matter how long the
 * frame took. That is what guarantees dense/fast MIDI files no longer lose
 * notes when a frame is late.
 */
export class NoteCursor {
  private index = 0;

  public reset(): void {
    this.index = 0;
  }

  /** Repositions the cursor, skipping notes strictly before `t`. */
  public seek(notes: NoteEvent[], t: number): void {
    this.index = lowerBoundTime(notes, t);
  }

  public getIndex(): number {
    return this.index;
  }

  /**
   * Visits every pending note whose start time is <= until.
   * Returns the number of notes visited.
   */
  public drain(
    notes: NoteEvent[],
    until: number,
    visit: (note: NoteEvent, index: number) => void
  ): number {
    let count = 0;
    while (this.index < notes.length && notes[this.index].time <= until) {
      const index = this.index;
      this.index++;
      visit(notes[index], index);
      count++;
    }
    return count;
  }

  /**
   * Safety valve for huge time jumps (seek/loop): if the cursor is stranded far
   * behind the playhead, move it forward without replaying thousands of notes.
   * Returns true when a jump happened.
   */
  public skipToIfFarBehind(notes: NoteEvent[], t: number, maxCatchUpNotes = 256): boolean {
    let pending = 0;
    for (let i = this.index; i < notes.length && notes[i].time <= t; i++) {
      pending++;
      if (pending > maxCatchUpNotes) {
        this.seek(notes, t);
        return true;
      }
    }
    return false;
  }
}
