import { CLAUDE_MODELS } from '../core/correct';
import type { Anchor } from '../core/model';

/** x、y 是基準點佔畫面的比例，換一支影片也能用。 */
export interface SavedPosition { anchor: Anchor; x: number; y: number }

export interface Settings { speechModel?: string; claudeModel: string; words: string; positions: SavedPosition[] }
const KEY = 'settings';
export function readSettings(): Settings {
  const base: Settings = { claudeModel: CLAUDE_MODELS[0].id, words: '', positions: [] };
  try { return { ...base, ...JSON.parse(localStorage.getItem(KEY) ?? '{}') }; } catch { return base; }
}
export const saveSettings = (change: Partial<Settings>): void => localStorage.setItem(KEY, JSON.stringify({ ...readSettings(), ...change }));
