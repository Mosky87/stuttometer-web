import { DiagnosticReport, MetricSeverity } from './types';

export interface FramePoint {
  /** Cumulative session time at frame end, ms. */
  t: number;
  /** Frame duration, ms. */
  d: number;
  index: number;
}

export function framesToPoints(frames: readonly number[]): FramePoint[] {
  const points: FramePoint[] = [];
  let t = 0;
  for (let i = 0; i < frames.length; i++) {
    const d = frames[i];
    if (!Number.isFinite(d) || d <= 0) continue;
    t += d;
    points.push({ t, d, index: i });
  }
  return points;
}

/**
 * Min/max bucket downsampling: preserves spikes (the whole point of a
 * frametime chart) while bounding the number of drawn points.
 */
export function downsampleMinMax(points: readonly FramePoint[], maxPoints: number): FramePoint[] {
  if (maxPoints < 4 || points.length <= maxPoints) return [...points];
  const buckets = Math.max(1, Math.floor(maxPoints / 2));
  const bucketSize = points.length / buckets;
  const out: FramePoint[] = [];
  for (let b = 0; b < buckets; b++) {
    const start = Math.floor(b * bucketSize);
    const end = Math.min(points.length, Math.floor((b + 1) * bucketSize));
    if (end <= start) continue;
    let min = points[start];
    let max = points[start];
    for (let i = start + 1; i < end; i++) {
      if (points[i].d < min.d) min = points[i];
      if (points[i].d > max.d) max = points[i];
    }
    if (min === max) out.push(min);
    else if (min.t < max.t) out.push(min, max);
    else out.push(max, min);
  }
  return out;
}

/** Largest-Triangle-Three-Buckets downsampling (shape-preserving). */
export function downsampleLttb(points: readonly FramePoint[], maxPoints: number): FramePoint[] {
  if (maxPoints < 3 || points.length <= maxPoints) return [...points];
  const sampled: FramePoint[] = [points[0]];
  const bucketSize = (points.length - 2) / (maxPoints - 2);
  let a = points[0];
  for (let i = 0; i < maxPoints - 2; i++) {
    const rangeStart = Math.floor((i + 1) * bucketSize) + 1;
    const rangeEnd = Math.min(points.length, Math.floor((i + 2) * bucketSize) + 1);
    let avgT = 0;
    let avgD = 0;
    const rangeLen = Math.max(1, rangeEnd - rangeStart);
    for (let j = rangeStart; j < rangeEnd; j++) {
      avgT += points[j].t;
      avgD += points[j].d;
    }
    avgT /= rangeLen;
    avgD /= rangeLen;
    const bucketStart = Math.floor(i * bucketSize) + 1;
    const bucketEnd = Math.min(points.length - 1, Math.floor((i + 1) * bucketSize) + 1);
    let best = points[bucketStart];
    let bestArea = -1;
    for (let j = bucketStart; j < bucketEnd; j++) {
      const area =
        Math.abs((a.t - avgT) * (points[j].d - a.d) - (a.t - points[j].t) * (avgD - a.d)) / 2;
      if (area > bestArea) {
        bestArea = area;
        best = points[j];
      }
    }
    sampled.push(best);
    a = best;
  }
  sampled.push(points[points.length - 1]);
  return sampled;
}

export interface HistogramBin {
  fromMs: number;
  toMs: number;
  count: number;
}

export function frametimeHistogram(frames: readonly number[], binCount = 24): HistogramBin[] {
  const valid = frames.filter((d) => Number.isFinite(d) && d > 0 && d < 2000);
  if (valid.length === 0) return [];
  const sorted = [...valid].sort((a, b) => a - b);
  // Span the bulk of the distribution (p1..p99.5) instead of 0..max: with a
  // ~7 ms baseline and a few 33 ms stalls, a zero-based axis squashes every
  // normal frame into the first bins. Under/overflow lands in edge bins.
  const lo = sorted[Math.floor(sorted.length * 0.01)] ?? sorted[0];
  const hi = Math.max(
    sorted[Math.floor(sorted.length * 0.995)] ?? sorted[sorted.length - 1],
    lo + 0.1,
  );
  const from = Math.max(0, lo - (hi - lo) * 0.05);
  const width = (hi - from) / binCount;
  const bins: HistogramBin[] = Array.from({ length: binCount }, (_, i) => ({
    fromMs: from + i * width,
    toMs: from + (i + 1) * width,
    count: 0,
  }));
  for (const d of valid) {
    const idx = Math.max(0, Math.min(binCount - 1, Math.floor((d - from) / width)));
    bins[idx].count += 1;
  }
  return bins;
}

