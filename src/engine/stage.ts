import { type Face, type FaceTrack, facesAt } from '../core/face';
import type { Clip, Media, Micros, Project, Transform } from '../core/model';
import { type Layer, type Scene, sceneAt } from '../core/scene';
import { SECOND } from '../core/model';
import { FrameReader, type MediaPool, type Picture } from './frames';
import { needFont } from './fonts';
import { filterVersion } from './looks';
import { Renderer } from './renderer';
import type { Held } from './shelf';
import { type StickerFrame, stickerAt } from './stickers';
import { textVersion } from './text';

const MAX_READERS = 6;
/** 預覽的讀取器多久沒用到就關掉。要比 prepare 提前的時間長，準備好的才不會還沒用到就被關掉。 */
const SPARE = 1500;
const AHEAD = 0.8 * SECOND;
interface Open { reader: FrameReader; file: string; used: number; seen: number }
/** 畫一格需要的所有東西。moving 是臉在動，每一格都不一樣。 */
interface Ready { scene: Scene; pictures: Map<string, Picture | undefined>; stickers: Map<string, StickerFrame | undefined>; faces: Map<string, Face[]>; moving: boolean }

/** 取得某一刻需要的畫面並畫出來。 */
export class Stage {
  readonly renderer: Renderer;
  private readers = new Map<string, Open>();
  private tick = 0;
  private idle: ReturnType<typeof setTimeout> | undefined;
  private closed = false;
  /** 現在畫布上的是什麼；undefined 是不確定，或本來就每一格都不同。 */
  private shown: unknown[] | undefined;
  private project: Project | undefined;
  /** 打不開的素材，介面用來提示使用者重新指定位置。去背和美顏的資料是 matte:<位置>、beauty:<位置>，要重做一次。 */
  readonly broken = new Map<string, unknown>();

  /** 打不開的素材有增減時呼叫。 */
  onBroken: () => void = () => {};

  constructor(canvas: HTMLCanvasElement | OffscreenCanvas, private pool: MediaPool, private strict = false) {
    this.renderer = new Renderer(canvas);
  }

  /** lazy 是和畫布上的一模一樣就不用重畫，只有播放時用；素材每秒 30 格時，螢幕更新有一半以上是重複的。 */
  render(p: Project, time: Micros, lazy = false): Promise<void> {
    return this.gather(p, time, (r) => {
      const next = this.look(p, r);
      if (lazy && next && this.shown && next.length === this.shown.length && next.every((v, i) => Object.is(v, this.shown![i]))) return;
      this.shown = undefined;
      this.renderer.draw(p, r.scene, r.pictures, r.stickers, r.faces);
      this.shown = next;
    });
  }
  /** 合成某一刻的畫面，不影響畫布上正在顯示的。 */
  capture(p: Project, time: Micros): Promise<ImageData> {
    return this.gather(p, time, (r) => {
      const picture = this.renderer.capture(p, r.scene, r.pictures, r.stickers, r.faces);
      if (!picture) throw new Error('顯示晶片剛重設，畫面還畫不出來');
      return picture;
    });
  }

  private async gather<T>(p: Project, time: Micros, use: (r: Ready) => T): Promise<T> {
    if (this.closed) throw new Error('預覽已經關掉了');
    this.tick++;
    if (p !== this.project) this.tidy(p);
    const scene = sceneAt(p, time);
    const r: Ready = { scene, pictures: new Map(), stickers: new Map(), faces: new Map(), moving: false };
    const holding: Held<unknown>[] = [];
    const layers = layersOf(scene);
    try {
      // 等全部都有結果才往下，其中一個失敗時，其他的才不會還在背後用著素材。
      const done = await Promise.allSettled([
        ...layers.map(async (l) => r.pictures.set(l.key, await this.picture(p, l))),
        ...layers.filter((l) => l.clip.cutout).map(async (l) => r.pictures.set(`${l.key}:matte`, await this.matte(p, l))),
        ...layers.filter((l) => l.clip.cutout?.mode === 'image').map(async (l) => r.pictures.set(`${l.key}:back`, await this.back(p, l))),
        ...layers.filter((l) => l.clip.beauty).map(async (l) => {
          const track = await this.track(l.clip.beauty!.location, p);
          if (!track) return;
          const still = p.media[l.clip.mediaId]?.kind === 'image';
          const faces = facesAt(track, still ? 0 : l.source);
          if (!faces.length) return;
          r.faces.set(l.key, faces);
          r.moving ||= !still;
        }),
        ...scene.above.map(async (x) => {
          if (x.type === 'text') await needFont(x.text.style.font);
          if (x.type !== 'sticker') return;
          const id = x.sticker.assetId;
          const held = await this.watch(id.startsWith('media:') ? id.slice(6) : id, () => stickerAt(id, x.sticker.time, p, this.pool));
          if (held) { holding.push(held); r.stickers.set(x.sticker.key, held.value); }
        }),
      ]);
      const failed = done.find((d) => d.status === 'rejected');
      if (failed) throw failed.reason;
      if (this.closed) throw new Error('預覽已經關掉了');
      return use(r);
    } finally { for (const h of holding) h.release(); if (!this.closed) this.sweep(); }
  }

