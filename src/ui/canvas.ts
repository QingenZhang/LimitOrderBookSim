// Canvas helpers shared by the panels.

/** Size the backing store to the element's CSS size times devicePixelRatio. Returns CSS size. */
export function fitCanvas(canvas: HTMLCanvasElement): { ctx: CanvasRenderingContext2D; w: number; h: number } {
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  const ctx = canvas.getContext('2d')!;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  return { ctx, w, h };
}

export const COLORS = {
  bg: '#14171c',
  grid: '#262b33',
  text: '#c9d1d9',
  muted: '#7d8590',
  bid: '#3fb27f',
  ask: '#e5534b',
  flash: '#f2cc60',
  mid: '#79c0ff',
  spread: 'rgba(121, 192, 255, 0.18)',
  fundamental: '#d29922',
  shock: '#d2a8ff',
};
