import assert from 'node:assert/strict';
import test from 'node:test';
import {
  NoteEventTracker,
  sensitivityToAcceptProb,
  type KeyFrame,
} from './noteEventTracker';

const frame = (
  atMs: number,
  notes: Array<[number, number]>,
  accept?: (midi: number) => boolean
): KeyFrame => ({
  atMs,
  notes: notes.map(([midi, prob]) => ({ midi, prob })),
  accept,
});

test('sensitivity sits at 0.58 at 1× and spans 0.46 .. 0.72', () => {
  assert.ok(Math.abs(sensitivityToAcceptProb(1) - 0.58) < 1e-6);
  assert.ok(sensitivityToAcceptProb(0.5) > sensitivityToAcceptProb(1.5));
  assert.equal(sensitivityToAcceptProb(0.1), 0.72);
  assert.equal(sensitivityToAcceptProb(5), 0.46);
});

test('default confirmFrames=1 triggers immediately without double-filtering', () => {
  const tracker = new NoteEventTracker();
  const hit = tracker.update(frame(1000, [[60, 0.62]]));
  assert.deepEqual(hit.onsets.map((e) => e.midi), [60]);
  assert.deepEqual(hit.activeMidis, [60]);
});

test('a single isolated frame never sounds when confirmFrames=2 is requested', () => {
  const tracker = new NoteEventTracker({ confirmFrames: 2 });
  const ghost = tracker.update(frame(1000, [[66, 0.95]]));
  assert.deepEqual(ghost.onsets, []);
  assert.deepEqual(ghost.activeMidis, []);

  // The key is gone on the next frame: no note, no release.
  const after = tracker.update(frame(1012, []));
  assert.deepEqual(after.onsets, []);
  assert.deepEqual(after.releases, []);
});

test('a confirmed key sounds on the second frame with the first frame time', () => {
  const tracker = new NoteEventTracker({ confirmFrames: 2 });
  tracker.update(frame(1000, [[60, 0.9]]));
  const confirmed = tracker.update(frame(1012, [[60, 0.88]]));

  assert.equal(confirmed.onsets.length, 1);
  assert.equal(confirmed.onsets[0].midi, 60);
  assert.equal(confirmed.onsets[0].atMs, 1000);
  assert.deepEqual(confirmed.activeMidis, [60]);
});

test('a held key sounds once and stays active', () => {
  const tracker = new NoteEventTracker();
  const first = tracker.update(frame(1000, [[60, 0.9]]));
  assert.deepEqual(first.onsets.map((event) => event.midi), [60]);
  assert.deepEqual(first.releases, []);

  const second = tracker.update(frame(1024, [[60, 0.8]]));
  assert.deepEqual(second.onsets, []);
  assert.deepEqual(second.activeMidis, [60]);
});

test('a key is released only after the debounce frames', () => {
  const tracker = new NoteEventTracker({ releaseFrames: 2 });
  tracker.update(frame(1000, [[64, 0.9]]));

  const firstMiss = tracker.update(frame(1024, []));
  assert.deepEqual(firstMiss.releases, []);

  const release = tracker.update(frame(1036, []));
  assert.deepEqual(release.releases.map((event) => event.midi), [64]);
  assert.deepEqual(release.activeMidis, []);
});

test('keys below the acceptance probability are ignored', () => {
  const tracker = new NoteEventTracker({ acceptProb: 0.7, confirmFrames: 1 });
  assert.deepEqual(tracker.update(frame(1000, [[67, 0.62]])).onsets, []);
  assert.deepEqual(
    tracker.update(frame(1012, [[67, 0.85]])).onsets.map((event) => event.midi),
    [67]
  );
});

test('a soft attack reaching the gate during confirmation is accepted', () => {
  const tracker = new NoteEventTracker({ acceptProb: 0.75, confirmFrames: 2 });
  tracker.update(frame(1000, [[69, 0.6]]));
  const confirmed = tracker.update(frame(1012, [[69, 0.8]]));

  assert.deepEqual(confirmed.onsets.map((event) => event.midi), [69]);
  assert.equal(confirmed.onsets[0].atMs, 1000);
});

test('a candidate that never reaches the gate is dropped silently', () => {
  const tracker = new NoteEventTracker({ acceptProb: 0.75, confirmFrames: 2 });
  tracker.update(frame(1000, [[69, 0.6]]));
  const dropped = tracker.update(frame(1012, [[69, 0.65]]));

  assert.deepEqual(dropped.onsets, []);
  assert.deepEqual(dropped.releases, []);
  assert.deepEqual(dropped.activeMidis, []);
});

