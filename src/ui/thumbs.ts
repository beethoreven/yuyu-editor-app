import { AudioBufferSink, type InputVideoTrack, type VideoSample, VideoSampleSink } from 'mediabunny';
import { useEffect, useSyncExternalStore } from 'react';
import { type Media, SECOND } from '../core/model';
import type { MediaPool } from '../engine/frames';

const HEIGHT = 96;
export const PEAKS_PER_SECOND = 20;
/** 聲音一次量幾秒。 */
const PART = 30;
/** 相差幾秒以內的縮圖一起解。 */
const NEAR = 15;
/** 最多留幾張縮圖，一張約 5 KB。正在看的不算在能丟的裡面。 */
const KEPT = 1000;
/** 失敗之後隔多久才再試，素材真的壞掉時才不會一直重讀。 */
const RETRY = 5000;

/** 一格縮圖或一段聲音。seen 是有幾個元件正在看，沒人看就不用做。 */
interface Job { key: string; media: Media; at: number; first: boolean; seen: number; state: 'waiting' | 'working' | 'done' | 'failed'; failedAt: number; url?: string }

const keyOf = (media: Media, at?: number) => `${media.id}@${media.location}@${at ?? ''}`;

/** 看到才排隊，一次做一批。還沒做就捲過去的會拿掉，之後再看到再重新排。 */
class Queue {
  private jobs = new Map<string, Job>();
  private waiting: Job[] = [];
  private active: Job[] = [];
  private busy = false;
  private closed = false;
  constructor(private run: (next: Job) => Promise<void>, private changed: () => void) {}

  find(media: Media, at: number): Job | undefined { return this.jobs.get(keyOf(media, at)); }
  has(job: Job): boolean { return this.jobs.get(job.key) === job; }

  /** 開始看。回傳的函式在不看的時候呼叫。 */
  want(media: Media, at: number, first: boolean): () => void {
    const key = keyOf(media, at);
    let job = this.jobs.get(key);
    if (!job) this.jobs.set(key, (job = { key, media, at, first, seen: 0, state: 'failed', failedAt: -Infinity }));
    const mine = job;
    mine.seen++;
    mine.first ||= first;
    this.again(mine);
    return () => this.leave(mine);
  }
  private leave(job: Job): void {
    job.seen--;
    if (job.seen || !this.has(job)) return;
    this.jobs.delete(job.key);
    if (job.state === 'waiting') { this.waiting = this.waiting.filter((j) => j !== job); return; }
    // 剛看過的排到最後，太多的時候先丟最久沒看到的。
    this.jobs.set(job.key, job);
    let extra = this.jobs.size - KEPT;
    for (const old of this.jobs.values()) {
      if (extra <= 0) return;
      if (!old.seen && old.state !== 'working') { this.drop(old); extra--; }
    }
  }
  private drop(job: Job): void {
    if (job.url) URL.revokeObjectURL(job.url);
    this.jobs.delete(job.key);
  }
  private again(job: Job): void {
    if (job.state !== 'failed' || performance.now() - job.failedAt < RETRY) return;
    job.state = 'waiting';
    this.waiting.push(job);
    void this.work();
  }
  /** 還在看、之前失敗的再試一次。 */
  retry(): void { for (const job of this.jobs.values()) if (job.seen) this.again(job); }

  /** 有人在等別的，例如面板上的小圖。 */
  get urgent(): boolean { return this.waiting.some((j) => j.first); }
  /** 把排隊中符合的拿出來，和現在這個一起做。 */
  take(also: (j: Job) => boolean): Job[] {
    const taken = this.waiting.filter(also);
    this.waiting = this.waiting.filter((j) => !taken.includes(j));
    for (const j of taken) j.state = 'working';
    this.active.push(...taken);
    return taken;
  }
  /** 輪到它的時候還要不要做。沒人看了就整個忘掉，之後再看到會重新排。 */
  wanted(job: Job): boolean {
    if (this.has(job) && !job.seen) this.drop(job);
    return this.has(job);
  }
  /** 做到一半先讓別的，剩下的放回去最後做。 */
  putBack(jobs: Job[]): void {
    const rest = jobs.filter((j) => this.wanted(j));
    for (const j of rest) j.state = 'waiting';
    this.waiting.unshift(...rest.toReversed());
  }

