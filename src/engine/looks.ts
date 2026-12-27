import { isOwn } from './own';

export type Rgb = [number, number, number];
const clamp = (n: number) => Math.min(1, Math.max(0, n));
const luma = ([r, g, b]: Rgb) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const saturate = (c: Rgb, s: number): Rgb => { const l = luma(c); return c.map((v) => mix(l, v, s)) as Rgb; };
const curve = (c: Rgb, k: number): Rgb => c.map((v) => mix(v, v * v * (3 - 2 * v), k)) as Rgb;
const lift = (c: Rgb, low: Rgb, high: Rgb): Rgb => c.map((v, i) => low[i] + v * (high[i] - low[i])) as Rgb;
/** 暗部和亮部各染一點顏色。 */
const split = (c: Rgb, dark: Rgb, light: Rgb): Rgb => { const l = luma(c); return c.map((v, i) => v + mix(dark[i], light[i], l)) as Rgb; };

export interface Filter { name: string; apply(c: Rgb): Rgb }
/** 內建的濾鏡。每個都是一個顏色對顏色的函式，用到時算成 LUT。查詢一律用 filterOf。 */
export const FILTERS: Record<string, Filter> = {
  daylight: { name: '日光', apply: (c) => split(saturate(c.map((v) => v ** 0.88) as Rgb, 1.08), [0, 0, 0], [0.03, 0.015, -0.02]) },
  milk: { name: '奶油', apply: (c) => lift(saturate(c.map((v) => v ** 0.82) as Rgb, 0.86), [0.05, 0.04, 0.03], [1, 0.985, 0.95]) },
  peach: { name: '蜜桃', apply: (c) => split(saturate(c.map((v) => v ** 0.9) as Rgb, 1.05), [0.03, 0, 0.015], [0.04, 0, 0]) },
  fresh: { name: '清新', apply: (c) => split(saturate(c.map((v) => v ** 0.9) as Rgb, 1.1), [-0.01, 0.015, 0.025], [-0.02, 0.015, 0.02]) },
  film: { name: '底片', apply: (c) => lift(split(curve(saturate(c, 0.88), 0.35), [0, 0.02, 0.03], [0.04, 0.015, -0.03]), [0.04, 0.045, 0.05], [0.98, 0.965, 0.93]) },
  sunset: { name: '夕陽', apply: (c) => split(curve(saturate(c, 1.12), 0.25), [0.02, -0.01, 0.03], [0.07, 0.015, -0.07]) },
  forest: { name: '森林', apply: (c) => split(curve(saturate(c, 0.92), 0.2), [-0.015, 0.02, 0], [0.01, 0.025, -0.03]) },
  evening: { name: '傍晚', apply: (c) => split(curve(saturate(c, 0.9), 0.3), [-0.01, 0, 0.05], [0.02, 0, 0.02]) },
  vivid: { name: '鮮明', apply: (c) => curve(saturate(c, 1.3), 0.3) },
  faded: { name: '舊照片', apply: (c) => lift(saturate(c, 0.6), [0.1, 0.085, 0.075], [0.96, 0.92, 0.84]) },
  mono: { name: '黑白', apply: (c) => { const l = luma(c); return [l, l, l]; } },
  noir: { name: '濃黑白', apply: (c) => curve(saturate(c, 0), 0.9) },
};

const own = new Map<string, Filter>();
let version = 0;
/** 自己匯入的濾鏡。id 不是 App 自己產生的格式就略過，內建的不會被換掉。 */
export function addOwnFilter(id: string, name: string, table: (c: Rgb) => Rgb): void { if (isOwn(id)) { own.set(id, { name, apply: table }); version++; } }
export function removeOwnFilter(id: string): void { if (own.delete(id)) version++; }
/** 專案檔裡的 id 可能是任何字串，不能直接拿去查物件：constructor 這類名稱會查到不該有的東西。 */
export const filterOf = (id: string | undefined): Filter | undefined => (id === undefined ? undefined : own.get(id) ?? (Object.hasOwn(FILTERS, id) ? FILTERS[id] : undefined));
/** 自己匯入的濾鏡有增減時會變。 */
export const filterVersion = (): number => version;

