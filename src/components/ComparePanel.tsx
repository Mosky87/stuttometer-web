import React, { useMemo, useRef } from 'react';
import { compareKpis, computeSessionKpis } from '../engine/analysis';
import { DiagnosticReport } from '../engine/types';
import { SessionChart } from './SessionChart';

export interface CompareSlot {
  label: string;
  frames: number[];
  reports: DiagnosticReport[];
  durationMs: number;
}

interface ComparePanelProps {
  slotA: CompareSlot | null;
  slotB: CompareSlot | null;
  onLoadSlot: (slot: 'A' | 'B', file: File) => void;
  onUseCurrent: (slot: 'A' | 'B') => void;
  onClearSlot: (slot: 'A' | 'B') => void;
  currentAvailable: boolean;
  redact?: boolean;
}

const fmt = (v: number, unit: string) =>
  `${Math.abs(v) >= 100 ? v.toFixed(0) : v.toFixed(2)}${unit ? ` ${unit}` : ''}`;

export const ComparePanel: React.FC<ComparePanelProps> = ({
  slotA,
  slotB,
  onLoadSlot,
  onUseCurrent,
  onClearSlot,
  currentAvailable,
  redact = false,
}) => {
  const inputA = useRef<HTMLInputElement | null>(null);
  const inputB = useRef<HTMLInputElement | null>(null);
  const kpisA = useMemo(
    () => (slotA ? computeSessionKpis(slotA.frames, slotA.reports) : null),
    [slotA],
  );
  const kpisB = useMemo(
    () => (slotB ? computeSessionKpis(slotB.frames, slotB.reports) : null),
    [slotB],
  );
  const deltas = useMemo(() => (kpisA && kpisB ? compareKpis(kpisA, kpisB) : []), [kpisA, kpisB]);

  const slotCard = (
    name: 'A' | 'B',
    slot: CompareSlot | null,
    inputRef: React.RefObject<HTMLInputElement | null>,
  ) => (
    <div className="rounded border border-[#262D3C] bg-[#161A22] p-3">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-xs font-bold text-white">Session {name}</h3>
        <div className="flex gap-1.5">
          <button
            type="button"
            onClick={() => inputRef.current?.click()}
            className="rounded border border-[#303A4E] bg-[#1C212C] px-2 py-1 text-[11px] font-semibold text-[#F1F5F9]"
          >
            Load file…
          </button>
          <button
            type="button"
            onClick={() => onUseCurrent(name)}
            disabled={!currentAvailable}
            className="rounded border border-[#303A4E] bg-[#1C212C] px-2 py-1 text-[11px] font-semibold text-[#F1F5F9] disabled:opacity-40"
          >
            Use current
          </button>
          {slot && (
            <button
              type="button"
              onClick={() => onClearSlot(name)}
              className="rounded border border-[#303A4E] bg-[#1C212C] px-2 py-1 text-[11px] font-semibold text-[#F87171]"
            >
              Clear
            </button>
          )}
        </div>
      </div>
      <input
        ref={inputRef}
        type="file"
        accept=".json,.jsonl,.csv,application/json,text/csv"
        className="hidden"
        aria-label={`Load session ${name} file`}
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (file) onLoadSlot(name, file);
        }}
      />
      <p className="mt-2 truncate text-xs text-[#94A3B8]">
        {slot
          ? `${slot.label} · ${slot.frames.length.toLocaleString()} frames · ${slot.reports.length} reports · ${(slot.durationMs / 1000).toFixed(1)}s`
          : 'Empty — load a Stuttometer bundle/report, CapFrameX or PresentMon CSV.'}
      </p>
    </div>
  );

  return (
    <section
      aria-label="A/B session comparison"
      className="border-b border-[#262D3C] bg-[#111317] px-4 py-3"
      data-testid="compare-panel"
    >
      <h2 className="text-xs font-semibold text-[#CBD5E1]">Compare sessions (A/B)</h2>
      <div className="mt-2 grid gap-3 md:grid-cols-2">
        {slotCard('A', slotA, inputA)}
        {slotCard('B', slotB, inputB)}
      </div>
      {slotA && slotB && kpisA && kpisB ? (
        <>
          <div className="mt-3 overflow-x-auto">
            <table className="w-full min-w-[560px] text-left text-xs">
              <thead>
                <tr className="text-[#64748B]">
                  <th className="px-2 py-1">Metric</th>
                  <th className="px-2 py-1">A</th>
                  <th className="px-2 py-1">B</th>
                  <th className="px-2 py-1">Δ B−A</th>
                  <th className="px-2 py-1">Better</th>
                </tr>
              </thead>
              <tbody>
                {deltas.map((d) => (
                  <tr key={d.label} className="border-t border-[#1C212C] text-[#E2E8F0]">
                    <td className="px-2 py-1">{d.label}</td>
                    <td
                      className={`px-2 py-1 font-mono ${d.better === 'a' ? 'font-bold text-[#10B981]' : ''}`}
                    >
                      {fmt(d.a, d.unit)}
                    </td>
                    <td
                      className={`px-2 py-1 font-mono ${d.better === 'b' ? 'font-bold text-[#10B981]' : ''}`}
                    >
                      {fmt(d.b, d.unit)}
                    </td>
                    <td className="px-2 py-1 font-mono">
                      {d.delta > 0 ? '+' : ''}
                      {fmt(d.delta, d.unit)}
                      {d.deltaPct !== null
                        ? ` (${d.deltaPct > 0 ? '+' : ''}${d.deltaPct.toFixed(1)}%)`
                        : ''}
                    </td>
                    <td className="px-2 py-1 font-semibold">
                      {d.better === 'tie' ? '—' : d.better.toUpperCase()}
                    </td>
                  </tr>
                ))}
                <tr className="border-t border-[#1C212C] text-[#E2E8F0]">
                  <td className="px-2 py-1">Top culprit</td>
                  <td className="px-2 py-1">{kpisA.topCulprit}</td>
                  <td className="px-2 py-1">{kpisB.topCulprit}</td>
                  <td className="px-2 py-1">—</td>
                  <td className="px-2 py-1">—</td>
                </tr>
              </tbody>
            </table>
          </div>
          <SessionChart
            title="A (green) vs B (amber), duration-normalized"
            frames={slotA.frames}
            reports={slotA.reports}
            selectedId={null}
            onSelectReport={() => undefined}
            overlayFrames={slotB.frames}
            overlayLabel={slotB.label}
            exportKind="compare-ab"
            redact={redact}
          />
        </>
      ) : (
        <p className="mt-2 text-xs text-[#64748B]">
          Load both sessions to see KPI deltas and overlaid frametime charts.
        </p>
      )}
    </section>
  );
};