export interface ReportMarker {
  id: number;
  /** Position on the cumulative frame-time axis, ms. */
  t: number;
  severity: DiagnosticReport['severity'];
  duration: number;
}

/**
 * Place report markers on the cumulative frame axis.
 *
 * Imported/sample sessions build `frames` by concatenating each report's
 * frame_timeline, so when the timeline lengths account for (nearly) all
 * frames, the marker belongs at the trigger frame inside its own segment —
 * not spread across the wall-clock span between reports, which left the
 * chart mostly empty when reports were seconds apart but their timelines
 * only cover ~250 ms each. Live/demo and CSV sessions have continuous
 * frames instead, so fall back to mapping the report timestamp span onto
 * the frame duration.
 */
export function reportMarkerTimes(
  frames: readonly number[],
  reports: readonly DiagnosticReport[],
): ReportMarker[] {
  const totalMs = frames.reduce((sum, d) => (Number.isFinite(d) && d > 0 ? sum + d : sum), 0);
  if (!reports.length || totalMs <= 0) return [];
  const timelineFrames = reports.reduce((sum, r) => sum + r.frame_timeline.length, 0);
  const segmentMode =
    timelineFrames > 0 && Math.abs(timelineFrames - frames.length) <= reports.length;
  if (segmentMode) {
    let segmentStartMs = 0;
    return reports.map((r) => {
      let offsetMs = 0;
      let triggerOffsetMs: number | null = null;
      for (const pt of r.frame_timeline) {
        if (pt.is_trigger_frame && triggerOffsetMs === null) triggerOffsetMs = offsetMs;
        if (Number.isFinite(pt.duration_ms) && pt.duration_ms > 0) offsetMs += pt.duration_ms;
      }
      const marker: ReportMarker = {
        id: r.id,
        t: Math.min(totalMs, segmentStartMs + (triggerOffsetMs ?? offsetMs / 2)),
        severity: r.severity,
        duration: r.trigger.duration_ms,
      };
      segmentStartMs += offsetMs;
      return marker;
    });
  }
  const base = Math.min(...reports.map((r) => r.trigger.trigger_timestamp_ms));
  const span = Math.max(...reports.map((r) => r.trigger.trigger_timestamp_ms - base), 1);
  return reports.map((r) => ({
    id: r.id,
    t: ((r.trigger.trigger_timestamp_ms - base) / span) * totalMs,
    severity: r.severity,
    duration: r.trigger.duration_ms,
  }));
}

export interface PercentilePoint {
  percentile: number;
  frametimeMs: number;
  fps: number;
}

export function percentileCurve(frames: readonly number[]): PercentilePoint[] {
  const valid = frames.filter((d) => Number.isFinite(d) && d > 0 && d < 2000).sort((a, b) => a - b);
  if (valid.length === 0) return [];
  const pcts = [50, 75, 90, 95, 99, 99.5, 99.9, 100];
  return pcts.map((p) => {
    const idx = Math.min(valid.length - 1, Math.floor((p / 100) * valid.length));
    const ms = valid[idx];
    return { percentile: p, frametimeMs: ms, fps: ms > 0 ? 1000 / ms : 0 };
  });
}

export interface SessionKpis {
  frameCount: number;
  durationMs: number;
  avgFrametimeMs: number;
  avgFps: number;
  medianFrametimeMs: number;
  p99FrametimeMs: number;
  low1PctFps: number;
  p999FrametimeMs: number;
  low01PctFps: number;
  maxFrametimeMs: number;
  stutterCount: number;
  warningCount: number;
  dangerCount: number;
  netStallMs: number;
  topCulprit: string;
}

export function computeSessionKpis(
  frames: readonly number[],
  reports: readonly DiagnosticReport[],
): SessionKpis {
  const valid = frames.filter((d) => Number.isFinite(d) && d > 0 && d < 2000);
  const sorted = [...valid].sort((a, b) => a - b);
  const sum = valid.reduce((acc, d) => acc + d, 0);
  const avg = valid.length ? sum / valid.length : 0;
  const at = (p: number) =>
    sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] : 0;
  const p99 = valid.length >= 100 ? at(0.99) : 0;
  const p999 = valid.length >= 1000 ? at(0.999) : 0;
  const culpritCounts = new Map<string, number>();
  let netStallMs = 0;
  for (const r of reports) {
    netStallMs += Math.max(0, r.trigger.duration_ms - r.trigger.baseline_avg_ms);
    const hyp = r.diagnoses[0]?.hypothesis;
    if (hyp) culpritCounts.set(hyp, (culpritCounts.get(hyp) ?? 0) + 1);
  }
  const topCulprit = [...culpritCounts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? '—';
  return {
    frameCount: valid.length,
    durationMs: sum,
    avgFrametimeMs: avg,
    avgFps: avg > 0 ? 1000 / avg : 0,
    medianFrametimeMs: at(0.5),
    p99FrametimeMs: p99,
    low1PctFps: p99 > 0 ? 1000 / p99 : 0,
    p999FrametimeMs: p999,
    low01PctFps: p999 > 0 ? 1000 / p999 : 0,
    maxFrametimeMs: sorted.length ? sorted[sorted.length - 1] : 0,
    stutterCount: reports.length,
    warningCount: reports.filter((r) => r.severity === MetricSeverity.WARNING).length,
    dangerCount: reports.filter((r) => r.severity === MetricSeverity.DANGER).length,
    netStallMs,
    topCulprit,
  };
}

