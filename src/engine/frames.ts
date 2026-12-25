import { type Input, type InputAudioTrack, type InputVideoTrack, type VideoSample, VideoSampleSink } from 'mediabunny';
import { type Media, type Micros, SECOND } from '../core/model';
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

interface OpenVideo { input: Input; video: InputVideoTrack | null; audio: InputAudioTrack | null; offset: number; transfer: Transfer }

const MAX_IMAGES = 16;
/** 開著的素材。同一個檔案只開一次，影像和聲音共用。 */
export class MediaPool {
  private videos = new Map<string, Promise<OpenVideo>>();
  /** 依最近使用的順序，最舊的在前面。 */
  private images = new Map<string, Promise<ImageBitmap>>();
  constructor(private open: (m: Media) => Promise<ByteSource>) {}

  video(m: Media): Promise<OpenVideo> {
    return this.keep(this.videos, m.id, async () => {
      const input = openInput(await this.open(m));
      const [video, audio] = [await input.getPrimaryVideoTrack(), await input.getPrimaryAudioTrack()];
      const transfer = (await video?.getColorSpace())?.transfer as string | undefined;
      return { input, video, audio, offset: (await video?.getFirstTimestamp()) ?? 0, transfer: transfer === 'hlg' ? 'hlg' : transfer === 'pq' ? 'pq' : 'sdr' };
    });
  }
  image(m: Media): Promise<ImageBitmap> {
    const recent = this.images.get(m.id);
    if (recent) { this.images.delete(m.id); this.images.set(m.id, recent); }
    // 照片很佔記憶體，只留最近用到的；一格畫面不會同時用到這麼多張。
    else if (this.images.size >= MAX_IMAGES) { const [old, image] = this.images.entries().next().value!; this.images.delete(old); void image.then((i) => i.close(), () => {}); }
    return this.keep(this.images, m.id, async () => {
      const bytes = await this.open(m);
      const full = await createImageBitmap(await readAll(bytes)).finally(() => bytes.close?.());
      const scale = 2160 / Math.max(full.width, full.height);
      if (scale >= 1) return full;
      // 手機照片常有四千萬以上像素，縮到夠用的大小才不會塞滿顯示記憶體。
      const small = await createImageBitmap(full, { resizeWidth: Math.round(full.width * scale), resizeHeight: Math.round(full.height * scale), resizeQuality: 'high' });
      full.close();
      return small;
    });
  }
  async text(m: Media): Promise<string> {
    const bytes = await this.open(m);
    try { return await (await readAll(bytes)).text(); } finally { bytes.close?.(); }
  }
  /** 使用者重新指定位置後呼叫。 */
  forget(id: string): void {
    void this.videos.get(id)?.then((v) => v.input.dispose(), () => {});
    void this.images.get(id)?.then((i) => i.close(), () => {});
    this.videos.delete(id);
    this.images.delete(id);
  }
  dispose(): void { for (const id of [...this.videos.keys(), ...this.images.keys()]) this.forget(id); }

  private keep<T>(map: Map<string, Promise<T>>, id: string, make: () => Promise<T>): Promise<T> {
    let value = map.get(id);
    if (!value) {
      value = make();
      map.set(id, value);
      value.catch(() => { if (map.get(id) === value) map.delete(id); });
    }
    return value;
  }
}

/** 依時間取出一個片段的畫面。順著讀時沿用同一個解碼器，跳太遠才重新定位。 */
export class FrameReader {
  private iterator: AsyncGenerator<VideoSample, void, unknown> | undefined;
  private current: VideoSample | undefined;
  private next: VideoSample | undefined;
  private frame: VideoFrame | undefined;
  private backward: { time: number; image: ImageBitmap }[] = [];
  private range = { from: 0, to: -1 };
  private rotation = 0;
  private queue: Promise<unknown> = Promise.resolve();
  private closed = false;

  constructor(private pool: MediaPool, private media: Media) {}

  /** 同一個讀取器一次只處理一個要求。回傳的畫面在下一次呼叫前有效。 */
  at(time: Micros, direction: 1 | -1): Promise<Picture | undefined> {
    const run = this.queue.then(() => (this.closed ? undefined : this.read(time / SECOND, direction)));
    this.queue = run.catch(() => {});
    return run;
  }

  private async read(seconds: number, direction: 1 | -1): Promise<Picture | undefined> {
    if (this.media.kind === 'image') {
      const image = await this.pool.image(this.media);
      return { stamp: `${this.media.id}|${this.media.location}`, image, width: image.width, height: image.height, rotation: 0, transfer: 'sdr' };
    }
    const { video, offset, transfer } = await this.pool.video(this.media);
    if (!video) return undefined;
    this.rotation = await video.getRotation();
    const t = Math.max(offset, seconds + offset);
    if (direction < 0) return this.readBackward(video, t, offset);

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
      this.next = await this.pull();
    }
    if (!this.current) return undefined;
    this.frame ??= this.current.toVideoFrame();
    return {
      stamp: `${this.media.location}@${this.current.timestamp}`, image: this.frame, width: this.media.width, height: this.media.height, rotation: this.rotation, transfer,
    };
  }

  /** 倒著播時一次解一小段，存成縮過的點陣圖再反向取用。 */
  private async readBackward(video: InputVideoTrack, t: number, offset: number): Promise<Picture | undefined> {
    const { transfer } = await this.pool.video(this.media);
    const has = () => this.backward.findLast((f) => f.time <= t + 1e-4);
    const covered = t >= this.range.from - 1e-4 && t <= this.range.to + 1e-4;
    if (!covered) {
      const from = Math.max(offset, t - 0.5);
      const old = this.backward;
      this.backward = [];
      this.range = { from, to: t };
      for await (const sample of new VideoSampleSink(video).samples(from, t + 0.02)) {
        const frame = sample.toVideoFrame();
        const scale = Math.min(1, 1080 / Math.min(frame.displayWidth, frame.displayHeight));
        this.backward.push({
          time: sample.timestamp,
          image: await createImageBitmap(frame, { resizeWidth: Math.round(frame.displayWidth * scale), resizeHeight: Math.round(frame.displayHeight * scale) }),
        });
        frame.close();
        sample.close();
      }
      for (const f of old) f.image.close();
    }
    const found = has() ?? this.backward[0];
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
    await this.iterator?.return();
    this.iterator = undefined;
  }
  close(): void {
    this.closed = true;
    this.queue = this.queue.then(async () => {
      await this.reset();
      for (const f of this.backward) f.image.close();
      this.backward = [];
    }).catch(() => {});
  }
}
