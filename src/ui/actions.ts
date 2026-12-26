import { proofread } from '../core/correct';
import type { SoundAsset } from '../assets/catalog';
import { parseCube } from '../core/cube';
import { type Advice, type CaptionItem, type Clip, type Item, type Media, type Project, type Micros, SECOND, defaultTextStyle, defaultTransform, newClip, newId } from '../core/model';
import { readSettings } from './settings';
import { transformAt } from '../core/keyframes';
import { formatSrt, parseSrt } from '../core/srt';
import { MAX_CAPTION_TRACKS, addCaptionTrack, captionTracks, captionsIn, editCaptionTrack, freshName, newCaptionTrack, removeCaptionTrack, replaceCaptions } from '../core/tracks';
import { linkedSound, muteClip, soundItem } from '../core/sound';
import { thin } from '../core/track';
import { cutItem, deleteLeft, deleteRight, duplicateClip, freezeAt, insertClips, layout, matchFraming, removeClip, slotAt, splitAt, totalDuration, updateClip } from '../core/timeline';
import { addFont } from '../engine/fonts';
import { STICKER_SIZE } from '../engine/stickers';
import { FILTERS } from '../engine/looks';
import { canvasSize } from '../core/scene';
import { NATURAL } from '../core/face';
import { enhance } from '../engine/enhance';
import { findFaces } from '../engine/faces';
import { follow, keepPerson, makeMatte } from '../engine/vision';
import { describeMedia, readAll } from '../engine/source';
import type { Picked } from '../platform/platform';
import type { Editor, PanelName, Stroke } from './store';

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
  // 不選取剛加入的片段：選了工具列會換成剪片段用的，字幕、文字、音樂就看不到了。
  if (clips.length) e.select(undefined);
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

export const addSticker = (e: Editor, assetId: string) => add(e, {
  id: newId(), type: 'sticker', assetId, start: placeAt(e, 3 * SECOND), duration: 3 * SECOND, transform: defaultTransform(), keyframes: [], animateIn: { id: 'zoom', duration: 0.3 * SECOND },
}, e.panel);
export const addOwnSticker = guard(async (e) => {
  const [media] = await describe(e, await e.platform.pick('image', false));
  if (!media) return;
  const item: Item = { id: newId(), type: 'sticker', assetId: `media:${media.id}`, start: placeAt(e, 3 * SECOND), duration: 3 * SECOND, transform: defaultTransform(), keyframes: [] };
  e.edit((p) => ({ ...p, media: { ...p.media, [media.id]: media }, items: [...p.items, item] }));
  e.select({ type: 'item', id: item.id });
});

/** 把 App 產生的聲音存進專案資料夾，再放到時間軸上。 */
async function addOwnSound(e: Editor, name: string, data: Blob, type: 'music' | 'voice', start: Micros, lead = 0): Promise<void> {
  const taken = new Set(Object.values(e.project.media).map((m) => m.location));
  const [base, extension] = [name.replace(/\.[^.]+$/, ''), name.split('.').at(-1)];
  let file = name;
  for (let i = 2; taken.has(`project:${file}`); i++) file = `${base} ${i}.${extension}`;
  const location = await e.platform.store(e.id, file, data);
  const bytes = await e.platform.open(e.id, location);
  let media: Media;
  try { media = { ...(await describeMedia(bytes, file, location)), kind: 'audio' }; } finally { bytes.close?.(); }
  const clip = { ...newClip(media), in: Math.min(lead, Math.max(0, media.duration - SECOND / 10)) };
  const item: Item = { id: newId(), type, start, duration: clip.out - clip.in, clip };
  e.edit((p) => ({ ...p, media: { ...p.media, [media.id]: media }, items: [...p.items, item] }));
  e.select({ type: 'item', id: item.id }, e.panel);
}
export const addVoice = guard((e, data: Blob, start: Micros, lead: Micros) => addOwnSound(e, `旁白.${data.type.includes('mp4') ? 'm4a' : 'webm'}`, data, 'voice', start, lead));
export const addSound = guard(async (e, s: SoundAsset) => addOwnSound(e, `${s.name}.${s.url.split('.').at(-1)!.split('?')[0]}`, await (await fetch(s.url)).blob(), 'music', now(e)));

