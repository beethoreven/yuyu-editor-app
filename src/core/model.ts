import type { Beauty } from './face';

/** 所有時間都是整數微秒，和 WebCodecs 的時間戳同一個單位。 */
export type Micros = number;
export const SECOND = 1_000_000;
export const FORMAT = 'yuyu-editor';
export const VERSION = 3;

export type Ratio = 'original' | '1:1' | '4:5' | '4:3' | '3:4' | '16:9' | '9:16';

export interface Media {
  id: string;
  kind: 'video' | 'image' | 'audio';
  name: string;
  /** 平台自己的位置：電腦是檔案路徑，Android 是 content URI。專案資料夾內的檔案用 project: 開頭。 */
  location: string;
  size: number;
  duration: Micros;
  width: number;
  height: number;
  hasAudio: boolean;
}

/** x、y 是中心點相對畫面的位置（0.5 是正中間），scale 1 是剛好放進畫面。 */
export interface Transform {
  x: number;
  y: number;
  scale: number;
  rotation: number;
  opacity: number;
  flip: boolean;
}
export type Animatable = 'x' | 'y' | 'scale' | 'rotation' | 'opacity';
/** time 從片段在時間軸上的開頭算起。 */
export interface Keyframe { time: Micros; values: Partial<Record<Animatable, number>> }

export interface Motion { id: string; duration: Micros }
export interface Adjust {
  brightness: number; contrast: number; saturation: number; exposure: number; temperature: number;
  tint: number; sharpness: number; highlights: number; shadows: number; vignette: number;
}

/** 去背：location 是算好的人像遮罩，對應素材從 from 開始的那一段。 */
export interface Cutout {
  location: string; from: Micros; to: Micros;
  mode: 'remove' | 'color' | 'image' | 'blur' | 'dim' | 'mono' | 'outline';
  color: string;
  imageId?: string;
  /** 邊緣往內縮或往外擴。 */
  edge: number;
}
export const CUTOUT_MODES: Record<Cutout['mode'], string> = { remove: '去掉背景', color: '換成顏色', image: '換成圖片', blur: '背景模糊', dim: '背景變暗', mono: '背景黑白', outline: '人像描邊' };

export interface Sound { volume: number; muted: boolean; fadeIn: Micros; fadeOut: Micros }

export interface Clip extends Sound {
  id: string;
  mediaId: string;
  /** 使用素材的哪一段。照片從 0 開始。 */
  in: Micros;
  out: Micros;
  speed: number;
  keepPitch: boolean;
  reverse: boolean;
  /** 定格：整段都停在素材的這個時間。 */
  freezeAt?: Micros;
  transform: Transform;
  keyframes: Keyframe[];
  animateIn?: Motion;
  animateOut?: Motion;
  filter?: { id: string; strength: number };
  adjust: Partial<Adjust>;
  cutout?: Cutout;
  beauty?: Beauty;
  /** 接到下一個片段的轉場。兩段會重疊這麼長的時間。 */
  transition?: Motion;
  /** 套用主題之前的濾鏡和轉場，恢復原本的樣子時用。 */
  before?: { filter?: Clip['filter']; transition?: Motion };
}

interface Placed { id: string; start: Micros; duration: Micros }
/** track 是放在哪一條軌道；剛加進來還沒有，由 arrange 安排。聲音沒有上下層，不用軌道。 */
interface OnTrack extends Placed { track?: string }

export interface TextStyle {
  font: string; size: number; color: string;
  stroke?: { color: string; width: number };
  shadow?: { color: string; blur: number; x: number; y: number };
  /** padding 是文字到底色邊緣的距離，沒寫是 BACKGROUND_PADDING。 */
  background?: { color: string; radius: number; padding?: number };
  align: 'left' | 'center' | 'right';
  letterSpacing: number;
  lineHeight: number;
}
/** 陰影和底色的長度都以字的大小為 1。 */
export const BACKGROUND_PADDING = 0.35;
/** 陰影最遠會畫到離字多遠。 */
export const shadowReach = (s: TextStyle): number => (s.shadow ? Math.max(Math.abs(s.shadow.x), Math.abs(s.shadow.y)) + s.shadow.blur : 0);
interface Visual { transform: Transform; keyframes: Keyframe[]; animateIn?: Motion; animateOut?: Motion; animateLoop?: Motion }

