import { expect, it } from 'vitest';
import { type Gray, Tracker, smooth, thin } from '../src/core/track';

function scene(cx: number, cy: number, noise = 0, seed = 1): Gray {
  const [width, height] = [160, 90];
  const data = new Uint8Array(width * height);
  let r = seed;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    r = (r * 1103515245 + 12345) & 0x7fffffff;
    const d = Math.hypot(x - cx, y - cy);
    const target = d < 9 ? 200 + 40 * Math.sin(x - cx) * Math.cos((y - cy) * 0.7) : 90 + 30 * Math.sin(x * 0.21) + 20 * Math.cos(y * 0.3);
    data[y * width + x] = Math.max(0, Math.min(255, target + ((r >> 16) % 100 / 100 - 0.5) * noise));
  }
  return { width, height, data };
}
it('跟著移動的目標，有雜訊也不會跑掉', () => {
  const at = (i: number) => [30 + i * 1.8, 45 + 18 * Math.sin(i / 8)] as const;
  const t = new Tracker(scene(...at(0)), ...at(0));
  for (let i = 1; i < 55; i++) {
    expect(t.step(scene(...at(i), 40, i))).toBe(true);
    expect(Math.hypot(t.x - at(i)[0], t.y - at(i)[1])).toBeLessThan(2.5);
  }
});
it('目標消失時說找不到', () => {
  const t = new Tracker(scene(80, 45), 80, 45);
  const flat = scene(-100, -100);
  flat.data.fill(90);
  expect(t.step(flat)).toBe(false);
  expect([t.x, t.y]).toEqual([80, 45]);
});
it('關鍵影格精簡後仍貼近原本的路徑', () => {
  const p = Array.from({ length: 100 }, (_, i) => ({ time: i * 1e5, x: i < 50 ? 0.2 : 0.8, y: 0.5 }));
  const k = thin(p, 0.01);
  expect(k.length).toBeLessThan(8);
  expect(k[0].values.x).toBe(0.2);
  expect(k.at(-1)!.values.x).toBe(0.8);
  expect(smooth([0, 0, 9, 0, 0], 1)).toEqual([0, 2.25, 4.5, 2.25, 0]);
});
