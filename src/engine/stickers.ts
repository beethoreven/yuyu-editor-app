import { STICKERS } from '../assets/catalog';
import type { Micros, Project } from '../core/model';
import type { MediaPool } from './frames';

/** 貼紙最長邊佔畫面短邊的比例。 */
export const STICKER_SIZE = 0.28;
export interface StickerFrame { image: ImageBitmap; stamp: string }
interface Loaded { frames: { image: ImageBitmap; until: number }[]; length: number }
const loaded = new Map<string, Promise<Loaded>>();

async function load(url: string, animated: boolean): Promise<Loaded> {
  const data = await (await fetch(url)).blob();
  if (!animated) return { frames: [{ image: await createImageBitmap(data), until: Infinity }], length: Infinity };
  const decoder = new ImageDecoder({ data: await data.arrayBuffer(), type: data.type || 'image/webp' });
  await decoder.tracks.ready;
  const count = decoder.tracks.selectedTrack!.frameCount;
  const frames: Loaded['frames'] = [];
  let at = 0;
  for (let i = 0; i < count; i++) {
    const { image } = await decoder.decode({ frameIndex: i });
    at += image.duration || 40_000;
    frames.push({ image: await createImageBitmap(image, { resizeWidth: Math.min(384, image.displayWidth) }), until: at });
    image.close();
  }
  decoder.close();
  return { frames, length: at };
}

/** assetId 是內建貼紙的 id，或 media:<素材 id>（使用者自己的圖片）。 */
export async function stickerAt(assetId: string, time: Micros, p: Project, pool: MediaPool): Promise<StickerFrame | undefined> {
  if (assetId.startsWith('media:')) {
    const media = p.media[assetId.slice(6)];
    return media && pool.image(media).then((image) => ({ image, stamp: assetId }), () => undefined);
  }
  const asset = STICKERS.find((s) => s.id === assetId);
  if (!asset) return undefined;
  let wait = loaded.get(assetId);
  if (!wait) { wait = load(asset.url, asset.animated); loaded.set(assetId, wait); wait.catch(() => loaded.delete(assetId)); }
  const { frames, length } = await wait;
  const t = length === Infinity ? 0 : time % length;
  const i = Math.max(0, frames.findIndex((f) => t < f.until));
  return { image: frames[i].image, stamp: `${assetId}#${i}` };
}