async function importFile(e: Editor, kind: 'font' | 'lut'): Promise<{ name: string; location: string; data: ArrayBuffer } | undefined> {
  const [file] = await e.platform.pick(kind, false);
  if (!file) return undefined;
  const bytes = await e.platform.open(e.id, file.location);
  try {
    const blob = await readAll(bytes);
    return { name: file.name.replace(/\.[^.]+$/, ''), location: await e.platform.store(e.id, `${newId().slice(0, 8)}-${file.name}`, blob), data: await blob.arrayBuffer() };
  } finally { bytes.close?.(); }
}
export async function importFont(e: Editor): Promise<string | undefined> {
  try {
    const f = await importFile(e, 'font');
    if (!f) return undefined;
    const family = `own-${newId()}`;
    await addFont(family, f.data);
    e.edit((p) => ({ ...p, fonts: [...(p.fonts ?? []), { family, name: f.name, location: f.location }] }));
    return family;
  } catch (x) { e.fail(x); return undefined; }
}
export const importLut = guard(async (e) => {
  const f = await importFile(e, 'lut');
  if (!f) return;
  const id = `own-${newId()}`;
  FILTERS[id] = { name: f.name, apply: parseCube(new TextDecoder().decode(f.data)) };
  e.edit((p) => ({ ...p, luts: [...(p.luts ?? []), { id, name: f.name, location: f.location }] }));
  if (e.clip) e.editClip({ filter: { id, strength: 1 } });
});
/** 開啟專案時把自己匯入的字型和濾鏡載回來。 */
export async function loadOwnAssets(e: Editor): Promise<void> {
  const read = async (location: string) => { const b = await e.platform.open(e.id, location); try { return await (await readAll(b)).arrayBuffer(); } finally { b.close?.(); } };
  await Promise.all([
    ...(e.project.fonts ?? []).map(async (f) => addFont(f.family, await read(f.location))),
    ...(e.project.luts ?? []).map(async (l) => { FILTERS[l.id] = { name: l.name, apply: parseCube(new TextDecoder().decode(await read(l.location))) }; }),
  ].map((job) => job.catch(e.fail)));
  e.player?.refresh();
}

