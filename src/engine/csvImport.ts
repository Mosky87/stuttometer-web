import { ImportedTraceResult, MAX_EXTRACTED_FRAMES, MAX_IMPORT_BYTES } from './simulator';
import {
  AttributionTag,
  DiagnosticReport,
  EventContextClass,
  MetricSeverity,
  REPORT_SCHEMA_VERSION,
  TOOL_VERSION,
  TriggerReason,
  TriggerSource,
} from './types';

export type CsvFormat = 'capframex' | 'presentmon' | 'generic-csv';

export interface CsvImportResult extends ImportedTraceResult {
  format: CsvFormat;
  processName: string;
}

const FRAME_COLUMNS = [
  'msbetweenpresents',
  'frametime',
  'frame time',
  'msbetweenpresent',
  'msbetweenpresents-ms',
  'frametime-ms',
  'mspresent',
  'frame_time',
  'frametimems',
];
const PROCESS_COLUMNS = ['application', 'processname', 'process', 'appname', 'applicationname'];
const TIME_COLUMNS = ['timeinseconds', 'timestamp', 'time', 'timesec', 'elapsedtime'];

function splitCsvLine(line: string, delimiter: string): string[] {
  const cells: string[] = [];
  let current = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') {
        current += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else current += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === delimiter) {
      cells.push(current.trim());
      current = '';
    } else current += ch;
  }
  cells.push(current.trim());
  return cells;
}

function normalizeHeader(h: string): string {
  return h
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, '')
    .replace(/[[\]()]/g, '');
}

/** True when the text looks like a frametime CSV rather than JSON/JSONL. */
export function looksLikeFrametimeCsv(text: string): boolean {
  const firstLine =
    text
      .slice(0, 4096)
      .split(/\r?\n/)
      .find((l) => l.trim().length > 0) ?? '';
  if (firstLine.trimStart().startsWith('{') || firstLine.trimStart().startsWith('[')) return false;
  const headers = firstLine.split(/[,;\t]/).map(normalizeHeader);
  return headers.some((h) => FRAME_COLUMNS.map(normalizeHeader).includes(h));
}

