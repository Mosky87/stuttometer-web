import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import App from './App';
import { exportLabel, screenshotFilename } from './utils/exportPng';

/**
 * Simulated user flows in jsdom (no Playwright/browser available in this
 * environment): real App, real parsers, main-thread import fallback.
 */

const capFrameXCsv = (spikeMs: number) =>
  [
    'TimeInSeconds,MsBetweenPresents,MsInPresentAPI',
    ...Array.from(
      { length: 120 },
      (_, i) => `${(i * 0.0167).toFixed(4)},${i === 60 ? spikeMs : 16.7},1`,
    ),
  ].join('\n');

describe('export helpers', () => {
  test('screenshot filename is dated and sanitized', () => {
    expect(screenshotFilename('Compare A/B!', new Date('2026-12-31T13:30:00Z'))).toBe(
      'stuttometer-web_compare-a-b_2026-12-31T13-30-00.png',
    );
  });
  test('redaction hides labels', () => {
    expect(exportLabel('Cyberpunk2077.exe capture.csv', true)).toBe('[redacted]');
    expect(exportLabel('capture.csv', false)).toBe('capture.csv');
    expect(exportLabel(undefined, false)).toBe('');
  });
});

describe('App user flows (simulated)', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.stubGlobal(
      'URL',
      Object.assign(URL, {
        createObjectURL: vi.fn(() => 'blob:mock'),
        revokeObjectURL: vi.fn(),
      }),
    );
  });
  afterEach(() => vi.restoreAllMocks());

  test('load sample trace shows reports, chart KPIs and Export PNG', async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.click(screen.getByRole('button', { name: /Load Sample Trace/i }));
    expect(
      await screen.findByText(/Replaced session with 5 reports from sample trace/i),
    ).toBeTruthy();
    expect(screen.getByTestId('session-chart')).toBeTruthy();
    expect(screen.getByText(/160 frames/i)).toBeTruthy();
    expect(screen.getAllByText('SAMPLE').length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: /Export PNG/i })).toBeTruthy();
  });

  test('import CapFrameX CSV via file input updates the session', async () => {
    const user = userEvent.setup();
    const { container } = render(<App />);
    const input = container.querySelector<HTMLInputElement>('input[type="file"]');
    expect(input).toBeTruthy();
    const file = new File([capFrameXCsv(80)], 'capframex.csv', { type: 'text/csv' });
    await user.upload(input!, file);
    expect(await screen.findByText(/report.*from capframex\.csv/i)).toBeTruthy();
    await waitFor(() => expect(screen.getByText(/120 frames/i)).toBeTruthy());
  });

  test('A/B comparison loads two CSVs and shows KPI deltas', async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.click(screen.getByRole('button', { name: /Compare A\/B/i }));
    await user.upload(
      screen.getByLabelText(/Load session A file/i),
      new File([capFrameXCsv(80)], 'a.csv', { type: 'text/csv' }),
    );
    await user.upload(
      screen.getByLabelText(/Load session B file/i),
      new File([capFrameXCsv(25)], 'b.csv', { type: 'text/csv' }),
    );
    expect(await screen.findByText(/Average FPS/i)).toBeTruthy();
    expect(screen.getAllByText(/1% low FPS/i).length).toBeGreaterThan(0);
    expect(screen.getAllByRole('button', { name: /Export PNG/i }).length).toBeGreaterThan(0);
  });

  test('export bundle triggers a download', async () => {
    const user = userEvent.setup();
    const clickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => undefined);
    render(<App />);
    await user.click(screen.getByRole('button', { name: /Load Sample Trace/i }));
    await screen.findByText(/Replaced session with 5 reports/i);
    await user.click(screen.getByRole('button', { name: /Session Summary/i }));
    await user.click(await screen.findByRole('button', { name: /Export Bundle/i }));
    expect(URL.createObjectURL).toHaveBeenCalled();
    expect(clickSpy).toHaveBeenCalled();
  });
});
