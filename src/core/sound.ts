import { type AudioItem, type Clip, type Micros, type OverlayItem, type Project, SECOND, defaultTransform } from './model';
import { layout } from './timeline';

/**
 * 影片自己的聲音，在時間軸上是一條音軌。它不另外存，直接從影片片段算出來，
 * 所以切開、修剪、換順序都一定和畫面對得上；使用者拖動它時才變成獨立的一段（見 detachSound）。
 */
export interface LinkedSound { clip: Clip; start: Micros; duration: Micros; /** 和下一段重疊的轉場長度。 */ overlap: Micros }

const audible = (p: Project, c: Clip) => !c.muted && !c.reverse && c.freezeAt === undefined && !!p.media[c.mediaId]?.hasAudio;
export const clipSounds = (p: Project): LinkedSound[] =>
  layout(p.clips).filter((s) => audible(p, s.clip)).map((s) => ({ clip: s.clip, start: s.start, duration: s.end - s.start, overlap: s.transition }));
export const overlaySounds = (p: Project): LinkedSound[] =>
  p.items.filter((i): i is OverlayItem => i.type === 'overlay' && audible(p, i.clip)).map((i) => ({ clip: i.clip, start: i.start, duration: i.duration, overlap: 0 }));
export const linkedSound = (p: Project, clipId: string): LinkedSound | undefined => [...clipSounds(p), ...overlaySounds(p)].find((s) => s.clip.id === clipId);

/** 只留下聲音要用的部分。 */
export const soundItem = (s: LinkedSound, id: string): AudioItem => ({
  id, type: 'voice', start: s.start, duration: s.duration,
  clip: {
    ...s.clip, id: `${id}-sound`, transform: defaultTransform(), keyframes: [], adjust: {},
    animateIn: undefined, animateOut: undefined, filter: undefined, cutout: undefined, beauty: undefined, transition: undefined, before: undefined,
  },
});
export const muteClip = (p: Project, clipId: string): Project => ({
  ...p,
  clips: p.clips.map((c) => (c.id === clipId ? { ...c, muted: true } : c)),
  items: p.items.map((i) => (i.type === 'overlay' && i.clip.id === clipId ? { ...i, clip: { ...i.clip, muted: true } } : i)),
});
/** 把影片的聲音拉出來變成獨立的一段，影片本身靜音。 */
export function detachSound(p: Project, clipId: string, id: string, change: (i: AudioItem) => AudioItem = (i) => i): Project {
  const sound = linkedSound(p, clipId);
  if (!sound) return p;
  const muted = muteClip(p, clipId);
  return { ...muted, items: [...muted.items, change(soundItem(sound, id))] };
}

/** 可以拿來聽寫的聲音。usual 是沒有特別選的時候會聽的。 */
export interface SoundSource { id: string; name: string; usual: boolean }
const CLIPS = 'clips';
export const sourceOf = (p: Project, i: AudioItem | OverlayItem): string => {
  const media = p.media[i.clip.mediaId];
  if (i.type === 'overlay') return 'overlay';
  // 從影片拉出來的聲音還是算影片的聲音。
  if (i.type === 'voice') return media?.kind === 'video' ? CLIPS : 'voice';
  return `music:${media?.location}`;
};
const soundItems = (p: Project) => p.items.filter((i): i is AudioItem | OverlayItem => 'clip' in i && !i.clip.muted && !i.clip.reverse && !!p.media[i.clip.mediaId]?.hasAudio);
export function soundSources(p: Project): SoundSource[] {
  const items = soundItems(p);
  const has = (id: string) => items.some((i) => sourceOf(p, i) === id);
  const detached = has(CLIPS);
  const out: SoundSource[] = [];
  if (clipSounds(p).length || detached) out.push({ id: CLIPS, name: '影片的聲音', usual: p.originalSound || detached });
  if (has('voice')) out.push({ id: 'voice', name: '旁白', usual: true });
  if (has('overlay')) out.push({ id: 'overlay', name: '畫中畫的聲音', usual: false });
  // 幾秒的音效裡不會有人說話。
  const music = new Map(items.filter((i) => i.type === 'music' && i.duration >= 3 * SECOND).map((i) => [sourceOf(p, i), p.media[i.clip.mediaId].name]));
  const alone = !out.some((s) => s.usual);
  for (const [id, name] of music) out.push({ id, name, usual: alone });
  return out;
}
export const usualSources = (p: Project): string[] => soundSources(p).filter((s) => s.usual).map((s) => s.id);

/** 只留下要聽的聲音，音量拉回正常。時間和時間軸一致。 */
export function speechOnly(p: Project, keep: string[] = usualSources(p)): Project {
  const plain = (c: Clip): Clip => ({ ...c, volume: 1, fadeIn: 0, fadeOut: 0 });
  return {
    ...p, originalSound: true,
    clips: p.clips.map((c) => (keep.includes(CLIPS) ? plain(c) : { ...c, muted: true })),
    items: soundItems(p).filter((i) => keep.includes(sourceOf(p, i))).map((i) => ({ ...i, clip: plain(i.clip) })),
  };
}
