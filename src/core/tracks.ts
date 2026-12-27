import { type CaptionItem, type CaptionTrack, type Item, type Project, type Track, type TrackKind, captionSpot, defaultTextStyle, newId } from './model';

/** 沒有自己排過順序時，誰在上面：愈後面愈上層。 */
const RANK: TrackKind[] = ['effect', 'overlay', 'sticker', 'text', 'caption'];
export const MAX_CAPTION_TRACKS = 3;

export type VisualItem = Exclude<Item, { type: 'music' | 'voice' }>;
export const isVisual = (i: Item): i is VisualItem => i.type !== 'music' && i.type !== 'voice';
export const captionTracks = (p: Project): CaptionTrack[] => p.tracks.filter((t): t is CaptionTrack => t.kind === 'caption');
/** 一次重畫會問好幾遍，同一份專案只算一次；專案不會就地修改，所以不會過期。 */
const sorted = new WeakMap<Project, Map<string, CaptionItem[]>>();
export function captionsIn(p: Project, track: string): CaptionItem[] {
  let groups = sorted.get(p);
  if (!groups) {
    groups = new Map();
    for (const i of p.items) {
      const id = i.type === 'caption' ? captionTrackOf(p, i)?.id : undefined;
      if (!id) continue;
      const list = groups.get(id);
      if (list) list.push(i as CaptionItem); else groups.set(id, [i as CaptionItem]);
    }
    for (const list of groups.values()) list.sort((a, b) => a.start - b.start);
    sorted.set(p, groups);
  }
  return [...(groups.get(track) ?? [])];
}
export const captionTrackOf = (p: Project, i: CaptionItem): CaptionTrack | undefined => {
  const all = captionTracks(p);
  return all.find((t) => t.id === i.track) ?? all[0];
};

export const newCaptionTrack = (name: string, from?: CaptionTrack): CaptionTrack => ({
  id: newId(), kind: 'caption', name, style: from?.style ?? defaultTextStyle(), ...captionSpot(), ...(from?.before && { before: from.before }),
});
/** 沒人用過的「字幕 N」。 */
export const freshName = (p: Project): string => {
  const taken = new Set(captionTracks(p).map((t) => t.name));
  let n = 1;
  while (taken.has(`字幕 ${n}`)) n++;
  return `字幕 ${n}`;
};
/** 新的一組放在其他字幕的上面。 */
export function addCaptionTrack(p: Project, track: CaptionTrack): Project {
  const last = p.tracks.findLastIndex((t) => t.kind === 'caption');
  return { ...p, tracks: p.tracks.toSpliced(last < 0 ? p.tracks.length : last + 1, 0, track) };
}
export const removeCaptionTrack = (p: Project, id: string): Project => {
  const gone = new Set(captionsIn(p, id).map((c) => c.id));
  return { ...p, items: p.items.filter((i) => !gone.has(i.id)), tracks: p.tracks.filter((t) => t.id !== id) };
};
export const editCaptionTrack = (p: Project, id: string, change: Partial<CaptionTrack>): Project =>
  ({ ...p, tracks: p.tracks.map((t) => (t.id === id && t.kind === 'caption' ? { ...t, ...change } : t)) });
export const replaceCaptions = (p: Project, id: string, captions: CaptionItem[]): Project => {
  const old = new Set(captionsIn(p, id).map((c) => c.id));
  return { ...p, items: [...p.items.filter((i) => !old.has(i.id)), ...captions.map((c) => ({ ...c, track: id }))] };
};

const overlaps = (a: Item, b: Item) => a.start < b.start + b.duration && b.start < a.start + a.duration;

/**
 * 每個看得到的東西都放到一條軌道上。同一條軌道的東西時間不重疊，撞到時讓剛動過的那個換到上面一條；
 * 空掉的軌道收掉。字幕例外：一組就是一條，空的也留著，樣式和位置才不會不見。
 */
