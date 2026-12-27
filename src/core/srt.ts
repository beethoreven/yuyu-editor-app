import type { Micros } from './model';

export interface Cue { start: Micros; end: Micros; text: string }

const stamp = (t: Micros): string => {
  const ms = Math.round(t / 1000);
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${p(Math.floor(ms / 3_600_000))}:${p(Math.floor(ms / 60_000) % 60)}:${p(Math.floor(ms / 1000) % 60)},${p(ms % 1000, 3)}`;
};

export const formatSrt = (cues: Cue[]): string =>
  cues.map((c, i) => `${i + 1}\n${stamp(c.start)} --> ${stamp(c.end)}\n${c.text.replace(/\n{2,}/g, '\n')}\n`).join('\n');

const TIME = /(?:(\d{1,3}):)?(\d{1,2}):(\d{1,2})[,.](\d{1,3})\s*-->\s*(?:(\d{1,3}):)?(\d{1,2}):(\d{1,2})[,.](\d{1,3})/;
/** 寫時間的那一行很短；很長的一行拿去比對會慢到像當掉。 */
const isTime = (line: string) => line.length <= 200 && TIME.test(line);

export function parseSrt(text: string): Cue[] {
  if (text.length > 20_000_000) throw new Error('這個字幕檔太大，打不開');
  const cues: Cue[] = [];
  for (const block of text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split(/\n\s*\n/)) {
    const lines = block.split('\n');
    const at = lines.findIndex(isTime);
    if (at < 0) continue;
    const m = TIME.exec(lines[at])!;
    const time = (i: number) =>
      ((Number(m[i] ?? 0) * 60 + Number(m[i + 1])) * 60 + Number(m[i + 2])) * 1_000_000 + Number(m[i + 3].padEnd(3, '0')) * 1000;
    const cue = { start: time(1), end: time(5), text: lines.slice(at + 1).join('\n').replace(/<[^<>]{1,100}>/g, '').trim() };
    if (cue.text && cue.end > cue.start) cues.push(cue);
  }
  return cues.sort((a, b) => a.start - b.start);
}
