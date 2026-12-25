import { ChevronLeft, ChevronRight, ImagePlus, Mic, Play, Plus, Square } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { FONTS, SOUNDS, STICKERS } from '../assets/catalog';
import { setKeyframe, transformAt } from '../core/keyframes';
import { type Item, type Keyframe, SECOND, type Transform, newClip, newId } from '../core/model';
import { THEMES, applyTheme } from '../core/themes';
import { totalDuration } from '../core/timeline';
import { needFont } from '../engine/fonts';
import * as act from './actions';
import { Chips, clock } from './controls';
import { type Editor, useEditor, usePlaying, useTime } from './store';

export function StickerPanel() {
  const e = useEditor();
  const groups = [...new Set(STICKERS.map((s) => s.group))];
  const [group, setGroup] = useState(groups[0]);
  return (
    <>
      <div className="row"><button className="button small" onClick={() => void act.addOwnSticker(e)}><ImagePlus size={17} />用自己的圖片</button></div>
      <Chips label="貼紙分類" value={group} options={groups.map((g) => ({ value: g, name: g }))} onChange={setGroup} />
      <div className="stickers">{STICKERS.filter((s) => s.group === group).map((s) => <button key={s.id} aria-label={s.name} title={s.name} onClick={() => act.addSticker(e, s.id)}><img src={s.url} alt="" loading="lazy" draggable={false} /></button>)}</div>
    </>
  );
}

export function SoundPanel() {
  const e = useEditor();
  const [audio] = useState(() => new Audio());
  useEffect(() => () => audio.pause(), [audio]);
  return (
    <>
      <div className="row"><button className="button small primary" onClick={() => void act.addMusic(e)}><Plus size={17} />從檔案加入</button></div>
      <p className="note">音樂檔和影片檔都可以，選影片時只會取出聲音。</p>
      {!!SOUNDS.length && <h3 className="sub">內建音效</h3>}
      <ul className="sounds">
        {SOUNDS.map((s) => (
          <li key={s.id}>
            <button className="icon" aria-label={`試聽${s.name}`} onClick={() => { audio.src = s.url; void audio.play(); }}><Play size={17} fill="currentColor" strokeWidth={0} /></button>
            <span>{s.name}</span><button className="button small" aria-label={`加入${s.name}`} onClick={() => void act.addSound(e, s)}>加入</button>
          </li>
        ))}
      </ul>
    </>
  );
}

/** 對著播放中的影片錄旁白。 */
export function RecordPanel() {
  const e = useEditor();
  const playing = usePlaying();
  const time = useTime(SECOND / 10);
  const [run, setRun] = useState<{ stop(): void; from: number }>();
  const active = useRef(run);
  active.current = run;
  const started = useRef(false);
  // 影片播完或使用者按暫停就結束錄音；離開面板也一樣。
  useEffect(() => { if (playing) started.current = true; else if (started.current) { started.current = false; active.current?.stop(); } }, [playing]);
  useEffect(() => () => active.current?.stop(), []);

  const start = async () => {
    try {
      if (!(await e.platform.askMicrophone())) throw new Error('沒有麥克風的使用權限，請到系統設定打開');
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } }).catch(() => { throw new Error('無法使用麥克風，請檢查權限'); });
      const total = totalDuration(e.project);
      if ((e.player?.time ?? 0) >= total - SECOND / 10) e.player?.seek(0);
      const from = e.player?.time ?? 0;
      const recorder = new MediaRecorder(stream);
      const parts: Blob[] = [];
      let lead = 0;
      recorder.ondataavailable = (x) => parts.push(x.data);
      recorder.onstop = () => { for (const t of stream.getTracks()) t.stop(); setRun(undefined); void act.addVoice(e, new Blob(parts, { type: recorder.mimeType }), from, lead); };
      await new Promise((ok) => { recorder.onstart = ok; recorder.start(1000); });
      const began = performance.now();
      setRun({ from, stop: () => { if (recorder.state !== 'inactive') recorder.stop(); e.player?.pause(); } });
      await e.player?.play();
      // 錄音比播放早開始，多錄的那一小段要剪掉，聲音才對得上畫面。
      lead = Math.round((performance.now() - began) * 1000) + 120_000;
    } catch (x) { e.fail(x); }
  };
  return (
    <div className="record">
      <button className={run ? 'recording' : ''} aria-label={run ? '停止錄音' : '開始錄音'} onClick={() => (run ? run.stop() : void start())}>{run ? <Square size={26} fill="currentColor" strokeWidth={0} /> : <Mic size={32} />}</button>
      <p className="note big">{run ? <b>{clock(Math.max(0, time - run.from), true)}</b> : '按一下開始，影片會同時播放'}</p>
      <p className="note">戴耳機錄，影片的聲音才不會一起錄進去。</p>
    </div>
  );
}

