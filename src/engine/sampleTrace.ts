import { createDefaultGuiConfig } from './presets';
import { generateSimulatedReport, SIMULATED_PROCESSES } from './simulator';
import { ReportSeverity, SESSION_SCHEMA_VERSION, TOOL_VERSION } from './types';

/** Deterministic sample session bundle so first-time users can explore in one click. */
export function buildSampleTraceJson(): string {
  const config = {
    ...createDefaultGuiConfig(),
    min_report_severity: ReportSeverity.ALL,
    enable_transition_salience: true,
  };
  const target = SIMULATED_PROCESSES[1];
  const reports = [0, 2, 3, 6, 7]
    .map((scenarioIndex, i) =>
      generateSimulatedReport({
        nextId: i + 1,
        scenarioIndex,
        target,
        config,
        nowMs: Date.UTC(2026, 0, 1, 12, 0, i * 15),
      }),
    )
    .filter((r) => r !== null)
    .map((r) => {
      const copy = { ...r };
      delete copy.source_kind;
      copy.frame_timeline = copy.frame_timeline.filter((_, idx) => idx % 4 === 0);
      return copy;
    });
  return JSON.stringify(
    {
      session_schema: SESSION_SCHEMA_VERSION,
      tool_version: TOOL_VERSION,
      exported_utc: '2026-01-01T12:00:00.000Z',
      redacted: false,
      reports,
    },
    null,
    2,
  );
}