  private async work(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    // 同一次重畫要的會接連進來，等到齊了才知道哪些可以一起做。
    await Promise.resolve();
    while (this.waiting.length && !this.closed) {
      // 後來要求的先做，捲動時才會先看到眼前的畫面。
      const first = this.waiting.findLastIndex((j) => j.first);
      const [next] = this.waiting.splice(first, 1);
      next.state = 'working';
      this.active = [next];
      let ok = true;
      try { await this.run(next); } catch { ok = false; /* 素材打不開時預覽那邊會提示 */ }
      for (const j of this.active) {
        if (j.state !== 'working' || !this.has(j)) continue;
        if (ok) j.state = 'done'; else { j.state = 'failed'; j.failedAt = performance.now(); }
      }
      this.changed();
    }
    this.busy = false;
  }

  forget(id: string): void {
    for (const job of this.jobs.values()) if (job.media.id === id) this.drop(job);
    this.waiting = this.waiting.filter((j) => j.media.id !== id);
  }
  dispose(): void {
    this.closed = true;
    for (const job of this.jobs.values()) this.drop(job);
  }
}

/** 時間軸上的縮圖和聲音波形。看到哪裡才算哪裡，一次只解一段，不和預覽搶。 */
export class Thumbs {
  private pictures = new Queue((j) => (j.media.kind === 'image' ? this.photo(j) : this.frames(j)), () => this.notify());
  private sounds = new Queue((j) => this.measure(j), () => this.notify());
  private waves = new Map<string, Float32Array>();
  private closed = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private listeners = new Set<() => void>();
  constructor(private pool: MediaPool) {}

  /** 有新的縮圖或波形就通知；每個元件只看自己那一格有沒有變。 */
  subscribe = (l: () => void): (() => void) => { this.listeners.add(l); return () => this.listeners.delete(l); };
  private notify(): void {
    this.timer ??= setTimeout(() => { this.timer = undefined; if (!this.closed) for (const l of this.listeners) l(); }, 120);
  }

  image(media: Media, at: number): string | undefined { return this.pictures.find(media, at)?.url; }
  /** first 是使用者正在等的那一格（例如濾鏡的小圖），排到最前面。 */
  look(media: Media, at: number, first = false): () => void { return this.pictures.want(media, at, first); }

