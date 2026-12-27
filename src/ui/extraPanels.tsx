import { Check, ChevronLeft, ChevronRight, ImagePlus, Undo2, Mic, Play, Plus, Square } from 'lucide-react';
import { type ReactNode, useCallback, useContext, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { FONTS, SOUNDS, STICKERS } from '../assets/catalog';
import { BEAUTY, type BeautyKey, NATURAL, PLAIN } from '../core/face';
import { setKeyframe, transformAt } from '../core/keyframes';
import { CUTOUT_MODES, type Cutout, type Item, type Keyframe, type Micros, SECOND, type Transform } from '../core/model';
import { THEMES, applyTheme, clearTheme, themeOf } from '../core/themes';
import { layout, slotAt, totalDuration } from '../core/timeline';
import { needFont } from '../engine/fonts';
import * as act from './actions';
import { Chips, Colors, Slider, clock } from './controls';
import { useFilterImages } from './FilterThumbs';
import { type Editor, EditorContext, useEditor, usePlaying, useTime } from './store';

/** 從播放位置算出來的值，不一樣了才重畫。播放時每一格都會算，所以 read 要輕，也只能回傳文字、數字這類可以直接比的值。 */
export function useMoment<T extends string | number | boolean | undefined>(read: (time: Micros) => T): T {
  const { player } = useContext(EditorContext)!;
  const subscribe = useCallback((l: () => void) => player?.subscribe(l) ?? (() => {}), [player]);
  return useSyncExternalStore(subscribe, () => read(player?.time ?? 0));
}
/**
 * 停著的時候才跟著走的播放位置，播放中不變，暫停時再更新。給播放中不需要重畫的東西用；
 * 按下去才做的事要自己讀 player.time，播放中這裡的是舊的。
 */
export function useStill(): Micros {
  const { player } = useContext(EditorContext)!;
  const kept = useRef<Micros>(undefined);
  return useMoment((time) => (player?.isPlaying && kept.current !== undefined ? kept.current : (kept.current = time)));
}

export function StickerPanel() {
  const e = useEditor();
  const groups = [...new Set(STICKERS.map((s) => s.group))];
  const [group, setGroup] = useState(groups[0]);
  return (
    <>
      <div className="row"><button className="button small" onClick={() => void act.addOwnSticker(e)}><ImagePlus size={17} />用自己的圖片</button></div>
      <Chips label="貼紙分類" value={group} options={groups.map((g) => ({ value: g, name: g }))} onChange={setGroup} />
      <div className="stickers">{STICKERS.filter((s) => s.group === group).map((s) => <button key={s.id} aria-label={s.name} onClick={() => act.addSticker(e, s.id)}><img src={s.url} alt="" loading="lazy" draggable={false} /></button>)}</div>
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

export interface Recording { from: Micros; stop(): void }
/**
 * 一邊播放一邊錄，停下來就放到時間軸上。關掉專案時會先停止，並等錄到的存好才關。
 * gone 是等待期間使用者已經離開；ended 在停止錄音時呼叫。
 */
export async function recordVoice(e: Editor, gone: () => boolean, ended: () => void): Promise<Recording | undefined> {
  let given = false;
  const giveUp = () => { given = true; };
  e.stopRecording = giveUp;
  let stream: MediaStream | undefined;
  const release = () => stream?.getTracks().forEach((t) => t.stop());
  try {
    if (!(await e.platform.askMicrophone())) throw new Error('沒有麥克風的使用權限，請到系統設定打開');
    if (given || gone()) return undefined;
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } }).catch(() => { throw new Error('無法使用麥克風，請檢查權限'); });
    if (given || gone()) { release(); return undefined; }
    const total = totalDuration(e.project);
    if ((e.player?.time ?? 0) >= total - SECOND / 10) e.player?.seek(0);
    const from = e.player?.time ?? 0;
    const recorder = new MediaRecorder(stream);
    const parts: Blob[] = [];
    let lead = 0;
    recorder.ondataavailable = (x) => parts.push(x.data);
    await new Promise((ok) => { recorder.onstart = ok; recorder.start(1000); });
    if (given || gone()) { recorder.stop(); release(); return undefined; }
    const began = performance.now();
    const stop = () => { if (recorder.state !== 'inactive') recorder.stop(); e.player?.pause(); };
    e.platform.awake(true, true);
    // 一開始錄就登記，停止之後還要等一下才拿得到聲音，這段時間專案不能先關掉。
    void e.hold(new Promise<void>((done) => {
      recorder.onstop = () => {
        release();
        e.platform.awake(false, true);
        if (e.stopRecording === stop) e.stopRecording = undefined;
        ended();
        void act.addVoice(e, new Blob(parts, { type: recorder.mimeType }), from, lead).finally(done);
      };
    }));
    e.stopRecording = stop;
    void (async () => {
      await e.player?.play();
      // 錄音比播放早開始，多錄的那一小段要剪掉，聲音才對得上畫面。
      lead = Math.round((performance.now() - began) * 1000) + 120_000;
    })().catch((x) => { stop(); e.fail(x); });
    return { from, stop };
  } catch (x) { release(); throw x; } finally { if (e.stopRecording === giveUp) e.stopRecording = undefined; }
}

