import {
  AudioLines, Brush, Crosshair, Diamond, ImageUp, PersonStanding, ScanFace, UserRound, Image, Mic, Smile, SwatchBook, VolumeOff,
  ArrowLeftToLine, ArrowRightToLine, Captions, ClipboardPaste, Copy, FlipHorizontal2, Gauge, ImagePlus, Layers, LayoutGrid, type LucideIcon, MoreHorizontal, Move, Music2, Palette, PauseCircle, Ratio,
  Rewind, RotateCw, Scissors, SlidersHorizontal, Sparkles, Trash2, Type, Undo, Volume2, Wand2, X,
} from 'lucide-react';
import { defaultTransform } from '../core/model';
import * as act from './actions';
import { canPaste, copy as copyOut, paste as pasteIn } from './clipboard';
import { type Editor, type PanelName, useEditor } from './store';

/** tip 是滑鼠停在上面時的說明，名字已經夠清楚就不用。 */
export interface Tool { name: string; tip?: string; icon: LucideIcon; run(e: Editor): void; panel?: PanelName; primary?: boolean; danger?: boolean }

const open = (panel: PanelName) => ({ panel, run: (e: Editor) => e.show(e.panel === panel ? undefined : panel) });
const captions: Tool = { name: '字幕', icon: Captions, ...open('captions') };
const EVERYTHING: Tool[] = [
  { name: '文字', icon: Type, run: act.addText, primary: true },
  { ...captions, primary: true },
  { name: '音樂', icon: Music2, ...open('sounds'), primary: true },
  { name: '貼紙', icon: Smile, ...open('stickers'), primary: true },
  { name: '特效', icon: Sparkles, ...open('effects'), primary: true },
  { name: '畫中畫', icon: Layers, run: (e) => void act.addOverlay(e) },
  { name: '比例', icon: Ratio, ...open('canvas') },
  { name: '主題', icon: SwatchBook, ...open('themes') },
  { name: '錄旁白', icon: Mic, ...open('record') },
  { name: '剪掉安靜', icon: VolumeOff, run: (e) => e.openDialog('silence') },
  { name: '畫筆', icon: Brush, ...open('doodle') },
  { name: '封面', icon: Image, ...open('cover') },
];
const split: Tool = { name: '分割', icon: Scissors, run: act.split, primary: true };
const copy: Tool = { name: '複製', icon: Copy, run: (e) => void copyOut(e), primary: true };
const paste: Tool = { name: '貼上', icon: ClipboardPaste, run: (e) => void pasteIn(e), primary: true };
const position: Tool = { name: '位置', icon: Move, ...open('position'), primary: true };
const remove: Tool = { name: '刪除', icon: Trash2, run: act.remove, primary: true, danger: true };
const speed: Tool = { name: '速度', icon: Gauge, ...open('speed') };
const volume: Tool = { name: '音量', icon: Volume2, ...open('volume') };
const listen: Tool = { name: '聽寫字幕', icon: AudioLines, run: (e) => e.openDialog('recognize'), primary: true };
const LOOK: Tool[] = [
  { name: '濾鏡', icon: Palette, ...open('filter'), primary: true },
  { name: '調色', icon: SlidersHorizontal, ...open('adjust') },
  { name: '動畫', icon: Wand2, ...open('animate') },
];
const beauty: Tool = { name: '美顏', icon: ScanFace, ...open('beauty') };
const cut: Tool = { name: '去背', icon: UserRound, ...open('cutout') };
const track: Tool = { name: '跟著目標', icon: Crosshair, run: (e) => void act.followTarget(e) };
const keys: Tool = { name: '關鍵影格', icon: Diamond, ...open('keyframes') };
const SHAPE: Tool[] = [
  { name: '左右翻轉', icon: FlipHorizontal2, run: (e) => e.editClip({ transform: { ...e.clip!.transform, flip: !e.clip!.transform.flip } }) },
  { name: '轉 90 度', icon: RotateCw, run: (e) => e.editClip({ transform: { ...e.clip!.transform, rotation: (Math.round(e.clip!.transform.rotation / 90) * 90 + 90) % 360 } }) },
  { name: '還原位置', icon: Undo, run: (e) => e.editClip({ transform: defaultTransform(), keyframes: [] }) },
];
const together: Tool = { name: '全部這樣擺', tip: '其他片段都換成這一段的位置、大小、角度和左右翻轉', icon: LayoutGrid, run: act.frameAll };

