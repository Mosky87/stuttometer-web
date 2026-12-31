import React, { useEffect, useMemo, useRef, useState } from 'react';
import { DiagnosticReport, EventContextClass } from '../engine/types';
import {
  attributionColorHex,
  hypothesisDisplay,
  severityColorHex,
  triggerReasonDisplay,
} from '../engine/presets';

type SortKey = 'id' | 'duration' | 'confidence' | 'process';
type SortDir = 'asc' | 'desc';

interface StutterTableProps {
  reports: DiagnosticReport[];
  selectedId: number | null;
  onSelect: (id: number) => void;
  isCapturing: boolean;
}

export const StutterTable: React.FC<StutterTableProps> = ({
  reports,
  selectedId,
  onSelect,
  isCapturing,
}) => {
  const [sortKey, setSortKey] = useState<SortKey>('id');
  const [sortDir, setSortDir] = useState<SortDir>('asc');
  const containerRef = useRef<HTMLDivElement | null>(null);
  const prevCountRef = useRef<number>(reports.length);
  const [scrollTop, setScrollTop] = useState(0);
  const ROW_HEIGHT = 33;
  const VIRTUALIZE_OVER = 120;

  const sortedReports = useMemo(() => {
    if (sortKey === 'id' && sortDir === 'asc') return reports;
    const copy = [...reports];
    copy.sort((a, b) => {
      let cmp = 0;
      switch (sortKey) {
        case 'id':
          cmp = a.id - b.id;
          break;
        case 'duration':
          cmp = a.trigger.duration_ms - b.trigger.duration_ms;
          break;
        case 'confidence':
          cmp = (a.diagnoses[0]?.confidence ?? 0) - (b.diagnoses[0]?.confidence ?? 0);
          break;
        case 'process':
          cmp = a.target_process.localeCompare(b.target_process);
          break;
      }
      return sortDir === 'asc' ? cmp : -cmp;
    });
    return copy;
  }, [reports, sortKey, sortDir]);

  const virtualized = sortedReports.length > VIRTUALIZE_OVER;
  const viewportRows = 40;
  const startIdx = virtualized ? Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - 10) : 0;
  const endIdx = virtualized
    ? Math.min(sortedReports.length, startIdx + viewportRows + 20)
    : sortedReports.length;
  const visibleReports = sortedReports.slice(startIdx, endIdx);

  // Auto-scroll to newest row during live capture when viewing chronological order
  useEffect(() => {
    if (
      isCapturing &&
      sortKey === 'id' &&
      sortDir === 'asc' &&
      reports.length > prevCountRef.current &&
      containerRef.current
    ) {
      containerRef.current.scrollTop = containerRef.current.scrollHeight;
    }
    prevCountRef.current = reports.length;
  }, [reports.length, isCapturing, sortKey, sortDir]);

  const toggleSort = (key: SortKey) => {
    if (sortKey === key) {
      setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortKey(key);
      setSortDir(key === 'id' || key === 'process' ? 'asc' : 'desc');
    }
  };

  const focusRow = (idx: number, id: number) => {
    const container = containerRef.current;
    if (container && virtualized) {
      container.scrollTop = Math.max(0, idx * ROW_HEIGHT - ROW_HEIGHT * 4);
    }
    const existing = container?.querySelector<HTMLElement>(`[data-row-id="${id}"]`);
    if (existing) existing.focus();
    else {
      requestAnimationFrame(() => {
        container?.querySelector<HTMLElement>(`[data-row-id="${id}"]`)?.focus();
      });
    }
  };

  const handleRowKeyDown = (
    e: React.KeyboardEvent<HTMLTableRowElement>,
    idx: number,
    id: number,
  ) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onSelect(id);
    } else if (e.key === 'ArrowDown' && idx + 1 < sortedReports.length) {
      e.preventDefault();
      const next = sortedReports[idx + 1];
      onSelect(next.id);
      focusRow(idx + 1, next.id);
    } else if (e.key === 'ArrowUp' && idx > 0) {
      e.preventDefault();
      const prev = sortedReports[idx - 1];
      onSelect(prev.id);
      focusRow(idx - 1, prev.id);
    } else if (['Home', 'End', 'PageUp', 'PageDown'].includes(e.key)) {
      e.preventDefault();
      const targetIdx =
        e.key === 'Home'
          ? 0
          : e.key === 'End'
            ? sortedReports.length - 1
            : e.key === 'PageUp'
              ? Math.max(0, idx - 10)
              : Math.min(sortedReports.length - 1, idx + 10);
      const target = sortedReports[targetIdx];
      if (target) {
        onSelect(target.id);
        focusRow(targetIdx, target.id);
      }
    }
  };

  const sortGlyph = (key: SortKey) => {
    if (sortKey !== key) return '';
    return sortDir === 'asc' ? ' ▲' : ' ▼';
  };

  const ariaSort = (key: SortKey): 'ascending' | 'descending' | 'none' => {
    if (sortKey !== key) return 'none';
    return sortDir === 'asc' ? 'ascending' : 'descending';
  };

  return (
    <div
      className="flex min-h-[240px] flex-1 flex-col overflow-hidden border-y border-[#262D3C] bg-[#111317]"
      data-testid="stutter-table-container"
    >
      <div
        ref={containerRef}
        onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
        className="relative flex flex-1 flex-col overflow-auto"
      >
        <table className="w-full min-w-[560px] border-collapse text-left text-xs sm:min-w-[760px]">
          <thead className="sticky top-0 z-10 bg-[#181C24] text-[#CBD5E1] shadow-[inset_0_-1px_0_#283042]">
            <tr>
              <th
                className="w-14 border-r border-[#283042] px-3 py-2 font-semibold"
                aria-sort={ariaSort('id')}
              >
                <button
                  type="button"
                  onClick={() => toggleSort('id')}
                  className="w-full text-left font-semibold text-[#CBD5E1] transition hover:text-white"
                >
                  #{sortGlyph('id')}
                </button>
              </th>
              <th className="hidden w-40 border-r border-[#283042] px-3 py-2 font-semibold md:table-cell">
                Time (UTC)
              </th>
              <th
                className="w-44 border-r border-[#283042] px-3 py-2 font-semibold"
                aria-sort={ariaSort('process')}
              >
                <button
                  type="button"
                  onClick={() => toggleSort('process')}
                  className="w-full text-left font-semibold text-[#CBD5E1] transition hover:text-white"
                >
                  Target Process{sortGlyph('process')}
                </button>
              </th>
              <th className="hidden w-40 border-r border-[#283042] px-3 py-2 font-semibold lg:table-cell">
                Trigger Reason
              </th>
              <th
                className="w-28 border-r border-[#283042] px-3 py-2 font-semibold"
                aria-sort={ariaSort('duration')}
              >
                <button
                  type="button"
                  onClick={() => toggleSort('duration')}
                  className="w-full text-left font-semibold text-[#CBD5E1] transition hover:text-white"
                >
                  Duration{sortGlyph('duration')}
                </button>
              </th>
              <th className="border-r border-[#283042] px-3 py-2 font-semibold">
                Primary Culprit / Hypothesis
              </th>
              <th
                className="w-28 px-3 py-2 text-right font-semibold"
                aria-sort={ariaSort('confidence')}
              >
                <button
                  type="button"
                  onClick={() => toggleSort('confidence')}
                  className="w-full text-right font-semibold text-[#CBD5E1] transition hover:text-white"
                >
                  Confidence{sortGlyph('confidence')}
                </button>
              </th>
            </tr>
          </thead>
          {sortedReports.length > 0 && (
            <tbody>
              {virtualized && startIdx > 0 && (
                <tr aria-hidden="true">
                  <td colSpan={7} style={{ height: startIdx * ROW_HEIGHT, padding: 0 }} />
                </tr>
              )}
              {visibleReports.map((report, visibleIdx) => {
                const idx = startIdx + visibleIdx;
                const isSelected = report.id === selectedId;
                const topDiag = report.diagnoses[0];
                const confPct = Math.round((topDiag?.confidence ?? 0) * 100);
                const sevColor = severityColorHex(report.severity);
                const attrColor = attributionColorHex(report.attribution);
                const timeShort = report.timestamp_utc.replace(/^\d{4}-\d{2}-\d{2}\s*/, '');
                const suppressed =
                  report.event_context.policy_applied &&
                  (report.event_context.classification === EventContextClass.LOADING_SCREEN ||
                    report.event_context.classification === EventContextClass.STATE_TRANSITION);

                return (
                  <tr
                    key={report.id}
                    data-row-id={report.id}
                    onClick={() => onSelect(report.id)}
                    onKeyDown={(e) => handleRowKeyDown(e, idx, report.id)}
                    tabIndex={isSelected || (selectedId === null && idx === 0) ? 0 : -1}
                    role="row"
                    aria-selected={isSelected}
                    className={`cursor-pointer border-b border-[#1C212C] transition-colors outline-none focus-visible:ring-1 focus-visible:ring-[#10B981] ${
                      isSelected
                        ? 'bg-[#1E3A5F] text-white'
                        : idx % 2 === 1
                          ? 'bg-[#161921] text-[#E2E8F0] hover:bg-[#1B2230]'
                          : 'bg-[#111317] text-[#E2E8F0] hover:bg-[#1B2230]'
                    }`}
                  >
                    <td className="px-3 py-2 font-mono text-[#94A3B8]">{report.id}</td>
                    <td className="hidden px-3 py-2 font-mono whitespace-nowrap text-[#CBD5E1] md:table-cell">
                      {timeShort}
                    </td>
                    <td className="max-w-[220px] px-3 py-2 font-medium text-white">
                      <span className="flex items-center gap-2">
                        <span className="min-w-0 truncate" title={report.target_process}>
                          {report.target_process}
                        </span>
                        {report.source_kind && report.source_kind !== 'imported' && (
                          <span className="shrink-0 rounded border border-[#F59E0B]/50 bg-[#F59E0B]/10 px-1.5 py-0.5 text-[10px] font-bold whitespace-nowrap text-[#FCD34D]">
                            {report.source_kind === 'demo' ? 'DEMO' : 'SAMPLE'}
                          </span>
                        )}
                      </span>
                    </td>
                    <td className="hidden px-3 py-2 text-[#CBD5E1] lg:table-cell">
                      {triggerReasonDisplay(report.trigger.reason)}
                    </td>
                    <td className="px-3 py-2 font-mono font-semibold" style={{ color: sevColor }}>
                      {report.trigger.duration_ms.toFixed(1)} ms
                    </td>
                    <td className="px-3 py-2">
                      <div className="flex items-center gap-2">
                        <span
                          className="inline-block h-2 w-2 shrink-0 rounded-full"
                          style={{ backgroundColor: attrColor }}
                          aria-hidden="true"
                        />
                        <span
                          className="min-w-0 truncate text-[#F1F5F9]"
                          title={hypothesisDisplay(topDiag?.hypothesis ?? 'unattributed')}
                        >
                          {hypothesisDisplay(topDiag?.hypothesis ?? 'unattributed')}
                        </span>
                        {suppressed && (
                          <span className="shrink-0 rounded border border-[#303A4E] bg-[#181C26] px-1.5 py-0.5 text-[10px] font-medium text-[#94A3B8]">
                            Transition
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="px-3 py-2 text-right font-mono font-semibold text-[#CBD5E1]">
                      {confPct}%
                    </td>
                  </tr>
                );
              })}
              {virtualized && endIdx < sortedReports.length && (
                <tr aria-hidden="true">
                  <td
                    colSpan={7}
                    style={{ height: (sortedReports.length - endIdx) * ROW_HEIGHT, padding: 0 }}
                  />
                </tr>
              )}
            </tbody>
          )}
        </table>
        {sortedReports.length === 0 && (
          <div className="sticky left-0 flex flex-1 items-center justify-center px-4 py-12 text-center">
            <div className="max-w-md">
              <p className="text-sm font-semibold text-[#F1F5F9]">
                {isCapturing
                  ? 'Monitoring Frame Pacing & ETW Telemetry...'
                  : 'No Stutter Events Detected'}
              </p>
              <p className="mt-1.5 text-xs text-[#94A3B8]">
                {isCapturing
                  ? 'Waiting for a frame spike, cadence judder, compositor glitch, or audio underrun.'
                  : "Click 'Start Demo Simulation', load the sample trace, or drag and drop a Stuttometer JSON/JSONL trace file."}
              </p>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
