import type { Micros } from './model';
import type { Cue } from './srt';

/** 辨識出來的一小段文字，時間是毫秒。 */
export interface Token { text: string; start: number; end: number }
export const SPEECH_RATE = 16000;

export interface SpeechModel { id: string; name: string; note: string; url: string; bytes: number; sha256: string; prompt: string }
const HINT = '以下是台灣國語的字幕，使用繁體中文與標點符號。';
export const SPEECH_MODELS: SpeechModel[] = [
  {
    id: 'breeze-25', name: 'Breeze 25', note: '針對台灣國語調校，最準，比較慢', bytes: 1080732108, prompt: '',
    url: 'https://huggingface.co/alan314159/Breeze-ASR-25-whispercpp/resolve/main/ggml-model-q5_k.bin',
    sha256: '8efbf0ce8a3f50fe332b7617da787fb81354b358c288b008d3bdef8359df64c6',
  },
  {
    id: 'small', name: 'Whisper 小', note: '快很多，一般說話夠用', bytes: 190085487, prompt: HINT,
    url: 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small-q5_1.bin',
    sha256: 'ae85e4a935d7a567bd102fe55afc16bb595bdb618e11b2fc7591bc08120411bb',
  },
  {
    id: 'base', name: 'Whisper 最小', note: '最快，錯字會比較多', bytes: 59707625, prompt: HINT,
    url: 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base-q5_1.bin',
    sha256: '422f1ae452ade6f30a004d7e5c6a43195e4433bc370bf23fac9cc591f01a8898',
  },
];

export interface Quiet { start: Micros; end: Micros }

/**
 * 找出安靜的段落。門檻依這段聲音自己的底噪和音量決定，
 * 在吵的地方拍的影片也分得出有沒有人講話。
 */
export function findQuiet(samples: Int16Array, minimum: Micros, rate = SPEECH_RATE): Quiet[] {
  const size = Math.round(rate * 0.02);
  const levels: number[] = [];
  for (let at = 0; at + size <= samples.length; at += size) {
    let sum = 0;
    for (let i = at; i < at + size; i++) sum += samples[i] ** 2;
    levels.push(10 * Math.log10(sum / size / 32768 ** 2 + 1e-10));
  }
  if (!levels.length) return [];
  const sorted = [...levels].sort((a, b) => a - b);
  const [floor, loud] = [sorted[Math.floor(sorted.length * 0.1)], sorted[Math.floor(sorted.length * 0.95)]];
  // 幾乎沒有起伏：整段都很小聲才算安靜，否則是持續的聲音，不能當成沒人講話。
  const threshold = loud - floor < 8 ? -50 : Math.max(-60, Math.min(floor + (loud - floor) * 0.3, loud - 12));
  const step = (size / rate) * 1e6;
  const out: Quiet[] = [];
  let from = -1;
  for (let i = 0; i <= levels.length; i++) {
    const quiet = i < levels.length && levels[i] < threshold;
    if (quiet && from < 0) from = i;
    if (!quiet && from >= 0) {
      if ((i - from) * step >= minimum) out.push({ start: Math.round(from * step), end: Math.round(i * step) });
      from = -1;
    }
  }
  return out;
}

const STOP = /[。！？!?…]$/;
const COMMA = /[，,、；;：:]$/;
const MAX = 16;
const length = (s: string) => [...s.replace(/[\u0021-\u024F]{2}/g, 'x')].length;

function tidy(text: string): string {
  return text.replace(/[「」『』"“”]/g, '').replace(/,/g, '，').replace(/\?/g, '？').replace(/!/g, '！').replace(/\s+/g, ' ')
    .replace(/^[，。、；：,.\s]+|[，。、；：,.\s]+$/g, '').trim();
}

/** 依標點、停頓和長度切成適合當字幕的短句。 */
export function toCues(tokens: Token[], quiet: Quiet[]): Cue[] {
  const groups: Token[][] = [];
  let group: Token[] = [];
  const text = (g: Token[]) => g.map((t) => t.text).join('');
  const close = () => { if (tidy(text(group))) groups.push(group); group = []; };
  const pause = (a: Token, b: Token) => {
    const [from, to] = [((a.start + a.end) / 2) * 1000, ((b.start + b.end) / 2) * 1000];
    return b.start - a.end > 600 || quiet.some((q) => q.end - q.start >= 300_000 && q.start >= from - 50_000 && q.end <= to + 50_000);
  };
  for (const token of tokens) {
    const last = group.at(-1);
    if (last && pause(last, token) && !/^[，。！？、,.!?]/.test(token.text)) close();
    if (group.length && length(tidy(text([...group, token]))) > MAX) {
      // 太長時盡量在前面的標點切，找不到才硬切。
      const at = group.findLastIndex((t, i) => i >= 2 && COMMA.test(t.text.trim()));
      if (at >= 0) { const rest = group.slice(at + 1); group = group.slice(0, at + 1); close(); group = rest; } else close();
    }
    group.push(token);
    if (STOP.test(token.text.trim()) || (COMMA.test(token.text.trim()) && length(tidy(text(group))) >= 6)) close();
  }
  close();
  return groups.map((g, i): Cue => {
    const next = groups[i + 1]?.[0].start ?? Infinity;
    const start = g[0].start;
    // 留一點尾巴比較好讀，但不蓋到下一句。
    const end = Math.max(start + 100, Math.min(Math.max(g.at(-1)!.end + 200, start + 700), next));
    return { start: start * 1000, end: end * 1000, text: tidy(text(g)) };
  });
}

/** 影片裡沒有聲音的段落，前後各留一點，剪起來才不會太趕。 */
export const silentRanges = (quiet: Quiet[], keep: Micros = 150_000, total = Infinity): Quiet[] =>
  quiet.map((q) => ({ start: q.start <= 0 ? 0 : q.start + keep, end: q.end >= total - 40_000 ? Math.min(q.end, total) : q.end - keep })).filter((q) => q.end - q.start >= 200_000);
