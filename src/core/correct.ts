/** 用 Claude 校對字幕：只提出建議，由使用者決定要不要改。這裡只組要校對的內容和檢查回應，請求的其他部分和實際連線由各平台的原生層負責。 */
import claude from '../shared/claude.json';
import type { Advice } from './model';

export const CLAUDE_MODELS: { id: string; name: string; note: string }[] = claude.models;
/** 一句最多給幾個改法。 */
const MAX_OPTIONS = 3;
/** 理由只要一句話。 */
const MAX_REASON = 60;

/** 用逗號隔開，頓號、分號和換行也可以。空格不算，英文名字中間會有空格。 */
export const splitWords = (words: string): string[] => words.split(/[,，、;；\n]+/).map((w) => w.trim()).filter(Boolean);

export const BATCH = 60;
const CONTEXT = 5;
export interface Batch { from: number; to: number }
export const batches = (count: number): Batch[] =>
  Array.from({ length: Math.ceil(count / BATCH) }, (_, i) => ({ from: i * BATCH, to: Math.min(count, (i + 1) * BATCH) }));

/** 要校對的那一批，加上前後幾句當參考。 */
export function correctionContent(lines: string[], { from, to }: Batch, words: string): string {
  const plain = (a: number, b: number) => lines.slice(Math.max(0, a), b);
  return JSON.stringify({
    ...(splitWords(words).length > 0 && { 常用詞: splitWords(words) }),
    前文: plain(from - CONTEXT, from), 要校對的字幕: lines.slice(from, to).map((text, i) => ({ id: from + i, text })), 後文: plain(to, to + CONTEXT),
  });
}
export interface ClaudeReply { stop_reason: string | null; content: { type: string; text?: string }[] }

/** 回應不完整就回傳 undefined，代表這一批沒校對到；對不上句子或等於沒改的建議直接略過。 */
export function readAdvice(reply: ClaudeReply, { from, to }: Batch, lines: string[]): Map<number, Advice> | undefined {
  if (reply.stop_reason !== 'end_turn') return undefined;
  try {
    const { findings } = JSON.parse(reply.content.filter((b) => b.type === 'text').map((b) => b.text).join('')) as { findings: { id: number; options: string[]; reason: string }[] };
    const out = new Map<number, Advice>();
    for (const { id, options, reason } of findings) {
      if (!Number.isInteger(id) || id < from || id >= to || out.has(id)) continue;
      const clean = [...new Set(options.map((o) => o.replace(/\s*\n\s*/g, '').trim()))]
        // 改法是整句改好的樣子，比原句長太多就不是在校對了。
        .filter((o) => o && o !== lines[id] && o.length <= lines[id].length * 3 + 20).slice(0, MAX_OPTIONS);
      if (clean.length) out.set(id, { from: lines[id], options: clean, reason: reason.trim().slice(0, MAX_REASON) });
    }
    return out;
  } catch { return undefined; }
}

/** 一批失敗不影響其他批。中途連不上就停下來，error 帶著原因；取消也是停下來，不算錯。已經拿到的建議照樣回傳。 */
export async function proofread(
  lines: string[], words: string, model: string, ask: (r: { model: string; content: string }) => Promise<ClaudeReply>, onProgress: (ratio: number) => void = () => {}, signal?: AbortSignal,
): Promise<{ advice: Map<number, Advice>; skipped: number; error?: Error }> {
  const advice = new Map<number, Advice>();
  let skipped = 0;
  // 不等連線真的斷開，按了就停。
  const stopped = new Promise<never>((_, reject) => signal?.addEventListener('abort', () => reject(new Error('已取消')), { once: true }));
  stopped.catch(() => {});
  for (const batch of batches(lines.length)) {
    const rest = () => skipped + lines.length - batch.from;
    if (signal?.aborted) return { advice, skipped: rest() };
    let reply: ClaudeReply;
    try { reply = await Promise.race([stopped, ask({ model, content: correctionContent(lines, batch, words) })]); } catch (e) { return { advice, skipped: rest(), ...(!signal?.aborted && { error: e as Error }) }; }
    const found = readAdvice(reply, batch, lines);
    if (found) for (const [id, a] of found) advice.set(id, a); else skipped += batch.to - batch.from;
    onProgress(batch.to / lines.length);
  }
  return { advice, skipped };
}
