import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { STICKERS } from '../src/assets/catalog';
import { newId, newProject } from '../src/core/model';
import { addFont, needFont, removeFont } from '../src/engine/fonts';
import type { MediaPool } from '../src/engine/frames';
import { FILTERS, addOwnFilter, effectOf, filterOf, removeOwnFilter } from '../src/engine/looks';
import { Model, releaseModels } from '../src/engine/models';
import { clearStickers, stickerAt } from '../src/engine/stickers';

const bright = (c: [number, number, number]) => c;

describe('濾鏡和特效', () => {
  it('自己匯入的只認 App 自己產生的 id，內建的換不掉', () => {
    const [id, mono] = [`own-${newId()}`, filterOf('mono')];
    addOwnFilter(id, '我的', bright);
    for (const bad of ['mono', 'own-', 'own-1', '__proto__', `own-${newId()}x`]) { addOwnFilter(bad, '假的', bright); expect(filterOf(bad)?.name).not.toBe('假的'); }
    expect(filterOf(id)).toEqual({ name: '我的', apply: bright });
    expect(filterOf('mono')).toBe(mono);
    expect(Object.keys(FILTERS)).toHaveLength(12);
    removeOwnFilter(id);
    removeOwnFilter('mono');
    expect([filterOf(id), filterOf('mono')]).toEqual([undefined, mono]);
  });
  it('物件本來就有的名稱查不到東西', () => {
    for (const id of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) expect([filterOf(id), effectOf(id)]).toEqual([undefined, undefined]);
    expect(filterOf(undefined)).toBeUndefined();
    expect(effectOf('snow')?.name).toBe('飄雪');
  });
});

describe('自己匯入的字型', () => {
  const fonts = new Set<unknown>();
  let loads = 0;
  let wait: Promise<void>;
  beforeEach(() => {
    loads = 0; wait = Promise.resolve(); fonts.clear();
    vi.stubGlobal('document', { fonts });
    vi.stubGlobal('FontFace', class { constructor(readonly family: string, readonly source: unknown) {} async load() { loads++; await wait; if (!(this.source as ArrayBuffer).byteLength && typeof this.source !== 'string') throw new Error(); return this; } });
  });
  afterEach(() => vi.unstubAllGlobals());
  const data = new ArrayBuffer(8);

  it('同一個只加一次，移除之後不留', async () => {
    const family = `own-${newId()}`;
    for (let i = 0; i < 5; i++) await addFont(family, data);
    expect([loads, fonts.size]).toEqual([1, 1]);
    removeFont(family);
    expect(fonts.size).toBe(0);
    await addFont(family, data);
    expect(fonts.size).toBe(1);
    removeFont(family);
  });
  it('名稱和內建的相同就略過', async () => {
    await addFont('jf-openhuninn', data);
    expect([loads, fonts.size]).toEqual([0, 0]);
    await needFont('jf-openhuninn');
    const before = fonts.size;
    removeFont('jf-openhuninn');
    expect([before, fonts.size]).toEqual([1, 1]);
  });
  it('載入途中就移除，晚到的不會再放進去', async () => {
    const family = `own-${newId()}`;
    let go!: () => void;
    wait = new Promise((r) => { go = r; });
    const adding = addFont(family, data);
    removeFont(family);
    go();
    await adding;
    expect(fonts.size).toBe(0);
  });
  it('打不開的字型會說明，之後可以再試', async () => {
    const family = `own-${newId()}`;
    await expect(addFont(family, new ArrayBuffer(0))).rejects.toThrow('打不開');
    await addFont(family, data);
    expect(fonts.size).toBe(1);
    removeFont(family);
  });
});

describe('動態貼紙', () => {
  const open = { count: 0 };
  beforeEach(() => {
    open.count = 0;
    vi.stubGlobal('fetch', async () => ({ blob: async () => new Blob(['x'], { type: 'image/webp' }) }));
    vi.stubGlobal('createImageBitmap', async () => { open.count++; let closed = false; return { width: 100, height: 100, get closed() { return closed; }, close() { closed = true; open.count--; } }; });
    vi.stubGlobal('ImageDecoder', class { tracks = { ready: Promise.resolve(), selectedTrack: { frameCount: 10 } }; async decode() { return { image: { duration: 100_000, displayWidth: 512, close() {} } }; } close() {} });
  });
  afterEach(() => vi.unstubAllGlobals());
  const moving = STICKERS.filter((s) => s.animated).slice(0, 14);
  const project = newProject('x');
  const show = (id: string, at = 0) => stickerAt(id, at, project, {} as MediaPool);

  it('只留最近用到的幾個，關掉專案時全部放掉', async () => {
    for (const s of moving) (await show(s.id))!.release();
    await Promise.resolve();
    expect(moving.length).toBe(14);
    expect(open.count).toBe(80);
    clearStickers();
    await Promise.resolve();
    expect(open.count).toBe(0);
  });
  it('還在畫的那一張，畫完才關', async () => {
    const held = (await show(moving[0].id, 250_000))!;
    expect(held.value.stamp).toBe(`${moving[0].id}#2`);
    for (const s of moving.slice(1)) (await show(s.id))!.release();
    clearStickers();
    await Promise.resolve();
    expect([(held.value.image as unknown as { closed: boolean }).closed, open.count]).toEqual([false, 10]);
    held.release();
    await Promise.resolve();
    expect(open.count).toBe(0);
  });
});

describe('模型', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });
  const make = () => {
    const log = { loaded: 0, freed: [] as number[] };
    return { log, model: new Model(async () => ++log.loaded, (n) => { log.freed.push(n); }) };
  };
  it('連續用只載入一次，閒置一分鐘才放掉', async () => {
    const { log, model } = make();
    await model.use(async () => {});
    await vi.advanceTimersByTimeAsync(50_000);
    await model.use(async () => {});
    await vi.advanceTimersByTimeAsync(50_000);
    expect(log).toEqual({ loaded: 1, freed: [] });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(log.freed).toEqual([1]);
  });
  it('正在用的時候要求放掉，等用完才放，下次重新載入', async () => {
    const { log, model } = make();
    let done!: () => void;
    const job = model.use(() => new Promise<void>((r) => { done = r; }));
    await vi.advanceTimersByTimeAsync(120_000);
    releaseModels();
    await vi.advanceTimersByTimeAsync(0);
    expect(log.freed).toEqual([]);
    done();
    await job;
    await vi.advanceTimersByTimeAsync(0);
    expect(log.freed).toEqual([1]);
    await model.use(async (n) => expect(n).toBe(2));
    releaseModels();
    expect(vi.getTimerCount()).toBe(0);
  });
  it('載入失敗不會記住，下次重來', async () => {
    let fail = true;
    const model = new Model(async () => { if (fail) throw new Error('載入失敗'); return 1; }, () => {});
    await expect(model.use(async () => {})).rejects.toThrow('載入失敗');
    fail = false;
    expect(await model.use(async (n) => n)).toBe(1);
    model.release();
  });
});
