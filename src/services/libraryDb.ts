import {
  DEFAULT_PRACTICE_SETTINGS,
  type Piece,
  type PracticeSettings,
  type SessionRecord,
} from '../types/music';
import { STARTER_PIECES } from '../utils/starterPieces';

const DB_NAME = 'midee-piano-db';
const DB_VERSION = 1;
const STORE_PIECES = 'pieces';
const STORE_SESSIONS = 'sessions';
const SETTINGS_KEY = 'midee-piano-settings-v1';

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB indisponible'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_PIECES)) {
        db.createObjectStore(STORE_PIECES, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_SESSIONS)) {
        const sStore = db.createObjectStore(STORE_SESSIONS, { keyPath: 'id' });
        sStore.createIndex('pieceId', 'pieceId', { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function loadAllPieces(): Promise<Piece[]> {
  try {
    const db = await openDb();
    const existing = await new Promise<Piece[]>((resolve, reject) => {
      const tx = db.transaction(STORE_PIECES, 'readonly');
      const req = tx.objectStore(STORE_PIECES).getAll();
      req.onsuccess = () => resolve(req.result as Piece[]);
      req.onerror = () => reject(req.error);
    });

    if (existing.length === 0) {
      for (const piece of STARTER_PIECES) {
        await savePiece(piece);
      }
      return [...STARTER_PIECES];
    }

    return existing.sort((a, b) => b.updatedAt - a.updatedAt);
  } catch {
    return [...STARTER_PIECES];
  }
}

export async function savePiece(piece: Piece): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_PIECES, 'readwrite');
      tx.objectStore(STORE_PIECES).put(piece);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // Graceful no-op in restricted environments
  }
}

export async function deletePieceFromDb(pieceId: string): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_PIECES, 'readwrite');
      tx.objectStore(STORE_PIECES).delete(pieceId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // Graceful no-op
  }
}

export async function saveSessionRecord(record: SessionRecord): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_SESSIONS, 'readwrite');
      tx.objectStore(STORE_SESSIONS).put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // Graceful no-op
  }
}

export async function loadSessionsForPiece(pieceId: string): Promise<SessionRecord[]> {
  try {
    const db = await openDb();
    const records = await new Promise<SessionRecord[]>((resolve, reject) => {
      const tx = db.transaction(STORE_SESSIONS, 'readonly');
      const idx = tx.objectStore(STORE_SESSIONS).index('pieceId');
      const req = idx.getAll(pieceId);
      req.onsuccess = () => resolve(req.result as SessionRecord[]);
      req.onerror = () => reject(req.error);
    });
    return records.sort((a, b) => a.date - b.date);
  } catch {
    return [];
  }
}

export function loadPracticeSettings(): PracticeSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_PRACTICE_SETTINGS };
    return { ...DEFAULT_PRACTICE_SETTINGS, ...JSON.parse(raw) };
  } catch {
    return { ...DEFAULT_PRACTICE_SETTINGS };
  }
}

export function savePracticeSettings(settings: PracticeSettings): void {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // Ignore storage quota errors
  }
}
