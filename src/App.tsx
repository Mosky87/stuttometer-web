import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
  MAX_IMPORT_BYTES,
  SIMULATED_PROCESSES,
} from './engine/simulator';
import { AnyImportResult, parseImport } from './utils/importClient';
import { distinctValues, EMPTY_FILTERS, filterReports, ReportFilters } from './engine/analysis';
import {
  clearSavedSession,
  loadSession,
  PersistedSession,
  saveSession,
} from './utils/sessionStore';
import { buildSampleTraceJson } from './engine/sampleTrace';
import { playDiagnosticCue } from './engine/soundCues';
import { StutterTable } from './components/StutterTable';
import { ReportInspector } from './components/ReportInspector';
import { SessionChart } from './components/SessionChart';
import { ComparePanel, CompareSlot } from './components/ComparePanel';

const SessionSummaryModal = lazy(() =>
  import('./components/SessionSummaryModal').then((m) => ({ default: m.SessionSummaryModal })),
);
const SettingsModal = lazy(() =>
  import('./components/SettingsModal').then((m) => ({ default: m.SettingsModal })),
);
const StutterCardModal = lazy(() =>
  import('./components/StutterCardModal').then((m) => ({ default: m.StutterCardModal })),
);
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
  result: AnyImportResult;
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
  const [sessionFrames, setSessionFrames] = useState<number[]>([]);
  const [filters, setFilters] = useState<ReportFilters>(EMPTY_FILTERS);
  const [showChart, setShowChart] = useState<boolean>(true);
  const [showCompare, setShowCompare] = useState<boolean>(false);
  const [slotA, setSlotA] = useState<CompareSlot | null>(null);
  const [slotB, setSlotB] = useState<CompareSlot | null>(null);
  const [importProgress, setImportProgress] = useState<number | null>(null);
  const [restoreCandidate, setRestoreCandidate] = useState<PersistedSession | null>(null);
  const sessionLabelRef = useRef<string>('');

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
    setSessionFrames([]);
    setFilters(EMPTY_FILTERS);
    void clearSavedSession();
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
      setSessionFrames([]);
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
      setSessionFrames((prev) => [...prev, ...batch].slice(-100_000));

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
      sessionLabelRef.current = fileName;
      if (mode === 'replace') {
        setSessionFrames(result.extractedFramesMs.slice(-100_000));
      } else if (result.extractedFramesMs.length > 0) {
        setSessionFrames((prev) => [...prev, ...result.extractedFramesMs].slice(-100_000));
      }
      if (result.extractedFramesMs.length > 0) {
        frameRingRef.current.pushBatch(result.extractedFramesMs.slice(-16384));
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
    (result: AnyImportResult, fileName: string, origin: 'imported' | 'sample') => {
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
        setImportProgress(10);
        const text = await file.text();
        const result = await parseImport(text, nextReportIdRef.current, setImportProgress);
        setImportProgress(null);
        queueImport(result, file.name, 'imported');
      } catch (err) {
        setImportProgress(null);
        setImportNotice({
          kind: 'error',
          text:
            err instanceof Error
              ? `Import error: ${err.message}`
              : 'Import error: failed to parse trace or CSV file.',
        });
      }
    },
    [queueImport],
  );

  const loadSampleTrace = useCallback(async () => {
    try {
      const result = await parseImport(buildSampleTraceJson(), nextReportIdRef.current);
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
    const bySeverity = reports.filter((r) =>
      meetsMinSeverity(r.severity, config.list_severity_filter),
    );
    return filterReports(bySeverity, filters);
  }, [reports, config.list_severity_filter, filters]);
  const filterProcesses = useMemo(
    () => distinctValues(reports.map((r) => r.target_process)),
    [reports],
  );
  const filterHypotheses = useMemo(
    () => distinctValues(reports.map((r) => r.diagnoses[0]?.hypothesis ?? '')),
    [reports],
  );
  const filterAttributions = useMemo(
    () => distinctValues(reports.map((r) => r.attribution)),
    [reports],
  );

  const selectedReport = useMemo(() => {
    return filteredReports.find((r) => r.id === selectedReportId) ?? filteredReports[0] ?? null;
  }, [filteredReports, selectedReportId]);

  const audioCount = useMemo(
    () => reports.filter((r) => r.trigger.source === TriggerSource.AUDIO_GLITCH).length,
    [reports],
  );

  // Restore previous imported/sample session from IndexedDB (never demo data).
  useEffect(() => {
    let cancelled = false;
    void loadSession().then((saved) => {
      if (!cancelled && saved && (saved.reports.length > 0 || saved.frames.length > 0)) {
        setRestoreCandidate(saved);
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (sessionOrigin === 'empty' || sessionOrigin === 'demo' || isCapturing) return;
    if (reports.length === 0 && sessionFrames.length === 0) return;
    const timer = window.setTimeout(() => {
      void saveSession({
        savedAt: Date.now(),
        origin: sessionOrigin,
        label: sessionLabelRef.current || 'Imported session',
        reports,
        frames: sessionFrames,
        elapsedMs,
      }).catch(() => undefined);
    }, 800);
    return () => window.clearTimeout(timer);
  }, [reports, sessionFrames, elapsedMs, sessionOrigin, isCapturing]);

  const restoreSavedSession = useCallback(() => {
    const saved = restoreCandidate;
    if (!saved) return;
    frameRingRef.current.clear();
    frameRingRef.current.pushBatch(saved.frames.slice(-16384));
    setSessionFrames(saved.frames);
    setReports(saved.reports);
    setElapsedMs(saved.elapsedMs);
    setFrameCount(frameRingRef.current.size);
    setSessionOrigin(saved.origin);
    sessionLabelRef.current = saved.label;
    nextReportIdRef.current = saved.reports.reduce((max, r) => Math.max(max, r.id), 0) + 1;
    setSelectedReportId(saved.reports[0]?.id ?? null);
    setRestoreCandidate(null);
    setImportNotice({
      kind: 'success',
      text: `Restored previous session (${saved.label}) from ${new Date(saved.savedAt).toLocaleString()}.`,
    });
  }, [restoreCandidate]);

  const loadCompareSlot = useCallback(async (slot: 'A' | 'B', file: File) => {
    try {
      if (file.size > MAX_IMPORT_BYTES) throw new Error('File is larger than the 50 MB limit.');
      setImportProgress(10);
      const text = await file.text();
      const result = await parseImport(text, 1, setImportProgress);
      setImportProgress(null);
      const entry: CompareSlot = {
        label: file.name,
        frames: result.extractedFramesMs,
        reports: result.reports,
        durationMs: result.durationMs,
      };
      if (slot === 'A') setSlotA(entry);
      else setSlotB(entry);
      setImportNotice({
        kind: result.warnings.length ? 'warning' : 'success',
        text: `Loaded session ${slot} from ${file.name}.${result.warnings.length ? ` ${result.warnings.join(' ')}` : ''}`,
      });
    } catch (err) {
      setImportProgress(null);
      setImportNotice({
        kind: 'error',
        text:
          err instanceof Error ? `Compare import error: ${err.message}` : 'Compare import error.',
      });
    }
  }, []);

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
              Supports Stuttometer JSON/JSONL traces and CapFrameX / PresentMon CSV
            </div>
          </div>
        </div>
      )}

      {/* Hidden JSON/JSONL Trace File Picker */}
      <input
        ref={fileInputRef}
        type="file"
        accept=".json,.jsonl,.csv,application/json,text/csv"
        className="hidden"
        onChange={handleImportFile}
      />

      {/* Top Window Title Strip */}
      <header className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 border-b border-[#262D3C] bg-[#111317] px-3.5 py-2">
        <div className="flex min-w-0 flex-1 items-center gap-2.5">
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
          <h1
            className="min-w-0 truncate text-xs font-medium text-[#E2E8F0] sm:text-[13px]"
            title="Stuttometer - Real-Time ETW Stutter & Glitch Diagnostic Utility"
          >
            Stuttometer - Real-Time ETW Stutter &amp; Glitch Diagnostic Utility
          </h1>
        </div>
        <div className="flex items-center gap-2">
          {sessionOrigin !== 'empty' && (
            <span className="shrink-0 rounded border border-[#F59E0B]/50 bg-[#F59E0B]/10 px-2 py-0.5 text-[11px] font-bold whitespace-nowrap text-[#FCD34D]">
              {sessionOrigin === 'demo'
                ? 'DEMO DATA'
                : sessionOrigin === 'sample'
                  ? 'SAMPLE DATA'
                  : sessionOrigin === 'mixed'
                    ? 'MIXED DEMO + IMPORTED'
                    : 'IMPORTED DATA'}
            </span>
          )}
          <span className="hidden text-[11px] font-medium whitespace-nowrap text-[#64748B] lg:inline">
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
            title="Import a Stuttometer JSON/JSONL trace or CapFrameX/PresentMon CSV"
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
          {importProgress !== null && (
            <span className="text-xs text-[#93C5FD]" role="status">
              Importing… {importProgress}%
            </span>
          )}
          <button
            type="button"
            onClick={() => setShowChart((v) => !v)}
            aria-pressed={showChart}
            className="rounded border border-[#303A4E] bg-[#1C212C] px-4 py-1.5 text-xs font-semibold text-[#F1F5F9] transition hover:bg-[#262D3D]"
          >
            Chart
          </button>
          <button
            type="button"
            onClick={() => setShowCompare((v) => !v)}
            aria-pressed={showCompare}
            className="rounded border border-[#303A4E] bg-[#1C212C] px-4 py-1.5 text-xs font-semibold text-[#F1F5F9] transition hover:bg-[#262D3D]"
          >
            Compare A/B
          </button>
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

      {restoreCandidate && reports.length === 0 && !isCapturing && (
        <div
          className="flex flex-wrap items-center justify-between gap-2 border-b border-[#262D3C] bg-[#1C212C] px-4 py-2 text-xs text-[#E2E8F0]"
          role="status"
        >
          <span>
            Previous session available: {restoreCandidate.label} ({restoreCandidate.reports.length}{' '}
            reports, {restoreCandidate.frames.length.toLocaleString()} frames, saved{' '}
            {new Date(restoreCandidate.savedAt).toLocaleString()}).
          </span>
          <span className="flex gap-2">
            <button
              type="button"
              onClick={restoreSavedSession}
              className="rounded bg-[#10B981] px-3 py-1 font-bold text-[#062217]"
            >
              Restore
            </button>
            <button
              type="button"
              onClick={() => {
                setRestoreCandidate(null);
                void clearSavedSession();
              }}
              className="rounded border border-[#303A4E] bg-[#161A22] px-3 py-1 font-semibold"
            >
              Discard
            </button>
          </span>
        </div>
      )}

      {showChart && (
        <SessionChart
          frames={sessionFrames}
          reports={reports}
          selectedId={selectedReport?.id ?? null}
          onSelectReport={(id) => setSelectedReportId(id)}
          redact={config.redact}
        />
      )}
      {showCompare && (
        <ComparePanel
          slotA={slotA}
          slotB={slotB}
          currentAvailable={sessionFrames.length > 0 || reports.length > 0}
          redact={config.redact}
          onLoadSlot={(slot, file) => void loadCompareSlot(slot, file)}
          onUseCurrent={(slot) => {
            const entry: CompareSlot = {
              label: sessionLabelRef.current || 'Current session',
              frames: [...sessionFrames],
              reports: [...reports],
              durationMs: elapsedMs,
            };
            if (slot === 'A') setSlotA(entry);
            else setSlotB(entry);
          }}
          onClearSlot={(slot) => (slot === 'A' ? setSlotA(null) : setSlotB(null))}
        />
      )}

      {/* Advanced filters */}
      <div
        className="flex flex-wrap items-center gap-2 border-b border-[#262D3C] bg-[#161A22]/60 px-4 py-2"
        aria-label="Report filters"
      >
        <input
          type="search"
          value={filters.query}
          onChange={(e) => setFilters((f) => ({ ...f, query: e.target.value }))}
          placeholder="Search reports…"
          aria-label="Search reports"
          className="min-w-[180px] rounded border border-[#303A4E] bg-[#13161D] px-3 py-1.5 text-xs text-[#F1F5F9] outline-none focus:border-[#10B981]"
        />
        {(
          [
            ['process', 'All processes', filterProcesses],
            ['hypothesis', 'All hypotheses', filterHypotheses],
            ['attribution', 'All attributions', filterAttributions],
          ] as const
        ).map(([key, label, options]) => (
          <select
            key={key}
            value={filters[key]}
            aria-label={label}
            onChange={(e) => setFilters((f) => ({ ...f, [key]: e.target.value }))}
            className="rounded border border-[#303A4E] bg-[#13161D] px-2 py-1.5 text-xs text-[#F1F5F9] outline-none focus:border-[#10B981]"
          >
            <option value="">{label}</option>
            {options.map((opt) => (
              <option key={opt} value={opt}>
                {opt}
              </option>
            ))}
          </select>
        ))}
        <label className="flex items-center gap-1 text-xs text-[#94A3B8]">
          From min
          <input
            type="number"
            min={0}
            value={filters.fromMinute ?? ''}
            onChange={(e) =>
              setFilters((f) => ({
                ...f,
                fromMinute: e.target.value === '' ? null : Number(e.target.value),
              }))
            }
            className="w-16 rounded border border-[#303A4E] bg-[#13161D] px-2 py-1.5 text-xs text-[#F1F5F9]"
          />
        </label>
        <label className="flex items-center gap-1 text-xs text-[#94A3B8]">
          To min
          <input
            type="number"
            min={0}
            value={filters.toMinute ?? ''}
            onChange={(e) =>
              setFilters((f) => ({
                ...f,
                toMinute: e.target.value === '' ? null : Number(e.target.value),
              }))
            }
            className="w-16 rounded border border-[#303A4E] bg-[#13161D] px-2 py-1.5 text-xs text-[#F1F5F9]"
          />
        </label>
        <span className="text-xs text-[#94A3B8]" role="status">
          {filteredReports.length} of {reports.length} reports
        </span>
        <button
          type="button"
          onClick={() => setFilters(EMPTY_FILTERS)}
          className="rounded border border-[#303A4E] bg-[#1C212C] px-3 py-1.5 text-xs font-semibold text-[#F1F5F9]"
        >
          Reset filters
        </button>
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

      {/* Modals & Overlays (code-split) */}
      <Suspense fallback={null}>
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
      </Suspense>

      <OsdToast report={osdReport} position={config.osd_position} />
    </div>
  );
};

export default App;
