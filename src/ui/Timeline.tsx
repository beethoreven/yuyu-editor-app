import { AudioLines, Blend, Mic, Music2, Plus, Volume2, VolumeX, Wand2 } from 'lucide-react';
import { type CSSProperties, type PointerEvent, type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { STICKERS } from '../assets/catalog';
import { type Clip, type Item, type Keyframe, type Media, SECOND } from '../core/model';
import { MIN_DURATION, type Slot, layout, moveClip, snap, totalDuration, updateClip } from '../core/timeline';
import { EFFECTS } from '../engine/looks';
import * as act from './actions';
import { clock } from './controls';
import { type Editor, useEditor } from './store';
import { PEAKS_PER_SECOND } from './thumbs';

const TRACK = 56;
type Lane = { kind: string; items: Item[] };
const KINDS: Record<Item['type'], string> = { text: 'text', caption: 'caption', sticker: 'sticker', effect: 'effect', overlay: 'overlay', music: 'sound', voice: 'sound' };
const ORDER = ['text', 'caption', 'sticker', 'effect', 'overlay', 'sound'];

/** 時間不重疊的同類項目放在同一列。 */
function lanes(items: Item[]): Lane[] {
  const out: Lane[] = [];
  for (const kind of ORDER) {
    const rows: Lane[] = [];
    for (const item of items.filter((i) => KINDS[i.type] === kind).sort((a, b) => a.start - b.start)) {
      const row = rows.find((r) => { const last = r.items.at(-1)!; return last.start + last.duration <= item.start; });
      if (row) row.items.push(item); else rows.push({ kind, items: [item] });
    }
    out.push(...rows);
  }
  return out;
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

  useLayoutEffect(() => {
    const el = scroll.current!;
    const follow = () => {
      const left = (player?.time ?? 0) * pixels;
      if (Math.abs(el.scrollLeft - left) > 0.5) { el.scrollLeft = left; expected.current = el.scrollLeft; }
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
    const step = Math.floor(left / 300) * 300;
    setView((v) => (v.left === step ? v : { ...v, left: step }));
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

  const slots = layout(project.clips);
  const rows = lanes(project.items);
  return (
    <section className="timeline" aria-label="時間軸">
      <div className="scroll" ref={scroll} onScroll={scrolled} onPointerDown={(x) => { if ((x.target as HTMLElement).dataset.empty !== undefined) { player?.pause(); e.select(undefined); } }}>
        <div className="content" data-empty style={{ width: total * pixels, marginInline: '50%' }}>
          <Ruler zoom={zoom} total={total} view={view} onSeek={(t) => { player?.pause(); player?.seek(t); }} />
          <div className="track main" data-empty style={{ height: TRACK }}>
            {!!slots.length && (
              <button className="original" aria-pressed={project.originalSound} onClick={() => e.edit((p) => ({ ...p, originalSound: !p.originalSound }))}>
                {project.originalSound ? <Volume2 size={18} /> : <VolumeX size={18} />}原聲
              </button>
            )}
            {slots.map((s) => <MainClip key={s.clip.id} slot={s} pixels={pixels} view={view} slots={slots} />)}
            {slots.slice(0, -1).map((s) => <Joint key={s.clip.id} slot={s} pixels={pixels} />)}
          </div>
          {rows.map((r, i) => (
            <div key={i} className={`track lane ${r.kind}`} data-empty>
              {r.items.map((item) => <LaneItem key={item.id} item={item} pixels={pixels} />)}
            </div>
          ))}
        </div>
      </div>
      <i className="playhead" />
      {!!project.clips.length && (
          <button className="add" aria-label="加入影片或照片" onClick={() => void act.addClips(e)}><Plus size={22} strokeWidth={2.6} /></button>
      )}
    </section>
  );
}

function Ruler({ zoom, total, view, onSeek }: { zoom: number; total: number; view: { left: number; width: number }; onSeek(t: number): void }) {
  const step = [0.1, 0.5, 1, 2, 5, 10, 30, 60, 300].find((s) => s * zoom >= 64) ?? 600;
  const from = Math.max(0, Math.floor((view.left - view.width) / zoom / step));
  const to = Math.min(Math.floor(total / SECOND / step + 1e-6), Math.ceil((view.left + view.width + 300) / zoom / step));
  return (
    <div className="ruler" onClick={(x) => onSeek(((x.clientX - x.currentTarget.getBoundingClientRect().left) / zoom) * SECOND)}>
      {Array.from({ length: Math.max(0, to - from + 1) }, (_, i) => (from + i) * step).map((s) => (
        <span key={s} style={{ left: s * zoom }}>{clock(Math.round(s * SECOND), step < 1)}</span>
      ))}
    </div>
  );
}

/** 拖曳時換算成時間並吸附；放開才結束這一步復原。 */
function useDrag(e: Editor, pixels: number) {
  return useCallback((x: PointerEvent<HTMLElement>, move: (delta: number) => void, done?: () => void) => {
    x.stopPropagation();
    x.preventDefault();
    const el = x.currentTarget;
    const from = x.clientX;
    el.setPointerCapture(x.pointerId);
    e.player?.pause();
    const onMove = (m: globalThis.PointerEvent) => move((m.clientX - from) / pixels);
    const onUp = () => {
      el.removeEventListener('pointermove', onMove);
      el.removeEventListener('pointerup', onUp);
      el.removeEventListener('pointercancel', onUp);
      e.settle();
      done?.();
    };
    el.addEventListener('pointermove', onMove);
    el.addEventListener('pointerup', onUp);
    el.addEventListener('pointercancel', onUp);
  }, [e, pixels]);
}

/** 頭尾的把手。 */
function Grips({ onStart, onEnd }: { onStart(x: PointerEvent<HTMLElement>): void; onEnd(x: PointerEvent<HTMLElement>): void }) {
  return <><span className="grip left" onPointerDown={onStart} /><span className="grip right" onPointerDown={onEnd} /></>;
}

/** 照片和定格可以任意拉長，影片受素材長度限制。 */
const limitOf = (c: Clip, m: Media | undefined) => (c.freezeAt !== undefined || m?.kind === 'image' ? 600 * SECOND : m?.duration ?? c.out);

function MainClip({ slot, pixels, view, slots }: { slot: Slot; pixels: number; view: { left: number; width: number }; slots: Slot[] }) {
  const e = useEditor();
  const drag = useDrag(e, pixels);
  const { clip } = slot;
  const media = e.project.media[clip.mediaId];
  const selected = e.selection?.type === 'clip' && e.selection.id === clip.id;
  const [lifted, setLifted] = useState<number>();
  const hold = useRef<ReturnType<typeof setTimeout>>(undefined);
  const free = clip.freezeAt !== undefined || media?.kind === 'image';

  const trim = (side: 'start' | 'end') => (x: PointerEvent<HTMLElement>) => {
    const limit = limitOf(clip, media);
    drag(x, (delta) => {
      const snapped = side === 'end' ? snap(e.project, slot.end + delta, 8 / pixels, e.player?.time ?? 0, clip.id) - slot.end : delta;
      const moved = Math.round(snapped * clip.speed);
      const least = Math.ceil(MIN_DURATION * clip.speed);
      // 倒放時，畫面上的開頭是素材的結尾。照片沒有開頭可剪，拉左邊也是改長度。
      if (free) e.edit((p) => updateClip(p, clip.id, { out: Math.min(limit, Math.max(clip.in + least, clip.out + (side === 'end' ? moved : -moved))) }), 'trim');
      else if ((side === 'start') !== clip.reverse) e.edit((p) => updateClip(p, clip.id, { in: Math.max(0, Math.min(clip.out - least, clip.in + (clip.reverse ? -moved : moved))) }), 'trim');
      else e.edit((p) => updateClip(p, clip.id, { out: Math.min(limit, Math.max(clip.in + least, clip.out + (clip.reverse ? -moved : moved))) }), 'trim');
    }, () => e.player?.seek(side === 'start' ? slot.start : (layout(e.project.clips)[slot.index]?.end ?? 1) - 1));
  };

  /** 滑鼠直接拖、手指按住一下再拖，換順序。 */
  const down = (x: PointerEvent<HTMLElement>) => {
    const el = x.currentTarget;
    const [from, id] = [x.clientX, x.pointerId];
    let lift = false;
    const begin = () => { lift = true; el.setPointerCapture(id); e.player?.pause(); setLifted(0); };
    if (x.pointerType !== 'mouse') hold.current = setTimeout(begin, 280);
    const move = (m: globalThis.PointerEvent) => {
      if (!lift) {
        if (Math.abs(m.clientX - from) < 6) return;
        if (m.pointerType === 'mouse') begin(); else { end(); return; }
      }
      setLifted(m.clientX - from);
    };
    const up = (m: globalThis.PointerEvent) => {
      end();
      if (!lift) return;
      const center = slot.start + (slot.end - slot.start) / 2 + (m.clientX - from) / pixels;
      const to = slots.filter((s) => s.clip.id !== clip.id && (s.start + s.end) / 2 < center).length;
      if (m.type === 'pointerup') e.edit((p) => moveClip(p, clip.id, to));
    };
    const end = () => {
      clearTimeout(hold.current);
      setLifted(undefined);
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
  };
  const width = (slot.end - slot.start - slot.transition) * pixels;
  return (
    <div
      className={`clip${selected ? ' on' : ''}${lifted !== undefined ? ' lifted' : ''}`}
      style={{ left: slot.start * pixels, width: Math.max(2, width - 2), transform: lifted ? `translateX(${lifted}px)` : undefined }}
      onPointerDown={down} onClick={() => { if (!selected) e.select({ type: 'clip', id: clip.id }); }}
    >
      <Strip clip={clip} media={media} left={slot.start * pixels} width={width} pixels={pixels} view={view} />
      {(clip.speed !== 1 || clip.reverse || clip.freezeAt !== undefined) && <b className="tag">{clip.freezeAt !== undefined ? '定格' : `${clip.reverse ? '倒放 ' : ''}${clip.speed !== 1 ? `${clip.speed}×` : ''}`}</b>}
      {selected && <Diamonds keyframes={clip.keyframes} pixels={pixels} />}
      {selected && <><em>{clock(slot.end - slot.start, true)}</em><Grips onStart={trim('start')} onEnd={trim('end')} /></>}
    </div>
  );
}

function Strip({ clip, media, left, width, pixels, view }: { clip: Clip; media: Media | undefined; left: number; width: number; pixels: number; view: { left: number; width: number } }) {
  const e = useEditor();
  if (!media) return null;
  const tile = Math.max(28, Math.min(110, (TRACK * media.width) / media.height));
  const from = Math.max(0, Math.floor((view.left - view.width / 2 - left - 300) / tile));
  const to = Math.min(Math.ceil(width / tile), Math.ceil((view.left + view.width / 2 - left + 600) / tile));
  const tiles: ReactNode[] = [];
  for (let i = from; i < to; i++) {
    const moved = (i * tile + tile / 2) / pixels * clip.speed;
    const at = clip.freezeAt ?? (clip.reverse ? clip.out - moved : clip.in + moved);
    const url = e.thumbs.image(media, at / SECOND);
    tiles.push(<i key={i} style={{ left: i * tile, width: tile + 1, backgroundImage: url && `url(${url})` }} />);
  }
  return <div className="strip">{tiles}</div>;
}

/** 兩段之間的接縫：點了選轉場。 */
function Joint({ slot, pixels }: { slot: Slot; pixels: number }) {
  const e = useEditor();
  if ((slot.end - slot.start) * pixels < 44) return null;
  const on = e.selection?.type === 'transition' && e.selection.id === slot.clip.id;
  return (
    <button
      className={`joint${slot.transition ? ' filled' : ''}${on ? ' on' : ''}`} style={{ left: (slot.end - slot.transition) * pixels - 1 }}
      aria-label={slot.transition ? '更換轉場' : '加入轉場'} onClick={() => { e.select({ type: 'transition', id: slot.clip.id }, 'transition'); }}
    >{slot.transition ? <Blend size={14} /> : <i />}</button>
  );
}

function LaneItem({ item, pixels }: { item: Item; pixels: number }) {
  const e = useEditor();
  const drag = useDrag(e, pixels);
  const selected = e.selection?.type === 'item' && e.selection.id === item.id;
  const media = 'clip' in item ? e.project.media[item.clip.mediaId] : undefined;
  const near = (t: number) => snap(e.project, t, 8 / pixels, e.player?.time ?? 0, item.id);

  const move = (x: PointerEvent<HTMLElement>) => {
    if (!selected) return;
    const end = item.start + item.duration;
    drag(x, (delta) => {
      const [a, b] = [near(item.start + delta), near(end + delta)];
      const start = a !== item.start + delta ? a : b !== end + delta ? b - item.duration : item.start + delta;
      e.editItem((i) => ({ ...i, start: Math.max(0, Math.round(start)) }), 'slide');
    });
  };
  const trim = (side: 'start' | 'end') => (x: PointerEvent<HTMLElement>) => {
    const end = item.start + item.duration;
    drag(x, (delta) => {
      let start = side === 'start' ? Math.max(0, Math.round(Math.min(end - MIN_DURATION, near(item.start + delta)))) : item.start;
      let stop = side === 'end' ? Math.round(Math.max(item.start + MIN_DURATION, near(end + delta))) : end;
      if (!('clip' in item)) { e.editItem((i) => ({ ...i, start, duration: stop - start }), 'trim'); return; }
      const c = item.clip;
      const limit = limitOf(c, media);
      const [head, tail] = [Math.round((start - item.start) * c.speed), Math.round((stop - end) * c.speed)];
      const clip = { ...c };
      if (media?.kind === 'image') clip.out = c.in + Math.round((stop - start) * c.speed);
      else if (c.reverse) { clip.out = Math.min(limit, c.out - head); clip.in = Math.max(0, c.in - tail); }
      else { clip.in = Math.max(0, c.in + head); clip.out = Math.min(limit, c.out + tail); }
      const duration = Math.round((clip.out - clip.in) / c.speed);
      if (side === 'start') start = end - duration; else stop = start + duration;
      e.editItem((i) => ({ ...i, start, duration, clip }) as Item, 'trim');
    });
  };
  const panel = { text: 'text', caption: 'captions', effect: 'effects', sticker: 'stickers' } as const;
  return (
    <div
      className={`item${selected ? ' on' : ''}`} style={{ left: item.start * pixels, width: Math.max(4, item.duration * pixels - 2) }}
      onPointerDown={move} onClick={() => { if (!selected) e.select({ type: 'item', id: item.id }); }}
      onDoubleClick={() => { if (item.type in panel) e.show(panel[item.type as keyof typeof panel]); }}
    >
      {media?.hasAudio && item.type !== 'overlay' && 'clip' in item && <Wave media={media} clip={item.clip} pixels={pixels} />}
      <span className="item-label">{labelOf(item, media, e)}</span>
      {selected && <Diamonds keyframes={'keyframes' in item ? item.keyframes : 'clip' in item ? item.clip.keyframes : []} pixels={pixels} />}
      {selected && <Grips onStart={trim('start')} onEnd={trim('end')} />}
    </div>
  );
}
const Diamonds = ({ keyframes, pixels }: { keyframes: Keyframe[]; pixels: number }) => <>{keyframes.map((k) => <i key={k.time} className="diamond" style={{ left: k.time * pixels }} />)}</>;
function labelOf(item: Item, media: Media | undefined, e?: Editor): ReactNode {
  switch (item.type) {
    case 'text': case 'caption': return item.text.replaceAll('\n', ' ') || '（空白）';
    case 'effect': return <><Wand2 size={13} />{EFFECTS[item.effectId]?.name}</>;
    case 'music': return <><Music2 size={13} />{media?.name}</>;
    case 'voice': return <><Mic size={13} />旁白</>;
    case 'overlay': return <><AudioLines size={13} />{media?.name}</>;
    default: return <img src={STICKERS.find((s) => s.id === item.assetId)?.url ?? (media ? undefined : e?.thumbs.image(e.project.media[item.assetId.slice(6)], 0))} alt="貼紙" draggable={false} />;
  }
}

function Wave({ media, clip, pixels }: { media: Media; clip: Clip; pixels: number }) {
  const e = useEditor();
  const peaks = e.thumbs.wave(media);
  if (!peaks) return null;
  const width = Math.min(2400, Math.ceil(((clip.out - clip.in) / clip.speed) * pixels));
  const bars = Math.max(1, Math.floor(width / 3));
  let path = '';
  for (let i = 0; i < bars; i++) {
    const a = Math.floor(((clip.in + ((clip.out - clip.in) * i) / bars) / SECOND) * PEAKS_PER_SECOND);
    const b = Math.max(a + 1, Math.floor(((clip.in + ((clip.out - clip.in) * (i + 1)) / bars) / SECOND) * PEAKS_PER_SECOND));
    let peak = 0;
    for (let k = a; k < b; k++) peak = Math.max(peak, peaks[k] ?? 0);
    const h = Math.max(0.04, Math.min(1, peak * clip.volume));
    path += `M${i * 3 + 1} ${(50 - h * 46).toFixed(1)}V${(50 + h * 46).toFixed(1)}`;
  }
  return <svg className="wave" viewBox={`0 0 ${bars * 3} 100`} preserveAspectRatio="none" style={{} as CSSProperties}><path d={path} /></svg>;
}
