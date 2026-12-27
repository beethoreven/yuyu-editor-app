/** 只存不壓縮的 zip：影片本來就壓不動。支援超過 4GB（zip64），一般解壓縮軟體都打得開。 */
export interface RandomReader { size: number; read(start: number, end: number): Promise<Uint8Array> }
export type WriteAt = (position: number, data: Uint8Array) => Promise<void>;
export interface ZipEntry { name: string; size: number; offset: number; crc: number }

const TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c;
});
function crc32(data: Uint8Array, crc: number): number {
  let c = ~crc;
  for (let i = 0; i < data.length; i++) c = TABLE[(c ^ data[i]) & 255] ^ (c >>> 8);
  return ~c >>> 0;
}

type Field = [size: 2 | 4 | 8, value: number];
function pack(fields: Field[], ...tail: Uint8Array[]): Uint8Array {
  const head = fields.reduce((n, [s]) => n + s, 0);
  const out = new Uint8Array(tail.reduce((n, t) => n + t.length, head));
  const view = new DataView(out.buffer);
  let at = 0;
  for (const [size, value] of fields) {
    if (size === 2) view.setUint16(at, value, true); else if (size === 4) view.setUint32(at, value, true); else view.setBigUint64(at, BigInt(value), true);
    at += size;
  }
  for (const t of tail) { out.set(t, at); at += t.length; }
  return out;
}
const MAX = 0xffffffff;
const UTF8 = 0x0800;
const DATE = 0x5a21;

export class ZipWriter {
  private at = 0;
  private entries: ZipEntry[] = [];
  constructor(private write: WriteAt) {}

  async add(name: string, source: RandomReader, onBytes: (n: number) => void = () => {}): Promise<void> {
    const label = new TextEncoder().encode(name);
    const start = this.at;
    const header = (crc: number, size: number) => pack(
      [[4, 0x04034b50], [2, 45], [2, UTF8], [2, 0], [2, 0], [2, DATE], [4, crc], [4, MAX], [4, MAX], [2, label.length], [2, 20]],
      label, pack([[2, 1], [2, 16], [8, size], [8, size]]),
    );
    // 先佔位置，讀完才知道檢查碼，再回來補上。
    const blank = header(0, 0);
    await this.write(start, blank);
    const offset = start + blank.length;
    let crc = 0;
    for (let at = 0; at < source.size; at += 4 << 20) {
      const data = await source.read(at, Math.min(source.size, at + (4 << 20)));
      crc = crc32(data, crc);
      await this.write(offset + at, data);
      onBytes(data.length);
    }
    await this.write(start, header(crc, source.size));
    this.at = offset + source.size;
    this.entries.push({ name, size: source.size, offset: start, crc });
  }

  async finish(): Promise<void> {
    const start = this.at;
    for (const e of this.entries) {
      const label = new TextEncoder().encode(e.name);
      const record = pack(
        [[4, 0x02014b50], [2, 45], [2, 45], [2, UTF8], [2, 0], [2, 0], [2, DATE], [4, e.crc], [4, MAX], [4, MAX], [2, label.length], [2, 28], [2, 0], [2, 0], [2, 0], [4, 0], [4, MAX]],
        label, pack([[2, 1], [2, 24], [8, e.size], [8, e.size], [8, e.offset]]),
      );
      await this.write(this.at, record);
      this.at += record.length;
    }
    const [size, count, end] = [this.at - start, this.entries.length, this.at];
    await this.write(this.at, pack([
      [4, 0x06064b50], [8, 44], [2, 45], [2, 45], [4, 0], [4, 0], [8, count], [8, count], [8, size], [8, start],
      [4, 0x07064b50], [4, 0], [8, end], [4, 1],
      [4, 0x06054b50], [2, 0], [2, 0], [2, 0xffff], [2, 0xffff], [4, MAX], [4, MAX], [2, 0],
    ]));
  }
}

const broken = () => new Error('這個備份檔打不開，可能不完整');
/** 正常的備份檔遠遠用不到這麼多，超過就是壞掉或故意做的。 */
const MOST_ENTRIES = 10_000;
const LARGEST_DIRECTORY = 16 << 20;

