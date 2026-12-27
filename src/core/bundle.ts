import { PROJECT_FILE, saveProject } from './autosave';
import { Made, isOurs } from './made';
import { type Media, type Project, newId } from './model';
import { parseProject, serializeProject } from './project_file';
import { type RandomReader, ZipWriter, extract, readZip } from './zip';

interface Target { write(position: number, data: Uint8Array): Promise<void>; close(): Promise<void>; abort(): Promise<void> }
type Open = (location: string) => Promise<RandomReader & { close?(): void }>;

const text = (value: string): RandomReader => { const data = new TextEncoder().encode(value); return { size: data.length, read: async (a, b) => data.subarray(a, b) }; };
const clipsOf = (p: Project) => [...p.clips, ...p.items.flatMap((i) => ('clip' in i ? [i.clip] : []))];
const used = (p: Project) => {
  const ids = new Set([...p.clips.map((c) => c.mediaId), ...p.items.flatMap((i) => ('clip' in i ? [i.clip.mediaId] : i.type === 'sticker' && i.assetId.startsWith('media:') ? [i.assetId.slice(6)] : []))]);
  for (const c of clipsOf(p)) if (c.cutout?.imageId) ids.add(c.cutout.imageId);
  if (p.cover?.type === 'image') ids.add(p.cover.mediaId);
  return ids;
};
/** 專案檔裡所有寫了檔案位置的地方，去背和美顏的結果記在片段上。 */
const placesOf = (p: Project, media = Object.values(p.media)): string[] =>
  [...media, ...(p.fonts ?? []), ...(p.luts ?? []), ...clipsOf(p).flatMap((c) => [c.cutout, c.beauty])].flatMap((x) => (x ? [x.location] : []));
const own = (location: string) => (location.startsWith('project:') ? location.slice(8) : undefined);
/** 片段和項目實際用到的、放在專案資料夾裡的檔名。刪掉的東西素材紀錄還留著，所以不能只看 media。 */
export function usedFiles(p: Project): string[] {
  const keep = used(p);
  return [...new Set(placesOf(p, Object.values(p.media).filter((m) => keep.has(m.id))).flatMap((l) => own(l) ?? []))];
}
/** 進度最快 0.2 秒通知一次，做完那一次一定會通知。 */
const paced = (report: (ratio: number) => void) => {
  let [shown, last] = [-Infinity, -1];
  return (ratio: number) => {
    const now = performance.now();
    if (ratio === last || (now - shown < 200 && ratio < 1)) return;
    [shown, last] = [now, ratio];
    report(ratio);
  };
};

