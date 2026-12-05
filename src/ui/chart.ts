// Price chart panel: mid over time with the bid-ask spread shaded, over a trailing window.
import { COLORS, fitCanvas } from './canvas';
import type { SeriesPoint } from './player';

/** A vertical marker: solid for a sweep, dashed for a scheduled param shock. */
export interface ChartMarker {
  time: number;
  kind: 'sweep' | 'param';
}

export class ChartPanel {
  constructor(
    private readonly canvas: HTMLCanvasElement,
    public windowSeconds = 60,
  ) {}

  render(series: readonly SeriesPoint[], now: number, markers: readonly ChartMarker[] = []): void {
    const { ctx, w, h } = fitCanvas(this.canvas);
    ctx.fillStyle = COLORS.bg;
    ctx.fillRect(0, 0, w, h);

    const left = 56;
    const right = 8;
    const top = 8;
    const bottom = 22;
    const t1 = Math.max(now, this.windowSeconds);
    const t0 = t1 - this.windowSeconds;

    // First point at or before t0 (it sets the level at the left edge), then the rest.
    let i0 = lowerBound(series, t0);
    if (i0 > 0) i0--;
    const pts = series.slice(i0);

    let lo = Infinity;
    let hi = -Infinity;
    for (const p of pts) {
      if (p.bid !== null) lo = Math.min(lo, p.bid);
      if (p.ask !== null) hi = Math.max(hi, p.ask);
      if (p.mid !== null) {
        lo = Math.min(lo, p.mid);
        hi = Math.max(hi, p.mid);
      }
      if (p.fundamental !== null) {
        lo = Math.min(lo, p.fundamental);
        hi = Math.max(hi, p.fundamental);
      }
    }
    ctx.font = '11px ui-monospace, SFMono-Regular, Menlo, monospace';
    if (!Number.isFinite(lo) || !Number.isFinite(hi)) {
      ctx.fillStyle = COLORS.muted;
      ctx.fillText('no two-sided quotes yet', left, h / 2);
      return;
    }
    lo -= 2;
    hi += 2;

    const x = (t: number) => left + ((Math.max(t, t0) - t0) / (t1 - t0)) * (w - left - right);
    const y = (p: number) => top + ((hi - p) / (hi - lo)) * (h - top - bottom);

    // Grid and axes.
    ctx.strokeStyle = COLORS.grid;
    ctx.fillStyle = COLORS.muted;
    ctx.lineWidth = 1;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    const pStep = Math.max(1, niceStep((hi - lo) / 6));
    for (let p = Math.ceil(lo / pStep) * pStep; p <= hi; p += pStep) {
      ctx.beginPath();
      ctx.moveTo(left, Math.round(y(p)) + 0.5);
      ctx.lineTo(w - right, Math.round(y(p)) + 0.5);
      ctx.stroke();
      ctx.fillText(String(p), left - 6, y(p));
    }
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    const tStep = niceStep(this.windowSeconds / 6);
    for (let t = Math.ceil(t0 / tStep) * tStep; t <= t1; t += tStep) {
      ctx.fillText(`${+t.toFixed(3)}s`, x(t), h - bottom + 6);
    }

    // Shock markers, behind the price lines. Scheduled param shocks still ahead are off the right edge.
    ctx.strokeStyle = COLORS.shock;
    ctx.lineWidth = 1;
    for (const m of markers) {
      if (m.time < t0 || m.time > t1) continue;
      ctx.setLineDash(m.kind === 'sweep' ? [] : [3, 3]);
      const xm = Math.round(x(m.time)) + 0.5;
      ctx.beginPath();
      ctx.moveTo(xm, top);
      ctx.lineTo(xm, h - bottom);
      ctx.stroke();
    }
    ctx.setLineDash([]);

    // Spread band as steps: each point holds until the next one (or now). One path per run of
    // two-sided points: along the ask edge, then back along the bid edge.
    ctx.fillStyle = COLORS.spread;
    for (let i = 0; i < pts.length; ) {
      if (pts[i]!.bid === null || pts[i]!.ask === null) {
        i++;
        continue;
      }
      let j = i;
      while (j < pts.length && pts[j]!.bid !== null && pts[j]!.ask !== null) j++;
      const end = (k: number) => x(pts[k + 1]?.time ?? now);
      ctx.beginPath();
      for (let k = i; k < j; k++) {
        const p = pts[k]!;
        if (k === i) ctx.moveTo(x(p.time), y(p.ask!));
        else ctx.lineTo(x(p.time), y(p.ask!));
        ctx.lineTo(end(k), y(p.ask!));
      }
      for (let k = j - 1; k >= i; k--) {
        const p = pts[k]!;
        ctx.lineTo(end(k), y(p.bid!));
        ctx.lineTo(x(p.time), y(p.bid!));
      }
      ctx.closePath();
      ctx.fill();
      i = j;
    }

    // Fundamental value as dashed steps.
    ctx.strokeStyle = COLORS.fundamental;
    ctx.lineWidth = 1.25;
    ctx.setLineDash([5, 4]);
    ctx.beginPath();
    let fpen = false;
    for (let i = 0; i < pts.length; i++) {
      const f = pts[i]!.fundamental;
      if (f === null) {
        fpen = false;
        continue;
      }
      const xa = x(pts[i]!.time);
      if (fpen) ctx.lineTo(xa, y(f));
      else ctx.moveTo(xa, y(f));
      ctx.lineTo(x(pts[i + 1]?.time ?? now), y(f));
      fpen = true;
    }
    ctx.stroke();
    ctx.setLineDash([]);

    // Mid line as steps.
    ctx.strokeStyle = COLORS.mid;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    let pen = false;
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i]!;
      if (p.mid === null) {
        pen = false;
        continue;
      }
      const xa = x(p.time);
      const xb = x(pts[i + 1]?.time ?? now);
      if (pen) ctx.lineTo(xa, y(p.mid));
      else ctx.moveTo(xa, y(p.mid));
      ctx.lineTo(xb, y(p.mid));
      pen = true;
    }
    ctx.stroke();
  }
}

function lowerBound(series: readonly SeriesPoint[], t: number): number {
  let lo = 0;
  let hi = series.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (series[m]!.time < t) lo = m + 1;
    else hi = m;
  }
  return lo;
}

function niceStep(raw: number): number {
  if (!(raw > 0)) return 1;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const f = raw / mag;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * mag;
}
