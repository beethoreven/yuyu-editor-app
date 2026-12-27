import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type Media, type Project, SECOND, defaultTextStyle, defaultTransform, newId, newProject } from '../src/core/model';
import { updateClip } from '../src/core/timeline';
import type { MediaPool } from '../src/engine/frames';
import { addOwnFilter } from '../src/engine/looks';
import { clearTextCache } from '../src/engine/text';
import { media, project } from './helpers';

/** 讀取器和畫布用假的，只數開了幾次、畫了幾次。素材每秒 30 格。 */
const log = vi.hoisted(() => ({ opened: [] as string[], closed: [] as string[], draws: 0, faces: 0, missing: new Set<string>() }));
vi.mock('../src/engine/renderer', () => ({
  TRANSITIONS: [],
  Renderer: class {
    canvas = { width: 1920, height: 1080 };
    draw(...a: unknown[]) { log.draws++; log.faces = (a[4] as Map<string, unknown>).size; }
    capture() { return { width: 1920, height: 1080 }; }
    resize() {} dispose() {}
  },
}));
vi.mock('../src/engine/frames', async (original) => ({
  ...(await original() as object),
  FrameReader: class {
    constructor(_: unknown, private m: Media) { log.opened.push(m.id); }
    async at(t: number) { if (log.missing.has(this.m.id)) throw new Error('找不到檔案'); return { stamp: `${this.m.id}@${this.m.kind === 'image' ? 0 : Math.floor((t / 1e6) * 30 + 1e-6)}` }; }
    close() { log.closed.push(this.m.id); }
  },
}));
vi.mock('../src/engine/fonts', () => ({ needFont: async () => {} }));
const { Stage } = await import('../src/engine/stage');

const face = { center: [0.5, 0.5], axes: [0.1, 0.1], angle: 0, eyes: [], eye: 0, nose: [0, 0], mouth: [0, 0], mouthWidth: 0, cheeks: [], jaws: [], chin: [0, 0] };
const track = JSON.stringify({ from: 0, to: 1e7, frames: [{ time: 0, faces: [face] }] });
let reads: string[] = [];
let bad = false;
const pool = { text: async (m: Media, parse: (t: string) => unknown) => { reads.push(m.location); if (bad) throw new Error('讀取檔案失敗'); return parse(track); } } as unknown as MediaPool;
const canvas = {} as OffscreenCanvas;

