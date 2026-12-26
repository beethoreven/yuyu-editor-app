import { useEffect, useState } from 'react';
import { loadProject } from '../core/autosave';
import type { Platform } from '../platform/platform';
import { Dialog } from './controls';
import { EditorScreen } from './EditorScreen';
import { Tips } from './Tips';
import { Home } from './Home';
import { Editor } from './store';

export function App({ platform }: { platform: Platform }) {
  const [editor, setEditor] = useState<Editor>();
  const [error, setError] = useState<string>();

  const open = async (id: string) => {
    try {
      const { project, recovered } = await loadProject(platform.folder(id));
      const next = new Editor(id, project, platform);
      setEditor(next);
      if (recovered) next.say('上次沒有正常結束，已經幫你接回最後的內容');
    } catch (e) { setError((e as Error).message); }
  };
  const [unsaved, setUnsaved] = useState(false);
  const close = async (force = false) => {
    const old = editor!;
    if (!(await old.flush()) && !force) { setUnsaved(true); return; }
    setUnsaved(false);
    if (force) old.discard();
    setEditor(undefined);
    await old.close();
  };
  useEffect(() => {
    const flush = () => editor?.flush() ?? true;
    Object.assign(window, { yuyuEditorFlush: flush });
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
      {editor && unsaved && (
        <Dialog title="最後的改動還沒存好" onClose={() => setUnsaved(false)}>
          <p>可能是磁碟空間不夠，或專案所在的磁碟拔掉了。處理好之後按「再存一次」。</p>
          <div className="row end"><button className="button danger" onClick={() => void close(true)}>不存了，直接離開</button><button className="button primary" onClick={() => void close()}>再存一次</button></div>
        </Dialog>
      )}
    </>
  );
}
