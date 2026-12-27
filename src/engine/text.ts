import { BACKGROUND_PADDING, type TextStyle, shadowReach } from '../core/model';
import type { TextLayer } from '../core/scene';

/** 字型換了，同樣的內容也要當成新的圖。 */
let version = 0;
/** width、height 是文字的框，不含陰影；圖比框大，多出來的部分四邊一樣寬。 */
export interface TextPicture { canvas: OffscreenCanvas; stamp: string; width: number; height: number }
const cache = new Map<string, TextPicture>();

const NOT_FIRST = /^[，。、；：？！）」』】》〉…～%,.;:?!)\]}]/;
const NOT_LAST = /[（「『【《〈([{]$/;

/** 中文逐字換行，英文單字不拆開；標點不放在行首，左括號不留在行尾。 */
export function wrap(text: string, width: number, measure: (s: string) => number): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split('\n')) {
    let line = '';
    for (const word of paragraph.match(/[\u0021-\u024F]+\s*|\s+|[^\u0021-\u024F\s]/gu) ?? []) {
      if (!line || measure((line + word).trimEnd()) <= width) { line += word; continue; }
      let carry = '';
      while (line.length > 1 && (NOT_FIRST.test(carry + word) || NOT_LAST.test(line))) {
        carry = line.at(-1)! + carry;
        line = line.slice(0, -1);
      }
      lines.push(line.trimEnd());
      line = (carry + word).trimStart();
    }
    lines.push(line.trimEnd());
  }
  return lines;
}

export const fontOf = (s: TextStyle, px: number): string => `${px}px "${s.font}", "jf-openhuninn", sans-serif`;

/** 文字畫成剛好包住它的圖，內容和樣式沒變就重複使用。 */
export function drawText(t: TextLayer, width: number, height: number): TextPicture | undefined {
  if (!t.text.trim()) return undefined;
  const s = t.style;
  const stamp = JSON.stringify([t.text, s, width, height, version]);
  const hit = cache.get(stamp);
  if (hit) return hit;
  const px = s.size * Math.min(width, height);
  const pen = new OffscreenCanvas(1, 1).getContext('2d')!;
  const setup = (c: OffscreenCanvasRenderingContext2D) => {
    c.font = fontOf(s, px);
    c.letterSpacing = `${s.letterSpacing * px}px`;
    c.textBaseline = 'middle';
    c.textAlign = s.align;
    c.lineJoin = 'round';
  };
  setup(pen);
  const lines = wrap(t.text, width * 0.9, (x) => pen.measureText(x).width);
  const stroke = (s.stroke?.width ?? 0) * px;
  const shadow = Math.ceil(shadowReach(s) * px);
  const pad = Math.ceil(px * (s.background?.padding ?? BACKGROUND_PADDING) + stroke) + shadow;
  const inner = Math.max(...lines.map((l) => pen.measureText(l).width));
  const step = px * s.lineHeight;
  const canvas = new OffscreenCanvas(Math.ceil(inner + pad * 2), Math.ceil(step * lines.length + pad * 2));
  const c = canvas.getContext('2d')!;
  setup(c);
  if (s.background) {
    const inset = stroke + shadow;
    c.fillStyle = s.background.color;
    c.beginPath();
    c.roundRect(inset, inset, canvas.width - inset * 2, canvas.height - inset * 2, s.background.radius * px);
    c.fill();
  }
  const x = s.align === 'left' ? pad : s.align === 'right' ? canvas.width - pad : canvas.width / 2;
  const each = (f: (line: string, y: number) => void) => lines.forEach((l, i) => f(l, pad + step * (i + 0.5)));
  if (s.shadow) Object.assign(c, { shadowColor: s.shadow.color, shadowBlur: s.shadow.blur * px, shadowOffsetX: s.shadow.x * px, shadowOffsetY: s.shadow.y * px });
  if (s.stroke && stroke) {
    c.strokeStyle = s.stroke.color;
    c.lineWidth = stroke * 2;
    each((l, y) => c.strokeText(l, x, y));
    c.shadowColor = 'transparent';
  }
  c.fillStyle = s.color;
  each((l, y) => c.fillText(l, x, y));
  const made = { canvas, stamp, width: canvas.width - shadow * 2, height: canvas.height - shadow * 2 };
  cache.set(stamp, made);
  if (cache.size > 60) cache.delete(cache.keys().next().value!);
  return made;
}
/** 字型載入後要重畫，否則會一直用到替代字型的舊圖。 */
export const clearTextCache = (): void => { version++; cache.clear(); };
export const textVersion = (): number => version;
