import { ImagePlus } from 'lucide-react';
import { type PointerEvent, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { type Clip, type Item, type Media, type Project, SECOND, type Transform } from '../core/model';
import { canvasSize, pointOf } from '../core/scene';
import { transformAt } from '../core/keyframes';
import { MIN_DURATION, removeClip, shiftItemKeys, updateClip } from '../core/timeline';
import { captionTrackOf, editCaptionTrack } from '../core/tracks';
import { describeMedia } from '../engine/source';
import * as act from './actions';
import { animated, useStill } from './extraPanels';
import { type Box, boxes, moveTo, placingOf, wholePixels } from './placing';
import { pixels } from './PositionPanel';
import { type Editor, type Stroke, useEditor, usePlaying } from './store';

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
  const broken = [...(e.player?.stage.broken.keys() ?? [])];
  const missing = broken.map((id) => e.project.media[id]).find(Boolean);
  // 去背和美顏的資料是 App 自己算的，沒有別的檔案可以指定，只能重做。
  const lost = broken.some((id) => id.startsWith('matte:')) ? '去背' : broken.some((id) => id.startsWith('beauty:')) ? '美顏' : undefined;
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
      {missing ? <div className="missing"><b>找不到「{missing.name}」</b><button className="button small" onClick={() => void relink(e, missing.id)}>重新指定位置</button></div>
        : lost && <div className="missing"><b>{lost}的資料不見了，請取消後重做一次</b></div>}
    </section>
  );
}

/**
 * 換成重新指定的檔案。長度、大小、有沒有聲音都以新檔案為準；新的比較短時，超出的部分剪掉，
 * 完全沒有內容可用的拿掉，其他軌照平常剪片的方式跟上。回傳有幾段剪短、幾段拿掉。
 */
export function replaceMedia(p: Project, id: string, media: Media): { project: Project; cut: number; gone: number } {
  const count = { cut: 0, gone: 0 };
  const swapped = { ...p, media: { ...p.media, [id]: { ...media, id } } };
  // 照片沒有長度，要多長都可以。
  if (media.kind === 'image') return { project: swapped, ...count };
  /** 這一段在新檔案裡可以用到哪裡；沒有超出是 undefined，沒有內容可用是 'gone'。 */
  const fit = (c: Clip): Partial<Clip> | 'gone' | undefined => {
    if (c.mediaId !== id) return undefined;
    // 定格的 in 和 out 是長度，不是素材的時間；停的那一格超出時改用最後一格。
    if (c.freezeAt !== undefined) return c.freezeAt > media.duration ? { freezeAt: media.duration } : undefined;
    if (c.out <= media.duration) return undefined;
    return media.duration - c.in < MIN_DURATION * c.speed ? 'gone' : { out: media.duration };
  };
  const note = (c: Clip, change: Partial<Clip>) => { if (change.freezeAt !== undefined || c.out - media.duration >= SECOND / 10) count.cut++; };
  const items = swapped.items.flatMap((i): Item[] => {
    const change = 'clip' in i ? fit(i.clip) : undefined;
    if (!('clip' in i) || !change) return [i];
    if (change === 'gone') { count.gone++; return []; }
    note(i.clip, change);
    const clip = { ...i.clip, ...change };
    const duration = Math.round((clip.out - clip.in) / clip.speed);
    // 倒放時剪掉的是開頭，剩下的留在原本的時間。
    const late = clip.reverse ? i.duration - duration : 0;
    return [shiftItemKeys({ ...i, start: i.start + late, duration, clip } as Item, late)];
  });
  const project = swapped.clips.reduce((q, c) => {
    const change = fit(c);
    if (!change) return q;
    if (change === 'gone') { count.gone++; return removeClip(q, c.id); }
    note(c, change);
    return updateClip(q, c.id, change);
  }, { ...swapped, items });
  return { project, ...count };
}
const KINDS = { video: '影片', image: '照片', audio: '聲音' };
export async function relink(e: Editor, id: string) {
  try {
    const old = e.project.media[id];
    const [file] = await e.platform.pick(old.kind === 'audio' ? 'audio' : 'visual', false);
    if (!file) return;
    const bytes = await e.platform.open(e.id, file.location);
    const found = await describeMedia(bytes, file.name, file.location).finally(() => bytes.close?.());
    // 音樂可以從影片檔取聲音，其他的種類要一樣，不然片段的設定對不上。
    const kind = old.kind === 'audio' && found.hasAudio ? 'audio' : found.kind;
    if (kind !== old.kind) throw new Error(old.kind === 'audio' ? '這個檔案沒有聲音' : `「${old.name}」原本是${KINDS[old.kind]}，請選${KINDS[old.kind]}檔`);
    const { project, cut, gone } = replaceMedia(e.project, id, { ...found, kind });
    e.pool.forget(id);
    e.thumbs.forget(id);
    e.player?.stage.broken.delete(id);
    e.edit(() => project);
    const notes = [
      ...(cut ? [`有 ${cut} 段剪短了`] : []), ...(gone ? [`有 ${gone} 段沒有內容可以用，拿掉了`] : []),
      ...(old.hasAudio && !found.hasAudio ? ['這個檔案沒有聲音'] : []),
    ];
    if (notes.length) e.say(`${cut || gone ? `新的檔案比較短，` : ''}${notes.join('，')}`, { label: '復原', run: () => e.history.undo() });
  } catch (error) { e.fail(error); }
}

