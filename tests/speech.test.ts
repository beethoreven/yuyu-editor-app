import { describe, expect, it } from 'vitest';
import { toTaiwan } from '../src/core/chinese';
import { type ClaudeReply, CLAUDE_MODELS, proofread, readAdvice, splitWords } from '../src/core/correct';
import { Loudness, SPEECH_RATE, type Token, silentRanges, toCues } from '../src/core/speech';

const findQuiet = (samples: Int16Array, minimum: number) => { const all = new Loudness(SPEECH_RATE); all.add(samples); return all.quiet(minimum); };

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
  it('沒有標點也依停頓切，字的時間差一點沒關係，也不會切在詞的中間', () => {
    // 「大家好」後面停 0.3 秒、「做麵包」後面停 0.4 秒，字的時間都偏晚一點。
    const t: Token[] = [...say('大家好', 150), ...say('今天教大家零基礎做麵包', 1150), ...say('先把麵粉過篩', 3750)];
    const cues = toCues(t, [{ start: 700_000, end: 1_000_000 }, { start: 3_200_000, end: 3_600_000 }]);
    expect(cues.map((c) => c.text)).toEqual(['大家好', '今天教大家零基礎做麵包', '先把麵粉過篩']);
    // 下一句從停頓結束的地方開始，短停頓接著顯示不閃。
    expect(cues.map((c) => [c.start, c.end])).toEqual([[150_000, 1_000_000], [1_000_000, 3_600_000], [3_600_000, expect.any(Number)]]);
    const long = texts(say('我們明天早上要一起去市場買很多新鮮的蔬菜水果回來做晚餐', 0, 180));
    expect(long.length).toBeGreaterThan(1);
    for (const word of ['市場', '新鮮', '蔬菜', '水果', '晚餐']) expect(long.some((l) => l.includes(word))).toBe(true);
  });
  it('模型自己的分段優先，不在數字後面切', () => {
    // 停頓落在「用」附近，但模型的分段在「放」前面。
    const t: Token[] = [...say('這裡一共有', 0), { text: '8000', start: 1000, end: 1200 }, ...say('萬個人每天都在用', 1200), ...say('放照片', 3150).map((x, i) => ({ ...x, ...(!i && { first: true }) }))];
    expect(toCues(t, [{ start: 2_550_000, end: 2_850_000 }]).map((c) => c.text)).toEqual(['這裡一共有8000萬個人每天都在用', '放照片']);
  });
  it('短的列舉留在同一句', () => {
    expect(texts(say('那鍋子、盤子、碗筷、杯子。都要洗', 0))).toEqual(['那鍋子、盤子、碗筷、杯子', '都要洗']);
  });
  it('每句不超過 18 個字，時間不重疊', () => {
    const cues = toCues(say('這是一段完全沒有停頓也沒有標點符號的很長很長的一句話用來測試長度上限', 0), []);
    expect(cues.every((c) => [...c.text].length <= 18)).toBe(true);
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

describe('AI 校對', () => {
  const reply = (findings: unknown, stop_reason = 'end_turn'): ClaudeReply => ({ stop_reason, content: [{ type: 'thinking' }, { type: 'text', text: JSON.stringify({ findings }) }] });
  const b = { from: 1, to: 3 };
  const lines = ['前一句', '追海歐', '好玩嗎', '後一句'];
  it('整理建議：去掉等於沒改、重複、空白和對不上的句子，最多三個改法', () => {
    const found = readAdvice(reply([
      { id: 1, options: ['追海鷗', '追海歐', '追海鷗', ' ', '追海\n鷗', 'a', 'b', 'c'], reason: '同音字' },
      { id: 2, options: ['好玩嗎'], reason: '沒改' }, { id: 0, options: ['x'], reason: '' }, { id: 9, options: ['x'], reason: '' },
    ]), b, lines);
    expect([...found!]).toEqual([[1, { from: '追海歐', options: ['追海鷗', 'a', 'b'], reason: '同音字' }]]);
    expect(readAdvice(reply([]), b, lines)?.size).toBe(0);
  });
  it('被截斷、拒答、格式不對都算沒校對到', () => {
    for (const stop of ['max_tokens', 'refusal', 'schema_enforcement_failed']) expect(readAdvice(reply([], stop), b, lines)).toBeUndefined();
    expect(readAdvice({ stop_reason: 'end_turn', content: [{ type: 'text', text: '{' }] }, b, lines)).toBeUndefined();
  });
  it('長影片分批，失敗的那批算沒校對到，並帶上前後文和常用詞', async () => {
    const all = Array.from({ length: 130 }, (_, i) => `第${i}句`);
    const seen: { model: string; content: string }[] = [];
    const out = await proofread(all, '小魚、羽瑜', 'claude-opus-5-6', async (r) => {
      seen.push(r);
      const asked = JSON.parse(r.content).要校對的字幕 as { id: number; text: string }[];
      return seen.length === 2 ? reply([], 'refusal') : reply([{ id: asked[0].id, options: ['改'], reason: '' }]);
    });
    expect([[...out.advice.keys()], out.skipped]).toEqual([[0, 120], 60]);
    const second = JSON.parse(seen[1].content);
    expect([second.常用詞, second.前文.at(-1), second.後文[0]]).toEqual([['小魚', '羽瑜'], '第59句', '第120句']);
  });
  it('中途斷線，前面拿到的建議還在', async () => {
    let n = 0;
    const out = await proofread(Array(130).fill('句'), '', 'claude-opus-5-6', async () => { if (n++) throw new Error('斷線'); return reply([{ id: 3, options: ['改'], reason: '' }]); });
    expect([[...out.advice.keys()], out.skipped, out.error?.message]).toEqual([[3], 70, '斷線']);
  });
  it('常用詞用逗號隔開，英文名字裡的空格不拆', () => {
    expect(splitWords('小魚，阿嬤, Uncle Bob、七星潭，，')).toEqual(['小魚', '阿嬤', 'Uncle Bob', '七星潭']);
    expect(splitWords(' ，')).toEqual([]);
  });
  it('取消時馬上停，已經拿到的建議留著，不算出錯', async () => {
    const control = new AbortController();
    let n = 0;
    const out = await proofread(Array(130).fill('句'), '', 'claude-opus-5-6', async () => { if (n++) { control.abort(); return new Promise<never>(() => {}); } return reply([{ id: 3, options: ['改'], reason: '' }]); }, () => {}, control.signal);
    expect([[...out.advice.keys()], out.skipped, out.error, n]).toEqual([[3], 70, undefined, 2]);
    expect(await proofread(['句'], '', 'claude-opus-5-6', async () => { throw new Error('不該送出'); }, () => {}, control.signal)).toMatchObject({ skipped: 1 });
  });
  it('長得不合理的改法不收，理由太長就截斷', () => {
    const found = readAdvice(reply([{ id: 0, options: ['字'.repeat(24), '字'.repeat(23)], reason: '因'.repeat(100) }]), { from: 0, to: 1 }, ['句']);
    expect(found!.get(0)).toEqual({ from: '句', options: ['字'.repeat(23)], reason: '因'.repeat(60) });
  });
  it('可以選的模型和原生層用同一份清單', () => {
    expect(CLAUDE_MODELS.map((m) => m.id)).toContain('claude-opus-5-6');
  });
});

it('聲音切成小段加進來，算出的安靜段落和一次給整段相同', () => {
  const samples = Int16Array.from({ length: SPEECH_RATE * 4 }, (_, i) => (Math.floor(i / SPEECH_RATE) % 2 ? 0 : Math.sin(i / 5) * 8000));
  const all = new Loudness();
  for (let at = 0; at < samples.length; at += 777) all.add(samples.subarray(at, at + 777));
  expect(all.quiet(300_000)).toEqual(findQuiet(samples, 300_000));
  expect(all.quiet(300_000)).toHaveLength(2);
  expect(all.duration).toBe(4_000_000);
});
