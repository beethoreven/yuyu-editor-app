import { type Input, type InputAudioTrack, type InputVideoTrack, type VideoSample, VideoSampleSink } from 'mediabunny';
import { type Media, type Micros, SECOND } from '../core/model';
import { type Held, Shelf } from './shelf';
import { type ByteSource, openInput, readAll } from './source';

export type Transfer = 'sdr' | 'hlg' | 'pq';
export interface Picture {
  /** 換了一格就會不同，用來判斷要不要重新上傳到 GPU。 */
  stamp: string;
  image: VideoFrame | ImageBitmap;
  width: number;
  height: number;
  rotation: number;
  transfer: Transfer;
}

export interface OpenVideo { input: Input; video: InputVideoTrack | null; audio: InputAudioTrack | null; offset: number; transfer: Transfer }

const MAX_VIDEOS = 8;
const MAX_IMAGES = 16;
/** 沒有登記正在用的影片，多久沒有讀檔才能關。 */
const QUIET = 10_000;
/** 打不開或讀不到時，隔多久才再試。播放時每一格都會要求，不能每次都重新開檔。 */
const RETRY = 5000;

const keyOf = (m: Media) => `${m.id}|${m.location}`;

/** 開著的素材。同一個檔案只開一次，影像和聲音共用。 */
export class MediaPool {
  private videos = new Shelf<OpenVideo>(MAX_VIDEOS, (v) => v.input.dispose(), QUIET);
  // 照片很佔記憶體，只留最近用到的。
  private images = new Shelf<ImageBitmap>(MAX_IMAGES, (i) => i.close());
  private failed = new Map<string, { error: unknown; at: number }>();
  private closed = false;
  constructor(private open: (m: Media) => Promise<ByteSource>) {}

  /** 用完一定要放開。只在一件工作裡用的話，用 use 比較簡單。 */
  holdVideo(m: Media): Promise<Held<OpenVideo>> { return this.videos.hold(keyOf(m), this.opening(m)); }
  /** 工作做完之前這支影片都不會被關掉。 */
  async use<T>(m: Media, job: (v: OpenVideo) => Promise<T>): Promise<T> {
    const { value, release } = await this.holdVideo(m);
    try { return await job(value); } finally { release(); }
  }
  /** 拿到之後要馬上畫，不能留著；要留著的用 holdImage。 */
  image(m: Media): Promise<ImageBitmap> { return this.images.get(keyOf(m), () => this.attempt(m, () => this.photo(m))); }
  holdImage(m: Media): Promise<Held<ImageBitmap>> { return this.images.hold(keyOf(m), () => this.attempt(m, () => this.photo(m))); }
  /** 讀一個小的文字檔；內容不對（parse 丟出錯誤）也算讀不到。 */
  text<T>(m: Media, parse: (text: string) => T): Promise<T> {
    return this.attempt(m, async () => {
      const bytes = await this.open(m);
      try { return parse(await (await readAll(bytes)).text()); } finally { bytes.close?.(); }
    });
  }
  /** 忘掉這個素材，包括打不開的記錄，下次重新開檔。正在用的人用完手上的就會換新的。 */
  forget(id: string): void {
    const mine = (key: string) => key.startsWith(`${id}|`);
    this.videos.dropWhere(mine);
    this.images.dropWhere(mine);
    for (const key of [...this.failed.keys()]) if (mine(key)) this.failed.delete(key);
  }
  dispose(): void { this.closed = true; this.videos.clear(true); this.images.clear(true); }

