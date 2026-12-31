import { test } from 'vitest';
import assert from 'node:assert/strict';
import {
  compareKpis,
  computeSessionKpis,
  downsampleLttb,
  downsampleMinMax,
  EMPTY_FILTERS,
  filterReports,
  framesToPoints,
  frametimeHistogram,
  percentileCurve,
  reportMarkerTimes,
} from './analysis';
import { looksLikeFrametimeCsv, parseFrametimeCsv } from './csvImport';
import {
  AttributionTag,
  DiagnosticReport,
  EventContextClass,
  MetricSeverity,
  TriggerReason,
  TriggerSource,
} from './types';

function makeReport(overrides: Partial<DiagnosticReport> = {}): DiagnosticReport {
  return {
    id: 1,
    schema_version: '1.6',
    tool_version: '0.3.0',
    timestamp_utc: '2026-12-31T10:00:00.000Z',
    trigger: {
      source: TriggerSource.DXGI_PRESENT_STUTTER,
      reason: TriggerReason.RELATIVE_SPIKE,
      duration_ms: 40,
      baseline_avg_ms: 16.7,
      target_pid: 1,
      target_tid: 1,
      cpu_core: 0,
      trigger_timestamp_ms: 1_700_000_000_000,
    },
    target_process: 'game.exe',
    window_pre_ms: 250,
    window_post_ms: 30,
    present_threshold_ms: 16.67,
    hardware_vblank_ms: 16.67,
    provider_tier: 'standard',
    redacted: false,
    severity: MetricSeverity.WARNING,
    diagnoses: [
      {
        rank: 1,
        hypothesis: 'gpu_stall',
        confidence: 0.8,
        summary: 'GPU stall',
        factors: { duration_severity: 0.8, core_affinity_match: 0.5, temporal_proximity: 0.5 },
        evidence: [],
      },
    ],
    attribution: AttributionTag.GAME_ENGINE,
    attribution_pid: 1,
    attribution_process: 'game.exe',
    frame_timeline: [],
    total_events: 0,
    dropped_events: 0,
    event_context: {
      classification: EventContextClass.GAMEPLAY,
      confidence: 0.9,
      policy_applied: false,
    },
    ...overrides,
  };
}

test('downsampling bounds points and preserves spikes', () => {
  const frames = Array.from({ length: 5000 }, (_, i) => (i === 2500 ? 120 : 16.7));
  const points = framesToPoints(frames);
  const mm = downsampleMinMax(points, 400);
  assert.ok(mm.length <= 400);
  assert.ok(
    mm.some((p) => p.d === 120),
    'min/max keeps the spike',
  );
  const lttb = downsampleLttb(points, 200);
  assert.equal(lttb.length, 200);
  assert.equal(lttb[0], points[0]);
  assert.equal(lttb[lttb.length - 1], points[points.length - 1]);
});

test('histogram and percentile curve summarize distribution', () => {
  const frames = [...Array(990).fill(10), ...Array(10).fill(50)];
  const hist = frametimeHistogram(frames, 10);
  assert.equal(
    hist.reduce((s, b) => s + b.count, 0),
    1000,
  );
  const curve = percentileCurve(frames);
  const p50 = curve.find((p) => p.percentile === 50)!;
  const p100 = curve.find((p) => p.percentile === 100)!;
  assert.equal(p50.frametimeMs, 10);
  assert.equal(p100.frametimeMs, 50);
  assert.ok(Math.abs(p50.fps - 100) < 0.01);
});

test('A/B delta picks the better side per metric direction', () => {
  const a = computeSessionKpis(Array(2000).fill(20), [makeReport()]);
  const b = computeSessionKpis(Array(2000).fill(10), []);
  const deltas = compareKpis(a, b);
  const fps = deltas.find((d) => d.label === 'Average FPS')!;
  assert.equal(fps.better, 'b');
  assert.ok(fps.delta > 0);
  const ft = deltas.find((d) => d.label === 'Average frametime')!;
  assert.equal(ft.better, 'b');
  assert.ok(ft.delta < 0);
  const events = deltas.find((d) => d.label === 'Stutter events')!;
  assert.equal(events.better, 'b');
  assert.equal(a.topCulprit, 'gpu_stall');
});

