import { Archive, ArchiveRestore, CircleCheck, Copy, Film, MoreHorizontal, Pencil, Plus, Settings, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { loadProject, saveProject } from '../core/autosave';
import { exportBundle, importBundle } from '../core/bundle';
import { type Project, newProject } from '../core/model';
import { ProjectFileError, parseProject } from '../core/project_file';
import { totalDuration } from '../core/timeline';
import type { Platform, SavedFile, StoredProject } from '../platform/platform';
import { Dialog, Rename, clock } from './controls';
import { SettingsDialog } from './SettingsDialog';

/** 清單上的一筆。讀不出來的有 problem，還是可以刪除。 */
interface Entry { id: string; project?: Project; problem?: string; cover?: string; length: number }

/** 一筆一筆處理，一個壞掉的不影響其他的。 */
function entryOf({ id, text, cover, problem }: StoredProject): Entry {
  const base = { id, cover: cover && URL.createObjectURL(cover), length: 0 };
  if (text === undefined) return { ...base, problem: problem ?? '這個專案讀不出來' };
  try { const project = parseProject(text); return { ...base, project, length: totalDuration(project) }; }
  catch (e) { return { ...base, problem: e instanceof ProjectFileError && e.reason === 'newer' ? e.message : undefined }; }
}
const byTime = (a: Entry, b: Entry) => (b.project?.modifiedAt ?? '').localeCompare(a.project?.modifiedAt ?? '');

/** 備份、匯入和複製進行中的說明，關視窗前要先問。 */
let working: string | undefined;
export const workingAtHome = (): string | undefined => working;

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
  platform: Platform; onOpen(id: string, covered?: boolean): Promise<void>; error?: string; onError(message?: string): void;
}) {
  const [entries, setEntries] = useState<Entry[]>();
  const [menu, setMenu] = useState<string>();
  const [settings, setSettings] = useState(false);
  const [renaming, setRenaming] = useState<Entry>();
  const [removing, setRemoving] = useState<Entry>();
  /** ratio 沒有值代表不知道進度，只能說正在做。 */
  const [progress, setProgress] = useState<{ title: string; ratio?: number }>();
  const doing = async <T,>(title: string, unfinished: string, job: (show: (ratio: number) => void) => Promise<T>, known = true): Promise<T> => {
    working = unfinished;
    setProgress({ title, ratio: known ? 0 : undefined });
    try { return await job((ratio) => setProgress({ title, ratio })); } finally { working = undefined; setProgress(undefined); }
  };
  const [backedUp, setBackedUp] = useState<{ name: string; saved: SavedFile }>();
  const busy = useRef(false);
  const latest = useRef(0);
  const reading = useRef(false);

  /** 重讀清單。在背景讀，讀的時候其他按鈕照樣能用；讀到一半又要重讀時，只用最後一次的結果。 */
  const refresh = useCallback(async () => {
    const mine = ++latest.current;
    reading.current = true;
    const found = await platform.list().catch((e) => { if (mine === latest.current) onError((e as Error).message); });
    if (mine !== latest.current) return;
    reading.current = false;
    if (!found) return;
    const list = found.map(entryOf).sort(byTime);
    setEntries((old) => { old?.forEach((e) => e.cover && URL.revokeObjectURL(e.cover)); return list; });
  }, [platform, onError]);
  /** 一次只做一件事，連點兩下才不會做兩次。 */
  const run = async (job: () => Promise<unknown>) => {
    if (busy.current) return;
    busy.current = true;
    onError(undefined);
    platform.awake(true);
    try { await job(); } catch (e) { onError((e as Error).message); } finally { platform.awake(false); busy.current = false; }
  };
  useEffect(() => { onError(undefined); void refresh(); return () => { latest.current++; }; }, [refresh, onError]);

  /** 只換清單上的一筆，不用把全部專案重讀一次。剛好正在讀的話，讀到的可能是舊的，要再讀一次。 */
  const change = (next: (l: Entry[]) => Entry[]) => { setEntries((l) => l && next(l)); if (reading.current) void refresh(); };
  const put = (entry: Entry) => change((l) => [...l.filter((e) => e.id !== entry.id), entry].sort(byTime));
  /** 先放在還沒完成的資料夾，內容寫好才換成正式的名稱。 */
  const settle = async (staged: string, project: Project) => {
    try { await saveProject(platform.folder(staged), project); return await platform.finish(staged, project.name); }
    catch (e) { await platform.remove(staged).catch(() => {}); throw e; }
  };

  const create = () => run(async () => {
    const now = new Date();
    await onOpen(await settle(await platform.stage(), newProject(`${now.getMonth() + 1}月${now.getDate()}日的影片`)));
  });
  const backup = (e: Entry) => run(async () => {
    const { name } = e.project!;
    const target = await platform.saveBundle(`${name}.zip`);
    if (!target) return;
    await doing(`正在備份「${name}」`, '備份還沒做完', (show) => exportBundle(e.project!, (l) => platform.open(e.id, l), target.writer, show));
    setBackedUp({ name, saved: target.saved });
  });
  const restore = () => run(async () => {
    const [file] = await platform.pick('bundle', false);
    if (!file) return;
    const source = await platform.open('', file.location);
    try { await doing('正在匯入備份', '備份還沒匯入完', (show) => importBundle(source, platform, show)); } finally { source.close?.(); }
    void refresh();
  });
  const duplicate = (e: Entry) => run(async () => {
    await doing(`正在複製「${e.project!.name}」`, '影片還沒複製完', async () => {
      // 清單上的可能是舊的，以檔案裡的為準。
      const { project } = await loadProject(platform.folder(e.id));
      const copy: Project = { ...project, id: crypto.randomUUID(), name: `${project.name} 副本`, modifiedAt: new Date().toISOString() };
      const id = await settle(await platform.copy(e.id), copy);
      const cover = e.cover && URL.createObjectURL(await (await fetch(e.cover)).blob());
      put({ id, project: copy, cover, length: totalDuration(copy) });
    }, false);
  });
  const rename = (e: Entry, name: string) => run(async () => {
    const folder = platform.folder(e.id);
    const project = { ...(await loadProject(folder)).project, name };
    await saveProject(folder, project);
    setRenaming(undefined);
    put({ ...e, project });
  });
  const discard = (e: Entry) => run(async () => {
    await platform.remove(e.id);
    setRemoving(undefined);
    if (e.cover) URL.revokeObjectURL(e.cover);
    change((l) => l.filter((x) => x.id !== e.id));
  });

  return (
    <main className="home" onClick={() => setMenu(undefined)}>
      <header className="home-top drag"><div><p>羽瑜影音</p><h1>我的影片</h1></div><span className="row"><button className="icon" aria-label="匯入備份" data-tip="匯入備份：把備份檔加回我的影片" onClick={restore}><ArchiveRestore size={23} /></button><button className="icon" aria-label="設定" data-tip="設定：語音模型和 AI 校對金鑰" onClick={() => setSettings(true)}><Settings size={23} /></button></span></header>
      {progress && (
        <Dialog title={progress.title} onClose={() => {}}>
          <div className={progress.ratio === undefined ? 'progress unknown' : 'progress'} role="progressbar" aria-valuenow={progress.ratio === undefined ? undefined : Math.round(progress.ratio * 100)}><i style={{ width: `${(progress.ratio ?? 0.3) * 100}%` }} /></div>
          <p className="note big">{progress.ratio !== undefined && <><b>{Math.round(progress.ratio * 100)}%</b>　</>}做完之前請不要關掉</p>
        </Dialog>
      )}
      {backedUp && (
        <Dialog title="備份完成" onClose={() => setBackedUp(undefined)}>
          <p className="finished"><CircleCheck size={44} strokeWidth={1.6} /></p>
          <p>「{backedUp.name}」和用到的素材都存好了。要還原時，按右上角的「匯入備份」選這個檔案。</p>
          <p className="note path">{backedUp.saved.label}</p>
          {backedUp.saved.note && <p className="note">{backedUp.saved.note}</p>}
          <div className="row end">{backedUp.saved.reveal && <button className="button" onClick={backedUp.saved.reveal}>打開位置</button>}<button className="button primary" onClick={() => setBackedUp(undefined)}>完成</button></div>
        </Dialog>
      )}
      {settings && <SettingsDialog platform={platform} onClose={() => setSettings(false)} />}
      {error && <p className="notice" role="alert">{error}</p>}
      <div className="grid">
        <button className="new-card" onClick={create}><span className="plus"><Plus size={30} strokeWidth={2.4} /></span>新影片</button>
        {entries?.map((e) => (
          <article key={e.id} className="card">
            <button className="cover" onClick={() => run(() => onOpen(e.id, !!e.cover))} disabled={!!e.problem} aria-label={`開啟 ${e.project?.name ?? e.id}`}>
              {e.cover ? <img src={e.cover} alt="" /> : <Film size={34} strokeWidth={1.5} />}
              {e.project && <span className="length">{clock(e.length)}</span>}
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
      {renaming && <Rename name={renaming.project!.name} onClose={() => setRenaming(undefined)} onSave={(name) => void rename(renaming, name)} />}
      {removing && (
        <Dialog title={`刪除「${removing.project?.name ?? removing.id}」？`} onClose={() => setRemoving(undefined)}>
          <p>{platform.kind === 'desktop' ? '專案會移到垃圾桶，需要時還能放回來。' : '刪除後無法復原。'}你原本的影片和照片不會被動到。</p>
          <div className="row end">
            <button className="button" onClick={() => setRemoving(undefined)}>先不要</button>
            <button className="button danger" onClick={() => void discard(removing)}>刪除</button>
          </div>
        </Dialog>
      )}
    </main>
  );
}
