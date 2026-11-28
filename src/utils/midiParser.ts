import type { Hand, NoteEvent, Piece } from '../types/music';
import { recomputePieceMeasures } from './practiceEngine';

interface TempoEvent {
  tick: number;
  microsecondsPerQuarter: number;
}

interface RawMidiNote {
  trackIndex: number;
  trackName: string;
  channel: number;
  midi: number;
  startTick: number;
  endTick: number;
  velocity: number;
  fingering?: number;
}

function readUint32(data: Uint8Array, offset: number): number {
  return (
    ((data[offset] << 24) |
      (data[offset + 1] << 16) |
      (data[offset + 2] << 8) |
      data[offset + 3]) >>>
    0
  );
}

function readUint16(data: Uint8Array, offset: number): number {
  return (data[offset] << 8) | data[offset + 1];
}

function readVarLen(data: Uint8Array, offset: number): { value: number; nextOffset: number } {
  let value = 0;
  let pos = offset;
  while (pos < data.length) {
    const b = data[pos++];
    value = (value << 7) | (b & 0x7f);
    if ((b & 0x80) === 0) break;
  }
  return { value, nextOffset: pos };
}

function inferHandFromTrackName(name: string): Hand | null {
  const lower = name.toLowerCase();
  if (
    lower.includes('right') ||
    lower.includes('droite') ||
    lower.includes('treble') ||
    lower.includes('rh') ||
    lower.includes('md') ||
    lower.includes('melody') ||
    lower.includes('soprano')
  ) {
    return 'right';
  }
  if (
    lower.includes('left') ||
    lower.includes('gauche') ||
    lower.includes('bass') ||
    lower.includes('lh') ||
    lower.includes('mg') ||
    lower.includes('accomp')
  ) {
    return 'left';
  }
  return null;
}

function ticksToSeconds(tick: number, ppqn: number, tempoEvents: TempoEvent[]): number {
  let seconds = 0;
  let lastTick = 0;
  let currentUsPerQuarter = 500000; // 120 BPM default

  for (const ev of tempoEvents) {
    if (ev.tick >= tick) break;
    seconds += ((ev.tick - lastTick) / ppqn) * (currentUsPerQuarter / 1_000_000);
    lastTick = ev.tick;
    currentUsPerQuarter = ev.microsecondsPerQuarter;
  }

  seconds += ((tick - lastTick) / ppqn) * (currentUsPerQuarter / 1_000_000);
  return seconds;
}

