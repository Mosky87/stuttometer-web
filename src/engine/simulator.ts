import {
  AttributionTag,
  BENCHMARK_SCHEMA_VERSION,
  DiagnosticReport,
  EventContextClass,
  FrameTimelinePoint,
  GuiConfig,
  MetricSeverity,
  ProviderTier,
  REPORT_SCHEMA_VERSION,
  SESSION_SCHEMA_VERSION,
  TOOL_VERSION,
  TargetProcessOption,
  TriggerReason,
  TriggerSource,
} from './types';
import { CorrelateCandidate, correlateWindow } from './correlator';
import { attributionTagForHypothesis, classifySeverity, meetsMinSeverity } from './presets';

export const SIMULATED_PROCESSES: TargetProcessOption[] = [
  {
    pid: 0,
    name: '',
    label: 'All Processes (System-Wide)',
    nominal_fps: 142,
    display_hz: 200,
  },
  {
    pid: 14280,
    name: 'Cyberpunk2077.exe',
    label: 'Cyberpunk2077.exe (PID: 14280)',
    nominal_fps: 142,
    display_hz: 200,
  },
  {
    pid: 9844,
    name: 'EldenRing.exe',
    label: 'EldenRing.exe (PID: 9844)',
    nominal_fps: 60,
    display_hz: 200,
  },
  {
    pid: 6120,
    name: 'VALORANT-Win64-Shipping.exe',
    label: 'VALORANT-Win64-Shipping.exe (PID: 6120)',
    nominal_fps: 240,
    display_hz: 240,
  },
  {
    pid: 18420,
    name: 'AlanWake2.exe',
    label: 'AlanWake2.exe (PID: 18420)',
    nominal_fps: 96,
    display_hz: 144,
  },
];

interface StutterScenario {
  label: string;
  source: TriggerSource;
  reason: TriggerReason;
  durationMultiplier: number;
  fixedDurationMs?: number;
  cpuCore: number;
  tidOffset: number;
  eventContext: EventContextClass;
  buildCandidates: (
    proc: TargetProcessOption,
    durMs: number,
    core: number,
    config: GuiConfig,
  ) => CorrelateCandidate[];
  judderAlternations?: number;
  judderMaxSwingQ100?: number;
  missedVblanks?: number;
}