/** offset 直接指到檔案內容的開頭。每一筆都確認在檔案範圍裡、彼此不重疊，解開才不會比備份檔本身還大。 */
export async function readZip(source: RandomReader): Promise<ZipEntry[]> {
  // 欄位指到讀到的範圍外面時會丟 RangeError，一樣是壞掉的檔案。
  try { return await readDirectory(source); } catch (e) { throw e instanceof RangeError ? broken() : e; }
}
async function readDirectory(source: RandomReader): Promise<ZipEntry[]> {
  const take = async (from: number, to: number): Promise<Uint8Array> => {
    if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from < 0 || to < from || to > source.size) throw broken();
    const data = await source.read(from, to);
    if (data.length !== to - from) throw broken();
    return data;
  };
  const viewOf = (d: Uint8Array) => new DataView(d.buffer, d.byteOffset, d.length);
  const tail = await take(Math.max(0, source.size - 66_000), source.size);
  const view = viewOf(tail);
  let end = tail.length - 22;
  while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw broken();
  let [count, size, start] = [view.getUint16(end + 10, true), view.getUint32(end + 12, true), view.getUint32(end + 16, true)];
  if (end >= 20 && view.getUint32(end - 20, true) === 0x07064b50) {
    const at = Number(view.getBigUint64(end - 12, true));
    const v = viewOf(await take(at, at + 56));
    if (v.getUint32(0, true) !== 0x06064b50) throw broken();
    [count, size, start] = [Number(v.getBigUint64(32, true)), Number(v.getBigUint64(40, true)), Number(v.getBigUint64(48, true))];
  }
  if (count > MOST_ENTRIES || size > LARGEST_DIRECTORY) throw broken();
  const data = await take(start, start + size);
  const v = viewOf(data);
  const entries: (ZipEntry & { from: number })[] = [];
  let at = 0;
  for (let i = 0; i < count; i++) {
    if (v.getUint32(at, true) !== 0x02014b50) throw broken();
    if (v.getUint16(at + 10, true) !== 0) throw new Error('只能匯入由這個 App 匯出的備份檔');
    const [crc, nameLength, extraLength, noteLength] = [v.getUint32(at + 16, true), v.getUint16(at + 28, true), v.getUint16(at + 30, true), v.getUint16(at + 32, true)];
    let [length, from] = [v.getUint32(at + 24, true), v.getUint32(at + 42, true)];
    const packed = v.getUint32(at + 20, true);
    const name = new TextDecoder().decode(data.subarray(at + 46, at + 46 + nameLength));
    for (let x = at + 46 + nameLength; x < at + 46 + nameLength + extraLength;) {
      const [id, n] = [v.getUint16(x, true), v.getUint16(x + 2, true)];
      if (id === 1) {
        let p = x + 4;
        const next = () => { const value = Number(v.getBigUint64(p, true)); p += 8; return value; };
        if (length === MAX) length = next();
        if (packed === MAX) next();
        if (from === MAX) from = next();
      }
      x += 4 + n;
    }
    const l = viewOf(await take(from, from + 30));
    if (l.getUint32(0, true) !== 0x04034b50) throw broken();
    entries.push({ name, size: length, crc, from, offset: from + 30 + l.getUint16(26, true) + l.getUint16(28, true) });
    at += 46 + nameLength + extraLength + noteLength;
  }
  let used = 0;
  for (const e of entries.toSorted((a, b) => a.from - b.from)) {
    if (e.from < used || !Number.isSafeInteger(e.offset + e.size)) throw broken();
    used = e.offset + e.size;
  }
  if (used > start) throw broken();
  return entries.map(({ from: _, ...e }) => e);
}

export async function extract(source: RandomReader, entry: ZipEntry, write: WriteAt, onBytes: (n: number) => void = () => {}): Promise<void> {
  let crc = 0;
  for (let at = 0; at < entry.size; at += 4 << 20) {
    const data = await source.read(entry.offset + at, entry.offset + Math.min(entry.size, at + (4 << 20)));
    crc = crc32(data, crc);
    await write(at, data);
    onBytes(data.length);
  }
  if (crc !== entry.crc) throw broken();
}
