/** PNG screenshot export helpers (chart / A/B views), no extra dependencies. */

export function screenshotFilename(kind: string, date = new Date()): string {
  const stamp = date.toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const safeKind = kind
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return `stuttometer-web_${safeKind || 'screenshot'}_${stamp}.png`;
}

/** Labels may contain file/process names; never leak them when redacting. */
export function exportLabel(label: string | undefined, redact: boolean): string {
  if (!label) return '';
  return redact ? '[redacted]' : label;
}

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export interface ChartPngOptions {
  title: string;
  subtitle: string;
  footer?: string;
}

/**
 * Composite the live chart canvas onto a titled card (title, KPI subtitle,
 * footer) so exported screenshots are self-explanatory when shared.
 */
export function composeChartPng(
  source: HTMLCanvasElement,
  { title, subtitle, footer }: ChartPngOptions,
): Promise<Blob | null> {
  const pad = 24;
  const headerH = 64;
  const footerH = footer ? 36 : 16;
  const out = document.createElement('canvas');
  out.width = source.width + pad * 2;
  out.height = source.height + headerH + footerH;
  const ctx = out.getContext('2d');
  if (!ctx) return Promise.resolve(null);
  const scale = source.width / 960; // chart logical width
  ctx.fillStyle = '#111317';
  ctx.fillRect(0, 0, out.width, out.height);
  ctx.fillStyle = '#F1F5F9';
  ctx.font = `600 ${Math.round(17 * scale)}px Inter, sans-serif`;
  ctx.fillText(title, pad, Math.round(30 * scale));
  ctx.fillStyle = '#94A3B8';
  ctx.font = `${Math.round(13 * scale)}px Inter, sans-serif`;
  ctx.fillText(subtitle, pad, Math.round(52 * scale));
  ctx.drawImage(source, pad, headerH);
  if (footer) {
    ctx.fillStyle = '#64748B';
    ctx.font = `${Math.round(12 * scale)}px Inter, sans-serif`;
    ctx.fillText(footer, pad, out.height - Math.round(14 * scale));
  }
  return new Promise((resolve) => out.toBlob(resolve, 'image/png'));
}

export async function exportChartPng(
  source: HTMLCanvasElement | null,
  kind: string,
  options: ChartPngOptions,
): Promise<boolean> {
  if (!source) return false;
  const blob = await composeChartPng(source, options);
  if (!blob) return false;
  downloadBlob(blob, screenshotFilename(kind));
  return true;
}
