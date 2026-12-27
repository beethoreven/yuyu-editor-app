import type { ReactElement } from 'react';

/** 只夠 React 用的假瀏覽器：元件樹、事件和簡單的選擇器，沒有排版。位置要用到時由測試指定。 */
type Listener = { type: string; run(e: any): void; capture: boolean };
type Rect = { left: number; top: number; right: number; bottom: number; width: number; height: number };
const kebab = (k: string) => k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
export const box = (left: number, top: number, width: number, height: number): Rect => ({ left, top, width, height, right: left + width, bottom: top + height });

/** 什麼都不畫的畫筆。 */
const PEN = new Proxy({}, { get: (_, k) => (k === 'measureText' ? (t: string) => ({ width: t.length * 60 }) : () => {}), set: () => true });

export class FakeNode {
  childNodes: FakeNode[] = [];
  parentNode: FakeNode | null = null;
  attributes: Record<string, string> = {};
  style: Record<string, any> = { setProperty(k: string, v: string) { this[k] = v; }, removeProperty(k: string) { delete this[k]; } };
  namespaceURI = 'http://www.w3.org/1999/xhtml';
  nodeName: string; tagName: string; localName: string;
  scrollTop = 0; scrollLeft = 0; clientWidth = 1200; clientHeight = 300; scrollHeight = 300;
  value = ''; text = ''; isContentEditable = false; open = false;
  rect: Rect | undefined;
  pen: any = PEN;
  private listeners: Listener[] = [];
  constructor(tag: string, public ownerDocument: any, public nodeType = 1) { this.nodeName = this.tagName = tag.toUpperCase(); this.localName = tag; }

  addEventListener(type: string, run: any, how: any = false): void {
    const l = { type, run: typeof run === 'function' ? run : run.handleEvent.bind(run), capture: typeof how === 'boolean' ? how : !!how?.capture };
    this.listeners.push(l);
    how?.signal?.addEventListener('abort', () => { this.listeners = this.listeners.filter((x) => x !== l); });
  }
  removeEventListener(type: string, run: any): void { this.listeners = this.listeners.filter((l) => l.type !== type || l.run !== run); }
  call(e: any, capture: boolean): void { for (const l of [...this.listeners]) if (l.type === e.type && l.capture === capture) l.run(e); }

  get isConnected(): boolean { let n: FakeNode | null = this; while (n.parentNode) n = n.parentNode; return n === this.ownerDocument?.body || n === this.ownerDocument; }
  get children(): FakeNode[] { return this.childNodes.filter((c) => c.nodeType === 1); }
  get firstChild(): FakeNode | null { return this.childNodes[0] ?? null; }
  get lastChild(): FakeNode | null { return this.childNodes.at(-1) ?? null; }
  get firstElementChild(): FakeNode | null { return this.children[0] ?? null; }
  get nextSibling(): FakeNode | null { const all = this.parentNode?.childNodes; return all?.[all.indexOf(this) + 1] ?? null; }
  get nextElementSibling(): FakeNode | null { const all = this.parentNode?.children; return all?.[all.indexOf(this) + 1] ?? null; }
  get textContent(): string { return this.text + this.childNodes.map((c) => c.textContent).join(''); }
  set textContent(v: string) { this.text = v; this.childNodes = []; }
  set nodeValue(v: string) { this.text = v; }
  appendChild(c: FakeNode) { return this.insertBefore(c, null); }
  insertBefore(c: FakeNode, before: FakeNode | null) {
    c.parentNode?.removeChild(c);
    this.childNodes.splice(before ? this.childNodes.indexOf(before) : this.childNodes.length, 0, c);
    c.parentNode = this;
    return c;
  }
  removeChild(c: FakeNode) { this.childNodes.splice(this.childNodes.indexOf(c), 1); c.parentNode = null; return c; }

