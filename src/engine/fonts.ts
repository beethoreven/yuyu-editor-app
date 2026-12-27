import { FONTS } from '../assets/catalog';
import { isOwn } from './own';
import { clearTextCache } from './text';

const loading = new Map<string, Promise<void>>();
const added = new Map<string, FontFace>();
function load(family: string, source: string | BufferSource): Promise<void> {
  const wait = new FontFace(family, typeof source === 'string' ? `url(${source})` : source).load().then((f) => {
    // 載入途中就被移除的不要再放進去。
    if (loading.get(family) !== wait) return;
    document.fonts.add(f);
    added.set(family, f);
    clearTextCache();
  });
  loading.set(family, wait);
  wait.catch(() => { if (loading.get(family) === wait) loading.delete(family); });
  return wait;
}

/** 用到才載入，並等它好了才畫，避免先畫出替代字型。 */
export function needFont(family: string): Promise<void> {
  const known = FONTS.find((f) => f.family === family);
  const wait = loading.get(family) ?? (known ? load(family, known.url) : Promise.resolve());
  return wait.catch((e) => { console.error(e); });
}
/** 使用者自己的字型。同一個只加一次；名稱不是 App 自己產生的就略過。 */
export async function addFont(family: string, data: ArrayBuffer): Promise<void> {
  if (!isOwn(family)) return;
  try { await (loading.get(family) ?? load(family, data)); } catch { throw new Error('這個字型檔打不開'); }
}
export function removeFont(family: string): void {
  if (!isOwn(family)) return;
  loading.delete(family);
  const font = added.get(family);
  if (!font) return;
  added.delete(family);
  document.fonts.delete(font);
  clearTextCache();
}
