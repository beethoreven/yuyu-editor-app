import { BEAUTY } from './face';
import { CUTOUT_MODES, FORMAT, type Micros, type Project, SECOND, VERSION, captionSpot, defaultTextStyle, defaultTransform, newId } from './model';
import { captionBoxFromVersion2 } from './scene';
import { tracksFromVersion1 } from './tracks';

export class ProjectFileError extends Error {
  constructor(readonly reason: 'damaged' | 'newer', message: string) { super(message); }
}

type Raw = Record<string, any>;
/** upgrades[n] 把第 n 版升到第 n+1 版。格式每次變動就加一個，不改舊的。 */
const upgrades: Record<number, (raw: Raw) => Raw> = { 1: tracksFromVersion1, 2: captionBoxFromVersion2 };

/**
 * 檢查一個欄位，回傳可以用的值。沒寫、但有合理預設的補上預設；型別不對的就是壞掉的檔案。
 * 算不出來的數字存成 JSON 會變成 null，所以 null 和沒寫一樣看待。不認得的欄位原樣留著。
 */
type Check = (value: unknown, at: string) => unknown;
const damaged = (at: string): never => { throw new ProjectFileError('damaged', `專案檔的內容不對（${at}）`); };
const none = (v: unknown): v is undefined | null => v === undefined || v === null;
const maybe = (check: Check): Check => (v, at) => (none(v) ? undefined : check(v, at));
const or = (make: () => unknown, check: Check): Check => (v, at) => (none(v) ? make() : check(v, at));
const typed = (type: 'string' | 'boolean', fallback?: string | boolean): Check => (v, at) => (none(v) ? fallback ?? damaged(at) : typeof v === type ? v : damaged(at));
const text = (fallback?: string) => typed('string', fallback);
const flag = (fallback: boolean) => typed('boolean', fallback);
const number = (fallback?: number, ok: (n: number) => boolean = () => true): Check =>
  (v, at) => (none(v) ? fallback ?? damaged(at) : typeof v === 'number' && Number.isFinite(v) && ok(v) ? v : damaged(at));
/** 三年多，夠長了；再大的數字會讓畫時間軸的迴圈跑不完。 */
const time = (fallback?: Micros) => number(fallback, (n) => Math.abs(n) <= 1e14);
const one = (values: string[], fallback?: string): Check => (v, at) => (none(v) ? fallback ?? damaged(at) : values.includes(v as string) ? v : damaged(at));
/** 拿去查表的名稱：不能剛好是每個物件都有的內建名稱。 */
const key: Check = (v, at) => (typeof v === 'string' && !(v in {}) ? v : damaged(at));
const list = (check: Check): Check => (v, at) => {
  if (!Array.isArray(v)) return damaged(at);
  let out = v;
  v.forEach((x, i) => { const next = check(x, `${at}[${i}]`); if (next !== x) { if (out === v) out = [...v]; out[i] = next; } });
  return out;
};
const isObject = (v: unknown): v is Raw => typeof v === 'object' && v !== null && !Array.isArray(v);
const object = (fields: Record<string, Check>): Check => {
  const all = Object.entries(fields);
  return (v, at) => {
    if (!isObject(v)) return damaged(at);
    let out = v;
    for (const [name, check] of all) {
      const old = Object.hasOwn(v, name) ? v[name] : undefined;
      const next = check(old, at ? `${at}.${name}` : name);
      if (next !== old) { if (out === v) out = { ...v }; out[name] = next; }
    }
    return out;
  };
};
const each = (names: string[], check: Check) => Object.fromEntries(names.map((n) => [n, check]));