  setAttribute(k: string, v: unknown) { this.attributes[k] = String(v); }
  removeAttribute(k: string) { delete this.attributes[k]; }
  getAttribute(k: string) { return this.attributes[k] ?? null; }
  hasAttribute(k: string) { return k in this.attributes; }
  get dataset(): Record<string, string | undefined> {
    return new Proxy({}, {
      get: (_, k) => this.attributes[`data-${kebab(String(k))}`], set: (_, k, v) => { this.attributes[`data-${kebab(String(k))}`] = v; return true; },
      deleteProperty: (_, k) => delete this.attributes[`data-${kebab(String(k))}`],
    });
  }
  get classList() { const all = (this.attributes.class ?? '').split(/\s+/); return { contains: (c: string) => all.includes(c) }; }

  /** 標籤、.class、[屬性]、[屬性="值"] 的組合，用空白隔開是往下找。 */
  matches(selector: string): boolean {
    if (selector.includes(',')) return selector.split(',').some((s) => this.matches(s.trim()));
    const parts = selector.match(/(?:\[[^\]]*\]|[^\s[])+/g)!;
    const last = parts.pop()!;
    const ok = [...last.matchAll(/([a-z][\w-]*)|\.([\w-]+)|\[([\w-]+)(?:="([^"]*)")?\]|:([\w-]+)/g)].every(([, tag, cls, name, value, state]) =>
      (tag ? this.localName === tag : cls ? this.classList.contains(cls) : state ? state === 'popover-open' && this.open : value === undefined ? this.hasAttribute(name) : this.getAttribute(name) === value));
    return ok && (!parts.length || !!this.parentNode?.closest(parts.join(' ')));
  }
  closest(selector: string): FakeNode | null { return this.nodeType === 1 && this.matches(selector) ? this : this.parentNode?.closest(selector) ?? null; }
  querySelectorAll(selector: string): FakeNode[] { return this.children.flatMap((c) => [...(c.matches(selector) ? [c] : []), ...c.querySelectorAll(selector)]); }
  querySelector(selector: string): FakeNode | null { return this.querySelectorAll(selector)[0] ?? null; }
  contains(n: FakeNode | null): boolean { for (let x = n; x; x = x.parentNode) if (x === this) return true; return false; }

  getBoundingClientRect(): Rect { return this.rect ?? box(0, 0, this.clientWidth, this.clientHeight); }
  setPointerCapture() { captured = this; } hasPointerCapture() { return true; } scrollIntoView() {} select() {}
  focus() { this.ownerDocument.activeElement = this; }
  showPopover() { this.open = true; } hidePopover() { this.open = false; }
  getContext() { return this.pen; }
}

export let page: FakeNode & { activeElement: FakeNode; hidden: boolean };
let outside: FakeNode;
let captured: FakeNode | undefined;
/** 滑鼠事件會送到哪裡：抓住滑鼠的元件還在頁面上就送給它，不然就是頁面。 */
const under = (): FakeNode => (captured?.isConnected ? captured : (page as any).body);
/** 送出事件，照瀏覽器的順序經過 window 和每一層。 */
export function fire(target: FakeNode | 'window', type: string, more: Record<string, unknown> = {}, bubbles = true): void {
  const node = target === 'window' ? outside : target;
  let stopped = false;
  const e: any = {
    type, target: node, bubbles, cancelable: true, timeStamp: performance.now(), defaultPrevented: false, button: 0, buttons: 1, pointerId: 1, pointerType: 'mouse', clientX: 0, clientY: 0, ...more,
    preventDefault() { e.defaultPrevented = true; }, stopPropagation() { stopped = true; }, composedPath: () => [],
  };
  const path: FakeNode[] = [];
  if (node !== outside) for (let n: FakeNode | null = node; n; n = n.parentNode) path.push(n);
  if (path.at(-1) === page) path.push(outside); else path.push(...(node === outside ? [outside] : []));
  for (const n of [...path].reverse()) { if (stopped) return; e.currentTarget = n; n.call(e, true); }
  for (const n of bubbles ? path : [node]) { if (stopped) return; e.currentTarget = n; n.call(e, false); }
}
/** 在 el 上按住滑鼠，經過 xs 這幾個橫的位置，最後放開；at 是每移一步之後要做的事。 */
export async function dragAcross(el: FakeNode, xs: number[], at: (i: number) => void | Promise<void> = () => {}, release = true): Promise<void> {
  captured = undefined;
  fire(el, 'pointerdown', { clientX: xs[0] });
  await settle();
  for (let i = 1; i < xs.length; i++) { fire(under(), 'pointermove', { clientX: xs[i] }); await settle(); await at(i); }
  if (release) { fire(under(), 'pointerup', { clientX: xs.at(-1), buttons: 0 }); await settle(); }
}
/** 等 React 重畫完。 */
export const settle = async (): Promise<void> => { for (let i = 0; i < 4; i++) await new Promise((r) => setTimeout(r, 0)); };

export function install(width = 1200): void {
  const doc: any = new FakeNode('#document', null, 9);
  outside = new FakeNode('#window', doc);
  page = doc;
  doc.documentElement = new FakeNode('html', doc); doc.body = new FakeNode('body', doc); doc.activeElement = doc.body; doc.hidden = false;
  doc.appendChild(doc.documentElement); doc.documentElement.appendChild(doc.body);
  doc.createElement = (t: string) => { const n = new FakeNode(t, doc); n.clientWidth = width; return n; };
  doc.createElementNS = (_: string, t: string) => new FakeNode(t, doc);
  doc.createTextNode = (t: string) => { const n = new FakeNode('#text', doc, 3); n.text = t; return n; };
  doc.createComment = () => new FakeNode('#comment', doc, 8);
  doc.fonts = { add() {}, delete() {} };
  doc.defaultView = globalThis;
  const store = new Map<string, string>();
  const on = outside.addEventListener.bind(outside), off = outside.removeEventListener.bind(outside);
  Object.assign(globalThis, {
    window: globalThis, document: doc, addEventListener: on, removeEventListener: off, devicePixelRatio: 1, innerWidth: width, innerHeight: 800,
    HTMLIFrameElement: class {}, HTMLElement: FakeNode, Element: FakeNode, Node: FakeNode, ImageBitmap: class {},
    localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); } },
    ResizeObserver: class { constructor(private f: any) {} observe(el: FakeNode) { this.f([{ contentRect: { width: el.clientWidth, height: 600 }, target: el }]); } disconnect() {} },
    OffscreenCanvas: class { constructor(public width: number, public height: number) {} getContext() { return PEN; } convertToBlob() { return Promise.resolve(new Blob(['x'])); } },
    FontFace: class { load() { return Promise.resolve(this); } },
  });
}

