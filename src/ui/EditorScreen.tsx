import { ChevronLeft, Maximize2, Pause, Play, Redo2, SkipBack, SkipForward, Undo2, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { SECOND } from '../core/model';
import { totalDuration } from '../core/timeline';
import * as act from './actions';
import { canPaste, copy, cutOut, paste } from './clipboard';
import { clock } from './controls';
import { ExportDialog } from './ExportDialog';
import { Panel } from './panels';
import { placingOf } from './placing';
import { Preview } from './Preview';
import { SettingsDialog } from './SettingsDialog';
import { CaptionTargetDialog, RecognizeDialog, SilenceDialog } from './SpeechDialogs';
import { type Editor, EditorContext, useEditor, usePlaying, useTime } from './store';
import { Timeline } from './Timeline';
import { Toolbar } from './Toolbar';

export function EditorScreen({ editor, onClose }: { editor: Editor; onClose(): void }) {
  return <EditorContext.Provider value={editor}><Screen onClose={onClose} /></EditorContext.Provider>;
}

function Screen({ onClose }: { onClose(): void }) {
  const e = useEditor();
  const [full, setFull] = useState(false);
  const [over, setOver] = useState(false);
  useShortcuts(e, full, () => setFull(false));
  useEffect(() => { void act.loadOwnAssets(e); }, [e]);

  const leave = async () => {
    e.player?.pause();
    await saveCover(e).catch(console.error);
    onClose();
  };
  const empty = !e.project.clips.length;
  return (
    <div
      className={`editor${full ? ' full' : ''}${e.panel ? ' with-panel' : ''}${over ? ' drop' : ''}`}
      onDragOver={(x) => { if (e.platform.dropped && x.dataTransfer.types.includes('Files')) { x.preventDefault(); setOver(true); } }}
      onDragLeave={(x) => { if (!x.currentTarget.contains(x.relatedTarget as Node)) setOver(false); }}
      onDrop={(x) => { x.preventDefault(); setOver(false); void e.platform.dropped?.([...x.dataTransfer.files]).then((f) => act.dropFiles(e, f)); }}
    >
      <header className="top drag">
        <button className="icon" aria-label="回到我的影片" onClick={() => void leave()}><ChevronLeft size={24} /></button>
        <h1>{e.project.name}</h1>
        <button className="button primary small" disabled={empty} onClick={() => e.openDialog('export')}>輸出</button>
      </header>
      <Preview full={full} />
      {full && <button className="icon leave-full" aria-label="離開全螢幕" onClick={() => setFull(false)}><X size={24} /></button>}
      <Transport onFull={() => setFull(true)} />
      <Timeline />
      <Toolbar />
      <Panel />
      {e.job && <div className="job" role="status"><i style={{ width: `${e.job.ratio * 100}%` }} /><span>{e.job.title}　{Math.round(e.job.ratio * 100)}%</span><button aria-label="取消處理" onClick={e.job.cancel}><X size={18} /></button></div>}
      {e.message && (
        <div className="toast" role="status">{e.message.text}{e.message.action && <button onClick={e.message.action.run}>{e.message.action.label}</button>}</div>
      )}
      {e.dialog === 'export' && <ExportDialog onClose={() => e.openDialog(undefined)} />}
      {e.dialog === 'recognize' && <RecognizeDialog onClose={() => e.openDialog(undefined)} />}
      {e.dialog === 'settings' && <SettingsDialog platform={e.platform} onClose={() => e.openDialog(undefined)} />}
      {e.dialog === 'captionTarget' && <CaptionTargetDialog onClose={() => e.openDialog(undefined)} />}
      {e.dialog === 'silence' && <SilenceDialog onClose={() => e.openDialog(undefined)} />}
    </div>
  );
}

function Transport({ onFull }: { onFull(): void }) {
  const e = useEditor();
  const time = useTime(SECOND / 10);
  const playing = usePlaying();
  const empty = !totalDuration(e.project);
  return (
    <div className="transport">
      <span className="time"><b>{clock(time, true)}</b> <span>/ {clock(totalDuration(e.project))}</span></span>
      <span className="transport-middle">
        <button className="icon" aria-label="跳到開頭" disabled={empty} onClick={() => act.toStart(e)}><SkipBack size={20} /></button>
        <button className="play" disabled={empty} aria-label={playing ? '暫停' : '播放'} onClick={() => (playing ? e.player?.pause() : void e.player?.play())}>
          {playing ? <Pause size={24} fill="currentColor" strokeWidth={0} /> : <Play size={24} fill="currentColor" strokeWidth={0} />}
        </button>
        <button className="icon" aria-label="跳到結尾" disabled={empty} onClick={() => act.toEnd(e)}><SkipForward size={20} /></button>
      </span>
      <span className="transport-right">
        <button className="icon" aria-label="復原" disabled={!e.history.canUndo} onClick={() => e.history.undo()}><Undo2 size={21} /></button>
        <button className="icon" aria-label="重做" disabled={!e.history.canRedo} onClick={() => e.history.redo()}><Redo2 size={21} /></button>
        <button className="icon" aria-label="全螢幕預覽" disabled={empty} onClick={onFull}><Maximize2 size={19} /></button>
      </span>
    </div>
  );
}

function useShortcuts(e: Editor, full: boolean, leaveFull: () => void) {
  useEffect(() => {
    const down = (k: KeyboardEvent) => {
      const typing = (k.target as HTMLElement).matches('input:not([type=range]), textarea') || document.querySelector('dialog[open]');
      if (typing) return;
      const command = k.metaKey || k.ctrlKey;
      const frame = SECOND / 30;
      const jump = (t: number) => { e.player?.pause(); e.player?.seek((e.player?.time ?? 0) + t); };
      const at = e.panel === 'position' ? placingOf(e, e.player?.time ?? 0) : undefined;
      const by = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[k.key];
      if (at && by && !command) {
        k.preventDefault();
        const step = k.shiftKey ? 10 : 1;
        at.set({ x: at.x + by[0] * step, y: at.y + by[1] * step });
        e.settle();
        return;
      }
      const actions: Record<string, () => void> = command
        ? { z: () => (k.shiftKey ? e.history.redo() : e.history.undo()), d: () => act.duplicate(e), c: () => void copy(e), x: () => cutOut(e), ...(canPaste() && { v: () => void paste(e) }), a: () => act.markCaptions(e) }
        : {
          ' ': () => (e.player?.isPlaying ? e.player.pause() : void e.player?.play()),
          s: () => act.split(e), q: () => act.trimLeft(e), w: () => act.trimRight(e),
          backspace: () => act.remove(e), delete: () => act.remove(e),
          arrowleft: () => jump(k.shiftKey ? -SECOND : -frame), arrowright: () => jump(k.shiftKey ? SECOND : frame),
          home: () => act.toStart(e), end: () => act.toEnd(e),
          escape: () => (full ? leaveFull() : e.marked.size ? e.mark([]) : e.panel ? e.show(undefined) : e.select(undefined)),
        };
      const action = actions[k.key.toLowerCase()];
      if (action) { k.preventDefault(); action(); }
    };
    window.addEventListener('keydown', down);
    return () => window.removeEventListener('keydown', down);
  }, [e, full, leaveFull]);
}

async function saveCover(e: Editor) {
  const { cover } = e.project;
  if (cover?.type === 'image') {
    const image = await e.pool.image(e.project.media[cover.mediaId]);
    const k = Math.min(1, 480 / Math.max(image.width, image.height));
    const small = new OffscreenCanvas(Math.round(image.width * k), Math.round(image.height * k));
    small.getContext('2d')!.drawImage(image, 0, 0, small.width, small.height);
    await e.platform.store(e.id, 'cover.jpg', await small.convertToBlob({ type: 'image/jpeg', quality: 0.82 }));
    return;
  }
  const canvas = e.player?.stage.renderer.canvas;
  if (!canvas || !e.project.clips.length) return;
  await e.player!.stage.render(e.project, e.project.cover?.type === 'frame' ? e.project.cover.time : Math.min(SECOND, totalDuration(e.project) / 2));
  const scale = 480 / Math.max(canvas.width, canvas.height);
  const small = new OffscreenCanvas(Math.round(canvas.width * scale), Math.round(canvas.height * scale));
  small.getContext('2d')!.drawImage(canvas, 0, 0, small.width, small.height);
  await e.platform.store(e.id, 'cover.jpg', await small.convertToBlob({ type: 'image/jpeg', quality: 0.82 }));
}
