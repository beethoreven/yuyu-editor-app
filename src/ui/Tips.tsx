import { useEffect, useRef } from 'react';

const DELAY = 350;
const GAP = 8;

/** 沒有寫字的按鈕，滑鼠停一下就說明用途。預設用 aria-label，要講得更清楚時加 data-tip。觸控沒有停留，不會出現。 */
export function Tips() {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const tip = box.current!;
    let on: Element | undefined;
    let timer = 0;
    const hide = () => { clearTimeout(timer); on = undefined; if (tip.matches(':popover-open')) tip.hidePopover(); };
    const show = (el: Element, text: string) => {
      if (!el.isConnected) return;
      tip.textContent = text;
      // 每次重新打開才會疊在對話框上面。
      tip.showPopover();
      const [a, b] = [el.getBoundingClientRect(), tip.getBoundingClientRect()];
      const above = a.bottom + GAP + b.height > innerHeight;
      tip.style.left = `${Math.max(GAP, Math.min(innerWidth - b.width - GAP, a.left + a.width / 2 - b.width / 2))}px`;
      tip.style.top = `${above ? a.top - GAP - b.height : a.bottom + GAP}px`;
    };
    const move = (x: PointerEvent) => {
      const el = x.pointerType === 'mouse' && !x.buttons ? (x.target as Element).closest?.('[data-tip], button') ?? undefined : undefined;
      if (el === on) return;
      hide();
      const text = el && ((el as HTMLElement).dataset.tip ?? (el.textContent!.trim() ? undefined : el.getAttribute('aria-label')));
      on = el;
      if (el && text) timer = window.setTimeout(() => show(el, text), DELAY);
    };
    const leave = () => hide();
    const stop = new AbortController();
    const how = { capture: true, signal: stop.signal };
    addEventListener('pointermove', move, how);
    // 按下去之後就不再擋著，移開再回來才會重新出現。
    addEventListener('pointerdown', () => { const el = on; hide(); on = el; }, how);
    for (const type of ['keydown', 'blur']) addEventListener(type, leave, how);
    // 播放時時間軸一直在捲，只有按鈕自己跟著捲走才收。
    addEventListener('scroll', (x) => { if (on && (x.target as Node).contains(on)) hide(); }, how);
    document.documentElement.addEventListener('pointerleave', leave, { signal: stop.signal });
    return () => { hide(); stop.abort(); };
  }, []);
  return <div ref={box} className="tip" popover="manual" role="tooltip" />;
}
