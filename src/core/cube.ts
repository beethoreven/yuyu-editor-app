type Rgb = [number, number, number];
/** 最大的 129 格，每列約 30 個字。 */
const LARGEST = 129 ** 3 * 3;
const unreadable = () => new Error('這個濾鏡檔打不開，只支援 3D 的 .cube');
/** 讀 .cube 色彩表，回傳顏色對顏色的函式。 */
export function parseCube(text: string): (c: Rgb) => Rgb {
  if (text.length > 100_000_000) throw unreadable();
  let size = 0;
  let low: Rgb = [0, 0, 0];
  let high: Rgb = [1, 1, 1];
  const data: number[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const [word, ...rest] = line.split(/\s+/);
    if (word === 'LUT_3D_SIZE') size = Number(rest[0]);
    else if (word === 'DOMAIN_MIN') low = rest.map(Number) as Rgb;
    else if (word === 'DOMAIN_MAX') high = rest.map(Number) as Rgb;
    else if (/^[-+.\d]/.test(word)) data.push(Number(word), Number(rest[0]), Number(rest[1]));
    if (data.length > LARGEST) throw unreadable();
  }
  if (!(size >= 2 && size <= 129) || data.length !== size ** 3 * 3 || data.some(Number.isNaN)) throw unreadable();
  const at = (r: number, g: number, b: number, k: number) => data[((b * size + g) * size + r) * 3 + k];
  return (c) => {
    const p = c.map((v, i) => Math.min(size - 1, Math.max(0, ((v - low[i]) / (high[i] - low[i])) * (size - 1))));
    const a = p.map((v) => Math.min(size - 2, Math.floor(v)));
    const f = p.map((v, i) => v - a[i]);
    return [0, 1, 2].map((k) => {
      let sum = 0;
      for (let n = 0; n < 8; n++) {
        const o = [n & 1, (n >> 1) & 1, n >> 2];
        sum += at(a[0] + o[0], a[1] + o[1], a[2] + o[2], k) * o.reduce((w, bit, i) => w * (bit ? f[i] : 1 - f[i]), 1);
      }
      return sum;
    }) as Rgb;
  };
}
