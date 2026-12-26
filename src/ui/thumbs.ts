import { AudioBufferSink, type VideoSample, VideoSampleSink } from 'mediabunny';
import { type Media, SECOND } from '../core/model';
import type { MediaPool } from '../engine/frames';

const HEIGHT = 96;
export const PEAKS_PER_SECOND = 20;
/** 聲音一次量幾秒。 */
const PART = 30;

interface Wanted { key: string; media: Media; second: number; first: boolean }
/** 相差幾秒以內的縮圖一起解。 */
const NEAR = 15;

/** 時間軸上的縮圖和聲音波形。看到哪裡才算哪裡，一次只解一段，不和預覽搶。 */
export class Thumbs {
  private images = new Map<string, string | null>();
  private waves = new Map<string, { peaks: Float32Array; asked: Set<number> }>();
  private parts: { media: Media; peaks: Float32Array; part: number }[] = [];
  private listening = false;
  private queue: Wanted[] = [];
  private busy = false;
  private closed = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  constructor(private pool: MediaPool, private changed: () => void) {}

  /** first 是使用者正在等的那一格（例如濾鏡的小圖），排到最前面。 */
  image(media: Media, second: number, first = false): string | undefined {
    const at = media.kind === 'image' ? 0 : Math.max(0, Math.round(second * 2) / 2);
    const key = `${media.id}@${at}`;
    const known = this.images.get(key);
    if (known === undefined && media.kind !== 'audio') {
      this.images.set(key, null);
      // 後來要求的先做，捲動時才會先看到眼前的畫面。
      this.queue.push({ key, media, second: at, first });
      void this.work();
    } else if (first && !known) {
      const waiting = this.queue.find((q) => q.key === key);
      if (waiting && !waiting.first) { waiting.first = true; this.queue.push(...this.queue.splice(this.queue.indexOf(waiting), 1)); }
    }
    return known ?? undefined;
  }

  private async work(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    while (this.queue.length && !this.closed) {
      const next = this.queue.pop()!;
      try {
        if (next.media.kind === 'image') await this.keep(next, await this.pool.image(next.media));
        else await this.frames(next);
      } catch { /* 素材打不開時預覽那邊會提示 */ }
    }
    this.busy = false;
  }
  /** 同一支影片附近的格子一次解完；一格一格各自從頭解，一整排要等很久。有人在等別的就先讓。 */
  private async frames(next: Wanted): Promise<void> {
    const { media } = next;
    const near = next.first ? [] : this.queue.filter((q) => q.media.id === media.id && Math.abs(q.second - next.second) <= NEAR);
    const batch = [next, ...near].sort((a, b) => a.second - b.second);
    this.queue = this.queue.filter((q) => !near.includes(q));
    const { video, offset } = await this.pool.video(media);
    if (!video) return;
    const times = batch.map((q) => offset + Math.min(q.second, media.duration / SECOND));
    let done = 0;
    for await (const sample of new VideoSampleSink(video).samplesAtTimestamps(times)) {
      const wanted = batch[done++];
      try { if (sample) await this.keep(wanted, sample); } finally { sample?.close(); }
      if (this.closed) return;
      if (done < batch.length && this.queue.some((q) => q.first)) { this.queue.unshift(...batch.slice(done).reverse()); return; }
    }
  }
  private async keep({ key, media }: Wanted, picture: ImageBitmap | VideoSample): Promise<void> {
    const canvas = new OffscreenCanvas(Math.max(1, Math.round((HEIGHT * media.width) / media.height)), HEIGHT);
    const pen = canvas.getContext('2d')!;
    if (picture instanceof ImageBitmap) pen.drawImage(picture, 0, 0, canvas.width, canvas.height); else picture.drawWithFit(pen, { fit: 'cover' });
    const url = URL.createObjectURL(await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.7 }));
    if (this.closed) URL.revokeObjectURL(url); else this.images.set(key, url);
    this.notify();
  }
  /** 素材重新指定位置後，之前打不開的要重做。 */
  forget(id: string): void {
    for (const [key, url] of this.images) if (key.startsWith(`${id}@`)) { if (url) URL.revokeObjectURL(url); this.images.delete(key); }
    this.queue = this.queue.filter((q) => q.media.id !== id);
    this.waves.delete(id);
    this.parts = this.parts.filter((p) => p.media.id !== id);
  }

  /** 整段素材的音量高低；from、to（秒）是現在看得到的範圍，只先量這一段，長片才不用等。 */
  wave(media: Media, from: number, to: number): Float32Array | undefined {
    if (!media.hasAudio) return undefined;
    const length = media.duration / SECOND;
    let known = this.waves.get(media.id);
    if (!known) this.waves.set(media.id, (known = { peaks: new Float32Array(Math.ceil(length * PEAKS_PER_SECOND) + 1), asked: new Set() }));
    // 倒著放進去，拿的時候從後面拿，左邊的就先量。
    for (let part = Math.floor(Math.min(to, length) / PART); part >= Math.max(0, Math.floor(from / PART)); part--) {
      if (known.asked.has(part)) continue;
      known.asked.add(part);
      this.parts.push({ media, peaks: known.peaks, part });
      void this.listen();
    }
    return known.peaks;
  }
  private async listen(): Promise<void> {
    if (this.listening) return;
    this.listening = true;
    while (this.parts.length && !this.closed) {
      const { media, peaks, part } = this.parts.pop()!;
      try { await this.measure(media, peaks, part * PART, (part + 1) * PART); } catch { /* 素材打不開時預覽那邊會提示 */ }
    }
    this.listening = false;
  }
  private async measure(media: Media, peaks: Float32Array, from: number, to: number): Promise<void> {
    const { audio, offset } = await this.pool.video(media);
    if (!audio) return;
    for await (const { buffer, timestamp } of new AudioBufferSink(audio).buffers(offset + from, offset + to)) {
      if (this.closed) return;
      const data = buffer.getChannelData(0);
      for (let i = 0; i < data.length; i += 8) {
        const slot = Math.floor((timestamp - offset + i / buffer.sampleRate) * PEAKS_PER_SECOND);
        if (slot >= 0 && slot < peaks.length) peaks[slot] = Math.max(peaks[slot], Math.abs(data[i]));
      }
    }
    this.notify();
  }
  private notify(): void {
    this.timer ??= setTimeout(() => { this.timer = undefined; if (!this.closed) this.changed(); }, 120);
  }
  dispose(): void {
    this.closed = true;
    clearTimeout(this.timer);
    for (const url of this.images.values()) if (url) URL.revokeObjectURL(url);
  }
}