/** 目前那一組的字幕。 */
export const captions = (e: Editor, group = e.group.id): CaptionItem[] => captionsIn(e.project, group);
export function addCaption(e: Editor): string {
  const list = captions(e);
  const at = now(e);
  const inside = list.find((c) => at >= c.start && at < c.start + c.duration);
  const start = inside ? inside.start + inside.duration : at;
  const next = list.find((c) => c.start > start);
  const duration = Math.min(2 * SECOND, next ? next.start - start : Infinity);
  if (duration < SECOND / 5) { e.say('這裡已經有字幕了，換個位置再加'); return ''; }
  const item: CaptionItem = { id: newId(), type: 'caption', track: e.group.id, text: '', start, duration };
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
/** 還沒決定的校對建議。那一句之後自己改過，建議就不算數。 */
export const pendingAdvice = (e: Editor, group = e.group.id): (CaptionItem & { advice: Advice })[] =>
  captions(e, group).filter((c): c is CaptionItem & { advice: Advice } => !!c.advice && c.advice.from === c.text);
/** 放進新的建議，濾掉以前看過沒採用的。回傳有幾句。 */
export function addAdvice(e: Editor, found: Map<string, Advice>, group = e.group.id): number {
  const mine = new Set(captions(e, group).map((c) => c.id));
  const kept = new Map(captions(e, group).flatMap((c): [string, Advice][] => {
    const a = found.get(c.id);
    const options = a?.options.filter((o) => !c.declined?.includes(o)) ?? [];
    return a && options.length ? [[c.id, { ...a, options }]] : [];
  }));
  e.setPicks({});
  if (kept.size || pendingAdvice(e, group).length) e.edit((p) => ({ ...p, items: p.items.map((i) => (i.type === 'caption' && mine.has(i.id) ? { ...i, advice: kept.get(i.id) } : i)) }));
  return kept.size;
}
/** 把字幕文字送給 Claude 找問題，結果放進建議清單，不直接改字幕。在背景跑，可以繼續剪。 */
export const proofreadCaptions = (e: Editor, words: string) => e.work('正在校對字幕', async (progress, signal) => {
  // 校對途中可能切去看另一組，建議要放回開始時的那一組。
  const group = e.group.id;
  const list = captions(e).filter((c) => c.text.trim());
  const cancelled = new Promise<never>((_, reject) => signal.addEventListener('abort', () => reject(new Error('已取消'))));
  const done = await Promise.race([cancelled, proofread(list.map((c) => c.text), words, readSettings().claudeModel, (r) => {
    signal.throwIfAborted();
    return e.platform.claude.ask(r);
  }, progress)]);
  if (done.error && !done.advice.size) throw done.error;
  const count = addAdvice(e, new Map([...done.advice].map(([i, a]): [string, Advice] => [list[i].id, a])), group);
  const missed = done.skipped ? `，有 ${done.skipped} 句沒校對到${done.error ? `：${done.error.message}` : ''}` : '';
  const looking = e.panel === 'captions' && e.group.id === group;
  e.say(count ? `有 ${count} 句的建議${missed}` : `沒有新的建議${missed}`, count && !looking ? { label: '看建議', run: () => { e.setGroup(group); e.showCaptions('proofread'); } } : undefined);
  if (!count && !done.skipped && looking) e.showCaptions('edit');
});
/** 採用選好的改法；沒選的保留原句，下次不再提。 */
export function applyAdvice(e: Editor) {
  const picks = e.picks;
  const waiting = new Set(pendingAdvice(e).map((c) => c.id));
  const changed = [...waiting].filter((id) => picks[id]).length;
  e.edit((p) => ({
    ...p, items: p.items.map((i) => {
      if (i.type !== 'caption' || !waiting.has(i.id)) return i;
      const { advice, ...rest } = i;
      const pick = picks[i.id];
      return pick ? { ...rest, text: pick, original: i.original ?? i.text } : { ...rest, declined: [...(i.declined ?? []), ...advice!.options] };
    }),
  }));
  e.setPicks({});
  e.showCaptions('edit');
  e.say(changed ? `改好了 ${changed} 句` : '都保留原句', { label: '復原', run: () => e.history.undo() });
}
type CaptionSet = NonNullable<Editor['incoming']>;
async function readSrt(e: Editor, file: Picked): Promise<CaptionSet> {
  const bytes = await e.platform.open(e.id, file.location);
  let raw: ArrayBuffer;
  try { raw = await (await readAll(bytes)).arrayBuffer(); } finally { bytes.close?.(); }
  let text: string;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(raw); } catch { text = new TextDecoder('big5').decode(raw); }
  return {
    name: file.name.replace(/\.srt$/i, ''),
    captions: parseSrt(text).map((c): CaptionItem => ({ id: newId(), type: 'caption', text: c.text, start: c.start, duration: c.end - c.start })),
  };
}
const emptyGroups = (e: Editor) => captionTracks(e.project).filter((t) => !captions(e, t.id).length);
/** 還放得下幾組字幕，空的組也算。 */
export const captionRoom = (e: Editor): number => MAX_CAPTION_TRACKS - captionTracks(e.project).length + emptyGroups(e).length;
/** 有字幕的組。 */
export const filledGroups = (e: Editor) => captionTracks(e.project).filter((t) => captions(e, t.id).length);

