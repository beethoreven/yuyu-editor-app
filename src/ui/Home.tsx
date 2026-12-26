import { Archive, ArchiveRestore, CircleCheck, Copy, Film, MoreHorizontal, Pencil, Plus, Settings, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { saveProject } from '../core/autosave';
import { exportBundle, importBundle } from '../core/bundle';
import { type Project, newProject } from '../core/model';
import { ProjectFileError, parseProject } from '../core/project_file';
import { totalDuration } from '../core/timeline';
import type { Platform, SavedFile } from '../platform/platform';
import { Dialog, Rename, clock } from './controls';
import { SettingsDialog } from './SettingsDialog';

interface Entry { id: string; project?: Project; problem?: string; cover?: string }

const when = (iso: string) => {
  const date = new Date(iso);
  const day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((day(new Date()) - day(date)) / 86400000);
  const time = date.toLocaleTimeString('zh-TW', { hour: 'numeric', minute: '2-digit' });
  if (days === 0) return `今天 ${time}`;
  if (days === 1) return `昨天 ${time}`;
  return date.toLocaleDateString('zh-TW', { year: date.getFullYear() === new Date().getFullYear() ? undefined : 'numeric', month: 'long', day: 'numeric' });
};

export function Home({ platform, onOpen, error, onError }: {
  platform: Platform; onOpen(id: string): Promise<void>; error?: string; onError(message?: string): void;
}) {
  const [entries, setEntries] = useState<Entry[]>();
  const [menu, setMenu] = useState<string>();
  const [settings, setSettings] = useState(false);
  const [renaming, setRenaming] = useState<Entry>();
  const [removing, setRemoving] = useState<Entry>();
  const [working, setWorking] = useState<{ title: string; ratio: number }>();
  const [backedUp, setBackedUp] = useState<{ name: string; saved: SavedFile }>();
  const busy = useRef(false);

  const refresh = useCallback(async () => {
    const list = (await platform.list()).map(({ id, text, cover }): Entry => {
      const url = cover && URL.createObjectURL(cover);
      try { return { id, project: parseProject(text), cover: url }; }
      catch (e) { return { id, cover: url, problem: e instanceof ProjectFileError && e.reason === 'newer' ? e.message : undefined }; }
    });
    list.sort((a, b) => (b.project?.modifiedAt ?? '').localeCompare(a.project?.modifiedAt ?? ''));
    setEntries((old) => { old?.forEach((e) => e.cover && URL.revokeObjectURL(e.cover)); return list; });
  }, [platform]);
  const run = async (job: () => Promise<unknown>) => {
    if (busy.current) return;
    busy.current = true;
    onError(undefined);
    platform.awake(true);
    try { await job(); } catch (e) { onError((e as Error).message); } finally { platform.awake(false); busy.current = false; }
  };
  useEffect(() => { void run(refresh); }, [refresh]);

  const create = () => run(async () => {
    const now = new Date();
    const name = `${now.getMonth() + 1}月${now.getDate()}日的影片`;
    const id = await platform.create(name);
    await saveProject(platform.folder(id), newProject(name));
    await onOpen(id);
  });
  const backup = (e: Entry) => run(async () => {
    const target = await platform.saveBundle(`${e.project!.name}.zip`);
    if (!target) return;
    setWorking({ title: `正在備份「${e.project!.name}」`, ratio: 0 });
    try { await exportBundle(e.project!, (l) => platform.open(e.id, l), target.writer, (ratio) => setWorking((w) => w && { ...w, ratio })); } finally { setWorking(undefined); }
    setBackedUp({ name: e.project!.name, saved: target.saved });
  });
  const restore = () => run(async () => {
    const [file] = await platform.pick('bundle', false);
    if (!file) return;
    const source = await platform.open('', file.location);
    setWorking({ title: '正在匯入備份', ratio: 0 });
    try { await importBundle(source, platform, (ratio) => setWorking((w) => w && { ...w, ratio })); } finally { source.close?.(); setWorking(undefined); }
    await refresh();
  });
  const duplicate = (e: Entry) => run(async () => {
    const name = `${e.project!.name} 副本`;
    const id = await platform.copy(e.id, name);
    await saveProject(platform.folder(id), { ...e.project!, id: crypto.randomUUID(), name, modifiedAt: new Date().toISOString() });
    await refresh();
  });

  return (
    <main className="home" onClick={() => setMenu(undefined)}>
      <header className="home-top drag"><div><p>羽瑜影音</p><h1>我的影片</h1></div><span className="row"><button className="icon" aria-label="匯入備份" data-tip="匯入備份：把備份檔加回我的影片" onClick={restore}><ArchiveRestore size={23} /></button><button className="icon" aria-label="設定" data-tip="設定：語音模型和 AI 校對金鑰" onClick={() => setSettings(true)}><Settings size={23} /></button></span></header>
      {working && <Dialog title={working.title} onClose={() => {}}><div className="progress" role="progressbar" aria-valuenow={Math.round(working.ratio * 100)}><i style={{ width: `${working.ratio * 100}%` }} /></div><p className="note big"><b>{Math.round(working.ratio * 100)}%</b>　做完之前請不要關掉</p></Dialog>}
      {backedUp && (
        <Dialog title="備份完成" onClose={() => setBackedUp(undefined)}>
          <p className="finished"><CircleCheck size={44} strokeWidth={1.6} /></p>
          <p>「{backedUp.name}」和用到的素材都存好了。要還原時，按右上角的「匯入備份」選這個檔案。</p>
          <p className="note path">{backedUp.saved.label}</p>
          <div className="row end">{backedUp.saved.reveal && <button className="button" onClick={backedUp.saved.reveal}>打開位置</button>}<button className="button primary" onClick={() => setBackedUp(undefined)}>完成</button></div>
        </Dialog>
      )}
      {settings && <SettingsDialog platform={platform} onClose={() => setSettings(false)} />}
      {error && <p className="notice" role="alert">{error}</p>}
      <div className="grid">
        <button className="new-card" onClick={create}><span className="plus"><Plus size={30} strokeWidth={2.4} /></span>新影片</button>
        {entries?.map((e) => (
          <article key={e.id} className="card">
            <button className="cover" onClick={() => run(() => onOpen(e.id))} disabled={!!e.problem} aria-label={`開啟 ${e.project?.name ?? e.id}`}>
              {e.cover ? <img src={e.cover} alt="" /> : <Film size={34} strokeWidth={1.5} />}
              {e.project && <span className="length">{clock(totalDuration(e.project))}</span>}
            </button>
            <div className="card-foot">
              <div><h2>{e.project?.name ?? e.id}</h2><p>{e.problem ?? (e.project ? when(e.project.modifiedAt) : '開啟時會試著修復')}</p></div>
              <button className="icon" aria-label="更多" data-tip="改名、複製、備份、刪除" onClick={(x) => { x.stopPropagation(); setMenu(menu === e.id ? undefined : e.id); }}><MoreHorizontal size={20} /></button>
              {menu === e.id && (
                <div className="menu" role="menu">
                  {e.project && <button onClick={() => setRenaming(e)}><Pencil size={17} />改名</button>}
                  {e.project && <button onClick={() => duplicate(e)}><Copy size={17} />複製一份</button>}
                  {e.project && <button onClick={() => backup(e)}><Archive size={17} />整包備份</button>}
                  <button className="danger" onClick={() => setRemoving(e)}><Trash2 size={17} />刪除</button>
                </div>
              )}
            </div>
          </article>
        ))}
      </div>
      {entries?.length === 0 && <p className="hint">按「新影片」，選幾段影片就能開始。</p>}
      {renaming && <Rename name={renaming.project!.name} onClose={() => setRenaming(undefined)} onSave={(name) => run(async () => {
        await saveProject(platform.folder(renaming.id), { ...renaming.project!, name });
        setRenaming(undefined);
        await refresh();
      })} />}
      {removing && (
        <Dialog title={`刪除「${removing.project?.name ?? removing.id}」？`} onClose={() => setRemoving(undefined)}>
          <p>{platform.kind === 'desktop' ? '專案會移到垃圾桶，需要時還能放回來。' : '刪除後無法復原。'}你原本的影片和照片不會被動到。</p>
          <div className="row end">
            <button className="button" onClick={() => setRemoving(undefined)}>先不要</button>
            <button className="button danger" onClick={() => run(async () => { await platform.remove(removing.id); setRemoving(undefined); await refresh(); })}>刪除</button>
          </div>
        </Dialog>
      )}
    </main>
  );
}