const SCENARIOS: StutterScenario[] = [
  {
    label: 'GPU Driver DPC Spike',
    source: TriggerSource.DXGI_PRESENT_STUTTER,
    reason: TriggerReason.RELATIVE_SPIKE,
    durationMultiplier: 4.8,
    cpuCore: 2,
    tidOffset: 312,
    eventContext: EventContextClass.GAMEPLAY,
    buildCandidates: (proc, durMs, core, config) => [
      {
        hypothesis: 'dpc_isr_spike',
        summary: `Long kernel DPC execution in nvlddmkm.sys delayed frame flip on Core ${core}`,
        threshold_ms: config.dpc_threshold_us / 1000,
        observed_ms: Math.max(2.4, durMs * 0.24),
        core_match: true,
        offset_ms: -4.2,
        evidence: [
          {
            event_type: 'DPC_EXECUTION',
            driver_module: 'nvlddmkm.sys',
            routine_address: '0xfffff8046c318a40',
            duration_us: Math.round(Math.max(2400, durMs * 240)),
            cpu_core: core,
            offset_from_trigger_ms: -4.2,
            extra_info: 'Deferred Procedure Call preempted DXGI present worker thread',
            pid: 4,
          },
          {
            event_type: 'ISR_EXECUTION',
            driver_module: 'nvlddmkm.sys',
            routine_address: '0xfffff8046c2910c0',
            duration_us: 840,
            cpu_core: core,
            offset_from_trigger_ms: -6.8,
            extra_info: 'Interrupt service routine burst ahead of DPC queue',
            pid: 4,
          },
        ],
      },
      {
        hypothesis: 'context_switch_interference',
        summary: `Render thread preempted on Core ${core} while driver DPC drained`,
        threshold_ms: config.cswitch_preempt_ms,
        observed_ms: Math.max(5.5, durMs * 0.19),
        core_match: true,
        offset_ms: -2.1,
        evidence: [
          {
            event_type: 'CSWITCH_PREEMPT',
            driver_module: 'ntoskrnl.exe',
            routine_address: '0xfffff80431044b10',
            duration_us: Math.round(Math.max(5500, durMs * 190)),
            cpu_core: core,
            offset_from_trigger_ms: -2.1,
            extra_info: `Preempted ${proc.name} render thread`,
            pid: 4,
            secondary_pid: proc.pid,
          },
        ],
      },
    ],
  },
  {
    label: 'Render Thread Game Engine Stall',
    source: TriggerSource.DXGI_PRESENT_STUTTER,
    reason: TriggerReason.RELATIVE_SPIKE,
    durationMultiplier: 3.1,
    cpuCore: 4,
    tidOffset: 1024,
    eventContext: EventContextClass.GAMEPLAY,
    buildCandidates: (proc, durMs, core, config) => [
      {
        hypothesis: 'gpu_pipeline_stall',
        summary: `Render thread execution stall on Core ${core}`,
        threshold_ms: config.present_threshold_ms,
        observed_ms: durMs,
        core_match: true,
        offset_ms: -1.4,
        evidence: [
          {
            event_type: 'DXGI_PRESENT_STALL',
            driver_module: proc.name,
            routine_address: '0x00007ff7a4182200',
            duration_us: Math.round(durMs * 1000),
            cpu_core: core,
            offset_from_trigger_ms: -1.4,
            extra_info: `Main thread stalled waiting on render command queue sync in ${proc.name}`,
            pid: proc.pid,
          },
        ],
      },
    ],
  },
  {
    label: 'D3D12 PSO Shader Compilation',
    source: TriggerSource.DXGI_PRESENT_STUTTER,
    reason: TriggerReason.RELATIVE_SPIKE,
    durationMultiplier: 4.1,
    cpuCore: 3,
    tidOffset: 540,
    eventContext: EventContextClass.GAMEPLAY,
    buildCandidates: (proc, durMs, core, config) => [
      {
        hypothesis: 'd3d12_shader_pso_compilation_stall',
        summary: 'Synchronous D3D12CreatePipelineState compilation stalled frame delivery',
        threshold_ms: config.d3d12_pso_threshold_ms,
        observed_ms: Math.max(12.0, durMs * 0.72),
        core_match: true,
        offset_ms: -8.6,
        evidence: [
          {
            event_type: 'D3D12_PSO_CREATE',
            driver_module: 'd3d12core.dll',
            routine_address: '0x00007ffca14089e0',
            duration_us: Math.round(Math.max(12000, durMs * 720)),
            cpu_core: core,
            offset_from_trigger_ms: -8.6,
            extra_info: `Runtime graphics PSO cache miss in C:\\Users\\Player\\AppData\\Local\\${proc.name.replace('.exe', '')}\\ShaderCache\\pso_0x4f9a.bin`,
            pid: proc.pid,
          },
        ],
      },
    ],
  },
  {
    label: 'DWM Compositor Glitch',
    source: TriggerSource.DWM_GLITCH,
    reason: TriggerReason.DWM_COMPOSITOR_GLITCH,
    durationMultiplier: 2.3,
    cpuCore: 1,
    tidOffset: 188,
    missedVblanks: 3,
    eventContext: EventContextClass.GAMEPLAY,
    buildCandidates: (_proc, durMs, core, config) => [
      {
        hypothesis: 'dwm_compositor_stall',
        summary: 'Desktop Window Manager missed 3 consecutive vblank composition deadlines',
        threshold_ms: config.present_threshold_ms,
        observed_ms: durMs,
        core_match: true,
        offset_ms: -0.9,
        evidence: [
          {
            event_type: 'DWM_SCHEDULE_GLITCH',
            driver_module: 'dwm.exe',
            routine_address: '0x00007ffcb4021910',
            duration_us: Math.round(durMs * 1000),
            cpu_core: core,
            offset_from_trigger_ms: -0.9,
            extra_info: 'Microsoft-Windows-Dwm-Core Task 17 Event 24 (missed_vblanks=3)',
            pid: 1624,
          },
        ],
      },
    ],
  },
  {
    label: 'Disk I/O Asset Streaming Stall',
    source: TriggerSource.DXGI_PRESENT_STUTTER,
    reason: TriggerReason.STATIC_THRESHOLD,
    durationMultiplier: 3.6,
    cpuCore: 5,
    tidOffset: 790,
    eventContext: EventContextClass.GAMEPLAY,
    buildCandidates: (proc, durMs, core, config) => [
      {
        hypothesis: 'disk_io_stall',
        summary: 'Synchronous storage read latency in storport.sys blocked asset streaming thread',
        threshold_ms: config.disk_threshold_ms,
        observed_ms: Math.max(24.0, durMs * 0.85),
        core_match: false,
        offset_ms: -18.5,
        evidence: [
          {
            event_type: 'DISK_IO_READ',
            driver_module: 'storport.sys',
            routine_address: '0xfffff8042e905f20',
            duration_us: Math.round(Math.max(24000, durMs * 850)),
            cpu_core: core,
            offset_from_trigger_ms: -18.5,
            extra_info: `Read 4.2 MB from C:\\Users\\Player\\Games\\${proc.name.replace('.exe', '')}\\archive\\chunk_042.pak`,
            pid: proc.pid,
          },
        ],
      },
    ],
  },
  {
    label: 'VRAM Eviction & PCIe Paging',
    source: TriggerSource.DXGI_PRESENT_STUTTER,
    reason: TriggerReason.RELATIVE_SPIKE,
    durationMultiplier: 4.3,
    cpuCore: 0,
    tidOffset: 412,
    eventContext: EventContextClass.GAMEPLAY,
    buildCandidates: (proc, durMs, core, config) => [
      {
        hypothesis: 'vram_exhaustion_paging_stall',
        summary: 'VidMm demoted 24 MB of active GPU allocations across PCIe bus',
        threshold_ms: Math.max(4.0, config.vram_demoted_threshold_mb),
        observed_ms: 24.0,
        core_match: true,
        offset_ms: -11.3,
        evidence: [
          {
            event_type: 'VIDMM_DEMOTION',
            driver_module: 'dxgmms2.sys',
            routine_address: '0xfffff80455a12300',
            duration_us: Math.round(durMs * 640),
            cpu_core: core,
            offset_from_trigger_ms: -11.3,
            extra_info: `VidMm budget overcommit: 24 MB demoted to system memory for ${proc.name}`,
            pid: proc.pid,
          },
        ],
      },
    ],
  },
  {
    label: 'Cadence Judder Episode',
    source: TriggerSource.FRAME_PACING_JUDDER,
    reason: TriggerReason.CADENCE_JUDDER,
    durationMultiplier: 1.0,
    fixedDurationMs: 268.4,
    cpuCore: 2,
    tidOffset: 224,
    judderAlternations: 7,
    judderMaxSwingQ100: 58,
    eventContext: EventContextClass.GAMEPLAY,
    buildCandidates: (proc, durMs, core) => [
      {
        hypothesis: 'frame_pacing_judder',
        summary:
          'Sustained 7-frame alternating cadence swing (58% variance) detected across 268.4 ms',
        threshold_ms: 120.0,
        observed_ms: durMs,
        core_match: true,
        offset_ms: 0.0,
        evidence: [
          {
            event_type: 'CADENCE_JUDDER_EPISODE',
            driver_module: proc.name,
            routine_address: '0x00007ff7a4180040',
            duration_us: Math.round(durMs * 1000),
            cpu_core: core,
            offset_from_trigger_ms: 0.0,
            extra_info: 'Alternating short/long present intervals (58% max swing, 7 alternations)',
            pid: proc.pid,
          },
        ],
      },
    ],
  },
  {
    label: 'Audio Buffer Underrun Glitch',
    source: TriggerSource.AUDIO_GLITCH,
    reason: TriggerReason.AUDIO_BUFFER_UNDERRUN,
    durationMultiplier: 1.0,
    fixedDurationMs: 22.8,
    cpuCore: 0,
    tidOffset: 112,
    eventContext: EventContextClass.GAMEPLAY,
    buildCandidates: (_proc, durMs, core, config) => [
      {
        hypothesis: 'dpc_isr_spike',
        summary: 'Audio render underrun correlated with NDIS network driver DPC burst',
        threshold_ms: config.dpc_threshold_us / 1000,
        observed_ms: 4.1,
        core_match: true,
        offset_ms: -3.1,
        evidence: [
          {
            event_type: 'AUDIO_GLITCH_RENDER',
            driver_module: 'audiodg.exe',
            routine_address: '0x00007ffcb1204c80',
            duration_us: Math.round(durMs * 1000),
            cpu_core: core,
            offset_from_trigger_ms: 0.0,
            extra_info: 'Microsoft-Windows-Audio/GlitchDetection Event 36 (KS render underrun)',
            pid: 2840,
          },
          {
            event_type: 'DPC_EXECUTION',
            driver_module: 'ndis.sys',
            routine_address: '0xfffff8042b771490',
            duration_us: 4120,
            cpu_core: core,
            offset_from_trigger_ms: -3.1,
            extra_info: 'NDIS network miniport DPC delayed audio engine period',
            pid: 4,
          },
        ],
      },
    ],
  },
  {
    label: 'Loading Screen State Transition',
    source: TriggerSource.DXGI_PRESENT_STUTTER,
    reason: TriggerReason.STATIC_THRESHOLD,
    durationMultiplier: 5.4,
    cpuCore: 4,
    tidOffset: 902,
    eventContext: EventContextClass.LOADING_SCREEN,
    buildCandidates: (proc, durMs, core, config) => [
      {
        hypothesis: 'disk_io_stall',
        summary: 'Scene transition asset load and shader state teardown',
        threshold_ms: config.disk_threshold_ms,
        observed_ms: Math.max(30.0, durMs * 0.9),
        core_match: true,
        offset_ms: -12.0,
        evidence: [
          {
            event_type: 'DISK_IO_READ',
            driver_module: 'storport.sys',
            routine_address: '0xfffff8042e905f20',
            duration_us: Math.round(Math.max(30000, durMs * 900)),
            cpu_core: core,
            offset_from_trigger_ms: -12.0,
            extra_info: `Level stream read burst during scene transition for ${proc.name}`,
            pid: proc.pid,
          },
        ],
      },
    ],
  },
];

