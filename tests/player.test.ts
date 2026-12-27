import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type Project, SECOND } from '../src/core/model';
import { updateClip } from '../src/core/timeline';
import type { MediaPool } from '../src/engine/frames';
import { project } from './helpers';

/** 畫面和聲音都用假的：畫一格要等一下，聲音的時間由測試決定。 */
const fake = vi.hoisted(() => ({
  jobs: [] as string[], running: 0, overlap: false, whole: 0, lazy: 0, starts: 0, updates: 0, heard: 0,
  ready: Promise.resolve() as Promise<void>, stages: [] as { renderer: { onRestored(): void }; renewed: number }[],
}));
vi.mock('../src/engine/stage', () => ({
  Stage: class {
    renderer = { resize() {}, onRestored() {} };
    renewed = 0;
    closed = false;
    constructor() { fake.stages.push(this); }
    private async job<T>(name: string, make: () => T): Promise<T> {
      if (this.closed) throw new Error('預覽已經關掉了');
      if (fake.running++) fake.overlap = true;
      await new Promise((r) => setTimeout(r, 5));
      fake.running--;
      fake.jobs.push(name);
      return make();
    }
    render(_: Project, time: number, lazy = false) { if (lazy) fake.lazy++; else fake.whole++; return this.job(`畫 ${time / 1e6}`, () => {}); }
    capture(_: Project, time: number) { return this.job(`拍 ${time / 1e6}`, () => ({ width: 640, height: 360, time })); }
    prepare() {}
    renew() { this.renewed++; }
    dispose() { this.closed = true; }
  },
}));
vi.mock('../src/engine/audio', () => ({
  LiveAudio: class { from = 0; async start(_: Project, from: number) { fake.starts++; this.from = from; fake.heard = 0; await fake.ready; } update() { fake.updates++; } now() { return this.from + fake.heard; } stop() {} dispose() {} },
}));
const { Player } = await import('../src/engine/player');

let screen: (() => void)[] = [];
let errors: string[] = [];
let toggles: boolean[] = [];
/** 螢幕更新一次，時間往前 1/60 秒。 */
async function tick(count = 1) {
  for (let i = 0; i < count; i++) { fake.heard += Math.round(SECOND / 60); const now = screen; screen = []; now.forEach((f) => f()); await vi.advanceTimersByTimeAsync(16); }
}
const make = (p = project(['a', 10])) => {
  const player = new Player({} as HTMLCanvasElement, {} as MediaPool, p, (e) => errors.push((e as Error).message));
  player.onPlaying = (on) => toggles.push(on);
  return player;
};
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('requestAnimationFrame', (f: () => void) => screen.push(f));
  vi.stubGlobal('createImageBitmap', async (p: object) => ({ ...p, close() {} }));
  Object.assign(fake, { jobs: [], running: 0, overlap: false, whole: 0, lazy: 0, starts: 0, updates: 0, heard: 0, ready: Promise.resolve(), stages: [] });
  [screen, errors, toggles] = [[], [], []];
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('播放和暫停', () => {
  it('聲音還沒準備好就連按，只會有一個迴圈，通知成對', async () => {
    let go!: () => void;
    fake.ready = new Promise((r) => { go = r; });
    const player = make();
    void player.play(); player.pause(); void player.play(); player.pause(); void player.play();
    go();
    await vi.advanceTimersByTimeAsync(0);
    expect(screen).toHaveLength(1);
    let told = 0;
    player.subscribe(() => { told++; });
    await tick(60);
    expect([screen.length, told]).toEqual([1, 60]);
    expect(toggles).toEqual([true, false, true, false, true]);
    player.dispose();
    expect(toggles).toEqual([true, false, true, false, true, false]);
    await tick();
    expect(screen).toHaveLength(0);
  });
  it('播到結尾會停，而且只通知一次；沒有內容時不播', async () => {
    const player = make(project(['a', 0.5]));
    await player.play();
    await tick(40);
    expect([player.isPlaying, player.time, toggles]).toEqual([false, SECOND / 2, [true, false]]);
    player.pause();
    player.dispose();
    expect(toggles).toEqual([true, false]);
    const empty = make(project());
    await empty.play();
    expect(toggles).toHaveLength(2);
    empty.dispose();
  });
  it('聲音放不出來就停下來說明', async () => {
    fake.ready = Promise.reject(new Error('沒有聲音裝置'));
    fake.ready.catch(() => {});
    const player = make();
    await player.play();
    expect([player.isPlaying, toggles, errors, screen.length]).toEqual([false, [true, false], ['沒有聲音裝置'], 0]);
    player.dispose();
  });
  it('播放中修改不重開聲音，跳到別的時間才重開', async () => {
    const player = make();
    await player.play();
    await tick(10);
    for (let i = 0; i < 20; i++) { player.setProject(updateClip(project(['a', 10]), 'a', { volume: i / 20 })); await tick(); }
    expect([fake.starts, fake.updates]).toEqual([1, 20]);
    expect(player.time / SECOND).toBeCloseTo(0.5, 1);
    player.seek(3 * SECOND);
    await tick(6);
    expect(fake.starts).toBe(2);
    expect(player.time / SECOND).toBeCloseTo(3.1, 1);
    expect(screen).toHaveLength(1);
    player.dispose();
  });
});

