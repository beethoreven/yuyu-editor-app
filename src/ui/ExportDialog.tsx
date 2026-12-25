import { CircleCheck } from 'lucide-react';
import { useRef, useState } from 'react';
import { SECOND } from '../core/model';
import { canvasSize } from '../core/scene';
import { totalDuration } from '../core/timeline';
import { type ExportSettings, bitrateFor, exportVideo } from '../engine/exporter';
import type { SavedFile } from '../platform/platform';
import { Chips, Dialog } from './controls';
import { useEditor } from './store';

type State = { step: 'choose'; error?: string } | { step: 'working'; ratio: number; left?: number } | { step: 'done'; saved: SavedFile };

export function ExportDialog({ onClose }: { onClose(): void }) {
  const e = useEditor();
  const [settings, setSettings] = useState<ExportSettings>({ quality: 1080, fps: 30 });
  const [state, setState] = useState<State>({ step: 'choose' });
  const cancel = useRef<AbortController>(undefined);
  const seconds = totalDuration(e.project) / SECOND;
  const size = canvasSize(e.project, settings.quality);
  const megabytes = ((bitrateFor(settings) + 192000) * seconds) / 8e6;

  const start = async () => {
    try {
      const target = await e.platform.saveVideo(`${e.project.name}.mp4`);
      if (!target) return;
      e.platform.awake(true);
      const control = new AbortController();
      cancel.current = control;
      setState({ step: 'working', ratio: 0 });
      const began = performance.now();
      let shown = 0;
      try { await exportVideo(e.project, settings, e.pool, target.writer, (ratio) => {
        const now = performance.now();
        if (now - shown < 200 && ratio < 1) return;
        shown = now;
        const spent = (now - began) / 1000;
        setState({ step: 'working', ratio, left: spent > 2 ? (spent / ratio) * (1 - ratio) : undefined });
      }, control.signal); } finally { e.platform.awake(false); }
      setState({ step: 'done', saved: target.saved });
    } catch (error) {
      if (cancel.current?.signal.aborted) { onClose(); return; }
      console.error(error);
      setState({ step: 'choose', error: (error as Error).message });
    }
  };
  const close = () => { if (state.step !== 'working') onClose(); };
  return (
    <Dialog title={state.step === 'done' ? '影片做好了' : state.step === 'working' ? '正在輸出' : '輸出影片'} onClose={close}>
      {state.step === 'choose' && (
        <>
          {state.error && <p className="notice" role="alert">{state.error}</p>}
          <div className="line"><span>畫質</span><Chips label="畫質" value={settings.quality} options={[{ value: 1080, name: '1080p 清晰' }, { value: 720, name: '720p 較小' }]} onChange={(quality) => setSettings({ ...settings, quality: quality as 720 | 1080 })} /></div>
          <div className="line"><span>每秒格數</span><Chips label="每秒格數" value={settings.fps} options={[{ value: 24, name: '24' }, { value: 30, name: '30' }, { value: 60, name: '60 順暢' }]} onChange={(fps) => setSettings({ ...settings, fps: fps as 24 | 30 | 60 })} /></div>
          <p className="note">{size.width} × {size.height}，大約 {megabytes < 10 ? megabytes.toFixed(1) : Math.round(megabytes)} MB</p>
          <div className="row end"><button className="button" onClick={onClose}>取消</button><button className="button primary" onClick={() => void start()}>開始輸出</button></div>
        </>
      )}
      {state.step === 'working' && (
        <>
          <div className="progress" role="progressbar" aria-valuenow={Math.round(state.ratio * 100)}><i style={{ width: `${state.ratio * 100}%` }} /></div>
          <p className="note big"><b>{Math.round(state.ratio * 100)}%</b>{state.left !== undefined && `　大約還要 ${state.left < 60 ? `${Math.ceil(state.left)} 秒` : `${Math.ceil(state.left / 60)} 分鐘`}`}</p>
          <div className="row end"><button className="button" onClick={() => cancel.current?.abort()}>取消輸出</button></div>
        </>
      )}
      {state.step === 'done' && (
        <>
          <p className="finished"><CircleCheck size={44} strokeWidth={1.6} /></p>
          <p className="note path">{state.saved.label}</p>
          <div className="row end">{state.saved.reveal && <button className="button" onClick={state.saved.reveal}>打開位置</button>}<button className="button primary" onClick={onClose}>完成</button></div>
        </>
      )}
    </Dialog>
  );
}
