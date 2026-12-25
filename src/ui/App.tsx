import { useEffect, useState } from 'react';
import { loadProject } from '../core/autosave';
import type { Platform } from '../platform/platform';
import { EditorScreen } from './EditorScreen';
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
  const close = async () => {
    const old = editor!;
    await old.flush();
    setEditor(undefined);
    await old.close();
  };
  useEffect(() => {
    const flush = () => editor?.flush();
    Object.assign(window, { yuyuEditorFlush: flush });
    const hidden = () => { if (document.hidden) void flush(); };
    document.addEventListener('visibilitychange', hidden);
    return () => document.removeEventListener('visibilitychange', hidden);
  }, [editor]);

  return editor
    ? <EditorScreen key={editor.id} editor={editor} onClose={() => void close()} />
    : <Home platform={platform} onOpen={open} error={error} onError={setError} />;
}
