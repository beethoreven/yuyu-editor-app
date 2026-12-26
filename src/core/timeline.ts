import { transformAt } from './keyframes';
import { type Clip, type Item, type Keyframe, type Micros, type Project, SECOND, newId } from './model';

export const MIN_DURATION: Micros = SECOND / 10;

export const clipDuration = (c: Clip): Micros => Math.round((c.out - c.in) / c.speed);

export interface Slot { clip: Clip; index: number; start: Micros; end: Micros; transition: Micros }

/** 轉場不能比相鄰兩段的一半還長，否則前後兩個轉場會撞在一起。 */
export function transitionLength(a: Clip, b: Clip | undefined): Micros {
  if (!a.transition || !b) return 0;
  return Math.max(0, Math.min(a.transition.duration, Math.floor(clipDuration(a) / 2), Math.floor(clipDuration(b) / 2)));
}

export function layout(clips: Clip[]): Slot[] {
  let start = 0;
  return clips.map((clip, index) => {
    const end = start + clipDuration(clip);
    const transition = transitionLength(clip, clips[index + 1]);
    const slot = { clip, index, start, end, transition };
    start = end - transition;
    return slot;
  });
}

export function totalDuration(p: Project): Micros {
  const main = layout(p.clips).at(-1)?.end ?? 0;
  // 有畫面時以主軌為準，配樂比較長也不會多出一段黑畫面。
  return main || p.items.reduce((m, i) => Math.max(m, i.start + i.duration), 0);
}

/** 轉場重疊時回傳後面那段，和使用者在時間軸上看到的一致。 */
export function slotAt(slots: Slot[], time: Micros): Slot | undefined {
  for (let i = slots.length - 1; i >= 0; i--)
    if (time >= slots[i].start && time < slots[i].end) return slots[i];
  return undefined;
}

/** 時間軸位置（從片段開頭算起）對應到素材的時間。 */
export function sourceTime(c: Clip, offset: Micros): Micros {
  if (c.freezeAt !== undefined) return c.freezeAt;
  const moved = Math.round(offset * c.speed);
  return c.reverse ? c.out - moved : c.in + moved;
}

const offsetOf = (c: Clip, position: Micros): Micros =>
  Math.round((c.reverse ? c.out - position : position - c.in) / c.speed);
/** 錨點用的位置：定格片段沒有素材時間可用，改用 in/out 的區間。 */
const positionAt = (c: Clip, offset: Micros): Micros =>
  c.reverse ? c.out - Math.round(offset * c.speed) : c.in + Math.round(offset * c.speed);

/** 新片段的 id 對應到它是從哪個片段切出來的。 */
type Lineage = Record<string, string>;
const TINY: Micros = SECOND / 20;

/** 把關鍵影格往前移；超出頭尾的保留（時間可以是負的），動畫曲線才會和原本完全一樣。 */
export const shiftKeys = (keyframes: Keyframe[], by: Micros): Keyframe[] => (by ? keyframes.map((k) => ({ ...k, time: k.time - by })) : keyframes);
export function shiftItemKeys(item: Item, by: Micros): Item {
  if (!by) return item;
  if ('keyframes' in item) return { ...item, keyframes: shiftKeys(item.keyframes, by) };
  if (item.type === 'overlay') return { ...item, clip: { ...item.clip, keyframes: shiftKeys(item.clip.keyframes, by) } };
  return item;
}

/**
 * 主軌改變後，把其他軌的東西搬到同一格畫面的新位置。
 * 做法是把每個東西蓋住的那幾段素材找出來，看它們在新的主軌上落在哪裡。
 * 對應的畫面整段被剪掉時一起拿掉；配樂是鋪在整支影片下面的，不跟著動。
 */
