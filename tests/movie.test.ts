import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ALL_FORMATS, BufferSource, EncodedAudioPacketSource, EncodedPacket, EncodedPacketSink, Input, type Output } from 'mediabunny';
import { sceneAt } from '../src/core/scene';
import { SECOND } from '../src/core/model';
import { updateClip } from '../src/core/timeline';
import type { Picture } from '../src/engine/frames';
import { writeMovie } from '../src/engine/movie';
import { Renderer } from '../src/engine/renderer';
import { project } from './helpers';

/** 照位置寫的檔案。 */
function memory() {
  const pieces: { at: number; data: Uint8Array }[] = [];
  const log = { closed: 0, aborted: 0, backward: 0, biggest: 0, size: 0 };
  return {
    log,
    writer: {
      write: async (at: number, data: Uint8Array) => { if (at < log.size) log.backward++; log.biggest = Math.max(log.biggest, data.length); log.size = Math.max(log.size, at + data.length); pieces.push({ at, data: data.slice() }); },
      close: async () => { log.closed++; }, abort: async () => { log.aborted++; },
    },
    all: () => { const out = new Uint8Array(log.size); for (const x of pieces) out.set(x.data, x.at); return out; },
  };
}
const MB = 1 << 20;
/** 40 段、每段 1 MB 的假聲音，內容是第幾段。 */
const fill = (each: (i: number) => void = () => {}) => async (file: Output) => {
  const source = new EncodedAudioPacketSource('aac');
  file.addAudioTrack(source);
  await file.start();
  for (let i = 0; i < 40; i++) {
    each(i);
    await source.add(new EncodedPacket(new Uint8Array(MB).fill(i), 'key', i, 1), { decoderConfig: { codec: 'mp4a.40.2', sampleRate: 48000, numberOfChannels: 2, description: new Uint8Array([0x11, 0x90]) } });
  }
  source.close();
};
const live = () => new AbortController().signal;

describe('邊做邊寫的影片', () => {
  it('回頭補寫前面之後，整支讀得出來，內容一樣', async () => {
    const { writer, log, all } = memory();
    await writeMovie(writer, live(), fill());
    expect([log.closed, log.aborted]).toEqual([1, 0]);
    expect(log.backward).toBeGreaterThan(0);
    // 一次只拿一小塊在記憶體裡，不是最後才整支寫出去。
    expect(log.biggest).toBeLessThanOrEqual(16 * MB);
    const input = new Input({ source: new BufferSource(all()), formats: ALL_FORMATS });
    const track = (await input.getPrimaryAudioTrack())!;
    const seen: number[] = [];
    for await (const p of new EncodedPacketSink(track).packets()) seen.push(p.data[0], p.data.length);
    expect(seen).toEqual(Array.from({ length: 40 }, (_, i) => [i, MB]).flat());
    input.dispose();
  });
  it('取消時刪掉寫到一半的檔案，不會當成做好了', async () => {
    const { writer, log } = memory();
    const control = new AbortController();
    await expect(writeMovie(writer, control.signal, fill((i) => { if (i === 30) control.abort(); control.signal.throwIfAborted(); }))).rejects.toThrow();
    expect([log.closed, log.aborted]).toEqual([0, 1]);
    const last = memory();
    const late = new AbortController();
    await expect(writeMovie(last.writer, late.signal, fill((i) => { if (i === 39) late.abort(); }))).rejects.toThrow();
    expect([last.log.closed, last.log.aborted]).toEqual([0, 1]);
  });
  it('寫不進去（例如空間滿了）就失敗並刪掉', async () => {
    const { writer, log } = memory();
    await expect(writeMovie({ ...writer, write: async () => { throw new Error('空間不夠'); } }, live(), fill())).rejects.toThrow('空間不夠');
    expect([log.closed, log.aborted]).toEqual([0, 1]);
  });
});

describe('顯示晶片重設', () => {
  /** 假的畫布：什麼都接受，記下建立了幾次；重設期間編譯會失敗，和真的一樣。 */
  function screen() {
    const made = { programs: 0, textures: 0, draws: 0 };
    let lost = false;
    const own: Record<string, unknown> = {
      isContextLost: () => lost,
      createProgram: () => { made.programs++; return {}; }, createTexture: () => { made.textures++; return {}; },
      getShaderParameter: () => (lost ? null : true), getProgramParameter: () => (lost ? null : true), getShaderInfoLog: () => null, getProgramInfoLog: () => null,
      drawArrays: () => { made.draws++; }, getExtension: () => ({ loseContext: () => { lost = true; canvas.dispatchEvent(new Event('webglcontextlost', { cancelable: true })); } }),
      readPixels: (...a: unknown[]) => { const out = a[6] as Uint8Array; for (let i = 0; i < out.length; i++) out[i] = Math.floor(i / 16); },
    };
    const gl = new Proxy(own, { get: (t, k: string) => t[k] ?? (/^[A-Z_0-9]+$/.test(k) ? k.length : () => ({})) });
    const canvas = Object.assign(new EventTarget(), { width: 4, height: 4, getContext: () => gl });
    return {
      made, canvas: canvas as unknown as OffscreenCanvas,
      lose: () => { lost = true; const e = new Event('webglcontextlost', { cancelable: true }); canvas.dispatchEvent(e); return e.defaultPrevented; },
      restore: () => { lost = false; canvas.dispatchEvent(new Event('webglcontextrestored')); },
    };
  }
  const p = updateClip(project(['a', 5]), 'a', { filter: { id: 'constructor', strength: 1 } });
  const picture = { stamp: '1', image: {}, width: 4, height: 4, rotation: 0, transfer: 'sdr' } as unknown as Picture;
  const what = [p, sceneAt(p, SECOND), new Map([['a', picture]])] as const;
  beforeEach(() => { vi.stubGlobal('ImageBitmap', class {}); vi.stubGlobal('ImageData', class { data; constructor(readonly width: number, readonly height: number) { this.data = new Uint8ClampedArray(width * height * 4); } }); });
  afterEach(() => vi.unstubAllGlobals());

  it('重設期間不出錯也不畫，恢復後全部重新建立並通知重畫', () => {
    const { made, canvas, lose, restore } = screen();
    const r = new Renderer(canvas);
    let again = 0;
    r.onRestored = () => { again++; };
    r.draw(...what);
    const first = { ...made };
    r.draw(...what);
    expect([made.programs, made.textures, r.wasLost]).toEqual([first.programs, first.textures, false]);
    expect(lose()).toBe(true);
    const { draws } = made;
    r.draw(...what);
    expect(r.capture(...what)).toBeUndefined();
    expect([made.draws, again]).toEqual([draws, 0]);
    restore();
    expect([again, r.wasLost]).toEqual([1, true]);
    r.draw(...what);
    expect(made.programs).toBe(first.programs * 2);
    expect(made.textures).toBe(first.textures * 2);
  });
  it('自己關掉的不算重設', () => {
    const { canvas, restore } = screen();
    const r = new Renderer(canvas);
    let again = 0;
    r.onRestored = () => { again++; };
    r.dispose();
    restore();
    expect(again).toBe(0);
  });
  it('另外合成的圖是正的，不會上下顛倒', () => {
    const shot = new Renderer(screen().canvas).capture(...what)!;
    // 讀出來的第 0 列在最下面。
    expect([0, 1, 2, 3].map((y) => shot.data[y * 16])).toEqual([3, 2, 1, 0]);
  });
});
