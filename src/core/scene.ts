import { transformAt } from './keyframes';
import {
  type Anchor, type CaptionItem, type CaptionTrack, type Clip, type Item, type Micros, type Motion, type OverlayItem, type Project, type StickerItem, type TextItem, type TextStyle, type Transform,
  defaultTextStyle, defaultTransform, shadowReach,
} from './model';
import { captionTrackOf, isVisual } from './tracks';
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
/** 有 anchor 時，transform 的 x、y 是那一點的位置，不是中心。 */
export interface TextLayer { key: string; text: string; style: TextStyle; transform: Transform; anchor?: Anchor }
export interface StickerLayer { key: string; assetId: string; time: Micros; transform: Transform }
export interface Scene {
  base: { from: Layer; to?: Layer; transition?: { id: string; progress: number } } | undefined;
  /** 疊在影片上的東西，由下往上。特效會影響它下面的所有東西。 */
  above: (
    | { type: 'effect'; effect: EffectLayer } | { type: 'overlay'; layer: Layer } | { type: 'sticker'; sticker: StickerLayer } | { type: 'text'; text: TextLayer }
  )[];
}
export interface EffectLayer { id: string; strength: number; time: Micros }

const ANCHORS: Record<Anchor, [number, number]> = {
  topleft: [0, 0], top: [0.5, 0], topright: [1, 0], left: [0, 0.5], center: [0.5, 0.5], right: [1, 0.5], bottomleft: [0, 1], bottom: [0.5, 1], bottomright: [1, 1],
};
interface Point { x: number; y: number }
/** 某個東西的 anchor 那一點在哪裡。size 是它佔畫面的比例。 */
export const pointOf = (center: Point, size: Point, anchor: Anchor): Point => {
  const [a, b] = ANCHORS[anchor];
  return { x: center.x + (a - 0.5) * size.x, y: center.y + (b - 0.5) * size.y };
};
/** 反過來：anchor 那一點要放在 point 時，中心在哪裡。 */
export const centerOf = (point: Point, size: Point, anchor: Anchor): Point => {
  const [a, b] = ANCHORS[anchor];
  return { x: point.x - (a - 0.5) * size.x, y: point.y - (b - 0.5) * size.y };
};
/** 文字畫出來多大之後才知道中心在哪裡。 */
export const placedText = (t: TextLayer, size: { width: number; height: number }, canvas: { width: number; height: number }): Transform =>
  (t.anchor ? { ...t.transform, ...centerOf(t.transform, { x: size.width / canvas.width, y: size.height / canvas.height }, t.anchor) } : t.transform);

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

/** 只認自己列的動畫，專案檔裡寫了別的名稱就當作沒有動畫。 */
const pick = <T>(table: Record<string, T>, motion?: Motion): T | undefined => (motion && Object.hasOwn(table, motion.id) ? table[motion.id] : undefined);

interface Moving { transform: Transform; keyframes: Clip['keyframes']; animateIn?: Motion; animateOut?: Motion; animateLoop?: Motion }
function moving(v: Moving, time: Micros, duration: Micros): Transform {
  let t = transformAt(v.transform, v.keyframes, time);
  const loop = pick(LOOPS, v.animateLoop);
  if (loop) t = loop.apply(t, (time / v.animateLoop!.duration) % 1);
  const enter = pick(MOTIONS, v.animateIn);
  if (enter && time < v.animateIn!.duration) t = enter.apply(t, 1 - easeOut(time / v.animateIn!.duration));
  const leave = pick(MOTIONS, v.animateOut);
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
  const scene: Scene = { base: undefined, above: [] };
  if (now.length) {
    const [a, b] = now;
    scene.base = { from: layer(a.clip, at - a.start) };
    if (b) {
      scene.base.to = layer(b.clip, at - b.start);
      scene.base.transition = { id: a.clip.transition!.id, progress: (at - b.start) / a.transition };
    }
  }
  const order = new Map(p.tracks.map((t, i) => [t.id, i]));
  const level = (i: Item) => order.get((i.type === 'caption' ? captionTrackOf(p, i)?.id : 'track' in i ? i.track : undefined) ?? '') ?? p.tracks.length;
  const shown = p.items.filter(isVisual).filter((i) => { const t = (end ? at : time) - i.start; return t >= 0 && t < i.duration; });
  for (const item of shown.sort((a, b) => level(a) - level(b))) {
    const local = (end ? at : time) - item.start;
    switch (item.type) {
      case 'effect': scene.above.push({ type: 'effect', effect: { id: item.effectId, strength: item.strength, time: local } }); break;
      case 'overlay': scene.above.push({ type: 'overlay', layer: overlay(item, local) }); break;
      case 'sticker': scene.above.push({ type: 'sticker', sticker: sticker(item, local) }); break;
      case 'text': scene.above.push({ type: 'text', text: words(item, local) }); break;
      case 'caption': {
        const track = captionTrackOf(p, item);
        if (!track?.hidden) scene.above.push({ type: 'text', text: caption(item, track) });
      }
    }
  }
  return scene;
}
const overlay = (i: OverlayItem, t: Micros) => layer(i.clip, Math.min(t, clipDuration(i.clip) - 1), i.blend);
const sticker = (i: StickerItem, t: Micros): StickerLayer => ({ key: i.id, assetId: i.assetId, time: t, transform: moving(i, t, i.duration) });
const words = (i: TextItem, t: Micros): TextLayer => ({ key: i.id, text: i.text, style: i.style, transform: moving(i, t, i.duration) });
const caption = (i: CaptionItem, track: CaptionTrack | undefined): TextLayer => ({
  key: i.id, text: i.text, style: i.style ?? track?.style ?? defaultTextStyle(), transform: { ...defaultTransform(), ...track?.position }, anchor: track?.anchor ?? 'center',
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

type Raw = Record<string, any>;
/** 第 2 版的字幕框把陰影也算進去，現在只算字和底色。基準點往內移同樣的距離，畫面才會和以前一樣。 */
export function captionBoxFromVersion2(raw: Raw): Raw {
  if (!Array.isArray(raw.tracks) || !Array.isArray(raw.clips) || !raw.media || !raw.canvas) return raw;
  const { width, height } = canvasSize(raw as Project, 1080);
  const inward = (t: CaptionTrack): CaptionTrack => {
    const reach = shadowReach(t.style) * t.style.size * Math.min(width, height);
    const [a, b] = ANCHORS[t.anchor];
    return reach ? { ...t, position: { x: t.position.x - ((a - 0.5) * 2 * reach) / width, y: t.position.y - ((b - 0.5) * 2 * reach) / height } } : t;
  };
  return { ...raw, tracks: raw.tracks.map((t) => (t.kind === 'caption' ? inward(t) : t)) };
}
