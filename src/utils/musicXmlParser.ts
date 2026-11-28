import JSZip from 'jszip';
import type { Hand, NoteEvent, Piece } from '../types/music';
import { recomputePieceMeasures } from './practiceEngine';

interface XmlNode {
  tag: string;
  attrs: Record<string, string>;
  text: string;
  children: XmlNode[];
}

/**
 * Lightweight zero-dependency XML tree parser so MusicXML parsing works identically
 * in both browser runtime and Node unit tests.
 */
export function parseXmlTree(xml: string): XmlNode {
  const cleaned = xml
    .replace(/<\?[\s\S]*?\?>/g, '')
    .replace(/<!DOCTYPE[\s\S]*?>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '');

  const root: XmlNode = { tag: '__root__', attrs: {}, text: '', children: [] };
  const stack: XmlNode[] = [root];

  const tokenRegex = /<(\/?)([a-zA-Z0-9_:-]+)([^>]*?)(\/?)>|([^<]+)/g;
  let match: RegExpExecArray | null;

  while ((match = tokenRegex.exec(cleaned)) !== null) {
    if (match[5] !== undefined) {
      const txt = match[5].trim();
      if (txt && stack.length > 0) {
        stack[stack.length - 1].text += (stack[stack.length - 1].text ? ' ' : '') + txt;
      }
      continue;
    }

    const isClosing = match[1] === '/';
    const tag = match[2];
    const attrStr = match[3] || '';
    const isSelfClosing = match[4] === '/';

    if (isClosing) {
      while (stack.length > 1 && stack[stack.length - 1].tag !== tag) {
        stack.pop();
      }
      if (stack.length > 1) stack.pop();
    } else {
      const attrs: Record<string, string> = {};
      const attrRegex = /([a-zA-Z0-9_:-]+)\s*=\s*["']([^"']*)["']/g;
      let am: RegExpExecArray | null;
      while ((am = attrRegex.exec(attrStr)) !== null) {
        attrs[am[1]] = am[2];
      }
      const node: XmlNode = { tag, attrs, text: '', children: [] };
      stack[stack.length - 1].children.push(node);
      if (!isSelfClosing) {
        stack.push(node);
      }
    }
  }

  return root.children[0] ?? root;
}

function findChild(node: XmlNode | undefined, tag: string): XmlNode | undefined {
  return node?.children.find((c) => c.tag === tag);
}

function findChildren(node: XmlNode | undefined, tag: string): XmlNode[] {
  return node?.children.filter((c) => c.tag === tag) ?? [];
}

const STEP_TO_SEMITONE: Record<string, number> = {
  C: 0,
  D: 2,
  E: 4,
  F: 5,
  G: 7,
  A: 9,
  B: 11,
};

