import { Check, RotateCcw } from 'lucide-react';
import { type CSSProperties, type ReactNode, useEffect, useRef } from 'react';
import { type Micros, SECOND } from '../core/model';

export const clock = (t: Micros, tenths = false): string => {
  const s = Math.floor(t / SECOND);
  const head = s >= 3600 ? `${Math.floor(s / 3600)}:${String(Math.floor(s / 60) % 60).padStart(2, '0')}` : String(Math.floor(s / 60));
  return `${head}:${String(s % 60).padStart(2, '0')}${tenths ? `.${Math.floor((t % SECOND) / 100_000)}` : ''}`;
};

export function Dialog({ title, onClose, children }: { title: string; onClose(): void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { const d = ref.current!; if (!d.open) d.showModal(); return () => d.close(); }, []);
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

const COLORS = ['#ffffff', '#17151a', '#ffb185', '#f7d774', '#8fd6b4', '#8cc7f0', '#b9a3f5', '#f59bb4', '#e5484d'];
export function Colors({ value, onChange, label }: { value: string | undefined; onChange(v: string): void; label: string }) {
  return (
    <div className="colors" role="group" aria-label={label}>
      {COLORS.map((c) => <button key={c} type="button" className={c === value ? 'on' : ''} style={{ background: c }} aria-label={c} onClick={() => onChange(c)} />)}
      <label className="any-color" aria-label="其他顏色"><input type="color" value={value ?? '#ffffff'} onChange={(e) => onChange(e.target.value)} /></label>
    </div>
  );
}
