import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Media } from '../src/core/model';
import { FrameReader, MediaPool, type OpenVideo } from '../src/engine/frames';
import { Shelf } from '../src/engine/shelf';
import type { ByteSource } from '../src/engine/source';
import { media } from './helpers';

/** 影像的解碼用假的：每 0.1 秒一格，broken 之後的時間讀不到。 */
const decoder = vi.hoisted(() => ({ broken: Infinity, started: 0, open: 0 }));
vi.mock('mediabunny', async (original) => {
  class Sample {
    closed = false;
    displayWidth = 192; displayHeight = 108;
    constructor(readonly timestamp: number) { decoder.open++; }
    close() { if (!this.closed) { this.closed = true; decoder.open--; } }
    toVideoFrame() { if (this.closed) throw new Error('這一格已經關掉了'); return { displayWidth: 192, displayHeight: 108, close() {} }; }
  }
  return {
    ...(await original() as object),
    VideoSampleSink: class {
      async* samples(from: number, to = 10) {
        decoder.started++;
        for (let i = Math.floor(from * 10 + 1e-6); i / 10 < to; i++) { if (i / 10 > decoder.broken) throw new Error('讀取檔案失敗'); yield new Sample(i / 10); }
      }
    },
  };
});

/** 一秒的 WAV，用真的解析器打開。 */
function wav(): Uint8Array {
  const out = new Uint8Array(44 + 96000);
  const view = new DataView(out.buffer);
  const word = (at: number, text: string) => [...text].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)));
  word(0, 'RIFF'); view.setUint32(4, out.length - 8, true); word(8, 'WAVEfmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, 48000, true); view.setUint32(28, 96000, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true); word(36, 'data'); view.setUint32(40, 96000, true);
  return out;
}
const data = wav();
const files = { opened: 0, closed: 0, missing: false, unreadable: false };
const open = async (): Promise<ByteSource> => {
  if (files.missing) throw new Error('找不到檔案');
  files.opened++;
  return { size: data.length, read: async (a, b) => { if (files.unreadable) throw new Error('讀取檔案失敗'); return data.slice(a, b); }, close: () => { files.closed++; } };
};
const sound = (id: string): Media => ({ ...media(id, 1), kind: 'audio' });
/** 直接向打開的素材要資料，繞過套件自己的快取。 */
const readFrom = (v: OpenVideo) => (v.input as unknown as { source: { _options: { read(a: number, b: number): Promise<Uint8Array> } } }).source._options.read(0, 10);
/** 借一下馬上還。 */
const borrow = async (pool: MediaPool, m: Media): Promise<OpenVideo> => { const { value, release } = await pool.holdVideo(m); release(); return value; };
const calm = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => { vi.useFakeTimers(); Object.assign(files, { opened: 0, closed: 0, missing: false, unreadable: false }); Object.assign(decoder, { broken: Infinity, started: 0, open: 0 }); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('開著的素材', () => {
  it('只留最近用到的幾支，剛讀過的不馬上關', async () => {
    const pool = new MediaPool(open);
    for (let i = 0; i < 30; i++) await borrow(pool, sound(`${i}`));
    expect(files.closed).toBe(0);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(files.opened - files.closed).toBe(8);
    await borrow(pool, sound('29'));
    expect(files.opened).toBe(30);
    pool.dispose();
    await calm();
    expect(files.closed).toBe(30);
    expect(vi.getTimerCount()).toBe(0);
  });
  it('有人在用的一律不關，用完才關', async () => {
    const pool = new MediaPool(open);
    const held = await Promise.all(Array.from({ length: 20 }, (_, i) => pool.holdVideo(sound(`${i}`))));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(files.closed).toBe(0);
    for (const h of held) { h.release(); h.release(); }
    await vi.advanceTimersByTimeAsync(30_000);
    expect(files.opened - files.closed).toBe(8);
    pool.dispose();
  });
  it('一直在讀的不會因為太久沒有重新要求就被關掉', async () => {
    const pool = new MediaPool(open);
    const long = await borrow(pool, sound('長'));
    const { input } = long;
    for (let i = 0; i < 20; i++) { await borrow(pool, sound(`${i}`)); await readFrom(long); await vi.advanceTimersByTimeAsync(4000); }
    expect(input.disposed).toBe(false);
    expect(files.opened - files.closed).toBeLessThanOrEqual(11);
    pool.dispose();
  });
  it('專案關掉之後不再開檔', async () => {
    const pool = new MediaPool(open);
    pool.dispose();
    await expect(pool.holdVideo(sound('a'))).rejects.toThrow();
    expect(files.opened).toBe(0);
  });
});

describe('打不開的素材', () => {
  const fails = async (pool: MediaPool, times: number, m = sound('a')) => { for (let i = 0; i < times; i++) await expect(pool.holdVideo(m)).rejects.toThrow(); };
  it('幾秒內不重試，之後會自己恢復', async () => {
    files.missing = true;
    let tried = 0;
    const pool = new MediaPool(() => { tried++; return open(); });
    await fails(pool, 60);
    expect(tried).toBe(1);
    files.missing = false;
    await fails(pool, 1);
    await vi.advanceTimersByTimeAsync(6000);
    await borrow(pool, sound('a'));
    expect(tried).toBe(2);
    pool.dispose();
  });
  it('重新指定位置之後馬上再試', async () => {
    files.missing = true;
    const pool = new MediaPool(open);
    await fails(pool, 1);
    files.missing = false;
    pool.forget('a');
    await borrow(pool, sound('a'));
    pool.dispose();
  });
  it('開得了但讀不懂的檔案，開幾次就關幾次', async () => {
    const pool = new MediaPool(async () => { files.opened++; return { size: 5000, read: async (a, b) => new Uint8Array(b - a).fill(7), close: () => { files.closed++; } }; });
    await fails(pool, 60);
    await calm();
    expect([files.opened, files.closed]).toEqual([1, 1]);
    pool.dispose();
  });
  it('用到一半讀不到，下次重新開檔；一直讀不到也不會每一格都重開', async () => {
    const pool = new MediaPool(open);
    const first = await borrow(pool, sound('a'));
    await vi.advanceTimersByTimeAsync(60_000);
    files.unreadable = true;
    await expect(readFrom(first)).rejects.toThrow('讀取檔案失敗');
    files.unreadable = false;
    const second = await borrow(pool, sound('a'));
    expect(second.input).not.toBe(first.input);
    files.unreadable = true;
    await expect(readFrom(second)).rejects.toThrow();
    await fails(pool, 60);
    expect(files.opened).toBe(2);
    pool.dispose();
  });
});

describe('讀取器', () => {
  const video = media('v', 10);
  const fake = (rotation = 0) => {
    const make = () => ({ input: { dispose() {} }, video: { getRotation: async () => rotation }, audio: null, offset: 0, transfer: 'sdr' });
    let now = make();
    return { pool: { video: async () => now, holdVideo: async () => ({ value: now, release() {} }) } as unknown as MediaPool, renew: () => { now = make(); } };
  };
  const stamp = async (r: FrameReader, seconds: number, direction: 1 | -1 = 1) => (await r.at(seconds * 1e6, direction))?.stamp.split('@')[1];
  it('讀到一半出錯一次，檔案好了就恢復', async () => {
    const r = new FrameReader(fake().pool, video);
    expect(await stamp(r, 0.5)).toBe('0.5');
    decoder.broken = 1;
    await expect(r.at(1.25e6, 1)).rejects.toThrow('讀取檔案失敗');
    decoder.broken = Infinity;
    expect(await stamp(r, 1.3)).toBe('1.3');
    r.close();
    await calm();
    expect(decoder.open).toBe(0);
  });
  it('同一個地方一直解不開時，不會每一格都重新解', async () => {
    decoder.broken = 1;
    const r = new FrameReader(fake().pool, video);
    for (let i = 0; i < 60; i++) await expect(r.at(1.25e6 + i * 16_000, 1)).rejects.toThrow();
    expect(decoder.started).toBeLessThanOrEqual(4);
    expect(await stamp(r, 0.2)).toBe('0.2');
    r.close();
  });
  it('素材重新開檔後換新的，不繼續讀舊的', async () => {
    const { pool, renew } = fake();
    const r = new FrameReader(pool, video);
    await stamp(r, 0.5);
    await stamp(r, 0.6);
    expect(decoder.started).toBe(1);
    renew();
    expect(await stamp(r, 0.7)).toBe('0.7');
    expect(decoder.started).toBe(2);
    r.close();
  });
  it('倒著讀到一半出錯，之後再讀的是對的那一格', async () => {
    const images = { open: 0 };
    vi.stubGlobal('createImageBitmap', async () => { images.open++; return { close() { images.open--; } }; });
    const r = new FrameReader(fake().pool, video);
    decoder.broken = 1.15;
    await expect(r.at(1.4e6, -1)).rejects.toThrow();
    decoder.broken = Infinity;
    expect(await stamp(r, 1.4, -1)).toBe('1.4');
    r.close();
    await calm();
    expect(images.open).toBe(0);
  });
});

describe('照片', () => {
  it('還在畫的那一張不會被後面的擠掉', async () => {
    const closed: string[] = [];
    const pool = new MediaPool(async (m) => ({ size: 1, read: async () => new TextEncoder().encode(m.id[0]) }));
    vi.stubGlobal('createImageBitmap', async (b: Blob) => { const id = await b.text(); return { width: 10, height: 10, close: () => closed.push(id) }; });
    const photo = (id: string): Media => ({ ...media(id, 0), kind: 'image' });
    const reader = new FrameReader(pool, photo('甲'));
    await reader.at(0, 1);
    for (let i = 0; i < 40; i++) await pool.image(photo(`乙${i}`));
    await calm();
    expect(closed.length).toBeGreaterThan(20);
    expect(await reader.at(0, 1)).toMatchObject({ width: 10 });
    reader.close();
    pool.dispose();
  });
});

it('架子：超過上限先丟最久沒用的', async () => {
  const closed: number[] = [];
  const shelf = new Shelf<number>(2, (n) => { closed.push(n); });
  const get = (n: number) => shelf.get(`${n}`, async () => n);
  await get(1); await get(2); await get(1); await get(3);
  await calm();
  expect(closed).toEqual([2]);
  shelf.clear();
  await calm();
  expect(closed.sort()).toEqual([1, 2, 3]);
});