export function parseFrametimeCsv(rawText: string, startingId: number): CsvImportResult {
  if (rawText.length > MAX_IMPORT_BYTES) {
    throw new Error('CSV file is too large (maximum 50 MB).');
  }
  const lines = rawText.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length < 2) throw new Error('CSV file has no data rows.');
  const delimiter = [';', '\t', ','].sort(
    (a, b) => lines[0].split(b).length - lines[0].split(a).length,
  )[0];
  const headers = splitCsvLine(lines[0], delimiter).map(normalizeHeader);
  const frameIdx = headers.findIndex((h) => FRAME_COLUMNS.map(normalizeHeader).includes(h));
  if (frameIdx === -1) {
    throw new Error(
      'CSV is missing a frametime column (expected MsBetweenPresents, FrameTime, or similar).',
    );
  }
  const processIdx = headers.findIndex((h) => PROCESS_COLUMNS.map(normalizeHeader).includes(h));
  const timeIdx = headers.findIndex((h) => TIME_COLUMNS.map(normalizeHeader).includes(h));
  const format: CsvFormat = headers.includes('msbetweenpresents')
    ? headers.some((h) => h.includes('presentmode') || h.includes('cpuwait') || h === 'dropped')
      ? 'presentmon'
      : 'capframex'
    : headers.some((h) => h === 'application')
      ? 'presentmon'
      : 'generic-csv';

  const warnings: string[] = [];
  const frames: number[] = [];
  const timestamps: number[] = [];
  let processName = '';
  let skipped = 0;
  // CapFrameX in some locales writes decimal commas with ';' delimiter.
  const parseNum = (raw: string) => Number(delimiter === ';' ? raw.replace(',', '.') : raw);

  for (let i = 1; i < lines.length; i++) {
    const cells = splitCsvLine(lines[i], delimiter);
    const d = parseNum(cells[frameIdx] ?? '');
    if (!Number.isFinite(d) || d <= 0 || d >= 60_000) {
      skipped += 1;
      continue;
    }
    frames.push(d);
    if (timeIdx >= 0) {
      const t = parseNum(cells[timeIdx] ?? '');
      timestamps.push(Number.isFinite(t) ? t * (t < 100_000 ? 1000 : 1) : NaN);
    }
    if (!processName && processIdx >= 0 && cells[processIdx]) {
      processName = cells[processIdx].slice(0, 256);
    }
  }
  if (frames.length === 0) {
    throw new Error('CSV frametime column contains no valid positive values.');
  }
  if (skipped > 0) warnings.push(`${skipped} CSV rows without a valid frametime were skipped.`);
  const formatLabel =
    format === 'capframex' ? 'CapFrameX' : format === 'presentmon' ? 'PresentMon' : 'Generic';
  warnings.push(
    `${formatLabel} CSV imported: frametimes only, no ETW diagnosis. Spike reports below are derived from frame durations.`,
  );
  if (frames.length > MAX_EXTRACTED_FRAMES) {
    warnings.push(
      `Session chart keeps all ${frames.length} frames; benchmark ring keeps the latest ${MAX_EXTRACTED_FRAMES}.`,
    );
  }

  const sorted = [...frames].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)] || 16.67;
  const spikeThreshold = Math.max(25, median * 2);
  const baseTs = Date.now() - frames.reduce((s, d) => s + d, 0);
  const reports: DiagnosticReport[] = [];
  let cumulative = 0;
  let totalSpikes = 0;
  for (let i = 0; i < frames.length; i++) {
    cumulative += frames[i];
    if (frames[i] < spikeThreshold) continue;
    totalSpikes += 1;
    if (reports.length >= 500) continue;
    const ts =
      timeIdx >= 0 && Number.isFinite(timestamps[i]) && timestamps[i] > 1_000_000_000_000
        ? timestamps[i]
        : baseTs + cumulative;
    const severity =
      frames[i] >= Math.max(50, median * 4) ? MetricSeverity.DANGER : MetricSeverity.WARNING;
    const window = frames.slice(Math.max(0, i - 30), Math.min(frames.length, i + 31));
    reports.push({
      id: startingId + reports.length,
      source_kind: 'imported',
      schema_version: REPORT_SCHEMA_VERSION,
      tool_version: TOOL_VERSION,
      timestamp_utc: new Date(ts).toISOString(),
      trigger: {
        source: TriggerSource.DXGI_PRESENT_STUTTER,
        reason: TriggerReason.RELATIVE_SPIKE,
        duration_ms: frames[i],
        baseline_avg_ms: median,
        target_pid: 0,
        target_tid: 0,
        cpu_core: 0,
        trigger_timestamp_ms: ts,
      },
      target_process: processName || `${formatLabel} capture`,
      window_pre_ms: 250,
      window_post_ms: 30,
      present_threshold_ms: spikeThreshold,
      hardware_vblank_ms: median,
      provider_tier: 'minimal',
      redacted: false,
      severity,
      diagnoses: [
        {
          rank: 1,
          hypothesis: 'unattributed',
          confidence: 0.3,
          summary: `${formatLabel} CSV frame spike (${frames[i].toFixed(1)} ms vs ${median.toFixed(1)} ms median); no ETW evidence in source file.`,
          factors: { duration_severity: 0.6, core_affinity_match: 0, temporal_proximity: 0 },
          evidence: [],
        },
      ],
      attribution: AttributionTag.UNKNOWN,
      attribution_pid: 0,
      attribution_process: processName,
      frame_timeline: window.map((d, j) => ({
        frame_index: Math.max(0, i - 30) + j,
        relative_index: Math.max(0, i - 30) + j - i,
        duration_ms: d,
        offset_from_trigger_ms: 0,
        is_trigger_frame: Math.max(0, i - 30) + j === i,
        is_pacing_stall: d >= spikeThreshold,
        is_relative_spike: d >= spikeThreshold,
      })),
      total_events: 0,
      dropped_events: 0,
      event_context: {
        classification: EventContextClass.GAMEPLAY,
        confidence: 0.5,
        policy_applied: false,
      },
    });
  }
  if (totalSpikes > reports.length) {
    warnings.push(
      `Only the first ${reports.length} of ${totalSpikes} CSV spike reports were created (session cap).`,
    );
  }

  return {
    reports,
    extractedFramesMs: frames,
    durationMs: frames.reduce((s, d) => s + d, 0),
    warnings,
    skippedLines: skipped,
    totalReportsFound: totalSpikes,
    format,
    processName: processName || `${formatLabel} capture`,
  };
}
