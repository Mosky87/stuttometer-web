import { DiagnosticReport } from '../engine/types';

export interface PersistedSession {
  savedAt: number;
  origin: 'imported' | 'sample' | 'mixed';
  label: string;
  reports: DiagnosticReport[];
  frames: number[];
  elapsedMs: number;
}

const DB_NAME = 'stuttometer-web';
const STORE = 'sessions';
const KEY = 'current';
const MAX_PERSISTED_FRAMES = 100_000;

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore(STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB open failed'));
  });
}

async function withStore<T>(
  mode: IDBTransactionMode,
  fn: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const db = await openDb();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const req = fn(tx.objectStore(STORE));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed'));
      tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
    });
  } finally {
    db.close();
  }
}

export async function saveSession(session: PersistedSession): Promise<void> {
  const trimmed: PersistedSession = {
    ...session,
    frames: session.frames.slice(-MAX_PERSISTED_FRAMES),
  };
  await withStore('readwrite', (store) => store.put(trimmed, KEY));
}

export async function loadSession(): Promise<PersistedSession | null> {
  try {
    const value = await withStore<PersistedSession | undefined>('readonly', (store) =>
      store.get(KEY),
    );
    if (!value || !Array.isArray(value.reports) || !Array.isArray(value.frames)) return null;
    return value;
  } catch {
    return null;
  }
}

export async function clearSavedSession(): Promise<void> {
  try {
    await withStore('readwrite', (store) => store.delete(KEY));
  } catch {
    // Persistence is best-effort; clearing must never break the UI.
  }
}