describe('重畫', () => {
  it('播放的每一格可以跳過一樣的，其他要求一律照畫', async () => {
    const player = make();
    player.refresh();
    await vi.advanceTimersByTimeAsync(10);
    expect([fake.whole, fake.lazy]).toEqual([1, 0]);
    await player.play();
    await tick(10);
    expect(fake.lazy).toBeGreaterThan(5);
    const { whole } = fake;
    player.refresh();
    await tick(3);
    expect(fake.whole).toBe(whole + 1);
    player.pause();
    await vi.advanceTimersByTimeAsync(20);
    expect(fake.whole).toBe(whole + 2);
    player.dispose();
  });
  it('看不到的時候不畫，時間照走，回來補畫一次', async () => {
    const player = make();
    await player.play();
    await tick(5);
    player.setVisible(false);
    const { length } = fake.jobs;
    // 畫面的迴圈在看不到時可能完全不動，時間要靠自己走。
    screen = [];
    for (let i = 0; i < 10; i++) { fake.heard += SECOND / 5; await vi.advanceTimersByTimeAsync(200); }
    player.refresh();
    await vi.advanceTimersByTimeAsync(20);
    expect(fake.jobs.length - length).toBeLessThanOrEqual(1);
    expect(player.time / SECOND).toBeGreaterThan(1.8);
    expect(player.isPlaying).toBe(true);
    const { whole } = fake;
    player.setVisible(true);
    await tick(3);
    expect(fake.whole).toBe(whole + 1);
    expect(screen).toHaveLength(1);
    player.dispose();
  });
  it('看不到的時候播完一樣會停', async () => {
    const player = make(project(['a', 1]));
    await player.play();
    player.setVisible(false);
    screen = [];
    fake.heard = 2 * SECOND;
    await vi.advanceTimersByTimeAsync(300);
    expect([player.isPlaying, toggles]).toEqual([false, [true, false]]);
    player.dispose();
  });
  it('顯示晶片恢復後重畫', async () => {
    const player = make();
    fake.stages[0].renderer.onRestored();
    await vi.advanceTimersByTimeAsync(10);
    expect([fake.stages[0].renewed, fake.whole]).toEqual([1, 1]);
    player.dispose();
  });
  it('畫失敗一次，之後的要求還是會畫', async () => {
    const player = make();
    const stage = fake.stages[0] as unknown as { render(): Promise<void> };
    const { render } = stage;
    stage.render = async () => { throw new Error('畫不出來'); };
    player.refresh();
    player.refresh();
    await vi.advanceTimersByTimeAsync(10);
    expect(errors).toEqual(['畫不出來', '畫不出來']);
    stage.render = render;
    player.refresh();
    await vi.advanceTimersByTimeAsync(10);
    expect(fake.jobs).toHaveLength(1);
    player.dispose();
  });
});

describe('拍下某一刻', () => {
  it('和重畫排隊，不會同時用讀取器', async () => {
    const player = make();
    await player.play();
    await tick(5);
    const shot = player.snapshot(7 * SECOND);
    player.refresh();
    await tick(10);
    expect(await shot).toMatchObject({ width: 640, height: 360, time: 7 * SECOND });
    expect(fake.jobs).toContain('拍 7');
    expect(fake.overlap).toBe(false);
    player.dispose();
  });
  it('關掉之後會說明，不會一直等', async () => {
    const player = make();
    player.refresh();
    const shot = player.snapshot(0);
    player.dispose();
    const late = player.snapshot(0);
    const both = Promise.allSettled([shot, late]);
    await vi.advanceTimersByTimeAsync(20);
    expect((await both).map((r) => r.status)).toEqual(['rejected', 'rejected']);
    expect(errors).toEqual([]);
  });
});
