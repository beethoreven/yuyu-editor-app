import { AudioBufferSink, VideoSampleSink } from 'mediabunny';
import { type Media, SECOND } from '../core/model';
import type { MediaPool } from '../engine/frames';

const HEIGHT = 96;
export const PEAKS_PER_SECOND = 20;

/** 時間軸上的縮圖和聲音波形。看到哪裡才算哪裡，一次只解一格，不和預覽搶。 */
export class Thumbs {
  private images = new Map<string, string | null>();
  private peaks = new Map<string, Float32Array>();
  private queue: { key: string; media: Media; second: number }[] = [];
  private busy = false;
  private closed = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  constructor(private pool: MediaPool, private changed: () => void) {}

  image(media: Media, second: number): string | undefined {
    const at = media.kind === 'image' ? 0 : Math.max(0, Math.round(second * 2) / 2);
    const key = `${media.id}@${at}`;
    const known = this.images.get(key);
    if (known === undefined && media.kind !== 'audio') {
      this.images.set(key, null);
      // 後來要求的先做，捲動時才會先看到眼前的畫面。
      this.queue.push({ key, media, second: at });
      void this.work();
    }
    return known ?? undefined;
  }

  private async work(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    while (this.queue.length && !this.closed) {
      const { key, media, second } = this.queue.pop()!;
      try {
        const canvas = new OffscreenCanvas(Math.max(1, Math.round((HEIGHT * media.width) / media.height)), HEIGHT);
        const pen = canvas.getContext('2d')!;
        if (media.kind === 'image') pen.drawImage(await this.pool.image(media), 0, 0, canvas.width, canvas.height);
        else {
          const { video, offset } = await this.pool.video(media);
          const sample = video && await new VideoSampleSink(video).getSample(offset + Math.min(second, media.duration / SECOND));
          if (!sample) continue;
          sample.drawWithFit(pen, { fit: 'cover' });
          sample.close();
        }
        const url = URL.createObjectURL(await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.7 }));
        if (this.closed) URL.revokeObjectURL(url); else this.images.set(key, url);
        this.notify();
      } catch { /* 素材打不開時預覽那邊會提示 */ }
    }
    this.busy = false;
  }

  wave(media: Media): Float32Array | undefined {
    const known = this.peaks.get(media.id);
    if (!known && media.hasAudio) {
      const peaks = new Float32Array(Math.ceil((media.duration / SECOND) * PEAKS_PER_SECOND) + 1);
      this.peaks.set(media.id, peaks);
      void this.measure(media, peaks).catch(() => {});
      return peaks;
    }
    return known;
  }
  private async measure(media: Media, peaks: Float32Array): Promise<void> {
    const { audio, offset } = await this.pool.video(media);
    if (!audio) return;
    for await (const { buffer, timestamp } of new AudioBufferSink(audio).buffers()) {
      if (this.closed) return;
      const data = buffer.getChannelData(0);
      for (let i = 0; i < data.length; i += 8) {
        const slot = Math.floor((timestamp - offset + i / buffer.sampleRate) * PEAKS_PER_SECOND);
        if (slot >= 0 && slot < peaks.length) peaks[slot] = Math.max(peaks[slot], Math.abs(data[i]));
      }
      this.notify();
    }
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
