import { type Clip, type Item, type Media, newId } from '../core/model';
import { captionTracks, captionsIn } from '../core/tracks';
import { linkedSound, soundItem } from '../core/sound';
import { insertClips, layout, slotAt } from '../core/timeline';
import { readAll } from '../engine/source';
import { remove } from './actions';
import type { Editor } from './store';

interface Copied { project: string; items: Item[]; clip?: Clip; media: Media[] }
/** 換到另一支影片還能貼，所以不放在 Editor 裡。 */
let board: Copied | undefined;
export const canPaste = (): boolean => !!board;
/** 剪貼簿裡的東西用到這個專案的哪些檔案，清理時要留著。 */
export function boardFiles(project: string): string[] {
  if (board?.project !== project) return [];
  const clips = [board.clip, ...board.items.map(clipOf)].filter((c) => c !== undefined);
  return [...board.media.map((m) => m.location), ...clips.flatMap((c) => [c.cutout?.location, c.beauty?.location])]
    .flatMap((l) => (l?.startsWith('project:') ? [l.slice(8)] : []));
}

const clipOf = (i: Item) => ('clip' in i ? i.clip : undefined);
const mediaIds = (items: Item[], clip?: Clip) => new Set([
  ...items.flatMap((i) => (i.type === 'sticker' && i.assetId.startsWith('media:') ? [i.assetId.slice(6)] : [])),
  ...[clip, ...items.map(clipOf)].flatMap((c) => (c ? [c.mediaId, ...(c.cutout?.imageId ? [c.cutout.imageId] : [])] : [])),
]);

export function copy(e: Editor): boolean {
  const sound = e.selection?.type === 'sound' ? linkedSound(e.project, e.selection.id) : undefined;
  const items: Item[] = sound ? [soundItem(sound, newId())] : e.marked.size ? e.project.items.filter((i) => e.marked.has(i.id)) : e.item ? [e.item] : [];
  const clip = e.selection?.type === 'clip' ? e.clip : undefined;
  if (!items.length && !clip) { e.say('先選要複製的東西'); return false; }
  board = { project: e.id, items, clip, media: [...mediaIds(items, clip)].map((id) => e.project.media[id]) };
  // 工具列要出現「貼上」。
  e.touch();
  e.say(items.length > 1 ? `複製了 ${items.length} 個，把播放線移到要的地方再貼上` : '複製好了，把播放線移到要的地方再貼上');
  return true;
}
export function cutOut(e: Editor): void { if (copy(e)) remove(e); }

/** 素材放在別的專案資料夾時，先拿一份過來；同一個素材已經有了就用現成的。 */
async function bring(e: Editor, from: Copied): Promise<Map<string, Media>> {
  const out = new Map<string, Media>();
  for (const m of from.media) {
    const known = Object.values(e.project.media).find((x) => (from.project === e.id ? x.id === m.id : x.location === m.location && !m.location.startsWith('project:')));
    if (known) { out.set(m.id, known); continue; }
    let { location } = m;
    if (from.project !== e.id && location.startsWith('project:')) {
      const bytes = await e.platform.open(from.project, location);
      try { location = await e.platform.store(e.id, `${newId().slice(0, 8)}-${m.name}`, await readAll(bytes)); } finally { bytes.close?.(); }
    }
    out.set(m.id, { ...m, id: from.project === e.id ? m.id : newId(), location });
  }
  return out;
}

/** 貼在播放線上：最前面的對齊播放線，彼此的間隔、樣式和在畫面上的位置都不變。 */
export async function paste(e: Editor): Promise<void> {
  const from = board;
  if (!from) { e.say('還沒有複製東西'); return; }
  try {
    const media = await bring(e, from);
    const away = from.project !== e.id;
    const fresh = (c: Clip): Clip => ({
      // 去背和美顏的分析結果留在原本的專案裡，換一支影片要重做。
      ...c, id: newId(), mediaId: media.get(c.mediaId)!.id, ...(away ? { cutout: undefined, beauty: undefined } : {}),
    });
    const at = e.player?.time ?? 0;
    const added = Object.fromEntries([...media.values()].map((m) => [m.id, m]));
    if (from.clip) {
      const clip = { ...fresh(from.clip), transition: undefined };
      const slots = layout(e.project.clips);
      const slot = slotAt(slots, at);
      const index = slot ? slot.index + (at - slot.start < (slot.end - slot.start) / 2 ? 0 : 1) : slots.length;
      e.edit((p) => insertClips({ ...p, media: { ...p.media, ...added } }, index, [clip]));
      e.select({ type: 'clip', id: clip.id });
      return;
    }
    const first = Math.min(...from.items.map((i) => i.start));
    const tracks = new Set(captionTracks(e.project).map((t) => t.id));
    const sources = new Set(from.items.flatMap((i) => (i.type === 'caption' ? [i.track] : [])));
    const items = from.items.map((i): Item => {
      const base = { ...i, id: newId(), start: at + i.start - first };
      if ('clip' in base) return { ...base, clip: fresh(base.clip) };
      if (base.type === 'sticker' && base.assetId.startsWith('media:')) return { ...base, assetId: `media:${media.get(base.assetId.slice(6))!.id}` };
      // 只複製一組裡的字幕時，貼到現在這一組，才能把一組的句子拿去另一組用。
      if (base.type === 'caption') return { ...base, advice: undefined, track: sources.size > 1 && tracks.has(base.track ?? '') ? base.track : e.group.id };
      return base;
    });
    const clash = items.filter((i) => i.type === 'caption' && captionsIn(e.project, i.track!).some((c) => c.start < i.start + i.duration && i.start < c.start + c.duration)).length;
    e.edit((p) => ({ ...p, media: { ...p.media, ...added }, items: [...p.items, ...items] }));
    if (items.length === 1) e.select({ type: 'item', id: items[0].id }); else e.mark(items.map((i) => i.id));
    e.say(clash ? `貼好了，有 ${clash} 句和原本的字幕時間重疊` : '貼好了', { label: '復原', run: () => e.history.undo() });
  } catch (x) { e.fail(x); }
}