export function buildFrameTimeline(
  baselineMs: number,
  spikeDurationMs: number,
  presentThresholdMs: number,
  isJudder: boolean,
  pointCount: number = 128,
): FrameTimelinePoint[] {
  const points: FrameTimelinePoint[] = [];
  const anchorIdx = Math.floor(pointCount / 2);

  for (let i = 0; i < pointCount; i++) {
    const rel = i - anchorIdx;
    const wave = Math.sin(i * 0.65) * (baselineMs * 0.08);
    let dur = Math.max(1.5, baselineMs + wave);

    if (isJudder && rel >= -12 && rel <= 0) {
      dur = rel % 2 === 0 ? baselineMs * 1.55 : baselineMs * 0.68;
    } else if (i === anchorIdx) {
      dur = spikeDurationMs;
    }

    const offsetMs = rel * baselineMs;
    points.push({
      frame_index: i,
      relative_index: rel,
      duration_ms: Math.round(dur * 100) / 100,
      offset_from_trigger_ms: Math.round(offsetMs * 10) / 10,
      is_trigger_frame: i === anchorIdx,
      is_pacing_stall: dur >= baselineMs * 1.5,
      is_relative_spike: dur >= presentThresholdMs,
    });
  }

  return points;
}

export function generateSimulatedBatchFrames(
  nominalFps: number,
  count: number,
  seedOffset: number,
): number[] {
  const baseMs = 1000.0 / Math.max(30, nominalFps);
  const out: number[] = [];
  for (let i = 0; i < count; i++) {
    const jitter =
      Math.sin((seedOffset + i) * 0.91) * baseMs * 0.06 +
      Math.cos((seedOffset + i) * 0.37) * baseMs * 0.03;
    out.push(Math.max(1.8, baseMs + jitter));
  }
  return out;
}

