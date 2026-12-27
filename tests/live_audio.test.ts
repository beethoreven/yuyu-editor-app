import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type Project, SECOND } from '../src/core/model';
import { updateClip } from '../src/core/timeline';
import type { MediaPool } from '../src/engine/frames';
import { caption, project } from './helpers';

/** 解碼用假的：每 0.5 秒一塊。decoding 記下每次從哪裡開始解。 */
const log = vi.hoisted(() => ({ decoding: [] as string[], held: 0 }));
vi.mock('mediabunny', async (original) => ({
  ...(await original() as object),
  AudioBufferSink: class {
    constructor(private id: string) {}
    async* buffers(from: number, to: number) {
      log.decoding.push(`${this.id}@${from.toFixed(1)}`);
      for (let t = Math.floor(from * 2) / 2; t < to; t += 0.5) yield { buffer: { duration: 0.5 }, timestamp: t };
    }
  },
}));
const { LiveAudio } = await import('../src/engine/audio');

/** 記下音量排程的假聲音引擎；at 算出某一刻的音量。 */
class Param {
  value = 1;
  events: { type: 'set' | 'ramp'; value: number; time: number }[] = [];
  private add(type: 'set' | 'ramp', value: number, time: number) { this.events.push({ type, value, time }); this.events.sort((a, b) => a.time - b.time); }
  setValueAtTime(value: number, time: number) { this.add('set', value, time); }
  linearRampToValueAtTime(value: number, time: number) { this.add('ramp', value, time); }
  cancelScheduledValues(time: number) { this.events = this.events.filter((e) => e.time < time); }
  at(time: number): number {
    const i = this.events.findLastIndex((e) => e.time <= time);
    const [a, b] = [this.events[i], this.events[i + 1]];
    if (!a) return this.value;
    return b?.type === 'ramp' ? a.value + ((b.value - a.value) * (time - a.time)) / (b.time - a.time) : a.value;
  }
}
class Node { on = true; gain = new Param(); connect() {} disconnect() { this.on = false; } }
class Context {
  static last: Context;
  currentTime = 0; outputLatency = 0; destination = {}; state = 'running';
  gains: Node[] = []; started: { gain: Node; when: number; offset: number; duration: number }[] = [];
  resuming: Promise<void> = Promise.resolve();
  constructor() { Context.last = this; }
  createGain() { const n = new Node(); this.gains.push(n); return n; }
  createBufferSource() { let gain: Node; return { playbackRate: { value: 1 }, connect: (n: Node) => { gain = n; }, start: (when: number, offset: number, duration: number) => { this.started.push({ gain, when, offset, duration }); } }; }
  async resume() { await this.resuming; if (this.state === 'closed') throw new Error('已經關掉了'); this.state = 'running'; }
  async suspend() { this.state = 'suspended'; }
  async close() { this.state = 'closed'; }
}
const pool = { holdVideo: async (m: { id: string }) => { log.held++; return { value: { audio: m.id, offset: 0 }, release: () => { log.held--; } }; } } as unknown as MediaPool;
let errors: unknown[] = [];
const make = () => { const audio = new LiveAudio(pool, (e) => errors.push(e)); return { audio, ctx: Context.last }; };
/** 時鐘和計時器一起往前走。 */
async function pass(ctx: Context, seconds: number) { for (let i = 0; i < Math.round(seconds * 20); i++) { if (ctx.state === 'running') ctx.currentTime += 0.05; await vi.advanceTimersByTimeAsync(50); } }
const volume = (p: Project, id: string, v: number) => updateClip(p, id, { volume: v });

beforeEach(() => { vi.useFakeTimers(); vi.stubGlobal('AudioContext', Context); Object.assign(log, { decoding: [], held: 0 }); errors = []; });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('聲音引擎', () => {
  it('打開專案時不空轉，停止播放幾秒後休息，馬上再播就不停', async () => {
    const { audio, ctx } = make();
    await vi.advanceTimersByTimeAsync(0);
    expect(ctx.state).toBe('suspended');
    await audio.start(project(['a', 10]), 0);
    expect(ctx.state).toBe('running');
    audio.stop();
    await pass(ctx, 1);
    await audio.start(project(['a', 10]), 0);
    await pass(ctx, 5);
    expect(ctx.state).toBe('running');
    audio.stop();
    await pass(ctx, 4);
    expect(ctx.state).toBe('suspended');
    audio.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });
  it('段落再多，計時器的數量也不會跟著變多', async () => {
    for (const count of [1, 30, 200]) {
      const { audio, ctx } = make();
      await audio.start(project(...Array.from({ length: count }, (_, i): [string, number] => [`${i}`, 18])), 0);
      const timers = vi.spyOn(globalThis, 'setTimeout');
      await pass(ctx, 10);
      // 解好的一塊是半秒，每塊醒來一次，再加上重新對下一段的時間。
      expect(timers.mock.calls.length).toBeLessThanOrEqual(50);
      timers.mockRestore();
      audio.stop();
      await vi.advanceTimersByTimeAsync(0);
      expect(vi.getTimerCount()).toBe(1);
      audio.dispose();
      expect([vi.getTimerCount(), log.held]).toEqual([0, 0]);
    }
  });
});

