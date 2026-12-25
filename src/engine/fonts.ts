import { FONTS } from '../assets/catalog';
import { clearTextCache } from './text';

const loading = new Map<string, Promise<void>>();
const load = (family: string, source: string | BufferSource): Promise<void> =>
  new FontFace(family, typeof source === 'string' ? `url(${source})` : source).load().then((f) => { document.fonts.add(f); clearTextCache(); });

/** 用到才載入，並等它好了才畫，避免先畫出替代字型。 */
export function needFont(family: string): Promise<void> {
  let wait = loading.get(family);
  if (!wait) {
    const known = FONTS.find((f) => f.family === family);
    wait = known ? load(family, known.url).catch((e) => { loading.delete(family); console.error(e); }) : Promise.resolve();
    if (known) loading.set(family, wait);
  }
  return wait;
}
export async function addFont(family: string, data: ArrayBuffer): Promise<void> {
  const wait = load(family, data);
  loading.set(family, wait);
  try { await wait; } catch { loading.delete(family); throw new Error('這個字型檔打不開'); }
}