/** 把元件掛到假的頁面上。commits 是畫面更新了幾次。 */
export async function mount(element: ReactElement): Promise<{ root: FakeNode; commits(): number; close(): Promise<void> }> {
  const { createElement, Profiler } = await import('react');
  const { createRoot } = await import('react-dom/client');
  const root: FakeNode = (page as any).createElement('div');
  (page as any).body.appendChild(root);
  let n = 0;
  const react = createRoot(root as unknown as Element);
  react.render(createElement(Profiler, { id: 'all', onRender: () => { n++; } }, element));
  await settle();
  return { root, commits: () => n, close: async () => { react.unmount(); await settle(); (page as any).body.removeChild(root); } };
}

/** 假的播放器：時間由測試決定。 */
export class FakePlayer {
  time = 0;
  isPlaying = false;
  shown: unknown[] = [];
  stage = { broken: new Map<string, unknown>(), onBroken() {} };
  private listeners = new Set<() => void>();
  subscribe(l: () => void) { this.listeners.add(l); return () => this.listeners.delete(l); }
  emit() { for (const l of this.listeners) l(); }
  setProject(p: unknown) { this.shown.push(p); this.emit(); }
  seek(t: number) { this.time = t; this.emit(); }
  async play() { this.isPlaying = true; this.emit(); }
  pause() { if (this.isPlaying) { this.isPlaying = false; this.emit(); } }
  refresh() {} resize() {} dispose() {}
}
