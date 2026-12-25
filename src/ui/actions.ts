import { type CaptionItem, type Item, type Micros, SECOND, defaultTextStyle, defaultTransform, newClip, newId } from '../core/model';
import { formatSrt, parseSrt } from '../core/srt';
import { deleteLeft, deleteRight, duplicateClip, freezeAt, insertClips, layout, removeClip, slotAt, splitAt, totalDuration } from '../core/timeline';
import { describeMedia, readAll } from '../engine/source';
import type { Picked } from '../platform/platform';
import type { Editor, PanelName } from './store';

const now = (e: Editor): Micros => e.player?.time ?? 0;

async function describe(e: Editor, files: Picked[]) {
  const found = [];
  for (const f of files) {
    const bytes = await e.platform.open(e.id, f.location);
    try { found.push(await describeMedia(bytes, f.name, f.location)); } catch (error) { e.fail(error); } finally { bytes.close?.(); }
  }
  return found;
}
/** 需要等的動作都包這一層，出錯時告訴使用者。 */
const guard = <A extends unknown[]>(f: (e: Editor, ...args: A) => Promise<void>) => async (e: Editor, ...args: A) => { try { await f(e, ...args); } catch (error) { e.fail(error); } };

export const addClips = guard(async (e, files?: Picked[]) => {
  const media = (await describe(e, files ?? await e.platform.pick('visual', true)));
  const clips = media.filter((m) => m.kind !== 'audio').map(newClip);
  const sounds = media.filter((m) => m.kind === 'audio');
  if (!media.length) return;
  const slots = layout(e.project.clips);
  const slot = slotAt(slots, now(e));
  // 播放線在片段的前半就插在它前面，否則接在後面。
  const index = slot ? slot.index + (now(e) - slot.start < (slot.end - slot.start) / 2 ? 0 : 1) : slots.length;
  e.edit((p) => {
    const next = { ...p, media: { ...p.media, ...Object.fromEntries(media.map((m) => [m.id, m])) } };
    const music = sounds.map((m): Item => ({ id: newId(), type: 'music', start: now(e), duration: m.duration, clip: newClip(m) }));
    return { ...(clips.length ? insertClips(next, index, clips) : next), items: [...(clips.length ? insertClips(next, index, clips) : next).items, ...music] };
  });
  if (clips.length) e.select({ type: 'clip', id: clips[0].id });
});

export const addMusic = guard(async (e) => {
  const media = await describe(e, await e.platform.pick('audio', false));
  if (!media.length) return;
  const m = { ...media[0], kind: 'audio' as const };
  if (!m.hasAudio) { e.say('這個檔案沒有聲音'); return; }
  const item: Item = { id: newId(), type: 'music', start: now(e), duration: m.duration, clip: { ...newClip(m), volume: 0.6 } };
  e.edit((p) => ({ ...p, media: { ...p.media, [m.id]: m }, items: [...p.items, item] }));
  e.select({ type: 'item', id: item.id });
});

export const addOverlay = guard(async (e) => {
  const media = (await describe(e, await e.platform.pick('visual', false))).filter((m) => m.kind !== 'audio');
  if (!media.length) return;
  const clip = newClip(media[0]);
  const item: Item = { id: newId(), type: 'overlay', start: now(e), duration: clip.out, blend: 'normal', clip: { ...clip, transform: { ...clip.transform, x: 0.72, y: 0.28 } } };
  e.edit((p) => ({ ...p, media: { ...p.media, [media[0].id]: media[0] }, items: [...p.items, item] }));
  e.select({ type: 'item', id: item.id });
});

/** 新東西放在播放線上；已經在結尾就往前挪，才看得到。 */
const placeAt = (e: Editor, length: Micros): Micros => Math.max(0, Math.min(now(e), totalDuration(e.project) - Math.min(length, SECOND)));
function add(e: Editor, item: Item, panel?: PanelName) {
  e.edit((p) => ({ ...p, items: [...p.items, item] }));
  e.select({ type: 'item', id: item.id }, panel);
}
export const addText = (e: Editor) => add(e, {
  id: newId(), type: 'text', text: '輸入文字', start: placeAt(e, 3 * SECOND), duration: 3 * SECOND,
  style: { ...defaultTextStyle(), size: 0.1 }, transform: defaultTransform(), keyframes: [],
}, 'text');
export const addEffect = (e: Editor, effectId: string) => add(e, { id: newId(), type: 'effect', effectId, strength: 0.8, start: placeAt(e, 3 * SECOND), duration: 3 * SECOND }, 'effects');

