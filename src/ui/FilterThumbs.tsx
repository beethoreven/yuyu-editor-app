import { useEffect, useState } from 'react';
import type { Clip } from '../core/model';
import { FILTERS } from '../engine/looks';
import { useEditor } from './store';

const [W, H] = [96, 96];
/** 用片段的一格畫面做出每個濾鏡的縮圖，空字串是原圖。 */
export function useFilterImages(clip: Clip | undefined): Record<string, string> {
  const e = useEditor();
  const [urls, setUrls] = useState<Record<string, string>>({});
  const id = clip?.id;
  const media = clip && e.project.media[clip.mediaId];
  const second = clip ? (clip.freezeAt ?? (clip.in + clip.out) / 2) / 1e6 : 0;
  const source = media && e.thumbs.image(media, second, true);
  useEffect(() => {
    if (!source) return;
    let stop = false;
    void (async () => {
      const image = new Image();
      image.src = source;
      await image.decode();
      const canvas = document.createElement('canvas');
      [canvas.width, canvas.height] = [W, H];
      const pen = canvas.getContext('2d', { willReadFrequently: true })!;
      const k = Math.max(W / image.width, H / image.height);
      pen.drawImage(image, (W - image.width * k) / 2, (H - image.height * k) / 2, image.width * k, image.height * k);
      const base = pen.getImageData(0, 0, W, H);
      const made: Record<string, string> = { '': canvas.toDataURL('image/jpeg', 0.8) };
      for (const [name, f] of Object.entries(FILTERS)) {
        const out = new ImageData(new Uint8ClampedArray(base.data), W, H);
        for (let i = 0; i < out.data.length; i += 4) {
          const c = f.apply([base.data[i] / 255, base.data[i + 1] / 255, base.data[i + 2] / 255]);
          for (let k2 = 0; k2 < 3; k2++) out.data[i + k2] = c[k2] * 255;
        }
        pen.putImageData(out, 0, 0);
        made[name] = canvas.toDataURL('image/jpeg', 0.8);
      }
      if (!stop) setUrls(made);
    })().catch(() => {});
    return () => { stop = true; };
  }, [source, id, e.project.luts]);
  return urls;
}

export function FilterThumbs({ value, onChange }: { value: string | undefined; onChange(id: string | undefined): void }) {
  const e = useEditor();
  const urls = useFilterImages(e.clip);
  const own = new Set(e.project.luts?.map((l) => l.id));
  return (
    <div className="filters" role="radiogroup" aria-label="濾鏡">
      {[['', '原圖'], ...Object.entries(FILTERS).filter(([k]) => !k.startsWith('own-') || own.has(k)).map(([k, f]) => [k, f.name])].map(([key, name]) => (
        <button key={key} role="radio" aria-checked={(value ?? '') === key} className={(value ?? '') === key ? 'on' : ''} onClick={() => onChange(key || undefined)}>
          <i style={{ backgroundImage: urls[key] && `url(${urls[key]})` }} />{name}
        </button>
      ))}
    </div>
  );
}