export function generateSimulatedReport(params: {
  nextId: number;
  scenarioIndex: number;
  target: TargetProcessOption;
  config: GuiConfig;
  nowMs?: number;
}): DiagnosticReport | null {
  const { nextId, config } = params;
  const activeProc =
    params.target.pid !== 0
      ? params.target
      : SIMULATED_PROCESSES[1 + (params.scenarioIndex % (SIMULATED_PROCESSES.length - 1))];

  const availableScenarios = SCENARIOS.filter((s) => {
    if (s.source === TriggerSource.AUDIO_GLITCH && !config.enable_audio) return false;
    if (s.source === TriggerSource.FRAME_PACING_JUDDER && !config.enable_judder_detection)
      return false;
    return true;
  });

  const scenario = availableScenarios[params.scenarioIndex % availableScenarios.length];
  const baselineMs = 1000.0 / activeProc.nominal_fps;
  const vblankMs = 1000.0 / activeProc.display_hz;

  const durationMs =
    scenario.fixedDurationMs !== undefined
      ? scenario.fixedDurationMs
      : Math.round(
          Math.max(baselineMs * scenario.durationMultiplier, config.present_threshold_ms * 1.45) *
            10,
        ) / 10;

  const now = params.nowMs ?? Date.now();
  const trigger = {
    source: scenario.source,
    reason: scenario.reason,
    duration_ms: durationMs,
    baseline_avg_ms: Math.round(baselineMs * 100) / 100,
    target_pid: activeProc.pid,
    target_tid: activeProc.pid + scenario.tidOffset,
    cpu_core: scenario.cpuCore,
    trigger_timestamp_ms: now,
    judder_alternations: scenario.judderAlternations,
    judder_max_swing_q100: scenario.judderMaxSwingQ100,
    missed_vblanks: scenario.missedVblanks,
  };

  const sev = classifySeverity(trigger, vblankMs);
  if (!meetsMinSeverity(sev, config.min_report_severity)) {
    return null;
  }

  const isJudder = scenario.reason === TriggerReason.CADENCE_JUDDER;
  const timeline = buildFrameTimeline(
    baselineMs,
    isJudder ? baselineMs * 1.65 : durationMs,
    config.present_threshold_ms,
    isJudder,
  );

  const candidates = scenario.buildCandidates(activeProc, durationMs, scenario.cpuCore, config);
  const totalEvents = 1480 + ((params.scenarioIndex * 317) % 1900);

  return {
    ...correlateWindow({
      id: nextId,
      timestamp_utc: new Date(now)
        .toISOString()
        .replace('T', ' ')
        .replace(/\.\d+Z$/, ' UTC'),
      target_process: activeProc.name,
      trigger,
      candidates,
      frame_timeline: timeline,
      config,
      hardware_vblank_ms: vblankMs,
      total_events: totalEvents,
      event_context_class: scenario.eventContext,
    }),
    source_kind: 'demo',
  };
}