  /** 失敗過的，隔一陣子才真的再試。 */
  private async attempt<T>(m: Media, make: () => Promise<T>): Promise<T> {
    if (this.closed) throw new Error('這個專案已經關掉了');
    const key = keyOf(m);
    const last = this.failed.get(key);
    if (last && performance.now() - last.at < RETRY) throw last.error;
    try {
      const made = await make();
      this.failed.delete(key);
      return made;
    } catch (error) { this.failed.set(key, { error, at: performance.now() }); throw error; }
  }
  private opening = (m: Media) => (seen: () => void): Promise<OpenVideo> => this.attempt(m, async () => {
    const bytes = await this.open(m);
    const at = performance.now();
    let closed = false;
    const input = openInput({
      size: bytes.size,
      read: async (start, end) => {
        seen();
        try { return await bytes.read(start, end); } catch (error) {
          // 檔案可能已經不在了（例如外接硬碟斷線），舊的留著沒有用，下次重新開。剛開就讀不到的，隔一陣子才再試。
          if (!closed) { this.failed.set(keyOf(m), { error, at }); this.videos.drop(keyOf(m)); }
          throw error;
        }
      },
      close: () => { closed = true; bytes.close?.(); },
    });
    try {
      const [video, audio] = [await input.getPrimaryVideoTrack(), await input.getPrimaryAudioTrack()];
      const transfer = (await video?.getColorSpace())?.transfer as string | undefined;
      return { input, video, audio, offset: (await video?.getFirstTimestamp()) ?? 0, transfer: transfer === 'hlg' ? 'hlg' : transfer === 'pq' ? 'pq' : 'sdr' };
    } catch (e) {
      input.dispose();
      // 還沒開始讀就失敗時，上面那行不會關檔。
      if (!closed) bytes.close?.();
      throw e;
    }
  });
  private async photo(m: Media): Promise<ImageBitmap> {
    const bytes = await this.open(m);
    const full = await readAll(bytes).then((b) => createImageBitmap(b)).finally(() => bytes.close?.());
    const scale = 2160 / Math.max(full.width, full.height);
    if (scale >= 1) return full;
    // 手機照片常有四千萬以上像素，縮到夠用的大小才不會塞滿顯示記憶體。
    try {
      return await createImageBitmap(full, { resizeWidth: Math.round(full.width * scale), resizeHeight: Math.round(full.height * scale), resizeQuality: 'high' });
    } finally { full.close(); }
  }
}

/** 依時間取出一個片段的畫面。順著讀時沿用同一個解碼器，跳太遠才重新定位。 */
export class FrameReader {
  private held: Held<OpenVideo> | undefined;
  private photo: Held<ImageBitmap> | undefined;
  private iterator: AsyncGenerator<VideoSample, void, unknown> | undefined;
  private current: VideoSample | undefined;
  private next: VideoSample | undefined;
  private frame: VideoFrame | undefined;
  private backward: { time: number; image: ImageBitmap }[] = [];
  private range = { from: 0, to: -1 };
  private rotation = 0;
  private queue: Promise<unknown> = Promise.resolve();
  private closed = false;
  private trouble: { error: unknown; at: number; seconds: number; count: number } | undefined;

  constructor(private pool: MediaPool, private media: Media) {}

  /** 同一個讀取器一次只處理一個要求。回傳的畫面在下一次呼叫前有效。 */
  at(time: Micros, direction: 1 | -1): Promise<Picture | undefined> {
    const run = this.queue.then(() => (this.closed ? undefined : this.read(time / SECOND, direction)));
    this.queue = run.catch(() => {});
    return run;
  }

  private async read(seconds: number, direction: 1 | -1): Promise<Picture | undefined> {
    if (this.media.kind === 'image') {
      const photo = await this.pool.holdImage(this.media);
      this.photo?.release();
      this.photo = photo;
      const image = photo.value;
      return { stamp: keyOf(this.media), image, width: image.width, height: image.height, rotation: 0, transfer: 'sdr' };
    }
    const held = await this.pool.holdVideo(this.media);
    // 重新開過檔的話，手上的解碼器和畫面都是舊檔案的。
    if (held.value !== this.held?.value) { await this.drop(); this.held = held; } else held.release();
    const { trouble } = this;
    // 第一次出錯馬上再試一次；還是不行就隔一陣子，或等使用者換到別的地方。
    if (trouble && trouble.count > 1 && performance.now() - trouble.at < RETRY && Math.abs(seconds - trouble.seconds) < 0.5) throw trouble.error;
    try {
      const picture = await this.show(held.value, seconds, direction);
      this.trouble = undefined;
      return picture;
    } catch (error) {
      // 出過錯的解碼器不會再吐出畫面，不重來的話會一直停在壞掉的狀態。
      await this.reset();
      this.trouble = { error, at: performance.now(), seconds, count: (trouble?.count ?? 0) + 1 };
      throw error;
    }
  }