export const LUT_SIZE = 33;
export function bakeLut(apply: (c: Rgb) => Rgb): Uint8Array {
  const n = LUT_SIZE;
  const data = new Uint8Array(n ** 3 * 4);
  let at = 0;
  for (let b = 0; b < n; b++) for (let g = 0; g < n; g++) for (let r = 0; r < n; r++) {
    const c = apply([r / (n - 1), g / (n - 1), b / (n - 1)]);
    for (const v of c) data[at++] = Math.round(clamp(v) * 255);
    data[at++] = 255;
  }
  return data;
}

export interface Effect { name: string; glsl: string }
export const effectOf = (id: string): Effect | undefined => (Object.hasOwn(EFFECTS, id) ? EFFECTS[id] : undefined);
export const EFFECTS: Record<string, Effect> = {
  soft: { name: '柔光', glsl: `vec3 s = vec3(0); for (int x = -3; x <= 3; x++) for (int y = -3; y <= 3; y++) s += at(uv + vec2(x, y) * 0.004 * vec2(1, ratio)); s /= 49.0; vec3 c = at(uv); return mix(c, 1.0 - (1.0 - c) * (1.0 - s * 0.55), strength);` },
  blur: { name: '模糊', glsl: `vec3 s = vec3(0); for (int x = -4; x <= 4; x++) for (int y = -4; y <= 4; y++) s += at(uv + vec2(x, y) * 0.006 * strength * vec2(1, ratio)); return s / 81.0;` },
  shake: { name: '晃動', glsl: `vec2 o = vec2(sin(time * 37.0), cos(time * 29.0)) * 0.015 * strength; return at((uv - 0.5) * (1.0 - 0.05 * strength) + 0.5 + o);` },
  glow: { name: '漏光', glsl: `float a = smoothstep(0.75, 0.0, distance(uv, vec2(0.95 + 0.1 * sin(time), 0.7 + 0.2 * cos(time * 0.7)))); return at(uv) + vec3(1.0, 0.45, 0.15) * a * 0.7 * strength;` },
  rgb: { name: '色彩分離', glsl: `vec2 o = vec2(0.012 * strength * (0.6 + 0.4 * sin(time * 8.0)), 0); return vec3(at(uv + o).r, at(uv).g, at(uv - o).b);` },
  old: { name: '老電影', glsl: `vec3 c = at(uv); float l = dot(c, vec3(0.3, 0.6, 0.1)); vec3 s = l * vec3(1.05, 0.92, 0.72); float n = rand(uv + fract(floor(time * 16.0) * 0.137)) - 0.5; float line = step(0.9985, rand(vec2(floor(uv.x * 400.0), floor(time * 12.0)))); s += n * 0.16 + line * 0.25; s *= 1.0 - 0.7 * pow(distance(uv, vec2(0.5)) * 1.3, 3.0); return mix(c, s, strength);` },
  snow: { name: '飄雪', glsl: `vec3 c = at(uv); float s = 0.0; for (int i = 1; i <= 4; i++) { float k = float(i) * 5.0; vec2 p = vec2(uv.x / ratio, uv.y) * k + vec2(sin(time * 0.6 + k) * 0.4, time * (0.5 + 0.18 * float(i)) * 1.6); vec2 id = floor(p); vec2 f = fract(p) - 0.5 + (vec2(rand(id), rand(id + 7.0)) - 0.5) * 0.6; s += smoothstep(0.09, 0.02, length(f)) * step(0.45, rand(id + 3.0)); } return c + s * 0.85 * strength;` },
  vignette: { name: '暗角', glsl: `return at(uv) * mix(1.0, smoothstep(0.85, 0.25, distance(uv, vec2(0.5))), strength);` },
};