export interface ImportedTraceResult {
  reports: DiagnosticReport[];
  extractedFramesMs: number[];
  durationMs: number;
  warnings: string[];
  skippedLines: number;
  totalReportsFound: number;
}

export const MAX_IMPORT_BYTES = 50 * 1024 * 1024;
export const MAX_IMPORTED_REPORTS = 500;
export const MAX_EXTRACTED_FRAMES = 16384;
const MAX_DIAGNOSES_PER_REPORT = 50;
const MAX_EVIDENCE_PER_DIAGNOSIS = 100;
const MAX_TIMELINE_POINTS_PER_REPORT = 4096;
const MAX_STRING_LENGTH = 4096;

const VALID_SOURCES = new Set<string>(Object.values(TriggerSource));
const VALID_REASONS = new Set<string>(Object.values(TriggerReason));
const VALID_TIERS = new Set<string>(['minimal', 'standard', 'full']);
const VALID_CONTEXTS = new Set<string>(Object.values(EventContextClass));

function finiteNum(value: unknown, fallback: number, min: number, max: number): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function intNum(value: unknown, fallback: number, min: number, max: number): number {
  return Math.round(finiteNum(value, fallback, min, max));
}

function boundedString(value: unknown, fallback: string, max = MAX_STRING_LENGTH): string {
  return typeof value === 'string' && value.length > 0 ? value.slice(0, max) : fallback;
}

function optionalInt(value: unknown, min: number, max: number): number | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(Math.max(min, Math.min(max, n))) : undefined;
}

interface NormalizeStats {
  truncatedDiagnoses: number;
  truncatedEvidence: number;
  truncatedTimelinePoints: number;
}

