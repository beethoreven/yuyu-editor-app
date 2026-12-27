import { STICKERS } from '../assets/catalog';
import type { Micros, Project } from '../core/model';
import type { MediaPool } from './frames';
import { type Held, Shelf } from './shelf';

/** 貼紙最長邊佔畫面短邊的比例。 */
export const STICKER_SIZE = 0.28;
export interface StickerFrame { image: ImageBitmap; stamp: string }
interface Loaded { frames: { image: ImageBitmap; until: number }[]; length: number }
const closeAll = (frames: Loaded['frames']) => { for (const f of frames) f.image.close(); };
const shelf = (most: number) => new Shelf<Loaded>(most, (l) => closeAll(l.frames));
/** 動態貼紙解開後一個就有 8 到 24 MB，只留最近用到的幾個；不會動的很小，可以多留一點。 */
const [moving, still] = [shelf(8), shelf(40)];
/** 關掉專案時呼叫；還在畫的那幾張畫完才放掉。 */
export function clearStickers(): void { moving.clear(); still.clear(); }

async function load(url: string, animated: boolean): Promise<Loaded> {
  const data = await (await fetch(url)).blob();
  if (!animated) return { frames: [{ image: await createImageBitmap(data), until: Infinity }], length: Infinity };
  const decoder = new ImageDecoder({ data: await data.arrayBuffer(), type: data.type || 'image/webp' });
  const frames: Loaded['frames'] = [];
  try {
    await decoder.tracks.ready;
    const count = decoder.tracks.selectedTrack!.frameCount;
    let at = 0;
    for (let i = 0; i < count; i++) {
      const { image } = await decoder.decode({ frameIndex: i });
      try {
        at += image.duration || 40_000;
        frames.push({ image: await createImageBitmap(image, { resizeWidth: Math.min(384, image.displayWidth) }), until: at });
      } finally { image.close(); }
    }
    return { frames, length: at };
  } catch (e) { closeAll(frames); throw e; } finally { decoder.close(); }
}

/** assetId 是內建貼紙的 id，或 media:<素材 id>（使用者自己的圖片）。畫完要 release。 */
export async function stickerAt(assetId: string, time: Micros, p: Project, pool: MediaPool): Promise<Held<StickerFrame> | undefined> {
  if (assetId.startsWith('media:')) {
    const media = p.media[assetId.slice(6)];
    if (!media) return undefined;
    const { value, release } = await pool.holdImage(media);
    return { value: { image: value, stamp: `${assetId}|${media.location}` }, release };
  }
  const asset = STICKERS.find((s) => s.id === assetId);
  if (!asset) return undefined;
  const { value: { frames, length }, release } = await (asset.animated ? moving : still).hold(assetId, () => load(asset.url, asset.animated));
  const t = length === Infinity ? 0 : time % length;
  const i = Math.max(0, frames.findIndex((f) => t < f.until));
  return { value: { image: frames[i].image, stamp: `${assetId}#${i}` }, release };
}