/** 複製過東西之後，不管有沒有選東西都能貼上。 */
export function toolsFor(e: Editor): Tool[] {
  const tools = pick(e);
  if (!canPaste()) return tools;
  const at = tools.findIndex((t) => t.name === '複製');
  return at < 0 ? [paste, ...tools] : tools.toSpliced(at + 1, 0, { ...paste, primary: tools[at].primary });
}
function pick(e: Editor): Tool[] {
  if (e.marked.size) return [
    { name: '取消選取', icon: X, run: (x) => x.mark([]), primary: true },
    ...(e.project.items.every((i) => !e.marked.has(i.id) || i.type === 'caption') ? [{ name: '字幕樣式', icon: Palette, ...open('captionStyle'), primary: true }] : []),
    copy,
    { ...remove, name: `刪除 ${e.marked.size} 個` },
  ];
  const s = e.selection;
  if (!s) return EVERYTHING;
  if (s.type === 'transition') return [{ name: '轉場', icon: Sparkles, ...open('transition'), primary: true }, remove];
  if (s.type === 'sound') return [{ ...volume, primary: true }, listen, split, copy, { ...remove, name: '拿掉聲音' }];
  const media = e.clip && e.project.media[e.clip.mediaId];
  if (s.type === 'clip') {
    const video = media?.kind === 'video' && e.clip?.freezeAt === undefined;
    return [
      split,
      { name: '刪左側', icon: ArrowLeftToLine, run: act.trimLeft, primary: true },
      { name: '刪右側', icon: ArrowRightToLine, run: act.trimRight, primary: true },
      captions,
      ...LOOK, beauty, cut, { name: '跟著人', icon: PersonStanding, run: (x: Editor) => void act.keepInFrame(x) }, ...(video ? [{ name: '修復畫質', icon: ImageUp, ...open('enhance') }, speed] : []), ...(video && media.hasAudio ? [volume] : []),
      ...(video ? [{ name: '倒放', icon: Rewind, run: (x: Editor) => x.editClip({ reverse: !x.clip!.reverse }) }, { name: '定格', icon: PauseCircle, run: act.freeze }] : []),
      ...SHAPE, ...(e.project.clips.length > 1 ? [together] : []), keys, { ...copy, primary: false }, remove,
    ];
  }
  switch (e.item?.type) {
    case 'text': return [{ name: '編輯文字', icon: Type, ...open('text'), primary: true }, position, { ...LOOK[2] }, split, track, keys, copy, remove];
    case 'sticker': return [position, { ...LOOK[2], primary: true }, track, keys, split, copy, remove];
    case 'caption': return [{ name: '字幕清單', icon: Captions, panel: 'captions', run: (x) => (x.panel === 'captions' ? x.show(undefined) : x.showCaptions('edit')), primary: true }, { name: '樣式', icon: Palette, ...open('captionStyle'), primary: true }, position, { ...split, primary: false }, copy, remove];
    case 'effect': return [{ name: '特效', icon: Sparkles, ...open('effects'), primary: true }, split, copy, remove];
    case 'overlay': return [position, split, { name: '疊加', icon: Layers, ...open('layer') }, ...LOOK, beauty, cut, track, ...(media?.kind === 'video' ? [speed] : []), ...(media?.hasAudio ? [volume] : []), ...SHAPE, keys, copy, remove];
    case 'music': case 'voice': return [{ ...volume, primary: true }, listen, split, speed, copy, remove];
    default: return [remove];
  }
}

export function Toolbar() {
  const e = useEditor();
  const tools = toolsFor(e);
  const empty = !e.project.clips.length;
  const extra = tools.some((t) => !t.primary);
  const button = (t: Tool) => (
    <button key={t.name} data-tip={t.tip} className={`tool${t.panel && t.panel === e.panel ? ' on' : ''}${t.danger ? ' danger' : ''}${t.primary ? '' : ' extra'}`} disabled={empty && t.icon !== ImagePlus} onClick={() => t.run(e)}>
      <t.icon size={23} strokeWidth={1.8} /><span>{t.name}</span>
    </button>
  );
  return (
    <nav className="toolbar" aria-label="工具">
      {tools.filter((t) => !t.danger).map(button)}
      {extra && <button className={`tool more${e.panel === 'more' ? ' on' : ''}`} onClick={() => e.show('more')}><MoreHorizontal size={23} /><span>更多</span></button>}
      {tools.filter((t) => t.danger).map(button)}
    </nav>
  );
}