function normalizeImportedReport(
  raw: Record<string, unknown>,
  assignedId: number,
  stats: NormalizeStats,
): DiagnosticReport {
  const trig = (raw.trigger && typeof raw.trigger === 'object' ? raw.trigger : {}) as Record<
    string,
    unknown
  >;
  const durationMs = finiteNum(trig.duration_ms, 25, 0.01, 3_600_000);
  const baselineMs = finiteNum(trig.baseline_avg_ms, 16.67, 0.01, 10_000);
  const vblankMs = finiteNum(raw.hardware_vblank_ms, 16.67, 0.01, 10_000);

  const rawSource = typeof trig.source === 'string' ? trig.source : '';
  const source = VALID_SOURCES.has(rawSource)
    ? (rawSource as TriggerSource)
    : TriggerSource.DXGI_PRESENT_STUTTER;
  const rawReason = typeof trig.reason === 'string' ? trig.reason : '';
  const reason = VALID_REASONS.has(rawReason)
    ? (rawReason as TriggerReason)
    : TriggerReason.RELATIVE_SPIKE;

  const rawTimestamp = Number(trig.trigger_timestamp_ms);
  const parsedTs =
    Number.isFinite(rawTimestamp) && rawTimestamp > 0
      ? rawTimestamp
      : typeof raw.timestamp_utc === 'string' && Number.isFinite(Date.parse(raw.timestamp_utc))
        ? Date.parse(raw.timestamp_utc)
        : Date.now();

  const triggerInfo = {
    source,
    reason,
    duration_ms: durationMs,
    baseline_avg_ms: baselineMs,
    target_pid: intNum(trig.target_pid, 0, 0, 4_294_967_295),
    target_tid: intNum(trig.target_tid, 0, 0, 4_294_967_295),
    cpu_core: intNum(trig.cpu_core, 0, 0, 1024),
    trigger_timestamp_ms: parsedTs,
    judder_alternations: optionalInt(trig.judder_alternations, 0, 100_000),
    judder_max_swing_q100: optionalInt(trig.judder_max_swing_q100, 0, 100_000),
    missed_vblanks: optionalInt(trig.missed_vblanks, 0, 100_000),
  };

  const diagnosesRaw = Array.isArray(raw.diagnoses) ? raw.diagnoses : [];
  if (diagnosesRaw.length > MAX_DIAGNOSES_PER_REPORT) {
    stats.truncatedDiagnoses += diagnosesRaw.length - MAX_DIAGNOSES_PER_REPORT;
  }
  const diagnoses = diagnosesRaw.slice(0, MAX_DIAGNOSES_PER_REPORT).map((d, dIdx) => {
    const diag = (d && typeof d === 'object' ? d : {}) as Record<string, unknown>;
    const factors = (
      diag.factors && typeof diag.factors === 'object' ? diag.factors : {}
    ) as Record<string, unknown>;
    const evArr = Array.isArray(diag.evidence) ? diag.evidence : [];
    if (evArr.length > MAX_EVIDENCE_PER_DIAGNOSIS) {
      stats.truncatedEvidence += evArr.length - MAX_EVIDENCE_PER_DIAGNOSIS;
    }
    return {
      rank: intNum(diag.rank, dIdx + 1, 1, MAX_DIAGNOSES_PER_REPORT),
      hypothesis: boundedString(diag.hypothesis, 'unattributed', 256),
      confidence: finiteNum(diag.confidence, 0.5, 0, 1),
      summary: boundedString(diag.summary, 'Imported diagnostic hypothesis'),
      factors: {
        duration_severity: finiteNum(factors.duration_severity, 0.5, 0, 1),
        core_affinity_match: finiteNum(factors.core_affinity_match, 0.5, 0, 1),
        temporal_proximity: finiteNum(factors.temporal_proximity, 0.5, 0, 1),
      },
      evidence: evArr.slice(0, MAX_EVIDENCE_PER_DIAGNOSIS).map((ev) => {
        const e = (ev && typeof ev === 'object' ? ev : {}) as Record<string, unknown>;
        return {
          event_type: boundedString(e.event_type, 'ETW_EVENT', 256),
          driver_module: boundedString(e.driver_module, '', 512),
          routine_address: boundedString(e.routine_address, '', 128),
          duration_us: finiteNum(e.duration_us, 0, 0, 3_600_000_000),
          cpu_core: intNum(e.cpu_core, 0, 0, 1024),
          offset_from_trigger_ms: finiteNum(e.offset_from_trigger_ms, 0, -3_600_000, 3_600_000),
          extra_info: boundedString(e.extra_info, ''),
          pid: intNum(e.pid, 0, 0, 4_294_967_295),
          secondary_pid: optionalInt(e.secondary_pid, 0, 4_294_967_295),
          secondary_tid: optionalInt(e.secondary_tid, 0, 4_294_967_295),
        };
      }),
    };
  });

  const topHyp = diagnoses[0]?.hypothesis ?? 'unattributed';
  const rawAttr = typeof raw.attribution === 'string' ? raw.attribution : '';
  const attribution = Object.values(AttributionTag).includes(rawAttr as AttributionTag)
    ? (rawAttr as AttributionTag)
    : attributionTagForHypothesis(topHyp);

  const timelineRaw = Array.isArray(raw.frame_timeline) ? raw.frame_timeline : [];
  if (timelineRaw.length > MAX_TIMELINE_POINTS_PER_REPORT) {
    stats.truncatedTimelinePoints += timelineRaw.length - MAX_TIMELINE_POINTS_PER_REPORT;
  }
  const presentThresholdMs = finiteNum(raw.present_threshold_ms, 16.67, 0.01, 10_000);
  const frame_timeline: FrameTimelinePoint[] =
    timelineRaw.length > 0
      ? timelineRaw.slice(0, MAX_TIMELINE_POINTS_PER_REPORT).map((pt, pIdx) => {
          const p = (pt && typeof pt === 'object' ? pt : {}) as Record<string, unknown>;
          return {
            frame_index: intNum(p.frame_index, pIdx, -10_000_000, 10_000_000),
            relative_index: intNum(
              p.relative_index,
              pIdx - Math.floor(timelineRaw.length / 2),
              -10_000_000,
              10_000_000,
            ),
            duration_ms: finiteNum(p.duration_ms, baselineMs, 0.01, 3_600_000),
            offset_from_trigger_ms: finiteNum(p.offset_from_trigger_ms, 0, -3_600_000, 3_600_000),
            is_trigger_frame: p.is_trigger_frame === true,
            is_pacing_stall: p.is_pacing_stall === true,
            is_relative_spike: p.is_relative_spike === true,
          };
        })
      : buildFrameTimeline(
          baselineMs,
          durationMs,
          presentThresholdMs,
          reason === TriggerReason.CADENCE_JUDDER,
        );

  const rawSeverity = Number(raw.severity);
  const severity: MetricSeverity =
    raw.severity !== undefined && raw.severity !== null && Number.isFinite(rawSeverity)
      ? (Math.max(0, Math.min(2, Math.round(rawSeverity))) as MetricSeverity)
      : classifySeverity(triggerInfo, vblankMs);

  const rawTier = boundedString(raw.provider_tier, 'standard', 32).toLowerCase();
  const provider_tier: ProviderTier = VALID_TIERS.has(rawTier)
    ? (rawTier as ProviderTier)
    : 'standard';

  const rawCtx = (
    raw.event_context && typeof raw.event_context === 'object' ? raw.event_context : {}
  ) as Record<string, unknown>;
  const rawCtxClass = typeof rawCtx.classification === 'string' ? rawCtx.classification : '';
  const classification = VALID_CONTEXTS.has(rawCtxClass)
    ? (rawCtxClass as EventContextClass)
    : EventContextClass.GAMEPLAY;

  return {
    id: assignedId,
    source_kind: 'imported',
    schema_version: boundedString(raw.schema_version, REPORT_SCHEMA_VERSION, 32),
    tool_version: boundedString(raw.tool_version, TOOL_VERSION, 64),
    timestamp_utc: boundedString(raw.timestamp_utc, new Date(parsedTs).toISOString(), 128),
    trigger: triggerInfo,
    target_process: boundedString(raw.target_process, 'Unknown.exe', 512),
    window_pre_ms: finiteNum(raw.window_pre_ms, 250, 0, 60_000),
    window_post_ms: finiteNum(raw.window_post_ms, 30, 0, 60_000),
    present_threshold_ms: presentThresholdMs,
    hardware_vblank_ms: vblankMs,
    provider_tier,
    redacted: raw.redacted === true,
    severity,
    diagnoses:
      diagnoses.length > 0
        ? diagnoses
        : [
            {
              rank: 1,
              hypothesis: 'unattributed',
              confidence: 0.3,
              summary: 'Imported report without detailed hypotheses',
              factors: {
                duration_severity: 0.3,
                core_affinity_match: 0.3,
                temporal_proximity: 0.3,
              },
              evidence: [],
            },
          ],
    attribution,
    attribution_pid: intNum(raw.attribution_pid, triggerInfo.target_pid, 0, 4_294_967_295),
    attribution_process: boundedString(
      raw.attribution_process,
      boundedString(raw.target_process, '', 512),
      512,
    ),
    frame_timeline,
    total_events: intNum(raw.total_events, 0, 0, 2_147_483_647),
    dropped_events: intNum(raw.dropped_events, 0, 0, 2_147_483_647),
    event_context: {
      classification,
      confidence: finiteNum(rawCtx.confidence, 0.9, 0, 1),
      policy_applied: rawCtx.policy_applied === true,
    },
  };
}

