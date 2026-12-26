import { describe, expect, it } from 'vitest';
import { transformAt } from '../src/core/keyframes';
import { SECOND, defaultTransform, newClip } from '../src/core/model';
import {
  clipDuration, deleteLeft, deleteRight, duplicateClip, freezeAt, insertClips, layout, matchFraming, moveClip, removeClip, removeRanges,
  cutItem, snap, snapPoints, sourceTime, splitAt, totalDuration, updateClip,
} from '../src/core/timeline';
import { caption, media, project, spans } from './helpers';

const s = (n: number) => n * SECOND;
const seconds = (p: ReturnType<typeof project>) => totalDuration(p) / SECOND;

describe('主軌', () => {
  it('分割不改變總長與每一刻的畫面', () => {
    const p = updateClip(project(['a', 10]), 'a', { speed: 2 });
    const q = splitAt(p, s(2));
    expect(q.clips).toHaveLength(2);
    expect(totalDuration(q)).toBe(totalDuration(p));
    for (const t of [0, 1.5, 2, 4.9].map(s)) {
      const at = (x: typeof p) => { const k = layout(x.clips).findLast((v) => v.start <= t)!; return sourceTime(k.clip, t - k.start); };
      expect(at(q)).toBe(at(p));
    }
  });
  it('倒放的片段分割後順序正確', () => {
    const q = splitAt(updateClip(project(['a', 10]), 'a', { reverse: true }), s(3));
    expect(q.clips.map((c) => [c.in / SECOND, c.out / SECOND])).toEqual([[7, 10], [0, 7]]);
  });
  it('太靠近邊緣不切', () => {
    const p = project(['a', 10]);
    expect(splitAt(p, s(0.05))).toBe(p);
  });
  it('刪除左側與右側', () => {
    const p = project(['a', 10], ['b', 5]);
    expect(deleteLeft(p, s(4)).clips[0].in).toBe(s(4));
    expect(seconds(deleteLeft(p, s(4)))).toBe(11);
    expect(seconds(deleteRight(p, s(4)))).toBe(9);
  });
  it('定格插在切點中間', () => {
    const q = freezeAt(project(['a', 10]), s(4));
    expect(q.clips.map((c) => clipDuration(c) / SECOND)).toEqual([4, 3, 6]);
    expect(sourceTime(q.clips[1], s(2))).toBe(s(4));
  });
  it('轉場讓兩段重疊，且不超過較短那段的一半', () => {
    const p = updateClip(project(['a', 10], ['b', 1]), 'a', { transition: { id: 'fade', duration: s(2) } });
    expect(seconds(p)).toBe(10.5);
  });
  it('片段太短會擋下', () => {
    expect(() => updateClip(project(['a', 10]), 'a', { out: 1000 })).toThrow('太短');
  });
});

describe('其他軌跟著畫面走', () => {
  const base = () => ({ ...project(['a', 10], ['b', 10]), items: [caption('x', 2, 4), caption('y', 12, 14)] });
  it('刪掉前面的片段，後面的字幕往前移，前面的字幕拿掉', () => {
    expect(spans(removeClip(base(), 'a'))).toEqual([['y', 2, 4]]);
  });
  it('調換順序時字幕跟著片段', () => {
    expect(spans(moveClip(base(), 'b', 0))).toEqual([['x', 12, 14], ['y', 2, 4]]);
  });
  it('刪除左側只剪掉被刪的部分', () => {
    expect(spans(deleteLeft(base(), s(3)))).toEqual([['x', 0, 1], ['y', 9, 11]]);
  });
  it('刪除右側只剪掉被刪的部分', () => {
    expect(spans(deleteRight(base(), s(3)))).toEqual([['x', 2, 3], ['y', 5, 7]]);
  });
  it('加速時字幕等比例縮短', () => {
    expect(spans(updateClip(base(), 'a', { speed: 2 }))).toEqual([['x', 1, 2], ['y', 7, 9]]);
  });
  it('分割和插入片段', () => {
    expect(spans(splitAt(base(), s(3)))).toEqual(spans(base()));
    expect(spans(insertClips(base(), 1, [newClip(media('c', 5))]))).toEqual([['x', 2, 4], ['y', 17, 19]]);
    expect(spans(duplicateClip(base(), 'a'))).toEqual([['x', 2, 4], ['y', 22, 24]]);
  });
  it('配樂不動', () => {
    const music = { id: 'm', type: 'music' as const, start: s(1), duration: s(15), clip: newClip(media('m', 15)) };
    expect(spans({ ...removeClip({ ...base(), items: [music] }, 'a') })).toEqual([['m', 1, 16]]);
  });
  it('一次剪掉多段，包含跨片段的', () => {
    const q = removeRanges(base(), [{ start: s(0), end: s(1) }, { start: s(8), end: s(12) }]);
    expect(seconds(q)).toBe(15);
    expect(spans(q)).toEqual([['x', 1, 3], ['y', 7, 9]]);
  });
  it('字幕頭尾都被剪掉時留下中間', () => {
    const p = { ...project(['a', 10]), items: [caption('x', 2, 8)] };
    const q = updateClip(p, 'a', { in: s(3), out: s(7) });
    expect(spans(q)).toEqual([['x', 0, 4]]);
  });
});

