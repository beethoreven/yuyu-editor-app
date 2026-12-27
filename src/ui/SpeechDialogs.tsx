import { Check } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { SECOND } from '../core/model';
import { soundSources, sourceOf, usualSources } from '../core/sound';
import { Loudness, type SpeechModel, silentRanges } from '../core/speech';
import { removeRanges, totalDuration } from '../core/timeline';
import { extractSpeech } from '../engine/audio';
import { addCaptionSets, captionRoom, filledGroups, swapCaptions } from './actions';
import { Chips, Dialog, Slider, clock } from './controls';
import { useSignal } from './signal';
import { SpeechModels } from './SpeechModels';
import { type Editor, useEditor } from './store';
import { Cancelled, recognize } from './tasks';

/** 選了某一條音軌再打開時就只聽那一條，沒選就聽平常會有人說話的。 */
const startingSources = (e: Editor): string[] => {
  if (e.selection?.type === 'sound') return [e.project.clips.some((c) => c.id === e.selection!.id) ? 'clips' : 'overlay'];
  const item = e.item;
  return item && (item.type === 'music' || item.type === 'voice') ? [sourceOf(e.project, item)] : usualSources(e.project);
};

/** 選要聽哪一條、用哪個模型，然後顯示聽寫的進度。 */
export function RecognizeDialog({ onClose }: { onClose(): void }) {
  const e = useEditor();
  const task = useSignal(e.task);
  const [model, setModel] = useState<SpeechModel>();
  const [error, setError] = useState<string>();
  const ready = useCallback((m: SpeechModel | undefined) => setModel(m), []);
  const filled = filledGroups(e);
  const room = captionRoom(e);
  const [target, setTarget] = useState(room ? 'new' : e.group.id);

  const sources = soundSources(e.project);
  const [keep, setKeep] = useState(() => startingSources(e));

  const start = async () => {
    if (!keep.length) { setError(sources.length ? '先選要聽哪一條聲音' : '這支影片沒有可以聽寫的聲音'); return; }
    setError(undefined);
    try {
      await recognize(e, model!, keep, target);
      e.showCaptions(await e.platform.claude.hasKey() ? 'proofread' : 'edit');
      onClose();
    } catch (x) {
      if (x instanceof Cancelled) return;
      e.platform.log(`聽寫失敗：${(x as Error).message}`);
      setError((x as Error).message);
    }
  };
  return (
    <Dialog title={task ? task.step : '自動產生字幕'} onClose={() => { if (!task) onClose(); }}>
      {task ? (
        <>
          <div className="progress" role="progressbar" aria-valuenow={Math.round(task.ratio * 100)}><i style={{ width: `${task.ratio * 100}%` }} /></div>
          <p className="note big"><b>{Math.round(task.ratio * 100)}%</b></p>
          {e.platform.kind === 'android' && <p className="note">做完之前請停在這個畫面，離開 App 可能會中斷。</p>}
          <div className="row end"><button className="button" onClick={task.cancel}>取消</button></div>
        </>
      ) : (
        <>
          {error && <p className="notice" role="alert">{error}</p>}
          {sources.length > 1 && (
            <div className="line"><span>要聽哪一條聲音</span>
              <div className="chips" role="group" aria-label="要聽哪一條聲音">
                {sources.map((s) => {
                  const on = keep.includes(s.id);
                  return <button key={s.id} type="button" aria-pressed={on} className={on ? 'chip source on' : 'chip source'} onClick={() => setKeep(on ? keep.filter((k) => k !== s.id) : [...keep, s.id])}>{on && <Check size={15} strokeWidth={3} />}<span>{s.name}</span></button>;
                })}
              </div>
            </div>
          )}
          <SpeechModels platform={e.platform} onReady={ready} />
          <p className="note">會找出有人說話的地方，寫成一句一句對好時間的字幕。聽錯的字之後可以再改。</p>
          {filled.length > 0 && (
            <div className="line"><span>已經有字幕了，這次的要放在哪裡</span>
              <Chips label="放在哪一組" value={target} onChange={setTarget} options={[...(room ? [{ value: 'new', name: '多加一組' }] : []), ...filled.map((t) => ({ value: t.id, name: `換掉「${t.name}」` }))]} />
            </div>
          )}
          <div className="row end"><button className="button" onClick={onClose}>取消</button><button className="button primary" disabled={!model} onClick={() => void start()}>{model ? '開始' : '先下載模型'}</button></div>
        </>
      )}
    </Dialog>
  );
}

