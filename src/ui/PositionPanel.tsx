import { Plus, X } from 'lucide-react';
import { useState } from 'react';
import { type Anchor, captionSpot } from '../core/model';
import { useStill } from './extraPanels';
import { placingOf } from './placing';
import { type SavedPosition, readSettings, saveSettings } from './settings';
import { useEditor } from './store';

export const ANCHORS: Record<Anchor, string> = {
  topleft: '左上角', top: '上緣中間', topright: '右上角', left: '左緣中間', center: '正中間', right: '右緣中間', bottomleft: '左下角', bottom: '下緣中間', bottomright: '右下角',
};
export const pixels = (v: number): string => String(Number(v.toFixed(1)));

function Coordinate({ name, value, onChange, onDone }: { name: string; value: number; onChange(v: number): void; onDone(): void }) {
  const [draft, setDraft] = useState<string>();
  const type = (text: string) => { setDraft(text); if (text.trim() && Number.isFinite(Number(text))) onChange(Number(text)); };
  return (
    <label className="coordinate">{name}
      <input
        className="field" inputMode="decimal" aria-label={`${name} 坐標`} value={draft ?? pixels(value)} onFocus={(x) => x.target.select()}
        onChange={(x) => type(x.target.value)} onBlur={() => { setDraft(undefined); onDone(); }}
        onKeyDown={(x) => {
          if (x.key === 'Enter') { x.currentTarget.blur(); return; }
          const by = { ArrowUp: -1, ArrowDown: 1 }[x.key];
          if (!by) return;
          x.preventDefault();
          setDraft(undefined);
          onChange(value + by * (x.shiftKey ? 10 : 1));
        }} />
    </label>
  );
}

export function PositionPanel() {
  const e = useEditor();
  const at = placingOf(e, useStill());
  // 播放中按下去時，播放線已經走到別的地方，要用當下的位置改。
  const now = () => placingOf(e, e.player?.time ?? 0);
  const [saved, setSaved] = useState(() => readSettings().positions);
  if (!at) return <p className="note">先選畫面上的字幕、文字、貼紙或畫中畫。</p>;
  const keep = (list: SavedPosition[]) => { setSaved(list); saveSettings({ positions: list }); };
  const { width: W, height: H } = at.canvas;
  const here: SavedPosition = { anchor: at.anchor, x: at.x / W, y: at.y / H };
  const known = saved.some((s) => s.anchor === here.anchor && Math.abs(s.x - here.x) * W < 0.05 && Math.abs(s.y - here.y) * H < 0.05);
  const caption = !e.item || e.item.type === 'caption';
  const go = (to: SavedPosition) => { now()?.set({ x: to.x * W, y: to.y * H }, to.anchor); e.settle(); };
  return (
    <>
      <div className="placing">
        <div className="coordinates">
          <Coordinate name="X" value={at.x} onChange={(x) => now()?.set({ x })} onDone={e.settle} />
          <Coordinate name="Y" value={at.y} onChange={(y) => now()?.set({ y })} onDone={e.settle} />
        </div>
        <div className="anchors" role="radiogroup" aria-label="基準點">
          {(Object.keys(ANCHORS) as Anchor[]).map((a) => <button key={a} role="radio" aria-checked={a === at.anchor} className={a === at.anchor ? 'on' : ''} aria-label={ANCHORS[a]} onClick={() => now()?.setAnchor(a)}><i /></button>)}
        </div>
      </div>
      <p className="note">量的是「{ANCHORS[at.anchor]}」，畫面是 {W} × {H}，最左上角是 0, 0。{caption ? '每句字幕長短不同，用下緣中間最穩。' : `大小 ${Math.round(at.width)} × ${Math.round(at.height)}。`}</p>
      {e.platform.kind === 'desktop' && <p className="note">開著這個面板時，方向鍵一次移 1 像素，按住 Shift 一次 10 像素。</p>}
      <div className="line"><span>常用位置</span>
        <div className="chips">
          {saved.map((s, i) => (
            <span key={i} className="saved">
              <button className="chip" onClick={() => go(s)}>{ANCHORS[s.anchor]} {pixels(s.x * W)}, {pixels(s.y * H)}</button>
              <button className="saved-remove" aria-label="刪掉這個常用位置" onClick={() => keep(saved.filter((_, k) => k !== i))}><X size={15} /></button>
            </span>
          ))}
          {!known && <button className="chip" onClick={() => keep([...saved, here])}><Plus size={15} />存下現在的位置</button>}
        </div>
      </div>
      <div className="row"><button className="button small" onClick={() => go(caption ? { anchor: captionSpot().anchor, ...captionSpot().position } : { anchor: 'center', x: 0.5, y: 0.5 })}>回到預設位置</button></div>
    </>
  );
}