export interface KpiDelta {
  label: string;
  a: number;
  b: number;
  delta: number;
  deltaPct: number | null;
  unit: string;
  /** true when a lower value is better (frametime, stalls, counts). */
  lowerIsBetter: boolean;
  /** 'a' | 'b' | 'tie' — which side wins. */
  better: 'a' | 'b' | 'tie';
}

export function compareKpis(a: SessionKpis, b: SessionKpis): KpiDelta[] {
  const rows: Array<[string, number, number, string, boolean]> = [
    ['Average FPS', a.avgFps, b.avgFps, 'fps', false],
    ['Average frametime', a.avgFrametimeMs, b.avgFrametimeMs, 'ms', true],
    ['Median frametime', a.medianFrametimeMs, b.medianFrametimeMs, 'ms', true],
    ['1% low FPS', a.low1PctFps, b.low1PctFps, 'fps', false],
    ['0.1% low FPS', a.low01PctFps, b.low01PctFps, 'fps', false],
    ['p99 frametime', a.p99FrametimeMs, b.p99FrametimeMs, 'ms', true],
    ['Max frametime', a.maxFrametimeMs, b.maxFrametimeMs, 'ms', true],
    ['Stutter events', a.stutterCount, b.stutterCount, '', true],
    ['Severe stutters', a.dangerCount, b.dangerCount, '', true],
    ['Net stall', a.netStallMs, b.netStallMs, 'ms', true],
    ['Frames', a.frameCount, b.frameCount, '', false],
    ['Duration', a.durationMs / 1000, b.durationMs / 1000, 's', false],
  ];
  return rows.map(([label, av, bv, unit, lowerIsBetter]) => {
    const delta = bv - av;
    const tie = Math.abs(delta) < 1e-9;
    const better: KpiDelta['better'] = tie ? 'tie' : delta < 0 === lowerIsBetter ? 'b' : 'a';
    return {
      label,
      a: av,
      b: bv,
      delta,
      deltaPct: av !== 0 ? (delta / Math.abs(av)) * 100 : null,
      unit,
      lowerIsBetter,
      better,
    };
  });
}

export interface ReportFilters {
  query: string;
  process: string;
  hypothesis: string;
  attribution: string;
  /** Minutes since first report; null = unbounded. */
  fromMinute: number | null;
  toMinute: number | null;
}

export const EMPTY_FILTERS: ReportFilters = {
  query: '',
  process: '',
  hypothesis: '',
  attribution: '',
  fromMinute: null,
  toMinute: null,
};

export function filterReports(
  reports: readonly DiagnosticReport[],
  filters: ReportFilters,
): DiagnosticReport[] {
  const q = filters.query.trim().toLowerCase();
  const baseTs = reports.length
    ? Math.min(...reports.map((r) => r.trigger.trigger_timestamp_ms))
    : 0;
  return reports.filter((r) => {
    if (filters.process && r.target_process !== filters.process) return false;
    if (filters.attribution && r.attribution !== filters.attribution) return false;
    const hyp = r.diagnoses[0]?.hypothesis ?? '';
    if (filters.hypothesis && hyp !== filters.hypothesis) return false;
    const minute = (r.trigger.trigger_timestamp_ms - baseTs) / 60000;
    if (filters.fromMinute !== null && minute < filters.fromMinute) return false;
    if (filters.toMinute !== null && minute > filters.toMinute) return false;
    if (q) {
      const haystack = [
        r.target_process,
        r.attribution_process,
        r.attribution,
        hyp,
        r.diagnoses[0]?.summary ?? '',
        r.trigger.source,
        r.trigger.reason,
        String(r.id),
      ]
        .join(' ')
        .toLowerCase();
      if (!haystack.includes(q)) return false;
    }
    return true;
  });
}

export function distinctValues(values: readonly string[]): string[] {
  return [...new Set(values.filter(Boolean))].sort((a, b) => a.localeCompare(b));
}