export function parseMusicXmlString(
  xmlContent: string,
  titleFallback = 'Partition MusicXML',
  splitPoint = 60
): Piece {
  const doc = parseXmlTree(xmlContent);

  const workTitle =
    findChild(findChild(doc, 'work'), 'work-title')?.text ||
    findChild(doc, 'movement-title')?.text ||
    titleFallback.replace(/\.(musicxml|xml|mxl)$/i, '');

  const identification = findChild(doc, 'identification');
  const composerNode = findChildren(identification, 'creator').find(
    (c) => !c.attrs.type || c.attrs.type === 'composer'
  );
  const composer = composerNode?.text || 'Import MusicXML';

  const parts = findChildren(doc, 'part');
  let bpm = 100;
  let timeSignature: [number, number] = [4, 4];
  const notes: NoteEvent[] = [];
  let hasFingerings = false;

  // Map tied notes per pitch+staff so ties extend duration cleanly
  const openTies = new Map<string, NoteEvent>();

  parts.forEach((part, partIndex) => {
    const measures = findChildren(part, 'measure');
    let divisions = 1;
    let currentTimeSec = 0;

    for (const measureNode of measures) {
      const measureNum = Number(measureNode.attrs.number) || 1;
      const attributes = findChild(measureNode, 'attributes');
      if (attributes) {
        const divNode = findChild(attributes, 'divisions');
        if (divNode && Number(divNode.text) > 0) {
          divisions = Number(divNode.text);
        }
        const timeNode = findChild(attributes, 'time');
        if (timeNode) {
          const beats = Number(findChild(timeNode, 'beats')?.text);
          const beatType = Number(findChild(timeNode, 'beat-type')?.text);
          if (beats > 0 && beatType > 0) {
            timeSignature = [beats, beatType];
          }
        }
      }

      // Check measure-level tempo
      for (const child of measureNode.children) {
        if (child.tag === 'direction') {
          const sound = findChild(child, 'sound');
          if (sound?.attrs.tempo && Number(sound.attrs.tempo) > 0) {
            bpm = Math.round(Number(sound.attrs.tempo));
          }
          const dirType = findChild(child, 'direction-type');
          const metro = findChild(dirType, 'metronome');
          const perMin = findChild(metro, 'per-minute');
          if (perMin && Number(perMin.text) > 0) {
            bpm = Math.round(Number(perMin.text));
          }
        } else if (child.tag === 'sound' && child.attrs.tempo && Number(child.attrs.tempo) > 0) {
          bpm = Math.round(Number(child.attrs.tempo));
        }
      }

      const secPerDivision = 60 / Math.max(20, bpm) / Math.max(1, divisions);
      let cursorSec = currentTimeSec;
      let lastNoteStartSec = currentTimeSec;
      let maxMeasureEndSec = currentTimeSec;

      for (const child of measureNode.children) {
        if (child.tag === 'backup') {
          const dur = Number(findChild(child, 'duration')?.text) || 0;
          cursorSec = Math.max(currentTimeSec, cursorSec - dur * secPerDivision);
        } else if (child.tag === 'forward') {
          const dur = Number(findChild(child, 'duration')?.text) || 0;
          cursorSec += dur * secPerDivision;
          if (cursorSec > maxMeasureEndSec) maxMeasureEndSec = cursorSec;
        } else if (child.tag === 'note') {
          const isRest = Boolean(findChild(child, 'rest'));
          const isChord = Boolean(findChild(child, 'chord'));
          const isGrace = Boolean(findChild(child, 'grace'));
          const durDiv = Number(findChild(child, 'duration')?.text) || 0;
          const durSec = isGrace ? 0.12 : Math.max(0.05, durDiv * secPerDivision);

          const startSec = isChord ? lastNoteStartSec : cursorSec;
          if (!isChord && !isGrace) {
            lastNoteStartSec = startSec;
            cursorSec += durSec;
          }
          if (startSec + durSec > maxMeasureEndSec) {
            maxMeasureEndSec = startSec + durSec;
          }

          if (isRest) continue;

          const pitchNode = findChild(child, 'pitch');
          if (!pitchNode) continue;

          const step = (findChild(pitchNode, 'step')?.text || 'C').trim().toUpperCase();
          const alter = Number(findChild(pitchNode, 'alter')?.text || '0') || 0;
          const octave = Number(findChild(pitchNode, 'octave')?.text || '4');
          const semitone = STEP_TO_SEMITONE[step] ?? 0;
          const midi = (octave + 1) * 12 + semitone + alter;
          if (midi < 21 || midi > 108) continue;

          const staffNum = Number(findChild(child, 'staff')?.text || '0');
          let hand: Hand;
          if (staffNum === 1) hand = 'right';
          else if (staffNum >= 2) hand = 'left';
          else if (parts.length >= 2) hand = partIndex === 0 ? 'right' : 'left';
          else hand = midi >= splitPoint ? 'right' : 'left';

          // Strict fingering extraction: ONLY when <fingering> is explicitly present
          const notations = findChild(child, 'notations');
          const technical = findChild(notations, 'technical');
          const fingeringNode = findChild(technical, 'fingering');
          let fingering: number | undefined;
          if (fingeringNode) {
            const parsedFingering = Number(fingeringNode.text.trim());
            if (parsedFingering >= 1 && parsedFingering <= 5) {
              fingering = parsedFingering;
              hasFingerings = true;
            }
          }

          // Handle ties cleanly
          const tieNodes = findChildren(child, 'tie');
          const hasTieStop = tieNodes.some((t) => t.attrs.type === 'stop');
          const hasTieStart = tieNodes.some((t) => t.attrs.type === 'start');
          const tieKey = `${partIndex}-${hand}-${midi}`;

          if (hasTieStop && openTies.has(tieKey)) {
            const existing = openTies.get(tieKey)!;
            existing.duration += durSec;
            if (!hasTieStart) {
              openTies.delete(tieKey);
            }
            continue;
          }

          const noteEvent: NoteEvent = {
            id: `xml-${notes.length}-${midi}`,
            midi,
            time: startSec,
            duration: durSec,
            velocity: 88,
            hand,
            fingering,
            measure: measureNum,
          };

          notes.push(noteEvent);
          if (hasTieStart) {
            openTies.set(tieKey, noteEvent);
          }
        }
      }

      currentTimeSec = maxMeasureEndSec;
    }
  });

  const computed = recomputePieceMeasures(notes, bpm, timeSignature);
  const now = Date.now();

  return {
    id: `piece-${now}-${Math.random().toString(36).slice(2, 7)}`,
    title: workTitle,
    composer,
    sourceFormat: 'musicxml',
    createdAt: now,
    updatedAt: now,
    bpm,
    timeSignature,
    totalMeasures: computed.totalMeasures,
    duration: computed.duration,
    splitPoint,
    hasFingerings,
    notes: computed.notes,
  };
}

export async function parseMusicXmlOrMxlFile(
  buffer: ArrayBuffer,
  fileName: string,
  splitPoint = 60
): Promise<Piece> {
  if (/\.mxl$/i.test(fileName)) {
    const zip = await JSZip.loadAsync(buffer);
    let scorePath: string | null = null;

    const containerFile = zip.file('META-INF/container.xml');
    if (containerFile) {
      const containerXml = await containerFile.async('string');
      const match = containerXml.match(/full-path\s*=\s*["']([^"']+)["']/i);
      if (match?.[1]) scorePath = match[1];
    }

    if (!scorePath) {
      const xmlCandidate = Object.keys(zip.files).find(
        (name) => /\.(musicxml|xml)$/i.test(name) && !name.startsWith('META-INF')
      );
      if (xmlCandidate) scorePath = xmlCandidate;
    }

    if (!scorePath || !zip.file(scorePath)) {
      throw new Error('Archive .mxl invalide : partition XML introuvable.');
    }

    const xmlText = await zip.file(scorePath)!.async('string');
    return parseMusicXmlString(xmlText, fileName, splitPoint);
  }

  const xmlText = new TextDecoder().decode(buffer);
  return parseMusicXmlString(xmlText, fileName, splitPoint);
}