/** 已經有字幕時又放進一個字幕檔：多一組，還是換掉哪一組。 */
export function CaptionTargetDialog({ onClose }: { onClose(): void }) {
  const e = useEditor();
  const set = e.incoming;
  if (!set) return null;
  const done = (put: () => void) => { onClose(); put(); e.incoming = undefined; e.showCaptions('edit'); };
  const room = captionRoom(e);
  return (
    <Dialog title={`「${set.name}」有 ${set.captions.length} 句字幕`} onClose={onClose}>
      <p>{room ? '要多加一組，還是換掉現在的？' : '已經有 3 組字幕了，要換掉哪一組？'}</p>
      <div className="choices">
        {room > 0 && <button className="button primary" onClick={() => done(() => { addCaptionSets(e, [set]); e.say(`多加了一組「${set.name}」`, { label: '復原', run: () => e.history.undo() }); })}>多加一組</button>}
        {filledGroups(e).map((t) => <button key={t.id} className="button" onClick={() => done(() => swapCaptions(e, t.id, set.captions))}>換掉「{t.name}」</button>)}
        <button className="button" onClick={onClose}>取消</button>
      </div>
    </Dialog>
  );
}

/** 找出沒有聲音的段落，讓使用者看過再剪。 */
export function SilenceDialog({ onClose }: { onClose(): void }) {
  const e = useEditor();
  const [sound, setSound] = useState<Loudness>();
  const [ratio, setRatio] = useState(0);
  const [least, setLeast] = useState(0.8);
  const [skip, setSkip] = useState<Set<number>>(new Set());
  const [error, setError] = useState<string>();
  useEffect(() => {
    let stop = false;
    if (!usualSources(e.project).length) { setError('這支影片沒有聲音可以判斷'); return; }
    e.platform.awake(true);
    void (async () => {
      const all = new Loudness();
      for await (const part of extractSpeech(e.pool, e.project, setRatio)) { if (stop) return; all.add(part); }
      setSound(all);
    })().catch((x) => { if (!stop) setError((x as Error).message); }).finally(() => e.platform.awake(false));
    return () => { stop = true; };
  }, [e]);
  const ranges = useMemo(() => (sound ? silentRanges(sound.quiet(least * SECOND), 0.15 * SECOND, sound.duration) : []), [sound, least]);
  const chosen = ranges.filter((r) => !skip.has(r.start));
  const total = chosen.reduce((n, r) => n + r.end - r.start, 0);
  const cut = () => {
    const before = totalDuration(e.project);
    e.edit((p) => removeRanges(p, chosen));
    e.select(undefined);
    e.say(`剪掉了 ${chosen.length} 段，影片短了 ${((before - totalDuration(e.project)) / SECOND).toFixed(1)} 秒`, { label: '復原', run: () => e.history.undo() });
    onClose();
  };
  return (
    <Dialog title="剪掉安靜的段落" onClose={onClose}>
      {error && <p className="notice" role="alert">{error}</p>}
      {!sound && !error && <div className="progress" role="progressbar" aria-valuenow={Math.round(ratio * 100)}><i style={{ width: `${ratio * 100}%` }} /></div>}
      {sound && (
        <>
          <Slider label="安靜超過" value={least} min={0.4} max={4} step={0.1} neutral={0.8} show={(v) => `${v.toFixed(1)} 秒`} onChange={(v) => { setLeast(v); setSkip(new Set()); }} onDone={() => {}} />
          {ranges.length ? (
            <ul className="ranges">
              {ranges.map((r) => (
                <li key={r.start}><label><input type="checkbox" checked={!skip.has(r.start)} onChange={() => setSkip((s) => { const n = new Set(s); if (!n.delete(r.start)) n.add(r.start); return n; })} />{clock(r.start, true)} 到 {clock(r.end, true)}</label><small>{((r.end - r.start) / SECOND).toFixed(1)} 秒</small></li>
              ))}
            </ul>
          ) : <p className="note">沒有找到這麼長的安靜段落。</p>}
        </>
      )}
      <div className="row end"><button className="button" onClick={onClose}>取消</button><button className="button primary" disabled={!chosen.length} onClick={cut}>{chosen.length ? `剪掉 ${(total / SECOND).toFixed(1)} 秒` : '剪掉'}</button></div>
    </Dialog>
  );
}
