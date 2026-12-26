import { type Clip, type Project, SECOND, type TextStyle, defaultTextStyle } from './model';
import { replaceClips } from './timeline';

export interface Theme { id: string; name: string; note: string; filter: { id: string; strength: number }; transition: string; caption: Partial<TextStyle> }
export const THEMES: Theme[] = [
  { id: 'daily', name: '日常', note: '明亮乾淨', filter: { id: 'daylight', strength: 1 }, transition: 'Fade', caption: { font: 'jf-openhuninn' } },
  { id: 'baby', name: '寶貝', note: '柔柔的奶油色', filter: { id: 'milk', strength: 1 }, transition: 'CircleOpen', caption: { font: 'jf-openhuninn', color: '#ffffff', stroke: { color: '#e58a9c', width: 0.1 } } },
  { id: 'trip', name: '旅行', note: '底片的味道', filter: { id: 'film', strength: 1 }, transition: 'DefocusBlur', caption: { color: '#fff6e5', stroke: undefined, shadow: { color: '#000000', blur: 0.15, x: 0, y: 0.05 } } },
  { id: 'party', name: '派對', note: '鮮豔有活力', filter: { id: 'vivid', strength: 1 }, transition: 'CrossZoom', caption: { color: '#f7d774', stroke: { color: '#6b2a5b', width: 0.1 } } },
  { id: 'memory', name: '回憶', note: '像翻舊照片', filter: { id: 'faded', strength: 1 }, transition: 'FadeColor', caption: { color: '#fff6e5', stroke: undefined, background: { color: '#3a3028', radius: 0.25 } } },
];
/** 現在是哪個主題。以前套用的沒有記下來，從片段的濾鏡和轉場認。 */
export const themeOf = (p: Project): Theme | undefined =>
  THEMES.find((t) => t.id === p.theme) ?? (p.clips.length ? THEMES.find((t) => p.clips.every((c) => c.filter?.id === t.filter.id && c.transition?.id === t.transition)) : undefined);

/** 套用後每一項都還能各自修改。原本的樣子記在旁邊，換好幾個主題之後還是回得去。 */
export function applyTheme(p: Project, t: Theme): Project {
  // 以前套用的主題沒有留下原本的樣子，只能當作什麼都沒設。
  const unknown = !p.theme && !!themeOf(p);
  return {
    ...replaceClips(p, p.clips.map((c) => ({
      ...c, before: c.before ?? (unknown ? {} : { filter: c.filter, transition: c.transition }), filter: { ...t.filter }, transition: { id: t.transition, duration: 0.5 * SECOND },
    }))),
    theme: t.id,
    tracks: p.tracks.map((x) => (x.kind === 'caption' ? { ...x, before: x.before ?? (unknown ? defaultTextStyle() : x.style), style: { ...defaultTextStyle(), ...t.caption } } : x)),
  };
}
/** 回到套用主題之前。套用後才加進來的片段本來就沒動過。 */
export function clearTheme(p: Project): Project {
  const unknown = !p.theme;
  if (unknown && !themeOf(p)) return p;
  const back = ({ before, ...c }: Clip): Clip => (before || unknown ? { ...c, filter: before?.filter, transition: before?.transition } : c);
  return {
    ...replaceClips(p, p.clips.map(back)),
    theme: undefined,
    tracks: p.tracks.map((x) => {
      if (x.kind !== 'caption') return x;
      const { before, ...rest } = x;
      return before || unknown ? { ...rest, style: before ?? defaultTextStyle() } : x;
    }),
  };
}
