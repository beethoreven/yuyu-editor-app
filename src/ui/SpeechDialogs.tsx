import { useCallback, useEffect, useRef, useState } from 'react';
import { toTaiwan } from '../core/chinese';
import { correct } from '../core/correct';
import { type CaptionItem, SECOND, newId } from '../core/model';
import { type Quiet, SPEECH_RATE, type SpeechModel, findQuiet, silentRanges, toCues } from '../core/speech';
import { removeRanges, totalDuration } from '../core/timeline';
import { extractSpeech, soundPieces, speechOnly } from '../engine/audio';
import { captions } from './actions';
import { Dialog, Slider, Toggle, clock } from './controls';
import { SpeechModels } from './SpeechModels';
import { readSettings, saveSettings } from './settings';
import { type Editor, useEditor } from './store';

function join(parts: Int16Array[]): Int16Array {
  const all = new Int16Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { all.set(p, at); at += p.length; }
  return all;
}
const hasSpeech = (e: Editor) => soundPieces(speechOnly(e.project)).length > 0;

/** 辨識 → 斷句 → 簡轉繁 → Claude 校正 → 放進字幕軌。 */
export function RecognizeDialog({ onClose }: { onClose(): void }) {
  const e = useEditor();
  const [model, setModel] = useState<SpeechModel>();
  const [hasKey, setHasKey] = useState(false);
  const [words, setWords] = useState(() => readSettings().words);
  const [fix, setFix] = useState(() => readSettings().correct);
  const [work, setWork] = useState<{ step: string; ratio: number }>();
  const [error, setError] = useState<string>();
  const stopped = useRef(false);
  const ready = useCallback((m: SpeechModel | undefined) => setModel(m), []);
  useEffect(() => { void e.platform.claude.hasKey().then(setHasKey); }, [e]);
  const existing = captions(e).length;

  const start = async () => {
    if (!hasSpeech(e)) { setError('這支影片沒有可以辨識的聲音，確認一下「原聲」有沒有打開'); return; }
    stopped.current = false;
    setError(undefined);
    saveSettings({ words, correct: fix });
    const project = e.project;
    const parts: Int16Array[] = [];
    e.platform.awake(true);
    const sound = async function* () {
      for await (const part of extractSpeech(e.pool, project, (ratio) => setWork({ step: '正在取出聲音', ratio }))) {
        if (stopped.current) throw new Error('已取消');
        parts.push(part);
        yield part;
      }
      setWork({ step: '正在聽寫', ratio: 0 });
    };
    try {
      const tokens = await e.platform.speech.transcribe(model!, sound(), (ratio) => setWork({ step: '正在聽寫', ratio }));
      const cues = toCues(tokens, findQuiet(join(parts), 0.25 * SECOND));
      if (!cues.length) { setWork(undefined); setError('沒有聽到說話的聲音'); return; }
      const heard = toTaiwan(cues.map((c) => c.text));
      let lines = heard;
      let note = `加好了 ${cues.length} 句字幕`;
      if (hasKey && fix) {
        setWork({ step: '正在校正文字', ratio: 0 });
        try {
          const done = await correct(heard, words, readSettings().claudeModel, (r) => {
            if (stopped.current) throw new Error('已取消');
            return e.platform.claude.ask(r);
          }, (ratio) => setWork({ step: '正在校正文字', ratio }));
          lines = done.lines;
          if (done.skipped) note += `，其中 ${done.skipped} 句沒有校正成功，保留聽到的內容`;
        } catch (x) {
          // 校正失敗不影響已經辨識好的字幕。
          if (stopped.current) throw x;
          note += `，但沒有校正：${(x as Error).message}`;
        }
      }
      const end = totalDuration(project);
      const items = cues.filter((c) => c.start < end).map((c, i): CaptionItem => ({
        id: newId(), type: 'caption', text: lines[i], original: lines[i] === heard[i] ? undefined : heard[i], start: c.start, duration: Math.min(c.end, end) - c.start,
      }));
      e.edit((p) => ({ ...p, items: [...p.items.filter((i) => i.type !== 'caption'), ...items] }));
      e.say(note);
      e.show('captions');
      onClose();
    } catch (x) {
      setWork(undefined);
      if (!stopped.current) setError((x as Error).message);
    } finally { e.platform.awake(false); }
  };
  const cancel = () => { stopped.current = true; e.platform.speech.cancel(); };
  return (
    <Dialog title={work ? work.step : '自動產生字幕'} onClose={() => { if (!work) onClose(); }}>
      {work ? (
        <>
          <div className="progress" role="progressbar" aria-valuenow={Math.round(work.ratio * 100)}><i style={{ width: `${work.ratio * 100}%` }} /></div>
          <p className="note big"><b>{Math.round(work.ratio * 100)}%</b></p>
          <div className="row end"><button className="button" onClick={cancel}>取消</button></div>
        </>
      ) : (
        <>
          {error && <p className="notice" role="alert">{error}</p>}
          <SpeechModels platform={e.platform} onReady={ready} />
          {hasKey && <Toggle label="聽寫完用 Claude 校正錯字" value={fix} onChange={setFix} />}
          {hasKey && fix && <label className="line">常用的人名、地名<input className="field" value={words} placeholder="例如：小魚、阿嬤、七星潭" onChange={(x) => setWords(x.target.value)} /></label>}
          {!hasKey && <p className="note">在設定填 Claude 金鑰，可以再自動改掉聽錯的字。</p>}
          {existing > 0 && <p className="note">現在的 {existing} 句字幕會被換掉，之後可以復原。</p>}
          <div className="row end"><button className="button" onClick={onClose}>取消</button><button className="button primary" disabled={!model} onClick={() => void start()}>{model ? '開始' : '先下載模型'}</button></div>
        </>
      )}
    </Dialog>
  );
}

/** 找出沒有聲音的段落，讓使用者看過再剪。 */
export function SilenceDialog({ onClose }: { onClose(): void }) {
  const e = useEditor();
  const [sound, setSound] = useState<Int16Array>();
  const [ratio, setRatio] = useState(0);
  const [least, setLeast] = useState(0.8);
  const [skip, setSkip] = useState<Set<number>>(new Set());
  const [error, setError] = useState<string>();
  useEffect(() => {
    let stop = false;
    if (!hasSpeech(e)) { setError('這支影片沒有聲音可以判斷'); return; }
    void (async () => {
      const parts: Int16Array[] = [];
      for await (const part of extractSpeech(e.pool, e.project, setRatio)) { if (stop) return; parts.push(part); }
      setSound(join(parts));
    })().catch((x) => setError((x as Error).message));
    return () => { stop = true; };
  }, [e]);
  const ranges: Quiet[] = sound ? silentRanges(findQuiet(sound, least * SECOND), 0.15 * SECOND, (sound.length / SPEECH_RATE) * SECOND) : [];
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
