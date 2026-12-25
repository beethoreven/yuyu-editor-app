import type { Micros } from './model';

/** 座標都是相對畫面的 0 到 1；半徑以畫面高度為單位。 */
export interface Face {
  center: [number, number]; axes: [number, number]; angle: number;
  eyes: [number, number][]; eye: number; nose: [number, number]; mouth: [number, number]; mouthWidth: number;
  cheeks: [number, number][]; jaws: [number, number][]; chin: [number, number];
}
export interface FaceTrack { from: Micros; to: Micros; frames: { time: Micros; faces: Face[] }[] }

export interface Beauty {
  location: string; from: Micros; to: Micros;
  white: number; smooth: number; rosy: number; slim: number; jaw: number; chin: number; eyes: number; nose: number; mouth: number;
}
export type BeautyKey = Exclude<keyof Beauty, 'location' | 'from' | 'to'>;
export const BEAUTY: Record<BeautyKey, { name: string; group: '膚質' | '臉型' | '五官'; both?: boolean }> = {
  white: { name: '美白', group: '膚質' }, smooth: { name: '磨皮', group: '膚質' }, rosy: { name: '紅潤', group: '膚質' },
  slim: { name: '瘦臉', group: '臉型', both: true }, jaw: { name: '下顎', group: '臉型', both: true }, chin: { name: '下巴長短', group: '臉型', both: true },
  eyes: { name: '眼睛大小', group: '五官', both: true }, nose: { name: '鼻子寬窄', group: '五官', both: true }, mouth: { name: '嘴巴大小', group: '五官', both: true },
};
export const PLAIN: Record<BeautyKey, number> = { white: 0, smooth: 0, rosy: 0, slim: 0, jaw: 0, chin: 0, eyes: 0, nose: 0, mouth: 0 };
export const NATURAL: Record<BeautyKey, number> = { ...PLAIN, white: 0.25, smooth: 0.45, rosy: 0.2, slim: 0.15, eyes: 0.12 };

type Point = { x: number; y: number };
/** MediaPipe 的 478 個點挑出要用的幾個。ratio 是畫面寬除以高。 */
export function toFace(p: Point[], ratio: number): Face {
  const at = (i: number): [number, number] => [p[i].x, p[i].y];
  const middle = (...ids: number[]): [number, number] => [ids.reduce((s, i) => s + p[i].x, 0) / ids.length, ids.reduce((s, i) => s + p[i].y, 0) / ids.length];
  const gap = (a: number, b: number) => Math.hypot((p[a].x - p[b].x) * ratio, p[a].y - p[b].y);
  return {
    center: middle(10, 152, 234, 454), axes: [gap(234, 454) / 2, gap(10, 152) / 2], angle: Math.atan2(p[152].x * ratio - p[10].x * ratio, p[152].y - p[10].y),
    eyes: [middle(33, 133, 159, 145), middle(263, 362, 386, 374)], eye: (gap(33, 133) + gap(263, 362)) / 2,
    nose: middle(1, 98, 327), mouth: middle(61, 291, 0, 17), mouthWidth: gap(61, 291), cheeks: [at(234), at(454)], jaws: [at(172), at(397)], chin: at(152),
  };
}

const mix = (a: number, b: number, t: number) => a + (b - a) * t;
function blend(a: unknown, b: unknown, t: number): unknown {
  if (typeof a === 'number') return mix(a, b as number, t);
  if (Array.isArray(a)) return a.map((v, i) => blend(v, (b as unknown[])[i], t));
  return Object.fromEntries(Object.entries(a as object).map(([k, v]) => [k, blend(v, (b as Record<string, unknown>)[k], t)]));
}
/** 兩格之間補間；臉的數量不同時用比較近的那格，不把不同人的臉混在一起。 */
export function facesAt(track: FaceTrack, time: Micros): Face[] {
  const { frames } = track;
  const after = frames.findIndex((f) => f.time > time);
  const [a, b] = [frames[after < 0 ? frames.length - 1 : Math.max(0, after - 1)], frames[after < 0 ? frames.length - 1 : after]];
  if (!a) return [];
  if (a === b || b.time <= a.time) return a.faces;
  const t = Math.min(1, Math.max(0, (time - a.time) / (b.time - a.time)));
  const far = (x: Face, y: Face) => Math.hypot(x.center[0] - y.center[0], x.center[1] - y.center[1]) > 0.15;
  if (a.faces.length !== b.faces.length || a.faces.some((f, i) => far(f, b.faces[i]))) return t < 0.5 ? a.faces : b.faces;
  return a.faces.map((f, i) => blend(f, b.faces[i], t) as Face);
}
/** 前後三格平均，臉型調整才不會跟著偵測誤差抖動。 */
export function steady(track: FaceTrack): FaceTrack {
  return { ...track, frames: track.frames.map((f, i) => {
    const [a, b] = [track.frames[i - 1], track.frames[i + 1]];
    if (!a || !b || a.faces.length !== f.faces.length || b.faces.length !== f.faces.length) return f;
    return { ...f, faces: f.faces.map((face, k) => blend(face, blend(a.faces[k], b.faces[k], 0.5), 0.5) as Face) };
  }) };
}

export const MAX_FACES = 3;
export const MAX_WARPS = 24;
/** 每個變形：中心、半徑、放大倍率、推移方向。半徑外完全不動。 */
export function warps(faces: Face[], b: Beauty): Float32Array {
  const out: number[] = [];
  const add = (c: [number, number], radius: number, zoom: number, dx = 0, dy = 0) => { if (zoom || dx || dy) out.push(c[0], c[1], radius, zoom, dx, dy); };
  for (const f of faces.slice(0, MAX_FACES)) {
    const [w] = f.axes;
    const toward = (c: [number, number], k: number): [number, number] => { const [x, y] = [f.center[0] - c[0], f.center[1] - c[1]]; const n = Math.hypot(x, y) || 1; return [(x / n) * w * k, (y / n) * w * k]; };
    for (const c of f.eyes) add(c, f.eye * 1.15, b.eyes * 0.28);
    for (const c of f.cheeks) add(c, w * 0.95, 0, ...toward(c, b.slim * 0.22));
    for (const c of f.jaws) add(c, w * 0.75, 0, ...toward(c, b.jaw * 0.2));
    add(f.nose, w * 0.38, -b.nose * 0.25);
    add(f.mouth, f.mouthWidth * 0.95, b.mouth * 0.22);
    add(f.chin, w * 0.7, 0, Math.sin(f.angle) * b.chin * w * 0.18, Math.cos(f.angle) * b.chin * w * 0.18);
  }
  return Float32Array.from(out.slice(0, MAX_WARPS * 6));
}