test('filters combine query, process, hypothesis and time range', () => {
  const r1 = makeReport({ id: 1 });
  const r2 = makeReport({
    id: 2,
    target_process: 'other.exe',
    trigger: { ...r1.trigger, trigger_timestamp_ms: r1.trigger.trigger_timestamp_ms + 180_000 },
    diagnoses: [{ ...r1.diagnoses[0], hypothesis: 'disk_io', summary: 'Disk wait' }],
  });
  assert.equal(filterReports([r1, r2], { ...EMPTY_FILTERS, query: 'disk' }).length, 1);
  assert.equal(filterReports([r1, r2], { ...EMPTY_FILTERS, process: 'game.exe' }).length, 1);
  assert.equal(filterReports([r1, r2], { ...EMPTY_FILTERS, hypothesis: 'gpu_stall' })[0].id, 1);
  assert.equal(filterReports([r1, r2], { ...EMPTY_FILTERS, fromMinute: 2 }).length, 1);
  assert.equal(filterReports([r1, r2], { ...EMPTY_FILTERS, toMinute: 1 }).length, 1);
});

test('CapFrameX CSV import builds frames and spike reports', () => {
  const rows = Array.from({ length: 200 }, (_, i) =>
    i === 100 ? '1.700,80.0,60' : `${(i * 0.0167).toFixed(3)},16.7,60`,
  );
  const csv = `TimeInSeconds,MsBetweenPresents,MsInPresentAPI\n${rows.join('\n')}`;
  assert.equal(looksLikeFrametimeCsv(csv), true);
  const result = parseFrametimeCsv(csv, 1);
  assert.equal(result.format, 'capframex');
  assert.equal(result.extractedFramesMs.length, 200);
  assert.equal(result.reports.length, 1);
  assert.equal(result.reports[0].trigger.duration_ms, 80);
  assert.ok(result.warnings.some((w) => w.includes('CapFrameX')));
});

test('PresentMon CSV import reads process and frametime; missing column errors', () => {
  const csv = [
    'Application,ProcessID,MsBetweenPresents,PresentMode',
    ...Array.from({ length: 50 }, () => 'game.exe,1234,8.33,Hardware Composed'),
    'game.exe,1234,66.6,Hardware Composed',
    'game.exe,1234,not-a-number,Hardware Composed',
  ].join('\n');
  const result = parseFrametimeCsv(csv, 1);
  assert.equal(result.format, 'presentmon');
  assert.equal(result.processName, 'game.exe');
  assert.equal(result.extractedFramesMs.length, 51);
  assert.equal(result.skippedLines, 1);
  assert.equal(result.reports[0].target_process, 'game.exe');
  assert.throws(() => parseFrametimeCsv('A,B\n1,2', 1), /frametime column/);
  assert.equal(looksLikeFrametimeCsv('{"trigger":{}}'), false);
});

test('report markers use cumulative timeline segments for sample/import sessions', () => {
  // Two reports 15 s apart on the wall clock, each with a 32-frame timeline:
  // markers must sit inside the ~0.5 s of extracted frames, not spread over
  // a 15 s axis (the v0.3 sample-trace screenshot bug).
  const timeline = (spikeAt: number) =>
    Array.from({ length: 32 }, (_, i) => ({
      frame_index: i,
      relative_index: i - 16,
      duration_ms: i === spikeAt ? 33.8 : 7.1,
      offset_from_trigger_ms: 0,
      is_trigger_frame: i === spikeAt,
      is_pacing_stall: i === spikeAt,
      is_relative_spike: i === spikeAt,
    }));
  const reports = [0, 15_000].map((offset, i) =>
    makeReport({
      id: i + 1,
      frame_timeline: timeline(16),
      trigger: {
        ...makeReport().trigger,
        trigger_timestamp_ms: 1_700_000_000_000 + offset,
      },
    }),
  );
  const frames = reports.flatMap((r) => r.frame_timeline.map((pt) => pt.duration_ms));
  const total = frames.reduce((a, b) => a + b, 0);
  const markers = reportMarkerTimes(frames, reports);
  assert.equal(markers.length, 2);
  assert.ok(markers[0].t > 0);
  assert.ok(markers[0].t < total / 2);
  assert.ok(markers[1].t > total / 2);
  assert.ok(markers[1].t <= total);
});

test('histogram axis spans the bulk of the distribution, not zero to max', () => {
  const frames = [
    ...Array.from({ length: 990 }, () => 7.1),
    ...Array.from({ length: 10 }, () => 33.8),
  ];
  const bins = frametimeHistogram(frames);
  assert.ok(bins[0].fromMs > 5);
  const peak = bins.reduce((a, b) => (b.count > a.count ? b : a));
  assert.ok(peak.count > 900);
});