describe('播放中修改', () => {
  const start = async (p: Project, seconds = 0) => { const made = make(); await made.audio.start(p, 0); await pass(made.ctx, seconds); return made; };

  it('改字幕時聲音不重開，時間照走', async () => {
    let p: Project = { ...project(['a', 60]), items: [caption('字', 0, 5)] };
    const { audio, ctx } = await start(p, 1);
    const before = audio.now();
    for (let i = 0; i < 40; i++) { p = { ...p, items: [{ ...caption('字', 0, 5), text: `${i}` }] }; audio.update(p); await pass(ctx, 0.05); }
    expect(log.decoding).toEqual(['a@0.0']);
    expect((audio.now() - before) / SECOND).toBeCloseTo(2, 1);
    audio.dispose();
  });
  it('拖音量時聲音不中斷，直接變大小，不會跳一下', async () => {
    let p = project(['a', 60]);
    const { audio, ctx } = await start(p, 2);
    const gain = ctx.gains[1].gain;
    expect(gain.at(ctx.currentTime)).toBe(1);
    let old = 1;
    for (const v of [0.8, 0.5, 0, 0.3]) {
      p = volume(p, 'a', v);
      audio.update(p);
      expect(Math.abs(gain.at(ctx.currentTime + 0.001) - old)).toBeLessThan(Math.abs(v - old) * 0.1);
      await pass(ctx, 0.1);
      expect(gain.at(ctx.currentTime)).toBeCloseTo(v);
      old = v;
    }
    expect(log.decoding).toEqual(['a@0.0']);
    expect(gain.at(50)).toBeCloseTo(0.3);
    p = updateClip(p, 'a', { fadeOut: 10 * SECOND });
    audio.update(p);
    await pass(ctx, 0.1);
    expect(gain.at(0.12 + 55)).toBeCloseTo(0.15);
    audio.dispose();
  });
  it('還沒輪到的那一段，輪到時用最新的音量；轉場加長也一樣', async () => {
    let p = project(['a', 5], ['b', 20]);
    const { audio, ctx } = await start(p, 1);
    p = volume(p, 'b', 0.2);
    audio.update(p);
    await pass(ctx, 5);
    const b = ctx.started.filter((s) => s.when > 5.1);
    expect(b[0].gain.gain.at(ctx.currentTime)).toBeCloseTo(0.2);
    expect(log.decoding).toEqual(['a@0.0', 'b@0.0']);
    audio.dispose();
  });
  it('只有改到的那一段重來，從現在的位置接著放，和時間軸對得上', async () => {
    let p = project(['a', 60]);
    p = { ...p, media: { ...p.media, 歌: { ...p.media.a, id: '歌', location: '/歌' } }, items: [{ id: 'm', type: 'music', start: 0, duration: 60 * SECOND, clip: { ...p.clips[0], id: '歌', mediaId: '歌' } }] };
    const { audio, ctx } = await start(p, 3);
    const song = ctx.gains.length;
    p = { ...p, items: p.items.map((i) => ({ ...i, start: SECOND }) as typeof i) };
    const before = ctx.started.length;
    audio.update(p);
    await pass(ctx, 0.1);
    expect(log.decoding.slice(0, 2).sort()).toEqual(['a@0.0', '歌@0.0'].sort());
    expect(log.decoding).toHaveLength(3);
    expect(ctx.gains).toHaveLength(song + 1);
    // 時間軸第 t 秒要聽到歌的第 t-1 秒；聲音的時鐘比時間軸晚 0.12 秒。
    const next = ctx.started.slice(before).find((s) => s.gain === ctx.gains[song])!;
    const from = Number(log.decoding[2].split('@')[1]);
    expect(from).toBeCloseTo(3 - 0.12 - 1, 1);
    expect(Math.floor(from * 2) / 2 + next.offset).toBeCloseTo(next.when - 0.12 - 1);
    audio.dispose();
  });
  it('靜音就停掉，取消靜音再接著放；一開始音量是 0 的不解碼，拉起來才放', async () => {
    let p = volume(project(['a', 60]), 'a', 0);
    const { audio, ctx } = await start(p, 1);
    expect(log.decoding).toEqual([]);
    p = volume(p, 'a', 1);
    audio.update(p);
    await pass(ctx, 0.5);
    expect(log.decoding).toEqual(['a@0.9']);
    const gain = ctx.gains.at(-1)!;
    audio.update((p = updateClip(p, 'a', { muted: true })));
    expect(gain.on).toBe(false);
    await pass(ctx, 1);
    audio.update((p = updateClip(p, 'a', { muted: false })));
    await pass(ctx, 0.1);
    expect(log.decoding).toEqual(['a@0.9', 'a@2.4']);
    audio.dispose();
  });
  it('還在等聲音引擎醒來就改，開始時用新的', async () => {
    const { audio, ctx } = make();
    let go!: () => void;
    ctx.resuming = new Promise((r) => { go = r; });
    const starting = audio.start(project(['a', 5]), 0);
    audio.update(project(['b', 5]));
    go();
    await starting;
    await pass(ctx, 0.1);
    expect(log.decoding).toEqual(['b@0.0']);
    audio.dispose();
  });
});

it('打不開的素材只說一次；停下來之後才發生的錯不用說', async () => {
  const bad = { holdVideo: async () => { await new Promise((r) => setTimeout(r, 100)); throw new Error('找不到檔案'); } } as unknown as MediaPool;
  const audio = new LiveAudio(bad, (e) => errors.push(e));
  const ctx = Context.last;
  let p = project(['a', 60]);
  await audio.start(p, 0);
  await pass(ctx, 1);
  audio.update((p = volume(p, 'a', 0.5)));
  await pass(ctx, 1);
  expect(errors).toHaveLength(1);
  await audio.start(p, 0);
  audio.stop();
  await pass(ctx, 1);
  expect(errors).toHaveLength(1);
  audio.dispose();
});
