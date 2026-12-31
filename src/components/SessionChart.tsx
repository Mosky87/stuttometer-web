import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  computeSessionKpis,
  downsampleMinMax,
  framesToPoints,
  frametimeHistogram,
  percentileCurve,
  reportMarkerTimes,
} from '../engine/analysis';
import { DiagnosticReport, MetricSeverity } from '../engine/types';
import { exportChartPng, exportLabel } from '../utils/exportPng';

interface SessionChartProps {
  frames: readonly number[];
  reports: readonly DiagnosticReport[];
  selectedId: number | null;
  onSelectReport: (id: number) => void;
  /** Optional second series for A/B overlay (normalized to same duration). */
  overlayFrames?: readonly number[];
  overlayLabel?: string;
  title?: string;
  /** Filename kind for PNG export, e.g. 'session-chart' or 'compare-ab'. */
  exportKind?: string;
  redact?: boolean;
}

const W = 960;
const H = 220;
const PAD = { left: 44, right: 10, top: 10, bottom: 24 };

export const SessionChart: React.FC<SessionChartProps> = ({
  frames,
  reports,
  selectedId,
  onSelectReport,
  overlayFrames,
  overlayLabel,
  title = 'Session frametime',
  exportKind = 'session-chart',
  redact = false,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [view, setView] = useState<{ from: number; to: number } | null>(null);
  const dragRef = useRef<{ x: number; from: number; to: number } | null>(null);

  const points = useMemo(() => framesToPoints(frames), [frames]);
  const overlayPoints = useMemo(
    () => (overlayFrames ? framesToPoints(overlayFrames) : []),
    [overlayFrames],
  );
  const totalMs = points.length ? points[points.length - 1].t : 0;
  const kpis = useMemo(() => computeSessionKpis(frames, reports), [frames, reports]);
  const histogram = useMemo(() => frametimeHistogram(frames), [frames]);
  const percentiles = useMemo(() => percentileCurve(frames), [frames]);

  // A zoom window from a previous (longer) session must not survive into a
  // new one: replacing an 8 s demo with a 1.2 s sample left the frames
  // squeezed at the left edge of a stale 0.8-7.2 s view.
  const effectiveView = view && view.from < totalMs && view.to <= totalMs * 1.5 ? view : null;
  const from = effectiveView?.from ?? 0;
  const to = effectiveView?.to ?? Math.max(totalMs, 1);

  const markers = useMemo(() => reportMarkerTimes(frames, reports), [frames, reports]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = W * dpr;
    canvas.height = H * dpr;
    ctx.scale(dpr, dpr);
    ctx.fillStyle = '#111317';
    ctx.fillRect(0, 0, W, H);
    if (!points.length) {
      ctx.fillStyle = '#64748B';
      ctx.font = '12px Inter, sans-serif';
      ctx.fillText(
        'No frame data yet — start the demo, load the sample, or import a trace/CSV.',
        PAD.left,
        H / 2,
      );
      return;
    }
    const visible = points.filter((p) => p.t >= from && p.t <= to);
    const drawn = downsampleMinMax(visible, 1600);
    const maxD = Math.max(33.4, ...drawn.map((p) => Math.min(p.d, 200)));
    const x = (t: number) =>
      PAD.left + ((t - from) / Math.max(1, to - from)) * (W - PAD.left - PAD.right);
    const y = (d: number) => PAD.top + (1 - Math.min(d, maxD) / maxD) * (H - PAD.top - PAD.bottom);
    // Grid + threshold lines (60/30 fps)
    ctx.font = '10px JetBrains Mono, monospace';
    for (const ms of [8.33, 16.67, 33.33]) {
      if (ms > maxD) continue;
      ctx.strokeStyle = ms === 16.67 ? '#334155' : '#1E293B';
      ctx.beginPath();
      ctx.moveTo(PAD.left, y(ms));
      ctx.lineTo(W - PAD.right, y(ms));
      ctx.stroke();
      ctx.fillStyle = '#64748B';
      ctx.fillText(`${ms.toFixed(1)}`, 4, y(ms) + 3);
    }
    ctx.fillStyle = '#64748B';
    ctx.fillText(`${(from / 1000).toFixed(1)}s`, PAD.left, H - 6);
    const toLabel = `${(to / 1000).toFixed(1)}s`;
    ctx.fillText(toLabel, W - PAD.right - ctx.measureText(toLabel).width, H - 6);
    const drawSeries = (series: typeof drawn, color: string, scaleToTotal: number) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = 1;
      ctx.beginPath();
      series.forEach((p, i) => {
        const px = x(scaleToTotal > 0 ? (p.t / scaleToTotal) * totalMs : p.t);
        const py = y(p.d);
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.stroke();
    };
    if (overlayPoints.length) {
      const overlayTotal = overlayPoints[overlayPoints.length - 1].t;
      drawSeries(downsampleMinMax(overlayPoints, 1600), '#F59E0B', overlayTotal);
    }
    drawSeries(drawn, '#10B981', 0);
    // Stutter markers
    for (const m of markers) {
      if (m.t < from || m.t > to) continue;
      const px = x(m.t);
      ctx.fillStyle =
        m.id === selectedId
          ? '#FFFFFF'
          : m.severity === MetricSeverity.DANGER
            ? '#EF4444'
            : m.severity === MetricSeverity.WARNING
              ? '#F59E0B'
              : '#38BDF8';
      ctx.beginPath();
      ctx.arc(px, y(Math.min(m.duration, maxD)), m.id === selectedId ? 4 : 3, 0, Math.PI * 2);
      ctx.fill();
    }
  }, [points, overlayPoints, markers, from, to, totalMs, selectedId]);

  const handleWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    // Plain wheel scrolls the page; Ctrl/Cmd+wheel zooms the chart.
    if (!totalMs || !(e.ctrlKey || e.metaKey)) return;
    e.preventDefault();
    const rect = e.currentTarget.getBoundingClientRect();
    const ratio = (e.clientX - rect.left) / rect.width;
    const center = from + ratio * (to - from);
    const factor = e.deltaY > 0 ? 1.25 : 0.8;
    const span = Math.max(500, Math.min(totalMs, (to - from) * factor));
    const nextFrom = Math.max(0, Math.min(totalMs - span, center - ratio * span));
    setView(span >= totalMs ? null : { from: nextFrom, to: nextFrom + span });
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    dragRef.current = { x: e.clientX, from, to };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const drag = dragRef.current;
    if (!drag || effectiveView === null) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const dxMs = ((e.clientX - drag.x) / rect.width) * (drag.to - drag.from);
    const span = drag.to - drag.from;
    const nextFrom = Math.max(0, Math.min(totalMs - span, drag.from - dxMs));
    setView({ from: nextFrom, to: nextFrom + span });
  };
  const handleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!markers.length) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const ratio = ((e.clientX - rect.left) / rect.width) * W;
    const t = from + ((ratio - PAD.left) / (W - PAD.left - PAD.right)) * (to - from);
    let best: (typeof markers)[number] | null = null;
    let bestDist = Infinity;
    for (const m of markers) {
      const dist = Math.abs(m.t - t);
      if (dist < bestDist) {
        bestDist = dist;
        best = m;
      }
    }
    if (best && bestDist <= (to - from) * 0.02) onSelectReport(best.id);
  };

  const resetZoom = useCallback(() => setView(null), []);
  const maxBin = Math.max(1, ...histogram.map((b) => b.count));

  return (
    <section
      aria-label={title}
      className="border-b border-[#262D3C] bg-[#111317] px-4 py-3"
      data-testid="session-chart"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-xs font-semibold text-[#CBD5E1]">
          {title}
          {overlayLabel ? (
            <span className="ml-2 text-[#FCD34D]">overlay: {overlayLabel}</span>
          ) : null}
        </h2>
        <div className="flex items-center gap-3 text-[11px] text-[#94A3B8]">
          <span>
            avg {kpis.avgFps.toFixed(1)} fps · 1% low{' '}
            {kpis.low1PctFps ? kpis.low1PctFps.toFixed(1) : '—'} · max{' '}
            {kpis.maxFrametimeMs.toFixed(1)} ms · {kpis.frameCount.toLocaleString()} frames
          </span>
          <button
            type="button"
            disabled={!points.length}
            onClick={() =>
              void exportChartPng(canvasRef.current, exportKind, {
                title,
                subtitle: `avg ${kpis.avgFps.toFixed(1)} fps · 1% low ${kpis.low1PctFps ? kpis.low1PctFps.toFixed(1) : '—'} fps · max ${kpis.maxFrametimeMs.toFixed(1)} ms · ${kpis.frameCount.toLocaleString()} frames${overlayLabel ? ` · overlay: ${exportLabel(overlayLabel, redact)}` : ''}`,
                footer: `stuttometer-web (unofficial) · ${new Date().toISOString().slice(0, 10)} · exported locally, no data uploaded`,
              })
            }
            className="rounded border border-[#303A4E] bg-[#1C212C] px-2 py-1 font-semibold text-[#F1F5F9] disabled:opacity-40"
          >
            Export PNG
          </button>
          <button
            type="button"
            onClick={resetZoom}
            disabled={effectiveView === null}
            className="rounded border border-[#303A4E] bg-[#1C212C] px-2 py-1 font-semibold text-[#F1F5F9] disabled:opacity-40"
          >
            Reset zoom
          </button>
        </div>
      </div>
      <canvas
        ref={canvasRef}
        style={{ width: '100%', height: H }}
        role="img"
        aria-label={`${title}: ${kpis.frameCount} frames over ${(kpis.durationMs / 1000).toFixed(1)} seconds, average ${kpis.avgFps.toFixed(1)} fps, 1 percent low ${kpis.low1PctFps.toFixed(1)} fps, maximum frametime ${kpis.maxFrametimeMs.toFixed(1)} milliseconds, ${reports.length} stutter markers. Use Ctrl+mouse wheel to zoom, drag to pan, click a marker to select its report.`}
        onWheel={handleWheel}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={() => (dragRef.current = null)}
        onClick={handleClick}
        className="mt-2 cursor-crosshair rounded border border-[#262D3C]"
      />
      <div className="mt-2 grid gap-3 md:grid-cols-2">
        <div aria-label="Frametime distribution histogram">
          <div className="text-[11px] font-semibold text-[#94A3B8]">Frametime distribution</div>
          <div
            className="mt-1 flex h-14 items-end gap-px"
            role="img"
            aria-label={
              histogram.length
                ? `Histogram peak bin ${histogram.reduce((a, b) => (b.count > a.count ? b : a)).fromMs.toFixed(1)} to ${histogram.reduce((a, b) => (b.count > a.count ? b : a)).toMs.toFixed(1)} milliseconds`
                : 'No histogram data'
            }
          >
            {histogram.map((bin, i) => (
              <div
                key={i}
                title={`${bin.fromMs.toFixed(1)}–${bin.toMs.toFixed(1)} ms: ${bin.count} frames`}
                className="min-w-0 flex-1 bg-[#10B981]/70"
                style={{ height: `${Math.max(2, (bin.count / maxBin) * 100)}%` }}
              />
            ))}
          </div>
          {histogram.length > 0 && (
            <div className="mt-0.5 flex justify-between font-mono text-[10px] text-[#64748B]">
              <span>{histogram[0].fromMs.toFixed(1)} ms</span>
              <span>{histogram[histogram.length - 1].toMs.toFixed(1)} ms</span>
            </div>
          )}
        </div>
        <div aria-label="Percentile frametimes">
          <div className="text-[11px] font-semibold text-[#94A3B8]">Percentiles</div>
          <table className="mt-1 w-full text-[11px] text-[#CBD5E1]">
            <tbody>
              <tr>
                {percentiles.map((p) => (
                  <th key={p.percentile} className="px-1 text-left font-medium text-[#64748B]">
                    p{p.percentile}
                  </th>
                ))}
              </tr>
              <tr className="font-mono">
                {percentiles.map((p) => (
                  <td key={p.percentile} className="px-1">
                    {p.frametimeMs.toFixed(1)}ms
                  </td>
                ))}
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
};