/** 每一份各成一組，先用空的組；都疊在預設位置，由使用者自己拉開。 */
export function addCaptionSets(e: Editor, sets: CaptionSet[]): void {
  const empty = emptyGroups(e).map((t) => t.id);
  let first: string | undefined;
  e.edit((p) => sets.reduce((q, set) => {
    const reuse = empty.shift();
    const track = newCaptionTrack(set.name || freshName(q), captionTracks(q)[0]);
    const id = reuse ?? track.id;
    first ??= id;
    const next = reuse ? (set.name ? editCaptionTrack(q, reuse, { name: set.name }) : q) : addCaptionTrack(q, track);
    return replaceCaptions(next, id, set.captions);
  }, p));
  if (first) e.setGroup(first);
}
export function swapCaptions(e: Editor, group: string, list: CaptionItem[]): void {
  const old = captions(e, group).length;
  const { name } = captionTracks(e.project).find((t) => t.id === group)!;
  e.edit((p) => replaceCaptions(p, group, list));
  e.setGroup(group);
  e.say(`「${name}」換成新的 ${list.length} 句，原本有 ${old} 句`, { label: '復原', run: () => e.history.undo() });
}
export const importSrt = guard(async (e, picked?: Picked[]) => {
  const files = picked ?? await e.platform.pick('subtitle', true);
  if (!files.length) return;
  const sets = await Promise.all(files.map((f) => readSrt(e, f)));
  const blank = files.find((_, i) => !sets[i].captions.length);
  if (blank) { e.say(`「${blank.name}」裡沒有讀到字幕`); return; }
  // 只放一個、又已經有字幕時，不知道是要換掉還是多一組，要問。
  if (sets.length === 1 && filledGroups(e).length) { e.incoming = sets[0]; e.openDialog('captionTarget'); return; }
  const room = captionRoom(e);
  if (sets.length > room) { e.say(room ? `字幕最多 ${MAX_CAPTION_TRACKS} 組，現在還能再加 ${room} 組` : `字幕已經有 ${MAX_CAPTION_TRACKS} 組了，請一次放一個檔案，選要換掉哪一組`); return; }
  addCaptionSets(e, sets);
  e.showCaptions('edit');
  e.say(sets.length > 1 ? `加了 ${sets.length} 組字幕，先疊在同一個位置，在畫面上拖開就好` : `匯入了 ${sets[0].captions.length} 句字幕`);
});
export function addGroup(e: Editor): void {
  const track = newCaptionTrack(freshName(e.project), e.group);
  e.edit((p) => addCaptionTrack(p, track));
  e.setGroup(track.id);
  e.showCaptions('edit');
}
/** 至少留一組；只剩一組時只清掉裡面的字幕。 */
export function deleteGroup(e: Editor): void {
  const { id, name } = e.group;
  const only = captionTracks(e.project).length === 1;
  e.edit((p) => (only ? replaceCaptions(p, id, []) : removeCaptionTrack(p, id)));
  e.say(`刪掉了「${name}」`, { label: '復原', run: () => { e.history.undo(); e.setGroup(id); } });
}
/** 拖進來的檔案：字幕檔當字幕，其他當影片、照片或聲音。 */
export async function dropFiles(e: Editor, files: Picked[]): Promise<void> {
  const subtitle = (f: Picked) => /\.srt$/i.test(f.name);
  const media = files.filter((f) => !subtitle(f));
  const subtitles = files.filter(subtitle);
  if (media.length) await addClips(e, media);
  if (subtitles.length) await importSrt(e, subtitles);
}
export const exportSrt = guard(async (e) => {
  const saved = await e.platform.saveText(`${e.project.name}${captionTracks(e.project).length > 1 ? ` ${e.group.name}` : ''}.srt`, formatSrt(captions(e).filter((c) => c.text.trim()).map((c) => ({ start: c.start, end: c.start + c.duration, text: c.text }))));
  if (saved) e.say('字幕檔存好了', saved.reveal && { label: '打開位置', run: saved.reveal });
});