  private async show({ video, offset, transfer }: OpenVideo, seconds: number, direction: 1 | -1): Promise<Picture | undefined> {
    if (!video) return undefined;
    this.rotation = await video.getRotation();
    const t = Math.max(offset, seconds + offset);
    if (direction < 0) return this.readBackward(video, t, offset, transfer);

    // 有些影片一格會停很久，還沒到下一格就不用重新定位。
    const restart = !this.current || t < this.current.timestamp - 1e-4 || (!!this.next && t > this.next.timestamp + 1.5);
    if (restart) {
      await this.reset();
      this.iterator = new VideoSampleSink(video).samples(t);
      this.set(await this.pull());
      this.next = await this.pull();
    }
    // 差不到 0.1 毫秒算同一刻，避免微秒進位讓畫面慢一格。
    while (this.next && this.next.timestamp <= t + 1e-4) {
      this.set(this.next);
      this.next = undefined;
      this.next = await this.pull();
    }
    if (!this.current) return undefined;
    this.frame ??= this.current.toVideoFrame();
    return {
      stamp: `${this.media.location}@${this.current.timestamp}`, image: this.frame, width: this.media.width, height: this.media.height, rotation: this.rotation, transfer,
    };
  }

  /** 倒著播時一次解一小段，存成縮過的點陣圖再反向取用。 */
  private async readBackward(video: InputVideoTrack, t: number, offset: number, transfer: Transfer): Promise<Picture | undefined> {
    const covered = t >= this.range.from - 1e-4 && t <= this.range.to + 1e-4;
    if (!covered) {
      const from = Math.max(offset, t - 0.5);
      const made: typeof this.backward = [];
      try {
        for await (const sample of new VideoSampleSink(video).samples(from, t + 0.02)) {
          const frame = sample.toVideoFrame();
          try {
            const scale = Math.min(1, 1080 / Math.min(frame.displayWidth, frame.displayHeight));
            made.push({
              time: sample.timestamp,
              image: await createImageBitmap(frame, { resizeWidth: Math.round(frame.displayWidth * scale), resizeHeight: Math.round(frame.displayHeight * scale) }),
            });
          } finally { frame.close(); sample.close(); }
        }
      } catch (e) { for (const f of made) f.image.close(); throw e; }
      for (const f of this.backward) f.image.close();
      this.backward = made;
      this.range = { from, to: t };
    }
    const found = this.backward.findLast((f) => f.time <= t + 1e-4) ?? this.backward[0];
    // createImageBitmap 已經把 HDR 訊號原樣保留，仍要照原本的曲線轉換。
    return found && { stamp: `${this.media.location}@${found.time}`, image: found.image, width: this.media.width, height: this.media.height, rotation: this.rotation, transfer };
  }

  private async pull(): Promise<VideoSample | undefined> {
    const r = await this.iterator!.next();
    return r.done ? undefined : r.value;
  }
  private set(sample: VideoSample | undefined): void {
    this.frame?.close();
    this.frame = undefined;
    this.current?.close();
    this.current = sample;
  }
  private async reset(): Promise<void> {
    this.set(undefined);
    this.next?.close();
    this.next = undefined;
    const { iterator } = this;
    this.iterator = undefined;
    // 壞掉的解碼器收尾時可能又丟一次同樣的錯。
    await iterator?.return().catch(() => {});
  }
  /** 放掉手上所有東西，包括開著的檔案。 */
  private async drop(): Promise<void> {
    await this.reset();
    for (const f of this.backward) f.image.close();
    this.backward = [];
    this.range = { from: 0, to: -1 };
    this.trouble = undefined;
    this.held?.release();
    this.held = undefined;
    this.photo?.release();
    this.photo = undefined;
  }
  close(): void {
    this.closed = true;
    this.queue = this.queue.then(() => this.drop()).catch(() => {});
  }
}
