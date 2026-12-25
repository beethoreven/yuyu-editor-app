import type { Keyframe, Micros } from './model';

/** 縮小的灰階畫面，追蹤用。 */
export interface Gray { width: number; height: number; data: Uint8Array | Float32Array }
interface Patch { size: number; data: Float32Array }

function take(g: Gray, cx: number, cy: number, half: number): Patch {
  const size = half * 2 + 1;
  const data = new Float32Array(size * size);
  let mean = 0;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const px = Math.min(g.width - 1, Math.max(0, Math.round(cx) - half + x));
    const py = Math.min(g.height - 1, Math.max(0, Math.round(cy) - half + y));
    mean += data[y * size + x] = g.data[py * g.width + px];
  }
  mean /= data.length;
  let energy = 1e-6;
  for (let i = 0; i < data.length; i++) { data[i] -= mean; energy += data[i] ** 2; }
  const k = 1 / Math.sqrt(energy);
  for (let i = 0; i < data.length; i++) data[i] *= k;
  return { size, data };
}
const alike = (a: Patch, b: Patch) => { let s = 0; for (let i = 0; i < a.data.length; i++) s += a.data[i] * b.data[i]; return s; };

/**
 * 跟著畫面上的一塊圖案走。比對時同時參考一開始的樣子和最近的樣子：
 * 只看最近的會越跟越偏，只看一開始的則一轉身就跟丟。
 */
export class Tracker {
  private first: Patch;
  private recent: Patch;
  private speed = { x: 0, y: 0 };
  constructor(g: Gray, public x: number, public y: number, private half = 9) { this.first = this.recent = take(g, x, y, half); }

  /** 回傳 false 表示這一格找不到，位置停在原處。 */
  step(g: Gray, reach = 14): boolean {
    const [gx, gy] = [this.x + this.speed.x, this.y + this.speed.y];
    let best = { score: -1, x: this.x, y: this.y };
    const test = (x: number, y: number) => {
      if (x < 0 || y < 0 || x >= g.width || y >= g.height) return;
      const p = take(g, x, y, this.half);
      const score = alike(p, this.recent) * 0.55 + alike(p, this.first) * 0.45;
      if (score > best.score) best = { score, x, y };
    };
    for (let dy = -reach; dy <= reach; dy += 2) for (let dx = -reach; dx <= reach; dx += 2) test(gx + dx, gy + dy);
    const { x, y } = best;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) test(x + dx, y + dy);
    if (best.score < 0.65) { this.speed = { x: 0, y: 0 }; return false; }
    this.speed = { x: (best.x - this.x) * 0.7, y: (best.y - this.y) * 0.7 };
    this.x = best.x;
    this.y = best.y;
    if (best.score > 0.8) this.recent = take(g, this.x, this.y, this.half);
    return true;
  }
}

/** 前後平均，去掉一格一格的抖動。 */
export function smooth(values: number[], radius: number): number[] {
  return values.map((_, i) => {
    let [sum, weight] = [0, 0];
    for (let k = -radius; k <= radius; k++) {
      const v = values[Math.min(values.length - 1, Math.max(0, i + k))];
      const w = radius + 1 - Math.abs(k);
      sum += v * w;
      weight += w;
    }
    return sum / weight;
  });
}

/** 拿掉幾乎落在直線上的點，留下的關鍵影格才好編輯。 */
export function thin(points: { time: Micros; x: number; y: number }[], tolerance: number): Keyframe[] {
  const keep = new Set([0, points.length - 1]);
  const walk = (a: number, b: number) => {
    let [far, at] = [0, -1];
    for (let i = a + 1; i < b; i++) {
      const t = (points[i].time - points[a].time) / (points[b].time - points[a].time);
      const s = t * t * (3 - 2 * t);
      const gap = Math.hypot(points[a].x + (points[b].x - points[a].x) * s - points[i].x, points[a].y + (points[b].y - points[a].y) * s - points[i].y);
      if (gap > far) [far, at] = [gap, i];
    }
    if (far > tolerance) { keep.add(at); walk(a, at); walk(at, b); }
  };
  if (points.length > 1) walk(0, points.length - 1);
  return [...keep].filter((i) => points[i]).sort((a, b) => a - b).map((i) => ({ time: points[i].time, values: { x: points[i].x, y: points[i].y } }));
}
