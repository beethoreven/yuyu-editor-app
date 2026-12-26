import type { Micros } from './model';
import type { Cue } from './srt';

/** 辨識出來的一小段文字，時間是毫秒。first 是模型自己分的段落開頭。 */
export interface Token { text: string; start: number; end: number; first?: boolean }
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
const COMMA = /[，﹐,；;：:]$/;
const LIST = /、$/;
/** 一句理想的字數，和最多不超過的字數。 */
const [GOOD, MAX] = [14, 18];
const length = (s: string) => [...s.replace(/[\u0021-\u024F]{2}/g, 'x')].length;

function tidy(text: string): string {
  return text.replace(/[「」『』"“”]/g, '').replace(/[,﹐]/g, '，').replace(/\?/g, '？').replace(/!/g, '！').replace(/\s+/g, ' ')
    .replace(/^[，。、；：,.\s]+|[，。、；：,.\s]+$/g, '').trim();
}

/** 每個小段落的開頭是不是在詞的中間，例如「基|礎」「8000|萬」。 */
function insideWord(tokens: Token[]): boolean[] {
  const starts = new Set<number>();
  for (const w of new Intl.Segmenter('zh-Hant-TW', { granularity: 'word' }).segment(tokens.map((t) => t.text).join(''))) starts.add(w.index);
  let at = 0;
  return tokens.map((t, i) => {
    const before = tokens.slice(Math.max(0, i - 3), i).map((x) => x.text).join('');
    const number = !t.first && (/\d\s*$/.test(before) || (/[億萬千百]\s*$/.test(before) && /^\s*\d/.test(t.text)));
    const inside = number || (!starts.has(at) && !/^\s/.test(t.text));
    at += t.text.length;
    return inside;
  });
}

/**
 * 把每段安靜對到一個字的前面。說話的停頓是最可靠的斷句位置，但字的時間會差個零點幾秒，
 * 所以在附近找，優先挑標點後面和詞的交界。
 */
function pausesBefore(tokens: Token[], quiet: Quiet[], inside: boolean[]): (Quiet | undefined)[] {
  const out: (Quiet | undefined)[] = tokens.map(() => undefined);
  let from = 0;
  for (const q of quiet) {
    const [start, end] = [q.start / 1000, q.end / 1000];
    let [best, least] = [-1, 450];
    for (let i = from; i < tokens.length && tokens[i].start < end + 700; i++) {
      if (/^[，。！？、,.!?]/.test(tokens[i].text)) continue;
      const t = tokens[i].start;
      // 字的時間落在發音的中段，比安靜早的多半是停頓前就講完的字。
      const off = t < start ? (start - t) * 2 + 150 : t > end ? t - end : (end - t) * 0.3;
      const cost = off + (inside[i] ? 250 : 0) - (tokens[i].first ? 300 : 0) - (/[，。！？、；：,.!?;:]$/.test(tokens[i - 1]?.text.trim() ?? '') ? 150 : 0);
      if (cost < least) [best, least] = [i, cost];
    }
    if (best < 0) continue;
    // 同一個字前面可能有好幾段安靜（中間是換氣聲）：開口前留最靠近的，其他留最長的。
    const other = out[best];
    if (!best || !other || q.end - q.start > other.end - other.start) out[best] = q;
    from = best;
  }
  return out;
}

/**
 * 切成適合當字幕的短句：整段一起考慮，找總代價最小的切法。
 * 有停頓和標點的地方盡量切，詞的中間盡量不切，長度落在好讀的範圍。
 */
export function toCues(tokens: Token[], quiet: Quiet[]): Cue[] {
  if (!tokens.length) return [];
  const inside = insideWord(tokens);
  const pauses = pausesBefore(tokens, quiet, inside);
  const text = (from: number, to: number) => tidy(tokens.slice(from, to).map((t) => t.text).join(''));
  const gap = (i: number) => Math.max(pauses[i] ? (pauses[i].end - pauses[i].start) / 1000 : 0, Math.min(1000, tokens[i].start - tokens[i - 1].end));
  /** 在第 i 個前面切開的代價，和那裡明明該切卻沒切的代價。 */
  const [cut, keep]: number[][] = [[0], [0]];
  for (let i = 1; i < tokens.length; i++) {
    const before = tokens[i - 1].text.trim();
    const pause = gap(i);
    const glued = /^[，。！？、,.!?]/.test(tokens[i].text);
    const mark = STOP.test(before) ? 12 : COMMA.test(before) || tokens[i].first ? 2 : 0;
    // 列舉的短詞留在同一句，太長才從頓號切。
    const listed = LIST.test(before) && !tokens[i].first && pause < 250;
    cut.push((glued ? 100 : 0) + (inside[i] ? 12 : 0) + (pause >= 250 ? 0 : listed ? 1.5 : pause >= 120 ? 1 : mark ? 0.5 : 4));
    keep.push(glued ? 0 : mark + (pause >= 600 ? 12 : pause >= 250 ? 5 : pause >= 200 ? 1.5 : 0));
  }
  const size = (n: number) => (n > MAX ? 8 + (n - MAX) * 4 : n > GOOD ? (n - GOOD) * 0.8 : n < 2 ? 4 : n < 3 ? 2 : n < 4 ? 0.8 : 0);
  const best = [0, ...tokens.map(() => Infinity)];
  const back = [0];
  for (let to = 1; to <= tokens.length; to++) {
    let inner = 0;
    for (let from = to - 1; from >= 0; from--) {
      const n = length(text(from, to));
      const cost = best[from] + (from ? cut[from] : 0) + inner + size(n);
      if (cost < best[to]) [best[to], back[to]] = [cost, from];
      if (n > MAX * 2) break;
      inner += keep[from];
    }
  }
  const ranges: [number, number][] = [];
  for (let to = tokens.length; to > 0; to = back[to]) ranges.unshift([back[to], to]);
  const spoken = ranges.filter(([from, to]) => text(from, to));
  // 有停頓時以聲音為準：下一句從停頓結束開始，這一句到停頓開始為止。
  const starts = spoken.map(([from]) => (pauses[from] ? pauses[from].end / 1000 : tokens[from].start));
  return spoken.map(([from, to], i): Cue => {
    const start = Math.max(0, starts[i]);
    const next = starts[i + 1] ?? Infinity;
    const last = tokens[to - 1];
    const silent = (pauses[to] ?? (to === tokens.length ? quiet.find((q) => q.start / 1000 > last.start) : undefined))?.start;
    const spokenTo = silent === undefined ? last.end : silent / 1000;
    // 停頓很短就接到下一句，字幕才不會一直閃；停很久時多留一點好讀。
    const end = next - spokenTo <= 700 ? next : Math.min(Math.max(spokenTo + 400, start + 700), next);
    return { start: Math.round(start * 1000), end: Math.round(Math.max(start + 100, end) * 1000), text: text(from, to) };
  });
}

/** 影片裡沒有聲音的段落，前後各留一點，剪起來才不會太趕。 */
export const silentRanges = (quiet: Quiet[], keep: Micros = 150_000, total = Infinity): Quiet[] =>
  quiet.map((q) => ({ start: q.start <= 0 ? 0 : q.start + keep, end: q.end >= total - 40_000 ? Math.min(q.end, total) : q.end - keep })).filter((q) => q.end - q.start >= 200_000);
