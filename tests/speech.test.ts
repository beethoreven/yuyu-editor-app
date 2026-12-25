import { describe, expect, it } from 'vitest';
import { toTaiwan } from '../src/core/chinese';
import { type ClaudeReply, type CorrectionRequest, correct, correctionRequest, readCorrection } from '../src/core/correct';
import { SPEECH_RATE, type Token, findQuiet, silentRanges, toCues } from '../src/core/speech';

const say = (text: string, start: number, each = 200): Token[] => [...text].map((c, i) => ({ text: c, start: start + i * each, end: start + (i + 1) * each }));
const texts = (t: Token[], q = [] as { start: number; end: number }[]) => toCues(t, q).map((c) => c.text);

describe('斷句', () => {
  it('依標點切，句尾的逗號句號拿掉，問號留著', () => {
    expect(texts(say('今天天氣很好,我們去海邊玩。你要去嗎?', 0))).toEqual(['今天天氣很好', '我們去海邊玩', '你要去嗎？']);
  });
  it('沒有標點時依停頓切', () => {
    expect(texts([...say('一直在追海鷗', 0), ...say('等一下去吃冰', 2200)])).toEqual(['一直在追海鷗', '等一下去吃冰']);
    // 時間戳連在一起，但聲音裡其實有停頓。
    const t = say('追海鷗等一下', 0, 400);
    expect(texts(t, [{ start: 1_010_000, end: 1_390_000 }])).toEqual(['追海鷗', '等一下']);
  });
  it('每句不超過 16 個字，時間不重疊', () => {
    const cues = toCues(say('這是一段完全沒有停頓也沒有標點符號的很長很長的一句話用來測試長度上限', 0), []);
    expect(cues.every((c) => [...c.text].length <= 16)).toBe(true);
    expect(cues.map((c) => c.text).join('')).toBe('這是一段完全沒有停頓也沒有標點符號的很長很長的一句話用來測試長度上限');
    cues.slice(1).forEach((c, i) => expect(c.start).toBeGreaterThanOrEqual(cues[i].end));
  });
});

describe('找出安靜的段落', () => {
  const sound = (parts: [number, number][]) => Int16Array.from(parts.flatMap(([seconds, level]) =>
    Array.from({ length: seconds * SPEECH_RATE }, (_, i) => Math.round(level * 32767 * Math.sin(i * 0.3)))));
  it('有底噪也找得到', () => {
    const [q] = findQuiet(sound([[1, 0.3], [1, 0.01], [1, 0.3]]), 500_000);
    expect(q.start / 1e6).toBeCloseTo(1, 1);
    expect(q.end / 1e6).toBeCloseTo(2, 1);
  });
  it('持續的聲音不算安靜，完全無聲整段都算', () => {
    expect(findQuiet(sound([[3, 0.2]]), 500_000)).toEqual([]);
    expect(findQuiet(new Int16Array(SPEECH_RATE * 2), 500_000)).toHaveLength(1);
  });
  it('剪的時候前後留一點，開頭結尾不留', () => {
    expect(silentRanges([{ start: 0, end: 1e6 }, { start: 3e6, end: 4e6 }, { start: 9e6, end: 10e6 }], 150_000, 10e6))
      .toEqual([{ start: 0, end: 850_000 }, { start: 3_150_000, end: 3_850_000 }, { start: 9_150_000, end: 10e6 }]);
  });
});

it('簡體轉台灣用字，繁體不動', () => {
  expect(toTaiwan(['我们去海边玩', '这个软件很好用'])).toEqual(['我們去海邊玩', '這個軟體很好用']);
  const good = ['皇后走了三公里', '乾淨的麵包'];
  expect(toTaiwan(good)).toEqual(good);
});

describe('Claude 校正', () => {
  const reply = (lines: unknown, stop_reason = 'end_turn'): ClaudeReply => ({ stop_reason, content: [{ type: 'thinking' }, { type: 'text', text: JSON.stringify({ lines }) }] });
  it('句數或編號不符、被截斷、拒答、空白都不採用', () => {
    const b = { from: 0, to: 2 };
    expect(readCorrection(reply([{ id: 0, text: '好' }, { id: 1, text: '嗎？' }]), b)).toEqual(['好', '嗎？']);
    expect(readCorrection(reply([{ id: 0, text: '好' }]), b)).toBeUndefined();
    expect(readCorrection(reply([{ id: 1, text: '好' }, { id: 0, text: '嗎' }]), b)).toBeUndefined();
    expect(readCorrection(reply([{ id: 0, text: '好' }, { id: 1, text: ' ' }]), b)).toBeUndefined();
    for (const stop of ['max_tokens', 'refusal', 'schema_enforcement_failed']) expect(readCorrection(reply([{ id: 0, text: '好' }, { id: 1, text: '嗎' }], stop), b)).toBeUndefined();
  });
  it('長影片分批，失敗的那批保留原文，並帶上前後文和常用詞', async () => {
    const lines = Array.from({ length: 130 }, (_, i) => `第${i}句`);
    const seen: CorrectionRequest[] = [];
    const out = await correct(lines, '小魚、羽瑜', 'claude-opus-5-6', async (r) => {
      seen.push(r);
      const asked = JSON.parse(r.messages[0].content).要校正的字幕 as { id: number; text: string }[];
      return seen.length === 2 ? reply([], 'refusal') : reply(asked.map((l) => ({ ...l, text: `${l.text}！` })));
    });
    expect(seen).toHaveLength(3);
    expect([out.lines[0], out.lines[60], out.lines[129], out.skipped]).toEqual(['第0句！', '第60句', '第129句！', 60]);
    const second = JSON.parse(seen[1].messages[0].content);
    expect(second.常用詞).toEqual(['小魚', '羽瑜']);
    expect(second.前文.at(-1)).toBe('第59句！');
    expect(second.後文[0]).toBe('第120句');
  });
  it('Haiku 不帶替補參數', () => {
    expect(correctionRequest(['a'], { from: 0, to: 1 }, '', 'claude-haiku-5-5')).not.toHaveProperty('fallbacks');
  });
});
