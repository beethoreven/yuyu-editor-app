import { type Clip, type Item, type Micros, type Project, SECOND, newId } from './model';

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

/**
 * 主軌改變後，把其他軌的東西搬到同一格畫面的新位置。
 * 對應的畫面整段被剪掉時一起拿掉；配樂是鋪在整支影片下面的，不跟著動。
 */
function follow(before: Project, clips: Clip[], lineage: Lineage = {}): Project {
  const oldSlots = layout(before.clips);
  const newSlots = layout(clips);
  const oldEnd = oldSlots.at(-1)?.end ?? 0;

  const map = (time: Micros, edge: 'start' | 'end'): { time: Micros; clipId: string } | undefined => {
    const slot = edge === 'start' ? slotAt(oldSlots, time) : slotAt(oldSlots, time - 1);
    if (!slot) return undefined;
    const position = positionAt(slot.clip, time - slot.start);
    for (const s of newSlots) {
      if (s.clip.id !== slot.clip.id && lineage[s.clip.id] !== slot.clip.id) continue;
      const offset = offsetOf(s.clip, position);
      const length = clipDuration(s.clip);
      const inside = edge === 'start' ? offset >= 0 && offset < length : offset > 0 && offset <= length;
      if (inside) return { time: s.start + offset, clipId: slot.clip.id };
    }
    return undefined;
  };

  const items: Item[] = [];
  for (const item of before.items) {
    const end = item.start + item.duration;
    if (item.type === 'music' || item.start >= oldEnd) { items.push(item); continue; }
    const a = map(item.start, 'start');
    const b = map(Math.min(end, oldEnd), 'end');
    if (!a && !b) {
      // 頭尾都被剪掉，但中間可能還有畫面留著。
      const survivor = oldSlots.filter((s) => s.start < end && s.end > item.start)
        .flatMap((s) => newSlots.filter((n) => n.clip.id === s.clip.id || lineage[n.clip.id] === s.clip.id));
      const inside = survivor.filter((n) => {
        const old = oldSlots.find((s) => s.clip.id === (lineage[n.clip.id] ?? n.clip.id))!;
        const from = old.start + offsetOf(old.clip, positionAt(n.clip, 0));
        return from >= item.start && from + clipDuration(n.clip) <= end;
      });
      if (inside.length) {
        const start = inside[0].start;
        items.push({ ...item, start, duration: Math.min(item.duration, inside.at(-1)!.end - start) });
      }
      continue;
    }
    const media = item.type === 'voice' || item.type === 'overlay';
    if (a && b && !media) {
      const span = b.time - a.time;
      const keep = span <= 0 || (span > item.duration && a.clipId !== b.clipId);
      items.push({ ...item, start: a.time, duration: keep ? item.duration : span });
    } else if (a) {
      const slot = slotAt(newSlots, a.time)!;
      items.push({ ...item, start: a.time, duration: media ? item.duration : Math.min(item.duration, slot.end - a.time) });
    } else if (b) {
      const slot = slotAt(newSlots, b.time - 1)!;
      if (media) {
        items.push({ ...item, start: slot.start });
      } else {
        const start = Math.max(slot.start, b.time - item.duration);
        items.push({ ...item, start, duration: b.time - start });
      }
    }
  }
  return { ...before, clips, items };
}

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
  const clips = splice(p.clips, index, 1, next);
  const moved = next.in !== clip.in || next.out !== clip.out || next.speed !== clip.speed
    || next.reverse !== clip.reverse || next.transition !== clip.transition;
  return moved ? follow(p, clips) : { ...p, clips };
}

/** 把片段切成兩半；切點太靠近頭尾時回傳 undefined。 */
export function cut(clip: Clip, offset: Micros): [Clip, Clip] | undefined {
  const length = clipDuration(clip);
  if (offset < MIN_DURATION || length - offset < MIN_DURATION) return undefined;
  const position = positionAt(clip, offset);
  const left: Clip = { ...clip, fadeOut: 0, animateOut: undefined, transition: undefined };
  const right: Clip = { ...clip, id: newId(), fadeIn: 0, animateIn: undefined };
  if (clip.reverse) { left.in = position; right.out = position; } else { left.out = position; right.in = position; }
  left.keyframes = clip.keyframes.filter((k) => k.time <= offset);
  right.keyframes = clip.keyframes.filter((k) => k.time >= offset).map((k) => ({ ...k, time: k.time - offset }));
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
    freezeAt: sourceTime(slot.clip, time - slot.start), keyframes: [], animateIn: undefined, animateOut: undefined, transition: undefined,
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
  for (const { start, end } of [...ranges].sort((a, b) => b.start - a.start)) {
    const split = splitAt(splitAt(current, end), start);
    const doomed = layout(split.clips).filter((s) => s.start >= start && s.end <= end).map((s) => s.clip.id);
    current = doomed.length ? follow(split, split.clips.filter((c) => !doomed.includes(c.id))) : current;
  }
  return current;
}

/** 找最近的吸附點；distance 由畫面的縮放倍率換算而來。 */
export function snap(p: Project, time: Micros, distance: Micros, playhead: Micros, ignore?: string): Micros {
  const points = [0, playhead];
  for (const s of layout(p.clips)) if (s.clip.id !== ignore) points.push(s.start, s.end);
  for (const i of p.items) if (i.id !== ignore) points.push(i.start, i.start + i.duration);
  const best = points.reduce((a, b) => (Math.abs(b - time) < Math.abs(a - time) ? b : a));
  return Math.abs(best - time) <= distance ? best : time;
}
