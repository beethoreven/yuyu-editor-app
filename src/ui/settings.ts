import { CLAUDE_MODELS } from '../core/correct';

export interface Settings { speechModel?: string; claudeModel: string; words: string; correct: boolean }
const KEY = 'settings';
export function readSettings(): Settings {
  const base: Settings = { claudeModel: CLAUDE_MODELS[0].id, words: '', correct: true };
  try { return { ...base, ...JSON.parse(localStorage.getItem(KEY) ?? '{}') }; } catch { return base; }
}
export const saveSettings = (change: Partial<Settings>): void => localStorage.setItem(KEY, JSON.stringify({ ...readSettings(), ...change }));
