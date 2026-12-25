import { PROJECT_FILE, saveProject } from './autosave';
import { type Project, newId } from './model';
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

/** 專案檔加上用到的素材包成一個檔案，可以搬到別台裝置繼續編輯。 */
export async function exportBundle(p: Project, open: Open, target: Target, onProgress: (ratio: number) => void = () => {}): Promise<void> {
  const zip = new ZipWriter((at, data) => target.write(at, data));
  const keep = used(p);
  const media = Object.values(p.media).filter((m) => keep.has(m.id));
  const total = media.reduce((n, m) => n + m.size, 1);
  let done = 0;
  try {
    const files = new Map<string, string>();
    const add = async (location: string, name: string) => {
      if (!files.has(location)) {
        const label = `${String(files.size + 1).padStart(2, '0')} ${name.replace(/[/\\:*?"<>|]/g, ' ')}`;
        const source = await open(location).catch(() => { throw new Error(`找不到「${name}」，請先重新指定位置`); });
        try { await zip.add(label, source, (n) => { done += n; onProgress(Math.min(1, done / total)); }); } finally { source.close?.(); }
        files.set(location, label);
      }
      return `project:${files.get(location)}`;
    };
    const out: Project = { ...p, media: {} };
    for (const m of media) out.media[m.id] = { ...m, location: await add(m.location, m.name) };
    if (p.fonts) out.fonts = await Promise.all(p.fonts.map(async (f) => ({ ...f })));
    for (const f of out.fonts ?? []) f.location = await add(f.location, f.location.replace('project:', ''));
    if (p.luts) { out.luts = p.luts.map((l) => ({ ...l })); for (const l of out.luts) l.location = await add(l.location, l.location.replace('project:', '')); }
    const moved = new Map<string, string>();
    for (const c of clipsOf(p)) if (c.beauty) moved.set(c.beauty.location, await add(c.beauty.location, c.beauty.location.replace('project:', '')));
    for (const c of clipsOf(p)) if (c.cutout) moved.set(c.cutout.location, await add(c.cutout.location, c.cutout.location.replace('project:', '')));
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

interface Destination { create(name: string): Promise<string>; remove(id: string): Promise<void>; place(id: string, name: string): Promise<Target>; folder(id: string): Parameters<typeof saveProject>[0] }

export async function importBundle(source: RandomReader, to: Destination, onProgress: (ratio: number) => void = () => {}): Promise<string> {
  const entries = await readZip(source);
  const main = entries.find((e) => e.name === PROJECT_FILE);
  if (!main) throw new Error('這不是羽瑜影音的備份檔');
  const project = parseProject(new TextDecoder().decode(await source.read(main.offset, main.offset + main.size)));
  const files = entries.filter((e) => e !== main);
  if (files.some((e) => /[/\\]|^\.\.?$/.test(e.name))) throw new Error('備份檔裡有不允許的檔名');
  const id = await to.create(project.name);
  try {
    let done = 0;
    for (const entry of files) {
      const target = await to.place(id, entry.name);
      try { await extract(source, entry, (at, d) => target.write(at, d), (n) => { done += n; onProgress(done / source.size); }); await target.close(); } catch (e) { await target.abort().catch(() => {}); throw e; }
    }
    await saveProject(to.folder(id), { ...project, id: newId() });
    return id;
  } catch (e) { await to.remove(id).catch(() => {}); throw e; }
}
