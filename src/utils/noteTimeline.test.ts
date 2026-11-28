import test from 'node:test';
import assert from 'node:assert/strict';
import type { NoteEvent } from '../types/music';
import {
  computeMaxNoteDuration,
  lowerBoundTime,
  NoteCursor,
  upperBoundTime,
} from './noteTimeline';

function makeNotes(times: number[]): NoteEvent[] {
  return times.map((time, index) => ({
    id: `n${index}`,
    midi: 60 + (index % 12),
    time,
    duration: 0.25,
    velocity: 80,
    hand: 'right' as const,
    measure: 1,
  }));
}

test('lowerBoundTime / upperBoundTime find exact note ranges', () => {
  const notes = makeNotes([0, 0.5, 0.5, 1, 2, 2.5]);

  assert.equal(lowerBoundTime(notes, 0.5), 1);
  assert.equal(upperBoundTime(notes, 0.5), 3);
  assert.equal(lowerBoundTime(notes, -1), 0);
  assert.equal(upperBoundTime(notes, 99), notes.length);
  assert.equal(lowerBoundTime(notes, 1.2), 4);
  assert.equal(upperBoundTime(notes, 1.2), 4);
  assert.equal(notes[lowerBoundTime(notes, 2)].time, 2);
});

test('computeMaxNoteDuration returns the widest bar', () => {
  const notes = makeNotes([0, 1]);
  notes[1].duration = 3.5;
  assert.equal(computeMaxNoteDuration(notes), 3.5);
  assert.equal(computeMaxNoteDuration([]), 0);
});

test('a late frame never drops notes: every note is scheduled exactly once', () => {
  // 400 fast notes, 32nd notes at 180 bpm (~0.04 s apart).
  const times: number[] = [];
  for (let i = 0; i < 400; i++) times.push(i * 0.04);
  const notes = makeNotes(times);

  const cursor = new NoteCursor();
  const visited: string[] = [];

  // Normal 60 fps frames for a while...
  let playhead = 0;
  for (let frame = 0; frame < 100; frame++) {
    playhead += 1 / 60;
    cursor.drain(notes, playhead + 0.18, (n) => visited.push(n.id));
  }
  // ...then a 900 ms stall (tab jank, GC, slow tablet).
  playhead += 0.9;
  cursor.drain(notes, playhead + 0.18, (n) => visited.push(n.id));
  // ...then normal frames again.
  for (let frame = 0; frame < 40; frame++) {
    playhead += 1 / 60;
    cursor.drain(notes, playhead + 0.18, (n) => visited.push(n.id));
  }

  // Finish the score.
  cursor.drain(notes, 999, (n) => visited.push(n.id));

  assert.equal(visited.length, notes.length);
  assert.equal(new Set(visited).size, notes.length);
  assert.deepEqual(
    visited,
    notes.map((n) => n.id)
  );
});

test('seek skips earlier notes without replaying them', () => {
  const notes = makeNotes([0, 1, 2, 3]);
  const cursor = new NoteCursor();
  cursor.seek(notes, 2.5);

  const visited: string[] = [];
  cursor.drain(notes, 10, (n) => visited.push(n.id));
  assert.deepEqual(visited, ['n3']);
});

test('skipToIfFarBehind avoids a burst after a huge jump', () => {
  const times: number[] = [];
  for (let i = 0; i < 1000; i++) times.push(i * 0.01);
  const notes = makeNotes(times);

  const cursor = new NoteCursor();
  const jumped = cursor.skipToIfFarBehind(notes, 5, 100);
  assert.equal(jumped, true);

  const visited: string[] = [];
  cursor.drain(notes, 5, (n) => visited.push(n.id));
  assert.ok(visited.length <= 101);
});