/** 拿掉打包時加的編號，免得每打包一次就多一段。 */
const bare = (name: string): string => name.replace(/^(\d{2,} )+/, '');
const fileOf = (location: string): string => bare(location.replace('project:', ''));
/** 換掉有的系統不能用在檔名裡的字。 */
const safe = (name: string): string => name.replace(/[/\\:*?"<>|]/g, ' ');
/** 打包時用素材的名稱；App 產生的用原本的檔名，匯入時才認得出來。 */
const nameOf = (m: Media): string => (isOurs(own(m.location) ?? '') ? fileOf(m.location) : m.name);

/** 專案檔加上用到的素材包成一個檔案，可以搬到別台裝置繼續編輯。 */
export async function exportBundle(p: Project, open: Open, target: Target, onProgress: (ratio: number) => void = () => {}): Promise<void> {
  const zip = new ZipWriter((at, data) => target.write(at, data));
  const keep = used(p);
  const media = Object.values(p.media).filter((m) => keep.has(m.id));
  const total = Math.max(1, media.reduce((n, m) => n + m.size, 0));
  const show = paced(onProgress);
  let done = 0;
  try {
    const files = new Map<string, string>();
    const add = async (location: string, name: string) => {
      if (!files.has(location)) {
        const label = `${String(files.size + 1).padStart(2, '0')} ${safe(name)}`;
        const source = await open(location).catch(() => { throw new Error(`找不到「${name}」，請先重新指定位置`); });
        try { await zip.add(label, source, (n) => { done += n; show(Math.min(1, done / total)); }); } finally { source.close?.(); }
        files.set(location, label);
      }
      return `project:${files.get(location)}`;
    };
    const out: Project = { ...p, media: {} };
    for (const m of media) out.media[m.id] = { ...m, location: await add(m.location, nameOf(m)) };
    if (p.fonts) out.fonts = await Promise.all(p.fonts.map(async (f) => ({ ...f })));
    for (const f of out.fonts ?? []) f.location = await add(f.location, fileOf(f.location));
    if (p.luts) { out.luts = p.luts.map((l) => ({ ...l })); for (const l of out.luts) l.location = await add(l.location, fileOf(l.location)); }
    const moved = new Map<string, string>();
    for (const c of clipsOf(p)) if (c.beauty) moved.set(c.beauty.location, await add(c.beauty.location, fileOf(c.beauty.location)));
    for (const c of clipsOf(p)) if (c.cutout) moved.set(c.cutout.location, await add(c.cutout.location, fileOf(c.cutout.location)));
    const swap = <T extends (typeof p.clips)[number]>(c: T): T => ({
      ...c, ...(c.cutout && { cutout: { ...c.cutout, location: moved.get(c.cutout.location)! } }), ...(c.beauty && { beauty: { ...c.beauty, location: moved.get(c.beauty.location)! } }),
    });
    out.clips = p.clips.map(swap);
    out.items = p.items.map((i) => ('clip' in i ? { ...i, clip: swap(i.clip) } : i));
    await zip.add(PROJECT_FILE, text(serializeProject(out)));
    await zip.finish();
    await target.close();
  } catch (e) { await target.abort().catch(() => {}); throw e; }
}

interface Destination {
  stage(): Promise<string>;
  finish(staged: string, name: string): Promise<string>;
  remove(id: string): Promise<void>;
  place(id: string, name: string): Promise<Target>;
  folder(id: string): Parameters<typeof saveProject>[0];
}
/** 匯出時素材一律叫「編號 名稱」。 */
const LABEL = /^\d{2,} [^/\\]+$/;
/** Mac 和 Windows 不分大小寫，Windows 還會換掉不能用的字、忽略結尾的句點和空白，這樣算同一個檔名。 */
const plain = (name: string) => name.normalize('NFC').toLowerCase().replace(/[:*?"<>|]/g, '_').replace(/[. ]+$/, '');
const LARGEST_PROJECT = 64 << 20;

/** 內容全部檢查過才建立資料夾；先放在還沒完成的資料夾，都寫好了才換成正式的名稱。 */
export async function importBundle(source: RandomReader, to: Destination, onProgress: (ratio: number) => void = () => {}): Promise<string> {
  const entries = await readZip(source);
  const main = entries.find((e) => e.name === PROJECT_FILE);
  if (!main) throw new Error('這不是羽瑜影音的備份檔');
  const files = entries.filter((e) => e !== main);
  if (files.some((e) => !LABEL.test(e.name)) || new Set(files.map((e) => plain(e.name))).size !== files.length) throw new Error('備份檔裡有不允許的檔名');
  const wrong = () => new Error('這個備份檔的內容不對，不能匯入');
  if (main.size > LARGEST_PROJECT) throw wrong();
  const project = parseProject(new TextDecoder().decode(await source.read(main.offset, main.offset + main.size)));
  // 正常的備份檔把用到的素材都包在裡面，指到別的地方的一律不收，也不收沒用到的檔案。
  const wanted = new Set(placesOf(project).map(own));
  const packed = new Set<string | undefined>(files.map((e) => e.name));
  if ([...wanted].some((name) => !packed.has(name)) || files.some((e) => !wanted.has(e.name))) throw wrong();
  const show = paced(onProgress);
  const id = await to.stage();
  try {
    let done = 0;
    for (const entry of files) {
      const target = await to.place(id, entry.name);
      try { await extract(source, entry, (at, d) => target.write(at, d), (n) => { done += n; show(done / source.size); }); await target.close(); } catch (e) { await target.abort().catch(() => {}); throw e; }
    }
    // App 產生的檔案之後不再用到的話，匯入的這一份就能清掉。
    // 使用者的素材，檔名就是素材的名稱；兩個不一樣的才是 App 產生的。不能只看檔名像不像。
    const made = Object.values(project.media).filter((m) => fileOf(m.location) !== bare(safe(m.name)));
    await (await Made.load(to.folder(id))).add(...placesOf(project, made).flatMap((l) => own(l) ?? []).filter(isOurs));
    await saveProject(to.folder(id), { ...project, id: newId() });
    return await to.finish(id, project.name);
  } catch (e) { await to.remove(id).catch(() => {}); throw e; }
}