export function parseMidiBuffer(
  buffer: ArrayBuffer | Uint8Array,
  titleFallback = 'Morceau MIDI',
  splitPoint = 60
): Piece {
  const data = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  if (data.length < 14) {
    throw new Error('Fichier MIDI invalide ou tronqué.');
  }

  const headerId = String.fromCharCode(data[0], data[1], data[2], data[3]);
  if (headerId !== 'MThd') {
    throw new Error('En-tête MIDI (MThd) manquant.');
  }

  const headerLength = readUint32(data, 4);
  const trackCount = readUint16(data, 10);
  const division = readUint16(data, 12);
  const ppqn = (division & 0x8000) === 0 ? Math.max(1, division) : 480;

  let offset = 8 + headerLength;
  const tempoEvents: TempoEvent[] = [];
  let timeSignature: [number, number] = [4, 4];
  let detectedTitle = '';
  const rawNotes: RawMidiNote[] = [];
  const trackAvgPitch = new Map<number, { sum: number; count: number; name: string }>();

  for (let t = 0; t < trackCount && offset + 8 <= data.length; t++) {
    const chunkId = String.fromCharCode(
      data[offset],
      data[offset + 1],
      data[offset + 2],
      data[offset + 3]
    );
    const chunkLen = readUint32(data, offset + 4);
    offset += 8;

    const trackEnd = Math.min(data.length, offset + chunkLen);
    if (chunkId !== 'MTrk') {
      offset = trackEnd;
      continue;
    }

    let pos = offset;
    let tick = 0;
    let runningStatus = 0;
    let trackName = '';
    const activeNotes = new Map<string, { startTick: number; velocity: number; channel: number }>();

    while (pos < trackEnd) {
      const delta = readVarLen(data, pos);
      tick += delta.value;
      pos = delta.nextOffset;
      if (pos >= trackEnd) break;

      let status = data[pos];
      if (status < 0x80) {
        status = runningStatus;
      } else {
        pos++;
        if (status < 0xf0) {
          runningStatus = status;
        }
      }

      if (status === 0xff) {
        // Meta event
        const metaType = data[pos++];
        const lenRes = readVarLen(data, pos);
        pos = lenRes.nextOffset;
        const metaEnd = Math.min(trackEnd, pos + lenRes.value);

        if (metaType === 0x03) {
          // Track name
          const txt = new TextDecoder().decode(data.slice(pos, metaEnd)).trim();
          if (txt) {
            trackName = txt;
            if (!detectedTitle && t === 0) detectedTitle = txt;
          }
        } else if (metaType === 0x51 && lenRes.value >= 3) {
          // Tempo
          const usPerQuarter =
            (data[pos] << 16) | (data[pos + 1] << 8) | data[pos + 2];
          if (usPerQuarter > 0) {
            tempoEvents.push({ tick, microsecondsPerQuarter: usPerQuarter });
          }
        } else if (metaType === 0x58 && lenRes.value >= 2) {
          // Time signature
          const num = data[pos];
          const denom = Math.pow(2, data[pos + 1]);
          if (num > 0 && denom > 0) {
            timeSignature = [num, denom];
          }
        }

        pos = metaEnd;
      } else if (status === 0xf0 || status === 0xf7) {
        const lenRes = readVarLen(data, pos);
        pos = Math.min(trackEnd, lenRes.nextOffset + lenRes.value);
      } else {
        const eventType = status & 0xf0;
        const channel = status & 0x0f;

        if (eventType === 0x90) {
          const note = data[pos++];
          const vel = data[pos++];
          const key = `${channel}-${note}`;
          if (vel > 0) {
            // Close prior hanging note on same channel+pitch if any
            const prev = activeNotes.get(key);
            if (prev) {
              rawNotes.push({
                trackIndex: t,
                trackName,
                channel,
                midi: note,
                startTick: prev.startTick,
                endTick: Math.max(prev.startTick + 1, tick),
                velocity: prev.velocity,
              });
            }
            activeNotes.set(key, { startTick: tick, velocity: vel, channel });
          } else {
            const prev = activeNotes.get(key);
            if (prev) {
              activeNotes.delete(key);
              rawNotes.push({
                trackIndex: t,
                trackName,
                channel,
                midi: note,
                startTick: prev.startTick,
                endTick: Math.max(prev.startTick + 1, tick),
                velocity: prev.velocity,
              });
            }
          }
        } else if (eventType === 0x80) {
          const note = data[pos++];
          pos++; // release velocity
          const key = `${channel}-${note}`;
          const prev = activeNotes.get(key);
          if (prev) {
            activeNotes.delete(key);
            rawNotes.push({
              trackIndex: t,
              trackName,
              channel,
              midi: note,
              startTick: prev.startTick,
              endTick: Math.max(prev.startTick + 1, tick),
              velocity: prev.velocity,
            });
          }
        } else if (eventType === 0xc0 || eventType === 0xd0) {
          pos += 1;
        } else {
          pos += 2;
        }
      }
    }

    // Flush unclosed notes
    for (const [key, prev] of activeNotes.entries()) {
      const midi = Number(key.split('-')[1]);
      rawNotes.push({
        trackIndex: t,
        trackName,
        channel: prev.channel,
        midi,
        startTick: prev.startTick,
        endTick: Math.max(prev.startTick + ppqn / 2, tick),
        velocity: prev.velocity,
      });
    }

    offset = trackEnd;
  }

  tempoEvents.sort((a, b) => a.tick - b.tick);
  const initialUsPerQuarter =
    tempoEvents.length > 0 ? tempoEvents[0].microsecondsPerQuarter : 500000;
  const bpm = Math.round(60_000_000 / initialUsPerQuarter);

  // Filter percussion channel 9 unless it's the only notes
  const nonPercussion = rawNotes.filter((n) => n.channel !== 9);
  const usableRaw = nonPercussion.length > 0 ? nonPercussion : rawNotes;

  for (const n of usableRaw) {
    const stat = trackAvgPitch.get(n.trackIndex) ?? { sum: 0, count: 0, name: n.trackName };
    stat.sum += n.midi;
    stat.count += 1;
    trackAvgPitch.set(n.trackIndex, stat);
  }

  const distinctNoteTracks = Array.from(trackAvgPitch.entries());
  const trackHandMap = new Map<number, Hand>();

  if (distinctNoteTracks.length >= 2) {
    // Check explicit track names first, otherwise compare average pitch of tracks
    let unnamedTracks: { trackIndex: number; avg: number }[] = [];
    for (const [idx, stat] of distinctNoteTracks) {
      const named = inferHandFromTrackName(stat.name);
      if (named) {
        trackHandMap.set(idx, named);
      } else {
        unnamedTracks.push({ trackIndex: idx, avg: stat.sum / Math.max(1, stat.count) });
      }
    }
    if (unnamedTracks.length >= 2) {
      unnamedTracks.sort((a, b) => b.avg - a.avg);
      trackHandMap.set(unnamedTracks[0].trackIndex, 'right');
      for (let i = 1; i < unnamedTracks.length; i++) {
        trackHandMap.set(unnamedTracks[i].trackIndex, 'left');
      }
    }
  }

  const notes: NoteEvent[] = usableRaw
    .filter((n) => n.midi >= 21 && n.midi <= 108)
    .map((n, index) => {
      const time = ticksToSeconds(n.startTick, ppqn, tempoEvents);
      const end = ticksToSeconds(n.endTick, ppqn, tempoEvents);
      const mappedHand =
        distinctNoteTracks.length >= 2
          ? trackHandMap.get(n.trackIndex) ?? (n.midi >= splitPoint ? 'right' : 'left')
          : n.midi >= splitPoint
            ? 'right'
            : 'left';

      return {
        id: `midi-${index}-${n.midi}`,
        midi: n.midi,
        time,
        duration: Math.max(0.08, end - time),
        velocity: n.velocity,
        hand: mappedHand,
        measure: 1,
      };
    });

  const computed = recomputePieceMeasures(notes, bpm, timeSignature);

  const now = Date.now();
  return {
    id: `piece-${now}-${Math.random().toString(36).slice(2, 7)}`,
    title: detectedTitle || titleFallback.replace(/\.(mid|midi)$/i, ''),
    composer: 'Import MIDI',
    sourceFormat: 'midi',
    createdAt: now,
    updatedAt: now,
    bpm,
    timeSignature,
    totalMeasures: computed.totalMeasures,
    duration: computed.duration,
    splitPoint,
    hasFingerings: false,
    notes: computed.notes,
  };
}