  /** 決定畫面長相的所有東西；有一直在變的（特效、轉場、臉）就回傳 undefined，每一格都要畫。 */
  private look(p: Project, { scene, pictures, stickers, faces, moving }: Ready): unknown[] | undefined {
    if (moving || scene.base?.transition || scene.above.some((x) => x.type === 'effect')) return undefined;
    const { width, height } = this.renderer.canvas;
    // 濾鏡、調整、文字內容和樣式都在專案裡，專案沒變就不會變。
    const out: unknown[] = [p, width, height, textVersion(), filterVersion()];
    const place = (t: Transform) => out.push(t.x, t.y, t.scale, t.rotation, t.opacity, t.flip);
    const add = (l: Layer) => {
      out.push(l.key, pictures.get(l.key)?.stamp, pictures.get(`${l.key}:matte`)?.stamp, pictures.get(`${l.key}:back`)?.stamp, faces.get(l.key));
      place(l.transform);
    };
    if (scene.base) add(scene.base.from);
    for (const x of scene.above) {
      if (x.type === 'overlay') add(x.layer);
      if (x.type === 'sticker') { out.push(x.sticker.key, stickers.get(x.sticker.key)?.stamp); place(x.sticker.transform); }
      if (x.type === 'text') { out.push(x.text.key); place(x.text.transform); }
    }
    return out;
  }

  /** 先把接下來會用到的片段解出第一格，換片段時才不會頓一下。 */
  prepare(p: Project, time: Micros): void {
    for (const l of layersOf(sceneAt(p, time + AHEAD)))
      if (!this.readers.has(l.key)) void this.picture(p, l).catch(() => {});
  }
  /** 顯示晶片重設後，解碼器手上的畫面也可能不能用了，全部重來。 */
  renew(): void {
    for (const r of this.readers.values()) r.reader.close();
    this.readers.clear();
    this.shown = undefined;
  }

  /** 專案改了，把用不到的找臉結果和打不開的記錄拿掉。 */
  private tidy(p: Project): void {
    this.project = p;
    const clips: Clip[] = [...p.clips, ...p.items.flatMap((i) => (i.type === 'overlay' ? [i.clip] : []))];
    const beauty = new Set(clips.map((c) => c.beauty?.location));
    for (const location of this.tracks.keys()) if (!beauty.has(location)) this.tracks.delete(location);
    if (!this.broken.size) return;
    const needed = new Set([
      ...clips.flatMap((c) => [c.mediaId, c.cutout?.mode === 'image' ? c.cutout.imageId : undefined, c.cutout && matteOf(c.cutout.location), c.beauty && beautyOf(c.beauty.location)]),
      ...p.items.flatMap((i) => (i.type === 'sticker' ? [i.assetId.replace(/^media:/, '')] : [])),
    ]);
    const gone = [...this.broken.keys()].filter((id) => !needed.has(id));
    for (const id of gone) this.broken.delete(id);
    if (gone.length) this.onBroken();
  }

