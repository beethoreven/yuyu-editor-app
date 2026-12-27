import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Media } from '../src/core/model';
import { media as video } from './helpers';

/** 解碼用假的：記下每一次解了哪些時間，需要時可以卡住。 */
const decoder = vi.hoisted(() => ({ batches: [] as number[][], heard: [] as number[], gate: undefined as Promise<void> | undefined }));
vi.mock('mediabunny', async (original) => ({
  ...(await original() as object),
  VideoSampleSink: class {
    async* samplesAtTimestamps(times: Iterable<number>) {
      const batch: number[] = [];
      decoder.batches.push(batch);
      for (const t of times) { batch.push(t); await (decoder.gate ?? new Promise((r) => setTimeout(r, 0))); yield { drawWithFit() {}, close() {} }; }
    }
  },
  AudioBufferSink: class { async* buffers(from: number) { decoder.heard.push(from); await decoder.gate; yield { timestamp: from, buffer: { sampleRate: 20, getChannelData: () => new Float32Array(600).fill(0.5) } }; } },
}));
const { Thumbs } = await import('../src/ui/thumbs');
// 慢的電腦上，單一案例就會超過預設的 5 秒。
vi.setConfig({ testTimeout: 60_000 });

const live = new Set<string>();
let clock = 0;
let broken = false;
const pool = { use: async (_: Media, job: (v: unknown) => Promise<void>) => { if (broken) throw new Error('找不到檔案'); return job({ video: {}, audio: {}, offset: 0 }); } } as any;
const long = video('長片', 7200);
const quiet = async () => { for (let i = 0, seen = -1; i < 400; i++) { await new Promise((r) => setTimeout(r, 0)); const n = decoder.batches.flat().length + decoder.heard.length + live.size; if (n === seen && i > 20) return; seen = n; } };
beforeEach(() => {
  Object.assign(decoder, { batches: [], heard: [], gate: undefined });
  live.clear(); broken = false; clock = 100_000;
  vi.spyOn(performance, 'now').mockImplementation(() => clock);
  let n = 0;
  vi.spyOn(URL, 'createObjectURL').mockImplementation(() => { const u = `blob:${n++}`; live.add(u); return u; });
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation((u) => { live.delete(u); });
  Object.assign(globalThis, { ImageBitmap: class {}, OffscreenCanvas: class { getContext() { return {}; } async convertToBlob() { return new Blob(['x']); } } });
});
afterEach(() => vi.restoreAllMocks());

describe('縮圖', () => {
  it('同一次要的一排，附近的一起解一次', async () => {
    const t = new Thumbs(pool);
    for (let s = 0; s < 14; s++) t.look(long, s);
    await quiet();
    expect(decoder.batches).toEqual([Array.from({ length: 14 }, (_, s) => s)]);
    expect(t.image(long, 5)).toMatch(/^blob:/);
  });

  it('捲過去還沒解的不再解，看得到的都有', async () => {
    const t = new Thumbs(pool);
    let go!: () => void;
    decoder.gate = new Promise((r) => { go = r; });
    let leave: (() => void)[] = [];
    // 從頭捲到尾，每次只看得到二十格。
    for (let page = 0; page < 100; page++) {
      for (const f of leave) f();
      leave = Array.from({ length: 20 }, (_, i) => t.look(long, page * 60 + i * 3));
      await new Promise((r) => setTimeout(r, 0));
    }
    go();
    await quiet();
    expect(decoder.batches.flat().length).toBeLessThan(40);
    for (let i = 0; i < 20; i++) expect(t.image(long, 99 * 60 + i * 3)).toBeDefined();
  });

  it('捲過去之後再捲回來，會重新做', async () => {
    const t = new Thumbs(pool);
    t.look(long, 0);
    t.look(long, 100)();
    await quiet();
    expect(t.image(long, 100)).toBeUndefined();
    t.look(long, 100);
    await quiet();
    expect(t.image(long, 100)).toBeDefined();
  });

  it('面板在等的先做，讓位的之後還是會做完', async () => {
    const t = new Thumbs(pool);
    let go!: () => void;
    decoder.gate = new Promise((r) => { go = r; });
    for (let s = 0; s < 10; s++) t.look(long, s);
    await new Promise((r) => setTimeout(r, 0));
    t.look(long, 3000, true);
    go();
    await quiet();
    expect(decoder.batches[1]).toEqual([3000]);
    for (let s = 0; s < 10; s++) expect(t.image(long, s)).toBeDefined();
  });

  it('讀失敗之後隔幾秒會再試，不會一直重讀', async () => {
    const t = new Thumbs(pool);
    const tries = vi.spyOn(pool, 'use');
    broken = true;
    t.look(long, 0);
    t.listen(long, 0, 0);
    await quiet();
    expect(tries).toHaveBeenCalledTimes(2);
    broken = false;
    for (let i = 0; i < 20; i++) { t.retry(); t.look(long, 0)(); }
    await quiet();
    expect(tries).toHaveBeenCalledTimes(2);
    clock += 6000;
    t.retry();
    await quiet();
    expect(t.image(long, 0)).toBeDefined();
    expect(t.measured(long, 0, 0)).toBe(1);
  });

  it('看過的有上限，先丟最久沒看到的，正在看的不會丟', async () => {
    const t = new Thumbs(pool);
    t.look(long, 0);
    for (let s = 1; s <= 1500; s += 50) {
      const leave = Array.from({ length: 50 }, (_, i) => t.look(long, s + i));
      await quiet();
      for (const f of leave) f();
    }
    expect(live.size).toBeLessThanOrEqual(1000);
    expect(live.size).toBeGreaterThan(900);
    expect(live).toContain(t.image(long, 0));
    expect(t.image(long, 1500)).toBeDefined();
    expect(t.image(long, 1)).toBeUndefined();
    t.dispose();
    expect(live.size).toBe(0);
  });

  it('重新指定位置後，做到一半的舊結果不會留下來', async () => {
    const t = new Thumbs(pool);
    let go!: () => void;
    decoder.gate = new Promise((r) => { go = r; });
    const leave = t.look(long, 0);
    await new Promise((r) => setTimeout(r, 0));
    t.forget(long.id);
    leave();
    go();
    await quiet();
    expect(live.size).toBe(0);
  });
});

describe('波形', () => {
  it('只量看得到的，左邊先量；捲過去還沒量的不再量', async () => {
    const t = new Thumbs(pool);
    let go!: () => void;
    decoder.gate = new Promise((r) => { go = r; });
    let leave = () => {};
    for (let part = 0; part < 200; part++) { leave(); leave = t.listen(long, part, part + 1); await new Promise((r) => setTimeout(r, 0)); }
    go();
    await quiet();
    expect(decoder.heard).toEqual([0, 5970, 6000]);
    expect(t.measured(long, 199, 200)).toBe(2);
    expect(t.peaks(long)[5970 * 20]).toBe(0.5);
  });
});
