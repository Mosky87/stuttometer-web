import { looksLikeFrametimeCsv, parseFrametimeCsv } from '../engine/csvImport';
import { parseImportedStuttometerTrace } from '../engine/simulator';

export interface ImportWorkerRequest {
  id: number;
  text: string;
  startingId: number;
}

// Runs trace/CSV parsing off the main thread so large imports do not freeze
// the UI. Progress is reported as coarse stages (reading happens on the
// main thread via File.text()).
self.onmessage = (event: MessageEvent<ImportWorkerRequest>) => {
  const { id, text, startingId } = event.data;
  try {
    self.postMessage({ id, type: 'progress', stage: 'parsing', pct: 40 });
    const result = looksLikeFrametimeCsv(text)
      ? parseFrametimeCsv(text, startingId)
      : parseImportedStuttometerTrace(text, startingId);
    self.postMessage({ id, type: 'progress', stage: 'done', pct: 100 });
    self.postMessage({ id, type: 'result', result });
  } catch (err) {
    self.postMessage({
      id,
      type: 'error',
      message: err instanceof Error ? err.message : 'Import parsing failed.',
    });
  }
};