/** 對著播放中的影片錄旁白。 */
export function RecordPanel() {
  const e = useEditor();
  const playing = usePlaying();
  const time = useTime(SECOND / 10);
  const [run, setRun] = useState<Recording>();
  const active = useRef(run);
  active.current = run;
  const started = useRef(false);
  // 影片播完或使用者按暫停就結束錄音；離開面板也一樣。
  useEffect(() => { if (playing) started.current = true; else if (started.current) { started.current = false; active.current?.stop(); } }, [playing]);
  useEffect(() => () => active.current?.stop(), []);

  const state = useRef<'idle' | 'starting' | 'gone'>('idle');
  useEffect(() => { state.current = 'idle'; return () => { state.current = 'gone'; }; }, []);
  const start = async () => {
    if (state.current !== 'idle' || active.current) return;
    state.current = 'starting';
    // 等待期間面板可能已經關掉，這時候就不要開始錄。
    const gone = () => (state.current as string) === 'gone';
    try {
      active.current = await recordVoice(e, gone, () => setRun(undefined));
      if (gone()) active.current?.stop(); else setRun(active.current);
    } catch (x) { e.fail(x); } finally { if (!gone()) state.current = 'idle'; }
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
  const time = e.player?.time ?? 0;
  const images = useFilterImages((slotAt(layout(e.project.clips), time) ?? layout(e.project.clips)[0])?.clip);
  const now = themeOf(e.project);
  const undo = { label: '復原', run: () => e.history.undo() };
  const tile = (id: string, name: string, note: string, image: string | undefined, run: () => void) => {
    const on = (now?.id ?? '') === id;
    return (
      <button key={id} role="radio" aria-checked={on} className={on ? 'on' : ''} onClick={() => { if (!on) run(); }}>
        <i style={{ backgroundImage: image && `url(${image})` }}>{on && <Check size={18} strokeWidth={3} />}</i><b>{name}</b><small>{note}</small>
      </button>
    );
  };
  return (
    <>
      <p className="note">一次套用濾鏡、轉場和字幕樣式，之後每一樣都還能自己改。</p>
      <div className="themes" role="radiogroup" aria-label="主題">
        {tile('', '原本的樣子', '不套用主題', images[''], () => { e.edit(clearTheme); e.say('回到套用主題之前的樣子了', undo); })}
        {THEMES.map((t) => tile(t.id, t.name, t.note, images[t.filter.id], () => { e.edit((p) => applyTheme(p, t)); e.say(`套用了「${t.name}」：濾鏡、轉場和字幕樣式`, undo); }))}
      </div>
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
/** 播放線的前一格、這一格、後一格是第幾個影格，沒有就是 -1。time 從這個東西的開頭算起。 */
export const around = (keyframes: Keyframe[], time: Micros): [before: number, here: number, after: number] => [
  keyframes.findLastIndex((k) => k.time < time - 1000), keyframes.findIndex((k) => Math.abs(k.time - time) < SECOND / 40), keyframes.findIndex((k) => k.time > time + 1000),
];
export function KeyframePanel() {
  const e = useEditor();
  const a = animated(e);
  // 剪掉的部分還留著影格，讓動畫保持原樣，但不列出來。
  const seen = a?.keyframes.filter((k) => k.time >= 0 && k.time <= a.duration) ?? [];
  const local = (time: Micros) => (a ? Math.max(0, Math.min(a.duration, time - a.start)) : 0);
  const [before, at, after] = useMoment((time) => around(seen, local(time)).join()).split(',').map(Number);
  if (!a) return null;
  const here = seen[at];
  // 播放中按下去時，播放線已經走到別的地方，要用當下的位置。
  const now = () => local(e.player?.time ?? 0);
  const go = (k: Keyframe | undefined) => { if (k) { e.player?.pause(); e.player?.seek(a.start + k.time); } };
  const add = () => { const { flip: _, ...values } = transformAt(a.transform, a.keyframes, now()); a.set({ keyframes: setKeyframe(a.keyframes, now(), values) }); };
  return (
    <>
      <p className="note">在兩個時間點各加一格，把東西移到不同的位置或大小，中間就會自己慢慢變過去。</p>
      <div className="row">
        <button className="icon" aria-label="上一格" disabled={before < 0} onClick={() => go(seen[around(seen, now())[0]])}><ChevronLeft size={22} /></button>
        {here ? <button className="button" onClick={() => a.set({ keyframes: a.keyframes.filter((k) => k !== here) })}>刪掉這一格</button> : <button className="button primary" onClick={add}><Plus size={18} />在這裡加一格</button>}
        <button className="icon" aria-label="下一格" disabled={after < 0} onClick={() => go(seen[around(seen, now())[2]])}><ChevronRight size={22} /></button>
        {!!a.keyframes.length && <button className="button small" onClick={() => a.set({ keyframes: [] })}>全部清掉</button>}
      </div>
      <p className="note">目前有 {seen.length} 格</p>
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

export function CutoutPanel() {
  const e = useEditor();
  const c = e.clip?.cutout;
  if (!c || act.needsMatte(e)) return (
    <>
      <p className="note">會找出畫面裡的人，把背景拿掉或換掉。長的影片要等一下，處理時可以繼續做別的。</p>
      <div className="row"><button className="button primary" disabled={!!e.job} onClick={() => void act.cutout(e)}>{e.job ? '處理中' : c ? '片段變長了，重新去背' : '開始去背'}</button></div>
    </>
  );
  const set = (change: Partial<Cutout>, tag?: string) => e.editClip({ cutout: { ...c, ...change } }, tag);
  return (
    <>
      <Chips label="去背效果" value={c.mode} options={Object.entries(CUTOUT_MODES).map(([value, name]) => ({ value: value as Cutout['mode'], name }))} onChange={(mode) => (mode === 'image' && !c.imageId ? void act.pickCutoutImage(e) : set({ mode }))} />
      {(c.mode === 'color' || c.mode === 'outline') && <Colors label="顏色" value={c.color} onChange={(color) => set({ color }, 'cutout-color')} />}
      {c.mode === 'image' && <button className="button small" onClick={() => void act.pickCutoutImage(e)}>換一張圖片</button>}
      {c.mode === 'remove' && e.selection?.type === 'clip' && <p className="note">露出來的地方是「比例」裡設定的背景。</p>}
      <Slider label="邊緣" value={c.edge} min={-1} max={1} neutral={0} onChange={(edge) => set({ edge }, 'cutout-edge')} onDone={e.settle} />
      <div className="row"><button className="button small" onClick={() => e.editClip({ cutout: undefined })}>取消去背</button></div>
    </>
  );
}

const PRESETS = 'beauty-presets';
type Preset = { name: string; values: Record<BeautyKey, number> };
const presets = (): Preset[] => { try { return JSON.parse(localStorage.getItem(PRESETS) ?? '[]'); } catch { return []; } };
export function BeautyPanel({ compare }: { compare: ReactNode }) {
  const e = useEditor();
  const [group, setGroup] = useState<'膚質' | '臉型' | '五官'>('膚質');
  const [own, setOwn] = useState(presets);
  const b = e.clip?.beauty;
  if (!b || act.needsFaces(e)) return (
    <>
      <p className="note">會先找出畫面裡的臉，之後就能即時調整。</p>
      <div className="row"><button className="button primary" disabled={!!e.job} onClick={() => void act.beautify(e)}>{e.job ? '處理中' : b ? '片段變長了，重新找臉' : '開始'}</button></div>
    </>
  );
  const set = (change: Partial<Record<BeautyKey, number>>, tag?: string) => e.editClip({ beauty: { ...b, ...change } }, tag);
  const save = (list: Preset[]) => { setOwn(list); localStorage.setItem(PRESETS, JSON.stringify(list)); };
  const values = Object.fromEntries(Object.keys(PLAIN).map((k) => [k, b[k as BeautyKey]])) as Record<BeautyKey, number>;
  return (
    <>
      <div className="row">
        <button className="button small" onClick={() => set(NATURAL)}>自然</button>
        {own.map((p) => <button key={p.name} className="button small" onClick={() => set(p.values)}>{p.name}</button>)}
        <button className="button small" onClick={() => save([...own, { name: `我的 ${own.length + 1}`, values }])}><Plus size={16} />存成預設</button>
        {!!own.length && <button className="button small" onClick={() => save(own.slice(0, -1))}>刪掉最後一個預設</button>}
      </div>
      <Chips label="美顏分類" value={group} options={(['膚質', '臉型', '五官'] as const).map((g) => ({ value: g, name: g }))} onChange={setGroup} />
      {(Object.keys(BEAUTY) as BeautyKey[]).filter((k) => BEAUTY[k].group === group).map((k) => (
        <Slider key={k} label={BEAUTY[k].name} value={b[k]} min={BEAUTY[k].both ? -1 : 0} max={1} neutral={0} onChange={(v) => set({ [k]: v }, `beauty-${k}`)} onDone={e.settle} />
      ))}
      <div className="row">{compare}<button className="button small" onClick={() => set(PLAIN)}>全部重設</button><button className="button small" onClick={() => e.editClip({ beauty: undefined })}>取消美顏</button></div>
    </>
  );
}

export function DoodlePanel() {
  const e = useEditor();
  const { color, width, strokes } = e.doodle;
  return (
    <>
      <p className="note">直接在影片上畫。畫好按「放上去」，之後可以移動、縮放，也能改出現的時間。</p>
      <Colors label="畫筆顏色" value={color} onChange={(c) => e.setDoodle({ color: c })} />
      <Slider label="粗細" value={width} min={0.004} max={0.06} step={0.001} neutral={0.015} show={(v) => String(Math.round(v * 1000))} onChange={(v) => e.setDoodle({ width: v })} onDone={() => {}} />
      <div className="row"><button className="button small" disabled={!strokes.length} onClick={() => e.setDoodle({ strokes: strokes.slice(0, -1) })}><Undo2 size={16} />擦掉上一筆</button><button className="button small primary" disabled={!strokes.length} onClick={() => void act.finishDoodle(e)}>放上去</button></div>
    </>
  );
}
export function CoverPanel() {
  const e = useEditor();
  const { cover } = e.project;
  return (
    <>
      <p className="note">封面會顯示在「我的影片」。想在封面加字，先用「文字」把字放在那一格。</p>
      <div className="row">
        <button className="button primary" onClick={() => { const time = e.player?.time ?? 0; e.edit((p) => ({ ...p, cover: { type: 'frame', time } })); e.say('這一格會當作封面'); }}>用現在這一格</button>
        <button className="button" onClick={() => void act.pickCover(e)}><ImagePlus size={18} />選圖片</button>
      </div>
      <p className="note">{cover ? (cover.type === 'frame' ? `目前是 ${clock(cover.time, true)} 的畫面` : `目前是圖片「${e.project.media[cover.mediaId]?.name}」`) : '目前用影片開頭的畫面'}</p>
    </>
  );
}

export function EnhancePanel() {
  const e = useEditor();
  const seconds = e.clip ? (e.clip.out - e.clip.in) / SECOND : 0;
  return (
    <>
      <p className="note">去掉雜訊、讓畫面清楚一點，適合比較舊或在暗處拍的影片。這很花時間，每秒的影片可能要 10 秒到 1 分鐘，看電腦的顯示卡。</p>
      <p className="note">這一段有 {seconds.toFixed(1)} 秒，建議先剪短再修復。處理時可以繼續做別的，也可以隨時取消。</p>
      <div className="row"><button className="button primary" disabled={!!e.job} onClick={() => void act.restore(e)}>{e.job ? '處理中' : '開始修復'}</button></div>
    </>
  );
}