export function split(e: Editor) {
  const at = now(e);
  if (e.selection?.type === 'sound') {
    // 只切聲音，畫面不動，所以要先獨立出來。
    const sound = linkedSound(e.project, e.selection.id);
    const local = sound ? at - sound.start : 0;
    if (!sound || local < SECOND / 10 || sound.duration - local < SECOND / 10) { e.say('把播放線移到它中間再分割'); return; }
    const [left, right] = cutItem(soundItem(sound, newId()), local);
    e.edit((p) => { const q = muteClip(p, sound.clip.id); return { ...q, items: [...q.items, left, right] }; });
    e.select({ type: 'item', id: right.id });
    return;
  }
  const item = e.item;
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
  const [left, right] = cutItem(item, local);
  e.edit((p) => ({ ...p, items: p.items.flatMap((i) => (i.id === item.id ? [left, right] : [i])) }));
  e.select({ type: 'item', id: right.id });
}
export const trimLeft = (e: Editor) => { const s = slotAt(layout(e.project.clips), now(e)); e.edit((p) => deleteLeft(p, now(e))); if (s) e.player?.seek(s.start); };
export const trimRight = (e: Editor) => e.edit((p) => deleteRight(p, now(e)));
export const toStart = (e: Editor) => e.player?.seek(0);
export const toEnd = (e: Editor) => { e.player?.pause(); e.player?.seek(totalDuration(e.project)); };
/** 其他片段都照選的這一段擺；這一段會動的話，用播放線那一刻的樣子。 */
export function frameAll(e: Editor) {
  const { slot } = e;
  if (!slot) return;
  const moving = e.project.clips.filter((c) => c.id !== slot.clip.id && c.keyframes.length).length;
  e.edit((p) => matchFraming(p, slot.clip.id, Math.max(0, Math.min(slot.end, now(e)) - slot.start)));
  e.say(`每個片段都照這一段擺好了${moving ? `，有 ${moving} 段的關鍵影格清掉了` : ''}`, { label: '復原', run: () => e.history.undo() });
}
export const freeze = (e: Editor) => e.edit((p) => freezeAt(p, now(e)));

export function duplicate(e: Editor) {
  const s = e.selection;
  if (s?.type === 'clip') { e.edit((p) => duplicateClip(p, s.id)); return; }
  const sound = s?.type === 'sound' ? linkedSound(e.project, s.id) : undefined;
  const item = sound ? soundItem(sound, newId()) : e.item;
  if (!item) return;
  const copy = { ...item, id: newId(), start: item.start + item.duration } as Item;
  if ('clip' in copy) copy.clip = { ...copy.clip, id: newId() };
  add(e, copy);
}
/** 一次選好幾個時，一起往前或往後移；最前面的碰到開頭就停。 */
export const slideMarked = (e: Editor, delta: Micros) => e.edit((p) => {
  const earliest = Math.min(...p.items.filter((i) => e.marked.has(i.id)).map((i) => i.start));
  const by = Math.max(-earliest, Math.round(delta));
  return { ...p, items: p.items.map((i) => (e.marked.has(i.id) ? { ...i, start: i.start + by } : i)) };
}, 'slide');
export const markCaptions = (e: Editor) => {
  const all = captions(e);
  if (all.length) e.mark(all.map((c) => c.id)); else e.say('還沒有字幕');
};
export function remove(e: Editor) {
  if (e.marked.size) {
    const count = e.marked.size;
    e.edit((p) => ({ ...p, items: p.items.filter((i) => !e.marked.has(i.id)) }));
    e.say(`刪掉了 ${count} 個`, { label: '復原', run: () => e.history.undo() });
    return;
  }
  const s = e.selection;
  if (!s) return;
  if (s.type === 'sound') {
    e.edit((p) => muteClip(p, s.id));
    e.say('拿掉這段影片的聲音了，畫面還在', { label: '復原', run: () => e.history.undo() });
    return;
  }
  if (s.type === 'clip') e.edit((p) => removeClip(p, s.id));
  else if (s.type === 'item') e.edit((p) => ({ ...p, items: p.items.filter((i) => i.id !== s.id) }));
  else if (s.type === 'transition') { e.edit((p) => updateClip(p, s.id, { transition: undefined })); e.select(undefined); }
}