export function arrange(p: Project, before?: Project): Project {
  const old = new Map(before?.items.map((i) => [i.id, i]));
  const still = (i: Item) => { const o = old.get(i.id); return !!o && o.start === i.start && o.duration === i.duration; };
  const tracks = [...p.tracks];
  const on = new Map<string, VisualItem[]>();
  const place = new Map<string, string>();
  const busy = (t: Track, i: VisualItem) => !!on.get(t.id)?.some((x) => overlaps(x, i));
  const visual = p.items.filter(isVisual);
  if (visual.some((i) => i.type === 'caption') && !tracks.some((t) => t.kind === 'caption')) tracks.push(newCaptionTrack('字幕 1'));
  for (const i of before ? [...visual.filter(still), ...visual.filter((x) => !still(x))] : visual) {
    if (i.type === 'caption') { place.set(i.id, tracks.some((t) => t.id === i.track && t.kind === 'caption') ? i.track! : tracks.find((t) => t.kind === 'caption')!.id); continue; }
    const add = (at: number) => { tracks.splice(at, 0, { id: newId(), kind: i.type } as Track); return at; };
    let at = tracks.findIndex((t) => t.id === i.track && t.kind === i.type);
    if (at < 0) {
      at = tracks.findLastIndex((t) => t.kind === i.type);
      if (at < 0) {
        const above = tracks.findIndex((t) => RANK.indexOf(t.kind) > RANK.indexOf(i.type));
        at = add(above < 0 ? tracks.length : above);
      } else if (busy(tracks[at], i)) at = add(at + 1);
    } else if (busy(tracks[at], i)) {
      const free = tracks.findIndex((t, k) => k > at && t.kind === i.type && !busy(t, i));
      at = free < 0 ? add(at + 1) : free;
    }
    const track = tracks[at];
    place.set(i.id, track.id);
    on.set(track.id, [...(on.get(track.id) ?? []), i]);
  }
  const kept = tracks.filter((t) => t.kind === 'caption' || on.has(t.id));
  const same = kept.length === p.tracks.length && kept.every((t, k) => t === p.tracks[k]);
  if (same && visual.every((i) => i.track === place.get(i.id))) return p;
  return { ...p, tracks: same ? p.tracks : kept, items: p.items.map((i) => (isVisual(i) && i.track !== place.get(i.id) ? { ...i, track: place.get(i.id) } : i)) };
}

/** 把一條軌道移到另一條現在的位置。index 0 最貼近影片，最後一個在最上面。 */
export function moveTrack(p: Project, id: string, to: string): Project {
  const from = p.tracks.findIndex((t) => t.id === id);
  const at = p.tracks.findIndex((t) => t.id === to);
  if (from < 0 || at < 0 || from === at) return p;
  const track = p.tracks[from];
  return { ...p, tracks: p.tracks.toSpliced(from, 1).toSpliced(at, 0, track) };
}

type Raw = Record<string, any>;
/**
 * 第 1 版沒有軌道：畫面固定是特效、畫中畫、貼紙、文字和字幕，同一類後加的在上面。
 * 照原本的疊法分到各條軌道，打開後畫面要和以前一樣，所以字幕的基準點維持在正中間。
 */
export function tracksFromVersion1(raw: Raw): Raw {
  const { captionStyle, captionPosition, ...rest } = raw;
  const items: Raw[] = raw.items ?? [];
  const caption = { ...newCaptionTrack('字幕 1'), style: captionStyle ?? defaultTextStyle(), position: captionPosition ?? { x: 0.5, y: 0.85 }, anchor: 'center' };
  const place = new Map<Raw, string>();
  const hits = (a: Raw, b: Raw) => overlaps(a as Item, b as Item);
  /** 放在所有和它同時出現、又比它早加的東西上面。 */
  const stack = (kind: TrackKind, list: Raw[]) => {
    const rows: { track: Raw; items: Raw[] }[] = [];
    for (const i of list) {
      const at = rows.findLastIndex((r) => r.items.some((x) => hits(x, i))) + 1;
      rows[at] ??= { track: { id: newId(), kind }, items: [] };
      rows[at].items.push(i);
      place.set(i, rows[at].track.id);
    }
    return rows.map((r) => r.track);
  };
  const of = (type: string) => items.filter((i) => i.type === type);
  // 文字和字幕以前是混在一起照加入順序疊的，同時出現時比字幕晚加的文字才在字幕上面。
  const above = (t: Raw) => { const shared = of('caption').filter((c) => hits(c, t)); return shared.length > 0 && items.indexOf(t) > items.indexOf(shared[0]); };
  const texts = of('text');
  for (const c of of('caption')) place.set(c, caption.id);
  const tracks = [
    ...stack('effect', of('effect')), ...stack('overlay', of('overlay')), ...stack('sticker', of('sticker')),
    ...stack('text', texts.filter((t) => !above(t))), caption, ...stack('text', texts.filter(above)),
  ];
  return { ...rest, tracks, items: items.map((i) => (place.has(i) ? { ...i, track: place.get(i) } : i)) };
}
