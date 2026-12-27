import { AudioLines, Blend, Captions, EyeOff, Layers, Link2, Mic, Music2, Plus, Smile, Sparkles, Type, Volume2, VolumeX, Wand2 } from 'lucide-react';
import { type CSSProperties, type MouseEvent, type PointerEvent, type ReactNode, memo, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { STICKERS } from '../assets/catalog';
import { type AudioItem, type Clip, type Item, type Keyframe, type Media, type Micros, type Project, SECOND, type Track, newId } from '../core/model';
import { type LinkedSound, clipSounds, detachSound, overlaySounds } from '../core/sound';
import { MIN_DURATION, type Slot, clipDuration, layout, moveClip, shiftItemKeys, snap, snapPoints, totalDuration, updateClip } from '../core/timeline';
import { captionTrackOf, captionTracks, isVisual, moveTrack } from '../core/tracks';
import { effectOf } from '../engine/looks';
import * as act from './actions';
import { clock } from './controls';
import { type Editor, EditorContext, useEditor } from './store';
import { PEAKS_PER_SECOND, useThumb, useWave } from './thumbs';

const TRACK = 56;
const RULER = 30;
/** 一條軌道連同間隔的高度，和樣式表一致。 */
const LANE = 37;
const ICONS = { text: Type, caption: Captions, sticker: Smile, effect: Sparkles, overlay: Layers };
const NAMES = { text: '文字', sticker: '貼紙', effect: '特效', overlay: '畫中畫' };

/** 看得到的範圍；left 是捲到哪裡，每 300 像素才更新一次。 */
interface View { left: number; width: number }
/** 畫面外前後各多畫這麼長，捲動時才不會看到空白。固定的長度，視窗再窄也一樣。 */
const AROUND = 2400;
/** 同一列不多的時候全部畫，不用挑。 */
const FEW = 100;
const nearby = (view: View, left: number, width: number) => left + width > view.left - view.width / 2 - AROUND && left < view.left + view.width / 2 + AROUND;
const widthOf = (duration: Micros, pixels: number) => Math.max(4, duration * pixels - 2);
/** 只拿編輯器，不跟著每次變動重畫。時間軸上的東西很多，要用的資料由時間軸傳進來，沒變的就不用重畫。 */
const useQuiet = () => useContext(EditorContext)!;

interface Row { id: string; start: Micros; duration: Micros }
/** 拖曳開始時每一段聲音在第幾列。放開才重排，不然越過別段時會跳到另一列。 */
export type Pins = ReadonlyMap<string, number>;
/** 聲音沒有上下層，時間不重疊的放在同一列。 */
export function rowsOf<T extends Row>(items: T[], pins?: Pins): T[][] {
  const rows: T[][] = [];
  if (pins) {
    const rest = new Map(items.map((i) => [i.id, i]));
    for (const [id, at] of pins) { const item = rest.get(id); if (item) { (rows[at] ??= []).push(item); rest.delete(id); } }
    return [...Array.from(rows, (r) => r ?? []), ...[...rest.values()].map((i) => [i])];
  }
  for (const item of [...items].sort((a, b) => a.start - b.start)) {
    const row = rows.find((r) => { const last = r.at(-1)!; return last.start + last.duration <= item.start; });
    if (row) row.push(item); else rows.push([item]);
  }
  return rows;
}
const ownSounds = (p: Project) => p.items.filter((i): i is AudioItem => !isVisual(i));
const overlayRows = (p: Project, pins?: Pins) => rowsOf(overlaySounds(p).map((s) => ({ ...s, id: s.clip.id })), pins);
/** added 是拖曳途中才會出現的那一段（從影片拉出來的聲音），先幫它留位置。 */
export function pinsOf(p: Project, added?: Row): Pins {
  const own: Row[][] = rowsOf(ownSounds(p));
  const pins = new Map<string, number>();
  for (const rows of [overlayRows(p), own]) for (const [at, row] of rows.entries()) for (const x of row) pins.set(x.id, at);
  if (added) {
    const free = own.findIndex((r) => r.every((x) => x.start + x.duration <= added.start || added.start + added.duration <= x.start));
    pins.set(added.id, free < 0 ? own.length : free);
  }
  return pins;
}
/** 橫的方向和 from 到 to 這一段重疊的項目。 */
const within = (items: Item[], from: number, to: number, pixels: number): string[] =>
  items.filter((i) => i.start * pixels < to && i.start * pixels + widthOf(i.duration, pixels) > from).map((i) => i.id);

/** 看得到的軌道，由上往下排，和畫面上誰蓋住誰一致。 */
function visualRows(p: Project): { track: Track; items: Item[] }[] {
  const on = Map.groupBy(p.items.filter(isVisual), (i) => (i.type === 'caption' ? captionTrackOf(p, i)?.id : i.track));
  return p.tracks.flatMap((track) => { const items = on.get(track.id); return items ? [{ track, items }] : []; }).reverse();
}

export function Timeline() {
  const e = useEditor();
  const scroll = useRef<HTMLDivElement>(null);
  const [zoom, setZoom] = useState(60);
  const [view, setView] = useState({ left: 0, width: 1000 });
  const pixels = zoom / SECOND;
  const { player, project } = e;
  const total = totalDuration(project);
  const expected = useRef(0);
  const looked = useRef(0);
  const look = (left: number) => {
    const step = Math.floor(left / 300) * 300;
    if (step === looked.current) return;
    looked.current = step;
    setView((v) => ({ ...v, left: step }));
  };

  useLayoutEffect(() => {
    const el = scroll.current!;
    const follow = () => {
      const left = (player?.time ?? 0) * pixels;
      if (Math.abs(el.scrollLeft - left) > 0.5) { el.scrollLeft = left; expected.current = el.scrollLeft; look(expected.current); }
    };
    follow();
    return player?.subscribe(follow);
  }, [player, pixels, total]);
  useLayoutEffect(() => {
    const el = scroll.current!;
    const watch = new ResizeObserver(() => setView((v) => ({ ...v, width: el.clientWidth })));
    watch.observe(el);
    return () => watch.disconnect();
  }, []);

  const scrolled = () => {
    const left = scroll.current!.scrollLeft;
    look(left);
    // 程式自己捲的不算使用者操作。
    if (Math.abs(left - expected.current) < 1.5 || player?.isPlaying) return;
    expected.current = left;
    player?.seek(left / pixels);
  };
  useEffect(() => {
    const el = scroll.current!;
    const wheel = (x: WheelEvent) => {
      if (x.ctrlKey || x.metaKey) { x.preventDefault(); setZoom((z) => Math.min(480, Math.max(6, z * Math.exp(-x.deltaY * 0.01)))); return; }
      player?.pause();
      if (!x.deltaX && x.deltaY && el.scrollHeight <= el.clientHeight) { x.preventDefault(); el.scrollLeft += x.deltaY; }
    };
    const touches = { distance: 0, zoom: 0 };
    const span = (t: TouchList) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
    const touch = (x: TouchEvent) => {
      // 片段浮起來時正在換順序，不能讓瀏覽器拿去捲動。
      if (el.dataset.lifting) { x.preventDefault(); return; }
      if (x.touches.length !== 2) { touches.distance = 0; player?.pause(); return; }
      x.preventDefault();
      if (!touches.distance) { touches.distance = span(x.touches); touches.zoom = zoomNow.current; }
      setZoom(Math.min(480, Math.max(6, (touches.zoom * span(x.touches)) / touches.distance)));
    };
    el.addEventListener('wheel', wheel, { passive: false });
    el.addEventListener('touchmove', touch, { passive: false });
    return () => { el.removeEventListener('wheel', wheel); el.removeEventListener('touchmove', touch); };
  }, [player]);
  const zoomNow = useRef(zoom);
  zoomNow.current = zoom;

  const [sorting, setSorting] = useState<{ id: string; x: number }>();
  const target = useRef(0);
  // 拖曳中的事件處理函式是按下那一刻建立的，要用參照才拿得到最新的狀態。
  const held = useRef<string>(undefined);
  const sort: OnSort = useCallback((state, done) => {
    if (!state && done && held.current) { const id = held.current; e.edit((p) => moveClip(p, id, target.current)); }
    held.current = state?.id;
    setSorting(state);
  }, [e]);
  const [pins, setPins] = useState<Pins>();
  const pin: Pin = useCallback((on, added) => { setPins(on ? pinsOf(e.project, added) : undefined); if (!on) released(); }, [e]);
  // 放開時還會有一次點擊，不能讓它把剛選好、剛拖好的取消。放開後換了列的話，那次點擊會落在空白處。
  const swept = useRef(false);
  const released = () => { swept.current = true; setTimeout(() => { swept.current = false; }); };
  /**
   * 滑鼠在空白處按住拖曳，框到的字幕、文字、貼紙和聲音一起選取；拖到邊緣會自動捲動。
   * 起點記在內容上，捲動後框的範圍才會跟著變大。手指拖曳是捲動，不框選。
   */
  const [frame, setFrame] = useState<{ x: number; y: number; width: number; height: number }>();
  const sweep = (x: PointerEvent<HTMLElement>) => {
    player?.pause();
    const at = x.target as HTMLElement;
    if (x.pointerType !== 'mouse' || x.button !== 0 || (at !== x.currentTarget && at.dataset.empty === undefined)) return;
    const el = scroll.current!;
    const content = el.firstElementChild!;
    const place = (cx: number, cy: number) => { const r = content.getBoundingClientRect(); return { x: cx - r.left, y: cy - r.top }; };
    const from = place(x.clientX, x.clientY);
    const kept = x.shiftKey || x.metaKey || x.ctrlKey ? [...e.marked] : [];
    const zero = content.querySelector('.rail')!.getBoundingClientRect().left - content.getBoundingClientRect().left;
    const last = { x: x.clientX, y: x.clientY };
    const stop = new AbortController();
    let timer: ReturnType<typeof setInterval> | undefined;
    const update = () => {
      const to = place(last.x, last.y);
      const box = { x: Math.min(from.x, to.x), y: Math.min(from.y, to.y), width: Math.abs(to.x - from.x), height: Math.abs(to.y - from.y) };
      setFrame(box);
      // 畫面外的項目沒有畫出來，所以左右用時間算；軌道只有幾條，上下直接量。
      const { top } = content.getBoundingClientRect();
      const hit = [...content.querySelectorAll<HTMLElement>('.lane[data-lane]')].flatMap((lane) => {
        const r = lane.getBoundingClientRect();
        const crossed = r.top - top < box.y + box.height && r.bottom - top > box.y;
        return crossed ? within(lanes.current.get(lane.dataset.lane!) ?? [], box.x - zero, box.x + box.width - zero, zoomNow.current / SECOND) : [];
      });
      const next = new Set([...kept, ...hit]);
      if (next.size !== e.marked.size || [...next].some((id) => !e.marked.has(id))) e.mark(next);
    };
    const end = () => {
      stop.abort();
      clearInterval(timer);
      if (!timer) return;
      setFrame(undefined);
      released();
      if (e.marked.size === 1) e.select({ type: 'item', id: [...e.marked][0] }, e.panel);
    };
    const on = <K extends keyof WindowEventMap>(type: K, f: (m: WindowEventMap[K]) => void) => window.addEventListener(type, f, { signal: stop.signal, capture: true });
    on('pointermove', (m) => {
      if (!(m.buttons & 1)) { end(); return; }
      last.x = m.clientX; last.y = m.clientY;
      if (!timer) {
        if (Math.hypot(m.clientX - x.clientX, m.clientY - x.clientY) < 5) return;
        timer = setInterval(() => {
          const r = el.getBoundingClientRect();
          const push = last.x < r.left + 40 ? -14 : last.x > r.right - 40 ? 14 : 0;
          if (push) { el.scrollLeft += push; update(); }
        }, 16);
      }
      update();
    });
    on('pointerup', end);
    on('pointercancel', end);
    on('blur', end);
  };
  const slots = useMemo(() => layout(project.clips), [project.clips]);
  const sounds = useMemo(() => clipSounds(project), [project]);
  const rows = useMemo(() => visualRows(project), [project]);
  const overlays = useMemo(() => overlayRows(project, pins), [project, pins]);
  const own = useMemo(() => rowsOf(ownSounds(project), pins), [project, pins]);
  const lanes = useRef(new Map<string, Item[]>());
  lanes.current = new Map([...rows.map((r): [string, Item[]] => [r.track.id, r.items]), ...own.map((items, i): [string, Item[]] => [`sound${i}`, items])]);
  // 選到的、正在拖的就算捲到畫面外也要留著。
  const chosen = e.selection?.id;
  const seen = <T,>(all: T[], read: (x: T) => Row): T[] => (all.length <= FEW ? all : all.filter((x) => {
    const { id, start, duration } = read(x);
    return id === chosen || id === sorting?.id || e.marked.has(id) || nearby(view, start * pixels, duration * pixels);
  }));
  const row = (items: Item[]) => seen(items, (i) => i).map((i) => (
    <LaneItem key={i.id} item={i} media={mediaOf(project, i)} selected={e.selection?.type === 'item' && chosen === i.id} marked={e.marked.has(i.id)} pixels={pixels} view={isVisual(i) ? undefined : view} pin={pin} />
  ));
  const linked = (items: LinkedSound[]) => seen(items, (x) => ({ id: x.clip.id, start: x.start, duration: x.duration })).map((x) => (
    <LinkedItem key={x.clip.id} clip={x.clip} start={x.start} duration={x.duration} overlap={x.overlap} media={project.media[x.clip.mediaId]} selected={e.selection?.type === 'sound' && chosen === x.clip.id} pixels={pixels} view={view} pin={pin} />
  ));
  const clips = seen(slots, (s) => ({ id: s.clip.id, start: s.start, duration: s.end - s.start }));
  useEffect(() => e.thumbs.retry());
  const [lift, setLift] = useState<{ id: string; from: number; to: number; dy: number }>();
  /** 上下拖軌道最左邊的把手，換誰蓋住誰。拖的時候只移動畫面，放開才真的換，事件掛在 window 才不會漏掉放開。 */
  const grab = (x: PointerEvent<HTMLElement>, id: string, from: number) => {
    x.stopPropagation();
    if (x.button !== 0) return;
    player?.pause();
    const [y, pointer] = [x.clientY, x.pointerId];
    const stop = new AbortController();
    let to = from;
    let moved = false;
    const end = (done: boolean) => {
      stop.abort();
      setLift(undefined);
      if (done && to !== from) e.edit((p) => moveTrack(p, id, rows[to].track.id));
      if (done && !moved && rows[from].track.kind === 'caption') { e.setGroup(id); e.showCaptions('edit'); }
    };
    const on = <K extends keyof WindowEventMap>(type: K, f: (m: WindowEventMap[K]) => void) => window.addEventListener(type, f, { signal: stop.signal, capture: true });
    on('pointermove', (m) => {
      if (m.pointerId !== pointer) return;
      if (m.pointerType === 'mouse' && !(m.buttons & 1)) { end(false); return; }
      const dy = m.clientY - y;
      if (!moved && Math.abs(dy) < 5) return;
      moved = true;
      to = Math.max(0, Math.min(rows.length - 1, from + Math.round(dy / LANE)));
      setLift({ id, from, to, dy: Math.max(-from * LANE, Math.min((rows.length - 1 - from) * LANE, dy)) });
    });
    on('pointerup', (m) => { if (m.pointerId === pointer) end(true); });
    on('pointercancel', (m) => { if (m.pointerId === pointer) end(false); });
    on('blur', () => end(false));
    on('keydown', (k) => { if (k.key === 'Escape') { k.stopPropagation(); end(false); } });
  };
  /** 被拖的那條跟著手走，經過的往旁邊讓一格。 */
  const shift = (i: number) => {
    if (!lift) return undefined;
    if (i === lift.from) return `translateY(${lift.dy}px)`;
    if (i > lift.from && i <= lift.to) return `translateY(${-LANE}px)`;
    return i < lift.from && i >= lift.to ? `translateY(${LANE}px)` : undefined;
  };
  // 選到的東西所在的軌道可能被捲到看不見的地方；影片軌固定看得到，要扣掉它佔的位置。
  useEffect(() => {
    const el = scroll.current!;
    const lane = el.querySelector('.item.on')?.closest('.lane');
    if (!lane) return;
    const [box, r] = [el.getBoundingClientRect(), lane.getBoundingClientRect()];
    const sound = lane.classList.contains('sound');
    const [top, bottom] = [box.top + RULER + (sound ? TRACK + 12 : 0), box.bottom - (sound ? 0 : TRACK + 12)];
    if (r.bottom > bottom) el.scrollTop += r.bottom - bottom; else if (r.top < top) el.scrollTop += r.top - top;
  }, [chosen, rows.length]);
  return (
    <section className="timeline" aria-label="時間軸">
      <div className="scroll" ref={scroll} onScroll={scrolled} onPointerDown={sweep} onClick={(x) => { if (!swept.current && (x.target as HTMLElement).dataset.empty !== undefined) e.select(undefined); }}>
        <div className="content" data-empty style={{ '--length': `${total * pixels}px` } as CSSProperties}>
          <Ruler zoom={zoom} total={total} view={view} onSeek={(t) => { player?.pause(); player?.seek(t); }} />
          {rows.map(({ track, items }, i) => (
            <div key={track.id} className={`track lane ${track.kind}${track.kind === 'caption' && track.hidden ? ' hidden' : ''}${lift?.id === track.id ? ' lifted' : ''}`} data-empty data-lane={track.id} style={{ transform: shift(i) }}>
              <LaneHead track={track} number={captionTracks(project).findIndex((t) => t.id === track.id) + 1} onGrab={(x) => grab(x, track.id, i)} />
              <div className="rail" data-empty>{row(items)}</div>
            </div>
          ))}
          <div className="track main" data-empty style={{ height: TRACK }}>
            <div className="rail" data-empty>
              {!!slots.length && (
                <button className="original" aria-pressed={project.originalSound} onClick={() => e.edit((p) => ({ ...p, originalSound: !p.originalSound }))}>
                  {project.originalSound ? <Volume2 size={18} /> : <VolumeX size={18} />}原聲
                </button>
              )}
              {clips.map((s) => <MainClip key={s.clip.id} slot={s} media={project.media[s.clip.mediaId]} selected={e.selection?.type === 'clip' && chosen === s.clip.id} pixels={pixels} view={view} onSort={sort} pin={pin} />)}
              {clips.filter((s) => s.index < slots.length - 1).map((s) => <Joint key={s.clip.id} slot={s} on={e.selection?.type === 'transition' && chosen === s.clip.id} pixels={pixels} />)}
            </div>
            {!!slots.length && <button className="add" aria-label="加入影片或照片" onClick={() => void act.addClips(e)}><Plus size={22} strokeWidth={2.6} /></button>}
          </div>
          {sounds.length > 0 && (
            <div className={`track lane sound linked${project.originalSound ? '' : ' hidden'}`} data-empty>
              <div className="rail" data-empty>{linked(sounds)}</div>
            </div>
          )}
          {overlays.map((items, i) => (
            <div key={`overlay${i}`} className="track lane sound linked" data-empty>
              <div className="rail" data-empty>{linked(items)}</div>
            </div>
          ))}
          {own.map((items, i) => (
            <div key={i} className="track lane sound" data-empty data-lane={`sound${i}`}>
              <div className="rail" data-empty>{row(items)}</div>
            </div>
          ))}
          {frame && <i className="frame" style={{ left: frame.x, top: frame.y, width: frame.width, height: frame.height }} />}
        </div>
      </div>
      {sorting && <Sorter clips={project.clips} id={sorting.id} x={sorting.x} target={target} />}
      <i className="playhead" />
    </section>
  );
}

/** 軌道最左邊的把手，捲動時固定在畫面上。 */
function LaneHead({ track, number, onGrab }: { track: Track; number: number; onGrab(x: PointerEvent<HTMLElement>): void }) {
  const Icon = ICONS[track.kind];
  const caption = track.kind === 'caption';
  const name = caption ? track.name : NAMES[track.kind];
  return (
    <button className="lane-head" aria-label={`${name}軌道`} data-tip={`${name}${caption && track.hidden ? '（藏起來了）' : ''}：上下拖，換誰蓋住誰`} onPointerDown={onGrab}>
      {caption && track.hidden ? <EyeOff size={15} /> : <Icon size={15} />}{caption && <b>{number}</b>}
    </button>
  );
}

function Ruler({ zoom, total, view, onSeek }: { zoom: number; total: number; view: View; onSeek(t: number): void }) {
  const step = [0.1, 0.5, 1, 2, 5, 10, 30, 60, 300].find((s) => s * zoom >= 64) ?? 600;
  const from = Math.max(0, Math.floor((view.left - view.width) / zoom / step));
  const to = Math.min(Math.floor(total / SECOND / step + 1e-6), Math.ceil((view.left + view.width + 300) / zoom / step));
  return (
    <div className="ruler"><div className="rail" onClick={(x) => onSeek(((x.clientX - x.currentTarget.getBoundingClientRect().left) / zoom) * SECOND)}>
      {Array.from({ length: Math.max(0, to - from + 1) }, (_, i) => (from + i) * step).map((s) => (
        <span key={s} style={{ left: s * zoom }}>{clock(Math.round(s * SECOND), step < 1)}</span>
      ))}
    </div></div>
  );
}

type OnSort = (state: { id: string; x: number } | undefined, done?: boolean) => void;
const TILE = 62;
/** 換順序時所有片段縮成一樣大的小方塊，再長的片段也只要移動一格。拖到邊緣會自動往那邊捲。 */
function Sorter({ clips, id, x, target }: { clips: Clip[]; id: string; x: number; target: { current: number } }) {
  const { project } = useQuiet();
  const box = useRef<HTMLDivElement>(null);
  const from = clips.findIndex((c) => c.id === id);
  const [origin, setOrigin] = useState<number>();
  const at = useRef(x);
  at.current = x;
  useLayoutEffect(() => {
    const { left, width } = box.current!.getBoundingClientRect();
    setOrigin(at.current - left - TILE / 2 - from * TILE);
    const timer = setInterval(() => {
      const p = at.current - left;
      const push = p < 44 ? 7 : p > width - 44 ? -7 : 0;
      if (push) setOrigin((o) => Math.min(width / 2, Math.max(width / 2 - clips.length * TILE, o! + push)));
    }, 16);
    return () => clearInterval(timer);
  }, [clips.length, from]);
  const left = box.current?.getBoundingClientRect().left ?? 0;
  const to = origin === undefined ? from : Math.min(clips.length - 1, Math.max(0, Math.round((x - left - origin - TILE / 2) / TILE)));
  target.current = to;
  return (
    <div className="sorter" ref={box}>
      {origin !== undefined && clips.map((c, i) => {
        const place = c.id === id ? x - left - TILE / 2 : origin + TILE * (i + (i > from && i <= to ? -1 : i < from && i >= to ? 1 : 0));
        return <Small key={c.id} media={project.media[c.mediaId]} second={(c.freezeAt ?? c.in) / SECOND} held={c.id === id} place={place} />;
      })}
    </div>
  );
}
const Small = memo(function Small({ media, second, held, place }: { media: Media | undefined; second: number; held: boolean; place: number }) {
  const url = useThumb(useQuiet().thumbs, media, second);
  return <i className={held ? 'held' : ''} style={{ transform: `translateX(${place}px)`, backgroundImage: url && `url(${url})` }} />;
});

/** 開始和結束拖曳時各呼叫一次，拖曳中聲音不換列。 */
type Pin = (on: boolean, added?: Row) => void;
const listen = (stop: AbortController) => <K extends keyof WindowEventMap>(type: K, f: (m: WindowEventMap[K]) => void) => window.addEventListener(type, f, { signal: stop.signal, capture: true });
/**
 * 按住拖曳，換算成時間差交給 move；放開才結束這一步復原，按 Esc 回到拖之前的樣子。
 * 事件掛在 window：很快移出、或東西在途中被換掉時，掛在它身上會收不到後面的移動和放開。
 */
function pull(e: Editor, x: PointerEvent<HTMLElement>, pixels: number, pin: Pin, move: (delta: number) => void, done?: () => void) {
  x.stopPropagation();
  x.preventDefault();
  if (x.button !== 0) return;
  const [from, pointer] = [x.clientX, x.pointerId];
  // 放開之後的那一次點擊才會算在它身上，不會點到空白處而取消選取。
  x.currentTarget.setPointerCapture(pointer);
  e.player?.pause();
  pin(true);
  const stop = new AbortController();
  let moved = false;
  const finish = (keep: boolean) => {
    stop.abort();
    e.settle();
    if (!keep && moved) e.history.undo();
    pin(false);
    done?.();
  };
  const on = listen(stop);
  on('pointermove', (m) => {
    if (m.pointerId !== pointer) return;
    if (m.pointerType === 'mouse' && !(m.buttons & 1)) { finish(true); return; }
    const before = e.project;
    move((m.clientX - from) / pixels);
    moved ||= e.project !== before;
  });
  on('pointerup', (m) => { if (m.pointerId === pointer) finish(true); });
  on('pointercancel', (m) => { if (m.pointerId === pointer) finish(true); });
  on('blur', () => finish(true));
  on('keydown', (k) => { if (k.key === 'Escape') { k.stopPropagation(); finish(false); } });
}

/** 頭尾的把手。 */
function Grips({ onStart, onEnd }: { onStart(x: PointerEvent<HTMLElement>): void; onEnd(x: PointerEvent<HTMLElement>): void }) {
  return <><span className="grip left" data-tip="往左右拖，改變開頭" onPointerDown={onStart} /><span className="grip right" data-tip="往左右拖，改變結尾" onPointerDown={onEnd} /></>;
}

/** 照片和定格可以任意拉長，影片受素材長度限制。 */
const limitOf = (c: Clip, m: Media | undefined) => (c.freezeAt !== undefined || m?.kind === 'image' ? 600 * SECOND : m?.duration ?? c.out);

const MainClip = memo(function MainClip({ slot, media, selected, pixels, view, onSort, pin }: { slot: Slot; media: Media | undefined; selected: boolean; pixels: number; view: View; onSort: OnSort; pin: Pin }) {
  const e = useQuiet();
  const { clip } = slot;
  const free = clip.freezeAt !== undefined || media?.kind === 'image';

  const trim = (side: 'start' | 'end') => (x: PointerEvent<HTMLElement>) => {
    const limit = limitOf(clip, media);
    const points = snapPoints(e.project, e.player?.time ?? 0, clip.id, slot.index);
    pull(e, x, pixels, pin, (delta) => {
      const snapped = side === 'end' ? snap(points, slot.end + delta, 8 / pixels) - slot.end : delta;
      const moved = Math.round(snapped * clip.speed);
      const least = Math.ceil(MIN_DURATION * clip.speed);
      // 倒放時，畫面上的開頭是素材的結尾。照片沒有開頭可剪，拉左邊也是改長度。
      if (free) e.edit((p) => updateClip(p, clip.id, { out: Math.min(limit, Math.max(clip.in + least, clip.out + (side === 'end' ? moved : -moved))) }), 'trim');
      else if ((side === 'start') !== clip.reverse) e.edit((p) => updateClip(p, clip.id, { in: Math.max(0, Math.min(clip.out - least, clip.in + (clip.reverse ? -moved : moved))) }), 'trim');
      else e.edit((p) => updateClip(p, clip.id, { out: Math.min(limit, Math.max(clip.in + least, clip.out + (clip.reverse ? -moved : moved))) }), 'trim');
    }, () => e.player?.seek(side === 'start' ? slot.start : (layout(e.project.clips)[slot.index]?.end ?? 1) - 1));
  };

  /**
   * 滑鼠直接拖、手指按住一下再拖，換順序；只有一段時沒有順序可換。
   * 事件掛在 window：很快移出片段時，移動和放開都不會送到片段上，掛在片段上會以為還按著。
   */
  const down = (x: PointerEvent<HTMLElement>) => {
    if (x.button !== 0 || e.project.clips.length < 2) return;
    const el = x.currentTarget;
    const [from, id, scroll] = [x.clientX, x.pointerId, el.closest<HTMLElement>('.scroll')!];
    const stop = new AbortController();
    let lift = false;
    const begin = () => { lift = true; scroll.dataset.lifting = '1'; if (el.isConnected) el.setPointerCapture(id); e.player?.pause(); onSort({ id: clip.id, x: from }); };
    const end = (done: boolean) => {
      clearTimeout(hold);
      delete scroll.dataset.lifting;
      stop.abort();
      if (lift) onSort(undefined, done);
    };
    const hold = x.pointerType === 'mouse' ? undefined : setTimeout(begin, 280);
    const on = <K extends keyof WindowEventMap>(type: K, f: (m: WindowEventMap[K]) => void) => window.addEventListener(type, f, { signal: stop.signal, capture: true });
    on('pointermove', (m) => {
      if (m.pointerId !== id) return;
      const mouse = m.pointerType === 'mouse';
      if (mouse && !(m.buttons & 1)) { end(false); return; }
      if (!lift) {
        if (Math.abs(m.clientX - from) < (mouse ? 10 : 6)) return;
        if (mouse) begin(); else { end(false); return; }
      }
      onSort({ id: clip.id, x: m.clientX });
    });
    on('pointerup', (m) => { if (m.pointerId === id) end(true); });
    on('pointercancel', (m) => { if (m.pointerId === id) end(false); });
    on('blur', () => end(false));
    on('keydown', (k) => { if (k.key === 'Escape' && lift) { k.stopPropagation(); end(false); } });
  };
  const width = (slot.end - slot.start - slot.transition) * pixels;
  return (
    <div
      className={`clip${selected ? ' on' : ''}`}
      style={{ left: slot.start * pixels, width: Math.max(2, width - 2) }}
      onPointerDown={down} onClick={() => { if (!selected) e.select({ type: 'clip', id: clip.id }); }}
    >
      <Strip clip={clip} media={media} left={slot.start * pixels} width={width} pixels={pixels} view={view} />
      {(clip.speed !== 1 || clip.reverse || clip.freezeAt !== undefined) && <b className="tag">{clip.freezeAt !== undefined ? '定格' : `${clip.reverse ? '倒放 ' : ''}${clip.speed !== 1 ? `${clip.speed}×` : ''}`}</b>}
      {selected && <Diamonds keyframes={clip.keyframes} pixels={pixels} />}
      {selected && <><em>{clock(slot.end - slot.start, true)}</em><Grips onStart={trim('start')} onEnd={trim('end')} /></>}
    </div>
  );
});

const Strip = memo(function Strip({ clip, media, left, width, pixels, view }: { clip: Clip; media: Media | undefined; left: number; width: number; pixels: number; view: View }) {
  if (!media) return null;
  const tile = Math.max(28, Math.min(110, (TRACK * media.width) / media.height));
  const from = Math.max(0, Math.floor((view.left - view.width / 2 - left - 300) / tile));
  const to = Math.min(Math.ceil(width / tile), Math.ceil((view.left + view.width / 2 - left + 600) / tile));
  const tiles: ReactNode[] = [];
  for (let i = from; i < to; i++) {
    const moved = (i * tile + tile / 2) / pixels * clip.speed;
    const at = clip.freezeAt ?? (clip.reverse ? clip.out - moved : clip.in + moved);
    tiles.push(<Tile key={i} media={media} second={at / SECOND} left={i * tile} width={tile + 1} />);
  }
  return <div className="strip">{tiles}</div>;
});
const Tile = memo(function Tile({ media, second, left, width }: { media: Media; second: number; left: number; width: number }) {
  const url = useThumb(useQuiet().thumbs, media, second);
  return <i style={{ left, width, backgroundImage: url && `url(${url})` }} />;
});

/** 兩段之間的接縫：點了選轉場。 */
const Joint = memo(function Joint({ slot, on, pixels }: { slot: Slot; on: boolean; pixels: number }) {
  const e = useQuiet();
  if ((slot.end - slot.start) * pixels < 44) return null;
  return (
    <button
      className={`joint${slot.transition ? ' filled' : ''}${on ? ' on' : ''}`} style={{ left: (slot.end - slot.transition) * pixels - 1 }}
      aria-label={slot.transition ? '更換轉場' : '加入轉場'} onClick={() => { e.select({ type: 'transition', id: slot.clip.id }, 'transition'); }}
    >{slot.transition ? <Blend size={14} /> : <i />}</button>
  );
});

/** 拉頭或拉尾之後的樣子。影片和聲音不能超過素材本身的長度。 */
function trimmed<T extends Item>(item: T, media: Media | undefined, side: 'start' | 'end', from: number, to: number): T {
  const end = item.start + item.duration;
  let start = side === 'start' ? Math.max(0, Math.round(Math.min(end - MIN_DURATION, from))) : item.start;
  let stop = side === 'end' ? Math.round(Math.max(item.start + MIN_DURATION, to)) : end;
  if (!('clip' in item)) return shiftItemKeys({ ...item, start, duration: stop - start }, start - item.start) as T;
  const c = item.clip;
  const limit = limitOf(c, media);
  const [head, tail] = [Math.round((start - item.start) * c.speed), Math.round((stop - end) * c.speed)];
  const clip = { ...c };
  if (media?.kind === 'image') clip.out = c.in + Math.round((stop - start) * c.speed);
  else if (c.reverse) { clip.out = Math.min(limit, c.out - head); clip.in = Math.max(0, c.in - tail); }
  else { clip.in = Math.max(0, c.in + head); clip.out = Math.min(limit, c.out + tail); }
  const duration = Math.round((clip.out - clip.in) / c.speed);
  if (side === 'start') start = end - duration; else stop = start + duration;
  return shiftItemKeys({ ...item, start, duration, clip } as Item, start - item.start) as T;
}

/**
 * 影片自己的聲音，平常跟著影片走。選起來之後拖動或拉頭尾，就變成獨立的一段，影片本身靜音。
 * 獨立的那一刻這個元件會被換掉，所以事件掛在 window。
 */
const LinkedItem = memo(function LinkedItem({ clip, start, duration, overlap, media, selected, pixels, view, pin }: {
  clip: Clip; start: Micros; duration: Micros; overlap: Micros; media: Media; selected: boolean; pixels: number; view: View; pin: Pin;
}) {
  const e = useQuiet();
  const take = (side?: 'start' | 'end') => (x: PointerEvent<HTMLElement>) => {
    if (x.button !== 0 || !selected) return;
    x.stopPropagation();
    x.preventDefault();
    e.player?.pause();
    const [from, pointer, id] = [x.clientX, x.pointerId, newId()];
    const end = start + duration;
    const points = snapPoints(e.project, e.player?.time ?? 0);
    const near = (t: number) => snap(points, t, 8 / pixels);
    const stop = new AbortController();
    let pulled = false;
    const finish = (done: boolean) => {
      stop.abort();
      if (!pulled) return;
      e.settle();
      pin(false);
      if (done) e.say('這段聲音獨立出來了，可以自己移動和修剪', { label: '復原', run: () => e.history.undo() });
      else e.history.undo();
    };
    const on = listen(stop);
    on('pointermove', (m) => {
      if (m.pointerId !== pointer) return;
      if (m.pointerType === 'mouse' && !(m.buttons & 1)) { finish(true); return; }
      if (!pulled && Math.abs(m.clientX - from) < 4) return;
      const delta = (m.clientX - from) / pixels;
      const change = (i: AudioItem): AudioItem => {
        if (side) return trimmed(i, media, side, near(start + delta), near(end + delta));
        const [a, b] = [near(start + delta), near(end + delta)];
        return { ...i, start: Math.max(0, Math.round(a !== start + delta ? a : b !== end + delta ? b - duration : a)) };
      };
      // 選取會結束上一步，要在拉出來之前選，整段拖曳才是同一步復原。
      if (!pulled) { pulled = true; pin(true, { id, start, duration }); e.select({ type: 'item', id }); }
      // 途中有背景工作完成的話，起點會換成已經拉出來的樣子，這時候接著改那一段。
      e.edit((p) => (p.items.some((i) => i.id === id) ? { ...p, items: p.items.map((i) => (i.id === id ? change(i as AudioItem) : i)) } : detachSound(p, clip.id, id, change)), 'slide');
    });
    on('pointerup', (m) => { if (m.pointerId === pointer) finish(true); });
    on('pointercancel', (m) => { if (m.pointerId === pointer) finish(false); });
    on('blur', () => finish(true));
    on('keydown', (k) => { if (k.key === 'Escape') { k.stopPropagation(); finish(false); } });
  };
  return (
    <div
      className={`item${selected ? ' on' : ''}`} data-tip={selected ? undefined : '影片的聲音，跟著影片走。選起來再拖，就會獨立出來'}
      style={{ left: start * pixels, width: widthOf(duration - overlap, pixels) }}
      onPointerDown={take()} onClick={() => { if (!selected) e.select({ type: 'sound', id: clip.id }); }}
      onDoubleClick={() => e.show('volume')}
    >
      <Wave media={media} clip={clip} pixels={pixels} left={start * pixels} view={view} length={duration - overlap} />
      <span className="item-label"><Link2 size={13} />{media.name}</span>
      {selected && <Grips onStart={take('start')} onEnd={take('end')} />}
    </div>
  );
});

/** 這個項目用到的素材：聲音、畫中畫，或自己的圖片做的貼紙。 */
const mediaOf = (p: Project, i: Item): Media | undefined => ('clip' in i ? p.media[i.clip.mediaId] : i.type === 'sticker' ? p.media[i.assetId.slice(6)] : undefined);
/** view 只給有波形的，其他的捲動時不用重畫。 */
const LaneItem = memo(function LaneItem({ item, media, selected, marked, pixels, view, pin }: { item: Item; media: Media | undefined; selected: boolean; marked: boolean; pixels: number; view: View | undefined; pin: Pin }) {
  const e = useQuiet();
  const moved = useRef(false);
  /** 拖曳途中別的東西不會動，吸附的位置算一次就好。 */
  const snapper = () => { let points: Micros[] | undefined; return (t: number) => snap(points ??= snapPoints(e.project, e.player?.time ?? 0, item.id), t, 8 / pixels); };

  const move = (x: PointerEvent<HTMLElement>) => {
    moved.current = false;
    if (marked) { pull(e, x, pixels, pin, (delta) => { if (Math.abs(delta) * pixels > 3) moved.current = true; if (moved.current) act.slideMarked(e, delta); }); return; }
    if (!selected) return;
    const end = item.start + item.duration;
    const near = snapper();
    pull(e, x, pixels, pin, (delta) => {
      const [a, b] = [near(item.start + delta), near(end + delta)];
      const start = a !== item.start + delta ? a : b !== end + delta ? b - item.duration : item.start + delta;
      e.editItem((i) => ({ ...i, start: Math.max(0, Math.round(start)) }), 'slide', item.id);
    });
  };
  const trim = (side: 'start' | 'end') => (x: PointerEvent<HTMLElement>) => {
    const end = item.start + item.duration;
    const near = snapper();
    pull(e, x, pixels, pin, (delta) => {
      const start = side === 'start' ? near(item.start + delta) : item.start;
      const stop = side === 'end' ? near(end + delta) : end;
      // 途中可能剛好去背完成，要從它現在的樣子改，不能用按下去那時候的。
      e.editItem((i) => trimmed(i, media, side, start, stop), 'trim', item.id);
    });
  };
  /** 按住 Shift 或 Command 點，可以一個一個加選或取消。 */
  const pick = (x: MouseEvent) => {
    if (moved.current) { moved.current = false; return; }
    if (x.shiftKey || x.metaKey || x.ctrlKey) {
      const ids = new Set(e.marked.size ? e.marked : e.item ? [e.item.id] : []);
      if (!ids.delete(item.id)) ids.add(item.id);
      e.mark(ids);
    } else if (!selected) e.select({ type: 'item', id: item.id });
  };
  const panel = { text: 'text', caption: 'captions', effect: 'effects', sticker: 'stickers' } as const;
  return (
    <div
      data-id={item.id} className={`item${selected ? ' on' : marked ? ' on marked' : ''}`} style={{ left: item.start * pixels, width: widthOf(item.duration, pixels) }}
      onPointerDown={move} onClick={pick}
      onDoubleClick={() => { if (item.type in panel) e.show(panel[item.type as keyof typeof panel]); }}
    >
      {media?.hasAudio && view && 'clip' in item && <Wave media={media} clip={item.clip} pixels={pixels} left={item.start * pixels} view={view} />}
      <span className="item-label">{labelOf(item, media)}</span>
      {selected && <Diamonds keyframes={'keyframes' in item ? item.keyframes : 'clip' in item ? item.clip.keyframes : []} pixels={pixels} />}
      {selected && <Grips onStart={trim('start')} onEnd={trim('end')} />}
    </div>
  );
});
const Diamonds = ({ keyframes, pixels }: { keyframes: Keyframe[]; pixels: number }) => <>{keyframes.filter((k) => k.time >= 0).map((k) => <i key={k.time} className="diamond" style={{ left: k.time * pixels }} />)}</>;
function labelOf(item: Item, media: Media | undefined): ReactNode {
  switch (item.type) {
    case 'text': case 'caption': return item.text.replaceAll('\n', ' ') || '（空白）';
    case 'effect': return <><Wand2 size={13} />{effectOf(item.effectId)?.name}</>;
    case 'music': return <><Music2 size={13} />{media?.name}</>;
    case 'voice': return media?.kind === 'video' ? <><AudioLines size={13} />{media.name}</> : <><Mic size={13} />旁白</>;
    case 'overlay': return <><AudioLines size={13} />{media?.name}</>;
    default: return <Sticker url={STICKERS.find((s) => s.id === item.assetId)?.url} media={media} />;
  }
}
function Sticker({ url, media }: { url: string | undefined; media: Media | undefined }) {
  const own = useThumb(useQuiet().thumbs, url ? undefined : media, 0);
  return <img src={url ?? own} alt="貼紙" draggable={false} />;
}

/** 只畫看得到的那一截，放大之後波形才不會糊掉。 */
const Wave = memo(function Wave({ media, clip, pixels, left, view, length = clipDuration(clip) }: { media: Media; clip: Clip; pixels: number; left: number; view: View; length?: number }) {
  const from = Math.max(0, Math.floor((view.left - view.width / 2 - left - 300) / 300) * 300);
  const to = Math.min(Math.ceil(length * pixels) - 2, Math.ceil((view.left + view.width / 2 - left + 600) / 300) * 300);
  return to <= from ? null : <Curve media={media} clip={clip} pixels={pixels} from={from} to={to} />;
});
function Curve({ media, clip, pixels, from, to }: { media: Media; clip: Clip; pixels: number; from: number; to: number }) {
  const second = (x: number) => (clip.in + (x / pixels) * clip.speed) / SECOND;
  const peaks = useWave(useQuiet().thumbs, media, second(from), second(to));
  if (!peaks) return null;
  let path = '';
  for (let x = from; x < to; x += 3) {
    const a = Math.floor(second(x) * PEAKS_PER_SECOND);
    const b = Math.max(a + 1, Math.floor(second(x + 3) * PEAKS_PER_SECOND));
    let peak = 0;
    for (let k = a; k < b; k++) peak = Math.max(peak, peaks[k] ?? 0);
    // 說話聲通常不大，照原本的比例畫幾乎是一條線，小聲的地方畫高一點。
    const h = Math.max(0.04, Math.min(1, peak * clip.volume) ** 0.6);
    path += `M${x - from + 1} ${(50 - h * 46).toFixed(1)}V${(50 + h * 46).toFixed(1)}`;
  }
  return <svg className="wave" viewBox={`0 0 ${to - from} 100`} preserveAspectRatio="none" style={{ left: from, width: to - from }}><path d={path} /></svg>;
}