test('a held key dipping under the gate does not re-attack', () => {
  // The detector keeps the key on (above its 0.36 off threshold); the app's
  // stricter 0.70 gate must not turn that into a phantom attack.
  const tracker = new NoteEventTracker({ acceptProb: 0.7 });
  tracker.update(frame(1000, [[60, 0.9]]));
  tracker.update(frame(1012, [[60, 0.9]]));
  tracker.update(frame(1180, [[60, 0.62]]));

  const later = tracker.update(frame(1360, [[60, 0.66]]));
  assert.deepEqual(later.onsets, []);
  assert.deepEqual(later.releases, []);
  assert.deepEqual(later.activeMidis, [60]);
});

test('a one-frame dropout never duplicates a ringing key', () => {
  const tracker = new NoteEventTracker({ releaseFrames: 3 });
  tracker.update(frame(1000, [[60, 0.9]]));
  tracker.update(frame(1012, [[60, 0.9]]));
  tracker.update(frame(1200, []));

  const back = tracker.update(frame(1212, [[60, 0.88]]));
  assert.deepEqual(back.releases, []);
  assert.deepEqual(back.onsets, []);
  assert.deepEqual(back.activeMidis, [60]);
});

test('physical evidence can veto a new key', () => {
  const tracker = new NoteEventTracker({ confirmFrames: 2 });
  const accept = (midi: number) => midi === 60;

  tracker.update(frame(1000, [[60, 0.9], [76, 0.9]], accept));
  const confirmed = tracker.update(frame(1012, [[60, 0.9], [76, 0.9]], accept));

  assert.deepEqual(confirmed.onsets.map((event) => event.midi), [60]);
  assert.deepEqual(confirmed.activeMidis, [60]);
});

test('evidence is not re-checked on a held key', () => {
  const tracker = new NoteEventTracker({ confirmFrames: 2 });
  let allowed = true;
  const accept = () => allowed;

  tracker.update(frame(1000, [[64, 0.9]], accept));
  tracker.update(frame(1012, [[64, 0.9]], accept));
  allowed = false;

  const held = tracker.update(frame(1024, [[64, 0.9]], accept));
  assert.deepEqual(held.onsets, []);
  assert.deepEqual(held.releases, []);
  assert.deepEqual(held.activeMidis, [64]);
});

test('a key that never decays is force-released at maxHoldMs', () => {
  const tracker = new NoteEventTracker({ maxHoldMs: 3000 });
  tracker.update(frame(1000, [[72, 0.95]]));
  tracker.update(frame(1012, [[72, 0.95]]));

  const stillHeld = tracker.update(frame(2000, [[72, 0.95]]));
  assert.deepEqual(stillHeld.releases, []);

  const safetyRelease = tracker.update(frame(4100, [[72, 0.95]]));
  assert.deepEqual(safetyRelease.releases.map((event) => event.midi), [72]);
});

test('flush releases every sounding key exactly once', () => {
  const tracker = new NoteEventTracker();
  tracker.update(frame(1000, [[60, 0.9], [64, 0.9]]));
  tracker.update(frame(1012, [[60, 0.9], [64, 0.9]]));

  const released = tracker.flush(1100);
  assert.deepEqual(
    released.map((event) => event.midi).sort((a, b) => a - b),
    [60, 64]
  );
  assert.deepEqual(tracker.getActiveMidis(), []);
  assert.deepEqual(tracker.flush(1200), []);
});

test('a note re-heard right after its release is not duplicated', () => {
  const tracker = new NoteEventTracker({ releaseFrames: 1, releaseCooldownMs: 100 });
  tracker.update(frame(1000, [[60, 0.9]]));
  tracker.update(frame(1100, []));

  // A damper thump / knock re-triggers the same pitch 60 ms later.
  const ghost1 = tracker.update(frame(1160, [[60, 0.85]]));
  const ghost2 = tracker.update(frame(1172, [[60, 0.85]]));
  assert.deepEqual(ghost1.onsets, []);
  assert.deepEqual(ghost2.onsets, []);
  assert.deepEqual(ghost2.activeMidis, []);

  // The model drops the key; a deliberate strike well after the cooldown works.
  tracker.update(frame(1200, []));
  const real = tracker.update(frame(1400, [[60, 0.9]]));
  assert.deepEqual(real.onsets.map((event) => event.midi), [60]);
});
