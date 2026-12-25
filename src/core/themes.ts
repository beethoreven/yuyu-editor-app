import { type Project, SECOND, type TextStyle, defaultTextStyle } from './model';
import { replaceClips } from './timeline';

export interface Theme { id: string; name: string; note: string; filter: { id: string; strength: number }; transition: string; caption: Partial<TextStyle> }
export const THEMES: Theme[] = [
  { id: 'daily', name: '日常', note: '明亮乾淨', filter: { id: 'daylight', strength: 0.6 }, transition: 'Fade', caption: { font: 'jf-openhuninn' } },
  { id: 'baby', name: '寶貝', note: '柔柔的奶油色', filter: { id: 'milk', strength: 0.7 }, transition: 'CircleOpen', caption: { font: 'jf-openhuninn', color: '#ffffff', stroke: { color: '#e58a9c', width: 0.1 } } },
  { id: 'trip', name: '旅行', note: '底片的味道', filter: { id: 'film', strength: 0.8 }, transition: 'DefocusBlur', caption: { color: '#fff6e5', stroke: undefined, shadow: { color: '#000000', blur: 0.15, x: 0, y: 0.05 } } },
  { id: 'party', name: '派對', note: '鮮豔有活力', filter: { id: 'vivid', strength: 0.8 }, transition: 'CrossZoom', caption: { color: '#f7d774', stroke: { color: '#6b2a5b', width: 0.1 } } },
  { id: 'memory', name: '回憶', note: '像翻舊照片', filter: { id: 'faded', strength: 0.7 }, transition: 'FadeColor', caption: { color: '#fff6e5', stroke: undefined, background: { color: '#3a3028', radius: 0.25 } } },
];
/** 套用後每一項都還能各自修改。 */
export const applyTheme = (p: Project, t: Theme): Project => ({
  ...replaceClips(p, p.clips.map((c) => ({ ...c, filter: { ...t.filter }, transition: { id: t.transition, duration: 0.5 * SECOND } }))),
  captionStyle: { ...defaultTextStyle(), ...t.caption },
});
