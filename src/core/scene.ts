import { transformAt } from './keyframes';
import {
  type CaptionItem, type Clip, type Micros, type Motion, type OverlayItem, type Project, type StickerItem, type TextItem, type TextStyle, type Transform,
  defaultTransform,
} from './model';
import { clipDuration, layout, sourceTime } from './timeline';

/** 某一刻的畫面要畫什麼。預覽和輸出都只看這個結果，所以兩邊一定一致。 */
export interface Layer {
  key: string;
  clip: Clip;
  source: Micros;
  /** 下一刻會往前還是往後讀，倒放時是 -1。 */
  direction: 1 | -1;
  transform: Transform;
  blend: string;
}
export interface TextLayer { key: string; text: string; style: TextStyle; transform: Transform }
export interface StickerLayer { key: string; assetId: string; time: Micros; transform: Transform }
export interface Scene {
  base: { from: Layer; to?: Layer; transition?: { id: string; progress: number } } | undefined;
  effects: { id: string; strength: number; time: Micros; progress: number }[];
  overlays: Layer[];
  stickers: StickerLayer[];
  texts: TextLayer[];
}

export const MOTIONS: Record<string, { name: string; apply(t: Transform, hidden: number): Transform }> = {
  fade: { name: '淡入淡出', apply: (t, h) => ({ ...t, opacity: t.opacity * (1 - h) }) },
  zoom: { name: '放大出現', apply: (t, h) => ({ ...t, scale: t.scale * (1 - 0.4 * h), opacity: t.opacity * (1 - h) }) },
  shrink: { name: '縮小出現', apply: (t, h) => ({ ...t, scale: t.scale * (1 + 0.5 * h), opacity: t.opacity * (1 - h) }) },
  left: { name: '從左邊', apply: (t, h) => ({ ...t, x: t.x - h }) },
  right: { name: '從右邊', apply: (t, h) => ({ ...t, x: t.x + h }) },
  up: { name: '從上面', apply: (t, h) => ({ ...t, y: t.y - h }) },
  down: { name: '從下面', apply: (t, h) => ({ ...t, y: t.y + h }) },
  spin: { name: '旋轉', apply: (t, h) => ({ ...t, rotation: t.rotation - 180 * h, scale: t.scale * (1 - h), opacity: t.opacity * (1 - h) }) },
};
export const LOOPS: Record<string, { name: string; apply(t: Transform, phase: number): Transform }> = {
  breathe: { name: '呼吸', apply: (t, p) => ({ ...t, scale: t.scale * (1 + 0.06 * Math.sin(p * 2 * Math.PI)) }) },
  swing: { name: '搖擺', apply: (t, p) => ({ ...t, rotation: t.rotation + 8 * Math.sin(p * 2 * Math.PI) }) },
  float: { name: '漂浮', apply: (t, p) => ({ ...t, y: t.y + 0.015 * Math.sin(p * 2 * Math.PI) }) },
  blink: { name: '閃爍', apply: (t, p) => ({ ...t, opacity: t.opacity * (0.55 + 0.45 * Math.cos(p * 2 * Math.PI)) }) },
};

const easeOut = (t: number) => 1 - (1 - t) ** 3;

interface Moving { transform: Transform; keyframes: Clip['keyframes']; animateIn?: Motion; animateOut?: Motion; animateLoop?: Motion }
function moving(v: Moving, time: Micros, duration: Micros): Transform {
  let t = transformAt(v.transform, v.keyframes, time);
  const loop = v.animateLoop && LOOPS[v.animateLoop.id];
  if (loop) t = loop.apply(t, (time / v.animateLoop!.duration) % 1);
  const enter = v.animateIn && MOTIONS[v.animateIn.id];
  if (enter && time < v.animateIn!.duration) t = enter.apply(t, 1 - easeOut(time / v.animateIn!.duration));
  const leave = v.animateOut && MOTIONS[v.animateOut.id];
  const left = duration - time;
  if (leave && left < v.animateOut!.duration) t = leave.apply(t, 1 - easeOut(Math.max(0, left / v.animateOut!.duration)));
  return t;
}

const layer = (clip: Clip, offset: Micros, blend = 'normal'): Layer => ({
  key: clip.id, clip, source: sourceTime(clip, offset), direction: clip.reverse ? -1 : 1,
  transform: moving(clip, offset, clipDuration(clip)), blend,
});

export function sceneAt(p: Project, time: Micros): Scene {
  const slots = layout(p.clips);
  // 剛好在結尾時停在最後一格，不要變成黑畫面。
  const end = slots.at(-1)?.end ?? 0;
  const at = end && time >= end ? end - 1 : Math.max(0, time);
  const now = slots.filter((s) => at >= s.start && at < s.end);
  const scene: Scene = { base: undefined, effects: [], overlays: [], stickers: [], texts: [] };
  if (now.length) {
    const [a, b] = now;
    scene.base = { from: layer(a.clip, at - a.start) };
    if (b) {
      scene.base.to = layer(b.clip, at - b.start);
      scene.base.transition = { id: a.clip.transition!.id, progress: (at - b.start) / a.transition };
    }
  }
  for (const item of p.items) {
    const local = (end ? at : time) - item.start;
    if (local < 0 || local >= item.duration) continue;
    switch (item.type) {
      case 'effect':
        scene.effects.push({ id: item.effectId, strength: item.strength, time: local, progress: local / item.duration });
        break;
      case 'overlay': scene.overlays.push(overlay(item, local)); break;
      case 'sticker': scene.stickers.push(sticker(item, local)); break;
      case 'text': scene.texts.push(words(item, local)); break;
      case 'caption': scene.texts.push(caption(p, item)); break;
    }
  }
  return scene;
}
const overlay = (i: OverlayItem, t: Micros) => layer(i.clip, Math.min(t, clipDuration(i.clip) - 1), i.blend);
const sticker = (i: StickerItem, t: Micros): StickerLayer => ({ key: i.id, assetId: i.assetId, time: t, transform: moving(i, t, i.duration) });
const words = (i: TextItem, t: Micros): TextLayer => ({ key: i.id, text: i.text, style: i.style, transform: moving(i, t, i.duration) });
const caption = (p: Project, i: CaptionItem): TextLayer => ({
  key: i.id, text: i.text, style: i.style ?? p.captionStyle, transform: { ...defaultTransform(), ...p.captionPosition },
});

const RATIOS = { '1:1': 1, '4:5': 4 / 5, '4:3': 4 / 3, '3:4': 3 / 4, '16:9': 16 / 9, '9:16': 9 / 16 };

/** 短邊不超過 quality，長邊不超過對應的 16:9，寬高都是偶數（H.264 的要求）。 */
export function canvasSize(p: Project, quality: 720 | 1080): { width: number; height: number } {
  const first = p.clips[0] && p.media[p.clips[0].mediaId];
  const ratio = p.canvas.ratio === 'original' ? (first?.width ? first.width / first.height : 16 / 9) : RATIOS[p.canvas.ratio];
  const long = (quality * 16) / 9;
  const tall = Math.max(ratio, 1 / ratio);
  const short = Math.min(quality, long / tall);
  const even = (n: number) => Math.round(n / 2) * 2;
  return ratio >= 1 ? { width: even(short * ratio), height: even(short) } : { width: even(short), height: even(short / ratio) };
}
