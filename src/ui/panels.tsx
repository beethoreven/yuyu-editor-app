import { AudioLines, Check, Download, Eye, EyeOff, Lock, Merge, Move, Pencil, Play, Plus, RotateCcw, Scissors, SpellCheck, Trash2, Upload } from 'lucide-react';
import { type PointerEvent, type ReactNode, memo, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { splitColor, joinColor } from '../core/color';
import { type Adjust, BACKGROUND_PADDING, type CaptionItem, type Clip, type Motion, type Project, type Ratio, SECOND, type TextItem, type TextStyle } from '../core/model';
import { LOOPS, MOTIONS } from '../core/scene';
import { clipDuration, updateClip } from '../core/timeline';
import { MAX_CAPTION_TRACKS, captionTracks, captionsIn, editCaptionTrack } from '../core/tracks';
import { EFFECTS } from '../engine/looks';
import { TRANSITIONS } from '../engine/renderer';
import * as act from './actions';
import { Chips, Colors, Rename, Slider, Toggle, clock } from './controls';
import { FilterThumbs } from './FilterThumbs';
import { BeautyPanel, CoverPanel, CutoutPanel, DoodlePanel, EnhancePanel, FontPicker, KeyframePanel, RecordPanel, SoundPanel, StickerPanel, ThemePanel, useMoment } from './extraPanels';
import { PositionPanel } from './PositionPanel';
import { readSettings, saveSettings } from './settings';
import { type CaptionStep, type Editor, EditorContext, type PanelName, useEditor } from './store';
import { toolsFor } from './Toolbar';

const TITLES: Record<NonNullable<PanelName>, string> = {
  more: '更多', speed: '速度', volume: '音量', filter: '濾鏡', adjust: '調色', animate: '動畫', transition: '轉場', text: '文字',
  captions: '字幕', captionStyle: '字幕樣式', effects: '特效', canvas: '比例和背景', layer: '疊加方式', stickers: '貼紙', sounds: '音樂和音效', record: '錄旁白', themes: '主題', keyframes: '關鍵影格', cutout: '去背', beauty: '美顏', doodle: '畫筆', cover: '封面', enhance: '修復畫質', position: '位置',
};

export function Panel() {
  const e = useEditor();
  const name = e.panel;
  if (!name) return null;
  const needsClip = ['speed', 'volume', 'filter', 'adjust', 'cutout', 'beauty', 'enhance'].includes(name);
  if ((needsClip && !e.clip) || (name === 'text' && e.item?.type !== 'text') || (name === 'layer' && e.item?.type !== 'overlay')) return null;
  const Body = BODIES[name];
  return (
    <aside className="panel" aria-label={TITLES[name]}>
      <header>{name === 'captions' ? <CaptionSteps /> : <h2>{TITLES[name]}</h2>}<button className="icon done" aria-label="完成" onClick={() => e.show(undefined)}><Check size={22} strokeWidth={2.6} /></button></header>
      <div className="panel-body"><Body key={e.selection?.id} /></div>
    </aside>
  );
}

function More() {
  const e = useEditor();
  return (
    <div className="more-grid">
      {toolsFor(e).filter((t) => !t.primary).map((t) => (
        <button key={t.name} data-tip={t.tip} className="tool" onClick={() => { if (!t.panel) e.show(undefined); t.run(e); }}><t.icon size={23} strokeWidth={1.8} /><span>{t.name}</span></button>
      ))}
    </div>
  );
}

function Speed() {
  const e = useEditor();
  const c = e.clip!;
  const set = (speed: number, tag?: string) => e.editClip({ speed }, tag);
  return (
    <>
      <Chips label="速度" value={c.speed} options={[0.25, 0.5, 1, 1.5, 2, 4].map((v) => ({ value: v, name: `${v}×` }))} onChange={(v) => set(v)} />
      {/* 倍速用對數刻度，慢一倍和快一倍的距離才一樣。 */}
      <Slider label="倍速" value={Math.log2(c.speed)} min={-3} max={3} step={0.05} neutral={0} show={(v) => `${(2 ** v).toFixed(2)}×`} onChange={(v) => set(Number((2 ** v).toFixed(2)), 'speed')} onDone={e.settle} />
      <Toggle label="聲音保持原本的音調" value={c.keepPitch} onChange={(keepPitch) => e.editClip({ keepPitch })} />
      <p className="note">調整後長度 {clock(clipDuration(c), true)}</p>
    </>
  );
}

function Volume() {
  const e = useEditor();
  const c = e.clip!;
  const longest = Math.min(5, clipDuration(c) / SECOND / 2);
  return (
    <>
      <Slider label="音量" value={c.muted ? 0 : c.volume} min={0} max={2} neutral={1} onChange={(volume) => e.editClip({ volume, muted: false }, 'volume')} onDone={e.settle} />
      <Slider label="淡入" value={c.fadeIn / SECOND} min={0} max={longest} step={0.1} neutral={0} show={(v) => `${v.toFixed(1)} 秒`} onChange={(v) => e.editClip({ fadeIn: v * SECOND }, 'fadeIn')} onDone={e.settle} />
      <Slider label="淡出" value={c.fadeOut / SECOND} min={0} max={longest} step={0.1} neutral={0} show={(v) => `${v.toFixed(1)} 秒`} onChange={(v) => e.editClip({ fadeOut: v * SECOND }, 'fadeOut')} onDone={e.settle} />
      <Toggle label="靜音" value={c.muted} onChange={(muted) => e.editClip({ muted })} />
    </>
  );
}

/** 按住時暫時拿掉調整，讓人比較前後。 */
function Compare({ without }: { without(c: Clip): Clip }) {
  const e = useEditor();
  const [held, setHeld] = useState(false);
  const showing = useRef(false);
  // 按住的時候面板被關掉（例如按 Esc），收不到放開，要自己換回來。
  useEffect(() => () => { if (showing.current) e.player?.setProject(e.project); }, [e]);
  const show = (original: boolean) => {
    showing.current = original;
    setHeld(original);
    const id = e.clip?.id;
    const strip = (c: Clip) => (c.id === id ? without(c) : c);
    const p = e.project;
    e.player?.setProject(original ? { ...p, clips: p.clips.map(strip), items: p.items.map((i) => ('clip' in i ? { ...i, clip: strip(i.clip) } : i)) } as Project : p);
  };
  const down = (x: PointerEvent<HTMLButtonElement>) => { x.currentTarget.setPointerCapture(x.pointerId); show(true); };
  return <button className={`button small${held ? ' primary' : ''}`} onPointerDown={down} onPointerUp={() => show(false)} onPointerCancel={() => show(false)}>{held ? '這是原圖' : '按住看原圖'}</button>;
}
const Beautify = () => <BeautyPanel compare={<Compare without={(x) => ({ ...x, beauty: undefined })} />} />;
function ApplyAll({ change }: { change: Partial<Clip> }) {
  const e = useEditor();
  if (e.selection?.type !== 'clip' || e.project.clips.length < 2) return null;
  return <button className="button small" onClick={() => { e.edit((p) => ({ ...p, clips: p.clips.map((c) => ({ ...c, ...change })) })); e.say('已套用到全部片段'); }}>套用到全部</button>;
}

function Filter() {
  const e = useEditor();
  const c = e.clip!;
  return (
    <>
      <FilterThumbs value={c.filter?.id} onChange={(id) => e.editClip({ filter: id ? { id, strength: c.filter?.strength ?? 0.8 } : undefined })} />
      {c.filter && <Slider label="強度" value={c.filter.strength} min={0} max={1} neutral={0.8} onChange={(strength) => e.editClip({ filter: { ...c.filter!, strength } }, 'filter')} onDone={e.settle} />}
      <div className="row"><Compare without={(x) => ({ ...x, filter: undefined })} /><ApplyAll change={{ filter: c.filter }} /><button className="button small" onClick={() => void act.importLut(e)}>匯入 .cube</button></div>
    </>
  );
}

const ADJUST: { key: keyof Adjust; name: string; min?: number; track?: string }[] = [
  { key: 'exposure', name: '曝光' }, { key: 'brightness', name: '亮度' }, { key: 'contrast', name: '對比' }, { key: 'saturation', name: '飽和度' },
  { key: 'temperature', name: '冷暖', track: 'linear-gradient(90deg,#6fa8ff,#8a8492,#ffb15e)' }, { key: 'tint', name: '色調', track: 'linear-gradient(90deg,#7ed491,#8a8492,#e58bd0)' },
  { key: 'highlights', name: '亮部' }, { key: 'shadows', name: '暗部' }, { key: 'sharpness', name: '銳利度', min: 0 }, { key: 'vignette', name: '暗角', min: 0 },
];
function Adjusting() {
  const e = useEditor();
  const c = e.clip!;
  return (
    <>
      <div className="row"><Compare without={(x) => ({ ...x, adjust: {} })} /><ApplyAll change={{ adjust: c.adjust }} />{Object.values(c.adjust).some(Boolean) && <button className="button small" onClick={() => e.editClip({ adjust: {} })}>全部重設</button>}</div>
      {ADJUST.map((a) => (
        <Slider key={a.key} label={a.name} value={c.adjust[a.key] ?? 0} min={a.min ?? -1} max={1} neutral={0} track={a.track}
          onChange={(v) => e.editClip({ adjust: { ...c.adjust, [a.key]: v } }, a.key)} onDone={e.settle} />
      ))}
    </>
  );
}

function Animate() {
  const e = useEditor();
  const [side, setSide] = useState<'animateIn' | 'animateOut' | 'animateLoop'>('animateIn');
  const text = e.item?.type === 'text' || e.item?.type === 'sticker' ? e.item : undefined;
  const target = text ?? e.clip;
  if (!target) return null;
  const length = text ? text.duration : clipDuration(e.clip!);
  const value = (target as { [K in typeof side]?: Motion })[side];
  const set = (m: Motion | undefined, tag?: string) => (text ? e.editItem((i) => ({ ...i, [side]: m }) as TextItem, tag) : e.editClip({ [side]: m }, tag));
  const list = side === 'animateLoop' ? LOOPS : MOTIONS;
  const longest = side === 'animateLoop' ? 4 : Math.min(3, length / SECOND / 2);
  return (
    <>
      <Chips label="時機" value={side} onChange={setSide} options={[{ value: 'animateIn', name: '進場' }, { value: 'animateOut', name: '出場' }, ...(text ? [{ value: 'animateLoop' as const, name: '持續' }] : [])]} />
      <Chips label="動畫" value={value?.id ?? ''} onChange={(id) => set(id ? { id, duration: value?.duration ?? Math.min(side === 'animateLoop' ? 1.5 : 0.6, longest) * SECOND } : undefined)}
        options={[{ value: '', name: '沒有' }, ...Object.entries(list).map(([id, m]) => ({ value: id, name: m.name }))]} />
      {value && <Slider label={side === 'animateLoop' ? '週期' : '長度'} value={value.duration / SECOND} min={0.1} max={longest} step={0.1} neutral={side === 'animateLoop' ? 1.5 : 0.6} show={(v) => `${v.toFixed(1)} 秒`}
        onChange={(v) => set({ ...value, duration: Math.round(v * SECOND) }, 'motion')} onDone={e.settle} />}
    </>
  );
}

/** 五百個轉場太多，先列常用的，其他的在「全部」裡。 */
const COMMON: Record<string, string> = {
  Fade: '淡化', FadeColor: '黑場', DefocusBlur: '失焦', CrossZoom: '推近', SimpleZoom: '放大', CrossWarp: '流動', Directional: '滑動', WhipPan: '甩鏡', CircleOpen: '圓形展開', HeartWipe: '愛心',
  WindowSlices: '百葉窗', Cube: '立方體', InvertedPageCurl: '翻頁', Ripple: '水波', Dreamy: '夢境', FilmBurn: '底片燒灼', LightStreaks: '光線', Pixelize: '像素', Mosaic: '馬賽克',
  RadialWipe: '時鐘', Swap: '交換', Doorway: '開門', WaterDrop: '水滴', PaperTear: '撕紙', Snowflake: '雪花', StarWipe: '星星', Puzzle: '拼圖', GlitchDisplace: '故障', Bounce: '彈跳',
};
const FAVORITES = 'favorite-transitions';
const favorites = (): string[] => { try { return JSON.parse(localStorage.getItem(FAVORITES) ?? '[]'); } catch { return []; } };
function Transition() {
  const e = useEditor();
  const [group, setGroup] = useState<'common' | 'favorite' | 'all'>('common');
  const [liked, setLiked] = useState(favorites);
  const id = e.selection?.id;
  const clip = e.project.clips.find((c) => c.id === id);
  if (!clip) return null;
  const known = new Set(TRANSITIONS.map((t) => t.name));
  const names = group === 'common' ? Object.keys(COMMON).filter((n) => known.has(n)) : group === 'favorite' ? liked.filter((n) => known.has(n)) : [...known];
  const set = (transition: Motion | undefined, tag?: string) => e.edit((p) => updateClip(p, clip.id, { transition }), tag);
  const like = () => {
    const name = clip.transition!.id;
    const next = liked.includes(name) ? liked.filter((n) => n !== name) : [name, ...liked];
    setLiked(next);
    localStorage.setItem(FAVORITES, JSON.stringify(next));
  };
  return (
    <>
      <Chips label="分類" value={group} onChange={setGroup} options={[{ value: 'common', name: '常用' }, { value: 'favorite', name: '收藏' }, { value: 'all', name: '全部' }]} />
      {clip.transition && (
        <>
          <Slider label="長度" value={clip.transition.duration / SECOND} min={0.1} max={3} step={0.1} neutral={0.6} show={(v) => `${v.toFixed(1)} 秒`} onChange={(v) => set({ ...clip.transition!, duration: Math.round(v * SECOND) }, 'transition')} onDone={e.settle} />
          <button className="button small" onClick={like}>{liked.includes(clip.transition.id) ? '取消收藏' : '收藏這個轉場'}</button>
        </>
      )}
      {group === 'favorite' && !names.length && <p className="note">選一個轉場後按「收藏這個轉場」，就會出現在這裡。</p>}
      <Chips label="轉場" value={clip.transition?.id ?? ''} onChange={(name) => set(name ? { id: name, duration: clip.transition?.duration ?? 0.6 * SECOND } : undefined)}
        options={[...(group === 'common' ? [{ value: '', name: '沒有' }] : []), ...names.map((n) => ({ value: n, name: COMMON[n] ?? n.replace(/([a-z])([A-Z])/g, '$1 $2') }))]} />
    </>
  );
}

const LOOKS: { name: string; style: Partial<TextStyle> }[] = [
  { name: '白字黑邊', style: { color: '#ffffff', stroke: { color: '#000000', width: 0.08 }, shadow: undefined, background: undefined } },
  { name: '柔和陰影', style: { color: '#ffffff', stroke: undefined, shadow: { color: 'rgba(0,0,0,.6)', blur: 0.2, x: 0, y: 0.06 }, background: undefined } },
  { name: '深色底', style: { color: '#ffffff', stroke: undefined, shadow: undefined, background: { color: 'rgba(23,21,26,.78)', radius: 0.3 } } },
  { name: '白底', style: { color: '#17151a', stroke: undefined, shadow: undefined, background: { color: '#ffffff', radius: 0.3 } } },
  { name: '杏桃', style: { color: '#ffb185', stroke: { color: '#ffffff', width: 0.09 }, shadow: { color: 'rgba(90,40,20,.45)', blur: 0.1, x: 0, y: 0.06 }, background: undefined } },
  { name: '奶黃', style: { color: '#f7d774', stroke: { color: '#6b4a16', width: 0.08 }, shadow: undefined, background: undefined } },
  { name: '莓果', style: { color: '#ffffff', stroke: { color: '#d9577a', width: 0.1 }, shadow: undefined, background: undefined } },
  { name: '海洋', style: { color: '#ffffff', stroke: { color: '#2f6fb0', width: 0.1 }, shadow: { color: 'rgba(20,50,90,.5)', blur: 0, x: 0.05, y: 0.05 }, background: undefined } },
];
const SHADOW = { color: 'rgba(0,0,0,.6)', blur: 0.2, x: 0, y: 0.06 };
const PLATE = { color: '#17151a', radius: 0.3 };
/** 陰影往原本的方向拉遠或拉近。拉到 0 時留一點點，才記得原本的方向。 */
function castTo({ x, y }: { x: number; y: number }, far: number): { x: number; y: number } {
  const now = Math.hypot(x, y);
  const k = Math.max(far, 1e-4) / (now || 1);
  return now ? { x: x * k, y: y * k } : { x: 0, y: k };
}
function Styling({ style, onChange }: { style: TextStyle; onChange(s: Partial<TextStyle>, tag?: string): void }) {
  const e = useEditor();
  const { shadow, background } = style;
  const [shade, plate] = [splitColor((shadow ?? SHADOW).color), splitColor((background ?? PLATE).color)];
  return (
    <>
      <div className="looks">
        {LOOKS.map((l) => (
          <button key={l.name} onClick={() => onChange(l.style)} aria-label={l.name}>
            <span style={{
              color: l.style.color, background: l.style.background?.color, WebkitTextStroke: l.style.stroke && `5px ${l.style.stroke.color}`, paintOrder: 'stroke fill',
              textShadow: l.style.shadow && `${l.style.shadow.x * 24}px ${l.style.shadow.y * 24}px ${l.style.shadow.blur * 24}px ${l.style.shadow.color}`,
            }}>文字</span>{l.name}
          </button>
        ))}
      </div>
      <FontPicker value={style.font} onChange={(font) => onChange({ font })} />
      <Slider label="大小" value={style.size} min={0.03} max={0.3} step={0.005} neutral={e.item?.type === 'text' ? 0.1 : 0.06} show={(v) => String(Math.round(v * 1000))} onChange={(size) => onChange({ size }, 'size')} onDone={e.settle} />
      <div className="line"><span>文字顏色</span><Colors label="文字顏色" value={style.color} onChange={(color) => onChange({ color }, 'color')} /></div>
      <div className="line"><span>外框顏色</span><Colors label="外框顏色" value={style.stroke?.color} none={{ name: '沒有外框', run: () => onChange({ stroke: undefined }) }} onChange={(color) => onChange({ stroke: { color, width: style.stroke?.width || 0.08 } }, 'stroke')} /></div>
      <Slider label="外框粗細" value={style.stroke?.width ?? 0} min={0} max={0.2} neutral={0.08} onChange={(width) => onChange({ stroke: width ? { color: style.stroke?.color ?? '#17151a', width } : undefined }, 'strokeWidth')} onDone={e.settle} />
      <div className="line"><span>陰影顏色</span><Colors label="陰影顏色" value={shadow && shade.color} none={{ name: '沒有陰影', run: () => onChange({ shadow: undefined }) }} onChange={(color) => onChange({ shadow: { ...(shadow ?? SHADOW), color: joinColor(color, shade.alpha) } }, 'shadow')} /></div>
      {shadow && (
        <>
          <Slider label="陰影濃度" value={shade.alpha} min={0.05} max={1} neutral={0.6} onChange={(alpha) => onChange({ shadow: { ...shadow, color: joinColor(shade.color, alpha) } }, 'shadowAlpha')} onDone={e.settle} />
          <Slider label="陰影模糊" value={shadow.blur} min={0} max={0.6} neutral={SHADOW.blur} onChange={(blur) => onChange({ shadow: { ...shadow, blur } }, 'shadowBlur')} onDone={e.settle} />
          <Slider label="陰影距離" value={Math.hypot(shadow.x, shadow.y)} min={0} max={0.4} neutral={SHADOW.y} onChange={(far) => onChange({ shadow: { ...shadow, ...castTo(shadow, far) } }, 'shadowFar')} onDone={e.settle} />
        </>
      )}
      <div className="line"><span>底色</span><Colors label="底色" value={background && plate.color} none={{ name: '沒有底色', run: () => onChange({ background: undefined }) }} onChange={(color) => onChange({ background: { ...(background ?? PLATE), color: joinColor(color, plate.alpha) } }, 'background')} /></div>
      {background && (
        <>
          <Slider label="底色濃度" value={plate.alpha} min={0.05} max={1} neutral={1} onChange={(alpha) => onChange({ background: { ...background, color: joinColor(plate.color, alpha) } }, 'backgroundAlpha')} onDone={e.settle} />
          <Slider label="底色圓角" value={background.radius} min={0} max={0.8} neutral={PLATE.radius} onChange={(radius) => onChange({ background: { ...background, radius } }, 'backgroundRadius')} onDone={e.settle} />
          <Slider label="底色大小" value={background.padding ?? BACKGROUND_PADDING} min={0.05} max={1} neutral={BACKGROUND_PADDING} onChange={(padding) => onChange({ background: { ...background, padding } }, 'backgroundPadding')} onDone={e.settle} />
        </>
      )}
      <div className="line"><span>對齊</span><Chips label="對齊" value={style.align} onChange={(align) => onChange({ align })} options={[{ value: 'left', name: '靠左' }, { value: 'center', name: '置中' }, { value: 'right', name: '靠右' }]} /></div>
      <Slider label="字距" value={style.letterSpacing} min={-0.1} max={0.5} neutral={0} onChange={(letterSpacing) => onChange({ letterSpacing }, 'spacing')} onDone={e.settle} />
      <Slider label="行距" value={style.lineHeight} min={0.9} max={2.2} step={0.05} neutral={1.3} show={(v) => v.toFixed(2)} onChange={(lineHeight) => onChange({ lineHeight }, 'line')} onDone={e.settle} />
    </>
  );
}
/** 樣式加動畫一次套用，文字內容和位置不變。 */
const TEMPLATES: { name: string; style: Partial<TextStyle>; in: string; out: string; loop?: string }[] = [
  { name: '大標題', style: { ...LOOKS[0].style, size: 0.16 }, in: 'zoom', out: 'fade' },
  { name: '可愛跳出', style: { ...LOOKS[4].style, size: 0.13 }, in: 'spin', out: 'shrink', loop: 'swing' },
  { name: '便條', style: { ...LOOKS[3].style, size: 0.08 }, in: 'down', out: 'down' },
  { name: '飄浮', style: { ...LOOKS[1].style, size: 0.12 }, in: 'fade', out: 'fade', loop: 'float' },
  { name: '角落說明', style: { ...LOOKS[2].style, size: 0.055 }, in: 'left', out: 'left' },
  { name: '呼吸光', style: { ...LOOKS[5].style, size: 0.13 }, in: 'zoom', out: 'fade', loop: 'breathe' },
];
function TextPanel() {
  const e = useEditor();
  const item = e.item as TextItem;
  const box = useRef<HTMLTextAreaElement>(null);
  // 剛加進來的文字先全選，直接打字就會取代。
  useEffect(() => { box.current!.focus(); if (box.current!.value === '輸入文字') box.current!.select(); }, []);
  return (
    <>
      <textarea className="field" rows={2} ref={box} value={item.text} aria-label="文字內容" onChange={(x) => e.editItem((i) => ({ ...i, text: x.target.value }) as TextItem, 'typing')} onBlur={e.settle} />
      <div className="line"><span>模板（樣式加動畫）</span><div className="chips">
        {TEMPLATES.map((t) => (
          <button key={t.name} className="chip" onClick={() => {
            const length = Math.min(0.5 * SECOND, item.duration / 3);
            e.editItem((i) => ({ ...i, style: { ...item.style, ...t.style }, animateIn: { id: t.in, duration: length }, animateOut: { id: t.out, duration: length }, animateLoop: t.loop ? { id: t.loop, duration: 1.8 * SECOND } : undefined }) as TextItem);
            e.player?.seek(item.start);
            void e.player?.play();
          }}>{t.name}</button>
        ))}
      </div></div>
      <Styling style={item.style} onChange={(s, tag) => e.editItem((i) => ({ ...i, style: { ...item.style, ...s } }) as TextItem, tag)} />
    </>
  );
}
function CaptionStyle() {
  const e = useEditor();
  const { group } = e;
  const several = captionTracks(e.project).length > 1;
  return (
    <>
      <GroupTabs />
      <p className="note">「{group.name}」的每一句會一起改。在預覽上拖動字幕可以改位置。</p>
      <div className="row">
        <button className="button small" onClick={() => e.show('position')}><Move size={16} />位置</button>
        {several && <button className="button small" onClick={() => { e.edit((p) => ({ ...p, tracks: p.tracks.map((t) => (t.kind === 'caption' ? { ...t, style: group.style } : t)) })); e.say('每一組都換成這個樣式了', { label: '復原', run: () => e.history.undo() }); }}>套用到全部組</button>}
      </div>
      <Styling style={group.style} onChange={(s, tag) => e.edit((p) => editCaptionTrack(p, group.id, { style: { ...group.style, ...s } }), tag)} />
    </>
  );
}

const STEPS: { id: CaptionStep; name: string }[] = [{ id: 'listen', name: '聽寫' }, { id: 'proofread', name: 'AI 校對' }, { id: 'edit', name: '編修' }];
function stepOf(e: Editor): CaptionStep {
  const any = act.captions(e).length > 0;
  const step = e.captionStep ?? (!any ? 'listen' : act.pendingAdvice(e).length ? 'proofread' : 'edit');
  return step === 'proofread' && (e.hasKey === false || !any) ? (any ? 'edit' : 'listen') : step;
}
/** 做字幕的三個階段，固定在面板最上面。AI 校對可以跳過，沒有金鑰時鎖住。 */
function CaptionSteps() {
  const e = useEditor();
  // 在這裡打開設定填好金鑰，關掉設定就要解鎖。
  useEffect(() => { void e.checkKey(); }, [e, e.dialog]);
  const step = stepOf(e);
  const go = (id: CaptionStep) => {
    if (id === 'proofread' && !e.hasKey) e.say('填了 Claude 金鑰才能用 AI 校對', { label: '填金鑰', run: () => e.openDialog('settings') });
    else if (id === 'proofread' && !act.captions(e).length) e.say('要先有字幕才能校對');
    else e.showCaptions(id);
  };
  return (
    <ol className="steps" aria-label="做字幕的階段">
      {STEPS.map(({ id, name }, i) => {
        const locked = id === 'proofread' && !e.hasKey;
        return (
          <li key={id}>
            <button className={step === id ? 'on' : ''} aria-current={step === id ? 'step' : undefined} aria-disabled={locked || (id === 'proofread' && !act.captions(e).length)} onClick={() => go(id)}>
              <i>{locked ? <Lock size={12} /> : i + 1}</i>{name}
            </button>
          </li>
        );
      })}
    </ol>
  );
}
function CaptionPanel() {
  const e = useEditor();
  const count = act.captions(e).length;
  const step = stepOf(e);
  return <><Groups />{step === 'listen' ? <Listen count={count} /> : step === 'proofread' ? <Proofread count={count} /> : <CaptionList key={e.group.id} />}</>;
}

/** 切換現在要處理哪一組。只有一組又是空的時候不用選。 */
function GroupTabs() {
  const e = useEditor();
  const all = captionTracks(e.project);
  if (all.length === 1 && !act.captions(e).length) return null;
  return (
    <div className="chips" role="radiogroup" aria-label="字幕組">
      {all.map((t) => (
        <button key={t.id} role="radio" aria-checked={t.id === e.group.id} className={`chip group-tab${t.id === e.group.id ? ' on' : ''}`} onClick={() => e.setGroup(t.id)}>
          {t.hidden && <EyeOff size={14} />}<span>{t.name}</span><small>{act.captions(e, t.id).length}</small>
        </button>
      ))}
      {all.length < MAX_CAPTION_TRACKS && <button className="chip" aria-label="加一組空的字幕" onClick={() => act.addGroup(e)}><Plus size={16} /></button>}
    </div>
  );
}
function Groups() {
  const e = useEditor();
  const [renaming, setRenaming] = useState(false);
  const { group } = e;
  if (captionTracks(e.project).length === 1 && !act.captions(e).length) return null;
  const change = (c: { name?: string; hidden?: boolean }) => e.edit((p) => editCaptionTrack(p, group.id, c));
  return (
    <div className="groups">
      <GroupTabs />
      <span className="caption-tools">
        <button aria-label="改這一組的名字" onClick={() => setRenaming(true)}><Pencil size={16} /></button>
        <button aria-label={group.hidden ? '顯示這一組' : '先藏起來，預覽和輸出都不會出現'} onClick={() => change({ hidden: !group.hidden || undefined })}>{group.hidden ? <EyeOff size={16} /> : <Eye size={16} />}</button>
        <button aria-label="刪掉這一組" onClick={() => act.deleteGroup(e)}><Trash2 size={16} /></button>
      </span>
      {renaming && <Rename name={group.name} onClose={() => setRenaming(false)} onSave={(name) => { change({ name }); setRenaming(false); }} />}
    </div>
  );
}

function Listen({ count }: { count: number }) {
  const e = useEditor();
  return (
    <>
      <p className="note">{count ? `「${e.group.name}」已經有 ${count} 句。再產生或匯入時，會問要多加一組還是換掉。` : '聽影片裡說的話，寫成一句一句對好時間的字幕。想只聽某一條音軌，點那條音軌再按「聽寫字幕」。'}</p>
      <div className="row">
        <button className="button small primary" onClick={() => e.openDialog('recognize')}><AudioLines size={17} />自動產生</button>
        <button className="button small" onClick={() => void act.importSrt(e)}><Upload size={16} />匯入 SRT</button>
      </div>
    </>
  );
}

function Proofread({ count }: { count: number }) {
  const e = useEditor();
  const [words, setWords] = useState(() => readSettings().words);
  if (act.pendingAdvice(e).length) return <AdviceList />;
  return (
    <>
      <p className="note">把 {count} 句字幕的文字送給 Claude 找出聽錯的字。只給建議，要不要改由你決定；影片和聲音不會送出去。</p>
      <label className="line">常用的人名、地名（用逗號隔開）<input className="field" value={words} placeholder="例如：小魚，阿嬤，七星潭" onChange={(x) => { setWords(x.target.value); saveSettings({ words: x.target.value }); }} /></label>
      <div className="row">
        <button className="button small primary" disabled={!!e.job} onClick={() => void act.proofreadCaptions(e, words)}><SpellCheck size={17} />開始校對</button>
        <button className="button small" onClick={() => e.showCaptions('edit')}>跳過，直接編修</button>
      </div>
    </>
  );
}

function CaptionList() {
  const e = useEditor();
  const { project, group } = e;
  const list = useMemo(() => captionsIn(project, group.id), [project, group.id]);
  const current = useMoment((time) => list.find((c) => time >= c.start && time < c.start + c.duration)?.id);
  const [focus, setFocus] = useState<string>();
  const { marked } = e;
  const rows = useMemo(() => list.map((c, i) => <CaptionRow key={c.id} c={c} current={c.id === current} marked={marked.has(c.id)} focused={c.id === focus} last={i === list.length - 1} onFocus={setFocus} />), [list, current, marked, focus]);
  return (
    <>
      <div className="row">
        <button className="button small" onClick={() => setFocus(act.addCaption(e))}><Plus size={17} />加一句</button>
        {!!list.length && <button className="button small" onClick={() => e.show('captionStyle')}>樣式</button>}
        {!!list.length && <button className="button small" onClick={() => e.show('position')}><Move size={16} />位置</button>}
        {!!list.length && <button className="button small" onClick={() => void act.exportSrt(e)}><Download size={16} />匯出 SRT</button>}
        {!!list.length && (e.marked.size
          ? <><button className="button small" onClick={() => e.mark([])}>取消選取</button><button className="button small danger" onClick={() => act.remove(e)}><Trash2 size={16} />刪除 {e.marked.size} 個</button></>
          : <button className="button small" onClick={() => act.markCaptions(e)}>全選</button>)}
      </div>
      {!list.length && <p className="note">還沒有字幕。把播放線移到要的地方，按「加一句」自己打。</p>}
      <ol className="caption-list">{rows}</ol>
    </>
  );
}
/** 字幕可能有上千句，改一句、換一句都只重畫有變的那幾列，所以不訂閱編輯器。 */
const CaptionRow = memo(function CaptionRow({ c, current, marked, focused, last, onFocus }: { c: CaptionItem; current: boolean; marked: boolean; focused: boolean; last: boolean; onFocus(id: string): void }) {
  const e = useContext(EditorContext)!;
  const row = useRef<HTMLLIElement>(null);
  useEffect(() => { if (current && !document.activeElement?.matches('.caption-list textarea')) row.current?.scrollIntoView({ block: 'nearest' }); }, [current]);
  const edit = (text: string) => e.editItem((i) => ({ ...i, text }) as CaptionItem, `caption${c.id}`, c.id);
  return (
    <li ref={row} className={`${current ? 'on' : ''}${marked ? ' marked' : ''}`}>
      <button className="caption-time" data-tip="跳到這一句" aria-label={`跳到 ${clock(c.start, true)}`} onClick={() => { e.player?.pause(); e.player?.seek(c.start); }}>{clock(c.start, true)}</button>
      <textarea rows={1} value={c.text} placeholder="輸入字幕" autoFocus={focused} aria-label="字幕內容"
        onFocus={() => { onFocus(c.id); e.player?.pause(); if (!current) e.player?.seek(c.start); }} onBlur={e.settle}
        onChange={(x) => edit(x.target.value.replaceAll('\n', ''))}
        onKeyDown={(x) => {
          if (x.key !== 'Enter' || x.nativeEvent.isComposing) return;
          x.preventDefault();
          (x.currentTarget.closest('li')?.nextElementSibling?.querySelector('textarea') as HTMLTextAreaElement | null)?.focus();
        }} />
      {focused && (
        <span className="caption-tools">
          {c.original && c.original !== c.text && <button aria-label={`還原成「${c.original}」`} data-tip={`還原成校對前的「${c.original}」`} onPointerDown={(x) => x.preventDefault()} onClick={() => edit(c.original!)}><RotateCcw size={16} /></button>}
          <button aria-label="從游標切開" onPointerDown={(x) => { x.preventDefault(); const box = x.currentTarget.closest('li')!.querySelector('textarea')!; act.splitCaption(e, c.id, box.selectionStart); }}><Scissors size={16} /></button>
          <button aria-label="和下一句合併" disabled={last} onClick={() => act.mergeCaption(e, c.id)}><Merge size={16} /></button>
          <button aria-label="刪除這句" onClick={() => e.edit((p) => ({ ...p, items: p.items.filter((i) => i.id !== c.id) }))}><Trash2 size={16} /></button>
        </span>
      )}
    </li>
  );
});

/** 逐句列出原句、改法和理由。預設都不選，選了才會改。 */
function AdviceList() {
  const e = useEditor();
  const list = act.pendingAdvice(e);
  const picked = list.filter((c) => e.picks[c.id]).length;
  return (
    <>
      <div className="advice-bar">
        <button className="button small primary" onClick={() => act.applyAdvice(e)}>{picked ? `套用選的 ${picked} 句` : '都保留原句'}</button>
        <button className="button small" onClick={() => e.setPicks(picked === list.length ? {} : Object.fromEntries(list.map((c) => [c.id, e.picks[c.id] ?? c.advice.options[0]])))}>{picked === list.length ? '全部不選' : '全部採用'}</button>
      </div>
      <ol className="advice-list">
        {list.map((c) => (
          <li key={c.id}>
            <button className="advice-time" data-tip="從這一句開始播放" aria-label={`從 ${clock(c.start, true)} 播放`} onClick={() => { e.player?.seek(c.start); void e.player?.play(); }}><Play size={14} />{clock(c.start, true)}</button>
            <p className="advice-from">{c.text}</p>
            <div role="group" aria-label={`「${c.text}」的改法`}>
              {c.advice.options.map((o) => {
                const on = e.picks[c.id] === o;
                return <button key={o} className={on ? 'advice-option on' : 'advice-option'} aria-pressed={on} onClick={() => { const { [c.id]: _, ...rest } = e.picks; e.setPicks(on ? rest : { ...rest, [c.id]: o }); }}><i>{on && <Check size={13} strokeWidth={3.5} />}</i>{o}</button>;
              })}
            </div>
            <p className="note">{c.advice.reason}</p>
          </li>
        ))}
      </ol>
    </>
  );
}

function Effects() {
  const e = useEditor();
  const item = e.item?.type === 'effect' ? e.item : undefined;
  return (
    <>
      <Chips label="特效" value={item?.effectId} options={Object.entries(EFFECTS).map(([value, x]) => ({ value, name: x.name }))}
        onChange={(effectId) => (item ? e.editItem((i) => ({ ...i, effectId }) as typeof item) : act.addEffect(e, effectId))} />
      {item ? <Slider label="強度" value={item.strength} min={0} max={1} neutral={0.8} onChange={(strength) => e.editItem((i) => ({ ...i, strength }) as typeof item, 'effect')} onDone={e.settle} /> : <p className="note">選一個特效，會從播放線的位置加進去，長度可以在時間軸上拉。</p>}
    </>
  );
}

const RATIOS: { value: Ratio; name: string; shape: number }[] = [
  { value: 'original', name: '原比例', shape: 0 }, { value: '9:16', name: '9:16', shape: 9 / 16 }, { value: '16:9', name: '16:9', shape: 16 / 9 }, { value: '1:1', name: '1:1', shape: 1 },
  { value: '4:5', name: '4:5', shape: 4 / 5 }, { value: '3:4', name: '3:4', shape: 3 / 4 }, { value: '4:3', name: '4:3', shape: 4 / 3 },
];
function Canvas() {
  const e = useEditor();
  const { ratio, background } = e.project.canvas;
  const set = (c: Partial<Project['canvas']>, tag?: string) => e.edit((p) => ({ ...p, canvas: { ...p.canvas, ...c } }), tag);
  return (
    <>
      <div className="ratios" role="radiogroup" aria-label="比例">
        {RATIOS.map((r) => (
          <button key={r.value} role="radio" aria-checked={r.value === ratio} className={r.value === ratio ? 'on' : ''} onClick={() => set({ ratio: r.value })}>
            <i className={r.shape ? '' : 'auto'} style={r.shape ? { width: r.shape >= 1 ? 30 : 30 * r.shape, height: r.shape >= 1 ? 30 / r.shape : 30 } : undefined} />{r.name}
          </button>
        ))}
      </div>
      <div className="line"><span>空白的地方</span><Chips label="背景" value={background.type} options={[{ value: 'color', name: '顏色' }, { value: 'blur', name: '模糊畫面' }]} onChange={(t) => set({ background: t === 'blur' ? { type: 'blur', amount: 0.7 } : { type: 'color', color: '#000000' } })} /></div>
      {background.type === 'color'
        ? <Colors label="背景顏色" value={background.color} onChange={(color) => set({ background: { type: 'color', color } }, 'bg')} />
        : <Slider label="模糊程度" value={background.amount} min={0.1} max={2} neutral={0.7} onChange={(amount) => set({ background: { type: 'blur', amount } }, 'bg')} onDone={e.settle} />}
    </>
  );
}

function LayerPanel() {
  const e = useEditor();
  const item = e.item;
  if (item?.type !== 'overlay') return null;
  return (
    <>
      <Slider label="不透明度" value={item.clip.transform.opacity} min={0} max={1} neutral={1} onChange={(opacity) => e.editClip({ transform: { ...item.clip.transform, opacity } }, 'opacity')} onDone={e.settle} />
      <Chips label="混合" value={item.blend} onChange={(blend) => e.editItem((i) => ({ ...i, blend }) as typeof item)}
        options={[{ value: 'normal', name: '正常' }, { value: 'screen', name: '濾色（去黑底）' }, { value: 'multiply', name: '色彩增值（去白底）' }, { value: 'add', name: '加亮' }]} />
    </>
  );
}

const BODIES: Record<NonNullable<PanelName>, () => ReactNode> = {
  more: More, speed: Speed, volume: Volume, filter: Filter, adjust: Adjusting, animate: Animate, transition: Transition, text: TextPanel,
  captions: CaptionPanel, captionStyle: CaptionStyle, effects: Effects, canvas: Canvas, layer: LayerPanel, stickers: StickerPanel, sounds: SoundPanel, record: RecordPanel, themes: ThemePanel, keyframes: KeyframePanel, cutout: CutoutPanel, beauty: Beautify, doodle: DoodlePanel, cover: CoverPanel, enhance: EnhancePanel, position: PositionPanel,
};
