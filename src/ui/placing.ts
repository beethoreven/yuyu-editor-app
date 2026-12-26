import { setKeyframe, transformAt } from '../core/keyframes';
import type { Anchor, Project, Transform } from '../core/model';
import { canvasSize, centerOf, placedText, pointOf, sceneAt } from '../core/scene';
import { captionTrackOf, editCaptionTrack } from '../core/tracks';
import { STICKER_SIZE } from '../engine/stickers';
import { drawText } from '../engine/text';
import { captions } from './actions';
import { animated } from './extraPanels';
import type { Editor } from './store';

export interface Box { id: string; type: 'clip' | 'item'; transform: Transform; width: number; height: number }
/** 這一刻畫面上每個可以直接拖的東西，後面的疊在上面。transform 的位置一律是中心。 */
export function boxes(p: Project, time: number, width: number, height: number): Box[] {
  const scene = sceneAt(p, time);
  const out: Box[] = [];
  const fit = (id: string, k: number) => {
    const m = p.media[id];
    const s = Math.min(width / m.width, height / m.height) * k;
    return { width: m.width * s, height: m.height * s };
  };
  if (scene.base) { const l = scene.base.to ?? scene.base.from; out.push({ id: l.key, type: 'clip', transform: l.transform, ...fit(l.clip.mediaId, 1) }); }
  for (const x of scene.above) {
    if (x.type === 'overlay') {
      const item = p.items.find((i) => i.type === 'overlay' && i.clip.id === x.layer.key)!;
      out.push({ id: item.id, type: 'item', transform: x.layer.transform, ...fit(x.layer.clip.mediaId, 0.4) });
    } else if (x.type === 'sticker') {
      const s = x.sticker;
      const m = s.assetId.startsWith('media:') ? p.media[s.assetId.slice(6)] : undefined;
      const [w, h] = m ? [m.width, m.height] : [1, 1];
      const k = (STICKER_SIZE * Math.min(width, height)) / Math.max(w, h);
      out.push({ id: s.key, type: 'item', transform: s.transform, width: w * k, height: h * k });
    } else if (x.type === 'text') {
      const c = drawText(x.text, width, height)?.canvas;
      if (c) out.push({ id: x.text.key, type: 'item', transform: placedText(x.text, c, { width, height }), width: c.width, height: c.height });
    }
  }
  return out;
}

export interface Placing {
  anchor: Anchor;
  /** 基準點的坐標和東西的大小，單位是 1080p 畫面的像素。 */
  x: number; y: number; width: number; height: number;
  canvas: { width: number; height: number };
  set(point: { x?: number; y?: number }, anchor?: Anchor): void;
  setAnchor(anchor: Anchor): void;
}
const POSITION = 'position';

/** 選到的字幕、文字、貼紙或畫中畫在哪裡。沒選東西時是目前那一組字幕。 */
export function placingOf(e: Editor, time: number): Placing | undefined {
  const p = e.project;
  const item = e.item ?? (e.selection ? undefined : captions(e).find((c) => time < c.start + c.duration && c.text.trim()) ?? captions(e).find((c) => c.text.trim()));
  if (!item || item.type === 'music' || item.type === 'voice' || item.type === 'effect') return undefined;
  const canvas = canvasSize(p, 1080);
  const { width: W, height: H } = canvas;
  const at = Math.max(item.start, Math.min(item.start + item.duration - 1, time));
  const box = boxes(p, at, W, H).find((b) => b.id === item.id);
  if (item.type === 'caption') {
    const track = captionTrackOf(p, item)!;
    const [width, height] = [box?.width ?? 0, box?.height ?? 0];
    const save = (x: number, y: number, anchor: Anchor) => e.edit((q) => editCaptionTrack(q, track.id, { position: { x: x / W, y: y / H }, anchor }), POSITION);
    const [x, y] = [track.position.x * W, track.position.y * H];
    return {
      anchor: track.anchor, x, y, width, height, canvas,
      set: (to, anchor = track.anchor) => save(to.x ?? x, to.y ?? y, anchor),
      setAnchor: (anchor) => {
        const size = { x: width, y: height };
        const point = pointOf(centerOf({ x, y }, size, track.anchor), size, anchor);
        save(Math.round(point.x), Math.round(point.y), anchor);
        e.settle();
      },
    };
  }
  const target = animated(e);
  if (!box || !target) return undefined;
  const t = transformAt(target.transform, target.keyframes, Math.max(0, time - target.start));
  const size = { x: box.width * t.scale, y: box.height * t.scale };
  const point = pointOf({ x: t.x * W, y: t.y * H }, size, e.anchor);
  return {
    anchor: e.anchor, ...point, width: size.x, height: size.y, canvas,
    set: (to, anchor = e.anchor) => {
      const center = centerOf({ x: to.x ?? point.x, y: to.y ?? point.y }, size, anchor);
      if (anchor !== e.anchor) e.setAnchor(anchor);
      moveTo(e, time, { ...t, x: center.x / W, y: center.y / H }, POSITION);
    },
    setAnchor: e.setAnchor,
  };
}

/** 已經有關鍵影格時，移動就是改這個時間點的樣子。 */
export function moveTo(e: Editor, time: number, t: Transform, tag: string): void {
  const target = animated(e);
  if (!target) return;
  if (!target.keyframes.length) { target.set({ transform: t }, tag); return; }
  const local = Math.max(0, time - target.start);
  const near = target.keyframes.find((k) => Math.abs(k.time - local) < 25_000)?.time ?? local;
  const { flip: _, ...values } = t;
  target.set({ keyframes: setKeyframe(target.keyframes, near, values) }, tag);
}

/** 拖曳放開的位置對齊到整數像素，坐標才不會有小數。剛好置中的維持置中。 */
export function wholePixels(center: { x: number; y: number }, size: { x: number; y: number }, anchor: Anchor, canvas: { width: number; height: number }): { x: number; y: number } {
  const point = pointOf(center, size, anchor);
  const whole = centerOf({ x: Math.round(point.x * canvas.width) / canvas.width, y: Math.round(point.y * canvas.height) / canvas.height }, size, anchor);
  return { x: center.x === 0.5 ? 0.5 : whole.x, y: center.y === 0.5 ? 0.5 : whole.y };
}