/** 遮罩算好後，之後改效果都不用重算；片段拉長超出範圍才要再算。 */
const covered = (c: Clip, done: { from: Micros; to: Micros } | undefined) => !!done && done.from <= (c.freezeAt ?? c.in) && done.to >= (c.freezeAt ?? c.out);
export const needsMatte = (e: Editor): boolean => !!e.clip && !covered(e.clip, e.clip.cutout);
export const needsFaces = (e: Editor): boolean => !!e.clip && !covered(e.clip, e.clip.beauty);
/** 要分析素材的哪一段：前後多留半秒，之後稍微拉長片段不用重算。 */
function span(e: Editor, clip: Clip) {
  const media = e.project.media[clip.mediaId];
  if (media.kind === 'image') return { media, from: 0, to: 600 * SECOND };
  return { media, from: Math.max(0, (clip.freezeAt ?? clip.in) - SECOND / 2), to: Math.min(media.duration, (clip.freezeAt ?? clip.out) + SECOND / 2) };
}
const withClip = (p: Project, change: (c: Clip) => Clip): Project => ({
  ...p, clips: p.clips.map(change), items: p.items.map((i) => ('clip' in i ? { ...i, clip: change(i.clip) } : i)),
});
const allClips = (p: Project) => [...p.clips, ...p.items.flatMap((i) => ('clip' in i ? [i.clip] : []))];
/**
 * 背景處理完成後套用結果。處理期間片段可能被切開，切出來的部分也要套用；
 * 片段已經刪掉的話就不留下任何改動。回傳有沒有套用到。
 */
function finishClip(e: Editor, clip: Clip, before: Set<string>, range: { from: Micros; to: Micros }, change: (c: Clip) => Partial<Clip>, added?: Media): boolean {
  const mine = (c: Clip) => c.id === clip.id || (!before.has(c.id) && c.mediaId === clip.mediaId && covered(c, range));
  if (!allClips(e.project).some(mine)) return false;
  e.edit((p) => withClip(added ? { ...p, media: { ...p.media, [added.id]: added } } : p, (c) => (mine(c) ? { ...c, ...change(c) } : c)));
  return true;
}
export function cutout(e: Editor): Promise<void> {
  const clip = e.clip!;
  const { media, from, to } = span(e, clip);
  const before = new Set(allClips(e.project).map((c) => c.id));
  return e.work('正在去背', async (progress, signal) => {
    const blob = await makeMatte(e.pool, media, from, to, progress, signal);
    signal.throwIfAborted();
    const location = await e.platform.store(e.id, `去背-${newId().slice(0, 8)}.${blob.type.includes('png') ? 'png' : 'mp4'}`, blob);
    const set = { location, from, to, mode: clip.cutout?.mode ?? 'remove', color: clip.cutout?.color ?? '#ffb185', edge: clip.cutout?.edge ?? 0 } as const;
    if (finishClip(e, clip, before, { from, to }, () => ({ cutout: set }))) e.say('去背完成');
  });
}
export const pickCutoutImage = guard(async (e) => {
  const clip = e.clip;
  const [media] = await describe(e, await e.platform.pick('image', false));
  if (!media || !clip?.cutout) return;
  const cutout = { ...clip.cutout, mode: 'image' as const, imageId: media.id };
  e.edit((p) => withClip({ ...p, media: { ...p.media, [media.id]: media } }, (c) => (c.id === clip.id ? { ...c, cutout } : c)));
});

