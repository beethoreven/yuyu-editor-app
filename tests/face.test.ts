import { expect, it } from 'vitest';
import { type Face, type FaceTrack, PLAIN, facesAt, steady, warps } from '../src/core/face';

const face = (x: number): Face => ({ center: [x, 0.5], axes: [0.1, 0.15], angle: 0, eyes: [[x - 0.03, 0.45], [x + 0.03, 0.45]], eye: 0.04, nose: [x, 0.5], mouth: [x, 0.57], mouthWidth: 0.05, cheeks: [[x - 0.1, 0.5], [x + 0.1, 0.5]], jaws: [[x - 0.07, 0.6], [x + 0.07, 0.6]], chin: [x, 0.65] });
const track = (...x: number[][]): FaceTrack => ({ from: 0, to: 1e6, frames: x.map((f, i) => ({ time: i * 1e5, faces: f.map(face) })) });
const beauty = { ...PLAIN, location: '', from: 0, to: 1 };

it('兩格之間補間，換人或人數不同時不混在一起', () => {
  expect(facesAt(track([0.4], [0.5]), 5e4)[0].center[0]).toBeCloseTo(0.45);
  expect(facesAt(track([0.2], [0.8]), 4e4)[0].center[0]).toBe(0.2);
  expect(facesAt(track([0.2], []), 9e4)).toEqual([]);
  expect(facesAt(track([0.4], [0.5]), 9e9)[0].center[0]).toBe(0.5);
  expect(facesAt(track(), 0)).toEqual([]);
});
it('偵測的抖動會變小', () => {
  const s = steady(track([0.5], [0.52], [0.5]));
  expect(s.frames[1].faces[0].center[0]).toBeCloseTo(0.51);
});
it('沒有調整就沒有變形；瘦臉往臉中間推', () => {
  expect(warps([face(0.5)], beauty)).toHaveLength(0);
  const w = warps([face(0.5)], { ...beauty, slim: 1 });
  expect(w).toHaveLength(12);
  expect(w[4]).toBeGreaterThan(0);
  expect(w[10]).toBeLessThan(0);
});
