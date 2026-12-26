import { type Face, type FaceTrack, facesAt } from '../core/face';
import type { Media, Micros, Project } from '../core/model';
import { type Layer, type Scene, sceneAt } from '../core/scene';
import { SECOND } from '../core/model';
import { FrameReader, type MediaPool, type Picture } from './frames';
import { needFont } from './fonts';
import { Renderer } from './renderer';
import { type StickerFrame, stickerAt } from './stickers';

const MAX_READERS = 6;
/** 取得某一刻需要的畫面並畫出來。 */
export class Stage {
  readonly renderer: Renderer;
  private readers = new Map<string, { reader: FrameReader; location: string; used: number }>();
  private tick = 0;
  private idle: ReturnType<typeof setTimeout> | undefined;
  /** 打不開的素材，介面用來提示使用者重新指定位置。 */
  readonly broken = new Map<string, unknown>();

  /** 打不開的素材有增減時呼叫。 */
  onBroken: () => void = () => {};

  constructor(canvas: HTMLCanvasElement | OffscreenCanvas, private pool: MediaPool, private strict = false) {
    this.renderer = new Renderer(canvas);
  }

  async render(p: Project, time: Micros): Promise<void> {
    this.tick++;
    const scene = sceneAt(p, time);
    const pictures = new Map<string, Picture | undefined>();
    const stickers = new Map<string, StickerFrame | undefined>();
    await Promise.all([
      ...layersOf(scene).map(async (l) => pictures.set(l.key, await this.picture(p, l))),
      ...layersOf(scene).filter((l) => l.clip.cutout).map(async (l) => pictures.set(`${l.key}:matte`, await this.matte(p, l))),
      ...layersOf(scene).filter((l) => l.clip.cutout?.mode === 'image').map(async (l) => pictures.set(`${l.key}:back`, await this.back(p, l))),
      ...scene.above.map(async (x) => {
        if (x.type === 'sticker') stickers.set(x.sticker.key, await stickerAt(x.sticker.assetId, x.sticker.time, p, this.pool));
        if (x.type === 'text') await needFont(x.text.style.font);
      }),
    ]);
    const faces = new Map<string, Face[]>();
    await Promise.all(layersOf(scene).map(async (l) => {
      const b = l.clip.beauty;
      const track = b && await this.track(b.location, p);
      if (track) faces.set(l.key, facesAt(track, p.media[l.clip.mediaId]?.kind === 'image' ? 0 : l.source));
    }));
    this.renderer.draw(p, scene, pictures, stickers, faces);
    this.sweep();
  }

  /** 先把接下來會用到的片段解出第一格，換片段時才不會頓一下。 */
  prepare(p: Project, time: Micros): void {
    for (const l of layersOf(sceneAt(p, time + 0.8 * SECOND)))
      if (!this.readers.has(l.key)) void this.picture(p, l).catch(() => {});
  }

  private tracks = new Map<string, Promise<FaceTrack | undefined>>();
  private track(location: string, p: Project): Promise<FaceTrack | undefined> {
    let wait = this.tracks.get(location);
    if (!wait) {
      const any = Object.values(p.media)[0];
      wait = this.pool.text({ ...any, id: location, location }).then((t) => JSON.parse(t) as FaceTrack).catch((e) => { if (this.strict) throw e; return undefined; });
      this.tracks.set(location, wait);
    }
    return wait;
  }
  private matte(p: Project, l: Layer): Promise<Picture | undefined> {
    const { location, from } = l.clip.cutout!;
    const still = location.endsWith('.png');
    const media: Media = { ...p.media[l.clip.mediaId], id: `matte:${location}`, location, kind: still ? 'image' : 'video', duration: 0 };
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
  private async read(key: string, media: Media, time: Micros, direction: 1 | -1): Promise<Picture | undefined> {
    let entry = this.readers.get(key);
    if (!entry || entry.location !== media.location) {
      entry?.reader.close();
      entry = { reader: new FrameReader(this.pool, media), location: media.location, used: 0 };
      this.readers.set(key, entry);
    }
    entry.used = this.tick;
    try {
      const picture = await entry.reader.at(time, direction);
      if (this.broken.delete(media.id)) this.onBroken();
      return picture;
    } catch (e) {
      // 輸出時寧可停下來，也不要做出一支缺畫面的影片。
      if (this.strict) throw e;
      const known = this.broken.has(media.id);
      this.broken.set(media.id, e);
      if (!known) this.onBroken();
      return undefined;
    }
  }

  private sweep(): void {
    this.trim(MAX_READERS, 60);
    // 停下來之後只留眼前這一格需要的，把解碼器還給系統。
    clearTimeout(this.idle);
    this.idle = setTimeout(() => this.trim(0, 0), 4000);
  }
  /** 關掉太久沒用的讀取器；裝置能同時開的解碼器有限，數量也要設上限。這一格正在用的不動。 */
  private trim(most: number, age: number): void {
    const old = [...this.readers].filter(([, r]) => r.used < this.tick).sort((a, b) => a[1].used - b[1].used);
    for (const [key, r] of old) if (this.tick - r.used > age || this.readers.size > most) { r.reader.close(); this.readers.delete(key); }
  }
  dispose(): void {
    clearTimeout(this.idle);
    for (const r of this.readers.values()) r.reader.close();
    this.readers.clear();
    this.renderer.dispose();
  }
}

const layersOf = (s: Scene): Layer[] => [...(s.base ? [s.base.from, ...(s.base.to ? [s.base.to] : [])] : []), ...s.above.flatMap((x) => (x.type === 'overlay' ? [x.layer] : []))];
