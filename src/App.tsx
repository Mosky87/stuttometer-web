import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BenchmarkSummary,
  DiagnosticReport,
  GuiConfig,
  ReportSeverity,
  TriggerSource,
} from './engine/types';
import {
  createDefaultGuiConfig,
  detectionPresetDisplay,
  meetsMinSeverity,
  sanitizeGuiConfig,
} from './engine/presets';
import {
  computeBenchmarkSummary,
  exportSessionBundleJson,
  formatDurationMMSS,
} from './engine/benchmark';
import { FrameRingBuffer } from './engine/ringBuffer';
import {
  generateSimulatedBatchFrames,
  generateSimulatedReport,
  ImportedTraceResult,
  MAX_IMPORT_BYTES,
  parseImportedStuttometerTrace,
  SIMULATED_PROCESSES,
} from './engine/simulator';
import { buildSampleTraceJson } from './engine/sampleTrace';
import { playDiagnosticCue } from './engine/soundCues';
import { StutterTable } from './components/StutterTable';
import { ReportInspector } from './components/ReportInspector';
import { SessionSummaryModal } from './components/SessionSummaryModal';
import { SettingsModal } from './components/SettingsModal';
import { StutterCardModal } from './components/StutterCardModal';
import { OsdToast } from './components/OsdToast';
import { useModalA11y } from './utils/useModalA11y';

const CONFIG_STORAGE_KEY = 'stuttometer_web_config_v1';
const MAX_SESSION_REPORTS = 500;

type NoticeKind = 'success' | 'warning' | 'error' | 'info';
interface Notice {
  kind: NoticeKind;
  text: string;
}
type SessionOrigin = 'empty' | 'demo' | 'imported' | 'sample' | 'mixed';
interface PendingImport {
  result: ImportedTraceResult;
  fileName: string;
  origin: 'imported' | 'sample';
}

function loadSavedConfig(): GuiConfig {
  const defaults = createDefaultGuiConfig();
  if (typeof window === 'undefined') return defaults;
  try {
    const raw = window.localStorage.getItem(CONFIG_STORAGE_KEY);
    if (!raw) return defaults;
    return sanitizeGuiConfig(JSON.parse(raw));
  } catch {
    return defaults;
  }
}

