import { CircleCheck } from 'lucide-react';
import { useState } from 'react';
import { SECOND } from '../core/model';
import { canvasSize } from '../core/scene';
import { totalDuration } from '../core/timeline';
import { type ExportSettings, bitrateFor } from '../engine/exporter';
import type { SavedFile } from '../platform/platform';
import { Chips, Dialog } from './controls';
import { useSignal } from './signal';
import { useEditor } from './store';
import { Cancelled, exportTo } from './tasks';

export function ExportDialog({ onClose }: { onClose(): void }) {
  const e = useEditor();
  const task = useSignal(e.task);
  const [settings, setSettings] = useState<ExportSettings>({ quality: 1080, fps: 30 });
  const [error, setError] = useState<string>();
  const [saved, setSaved] = useState<SavedFile>();
  const seconds = totalDuration(e.project) / SECOND;
  const size = canvasSize(e.project, settings.quality);
  const megabytes = ((bitrateFor(settings) + 192000) * seconds) / 8e6;

  const start = async () => {
    setError(undefined);
    try { setSaved(await exportTo(e, settings)); } catch (x) {
      if (x instanceof Cancelled) { onClose(); return; }
      console.error(x);
      e.platform.log(`輸出失敗：${(x as Error).message}`);
      setError((x as Error).message);
    }
  };
  return (
    <Dialog title={saved ? '影片做好了' : task ? '正在輸出' : '輸出影片'} onClose={() => { if (!task) onClose(); }}>
      {task ? (
        <>
          <div className="progress" role="progressbar" aria-valuenow={Math.round(task.ratio * 100)}><i style={{ width: `${task.ratio * 100}%` }} /></div>
          <p className="note big"><b>{Math.round(task.ratio * 100)}%</b>{task.left !== undefined && `　大約還要 ${task.left < 60 ? `${Math.ceil(task.left)} 秒` : `${Math.ceil(task.left / 60)} 分鐘`}`}</p>
          {e.platform.kind === 'android' && <p className="note">做完之前請停在這個畫面，離開 App 可能會中斷。</p>}
          <div className="row end"><button className="button" onClick={task.cancel}>取消輸出</button></div>
        </>
      ) : saved ? (
        <>
          <p className="finished"><CircleCheck size={44} strokeWidth={1.6} /></p>
          <p className="note path">{saved.label}</p>
          {saved.note && <p className="note">{saved.note}</p>}
          <div className="row end">{saved.reveal && <button className="button" onClick={saved.reveal}>打開位置</button>}<button className="button primary" onClick={onClose}>完成</button></div>
        </>
      ) : (
        <>
          {error && <p className="notice" role="alert">{error}</p>}
          <div className="line"><span>畫質</span><Chips label="畫質" value={settings.quality} options={[{ value: 1080, name: '1080p 清晰' }, { value: 720, name: '720p 較小' }]} onChange={(quality) => setSettings({ ...settings, quality: quality as 720 | 1080 })} /></div>
          <div className="line"><span>每秒格數</span><Chips label="每秒格數" value={settings.fps} options={[{ value: 24, name: '24' }, { value: 30, name: '30' }, { value: 60, name: '60 順暢' }]} onChange={(fps) => setSettings({ ...settings, fps: fps as 24 | 30 | 60 })} /></div>
          <p className="note">{size.width} × {size.height}，大約 {megabytes < 10 ? megabytes.toFixed(1) : Math.round(megabytes)} MB</p>
          <div className="row end"><button className="button" onClick={onClose}>取消</button><button className="button primary" onClick={() => void start()}>開始輸出</button></div>
        </>
      )}
    </Dialog>
  );
}
