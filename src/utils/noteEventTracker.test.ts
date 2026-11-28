import assert from 'node:assert/strict';
import test from 'node:test';
import {
  NoteEventTracker,
  sensitivityToAcceptProb,
  type KeyFrame,
} from './noteEventTracker';

const frame = (atMs: number, notes: Array<[number, number]>): KeyFrame => ({
  atMs,
  notes: notes.map(([midi, prob]) => ({ midi, prob })),
});

test('sensitivity keeps 0.60 at 1× and gates harder when stricter', () => {
  assert.ok(Math.abs(sensitivityToAcceptProb(1) - 0.6) < 1e-6);
  assert.ok(sensitivityToAcceptProb(0.5) > sensitivityToAcceptProb(1.5));
  assert.equal(sensitivityToAcceptProb(0.1), 0.78);
  assert.equal(sensitivityToAcceptProb(5), 0.48);
});

test('a held key sounds once and stays active', () => {
  const tracker = new NoteEventTracker();
  const first = tracker.update(frame(1000, [[60, 0.9]]));
  assert.deepEqual(first.onsets.map((event) => event.midi), [60]);
  assert.deepEqual(first.releases, []);

  const second = tracker.update(frame(1012, [[60, 0.8]]));
  assert.deepEqual(second.onsets, []);
  assert.deepEqual(second.activeMidis, [60]);
});

test('a key is released only after the debounce frames', () => {
  const tracker = new NoteEventTracker({ releaseFrames: 2 });
  tracker.update(frame(1000, [[64, 0.9]]));

  const firstMiss = tracker.update(frame(1012, []));
  assert.deepEqual(firstMiss.releases, []);

  const release = tracker.update(frame(1024, []));
  assert.deepEqual(release.releases.map((event) => event.midi), [64]);
  assert.deepEqual(release.activeMidis, []);
});

test('keys below the acceptance probability are ignored', () => {
  const tracker = new NoteEventTracker({ acceptProb: 0.7 });
  assert.deepEqual(tracker.update(frame(1000, [[67, 0.62]])).onsets, []);
  assert.deepEqual(
    tracker.update(frame(1012, [[67, 0.85]])).onsets.map((event) => event.midi),
    [67]
  );
});

test('a held key dipping under the gate does not re-attack', () => {
  // The detector keeps the key on (above its 0.36 off threshold); the app's
  // stricter 0.70 gate must not turn that into a phantom attack.
  const tracker = new NoteEventTracker({ acceptProb: 0.7 });
  tracker.update(frame(1000, [[60, 0.9]]));
  tracker.update(frame(1180, [[60, 0.62]]));

  const later = tracker.update(frame(1360, [[60, 0.66]]));
  assert.deepEqual(later.onsets, []);
  assert.deepEqual(later.releases, []);
  assert.deepEqual(later.activeMidis, [60]);
});

test('a one-frame dropout on a held key is a re-attack, not a release', () => {
  const tracker = new NoteEventTracker({
    releaseFrames: 3,
    reattackMinGapMs: 160,
  });
  tracker.update(frame(1000, [[60, 0.9]]));
  tracker.update(frame(1200, []));

  const back = tracker.update(frame(1212, [[60, 0.88]]));
  assert.deepEqual(back.releases, []);
  assert.deepEqual(back.onsets.map((event) => event.midi), [60]);
});

test('a key that never decays is force-released at maxHoldMs', () => {
  const tracker = new NoteEventTracker({ maxHoldMs: 3000 });
  tracker.update(frame(1000, [[72, 0.95]]));

  const stillHeld = tracker.update(frame(2000, [[72, 0.95]]));
  assert.deepEqual(stillHeld.releases, []);

  const safetyRelease = tracker.update(frame(4100, [[72, 0.95]]));
  assert.deepEqual(safetyRelease.releases.map((event) => event.midi), [72]);
});

test('flush releases every sounding key exactly once', () => {
  const tracker = new NoteEventTracker();
  tracker.update(frame(1000, [[60, 0.9], [64, 0.9]]));

  const released = tracker.flush(1100);
  assert.deepEqual(
    released.map((event) => event.midi).sort((a, b) => a - b),
    [60, 64]
  );
  assert.deepEqual(tracker.getActiveMidis(), []);
  assert.deepEqual(tracker.flush(1200), []);
});