/** 只補剛畫的那一小段，和整張重畫時一樣以每兩點的中點相接；最後半段等放開整張重畫時才有。 */
export function extendStroke(pen: CanvasRenderingContext2D, s: Stroke, width: number, height: number): void {
  const n = s.points.length;
  if (n === 1) { act.drawStrokes(pen, [s], width, height); return; }
  if (n === 2) return;
  const at = (i: number) => [s.points[i].x * width, s.points[i].y * height] as const;
  const middle = (i: number) => { const [a, b] = [at(i), at(i + 1)]; return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] as const; };
  pen.lineCap = pen.lineJoin = 'round';
  pen.strokeStyle = s.color;
  pen.lineWidth = s.width * Math.min(width, height);
  pen.beginPath();
  pen.moveTo(...(n === 3 ? at(0) : middle(n - 3)));
  pen.quadraticCurveTo(...at(n - 2), ...middle(n - 2));
  pen.stroke();
}
/** 塗鴉用的透明畫紙。畫的時候只補新的一段，放開才存進編輯器。 */
export function Paper({ width, height }: { width: number; height: number }) {
  const e = useEditor();
  const canvas = useRef<HTMLCanvasElement>(null);
  const drawing = useRef<{ pointer: number; stroke: Stroke }>(undefined);
  const { strokes, color, width: thick } = e.doodle;
  useEffect(() => {
    const el = canvas.current!;
    [el.width, el.height] = [Math.round(width * devicePixelRatio), Math.round(height * devicePixelRatio)];
    act.drawStrokes(el.getContext('2d')!, [...strokes, ...(drawing.current ? [drawing.current.stroke] : [])], el.width, el.height);
  }, [strokes, width, height]);
  const finish = () => {
    const done = drawing.current;
    drawing.current = undefined;
    if (done) e.setDoodle({ strokes: [...e.doodle.strokes, done.stroke] });
  };
  // 畫到一半面板被關掉，畫好的部分要留著。
  useEffect(() => finish, []);
  const add = (x: PointerEvent<HTMLCanvasElement>) => {
    const el = x.currentTarget;
    const r = el.getBoundingClientRect();
    const { stroke } = drawing.current!;
    stroke.points.push({ x: (x.clientX - r.left) / r.width, y: (x.clientY - r.top) / r.height });
    extendStroke(el.getContext('2d')!, stroke, el.width, el.height);
  };
  const up = (x: PointerEvent<HTMLCanvasElement>) => { if (drawing.current?.pointer === x.pointerId) finish(); };
  return (
    <canvas
      ref={canvas} className="paper" aria-label="塗鴉區"
      onPointerDown={(x) => { finish(); e.player?.pause(); x.currentTarget.setPointerCapture(x.pointerId); drawing.current = { pointer: x.pointerId, stroke: { color, width: thick, points: [] } }; add(x); }}
      onPointerMove={(x) => { if (drawing.current?.pointer === x.pointerId) add(x); }}
      onPointerUp={up} onPointerCancel={up} onLostPointerCapture={up}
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
  const time = useStill();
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