/** 讓選到的文字、貼紙或畫中畫，跟著它現在蓋住的東西走。 */
export function followTarget(e: Editor): Promise<void> {
  const item = e.item;
  const at = Math.max(item?.start ?? 0, now(e));
  const slot = slotAt(layout(e.project.clips), at);
  if (!item || !slot || !('transform' in item || item.type === 'overlay')) return Promise.resolve();
  const { clip } = slot;
  const media = e.project.media[clip.mediaId];
  const size = canvasSize(e.project, 720);
  const k = Math.min(size.width / media.width, size.height / media.height);
  // 畫布座標和素材座標互換，把片段自己的縮放、旋轉、翻轉都算進去。
  const t = clip.transform;
  const [w, h, a] = [media.width * k * t.scale, media.height * k * t.scale, (t.rotation * Math.PI) / 180];
  const toMedia = (x: number, y: number) => {
    const [dx, dy] = [(x - t.x) * size.width, (y - t.y) * size.height];
    const [u, v] = [(dx * Math.cos(a) + dy * Math.sin(a)) / w, (-dx * Math.sin(a) + dy * Math.cos(a)) / h];
    return { x: (t.flip ? -u : u) + 0.5, y: v + 0.5 };
  };
  const toCanvas = (x: number, y: number) => {
    const [u, v] = [(t.flip ? 0.5 - x : x - 0.5) * w, (y - 0.5) * h];
    return { x: t.x + (u * Math.cos(a) - v * Math.sin(a)) / size.width, y: t.y + (u * Math.sin(a) + v * Math.cos(a)) / size.height };
  };
  const own = item.type === 'overlay' ? item.clip : item;
  const from = transformAt(own.transform, own.keyframes, at - item.start);
  const point = toMedia(from.x, from.y);
  if (point.x < 0 || point.x > 1 || point.y < 0 || point.y > 1) { e.say('先把它移到影片裡要跟著的東西上面'); return Promise.resolve(); }
  const end = Math.min(slot.end, item.start + item.duration);
  return e.work('正在追蹤', async (progress, signal) => {
    const path = await follow(e.pool, media, clip, point, at - slot.start, end - slot.start, progress, signal);
    if (path.length < 3) throw new Error('跟不上這個目標，換一個顏色或花紋明顯的地方試試');
    const keyframes = thin(path.map((p) => ({ time: p.time + slot.start - item.start, ...toCanvas(p.x, p.y) })), 0.006);
    e.editItem((i) => (i.type === 'overlay' ? { ...i, clip: { ...i.clip, keyframes } } : { ...i, keyframes }) as Item, undefined, item.id);
    const lost = at - slot.start + (end - at) - path.at(-1)!.time > SECOND / 2;
    e.say(lost ? '目標中途不見了，跟到最後看到的地方' : '追蹤完成');
  });
}
export function keepInFrame(e: Editor): Promise<void> {
  const clip = e.clip!;
  const { width, height } = canvasSize(e.project, 720);
  return e.work('正在找畫面裡的人', async (progress, signal) => {
    const found = await keepPerson(e.pool, e.project.media[clip.mediaId], clip, width / height, progress, signal);
    if (!found) throw new Error('這段影片裡沒有找到人');
    const change = { transform: { ...clip.transform, ...found.keyframes[0].values, scale: found.scale, rotation: 0 }, keyframes: found.keyframes.length > 1 ? found.keyframes : [] };
    const now = e.project.clips.find((c) => c.id === clip.id);
    if (!now) return;
    if (now.in !== clip.in || now.out !== clip.out || now.speed !== clip.speed || now.reverse !== clip.reverse) throw new Error('處理期間這段影片被改過，請再按一次「跟著人」');
    e.edit((p) => updateClip(p, clip.id, change));
    e.say('畫面會跟著人走了');
  });
}

export function beautify(e: Editor): Promise<void> {
  const clip = e.clip!;
  const { media, from, to } = span(e, clip);
  const before = new Set(allClips(e.project).map((c) => c.id));
  return e.work('正在找臉', async (progress, signal) => {
    const track = await findFaces(e.pool, media, from, to, progress, signal);
    if (!track.frames.some((f) => f.faces.length)) throw new Error('這段影片裡沒有找到臉');
    const location = await e.platform.store(e.id, `美顏-${newId().slice(0, 8)}.json`, new Blob([JSON.stringify(track)]));
    if (finishClip(e, clip, before, { from, to }, () => ({ beauty: { ...NATURAL, ...clip.beauty, location, from, to } }))) e.say('可以調整了');
  });
}

