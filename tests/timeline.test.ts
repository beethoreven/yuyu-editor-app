import { describe, expect, it } from 'vitest';
import { SECOND, newClip } from '../src/core/model';
import {
  clipDuration, deleteLeft, deleteRight, duplicateClip, freezeAt, insertClips, layout, moveClip, removeClip, removeRanges,
  snap, sourceTime, splitAt, totalDuration, updateClip,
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

it('吸附到最近的邊緣，太遠不吸', () => {
  const p = project(['a', 10], ['b', 5]);
  expect(snap(p, s(9.9), s(0.2), 0)).toBe(s(10));
  expect(snap(p, s(9.5), s(0.2), 0)).toBe(s(9.5));
  expect(snap(p, s(7.1), s(0.2), s(7))).toBe(s(7));
});
