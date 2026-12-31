import { looksLikeFrametimeCsv, parseFrametimeCsv, CsvImportResult } from '../engine/csvImport';
import { ImportedTraceResult, parseImportedStuttometerTrace } from '../engine/simulator';

export type AnyImportResult = ImportedTraceResult &
  Partial<Pick<CsvImportResult, 'format' | 'processName'>>;

let worker: Worker | null = null;
let nextId = 1;
const pending = new Map<
  number,
  {
    resolve: (r: AnyImportResult) => void;
    reject: (e: Error) => void;
    onProgress?: (pct: number) => void;
  }
>();

function getWorker(): Worker | null {
  if (typeof Worker === 'undefined') return null;
  if (worker) return worker;
  try {
    worker = new Worker(new URL('../workers/importWorker.ts', import.meta.url), {
      type: 'module',
    });
    worker.onmessage = (event: MessageEvent) => {
      const msg = event.data as {
        id: number;
        type: string;
        pct?: number;
        result?: AnyImportResult;
        message?: string;
      };
      const entry = pending.get(msg.id);
      if (!entry) return;
      if (msg.type === 'progress') entry.onProgress?.(msg.pct ?? 0);
      else if (msg.type === 'result' && msg.result) {
        pending.delete(msg.id);
        entry.resolve(msg.result);
      } else if (msg.type === 'error') {
        pending.delete(msg.id);
        entry.reject(new Error(msg.message ?? 'Import parsing failed.'));
      }
    };
    worker.onerror = () => {
      // Fall back to main-thread parsing for every queued request.
      for (const [, entry] of pending) entry.reject(new Error('worker-unavailable'));
      pending.clear();
      worker?.terminate();
      worker = null;
    };
    return worker;
  } catch {
    return null;
  }
}

function parseOnMainThread(text: string, startingId: number): AnyImportResult {
  return looksLikeFrametimeCsv(text)
    ? parseFrametimeCsv(text, startingId)
    : parseImportedStuttometerTrace(text, startingId);
}

/**
 * Parses an import in a Web Worker when available, with a transparent
 * main-thread fallback (tests, older browsers, worker failure).
 */
export async function parseImport(
  text: string,
  startingId: number,
  onProgress?: (pct: number) => void,
): Promise<AnyImportResult> {
  const w = getWorker();
  if (!w) {
    onProgress?.(100);
    return parseOnMainThread(text, startingId);
  }
  const id = nextId++;
  try {
    return await new Promise<AnyImportResult>((resolve, reject) => {
      pending.set(id, { resolve, reject, onProgress });
      w.postMessage({ id, text, startingId });
    });
  } catch (err) {
    if (err instanceof Error && err.message === 'worker-unavailable') {
      onProgress?.(100);
      return parseOnMainThread(text, startingId);
    }
    throw err;
  }
}