export function drawStrokes(pen: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D, strokes: Stroke[], width: number, height: number, dx = 0, dy = 0): void {
  pen.lineCap = pen.lineJoin = 'round';
  for (const s of strokes) {
    pen.strokeStyle = s.color;
    pen.lineWidth = s.width * Math.min(width, height);
    pen.beginPath();
    const at = (i: number) => [s.points[i].x * width - dx, s.points[i].y * height - dy] as const;
    pen.moveTo(...at(0));
    // 以每兩點的中點相接，線條才會圓順。只點一下時畫成一個點。
    for (let i = 1; i < s.points.length - 1; i++) { const [a, b] = [at(i), at(i + 1)]; pen.quadraticCurveTo(a[0], a[1], (a[0] + b[0]) / 2, (a[1] + b[1]) / 2); }
    pen.lineTo(...at(s.points.length - 1));
    pen.stroke();
  }
}
/** 塗鴉存成透明圖片，當成貼紙放在原本畫的位置。 */
export const finishDoodle = guard(async (e) => {
  const { strokes } = e.doodle;
  e.setDoodle({ strokes: [] });
  if (!strokes.length) { e.show(undefined); return; }
  const { width, height } = canvasSize(e.project, 1080);
  const pad = Math.max(...strokes.map((s) => s.width)) * Math.min(width, height);
  const [xs, ys] = [strokes.flatMap((s) => s.points.map((p) => p.x * width)), strokes.flatMap((s) => s.points.map((p) => p.y * height))];
  const [left, top] = [Math.floor(Math.min(...xs) - pad), Math.floor(Math.min(...ys) - pad)];
  const [w, h] = [Math.ceil(Math.max(...xs) + pad) - left, Math.ceil(Math.max(...ys) + pad) - top];
  const canvas = new OffscreenCanvas(w, h);
  drawStrokes(canvas.getContext('2d')!, strokes, width, height, left, top);
  const name = `塗鴉-${newId().slice(0, 8)}.png`;
  const blob = await canvas.convertToBlob({ type: 'image/png' });
  const location = await e.platform.store(e.id, name, blob);
  const media: Media = { id: newId(), kind: 'image', name, location, size: blob.size, duration: 0, width: w, height: h, hasAudio: false };
  const transform = { ...defaultTransform(), x: (left + w / 2) / width, y: (top + h / 2) / height, scale: Math.max(w, h) / (STICKER_SIZE * Math.min(width, height)) };
  const item: Item = { id: newId(), type: 'sticker', assetId: `media:${media.id}`, start: placeAt(e, 3 * SECOND), duration: 3 * SECOND, transform, keyframes: [] };
  e.edit((p) => ({ ...p, media: { ...p.media, [media.id]: media }, items: [...p.items, item] }));
  e.select({ type: 'item', id: item.id });
});
export const pickCover = guard(async (e) => {
  const [media] = await describe(e, await e.platform.pick('image', false));
  if (!media) return;
  e.edit((p) => ({ ...p, media: { ...p.media, [media.id]: media }, cover: { type: 'image', mediaId: media.id } }));
  e.say('封面換好了，回到「我的影片」就看得到');
});

/** 修復後存成新的素材，片段改用它；原本的影片不動，復原就會換回來。 */
export function restore(e: Editor): Promise<void> {
  const clip = e.clip!;
  const { media, from, to } = span(e, clip);
  const before = new Set(allClips(e.project).map((c) => c.id));
  return e.work('正在修復畫質', async (progress, signal) => {
    const blob = await enhance(e.pool, media, from, to, progress, signal);
    signal.throwIfAborted();
    const file = `修復-${newId().slice(0, 8)}.mp4`;
    const location = await e.platform.store(e.id, file, blob);
    const bytes = await e.platform.open(e.id, location);
    let made: Media;
    try { made = await describeMedia(bytes, `${media.name}（修復）`.replace(/(\.[^.（]+)（修復）$/, '（修復）$1'), location); } finally { bytes.close?.(); }
    const applied = finishClip(e, clip, before, { from, to }, (c) => {
      const by = c.freezeAt === undefined ? from : 0;
      return {
        mediaId: made.id, in: Math.max(0, c.in - by), out: c.freezeAt === undefined ? Math.min(made.duration, c.out - by) : c.out, freezeAt: c.freezeAt === undefined ? undefined : c.freezeAt - from,
        // 去背和找臉的結果是對應原本的時間，換了素材就對不上。
        cutout: undefined, beauty: undefined,
      };
    }, made);
    if (!applied) return;
    e.say(clip.cutout || clip.beauty ? '修復完成，去背和美顏要重新做一次' : '修復完成', { label: '換回原本的', run: () => e.history.undo() });
  });
}
