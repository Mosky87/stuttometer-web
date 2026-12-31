import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, test, vi } from 'vitest';
import { createDefaultGuiConfig } from '../engine/presets';
import { generateSimulatedReport, SIMULATED_PROCESSES } from '../engine/simulator';
import { ReportSeverity } from '../engine/types';
import { SettingsModal } from './SettingsModal';
import { StutterTable } from './StutterTable';

describe('SettingsModal', () => {
  test('empty FPS floor derives threshold from display Hz, numeric fields can be emptied', async () => {
    const user = userEvent.setup();
    const onSave = vi.fn();
    const config = { ...createDefaultGuiConfig(), advanced_unlocked: true, target_fps_floor: null };
    render(
      <SettingsModal open config={config} displayHz={144} onSave={onSave} onClose={vi.fn()} />,
    );
    const cooldown = screen.getByLabelText(/Trigger Cooldown/i);
    await user.click(cooldown);
    await user.keyboard('{Control>}a{/Control}{Backspace}');
    expect(cooldown).toHaveValue(null);
    await user.type(cooldown, '1500');
    await user.click(screen.getByRole('button', { name: /Save & Apply/i }));
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave.mock.calls[0][0].present_threshold_ms).toBeCloseTo(1000 / 144, 5);
    expect(onSave.mock.calls[0][0].cooldown_ms).toBe(1500);
  });

  test('focus starts inside modal and Tab wraps', async () => {
    const user = userEvent.setup();
    render(
      <SettingsModal
        open
        config={createDefaultGuiConfig()}
        displayHz={60}
        onSave={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    const close = await screen.findByRole('button', { name: /Close Settings/i });
    expect(document.activeElement).toBe(close);
    const save = screen.getByRole('button', { name: /Save & Apply/i });
    save.focus();
    await user.tab();
    expect(document.activeElement).toBe(close);
  });
});

describe('StutterTable', () => {
  test('roving tabindex and Home/End navigation', async () => {
    const user = userEvent.setup();
    const config = { ...createDefaultGuiConfig(), min_report_severity: ReportSeverity.ALL };
    const reports = [0, 1, 2]
      .map((scenarioIndex, i) =>
        generateSimulatedReport({
          nextId: i + 1,
          scenarioIndex,
          target: SIMULATED_PROCESSES[1],
          config,
        }),
      )
      .filter((r) => r !== null);
    const onSelect = vi.fn();
    render(
      <StutterTable
        reports={reports}
        selectedId={reports[0].id}
        onSelect={onSelect}
        isCapturing={false}
      />,
    );
    const rows = screen.getAllByRole('row').slice(1);
    expect(rows.map((r) => r.getAttribute('tabindex'))).toEqual(['0', '-1', '-1']);
    rows[0].focus();
    await user.keyboard('{End}');
    expect(onSelect).toHaveBeenLastCalledWith(reports[2].id);
    expect(document.activeElement).toBe(rows[2]);
    await user.keyboard('{Home}');
    expect(onSelect).toHaveBeenLastCalledWith(reports[0].id);
  });
});
