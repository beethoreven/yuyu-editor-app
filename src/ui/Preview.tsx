import { ImagePlus } from 'lucide-react';
import { type PointerEvent, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Transform } from '../core/model';
import { canvasSize, pointOf } from '../core/scene';
import { transformAt } from '../core/keyframes';
import { captionTrackOf, editCaptionTrack } from '../core/tracks';
import * as act from './actions';
import { animated } from './extraPanels';
import { type Box, boxes, moveTo, placingOf, wholePixels } from './placing';
import { pixels } from './PositionPanel';
import { type Editor, useEditor, usePlaying, useTime } from './store';

export function Preview({ full }: { full: boolean }) {
  const e = useEditor();
  const area = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [room, setRoom] = useState({ width: 0, height: 0 });
  useEffect(() => e.attach(canvas.current!), [e]);
  useLayoutEffect(() => {
    const watch = new ResizeObserver(([x]) => setRoom({ width: x.contentRect.width, height: x.contentRect.height }));
    watch.observe(area.current!);
    return () => watch.disconnect();
  }, []);

  const shape = canvasSize(e.project, 1080);
  const scale = Math.min(room.width / shape.width, room.height / shape.height) || 0;
  const [width, height] = [Math.floor(shape.width * scale), Math.floor(shape.height * scale)];
  useEffect(() => {
    if (!width || !e.player) return;
    // 畫布跟著螢幕上的實際大小走，不必每次都算滿 1080p。
    const k = Math.min(1, (scale * Math.min(devicePixelRatio, 2)));
    e.player.resize(Math.max(2, Math.round(shape.width * k)), Math.max(2, Math.round(shape.height * k)));
  }, [e.player, width, height, scale, shape.width, shape.height]);

  const empty = !e.project.clips.length;
  const broken = [...(e.player?.stage.broken.keys() ?? [])].map((id) => e.project.media[id]).filter(Boolean);
  return (
    <section className="preview" ref={area} onPointerDown={(x) => { if (x.target === x.currentTarget) e.select(undefined); }}>
      <div className="screen" style={{ width, height, visibility: empty ? 'hidden' : 'visible' }}>
        <canvas ref={canvas} onPointerDown={(x) => pickAt(e, x, width, height)} />
        {!full && e.panel !== 'doodle' && <Handles width={width} height={height} />}
        {!full && e.panel === 'doodle' && <Paper width={width} height={height} />}
      </div>
      {empty && (
        <button className="start" onClick={() => void act.addClips(e)}><ImagePlus size={38} strokeWidth={1.6} /><b>加入影片或照片</b><span>{e.platform.dropped ? '也可以直接把檔案拖進來' : '可以一次選很多個'}</span></button>
      )}
      {broken.length > 0 && <div className="missing"><b>找不到「{broken[0].name}」</b><button className="button small" onClick={() => void relink(e, broken[0].id)}>重新指定位置</button></div>}
    </section>
  );
}

async function relink(e: Editor, id: string) {
  try {
    const old = e.project.media[id];
    const [file] = await e.platform.pick(old.kind === 'audio' ? 'audio' : 'visual', false);
    if (!file) return;
    (await e.platform.open(e.id, file.location)).close?.();
    e.pool.forget(id);
    e.thumbs.forget(id);
    e.player?.stage.broken.delete(id);
    e.edit((p) => ({ ...p, media: { ...p.media, [id]: { ...old, name: file.name, location: file.location } } }));
  } catch (error) { e.fail(error); }
}

/** 塗鴉用的透明畫紙。 */
function Paper({ width, height }: { width: number; height: number }) {
  const e = useEditor();
  const canvas = useRef<HTMLCanvasElement>(null);
  const { strokes, color, width: thick } = e.doodle;
  useEffect(() => {
    const el = canvas.current!;
    [el.width, el.height] = [Math.round(width * devicePixelRatio), Math.round(height * devicePixelRatio)];
    act.drawStrokes(el.getContext('2d')!, strokes, el.width, el.height);
  }, [strokes, width, height]);
  const point = (x: PointerEvent<HTMLCanvasElement>) => { const r = x.currentTarget.getBoundingClientRect(); return { x: (x.clientX - r.left) / r.width, y: (x.clientY - r.top) / r.height }; };
  return (
    <canvas
      ref={canvas} className="paper" aria-label="塗鴉區"
      onPointerDown={(x) => { e.player?.pause(); x.currentTarget.setPointerCapture(x.pointerId); e.setDoodle({ strokes: [...strokes, { color, width: thick, points: [point(x)] }] }); }}
      onPointerMove={(x) => { if (!x.currentTarget.hasPointerCapture(x.pointerId)) return; const last = strokes.at(-1)!; e.setDoodle({ strokes: [...strokes.slice(0, -1), { ...last, points: [...last.points, point(x)] }] }); }}
    />
  );
}

