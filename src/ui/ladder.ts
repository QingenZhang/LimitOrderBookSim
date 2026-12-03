// Depth ladder panel: one row per tick around mid, bid bars to the left, ask bars to the right.
// Levels changed by the last step or frame are highlighted.
import type { LogBook } from '../sim/logBook';
import { COLORS, fitCanvas } from './canvas';

const ROW_H = 18;

export class LadderPanel {
  private center: number | null = null;

  constructor(private readonly canvas: HTMLCanvasElement) {}

  reset(): void {
    this.center = null;
  }

  render(view: LogBook, touched: readonly string[]): void {
    const { ctx, w, h } = fitCanvas(this.canvas);
    ctx.fillStyle = COLORS.bg;
    ctx.fillRect(0, 0, w, h);

    const header = ROW_H + 4;
    const rows = Math.max(3, Math.floor((h - header) / ROW_H));
    const half = Math.floor(rows / 2);
    const bid = view.bestBid();
    const ask = view.bestAsk();
    const anchor = bid !== null && ask !== null ? Math.floor((bid + ask) / 2) : (bid ?? ask ?? view.lastTradePrice);

    // Recentre only when the touch drifts out of the middle half, so the ladder holds still
    // while a market order walks it.
    if (anchor !== null && (this.center === null || Math.abs(anchor - this.center) > half / 2)) this.center = anchor;
    const center = this.center;

    const priceW = 64;
    const qtyW = 44;
    const barW = (w - priceW - 2 * qtyW) / 2;
    const xPrice = qtyW + barW;

    ctx.font = '12px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = COLORS.muted;
    ctx.textAlign = 'left';
    ctx.fillText('bid qty', 4, ROW_H / 2 + 2);
    ctx.textAlign = 'center';
    ctx.fillText('price', xPrice + priceW / 2, ROW_H / 2 + 2);
    ctx.textAlign = 'right';
    ctx.fillText('ask qty', w - 4, ROW_H / 2 + 2);
    if (center === null) return;

    const top = center + half;
    const bids = new Map(view.depth('buy', Infinity).map((l) => [l.price, l.qty]));
    const asks = new Map(view.depth('sell', Infinity).map((l) => [l.price, l.qty]));
    let maxQty = 10;
    for (let i = 0; i < rows; i++) {
      const p = top - i;
      maxQty = Math.max(maxQty, bids.get(p) ?? 0, asks.get(p) ?? 0);
    }
    const flash = new Set(touched);
    const incoming = view.incoming;
    const last = view.lastTradePrice;

    for (let i = 0; i < rows; i++) {
      const p = top - i;
      const y = header + i * ROW_H;
      const bq = bids.get(p) ?? 0;
      const aq = asks.get(p) ?? 0;

      if (i % 2 === 0) {
        ctx.fillStyle = 'rgba(255,255,255,0.02)';
        ctx.fillRect(0, y, w, ROW_H);
      }
      const flashBid = flash.has(`buy:${p}`);
      const flashAsk = flash.has(`sell:${p}`);
      if (flashBid || flashAsk) {
        ctx.fillStyle = 'rgba(242, 204, 96, 0.22)';
        ctx.fillRect(0, y, w, ROW_H);
      }

      if (bq > 0) {
        const len = (bq / maxQty) * barW;
        ctx.fillStyle = flashBid ? COLORS.flash : COLORS.bid;
        ctx.fillRect(xPrice - len, y + 2, len, ROW_H - 4);
        ctx.fillStyle = COLORS.text;
        ctx.textAlign = 'left';
        ctx.fillText(String(bq), 4, y + ROW_H / 2);
      }
      if (aq > 0) {
        const len = (aq / maxQty) * barW;
        ctx.fillStyle = flashAsk ? COLORS.flash : COLORS.ask;
        ctx.fillRect(xPrice + priceW, y + 2, len, ROW_H - 4);
        ctx.fillStyle = COLORS.text;
        ctx.textAlign = 'right';
        ctx.fillText(String(aq), w - 4, y + ROW_H / 2);
      }

      ctx.textAlign = 'center';
      ctx.fillStyle = p === bid ? COLORS.bid : p === ask ? COLORS.ask : bq || aq ? COLORS.text : COLORS.muted;
      ctx.fillText(String(p), xPrice + priceW / 2, y + ROW_H / 2);

      if (p === last) {
        ctx.strokeStyle = COLORS.flash;
        ctx.lineWidth = 1;
        ctx.strokeRect(xPrice + 3.5, y + 1.5, priceW - 7, ROW_H - 3);
      }
      // A crossing limit order mid-replay: mark its limit price.
      if (incoming && incoming.price === p) {
        ctx.fillStyle = COLORS.flash;
        ctx.textAlign = incoming.side === 'buy' ? 'right' : 'left';
        const x = incoming.side === 'buy' ? xPrice - 2 : xPrice + priceW + 2;
        ctx.fillText(incoming.side === 'buy' ? 'limit ▶' : '◀ limit', x, y + ROW_H / 2);
      }
    }
  }
}