/**
 * Parses single DiagnosticReport JSON (v1.6), SessionBundle JSON (v1.1),
 * or multi-line JSONL session bundles (stutto_session_*.jsonl).
 * Untrusted values are clamped, cardinality is capped, and every lossy
 * step is surfaced in `warnings` instead of happening silently.
 */
export function parseImportedStuttometerTrace(
  rawText: string,
  startingId: number,
): ImportedTraceResult {
  if (rawText.length > MAX_IMPORT_BYTES) {
    throw new Error('Trace file is too large (maximum 50 MB).');
  }
  const trimmed = rawText.trim();
  if (!trimmed) {
    throw new Error('Selected trace file is empty.');
  }

  const rawReports: Record<string, unknown>[] = [];
  const warnings: string[] = [];
  let durationMs = 0;
  let skippedLines = 0;

  const checkSchema = (label: string, actual: unknown, expected: string) => {
    if (actual !== undefined && actual !== null && String(actual) !== expected) {
      warnings.push(
        `${label} schema ${String(actual).slice(0, 32)} differs from supported ${expected}; values were imported defensively.`,
      );
    }
  };

  const ingestBundle = (obj: Record<string, unknown>) => {
    checkSchema('Session bundle', obj.session_schema, SESSION_SCHEMA_VERSION);
    const bench = obj.benchmark_summary as Record<string, unknown> | undefined;
    if (bench && typeof bench === 'object') {
      checkSchema('Benchmark', bench.schema_version, BENCHMARK_SCHEMA_VERSION);
      durationMs = finiteNum(bench.duration_ms, durationMs, 0, 86_400_000);
    }
    if (Array.isArray(obj.reports)) {
      for (const item of obj.reports) {
        if (item && typeof item === 'object') rawReports.push(item as Record<string, unknown>);
        else skippedLines += 1;
      }
    }
  };

  let singleJsonParsed = false;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const obj = parsed as Record<string, unknown>;
      if (Array.isArray(obj.reports)) {
        ingestBundle(obj);
        singleJsonParsed = true;
      } else if (obj.trigger && typeof obj.trigger === 'object') {
        rawReports.push(obj);
        singleJsonParsed = true;
      }
    } else if (Array.isArray(parsed)) {
      for (const item of parsed) {
        if (item && typeof item === 'object') rawReports.push(item as Record<string, unknown>);
        else skippedLines += 1;
      }
      singleJsonParsed = rawReports.length > 0;
    }
  } catch {
    singleJsonParsed = false;
  }

  if (!singleJsonParsed) {
    const lines = trimmed.split(/\r?\n/).filter((l) => l.trim().length > 0);
    let parsedAnyLine = false;
    for (const line of lines) {
      let item: unknown;
      try {
        item = JSON.parse(line);
      } catch {
        skippedLines += 1;
        continue;
      }
      if (!item || typeof item !== 'object') {
        skippedLines += 1;
        continue;
      }
      parsedAnyLine = true;
      const obj = item as Record<string, unknown>;
      if (obj.report && typeof obj.report === 'object') {
        rawReports.push(obj.report as Record<string, unknown>);
      } else if (obj.trigger && typeof obj.trigger === 'object') {
        rawReports.push(obj);
      } else if (Array.isArray(obj.reports)) {
        ingestBundle(obj);
      } else if (obj.type === 'header') {
        checkSchema('Session bundle', obj.session_schema, SESSION_SCHEMA_VERSION);
      } else if (obj.type === 'summary') {
        checkSchema('Benchmark', obj.schema_version, BENCHMARK_SCHEMA_VERSION);
        durationMs = finiteNum(obj.duration_ms, durationMs, 0, 86_400_000);
      } else if (obj.benchmark_summary && typeof obj.benchmark_summary === 'object') {
        const b = obj.benchmark_summary as Record<string, unknown>;
        checkSchema('Benchmark', b.schema_version, BENCHMARK_SCHEMA_VERSION);
        durationMs = finiteNum(b.duration_ms, durationMs, 0, 86_400_000);
      } else {
        skippedLines += 1;
      }
    }
    if (!parsedAnyLine) {
      throw new Error('File is not valid JSON or JSONL.');
    }
    if (rawReports.length === 0) {
      throw new Error(
        'File is valid JSON/JSONL but is not a recognized Stuttometer report or session bundle.',
      );
    }
  }

  if (rawReports.length === 0) {
    throw new Error('No diagnostic reports found in the selected file.');
  }

  const totalReportsFound = rawReports.length;
  const reportSchemas = new Set<string>();
  for (const raw of rawReports) {
    if (raw.schema_version !== undefined && String(raw.schema_version) !== REPORT_SCHEMA_VERSION) {
      reportSchemas.add(String(raw.schema_version).slice(0, 32));
    }
  }
  for (const schema of reportSchemas) {
    warnings.push(
      `Report schema ${schema} differs from supported ${REPORT_SCHEMA_VERSION}; values were imported defensively.`,
    );
  }
  if (totalReportsFound > MAX_IMPORTED_REPORTS) {
    warnings.push(
      `Only the first ${MAX_IMPORTED_REPORTS} of ${totalReportsFound} reports were imported (session cap).`,
    );
  }
  if (skippedLines > 0) {
    warnings.push(
      `${skippedLines} invalid or unrecognized line${skippedLines === 1 ? '' : 's'} skipped.`,
    );
  }

  const stats: NormalizeStats = {
    truncatedDiagnoses: 0,
    truncatedEvidence: 0,
    truncatedTimelinePoints: 0,
  };
  const reports = rawReports
    .slice(0, MAX_IMPORTED_REPORTS)
    .map((raw, idx) => normalizeImportedReport(raw, startingId + idx, stats));
  if (stats.truncatedDiagnoses > 0) {
    warnings.push(`${stats.truncatedDiagnoses} diagnoses beyond the per-report cap were dropped.`);
  }
  if (stats.truncatedEvidence > 0) {
    warnings.push(
      `${stats.truncatedEvidence} evidence items beyond the per-diagnosis cap were dropped.`,
    );
  }
  if (stats.truncatedTimelinePoints > 0) {
    warnings.push(
      `${stats.truncatedTimelinePoints} frame timeline points beyond the per-report cap were dropped; percentiles may be approximate.`,
    );
  }

  const extractedFramesMs: number[] = [];
  let totalExtracted = 0;
  for (const r of reports) {
    for (const pt of r.frame_timeline) {
      if (Number.isFinite(pt.duration_ms) && pt.duration_ms > 0) {
        totalExtracted += 1;
        if (extractedFramesMs.length < MAX_EXTRACTED_FRAMES) {
          extractedFramesMs.push(pt.duration_ms);
        }
      }
    }
  }
  if (totalExtracted > MAX_EXTRACTED_FRAMES) {
    warnings.push(
      `Frame timeline truncated to ${MAX_EXTRACTED_FRAMES} of ${totalExtracted} frames for benchmark KPIs; percentiles may be approximate.`,
    );
  }
  if (reports.length > 1) {
    warnings.push(
      'Benchmark frames come from overlapping per-report timelines, so session KPIs are indicative.',
    );
  }

  if (durationMs <= 0 && extractedFramesMs.length > 0) {
    durationMs = extractedFramesMs.reduce((sum, d) => sum + d, 0);
  }

  return {
    reports,
    extractedFramesMs,
    durationMs: finiteNum(durationMs, 0, 0, 86_400_000),
    warnings: [...new Set(warnings)],
    skippedLines,
    totalReportsFound,
  };
}

export function parseImportedStuttometerJson(
  rawText: string,
  startingId: number,
): DiagnosticReport[] {
  return parseImportedStuttometerTrace(rawText, startingId).reports;
}