function follow(before: Project, clips: Clip[], lineage: Lineage = {}): Project {
  const oldSlots = layout(before.clips);
  const newSlots = layout(clips);
  const oldEnd = oldSlots.at(-1)?.end ?? 0;

  /** 舊時間軸的 [from, to) 現在在哪裡。cut 是這一段開頭被剪掉多少。 */
  const trace = (from: Micros, to: Micros) => {
    const found: { start: Micros; end: Micros; cut: Micros }[] = [];
    for (const old of oldSlots) {
      const [a, b] = [Math.max(from, old.start), Math.min(to, old.end)];
      if (b <= a) continue;
      const ends = [positionAt(old.clip, a - old.start), positionAt(old.clip, b - old.start)];
      const [low, high] = [Math.min(...ends), Math.max(...ends)];
      for (const now of newSlots) {
        if (now.clip.id !== old.clip.id && lineage[now.clip.id] !== old.clip.id) continue;
        const [x, y] = [Math.max(low, now.clip.in), Math.min(high, now.clip.out)];
        if (y <= x) continue;
        const times = [now.start + offsetOf(now.clip, x), now.start + offsetOf(now.clip, y)];
        const first = old.start + offsetOf(old.clip, old.clip.reverse ? y : x);
        found.push({ start: Math.min(...times), end: Math.max(...times), cut: Math.max(0, first - from) });
      }
    }
    return found;
  };

  const items: Item[] = [];
  for (const item of before.items) {
    const end = item.start + item.duration;
    if (item.type === 'music' || item.start >= oldEnd) { items.push(item); continue; }
    const pieces = trace(item.start, Math.min(end, oldEnd));
    if (!pieces.length) continue;
    const first = pieces.reduce((a, b) => (b.cut < a.cut ? b : a));
    if (item.type === 'voice' || item.type === 'overlay') { items.push({ ...item, start: first.start }); continue; }
    // 中間沒有空隙就是同一段，長度跟著畫面走；被拆散時留在開頭那段的位置，長度不變。
    const sorted = [...pieces].sort((a, b) => a.start - b.start);
    let reach = sorted[0].end;
    const whole = sorted.every((s) => { const joined = s.start <= reach + 1000; reach = Math.max(reach, s.end); return joined; });
    const start = whole ? sorted[0].start : first.start;
    const duration = whole ? reach - start + Math.max(0, end - oldEnd) : item.duration;
    if (duration < TINY && duration < item.duration) continue;
    items.push(shiftItemKeys({ ...item, start, duration }, first.cut));
  }
  return { ...before, clips, items };
}
/** 一次換掉好幾個片段的設定（例如套用主題），其他軌一起跟上。片段的 id 不能變。 */
export const replaceClips = (p: Project, clips: Clip[]): Project => follow(p, clips);

const find = (p: Project, id: string) => {
  const index = p.clips.findIndex((c) => c.id === id);
  if (index < 0) throw new Error(`找不到片段 ${id}`);
  return { index, clip: p.clips[index] };
};
const splice = (clips: Clip[], index: number, remove: number, ...add: Clip[]) => clips.toSpliced(index, remove, ...add);

export const insertClips = (p: Project, index: number, clips: Clip[]): Project => follow(p, splice(p.clips, index, 0, ...clips));

export const removeClip = (p: Project, id: string): Project => follow(p, p.clips.filter((c) => c.id !== id));

export function moveClip(p: Project, id: string, to: number): Project {
  const { index, clip } = find(p, id);
  return index === to ? p : follow(p, splice(splice(p.clips, index, 1), to, 0, clip));
}

export function duplicateClip(p: Project, id: string): Project {
  const { index, clip } = find(p, id);
  return follow(p, splice(p.clips, index + 1, 0, { ...clip, id: newId() }));
}

/** 只改外觀或聲音等不影響長度的欄位也可以走這裡。 */
export function updateClip(p: Project, id: string, change: Partial<Clip>): Project {
  const { index, clip } = find(p, id);
  const next = { ...clip, ...change, id };
  if (next.out - next.in < MIN_DURATION * next.speed) throw new Error('片段太短');
  const stretched = next.in !== clip.in || next.out !== clip.out || next.speed !== clip.speed || next.reverse !== clip.reverse;
  // 照片沒有「素材的哪一格」，拉長縮短時關鍵影格留在原本的時間。
  if (stretched && !change.keyframes && clip.keyframes.length && clip.freezeAt === undefined && p.media[clip.mediaId]?.kind !== 'image')
    next.keyframes = clip.keyframes.map((k) => ({ ...k, time: offsetOf(next, positionAt(clip, k.time)) })).sort((a, b) => a.time - b.time);
  const clips = splice(p.clips, index, 1, next);
  const moved = next.in !== clip.in || next.out !== clip.out || next.speed !== clip.speed
    || next.reverse !== clip.reverse || next.transition !== clip.transition;
  return moved ? follow(p, clips) : { ...p, clips };
}

/** 其他片段都換成這一段在 offset 那一刻的位置、大小、角度和左右翻轉，它們自己的關鍵影格就用不到了。 */
export function matchFraming(p: Project, id: string, offset: Micros): Project {
  const { clip } = find(p, id);
  const { opacity: _, ...framing } = transformAt(clip.transform, clip.keyframes, offset);
  return { ...p, clips: p.clips.map((c) => (c.id === id ? c : { ...c, transform: { ...c.transform, ...framing }, keyframes: [] })) };
}

/** 把片段切成兩半；切點太靠近頭尾時回傳 undefined。 */
export function cut(clip: Clip, offset: Micros): [Clip, Clip] | undefined {
  const length = clipDuration(clip);
  if (offset < MIN_DURATION || length - offset < MIN_DURATION) return undefined;
  const position = positionAt(clip, offset);
  const left: Clip = { ...clip, fadeOut: 0, animateOut: undefined, transition: undefined, ...(clip.before && { before: { ...clip.before, transition: undefined } }) };
  const right: Clip = { ...clip, id: newId(), fadeIn: 0, animateIn: undefined };
  if (clip.reverse) { left.in = position; right.out = position; } else { left.out = position; right.in = position; }
  right.keyframes = shiftKeys(clip.keyframes, offset);
  return [left, right];
}