/** 某個點上最上面的東西。 */
function hitAt(e: Editor, x: { clientX: number; clientY: number }, screen: Element, width: number, height: number): Box | undefined {
  const r = screen.getBoundingClientRect();
  const [px, py] = [x.clientX - r.left, x.clientY - r.top];
  return boxes(e.project, e.player?.time ?? 0, width, height).findLast((b) => {
    const a = (-b.transform.rotation * Math.PI) / 180;
    const [dx, dy] = [px - b.transform.x * width, py - b.transform.y * height];
    const [u, v] = [dx * Math.cos(a) - dy * Math.sin(a), dx * Math.sin(a) + dy * Math.cos(a)];
    return Math.abs(u) <= (b.width * b.transform.scale) / 2 && Math.abs(v) <= (b.height * b.transform.scale) / 2;
  });
}
function pickAt(e: Editor, x: PointerEvent<HTMLElement>, width: number, height: number) {
  const hit = hitAt(e, x, x.currentTarget.closest('.screen')!, width, height);
  e.player?.pause();
  if (hit?.id !== e.selection?.id || hit?.type !== e.selection?.type) e.select(hit && { type: hit.type, id: hit.id });
}

/** 選取框：框內拖曳是移動，右下角的圓點是縮放加旋轉，兩指也可以。 */
function Handles({ width, height }: { width: number; height: number }) {
  const e = useEditor();
  const time = useTime();
  const playing = usePlaying();
  const fingers = useRef(new Map<number, { x: number; y: number }>());
  const under = useRef<Box | undefined>(undefined);
  const start = useRef<{ transform: Transform; points: { x: number; y: number }[] } | undefined>(undefined);
  if (playing || !e.selection || !width) return null;
  const box = boxes(e.project, time, width, height).find((b) => b.id === e.selection!.id && b.type === e.selection!.type);
  if (!box) return null;
  const item = e.item;
  const caption = item?.type === 'caption';
  const group = item?.type === 'caption' ? captionTrackOf(e.project, item) : undefined;
  const target = animated(e);
  const local = target ? Math.max(0, time - target.start) : 0;
  const base = (): Transform => (target ? transformAt(target.transform, target.keyframes, local) : { ...box.transform });
  const apply = (t: Transform) => {
    if (group) e.edit((p) => editCaptionTrack(p, group.id, { position: pointOf(t, { x: box.width / width, y: box.height / height }, group.anchor) }), 'move');
    else moveTo(e, time, t, 'move');
  };
  const canvas = canvasSize(e.project, 1080);
  const whole = (t: Transform): Transform => ({ ...t, ...wholePixels(t, { x: (box.width * t.scale) / width, y: (box.height * t.scale) / height }, group?.anchor ?? e.anchor, canvas) });
  const stick = (v: number, size: number) => (Math.abs(v - 0.5) * size < 7 ? 0.5 : Math.min(1.3, Math.max(-0.3, v)));
  const begin = () => { start.current = { transform: base(), points: [...fingers.current.values()] }; };
  const turn = (r: number) => { const near = Math.round(r / 90) * 90; return Math.abs(r - near) < 4 ? near : r; };

  const body = {
    onPointerDown: (x: PointerEvent<HTMLElement>) => {
      // 選取框常常蓋住整個畫面，點到疊在上面的文字或貼紙時要改選它。
      const hit = hitAt(e, x, x.currentTarget.closest('.screen')!, width, height);
      // 小東西疊在一起時（例如好幾組字幕），拖的是已經選到的那個；沒有拖動才改選最上面的。
      under.current = undefined;
      if (hit && hit.id !== box.id) {
        if (!item || item.type === 'overlay') { e.select({ type: hit.type, id: hit.id }); return; }
        under.current = hit;
      }
      x.currentTarget.setPointerCapture(x.pointerId); fingers.current.set(x.pointerId, { x: x.clientX, y: x.clientY }); begin();
    },
    onPointerMove: (x: PointerEvent<HTMLElement>) => {
      if (!start.current || !fingers.current.has(x.pointerId)) return;
      fingers.current.set(x.pointerId, { x: x.clientX, y: x.clientY });
      const { transform: t, points: a } = start.current;
      const b = [...fingers.current.values()];
      const middle = (l: typeof a) => ({ x: l.reduce((s, p) => s + p.x, 0) / l.length, y: l.reduce((s, p) => s + p.y, 0) / l.length });
      const [m, n] = [middle(a), middle(b)];
      const next = { ...t, x: stick(t.x + (n.x - m.x) / width, width), y: stick(t.y + (n.y - m.y) / height, height) };
      if (a.length > 1 && b.length > 1 && !caption) {
        const [u, v] = [{ x: a[1].x - a[0].x, y: a[1].y - a[0].y }, { x: b[1].x - b[0].x, y: b[1].y - b[0].y }];
        next.scale = Math.min(8, Math.max(0.1, (t.scale * Math.hypot(v.x, v.y)) / Math.hypot(u.x, u.y)));
        next.rotation = turn(t.rotation + ((Math.atan2(v.y, v.x) - Math.atan2(u.y, u.x)) * 180) / Math.PI);
      }
      if (Math.hypot(n.x - m.x, n.y - m.y) > 3) under.current = undefined;
      if (!under.current) apply(a.length > 1 ? next : whole(next));
    },
    onPointerUp: (x: PointerEvent<HTMLElement>) => {
      fingers.current.delete(x.pointerId);
      if (fingers.current.size) { begin(); return; }
      start.current = undefined;
      e.settle();
      if (under.current) e.select({ type: under.current.type, id: under.current.id });
      under.current = undefined;
    },
  };
  const corner = {
    onPointerDown: (x: PointerEvent<HTMLElement>) => { x.stopPropagation(); x.currentTarget.setPointerCapture(x.pointerId); start.current = { transform: base(), points: [{ x: x.clientX, y: x.clientY }] }; },
    onPointerMove: (x: PointerEvent<HTMLElement>) => {
      x.stopPropagation();
      if (!start.current || !x.currentTarget.hasPointerCapture(x.pointerId)) return;
      const r = x.currentTarget.closest('.screen')!.getBoundingClientRect();
      const { transform: t, points: [a] } = start.current;
      const c = { x: r.left + t.x * width, y: r.top + t.y * height };
      const ratio = Math.hypot(x.clientX - c.x, x.clientY - c.y) / Math.max(8, Math.hypot(a.x - c.x, a.y - c.y));
      const angle = ((Math.atan2(x.clientY - c.y, x.clientX - c.x) - Math.atan2(a.y - c.y, a.x - c.x)) * 180) / Math.PI;
      apply({ ...t, scale: Math.min(8, Math.max(0.1, t.scale * ratio)), rotation: turn(t.rotation + angle) });
    },
    onPointerUp: (x: PointerEvent<HTMLElement>) => { x.stopPropagation(); start.current = undefined; e.settle(); },
  };
  const t = box.transform;
  const at = item ? placingOf(e, time) : undefined;
  return (
    <>
    {at && <button className="coords" data-tip="打數字改位置" onClick={() => e.show('position')}>X {pixels(at.x)}　Y {pixels(at.y)}</button>}
    <div
      className="box" {...body} onPointerCancel={body.onPointerUp}
      onDoubleClick={() => { if (item?.type === 'text') e.show('text'); if (caption) e.showCaptions('edit'); }}
      style={{ width: box.width * t.scale, height: box.height * t.scale, left: t.x * width, top: t.y * height, transform: `translate(-50%, -50%) rotate(${t.rotation}deg)` }}
    >
      {!caption && <span className="corner" data-tip="拖曳可以放大、縮小和旋轉" {...corner} onPointerCancel={corner.onPointerUp} />}
    </div>
    {t.x === 0.5 && start.current && <i className="guide-x" />}
    {t.y === 0.5 && start.current && <i className="guide-y" />}
    </>
  );
}