describe('來回拖曳與動畫', () => {
  const zoomed = () => updateClip(project(['a', 4]), 'a', { keyframes: [{ time: 0, values: { scale: 1 } }, { time: s(4), values: { scale: 2 } }] });
  const scale = (p: ReturnType<typeof project>, t: number) => { const k = layout(p.clips).findLast((v) => v.start <= s(t))!; return transformAt(k.clip.transform, k.clip.keyframes, s(t) - k.start).scale; };
  it('倒放時字幕換到對應的位置，鋪滿的文字不會消失', () => {
    const p = { ...project(['a', 10]), items: [caption('x', 2, 4), caption('all', 0, 10)] };
    expect(spans(updateClip(p, 'a', { reverse: true }))).toEqual([['x', 6, 8], ['all', 0, 10]]);
  });
  it('加轉場時後面的字幕跟著提早，拿掉就回到原位', () => {
    const p = { ...project(['a', 10], ['b', 10]), items: [caption('x', 2, 4), caption('y', 12, 14)] };
    const q = updateClip(p, 'a', { transition: { id: 'Fade', duration: s(1) } });
    expect(spans(q)).toEqual([['x', 2, 4], ['y', 11, 13]]);
    expect(spans(updateClip(q, 'a', { transition: undefined }))).toEqual(spans(p));
  });
  it('分割、修剪、變速、倒放後，同一格畫面的動畫不變', () => {
    const p = zoomed();
    for (const t of [0.5, 1.9, 2.1, 3.5]) expect(scale(splitAt(p, s(2)), t)).toBeCloseTo(scale(p, t), 6);
    expect(scale(deleteLeft(p, s(1)), 1)).toBeCloseTo(scale(p, 2), 6);
    expect(scale(updateClip(p, 'a', { in: s(1) }), 1)).toBeCloseTo(scale(p, 2), 6);
    expect(scale(updateClip(p, 'a', { speed: 2 }), 1)).toBeCloseTo(scale(p, 2), 6);
    expect(scale(updateClip(p, 'a', { reverse: true }), 1)).toBeCloseTo(scale(p, 3), 6);
    expect(freezeAt(p, s(2)).clips[1].transform.scale).toBeCloseTo(scale(p, 2), 6);
  });
  it('切開貼紙，兩邊的動畫接得起來，不會重播進場', () => {
    const item = { id: 'i', type: 'sticker' as const, assetId: 'x', start: s(1), duration: s(4), transform: defaultTransform(), keyframes: [{ time: 0, values: { x: 0 } }, { time: s(4), values: { x: 1 } }], animateIn: { id: 'zoom', duration: 1 }, animateOut: { id: 'fade', duration: 1 } };
    const [l, r] = cutItem(item, s(1)) as (typeof item)[];
    expect([l.duration, r.start, r.duration]).toEqual([s(1), s(2), s(3)]);
    expect(transformAt(r.transform, r.keyframes, 0).x).toBeCloseTo(transformAt(item.transform, item.keyframes, s(1)).x);
    expect([l.animateIn?.id, l.animateOut, r.animateIn, r.animateOut?.id]).toEqual(['zoom', undefined, undefined, 'fade']);
  });
  it('安靜的邊界離片段頭尾很近也剪得掉', () => {
    const q = removeRanges(project(['a', 10.05], ['b', 5]), [{ start: s(3), end: s(10) }]);
    expect(seconds(q)).toBeCloseTo(8, 5);
  });
});

it('吸附到最近的邊緣，太遠不吸；修剪時不吸會跟著動的片段', () => {
  const p = project(['a', 10], ['b', 5]);
  const all = snapPoints(p, s(7));
  expect(snap(all, s(9.9), s(0.2))).toBe(s(10));
  expect(snap(all, s(9.5), s(0.2))).toBe(s(9.5));
  expect(snap(all, s(7.1), s(0.2))).toBe(s(7));
  expect(snapPoints(p, 0, 'a', 0)).not.toContain(s(10));
});

it('全部照這一段擺：用那一刻的樣子，其他片段的關鍵影格清掉，自己和不透明度不變', () => {
  const p = project(['a', 4], ['b', 4], ['c', 4]);
  p.clips[0] = { ...p.clips[0], transform: { ...defaultTransform(), flip: true, rotation: 90 }, keyframes: [{ time: 0, values: { x: 0.2 } }, { time: 4 * SECOND, values: { x: 0.8 } }] };
  p.clips[1] = { ...p.clips[1], transform: { ...defaultTransform(), opacity: 0.5 }, keyframes: [{ time: 0, values: { scale: 3 } }] };
  const [a, b, c] = matchFraming(p, 'a', 2 * SECOND).clips;
  expect(a).toBe(p.clips[0]);
  expect(b.keyframes).toEqual([]);
  expect(b.transform).toEqual({ x: expect.closeTo(0.5), y: 0.5, scale: 1, rotation: 90, opacity: 0.5, flip: true });
  expect(c.transform).toEqual({ ...b.transform, opacity: 1 });
});
