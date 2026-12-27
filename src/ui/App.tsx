import { useEffect, useRef, useState } from 'react';
import { loadProject, saveProject } from '../core/autosave';
import type { Platform } from '../platform/platform';
import { Dialog } from './controls';
import { forgetOwnAssets } from './actions';
import { EditorScreen, saveCover } from './EditorScreen';
import { Tips } from './Tips';
import { Home, workingAtHome } from './Home';
import { downloadingModel } from './SpeechModels';
import { Editor } from './store';
import { tidy } from './tidy';

export function App({ platform }: { platform: Platform }) {
  const [editor, setEditor] = useState<Editor>();
  const [error, setError] = useState<string>();

  const open = async (id: string, covered = false) => {
    try {
      const { project, recovered } = await loadProject(platform.folder(id));
      // 接回來的內容馬上存好，下次打開才不會又說一次。
      if (recovered) await saveProject(platform.folder(id), project);
      const next = new Editor(id, project, platform, await tidy(platform, id, project));
      next.covered = covered;
      setEditor(next);
      if (recovered) next.say('上次沒有正常結束，已經幫你接回最後的內容');
    } catch (e) { setError((e as Error).message); }
  };
  const [asking, setAsking] = useState<'unsaved' | 'busy'>();
  const leaving = useRef(false);
  /** 回到列表。還在處理的工作先問過，錄到一半的旁白會存好；沒存成功就留在原地。 */
  const close = async (sure?: 'busy' | 'unsaved') => {
    const old = editor;
    if (!old || leaving.current) return;
    if (old.job && !sure) { setAsking('busy'); return; }
    leaving.current = true;
    setAsking(undefined);
    try {
      old.player?.pause();
      if (!(await old.finish()) && sure !== 'unsaved') { setAsking('unsaved'); return; }
      await saveCover(old).catch((e) => platform.log(`封面沒有更新：${(e as Error).message}`));
      setEditor(undefined);
      old.close();
      forgetOwnAssets(old);
    } finally { leaving.current = false; }
  };
  useEffect(() => {
    const flush = () => editor?.flush() ?? true;
    const finish = () => editor?.finish() ?? true;
    // 關視窗之前由外殼呼叫：先看有沒有還在做的事，確定要離開才停下來並存完。yuyuEditorFlush 只存檔。
    const unfinished = () => editor?.unfinished ?? workingAtHome() ?? (downloadingModel() ? '語音模型還在下載' : undefined);
    Object.assign(window, { yuyuEditorFlush: flush, yuyuEditorFinish: finish, yuyuEditorUnfinished: unfinished });
    const hidden = () => { if (document.hidden) void flush(); };
    document.addEventListener('visibilitychange', hidden);
    return () => document.removeEventListener('visibilitychange', hidden);
  }, [editor]);

  // Android 的返回鍵：先收對話框、面板、選取，再回到列表。回傳 false 代表已經在最外層。
  useEffect(() => {
    const back = () => {
      const dialog = document.querySelector('dialog[open]');
      if (dialog) { dialog.dispatchEvent(new Event('cancel', { cancelable: true })); return true; }
      if (!editor) return false;
      const full = document.querySelector<HTMLButtonElement>('.leave-full');
      if (full) full.click();
      else if (editor.marked.size) editor.mark([]);
      else if (editor.panel) editor.show(undefined);
      else if (editor.selection) editor.select(undefined);
      else document.querySelector<HTMLButtonElement>('.top .icon')?.click();
      return true;
    };
    Object.assign(window, { yuyuEditorBack: back });
  }, [editor]);

  return (
    <>
      <Tips />
      {editor ? <EditorScreen key={editor.id} editor={editor} onClose={() => void close()} /> : <Home platform={platform} onOpen={open} error={error} onError={setError} />}
      {editor && asking === 'busy' && (
        <Dialog title={`${editor.job?.title ?? '剛才的工作'}，還沒做完`} onClose={() => setAsking(undefined)}>
          <p>現在離開就會取消，下次要重新做。</p>
          <div className="row end"><button className="button danger" onClick={() => void close('busy')}>取消並離開</button><button className="button primary" onClick={() => setAsking(undefined)}>繼續做</button></div>
        </Dialog>
      )}
      {editor && asking === 'unsaved' && (
        <Dialog title="最後的改動還沒存好" onClose={() => setAsking(undefined)}>
          <p>可能是磁碟空間不夠，或專案所在的磁碟拔掉了。處理好之後按「再存一次」。</p>
          <div className="row end"><button className="button danger" onClick={() => void close('unsaved')}>不存了，直接離開</button><button className="button primary" onClick={() => void close()}>再存一次</button></div>
        </Dialog>
      )}
    </>
  );
}