export const captions = (e: Editor): CaptionItem[] => e.project.items.filter((i): i is CaptionItem => i.type === 'caption').sort((a, b) => a.start - b.start);
export function addCaption(e: Editor): string {
  const list = captions(e);
  const at = now(e);
  const inside = list.find((c) => at >= c.start && at < c.start + c.duration);
  const start = inside ? inside.start + inside.duration : at;
  const next = list.find((c) => c.start > start);
  const duration = Math.min(2 * SECOND, next ? next.start - start : Infinity);
  if (duration < SECOND / 5) { e.say('這裡已經有字幕了，換個位置再加'); return ''; }
  const item: CaptionItem = { id: newId(), type: 'caption', text: '', start, duration };
  e.edit((p) => ({ ...p, items: [...p.items, item] }));
  return item.id;
}
export function mergeCaption(e: Editor, id: string) {
  const list = captions(e);
  const at = list.findIndex((c) => c.id === id);
  const [a, b] = [list[at], list[at + 1]];
  if (!a || !b) return;
  e.edit((p) => ({
    ...p, items: p.items.filter((i) => i.id !== b.id).map((i) => (i.id === a.id ? { ...a, text: `${a.text}${b.text}`, duration: b.start + b.duration - a.start } : i)),
  }));
}
/** 依文字長度的比例切開時間。 */
export function splitCaption(e: Editor, id: string, position: number) {
  const c = captions(e).find((x) => x.id === id);
  if (!c || position <= 0 || position >= c.text.length) return;
  const cut = Math.round((c.duration * position) / c.text.length);
  e.edit((p) => ({ ...p, items: p.items.flatMap((i): Item[] => (i.id !== id ? [i] : [
    { ...c, text: c.text.slice(0, position).trim(), duration: cut },
    { ...c, id: newId(), text: c.text.slice(position).trim(), original: undefined, start: c.start + cut, duration: c.duration - cut },
  ])) }));
}
export const importSrt = guard(async (e) => {
  const [file] = await e.platform.pick('subtitle', false);
  if (!file) return;
  const bytes = await e.platform.open(e.id, file.location);
  const raw = await (await readAll(bytes)).arrayBuffer();
  bytes.close?.();
  let text: string;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(raw); } catch { text = new TextDecoder('big5').decode(raw); }
  const cues = parseSrt(text);
  if (!cues.length) { e.say('這個檔案裡沒有讀到字幕'); return; }
  const items = cues.map((c): CaptionItem => ({ id: newId(), type: 'caption', text: c.text, start: c.start, duration: c.end - c.start }));
  e.edit((p) => ({ ...p, items: [...p.items.filter((i) => i.type !== 'caption'), ...items] }));
  e.say(`匯入了 ${cues.length} 句字幕`);
});
export const exportSrt = guard(async (e) => {
  const saved = await e.platform.saveText(`${e.project.name}.srt`, formatSrt(captions(e).filter((c) => c.text.trim()).map((c) => ({ start: c.start, end: c.start + c.duration, text: c.text }))));
  if (saved) e.say('字幕檔存好了', saved.reveal && { label: '打開位置', run: saved.reveal });
});

export function split(e: Editor) {
  const item = e.item;
  const at = now(e);
  if (!item) {
    const before = e.project;
    e.edit((p) => splitAt(p, at));
    if (e.project === before) { e.say('播放線太靠近片段邊緣，切不了'); return; }
    const slot = slotAt(layout(e.project.clips), at);
    if (slot) e.select({ type: 'clip', id: slot.clip.id });
    return;
  }
  const local = at - item.start;
  if (local < SECOND / 10 || item.duration - local < SECOND / 10) { e.say('把播放線移到它中間再分割'); return; }
  const right = { ...item, id: newId(), start: at, duration: item.duration - local } as Item;
  const left = { ...item, duration: local } as Item;
  if ('clip' in item && 'clip' in left && 'clip' in right) {
    const cut = Math.round(local * item.clip.speed);
    const [a, b] = item.clip.reverse ? [{ in: item.clip.out - cut }, { out: item.clip.out - cut }] : [{ out: item.clip.in + cut }, { in: item.clip.in + cut }];
    left.clip = { ...item.clip, ...a, fadeOut: 0 };
    right.clip = { ...item.clip, ...b, id: newId(), fadeIn: 0 };
  }
  e.edit((p) => ({ ...p, items: p.items.flatMap((i) => (i.id === item.id ? [left, right] : [i])) }));
  e.select({ type: 'item', id: right.id });
}
export const trimLeft = (e: Editor) => { const s = slotAt(layout(e.project.clips), now(e)); e.edit((p) => deleteLeft(p, now(e))); if (s) e.player?.seek(s.start); };
export const trimRight = (e: Editor) => e.edit((p) => deleteRight(p, now(e)));
export const freeze = (e: Editor) => e.edit((p) => freezeAt(p, now(e)));

export function duplicate(e: Editor) {
  const s = e.selection;
  if (s?.type === 'clip') { e.edit((p) => duplicateClip(p, s.id)); return; }
  const item = e.item;
  if (!item) return;
  const copy = { ...item, id: newId(), start: item.start + item.duration } as Item;
  if ('clip' in copy) copy.clip = { ...copy.clip, id: newId() };
  add(e, copy);
}
export function remove(e: Editor) {
  const s = e.selection;
  if (!s) return;
  if (s.type === 'clip') e.edit((p) => removeClip(p, s.id));
  else if (s.type === 'item') e.edit((p) => ({ ...p, items: p.items.filter((i) => i.id !== s.id) }));
  else if (s.type === 'transition') { e.edit((p) => ({ ...p, clips: p.clips.map((c) => (c.id === s.id ? { ...c, transition: undefined } : c)) })); e.select(undefined); }
}