export function ThemePanel() {
  const e = useEditor();
  return (
    <>
      <p className="note">一次套用濾鏡、轉場和字幕樣式，之後每一樣都還能自己改。</p>
      <div className="themes">{THEMES.map((t) => <button key={t.id} onClick={() => { e.edit((p) => applyTheme(p, t)); e.say(`套用了「${t.name}」`, { label: '復原', run: () => e.history.undo() }); }}><b>{t.name}</b><small>{t.note}</small></button>)}</div>
    </>
  );
}

/** 選到的東西可以隨時間變化的部分。 */
export function animated(e: Editor): { start: number; transform: Transform; keyframes: Keyframe[]; duration: number; set(c: { transform?: Transform; keyframes?: Keyframe[] }, tag?: string): void } | undefined {
  const item = e.item;
  if (item && 'keyframes' in item) return { start: item.start, duration: item.duration, transform: item.transform, keyframes: item.keyframes, set: (c, tag) => e.editItem((i) => ({ ...i, ...c }) as Item, tag) };
  const clip = e.clip;
  if (!clip || (item && item.type !== 'overlay')) return undefined;
  const slot = item ?? e.slot;
  if (!slot) return undefined;
  return { start: slot.start, duration: 'duration' in slot ? slot.duration : slot.end - slot.start, transform: clip.transform, keyframes: clip.keyframes, set: (c, tag) => e.editClip(c, tag) };
}
export function KeyframePanel() {
  const e = useEditor();
  const now = useTime();
  const a = animated(e);
  if (!a) return null;
  const local = Math.max(0, Math.min(a.duration, now - a.start));
  const here = a.keyframes.find((k) => Math.abs(k.time - local) < SECOND / 40);
  const go = (k: Keyframe | undefined) => { if (k) { e.player?.pause(); e.player?.seek(a.start + k.time); } };
  const add = () => { const { flip: _, ...values } = transformAt(a.transform, a.keyframes, local); a.set({ keyframes: setKeyframe(a.keyframes, local, values) }); };
  return (
    <>
      <p className="note">在兩個時間點各加一格，把東西移到不同的位置或大小，中間就會自己慢慢變過去。</p>
      <div className="row">
        <button className="icon" aria-label="上一格" disabled={!a.keyframes.some((k) => k.time < local - 1000)} onClick={() => go(a.keyframes.findLast((k) => k.time < local - 1000))}><ChevronLeft size={22} /></button>
        {here ? <button className="button" onClick={() => a.set({ keyframes: a.keyframes.filter((k) => k !== here) })}>刪掉這一格</button> : <button className="button primary" onClick={add}><Plus size={18} />在這裡加一格</button>}
        <button className="icon" aria-label="下一格" disabled={!a.keyframes.some((k) => k.time > local + 1000)} onClick={() => go(a.keyframes.find((k) => k.time > local + 1000))}><ChevronRight size={22} /></button>
        {!!a.keyframes.length && <button className="button small" onClick={() => a.set({ keyframes: [] })}>全部清掉</button>}
      </div>
      <p className="note">目前有 {a.keyframes.length} 格</p>
    </>
  );
}

export function FontPicker({ value, onChange }: { value: string; onChange(family: string): void }) {
  const e = useEditor();
  const [, ready] = useState(0);
  useEffect(() => { for (const f of FONTS) void needFont(f.family).then(() => ready((n) => n + 1)); }, []);
  return (
    <div className="fonts" role="radiogroup" aria-label="字型">
      {[...FONTS, ...(e.project.fonts ?? [])].map((f) => <button key={f.family} role="radio" aria-checked={f.family === value} className={f.family === value ? 'chip on' : 'chip'} style={{ fontFamily: `"${f.family}"` }} onClick={() => onChange(f.family)}>{f.name}</button>)}
      <button className="chip" onClick={() => void act.importFont(e).then((family) => family && onChange(family))}><Plus size={15} />匯入</button>
    </div>
  );
}
