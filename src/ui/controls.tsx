import { Ban, Check, RotateCcw } from 'lucide-react';
import { type CSSProperties, type ReactNode, useEffect, useRef, useState } from 'react';
import { type Micros, SECOND } from '../core/model';

export const clock = (t: Micros, tenths = false): string => {
  const s = Math.floor(t / SECOND);
  const head = s >= 3600 ? `${Math.floor(s / 3600)}:${String(Math.floor(s / 60) % 60).padStart(2, '0')}` : String(Math.floor(s / 60));
  return `${head}:${String(s % 60).padStart(2, '0')}${tenths ? `.${Math.floor((t % SECOND) / 100_000)}` : ''}`;
};

export function Dialog({ title, onClose, children }: { title: string; onClose(): void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const d = ref.current!;
    if (!d.open) d.showModal();
    // 連按兩次 Esc，瀏覽器會直接關掉，擋不住。先打開回來，能不能關由 onClose 決定。
    const again = () => { d.showModal(); close.current(); };
    d.addEventListener('close', again);
    return () => { d.removeEventListener('close', again); d.close(); };
  }, []);
  return (
    <dialog ref={ref} className="dialog" onCancel={(e) => { e.preventDefault(); onClose(); }} onClick={(e) => { e.stopPropagation(); if (e.target === ref.current) onClose(); }}>
      <div className="dialog-body"><h2>{title}</h2>{children}</div>
    </dialog>
  );
}

/** 標籤、滑桿、數值。有改過才亮強調色，並出現重設。 */
export function Slider({ label, value, min, max, step = 0.01, neutral, track, show = (v) => String(Math.round(v * 100)), onChange, onDone }: {
  label: string; value: number; min: number; max: number; step?: number; neutral: number; track?: string;
  show?(v: number): string; onChange(v: number): void; onDone(): void;
}) {
  const at = (v: number) => ((v - min) / (max - min)) * 100;
  const changed = Math.abs(value - neutral) > step / 2;
  const [from, to] = [Math.min(at(neutral), at(value)), Math.max(at(neutral), at(value))];
  const reset = () => { onChange(neutral); onDone(); };
  return (
    <label className={`slider${changed ? ' changed' : ''}`}>
      <span className="slider-label">{label}</span>
      <input
        type="range" min={min} max={max} step={step} value={value} aria-label={label} aria-valuetext={show(value)}
        style={{ '--from': `${from}%`, '--to': `${to}%`, ...(track && { '--track': track }) } as CSSProperties}
        onChange={(e) => onChange(Number(e.target.value))} onPointerUp={onDone} onKeyUp={onDone} onDoubleClick={reset}
      />
      <output>{show(value)}</output>
      <button type="button" className="reset" aria-label={`重設${label}`} disabled={!changed} onClick={reset}><RotateCcw size={15} /></button>
    </label>
  );
}

export function Chips<T extends string | number>({ value, options, onChange, label }: {
  value: T | undefined; options: { value: T; name: string }[]; onChange(v: NoInfer<T>): void; label: string;
}) {
  return (
    <div className="chips" role="radiogroup" aria-label={label}>
      {options.map((o) => <button key={o.value} role="radio" aria-checked={o.value === value} className={o.value === value ? 'chip on' : 'chip'} onClick={() => onChange(o.value)}>{o.name}</button>)}
    </div>
  );
}

export function Toggle({ label, value, onChange }: { label: string; value: boolean; onChange(v: boolean): void }) {
  return <button type="button" role="switch" aria-checked={value} className="toggle" onClick={() => onChange(!value)}><span>{label}</span><i>{value && <Check size={13} strokeWidth={3.5} />}</i></button>;
}

const COLORS = { '#ffffff': '白色', '#17151a': '黑色', '#ffb185': '蜜桃色', '#f7d774': '黃色', '#8fd6b4': '綠色', '#8cc7f0': '藍色', '#b9a3f5': '紫色', '#f59bb4': '粉紅色', '#e5484d': '紅色' };
/** none 有給的話，最前面多一個「不要這個顏色」的選項。 */
export function Colors({ value, onChange, label, none }: { value: string | undefined; onChange(v: string): void; label: string; none?: { name: string; run(): void } }) {
  return (
    <div className="colors" role="group" aria-label={label}>
      {none && <button type="button" className={value ? 'none' : 'none on'} aria-label={none.name} onClick={none.run}><Ban size={20} /></button>}
      {Object.entries(COLORS).map(([c, name]) => <button key={c} type="button" className={c === value ? 'on' : ''} style={{ background: c }} aria-label={name} onClick={() => onChange(c)} />)}
      <label className="any-color" aria-label="其他顏色" data-tip="其他顏色"><input type="color" value={value ?? '#ffffff'} onChange={(e) => onChange(e.target.value)} /></label>
    </div>
  );
}

export function Rename({ name, onClose, onSave }: { name: string; onClose(): void; onSave(name: string): void }) {
  const [value, setValue] = useState(name);
  return (
    <Dialog title="改名" onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); if (value.trim()) onSave(value.trim()); }}>
        <input className="field" autoFocus value={value} maxLength={60} onChange={(e) => setValue(e.target.value)} onFocus={(e) => e.target.select()} />
        <div className="row end"><button type="button" className="button" onClick={onClose}>取消</button><button className="button primary" disabled={!value.trim()}>完成</button></div>
      </form>
    </Dialog>
  );
}