export interface TextItem extends OnTrack, Visual { type: 'text'; text: string; style: TextStyle }
/** AI 對一句字幕的建議。from 是當時的文字，之後自己改過就不再適用。 */
export interface Advice { from: string; options: string[]; reason: string }
/** 沒有自己的 style 就用整組字幕共用的樣式。original 是採用建議前的文字；declined 是看過但沒採用的改法，不再重複建議。 */
export interface CaptionItem extends OnTrack { type: 'caption'; text: string; original?: string; advice?: Advice; declined?: string[]; style?: TextStyle }
export interface StickerItem extends OnTrack, Visual { type: 'sticker'; assetId: string }
export interface EffectItem extends OnTrack { type: 'effect'; effectId: string; strength: number }
export interface OverlayItem extends OnTrack { type: 'overlay'; clip: Clip; blend: string }
export interface AudioItem extends Placed { type: 'music' | 'voice'; clip: Clip }
/** 坐標是從哪一點量的：九宮格的其中一點。 */
export type Anchor = 'topleft' | 'top' | 'topright' | 'left' | 'center' | 'right' | 'bottomleft' | 'bottom' | 'bottomright';
export type TrackKind = 'effect' | 'overlay' | 'sticker' | 'text' | 'caption';
/** 一組字幕就是一條軌道，共用樣式和位置。每句長短不同，position 是 anchor 那一點的位置，換句子才不會跑掉。 */
export interface CaptionTrack { id: string; kind: 'caption'; name: string; style: TextStyle; position: { x: number; y: number }; anchor: Anchor; hidden?: boolean; /** 套用主題之前的樣式。 */ before?: TextStyle }
export type Track = { id: string; kind: Exclude<TrackKind, 'caption'> } | CaptionTrack;
export type Item = TextItem | CaptionItem | StickerItem | EffectItem | OverlayItem | AudioItem;

export interface Project {
  format: typeof FORMAT;
  version: typeof VERSION;
  id: string;
  name: string;
  createdAt: string;
  modifiedAt: string;
  canvas: { ratio: Ratio; background: { type: 'color'; color: string } | { type: 'blur'; amount: number } };
  originalSound: boolean;
  media: Record<string, Media>;
  /** 主軌：片段一個接一個，位置由順序決定，不會有空隙。 */
  clips: Clip[];
  items: Item[];
  /** 看得到的東西一條一條疊在影片上，後面的蓋住前面的。 */
  tracks: Track[];
  /** 最近套用的主題。 */
  theme?: string;
  /** 使用者自己匯入的字型和濾鏡，檔案放在專案資料夾。 */
  fonts?: { family: string; name: string; location: string }[];
  luts?: { id: string; name: string; location: string }[];
  cover?: { type: 'frame'; time: Micros } | { type: 'image'; mediaId: string };
}

/** 字幕預設的下緣中間：橫式在第 990、直式在第 1760 個像素，都是整數。 */
export const captionSpot = (): Pick<CaptionTrack, 'position' | 'anchor'> => ({ position: { x: 0.5, y: 11 / 12 }, anchor: 'bottom' });

export const newId = (): string => crypto.randomUUID();

export const defaultTransform = (): Transform => ({ x: 0.5, y: 0.5, scale: 1, rotation: 0, opacity: 1, flip: false });
export const defaultTextStyle = (): TextStyle => ({
  font: 'jf-openhuninn', size: 0.06, color: '#ffffff', stroke: { color: '#000000', width: 0.08 },
  align: 'center', letterSpacing: 0, lineHeight: 1.3,
});

export function newProject(name: string, now = new Date()): Project {
  const stamp = now.toISOString();
  return {
    format: FORMAT, version: VERSION, id: newId(), name, createdAt: stamp, modifiedAt: stamp,
    canvas: { ratio: 'original', background: { type: 'color', color: '#000000' } },
    originalSound: true, media: {}, clips: [], items: [],
    tracks: [{ id: newId(), kind: 'caption', name: '字幕 1', style: defaultTextStyle(), ...captionSpot() }],
  };
}

export const IMAGE_DURATION = 3 * SECOND;

export function newClip(media: Media): Clip {
  return {
    id: newId(), mediaId: media.id, in: 0, out: media.kind === 'image' ? IMAGE_DURATION : media.duration,
    speed: 1, keepPitch: true, reverse: false, volume: 1, muted: false, fadeIn: 0, fadeOut: 0,
    transform: defaultTransform(), keyframes: [], adjust: {},
  };
}