export const App: React.FC = () => {
  const [config, setConfig] = useState<GuiConfig>(loadSavedConfig);
  const [selectedPid, setSelectedPid] = useState<number>(() => {
    const initial = loadSavedConfig();
    return SIMULATED_PROCESSES.some((p) => p.pid === initial.target_pid) ? initial.target_pid : 0;
  });
  const [isCapturing, setIsCapturing] = useState<boolean>(
    () => new URLSearchParams(window.location.search).get('autostart') === '1',
  );
  const [elapsedMs, setElapsedMs] = useState<number>(0);
  const [reports, setReports] = useState<DiagnosticReport[]>([]);
  const [frameCount, setFrameCount] = useState<number>(0);
  const [selectedReportId, setSelectedReportId] = useState<number | null>(null);
  const [importNotice, setImportNotice] = useState<Notice | null>(null);
  const [sessionOrigin, setSessionOrigin] = useState<SessionOrigin>(() =>
    new URLSearchParams(window.location.search).get('autostart') === '1' ? 'demo' : 'empty',
  );
  const [pendingImport, setPendingImport] = useState<PendingImport | null>(null);
  const [pendingDemoStart, setPendingDemoStart] = useState<boolean>(false);
  const [isDragActive, setIsDragActive] = useState<boolean>(false);

  const [summaryOpen, setSummaryOpen] = useState<boolean>(false);
  const [settingsOpen, setSettingsOpen] = useState<boolean>(false);
  const [cardModalOpen, setCardModalOpen] = useState<boolean>(false);
  const [osdReport, setOsdReport] = useState<DiagnosticReport | null>(null);

  useModalA11y(Boolean(pendingImport || pendingDemoStart), () => {
    setPendingImport(null);
    setPendingDemoStart(false);
  });
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const frameRingRef = useRef<FrameRingBuffer>(new FrameRingBuffer(16384));
  const nextReportIdRef = useRef<number>(1);
  const scenarioIdxRef = useRef<number>(0);
  const frameSeedRef = useRef<number>(0);
  const osdTimerRef = useRef<number | null>(null);
  const configRef = useRef<GuiConfig>(config);

  useEffect(() => {
    configRef.current = config;
    try {
      window.localStorage.setItem(CONFIG_STORAGE_KEY, JSON.stringify(config));
    } catch {
      // Ignore storage quota issues
    }
  }, [config]);

  useEffect(() => {
    const prev = document.documentElement.style.fontSize;
    document.documentElement.style.fontSize = `${16 * (config.ui_scale || 1)}px`;
    return () => {
      document.documentElement.style.fontSize = prev;
    };
  }, [config.ui_scale]);

  useEffect(() => {
    return () => {
      if (osdTimerRef.current !== null) {
        window.clearTimeout(osdTimerRef.current);
      }
    };
  }, []);

  const activeTarget = useMemo(() => {
    return SIMULATED_PROCESSES.find((p) => p.pid === selectedPid) ?? SIMULATED_PROCESSES[0];
  }, [selectedPid]);

  const triggerOsd = useCallback((report: DiagnosticReport) => {
    const cfg = configRef.current;
    if (!cfg.enable_osd) return;
    if (report.event_context.policy_applied) return;
    if (!meetsMinSeverity(report.severity, cfg.min_osd_severity)) return;

    setOsdReport(report);
    if (osdTimerRef.current !== null) {
      window.clearTimeout(osdTimerRef.current);
    }
    osdTimerRef.current = window.setTimeout(() => {
      setOsdReport(null);
      osdTimerRef.current = null;
    }, cfg.osd_duration_ms);
  }, []);

  const startDemo = useCallback(() => {
    setImportNotice(null);
    setSessionOrigin((prev) => (prev === 'empty' || prev === 'demo' ? 'demo' : 'mixed'));
    setIsCapturing(true);
    if (configRef.current.enable_sound_cues) {
      playDiagnosticCue('start');
    }
  }, []);

  const handleStart = useCallback(() => {
    if (reports.length > 0 && sessionOrigin !== 'demo' && sessionOrigin !== 'empty') {
      setPendingDemoStart(true);
      return;
    }
    startDemo();
  }, [reports.length, sessionOrigin, startDemo]);

  const handleStop = useCallback(() => {
    setIsCapturing(false);
    if (configRef.current.enable_sound_cues) {
      playDiagnosticCue('stop');
    }
  }, []);

  const handleClear = useCallback(() => {
    if (osdTimerRef.current !== null) {
      window.clearTimeout(osdTimerRef.current);
      osdTimerRef.current = null;
    }
    frameRingRef.current.clear();
    setReports([]);
    setFrameCount(0);
    setElapsedMs(0);
    setSelectedReportId(null);
    setOsdReport(null);
    setImportNotice(null);
    setSessionOrigin('empty');
    setPendingImport(null);
    setPendingDemoStart(false);
    nextReportIdRef.current = 1;
    scenarioIdxRef.current = 0;
    frameSeedRef.current = 0;
  }, []);

  const handleTargetChange = (pid: number) => {
    const proc = SIMULATED_PROCESSES.find((p) => p.pid === pid) ?? SIMULATED_PROCESSES[0];
    if (pid !== selectedPid) {
      // A new target starts a new session: reports, frames and timer never mix across targets.
      const hadSession = reports.length > 0 || frameCount > 0 || elapsedMs > 0;
      frameRingRef.current.clear();
      setFrameCount(0);
      setElapsedMs(0);
      setReports([]);
      setSelectedReportId(null);
      setOsdReport(null);
      setSessionOrigin('empty');
      setIsCapturing(false);
      nextReportIdRef.current = 1;
      scenarioIdxRef.current = 0;
      frameSeedRef.current = 0;
      if (hadSession) {
        setImportNotice({
          kind: 'info',
          text: `Target changed to ${proc.label}; previous session cleared so data never mixes across targets.`,
        });
      }
    }
    setSelectedPid(pid);
    setConfig((prev) => ({
      ...prev,
      target_pid: proc.pid,
      target_process_name: proc.name,
    }));
  };

  // Global Ctrl+F11 hotkey matching desktop Stuttometer
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.key === 'F11') {
        e.preventDefault();
        if (isCapturing) handleStop();
        else handleStart();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isCapturing, handleStart, handleStop]);

  // Simulated ETW telemetry stream while capturing (drift-free monotonic timing + O(1) ring buffer)
  useEffect(() => {
    if (!isCapturing) return;

    const tickMs = 250;
    let msSinceLastStutter = 1350; // Fire first stutter cleanly within ~1.2s of starting
    let lastTickPerf = performance.now();

    const interval = window.setInterval(() => {
      const nowPerf = performance.now();
      const deltaMs = Math.max(50, Math.min(2000, nowPerf - lastTickPerf));
      lastTickPerf = nowPerf;

      const cfg = configRef.current;
      setElapsedMs((prev) => prev + deltaMs);

      // Ingest simulated frame batch into fixed-capacity ring buffer
      const framesPerTick = Math.max(8, Math.round((activeTarget.nominal_fps * deltaMs) / 1000));
      const batch = generateSimulatedBatchFrames(
        activeTarget.nominal_fps,
        framesPerTick,
        frameSeedRef.current,
      );
      frameSeedRef.current += framesPerTick;
      frameRingRef.current.pushBatch(batch);

      msSinceLastStutter += deltaMs;
      const cadenceThreshold = Math.max(2200, cfg.cooldown_ms + 1400);
      if (msSinceLastStutter >= cadenceThreshold) {
        msSinceLastStutter = 0;
        const generated = generateSimulatedReport({
          nextId: nextReportIdRef.current,
          scenarioIndex: scenarioIdxRef.current++,
          target: activeTarget,
          config: cfg,
        });

        if (generated) {
          nextReportIdRef.current += 1;
          frameRingRef.current.push(generated.trigger.duration_ms);
          setReports((prev) => {
            const next = [...prev, generated];
            return next.length > 500 ? next.slice(next.length - 500) : next;
          });
          setSelectedReportId((prev) => (prev === null ? generated.id : prev));
          if (cfg.enable_sound_cues) {
            playDiagnosticCue('stutter', generated.severity);
          }
          triggerOsd(generated);
        }
      }

      setFrameCount(frameRingRef.current.size);
    }, tickMs);

    return () => window.clearInterval(interval);
  }, [isCapturing, activeTarget, triggerOsd]);

  const applyImport = useCallback(
    (pending: PendingImport, mode: 'replace' | 'add') => {
      const { result, fileName, origin } = pending;
      const warnings = [...result.warnings];
      let imported = result.reports.map((r) => ({ ...r, source_kind: origin }));
      if (mode === 'replace') {
        frameRingRef.current.clear();
        imported = imported.map((r, i) => ({ ...r, id: i + 1 }));
        nextReportIdRef.current = imported.length + 1;
        scenarioIdxRef.current = 0;
        frameSeedRef.current = 0;
        setReports(imported);
        setElapsedMs(result.durationMs);
        setSessionOrigin(origin);
      } else {
        nextReportIdRef.current += imported.length;
        const combined = [...reports, ...imported];
        if (combined.length > MAX_SESSION_REPORTS) {
          warnings.push(
            `Session cap reached: oldest ${combined.length - MAX_SESSION_REPORTS} reports were dropped.`,
          );
        }
        setReports(combined.slice(-MAX_SESSION_REPORTS));
        setElapsedMs((prev) => prev + result.durationMs);
        setSessionOrigin((prev) => (prev === 'empty' || prev === origin ? origin : 'mixed'));
        if (sessionOrigin === 'demo') {
          warnings.push('Demo reports and imported reports are now mixed in one session.');
        }
      }
      if (result.extractedFramesMs.length > 0) {
        frameRingRef.current.pushBatch(result.extractedFramesMs);
      }
      setFrameCount(frameRingRef.current.size);
      const retainedIds = new Set(
        (mode === 'replace' ? imported : [...reports, ...imported].slice(-MAX_SESSION_REPORTS)).map(
          (r) => r.id,
        ),
      );
      setSelectedReportId(imported.find((r) => retainedIds.has(r.id))?.id ?? null);
      setPendingImport(null);
      setImportNotice({
        kind: warnings.length > 0 ? 'warning' : 'success',
        text:
          `${mode === 'replace' ? 'Replaced session with' : 'Added'} ${imported.length} report${imported.length === 1 ? '' : 's'} from ${fileName}.` +
          (warnings.length > 0 ? ` ${warnings.join(' ')}` : ''),
      });
    },
    [reports, sessionOrigin],
  );

  const queueImport = useCallback(
    (result: ImportedTraceResult, fileName: string, origin: 'imported' | 'sample') => {
      const pending = { result, fileName, origin };
      if (reports.length === 0 && frameCount === 0 && elapsedMs === 0 && !isCapturing) {
        applyImport(pending, 'replace');
      } else {
        setPendingImport(pending);
      }
    },
    [applyImport, reports.length, frameCount, elapsedMs, isCapturing],
  );

  const importTraceFile = useCallback(
    async (file: File) => {
      try {
        if (file.size > MAX_IMPORT_BYTES) {
          setImportNotice({
            kind: 'error',
            text: `Import error: ${file.name} is larger than the 50 MB limit.`,
          });
          return;
        }
        const text = await file.text();
        const result = parseImportedStuttometerTrace(text, nextReportIdRef.current);
        queueImport(result, file.name, 'imported');
      } catch (err) {
        setImportNotice({
          kind: 'error',
          text:
            err instanceof Error
              ? `Import error: ${err.message}`
              : 'Import error: failed to parse JSON or JSONL trace file.',
        });
      }
    },
    [queueImport],
  );

  const loadSampleTrace = useCallback(() => {
    try {
      const result = parseImportedStuttometerTrace(buildSampleTraceJson(), nextReportIdRef.current);
      queueImport(result, 'sample trace', 'sample');
    } catch (err) {
      setImportNotice({
        kind: 'error',
        text: err instanceof Error ? `Sample error: ${err.message}` : 'Sample error.',
      });
    }
  }, [queueImport]);

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    await importTraceFile(file);
  };

  const handleDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    if (!isDragActive) setIsDragActive(true);
  };

  const handleDragLeave = (e: React.DragEvent<HTMLDivElement>) => {
    if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
    setIsDragActive(false);
  };

  const handleDrop = async (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragActive(false);
    const file = e.dataTransfer.files?.[0];
    if (file) {
      await importTraceFile(file);
    }
  };

  const filteredReports = useMemo(() => {
    return reports.filter((r) => meetsMinSeverity(r.severity, config.list_severity_filter));
  }, [reports, config.list_severity_filter]);

  const selectedReport = useMemo(() => {
    return filteredReports.find((r) => r.id === selectedReportId) ?? filteredReports[0] ?? null;
  }, [filteredReports, selectedReportId]);

  const audioCount = useMemo(
    () => reports.filter((r) => r.trigger.source === TriggerSource.AUDIO_GLITCH).length,
    [reports],
  );

  const buildCurrentSummary = useCallback((): BenchmarkSummary => {
    return computeBenchmarkSummary({
      frameDurationsMs: frameRingRef.current.toArray(),
      reports,
      durationMs: elapsedMs,
      targetProcess: activeTarget.name,
      targetPid: activeTarget.pid,
      config,
      redact: config.redact,
    });
  }, [reports, elapsedMs, activeTarget, config]);

  // Lazy benchmark aggregation: only sort and compute percentiles while Session Summary is open
  const benchmarkSummary = useMemo(() => {
    if (!summaryOpen) {
      return computeBenchmarkSummary({
        frameDurationsMs: [],
        reports: [],
        durationMs: 0,
        targetProcess: activeTarget.name,
        targetPid: activeTarget.pid,
        config,
        redact: config.redact,
      });
    }
    // Ring buffer snapshot is read only while the summary is open.
    // eslint-disable-next-line react-hooks/refs
    return buildCurrentSummary();
    // frameCount is intentionally included so live capture refreshes the open summary modal
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [summaryOpen, frameCount, buildCurrentSummary, activeTarget, config]);

  const handleExportBundle = useCallback(() => {
    const summary = buildCurrentSummary();
    const json = exportSessionBundleJson({
      reports,
      summary,
      config,
      redact: config.redact,
    });
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `stutto_session_${Date.now()}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }, [buildCurrentSummary, reports, config]);

  return (
    <div
      className="relative flex min-h-screen flex-col bg-[#111317] text-[#F1F5F9]"
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {/* Drag-and-Drop Trace Import Overlay */}
      {isDragActive && (
        <div className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center bg-[#0B0E14]/85 backdrop-blur-[2px]">
          <div className="rounded-lg border-2 border-dashed border-[#10B981] bg-[#161A22] px-8 py-6 text-center shadow-2xl">
            <div className="text-sm font-semibold text-white">Drop Stuttometer Trace File</div>
            <div className="mt-1 text-xs text-[#94A3B8]">
              Supports JSON Diagnostic Reports (v1.6), Session Bundles (v1.1), and JSONL streams
            </div>
          </div>
        </div>
      )}

      {/* Hidden JSON/JSONL Trace File Picker */}
      <input
        ref={fileInputRef}
        type="file"
        accept=".json,.jsonl,application/json"
        className="hidden"
        onChange={handleImportFile}
      />

      {/* Top Window Title Strip */}
      <header className="flex items-center justify-between border-b border-[#262D3C] bg-[#111317] px-3.5 py-2">
        <div className="flex items-center gap-2.5">
          <svg
            xmlns="http://www.w3.org/2000/svg"
            viewBox="0 0 512 512"
            className="h-5 w-5 shrink-0"
            aria-hidden="true"
          >
            <g transform="translate(14, 0)">
              <path
                d="M 86 206 C 86 148 128 116 195 116 C 260 116 298 147 302 198 L 241 204 C 238 174 221 158 195 158 C 169 158 152 173 152 196 C 152 220 167 232 209 245 C 268 263 304 287 304 343 C 304 403 262 438 190 438 C 120 438 80 398 76 340 L 137 334 C 140 368 160 394 190 394 C 220 394 239 377 239 349 C 239 323 222 310 181 296 C 120 276 86 253 86 206 Z"
                fill="#FFFFFF"
              />
              <path
                d="M 318 118 L 366 118 C 365 174 357 218 350 248 L 412 376 L 474 248 C 467 218 459 174 458 118 L 506 118 L 506 438 L 456 438 L 456 242 L 412 338 L 368 242 L 368 438 L 318 438 Z"
                fill="#10B981"
              />
            </g>
          </svg>
          <h1 className="truncate text-xs font-medium text-[#E2E8F0] sm:text-[13px]">
            Stuttometer - Real-Time ETW Stutter &amp; Glitch Diagnostic Utility
          </h1>
        </div>
        <div className="flex items-center gap-2">
          {sessionOrigin !== 'empty' && (
            <span className="rounded border border-[#F59E0B]/50 bg-[#F59E0B]/10 px-2 py-0.5 text-[11px] font-bold text-[#FCD34D]">
              {sessionOrigin === 'demo'
                ? 'DEMO DATA'
                : sessionOrigin === 'sample'
                  ? 'SAMPLE DATA'
                  : sessionOrigin === 'mixed'
                    ? 'MIXED DEMO + IMPORTED'
                    : 'IMPORTED DATA'}
            </span>
          )}
          <span className="hidden text-[11px] font-medium text-[#64748B] sm:inline">
            Web Diagnostics Mode (Demo Simulation + JSON/JSONL Import)
          </span>
        </div>
      </header>

      {/* Primary Target & Utility Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-[#262D3C] bg-[#161A22] px-4 py-2.5">
        <div className="flex flex-wrap items-center gap-2.5">
          <label htmlFor="target-process-select" className="text-xs font-semibold text-[#CBD5E1]">
            Target:
          </label>
          <select
            id="target-process-select"
            value={selectedPid}
            onChange={(e) => handleTargetChange(Number(e.target.value))}
            className="min-w-[220px] rounded border border-[#303A4E] bg-[#13161D] px-3 py-1.5 text-xs text-[#F1F5F9] outline-none focus:border-[#10B981]"
          >
            {SIMULATED_PROCESSES.map((proc) => (
              <option key={proc.pid} value={proc.pid}>
                {proc.label}
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            title="Import an exported Stuttometer JSON report, session bundle, or JSONL stream"
            className="rounded border border-[#303A4E] bg-[#1C212C] px-3.5 py-1.5 text-xs font-semibold text-[#F1F5F9] transition hover:bg-[#262D3D]"
          >
            Import Trace
          </button>
          <button
            type="button"
            onClick={loadSampleTrace}
            title="Load a deterministic sample session bundle"
            className="rounded border border-[#303A4E] bg-[#1C212C] px-3.5 py-1.5 text-xs font-semibold text-[#F1F5F9] transition hover:bg-[#262D3D]"
          >
            Load Sample Trace
          </button>
          {importNotice && (
            <span
              className={`max-w-[720px] text-xs ${
                importNotice.kind === 'error'
                  ? 'text-[#F87171]'
                  : importNotice.kind === 'warning'
                    ? 'text-[#FCD34D]'
                    : importNotice.kind === 'info'
                      ? 'text-[#93C5FD]'
                      : 'text-[#10B981]'
              }`}
              role={importNotice.kind === 'error' ? 'alert' : 'status'}
            >
              {importNotice.text}
            </span>
          )}
        </div>

        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={() => setSummaryOpen(true)}
            className="rounded border border-[#303A4E] bg-[#1C212C] px-4 py-1.5 text-xs font-semibold text-[#F1F5F9] transition hover:bg-[#262D3D]"
          >
            Session Summary
          </button>
          <button
            type="button"
            onClick={() => setSettingsOpen(true)}
            className="rounded border border-[#303A4E] bg-[#1C212C] px-4 py-1.5 text-xs font-semibold text-[#F1F5F9] transition hover:bg-[#262D3D]"
          >
            Settings
          </button>
        </div>
      </div>

      {/* Capture Action & Filter Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 bg-[#161A22]/60 px-4 py-2.5">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleStart}
            disabled={isCapturing}
            className="min-w-[150px] rounded bg-[#10B981] px-4 py-1.5 text-xs font-bold text-[#062217] transition hover:bg-[#14C98E] disabled:cursor-not-allowed disabled:bg-[#163A2E] disabled:text-[#64748B]"
          >
            Start Demo Simulation
          </button>
          <button
            type="button"
            onClick={handleStop}
            disabled={!isCapturing}
            className="min-w-[78px] rounded border border-[#303A4E] bg-[#1C212C] px-4 py-1.5 text-xs font-semibold text-[#F1F5F9] transition hover:border-[#EF4444] hover:bg-[#3A1B20] disabled:cursor-not-allowed disabled:border-[#242B3A] disabled:bg-[#161A22] disabled:text-[#64748B]"
          >
            Stop
          </button>
          <button
            type="button"
            onClick={handleClear}
            disabled={reports.length === 0 && frameCount === 0}
            className="min-w-[78px] rounded border border-[#303A4E] bg-[#1C212C] px-4 py-1.5 text-xs font-semibold text-[#F1F5F9] transition hover:bg-[#262D3D] disabled:cursor-not-allowed disabled:border-[#242B3A] disabled:bg-[#161A22] disabled:text-[#64748B]"
          >
            Clear
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-2">
            <label
              htmlFor="severity-filter-select"
              className="text-xs font-semibold text-[#CBD5E1]"
            >
              Show:
            </label>
            <select
              id="severity-filter-select"
              value={config.list_severity_filter}
              onChange={(e) =>
                setConfig((prev) => ({
                  ...prev,
                  list_severity_filter: e.target.value as ReportSeverity,
                }))
              }
              className="rounded border border-[#303A4E] bg-[#13161D] px-3 py-1.5 text-xs text-[#F1F5F9] outline-none focus:border-[#10B981]"
            >
              <option value={ReportSeverity.ALL}>All Severities</option>
              <option value={ReportSeverity.WARNING}>Noticeable &amp; Severe</option>
              <option value={ReportSeverity.DANGER}>Severe Only</option>
            </select>
          </div>
          <span className="text-xs font-medium text-[#94A3B8]" data-testid="detection-preset-badge">
            Detection:{' '}
            <span className="text-[#CBD5E1]">
              {detectionPresetDisplay(config.detection_preset)}
            </span>
          </span>
        </div>
      </div>

      {/* Main Split Workspace */}
      <main className="flex flex-1 flex-col overflow-hidden">
        <StutterTable
          reports={filteredReports}
          selectedId={selectedReport?.id ?? null}
          onSelect={(id) => setSelectedReportId(id)}
          isCapturing={isCapturing}
        />
        <ReportInspector
          report={selectedReport}
          redact={config.redact}
          onOpenCardPreview={() => setCardModalOpen(true)}
        />
      </main>

      {/* Bottom Status Bar */}
      <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-[#262D3C] bg-[#111317] px-4 py-1.5 text-xs text-[#94A3B8]">
        <div className="flex items-center gap-2">
          <span
            className={`inline-block h-2 w-2 rounded-full ${
              isCapturing ? 'animate-pulse bg-[#10B981]' : 'bg-[#64748B]'
            }`}
            aria-hidden="true"
          />
          <span className="font-semibold tracking-wide text-[#CBD5E1]" data-testid="capture-status">
            {isCapturing ? 'DEMO CAPTURING' : 'IDLE'}
          </span>
        </div>
        <div className="font-mono text-[#94A3B8]" data-testid="status-counters">
          Time: {formatDurationMMSS(elapsedMs)} | Events: {reports.length} | Audio: {audioCount}
        </div>
      </footer>

      {(pendingImport || pendingDemoStart) && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
          role="dialog"
          aria-modal="true"
          tabIndex={-1}
          aria-labelledby="session-choice-title"
        >
          <div className="w-full max-w-md rounded-lg border border-[#283042] bg-[#161A22] p-5 shadow-2xl">
            <h2 id="session-choice-title" className="text-sm font-semibold text-white">
              {pendingImport ? 'Import into current session?' : 'Start demo with current session?'}
            </h2>
            <p className="mt-2 text-xs leading-relaxed text-[#94A3B8]">
              {pendingImport
                ? `${pendingImport.result.reports.length} reports from ${pendingImport.fileName} are ready. Replace the current session, or add them to it (demo and imported data may mix).`
                : 'The current session contains imported or sample data. Replace it with a fresh demo session, or add demo reports to it.'}
            </p>
            <div className="mt-4 flex flex-wrap justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setPendingImport(null);
                  setPendingDemoStart(false);
                }}
                className="rounded border border-[#303A4E] bg-[#1C212C] px-4 py-2 text-xs font-semibold text-[#F1F5F9]"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  if (pendingImport) applyImport(pendingImport, 'add');
                  else {
                    setPendingDemoStart(false);
                    startDemo();
                  }
                }}
                className="rounded border border-[#303A4E] bg-[#1C212C] px-4 py-2 text-xs font-semibold text-[#F1F5F9]"
              >
                Add to Session
              </button>
              <button
                type="button"
                onClick={() => {
                  if (pendingImport) {
                    setIsCapturing(false);
                    applyImport(pendingImport, 'replace');
                  } else {
                    setPendingDemoStart(false);
                    handleClear();
                    setSessionOrigin('demo');
                    setIsCapturing(true);
                  }
                }}
                className="rounded bg-[#10B981] px-4 py-2 text-xs font-bold text-[#062217]"
              >
                Replace Session
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modals & Overlays */}
      <SessionSummaryModal
        open={summaryOpen}
        summary={benchmarkSummary}
        reportCount={reports.length}
        onExportBundle={handleExportBundle}
        onReset={handleClear}
        onClose={() => setSummaryOpen(false)}
      />

      {settingsOpen && (
        <SettingsModal
          open={settingsOpen}
          config={config}
          displayHz={activeTarget.display_hz}
          onSave={(nextCfg) => setConfig(nextCfg)}
          onClose={() => setSettingsOpen(false)}
        />
      )}

      <StutterCardModal
        open={cardModalOpen}
        report={selectedReport}
        redact={config.redact}
        onClose={() => setCardModalOpen(false)}
      />

      <OsdToast report={osdReport} position={config.osd_position} />
    </div>
  );
};

export default App;