beforeEach(() => { Object.assign(log, { opened: [], closed: [], draws: 0, faces: 0, missing: new Set() }); reads = []; bad = false; vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

/** 照螢幕的速度畫一段。 */
async function run(p: Project, hz: number, from: number, to: number, lazy = true) {
  const stage = new Stage(canvas, pool);
  for (let i = Math.round(from * hz); i < to * hz; i++) {
    const t = Math.round((i / hz) * SECOND);
    stage.prepare(p, t);
    await stage.render(p, t, lazy);
    await vi.advanceTimersByTimeAsync(1000 / hz);
  }
  return stage;
}

describe('換片段', () => {
  for (const hz of [60, 120, 144]) it(`${hz}Hz 的螢幕，先準備好的下一段不會還沒用到就關掉`, async () => {
    (await run(project(['a', 3], ['b', 3]), hz, 0, 4)).dispose();
    expect(log.opened.filter((id) => id === 'b')).toHaveLength(1);
    expect(log.opened.filter((id) => id === 'a')).toHaveLength(1);
  });
  it('輸出時照格數算，不看時間', async () => {
    const p = project(['a', 1], ['b', 5]);
    const stage = new Stage(canvas, pool, true);
    for (let i = 0; i < 100; i++) { await stage.render(p, Math.round((i / 30) * SECOND)); await vi.advanceTimersByTimeAsync(3000); }
    expect(log.opened).toEqual(['a', 'b']);
    expect(log.closed).toEqual(['a']);
    stage.dispose();
  });
});

describe('和畫布上的一樣就不重畫', () => {
  const draws = async (p: Project, lazy = true) => { log.draws = 0; (await run(p, 60, 0, 1, lazy)).dispose(); return log.draws; };
  const base = project(['a', 5]);
  const with_ = (item: object): Project => ({ ...base, items: [{ id: 'x', start: 0, duration: SECOND, transform: defaultTransform(), keyframes: [], ...item } as unknown as Project['items'][number]] });
  const words = { type: 'text', text: '字', style: defaultTextStyle() };

  it('螢幕 60Hz、素材 30 格，只畫一半；沒有要求跳過時每一格都畫', async () => {
    expect(await draws(base)).toBe(30);
    expect(await draws(base, false)).toBe(60);
    expect(await draws(with_(words))).toBe(30);
  });
  it('會動的東西每一格都畫', async () => {
    expect(await draws(with_({ ...words, animateLoop: { id: 'float', duration: SECOND } }))).toBe(60);
    expect(await draws(with_({ type: 'effect', effectId: 'snow', strength: 1 }))).toBe(60);
    const two = updateClip(project(['a', 2], ['b', 2]), 'a', { transition: { id: 'Fade', duration: SECOND } });
    (await run(two, 60, 1, 2)).dispose();
    const beauty = updateClip(base, 'a', { beauty: { location: 'project:臉.json', from: 0, to: 5e6 } as never });
    expect(await draws(beauty)).toBe(60);
  });
  it('同一刻，但專案、大小、字型或濾鏡變了就要畫', async () => {
    const stage = new Stage(canvas, pool);
    const again = async (p = base) => { log.draws = 0; await stage.render(p, 0, true); return log.draws; };
    expect(await again()).toBe(1);
    expect(await again()).toBe(0);
    expect(await again({ ...base })).toBe(1);
    await stage.render(base, 0);
    expect(await again()).toBe(0);
    stage.renderer.canvas.width = 640;
    expect(await again()).toBe(1);
    clearTextCache();
    expect(await again()).toBe(1);
    addOwnFilter(`own-${newId()}`, '我的', (c) => c);
    expect(await again()).toBe(1);
    stage.renew();
    expect(await again()).toBe(1);
    stage.dispose();
  });
  it('另外合成一張不影響判斷', async () => {
    const stage = new Stage(canvas, pool);
    await stage.render(base, 0, true);
    await stage.capture(base, 2 * SECOND);
    await stage.render(base, 0, true);
    expect(log.draws).toBe(1);
    stage.dispose();
  });
});

describe('讀不到的東西', () => {
  const beauty = (location: string) => updateClip(project(['a', 5]), 'a', { beauty: { location, from: 0, to: 5e6 } as never });
  it('美顏資料讀不到會提示，讀得到之後恢復', async () => {
    const stage = new Stage(canvas, pool);
    let told = 0;
    stage.onBroken = () => { told++; };
    bad = true;
    const p = beauty('project:臉.json');
    for (let i = 0; i < 5; i++) await stage.render(p, 0);
    expect([[...stage.broken.keys()], told, log.faces]).toEqual([['beauty:project:臉.json'], 1, 0]);
    bad = false;
    await stage.render(p, 0);
    expect([stage.broken.size, told, log.faces]).toEqual([0, 2, 1]);
    const strict = new Stage(canvas, pool, true);
    bad = true;
    await expect(strict.render(p, 0)).rejects.toThrow('讀取檔案失敗');
    stage.dispose(); strict.dispose();
  });
  it('美顏重做之後，舊的結果不留著，舊的提示也拿掉', async () => {
    const stage = new Stage(canvas, pool);
    await stage.render(beauty('project:一.json'), 0);
    await stage.render(beauty('project:二.json'), 0);
    await stage.render(beauty('project:二.json'), 0);
    expect(reads).toEqual(['project:一.json', 'project:二.json']);
    await stage.render(beauty('project:一.json'), 0);
    expect(reads).toHaveLength(3);
    bad = true;
    await stage.render(beauty('project:三.json'), 0);
    expect(stage.broken.size).toBe(1);
    await stage.render(project(['a', 5]), 0);
    expect(stage.broken.size).toBe(0);
    stage.dispose();
  });
  it('自己加的貼紙不見了，預覽會提示，輸出會停下來', async () => {
    const own: Media = { ...media('圖', 0), kind: 'image' };
    const p: Project = { ...newProject('x'), media: { 圖: own }, items: [{ id: 's', type: 'sticker', assetId: 'media:圖', start: 0, duration: SECOND, transform: defaultTransform(), keyframes: [] }] };
    const gone = { holdImage: async () => { throw new Error('找不到檔案'); } } as unknown as MediaPool;
    const stage = new Stage(canvas, gone);
    await stage.render(p, 0);
    expect([...stage.broken.keys()]).toEqual(['圖']);
    await expect(new Stage(canvas, gone, true).render(p, 0)).rejects.toThrow('找不到檔案');
    stage.dispose();
  });
  it('關掉之後不再畫，也不會一直等', async () => {
    const stage = new Stage(canvas, pool);
    const late = stage.render(project(['a', 5]), 0);
    stage.dispose();
    await expect(late).rejects.toThrow();
    await expect(stage.capture(project(['a', 5]), 0)).rejects.toThrow();
    expect([log.draws, vi.getTimerCount()]).toEqual([0, 0]);
  });
});
