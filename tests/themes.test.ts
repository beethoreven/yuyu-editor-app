import { expect, it } from 'vitest';
import { type Project, SECOND } from '../src/core/model';
import { THEMES, applyTheme, clearTheme, themeOf } from '../src/core/themes';
import { splitAt } from '../src/core/timeline';
import { captionTracks } from '../src/core/tracks';
import { project } from './helpers';

const [daily, baby] = THEMES;
const looks = (p: Project) => p.clips.map((c) => [c.filter?.id, c.transition?.id]);
it('換過幾個主題，還是回得到自己原本設的濾鏡、轉場和字幕樣式', () => {
  const p = project(['a', 10], ['b', 10]);
  p.clips[0] = { ...p.clips[0], filter: { id: 'mono', strength: 0.4 }, transition: { id: 'Fade', duration: SECOND } };
  const style = captionTracks(p)[0].style;
  const themed = applyTheme(applyTheme(p, daily), baby);
  expect(themeOf(themed)?.id).toBe('baby');
  const back = clearTheme(splitAt(themed, 3 * SECOND));
  expect(looks(back)).toEqual([['mono', undefined], ['mono', 'Fade'], [undefined, undefined]]);
  expect(captionTracks(back)[0].style).toEqual(style);
  expect(themeOf(back)).toBeUndefined();
});
it('以前套用的主題認得出來，也能拿掉', () => {
  const { theme: _, ...rest } = applyTheme(project(['a', 10]), daily);
  const old: Project = { ...rest, clips: rest.clips.map(({ before: _b, ...c }) => c), tracks: rest.tracks.map((t) => (t.kind === 'caption' ? { ...t, before: undefined } : t)) };
  expect(themeOf(old)?.id).toBe('daily');
  expect(looks(clearTheme(applyTheme(old, baby)))).toEqual([[undefined, undefined]]);
  expect(looks(clearTheme(old))).toEqual([[undefined, undefined]]);
});