export function splitAt(p: Project, time: Micros): Project {
  const slot = slotAt(layout(p.clips), time);
  const parts = slot && cut(slot.clip, time - slot.start);
  if (!slot || !parts) return p;
  return follow(p, splice(p.clips, slot.index, 1, ...parts), { [parts[1].id]: slot.clip.id });
}

export function deleteLeft(p: Project, time: Micros): Project {
  const slot = slotAt(layout(p.clips), time);
  const parts = slot && cut(slot.clip, time - slot.start);
  if (!slot || !parts) return p;
  return follow(p, splice(p.clips, slot.index, 1, { ...parts[1], id: slot.clip.id }));
}

export function deleteRight(p: Project, time: Micros): Project {
  const slot = slotAt(layout(p.clips), time);
  const parts = slot && cut(slot.clip, time - slot.start);
  if (!slot || !parts) return p;
  return follow(p, splice(p.clips, slot.index, 1, parts[0]));
}

/** 在播放位置插入一段停住的畫面。 */
export function freezeAt(p: Project, time: Micros, duration: Micros = 3 * SECOND): Project {
  const slot = slotAt(layout(p.clips), time);
  if (!slot) return p;
  const still: Clip = {
    ...slot.clip, id: newId(), in: 0, out: duration, speed: 1, reverse: false, muted: true, fadeIn: 0, fadeOut: 0,
    freezeAt: sourceTime(slot.clip, time - slot.start), keyframes: [],
    transform: transformAt(slot.clip.transform, slot.clip.keyframes, time - slot.start), animateIn: undefined, animateOut: undefined, transition: undefined,
  };
  const parts = cut(slot.clip, time - slot.start);
  if (!parts) {
    const after = time - slot.start >= clipDuration(slot.clip) / 2;
    return follow(p, splice(p.clips, slot.index + (after ? 1 : 0), 0, still));
  }
  return follow(p, splice(p.clips, slot.index, 1, parts[0], still, parts[1]), { [parts[1].id]: slot.clip.id });
}

export interface Range { start: Micros; end: Micros }

/** 從整支影片剪掉幾段時間，用在刪除沒有聲音的段落。 */
export function removeRanges(p: Project, ranges: Range[]): Project {
  let current = p;
  for (const range of [...ranges].sort((a, b) => b.start - a.start)) {
    // 離片段邊緣太近切不開，就對齊到那個邊緣。
    const edges = layout(current.clips).flatMap((s) => [s.start, s.end]);
    const align = (t: Micros) => edges.find((e) => Math.abs(e - t) < MIN_DURATION) ?? t;
    const [start, end] = [align(range.start), align(range.end)];
    if (end <= start) continue;
    const split = splitAt(splitAt(current, end), start);
    const doomed = layout(split.clips).filter((s) => s.start >= start && s.end <= end).map((s) => s.clip.id);
    current = doomed.length ? follow(split, split.clips.filter((c) => !doomed.includes(c.id))) : current;
  }
  return current;
}

/** 可以吸附的位置；index 之後的片段會跟著移動，不能拿來吸。 */
export function snapPoints(p: Project, playhead: Micros, ignore?: string, index = Infinity): Micros[] {
  const points = [0, playhead];
  for (const s of layout(p.clips)) {
    if (s.index < index) points.push(s.start, s.end);
    else if (s.index === index) points.push(s.start);
  }
  for (const i of p.items) if (i.id !== ignore && (index === Infinity || i.type === 'music')) points.push(i.start, i.start + i.duration);
  return points;
}
export function snap(points: Micros[], time: Micros, distance: Micros): Micros {
  const best = points.reduce((a, b) => (Math.abs(b - time) < Math.abs(a - time) ? b : a));
  return Math.abs(best - time) <= distance ? best : time;
}
/** 切開其他軌上的東西；兩邊的影格和進出場動畫都要各自分好。 */
export function cutItem(item: Item, local: Micros): [Item, Item] {
  const right = shiftItemKeys({ ...item, id: newId(), start: item.start + local, duration: item.duration - local } as Item, local);
  const left = { ...item, duration: local } as Item;
  if ('animateOut' in left) left.animateOut = undefined;
  if ('animateIn' in right) right.animateIn = undefined;
  if ('clip' in item && 'clip' in left && 'clip' in right) {
    const { clip } = item;
    const amount = Math.round(local * clip.speed);
    const [a, b] = clip.reverse ? [{ in: clip.out - amount }, { out: clip.out - amount }] : [{ out: clip.in + amount }, { in: clip.in + amount }];
    left.clip = { ...left.clip, ...a, fadeOut: 0, animateOut: undefined };
    right.clip = { ...right.clip, ...b, id: newId(), fadeIn: 0, animateIn: undefined };
  }
  return [left, right];
}