const motion = object({ id: key, duration: time(SECOND / 2) });
const transform = or(defaultTransform, object({ x: number(0.5), y: number(0.5), scale: number(1), rotation: number(0), opacity: number(1), flip: flag(false) }));
/** 切開之後範圍外的影格刻意留著，所以時間可以是負的。 */
const keyframes = or(() => [], list(object({ time: time(), values: or(() => ({}), object(each(['x', 'y', 'scale', 'rotation', 'opacity'], maybe(number())))) })));
const filter = maybe(object({ id: key, strength: number(1) }));
const style = object({
  font: text(defaultTextStyle().font), size: number(defaultTextStyle().size), color: text('#ffffff'), align: one(['left', 'center', 'right'], 'center'), letterSpacing: number(0), lineHeight: number(1.3),
  stroke: maybe(object({ color: text('#000000'), width: number(0) })), shadow: maybe(object({ color: text('#000000'), blur: number(0), x: number(0), y: number(0) })),
  background: maybe(object({ color: text('#000000'), radius: number(0), padding: maybe(number()) })),
});
const clip = object({
  id: key, mediaId: key, in: time(0), out: time(), speed: number(1, (n) => n >= 0.01 && n <= 1000), keepPitch: flag(true), reverse: flag(false), freezeAt: maybe(time()),
  volume: number(1), muted: flag(false), fadeIn: time(0), fadeOut: time(0), transform, keyframes, animateIn: maybe(motion), animateOut: maybe(motion), filter,
  adjust: or(() => ({}), object(each(['brightness', 'contrast', 'saturation', 'exposure', 'temperature', 'tint', 'sharpness', 'highlights', 'shadows', 'vignette'], maybe(number())))),
  cutout: maybe(object({ location: text(), from: time(0), to: time(), mode: one(Object.keys(CUTOUT_MODES), 'remove'), color: text('#000000'), imageId: maybe(key), edge: number(0) })),
  beauty: maybe(object({ location: text(), from: time(0), to: time(), ...each(Object.keys(BEAUTY), number(0)) })),
  transition: maybe(motion), before: maybe(object({ filter, transition: maybe(motion) })),
});
const placed = { id: key, start: time(0), duration: time(), track: maybe(key) };
const visual = { transform, keyframes, animateIn: maybe(motion), animateOut: maybe(motion), animateLoop: maybe(motion) };
const ITEMS: Record<string, Check> = {
  text: object({ ...placed, ...visual, text: text(''), style: or(defaultTextStyle, style) }),
  caption: object({
    ...placed, text: text(''), original: maybe(text()), advice: maybe(object({ from: text(), options: list(text()), reason: text('') })), declined: maybe(list(text())), style: maybe(style),
  }),
  sticker: object({ ...placed, ...visual, assetId: key }), effect: object({ ...placed, effectId: key, strength: number(1) }),
  overlay: object({ ...placed, clip, blend: or(() => 'normal', key) }), music: object({ ...placed, clip }), voice: object({ ...placed, clip }),
};
/** 依某個欄位的值決定要怎麼檢查。 */
const by = (field: string, kinds: Record<string, Check>): Check => (v, at) => (isObject(v) && Object.hasOwn(kinds, v[field]) ? kinds[v[field]](v, at) : damaged(at));
const plainTrack = object({ id: key });
const track = by('kind', {
  effect: plainTrack, overlay: plainTrack, sticker: plainTrack, text: plainTrack,
  caption: object({
    id: key, name: text('字幕'), style: or(defaultTextStyle, style), position: or(() => captionSpot().position, object({ x: number(0.5), y: number(0.5) })),
    anchor: one(['topleft', 'top', 'topright', 'left', 'center', 'right', 'bottomleft', 'bottom', 'bottomright'], 'center'), hidden: maybe(flag(false)), before: maybe(style),
  }),
});
const mediaEntry = object({
  id: key, kind: one(['video', 'image', 'audio']), name: text(''), location: text(), size: number(0), duration: time(0), width: number(0), height: number(0), hasAudio: flag(false),
});
/** 素材用 id 當名稱存放，兩邊要一致。 */
const media: Check = (v, at) => {
  if (!isObject(v)) return damaged(at);
  const all = Object.entries(v).map(([id, m]): [string, unknown] => {
    if (id in {}) damaged(at);
    const next = mediaEntry(isObject(m) && none(m.id) ? { ...m, id } : m, `${at}.${id}`);
    return (next as Raw).id === id ? [id, next] : damaged(`${at}.${id}`);
  });
  return all.every(([id, m]) => m === v[id]) ? v : Object.fromEntries(all);
};
const asset = (id: string) => maybe(list(object({ [id]: key, name: text(''), location: text() })));
const LONG_AGO = new Date(0).toISOString();
const whole = object({
  id: or(newId, text()), name: text('新影片'), createdAt: text(LONG_AGO), modifiedAt: text(LONG_AGO), originalSound: flag(true),
  canvas: or(() => ({ ratio: 'original', background: { type: 'color', color: '#000000' } }), object({
    ratio: one(['original', '1:1', '4:5', '4:3', '3:4', '16:9', '9:16'], 'original'),
    background: or(() => ({ type: 'color', color: '#000000' }), by('type', { color: object({ color: text('#000000') }), blur: object({ amount: number(0.5) }) })),
  })),
  media, clips: list(clip), items: list(by('type', ITEMS)), tracks: list(track), theme: maybe(text()), fonts: asset('family'), luts: asset('id'),
  cover: maybe(by('type', { frame: object({ time: time(0) }), image: object({ mediaId: key }) })),
});

export function parseProject(json: string, steps = upgrades, target: number = VERSION): Project {
  let raw: Raw;
  try { raw = JSON.parse(json); } catch { throw new ProjectFileError('damaged', '專案檔不完整，讀不出來'); }
  if (raw?.format !== FORMAT || !Number.isInteger(raw.version)) throw new ProjectFileError('damaged', '這不是羽瑜影音的專案檔');
  if (raw.version > target) throw new ProjectFileError('newer', '這個專案是用比較新的版本做的，請先更新 App');
  while (raw.version < target) {
    const step = steps[raw.version];
    if (!step) throw new ProjectFileError('damaged', `無法升級第 ${raw.version} 版的專案檔`);
    // 升級在檢查之前，碰到壞掉的內容可能會出錯。
    try { raw = { ...step(raw), version: raw.version + 1 }; } catch { damaged('升級舊版'); }
  }
  const project = whole(raw, '') as Project;
  if ([...project.clips, ...project.items.flatMap((i) => ('clip' in i ? [i.clip] : []))].some((c) => !Object.hasOwn(project.media, c.mediaId))) throw new ProjectFileError('damaged', '專案檔裡有片段找不到素材紀錄');
  return project;
}

/** 有縮排：專案檔要讓人打得開、看得懂。 */
export const serializeProject = (p: Project): string => JSON.stringify(p, null, 2) + '\n';
