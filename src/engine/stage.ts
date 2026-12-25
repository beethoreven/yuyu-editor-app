import type { Media, Micros, Project } from '../core/model';
import { type Layer, type Scene, sceneAt } from '../core/scene';
import { SECOND } from '../core/model';
import { FrameReader, type MediaPool, type Picture } from './frames';
import { needFont } from './fonts';
import { Renderer } from './renderer';
import { type StickerFrame, stickerAt } from './stickers';

/** 取得某一刻需要的畫面並畫出來。 */
export class Stage {
  readonly renderer: Renderer;
  private readers = new Map<string, { reader: FrameReader; location: string; used: number }>();
  private tick = 0;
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
      ...scene.stickers.map(async (s) => stickers.set(s.key, await stickerAt(s.assetId, s.time, p, this.pool))),
      ...scene.texts.map((t) => needFont(t.style.font)),
    ]);
    this.renderer.draw(p, scene, pictures, stickers);
    this.sweep();
  }

  /** 先把接下來會用到的片段解出第一格，換片段時才不會頓一下。 */
  prepare(p: Project, time: Micros): void {
    for (const l of layersOf(sceneAt(p, time + 0.8 * SECOND)))
      if (!this.readers.has(l.key)) void this.picture(p, l).catch(() => {});
  }

  private async picture(p: Project, l: Layer): Promise<Picture | undefined> {
    const media: Media | undefined = p.media[l.clip.mediaId];
    if (!media) return undefined;
    let entry = this.readers.get(l.key);
    if (!entry || entry.location !== media.location) {
      entry?.reader.close();
      entry = { reader: new FrameReader(this.pool, media), location: media.location, used: 0 };
      this.readers.set(l.key, entry);
    }
    entry.used = this.tick;
    try {
      const picture = await entry.reader.at(l.source, l.direction);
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
    for (const [key, r] of this.readers) if (this.tick - r.used > 60) { r.reader.close(); this.readers.delete(key); }
  }
  dispose(): void {
    for (const r of this.readers.values()) r.reader.close();
    this.readers.clear();
    this.renderer.dispose();
  }
}

const layersOf = (s: Scene): Layer[] => [...(s.base ? [s.base.from, ...(s.base.to ? [s.base.to] : [])] : []), ...s.overlays];