  private async photo(job: Job): Promise<void> { await this.keep(job, await this.pool.image(job.media)); }
  /** 同一支影片附近的格子一次解完；一格一格各自從頭解，一整排要等很久。有人在等別的就先讓。 */
  private frames(next: Job): Promise<void> {
    const { pictures } = this;
    const near = next.first ? [] : pictures.take((j) => j.media === next.media && Math.abs(j.at - next.at) <= NEAR);
    const batch = [next, ...near].sort((a, b) => a.at - b.at);
    return this.pool.use(next.media, ({ video, offset }) => (video ? this.decode(video, offset, batch) : Promise.resolve()));
  }
  private async decode(video: InputVideoTrack, offset: number, batch: Job[]): Promise<void> {
    const { pictures } = this;
    const asked: Job[] = [];
    // 解到一半捲走了，後面的就不用再解。
    const times = function* () { for (const j of batch) if (pictures.wanted(j)) { asked.push(j); yield offset + Math.min(j.at, j.media.duration / SECOND); } };
    let done = 0;
    for await (const sample of new VideoSampleSink(video).samplesAtTimestamps(times())) {
      const job = asked[done++];
      try { if (sample && pictures.wanted(job)) await this.keep(job, sample); } finally { sample?.close(); }
      if (this.closed) return;
      if (pictures.urgent) { pictures.putBack(batch.slice(batch.indexOf(job) + 1)); return; }
    }
  }
  private async keep(job: Job, picture: ImageBitmap | VideoSample): Promise<void> {
    const { media } = job;
    const canvas = new OffscreenCanvas(Math.max(1, Math.round((HEIGHT * media.width) / media.height)), HEIGHT);
    const pen = canvas.getContext('2d')!;
    if (picture instanceof ImageBitmap) pen.drawImage(picture, 0, 0, canvas.width, canvas.height); else picture.drawWithFit(pen, { fit: 'cover' });
    const url = URL.createObjectURL(await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.7 }));
    if (this.closed || !this.pictures.has(job)) { URL.revokeObjectURL(url); return; }
    job.url = url;
    job.state = 'done';
    this.notify();
  }

  /** 整段素材的音量高低，量到哪裡填到哪裡。 */
  peaks(media: Media): Float32Array {
    const key = keyOf(media);
    let known = this.waves.get(key);
    if (!known) this.waves.set(key, (known = new Float32Array(Math.ceil((media.duration / SECOND) * PEAKS_PER_SECOND) + 1)));
    return known;
  }
  /** 只量看得到的那幾段，長片才不用等。倒著放進去，拿的時候從後面拿，左邊的就先量。 */
  listen(media: Media, from: number, to: number): () => void {
    const leave: (() => void)[] = [];
    for (let part = to; part >= from; part--) leave.push(this.sounds.want(media, part, false));
    return () => { for (const f of leave) f(); };
  }
  /** 這幾段量好了幾段。 */
  measured(media: Media, from: number, to: number): number {
    let n = 0;
    for (let part = from; part <= to; part++) if (this.sounds.find(media, part)?.state === 'done') n++;
    return n;
  }
  private async measure({ media, at }: Job): Promise<void> {
    const peaks = this.peaks(media);
    await this.pool.use(media, async ({ audio, offset }) => {
      if (!audio) return;
      for await (const { buffer, timestamp } of new AudioBufferSink(audio).buffers(offset + at * PART, offset + (at + 1) * PART)) {
        if (this.closed) return;
        const data = buffer.getChannelData(0);
        for (let i = 0; i < data.length; i += 8) {
          const slot = Math.floor((timestamp - offset + i / buffer.sampleRate) * PEAKS_PER_SECOND);
          if (slot >= 0 && slot < peaks.length) peaks[slot] = Math.max(peaks[slot], Math.abs(data[i]));
        }
      }
    });
  }

  /** 失敗的再試一次，由時間軸在有動靜的時候呼叫；沒事做的時候不會自己醒來。 */
  retry(): void { this.pictures.retry(); this.sounds.retry(); }
  /** 素材重新指定位置後，之前做的和打不開的都要重來。 */
  forget(id: string): void {
    this.pictures.forget(id);
    this.sounds.forget(id);
    for (const key of this.waves.keys()) if (key.startsWith(`${id}@`)) this.waves.delete(key);
  }
  dispose(): void {
    this.closed = true;
    clearTimeout(this.timer);
    this.listeners.clear();
    this.pictures.dispose();
    this.sounds.dispose();
  }
}

/** 素材某一秒的縮圖，還沒好是 undefined。只有這一格變了才會重畫。 */
export function useThumb(thumbs: Thumbs, media: Media | undefined, second: number, first = false): string | undefined {
  const shown = media?.kind === 'audio' ? undefined : media;
  const at = shown?.kind === 'image' ? 0 : Math.max(0, Math.round(second * 2) / 2);
  useEffect(() => (shown ? thumbs.look(shown, at, first) : undefined), [thumbs, shown, at, first]);
  return useSyncExternalStore(thumbs.subscribe, () => (shown ? thumbs.image(shown, at) : undefined));
}
/** 素材的音量高低。from、to（秒）是現在看得到的範圍，這一段有新量好的才會重畫。 */
export function useWave(thumbs: Thumbs, media: Media, from: number, to: number): Float32Array | undefined {
  const a = Math.max(0, Math.floor(from / PART));
  const b = Math.floor(Math.min(to, media.duration / SECOND) / PART);
  useEffect(() => (media.hasAudio ? thumbs.listen(media, a, b) : undefined), [thumbs, media, a, b]);
  useSyncExternalStore(thumbs.subscribe, () => thumbs.measured(media, a, b));
  return media.hasAudio ? thumbs.peaks(media) : undefined;
}
