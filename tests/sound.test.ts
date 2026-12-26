import { describe, expect, it } from 'vitest';
import { type AudioItem, type Item, type Project, SECOND, newClip } from '../src/core/model';
import { clipSounds, detachSound, muteClip, soundItem, soundSources, speechOnly, usualSources } from '../src/core/sound';
import { removeClip, splitAt } from '../src/core/timeline';
import { soundPieces } from '../src/engine/audio';
import { media, project } from './helpers';

const at = (p: Project) => clipSounds(p).map((s) => [s.start / SECOND, s.duration / SECOND]);
const song = (p: Project, seconds: number, type: 'music' | 'voice' = 'music'): Project => {
  const m = { ...media(`錄音${seconds}`, seconds), kind: 'audio' as const };
  const item: Item = { id: m.id, type, start: 0, duration: seconds * SECOND, clip: newClip(m) };
  return { ...p, media: { ...p.media, [m.id]: m }, items: [...p.items, item] };
};

describe('影片的音軌', () => {
  it('跟著影片切開和刪除，沒有聲音的影片不列', () => {
    const p = project(['a', 10], ['b', 5]);
    expect(at(p)).toEqual([[0, 10], [10, 5]]);
    expect(at(splitAt(p, 4 * SECOND))).toEqual([[0, 4], [4, 6], [10, 5]]);
    expect(at(removeClip(p, 'a'))).toEqual([[0, 5]]);
    expect(at({ ...p, media: { ...p.media, a: { ...p.media.a, hasAudio: false } } })).toEqual([[10, 5]]);
  });
  it('獨立出來之後影片靜音，聽到的內容不變也不會重複', () => {
    const p = project(['a', 10], ['b', 5]);
    const q = detachSound(p, 'a', 'x');
    expect(at(q)).toEqual([[10, 5]]);
    const heard = (r: Project) => soundPieces(r).map((s) => [s.clip.mediaId, s.start, s.duration]).sort();
    expect(heard(q)).toEqual(heard(p));
    const moved = detachSound(p, 'a', 'x', (i) => ({ ...i, start: 2 * SECOND }));
    expect((moved.items[0] as AudioItem).start).toBe(2 * SECOND);
    expect(detachSound(q, 'a', 'y')).toBe(q);
  });
});

describe('要聽哪一條', () => {
  it('平常聽影片和旁白，配樂要自己選', () => {
    const p = song(song(project(['a', 30]), 20), 8, 'voice');
    expect(soundSources(p).map((s) => [s.name, s.usual])).toEqual([['影片的聲音', true], ['旁白', true], ['錄音20.mp4', false]]);
    const only = speechOnly(p, soundSources(p).filter((s) => s.name === '錄音20.mp4').map((s) => s.id));
    expect(soundPieces(only).map((s) => s.clip.mediaId)).toEqual(['錄音20']);
    expect(soundPieces(speechOnly(p)).map((s) => s.clip.mediaId)).toEqual(['a', '錄音8']);
  });
  it('影片沒有聲音時，直接聽另外放的錄音', () => {
    const p = muteClip(song(project(['a', 30]), 20), 'a');
    expect(usualSources(p)).toEqual(['music:/v/錄音20.mp4']);
  });
  it('關掉原聲的影片還是可以選來聽；拉出來的聲音算影片的', () => {
    const off = { ...song(project(['a', 30]), 20), originalSound: false };
    expect(soundSources(off)[0]).toMatchObject({ name: '影片的聲音', usual: false });
    expect(soundPieces(speechOnly(off, ['clips'])).map((s) => s.clip.mediaId)).toEqual(['a']);
    expect(soundSources(detachSound(project(['a', 9]), 'a', 'x')).map((s) => s.id)).toEqual(['clips']);
    expect(soundItem(clipSounds(project(['a', 9]))[0], 'x').clip.transition).toBeUndefined();
  });
});