  private tracks = new Map<string, Promise<FaceTrack>>();
  private track(location: string, p: Project): Promise<FaceTrack | undefined> {
    return this.watch(beautyOf(location), () => {
      let wait = this.tracks.get(location);
      if (!wait) {
        const media: Media = { ...Object.values(p.media)[0], id: beautyOf(location), location };
        wait = this.pool.text(media, (text) => {
          const track = JSON.parse(text) as FaceTrack;
          if (!Array.isArray(track?.frames)) throw new Error('美顏的資料讀不懂');
          return track;
        });
        this.tracks.set(location, wait);
        // 失敗的不留著，之後會再試；隔多久由素材池控制。
        wait.catch(() => { if (this.tracks.get(location) === wait) this.tracks.delete(location); });
      }
      return wait;
    });
  }
  private matte(p: Project, l: Layer): Promise<Picture | undefined> {
    const { location, from } = l.clip.cutout!;
    const still = location.endsWith('.png');
    const media: Media = { ...p.media[l.clip.mediaId], id: matteOf(location), location, kind: still ? 'image' : 'video', duration: 0 };
    return this.read(`${l.key}:matte`, media, still ? 0 : Math.max(0, l.source - from), l.direction);
  }
  private back(p: Project, l: Layer): Promise<Picture | undefined> {
    const media = p.media[l.clip.cutout!.imageId ?? ''];
    return media ? this.read(`${l.key}:back`, media, 0, 1) : Promise.resolve(undefined);
  }
  private async picture(p: Project, l: Layer): Promise<Picture | undefined> {
    const media: Media | undefined = p.media[l.clip.mediaId];
    return media && this.read(l.key, media, l.source, l.direction);
  }
  private read(key: string, media: Media, time: Micros, direction: 1 | -1): Promise<Picture | undefined> {
    let entry = this.readers.get(key);
    // 重新指定位置時，同一個位置的檔案也可能換了大小。
    const file = `${media.location}|${media.width}x${media.height}`;
    if (entry?.file !== file) {
      entry?.reader.close();
      entry = { reader: new FrameReader(this.pool, media), file, used: 0, seen: 0 };
      this.readers.set(key, entry);
    }
    entry.used = this.tick;
    entry.seen = performance.now();
    const { reader } = entry;
    return this.watch(media.id, () => reader.at(time, direction));
  }
  /** 讀不到時記下來讓介面提示，讀得到了就拿掉。 */
  private async watch<T>(id: string, job: () => Promise<T>): Promise<T | undefined> {
    try {
      const made = await job();
      if (this.broken.delete(id)) this.onBroken();
      return made;
    } catch (e) {
      // 輸出時寧可停下來，也不要做出一支缺畫面的影片。
      if (this.strict) throw e;
      if (this.closed) return undefined;
      const known = this.broken.has(id);
      this.broken.set(id, e);
      if (!known) this.onBroken();
      return undefined;
    }
  }

  private sweep(): void {
    const now = performance.now();
    // 輸出的快慢和時間無關，只能數格數；預覽的螢幕每秒更新幾次都有可能，要看時間。
    this.trim(MAX_READERS, this.strict ? (r) => this.tick - r.used > 60 : (r) => now - r.seen > SPARE);
    // 停下來之後只留眼前這一格需要的，把解碼器還給系統。
    clearTimeout(this.idle);
    this.idle = setTimeout(() => this.trim(0, () => true), 4000);
  }
  /** 關掉太久沒用的讀取器；裝置能同時開的解碼器有限，數量也要設上限。這一格正在用的不動。 */
  private trim(most: number, spent: (r: Open) => boolean): void {
    const old = [...this.readers].filter(([, r]) => r.used < this.tick).sort((a, b) => a[1].used - b[1].used);
    for (const [key, r] of old) if (spent(r) || this.readers.size > most) { r.reader.close(); this.readers.delete(key); }
  }
  dispose(): void {
    this.closed = true;
    clearTimeout(this.idle);
    for (const r of this.readers.values()) r.reader.close();
    this.readers.clear();
    this.tracks.clear();
    this.renderer.dispose();
  }
}

const matteOf = (location: string) => `matte:${location}`;
const beautyOf = (location: string) => `beauty:${location}`;
const layersOf = (s: Scene): Layer[] => [...(s.base ? [s.base.from, ...(s.base.to ? [s.base.to] : [])] : []), ...s.above.flatMap((x) => (x.type === 'overlay' ? [x.layer] : []))];
