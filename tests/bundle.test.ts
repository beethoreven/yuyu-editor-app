import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { exportBundle, importBundle, usedFiles } from '../src/core/bundle';
import { parseCube } from '../src/core/cube';
import { type Project, defaultTransform } from '../src/core/model';
import { parseProject, serializeProject } from '../src/core/project_file';
import { ZipWriter, readZip } from '../src/core/zip';
import { project } from './helpers';

class Memory {
  data = new Uint8Array(0);
  closed = false;
  async write(at: number, d: Uint8Array) {
    if (at + d.length > this.data.length) { const n = new Uint8Array(at + d.length); n.set(this.data); this.data = n; }
    this.data.set(d, at);
  }
  async close() { this.closed = true; }
  async abort() { this.data = new Uint8Array(0); }
}
const reader = (d: Uint8Array) => ({ size: d.length, read: async (a: number, b: number) => d.slice(a, b) });
const video = (seed: number, size: number) => Uint8Array.from({ length: size }, (_, i) => (i * seed) % 251);
const files: Record<string, Uint8Array> = { '/v/a.mp4': video(7, 5_000_001), '/v/b.mp4': video(3, 10) };

async function make() {
  const p = project(['a', 5], ['b', 5]);
  p.media.unused = { ...p.media.a, id: 'unused', location: '/v/none.mp4' };
  const out = new Memory();
  await exportBundle(p, async (l) => { if (!files[l]) throw new Error('沒有'); return reader(files[l]); }, out);
  return { p, out };
}
function store() {
  const saved = new Map<string, Memory>();
  const texts = new Map<string, string>();
  const removed: string[] = [];
  const staged: string[] = [];
  const finished: string[] = [];
  return {
    saved, texts, removed, staged, finished, stage: async () => { staged.push('暫時'); return '暫時'; }, remove: async (id: string) => { removed.push(id); },
    finish: async (id: string, name: string) => { finished.push(`${id} → ${name}`); return name; },
    place: async (_: string, n: string) => { const m = new Memory(); saved.set(n, m); return m; },
    folder: () => ({ read: async (n: string) => texts.get(n), write: async (n: string, t: string) => { texts.set(n, t); }, rename: async (a: string, b: string) => { texts.set(b, texts.get(a)!); } }),
  };
}

it('匯出再匯入，素材一個位元組都不差，沒用到的不打包', async () => {
  const { p, out } = await make();
  const to = store();
  expect(await importBundle(reader(out.data), to)).toBe('測試');
  expect(to.finished).toEqual(['暫時 → 測試']);
  const back = parseProject(to.texts.get('project.json')!);
  expect(back.clips).toEqual(p.clips);
  expect(Object.keys(back.media)).toEqual(['a', 'b']);
  expect(back.id).not.toBe(p.id);
  for (const id of ['a', 'b']) expect(Buffer.compare(to.saved.get(back.media[id].location.slice(8))!.data, files[`/v/${id}.mp4`])).toBe(0);
});
it('App 產生的檔案匯入後會登記，之後沒在用才清得掉；再打包一次編號不會愈加愈長', async () => {
  const p = project(['a', 5], ['b', 5], ['c', 5]);
  const at = { a: 'project:修復-0a1b2c3d.mp4', b: 'project:02 音效-0a1b2c3d.ogg', c: 'project:旁白-0a1b2c3d.webm' };
  for (const [id, location] of Object.entries(at)) p.media[id] = { ...p.media[id], name: `${id}（修復）.mp4`, location };
  p.fonts = [{ family: 'own-1', name: '圓體', location: 'project:03 01 0a1b2c3d-圓體.ttf' }];
  p.clips[0].cutout = { location: 'project:04 去背-0a1b2c3d.mp4', from: 0, to: 1, mode: 'remove', color: '#000000', edge: 0 };
  const out = new Memory();
  await exportBundle(p, async () => reader(video(3, 10)), out);
  const to = store();
  await importBundle(reader(out.data), to);
  expect([...to.saved.keys()]).toEqual(['01 修復-0a1b2c3d.mp4', '02 音效-0a1b2c3d.ogg', '03 c（修復）.mp4', '04 0a1b2c3d-圓體.ttf', '05 去背-0a1b2c3d.mp4']);
  expect(JSON.parse(to.texts.get('made.json')!)).toEqual(['01 修復-0a1b2c3d.mp4', '02 音效-0a1b2c3d.ogg', '04 0a1b2c3d-圓體.ttf', '05 去背-0a1b2c3d.mp4']);
  expect(parseProject(to.texts.get('project.json')!).media.a.name).toBe('a（修復）.mp4');
});
it('使用者的素材名稱再像，匯入後也不登記，再打包一次也一樣', async () => {
  const mine = ['音效-20261225.ogg', '02 修復-20261225.mp4', '修復-0a1b2c3d.mp4'];
  let p = project(...mine.map((_, i): [string, number] => [`${i}`, 5]), ['made', 5], ['sound', 5]);
  mine.forEach((name, i) => { p.media[i] = { ...p.media[i], name, location: `/v/${name}` }; });
  p.media.made = { ...p.media.made, name: '海邊（修復）.mp4', location: 'project:修復-1a1b2c3d.mp4' };
  p.media.sound = { ...p.media.sound, name: '叮.ogg', location: 'project:音效-1a1b2c3d.ogg' };
  for (let i = 0; i < 2; i++) {
    const out = new Memory();
    await exportBundle(p, async () => reader(video(3, 10)), out);
    const to = store();
    await importBundle(reader(out.data), to);
    expect(JSON.parse(to.texts.get('made.json')!)).toEqual(['04 修復-1a1b2c3d.mp4', '05 音效-1a1b2c3d.ogg']);
    p = parseProject(to.texts.get('project.json')!);
  }
});
it('系統的 unzip 打得開', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bundle-'));
  try {
    writeFileSync(join(dir, 'x.zip'), (await make()).out.data);
    execFileSync('unzip', ['-q', 'x.zip'], { cwd: dir });
    expect(Buffer.compare(readFileSync(join(dir, '01 a.mp4')), files['/v/a.mp4'])).toBe(0);
  } finally { rmSync(dir, { recursive: true }); }
});
it('壞掉的備份檔不會留下半個專案', async () => {
  const { out } = await make();
  const to = store();
  const bad = out.data.slice();
  bad[2_000_000] ^= 1;
  await expect(importBundle(reader(bad), to)).rejects.toThrow('不完整');
  expect([to.removed, to.finished]).toEqual([['暫時'], []]);
  await expect(importBundle(reader(out.data.slice(0, 3_000_000)), store())).rejects.toThrow('不完整');
});

/** 手工做一個備份檔，內容可以和正常的不一樣。 */
async function forge(change: (p: Project) => void, entries: [string, Uint8Array][] = [['01 a.mp4', video(7, 100)]], text?: string) {
  const p = project(['a', 5]);
  p.media.a.location = 'project:01 a.mp4';
  change(p);
  const out = new Memory();
  const zip = new ZipWriter((at, d) => out.write(at, d));
  for (const [name, data] of entries) await zip.add(name, reader(data));
  await zip.add('project.json', reader(new TextEncoder().encode(text ?? serializeProject(p))));
  await zip.finish();
  return out.data;
}
const refused = async (data: Uint8Array, why: string | RegExp) => {
  const to = store();
  await expect(importBundle(reader(data), to)).rejects.toThrow(why);
  expect(to.staged, '檢查完才建立資料夾').toEqual([]);
};
it('專案檔寫的位置都要在備份檔裡，不然整份拒絕', async () => {
  await importBundle(reader(await forge(() => {})), store());
  await refused(await forge((p) => { p.media.b = { ...p.media.a, id: 'b', location: '/別的/檔案.mp4' }; }), '內容不對');
  await refused(await forge((p) => { p.media.a.location = 'project:沒有這個.mp4'; }), '內容不對');
  await refused(await forge((p) => { p.fonts = [{ family: 'own-1', name: '字', location: '/字.ttf' }]; }), '內容不對');
  await refused(await forge((p) => { p.luts = [{ id: 'own-1', name: '色', location: 'content://色.cube' }]; }), '內容不對');
  await refused(await forge((p) => { p.clips[0].cutout = { location: '\\\\主機\\去背.mp4', from: 0, to: 1, mode: 'remove', color: '#000000', edge: 0 }; }), '內容不對');
  await refused(await forge((p) => { p.items.push({ id: 'i', type: 'overlay', start: 0, duration: 1, blend: 'normal', clip: { ...p.clips[0], id: 'c', beauty: { location: '/臉.json', from: 0, to: 1, white: 0, smooth: 0, rosy: 0, slim: 0, jaw: 0, chin: 0, eyes: 0, nose: 0, mouth: 0 } } }); }), '內容不對');
});
it('備份檔裡不能有保留的檔名、重複的檔名和沒用到的檔案', async () => {
  const data = video(7, 100);
  await refused(await forge(() => {}, [['01 a.mp4', data], ['project.json', data]]), '不允許的檔名');
  for (const name of ['project.previous.json', 'cover.jpg', '01 ../b.mp4', '..']) await refused(await forge(() => {}, [['01 a.mp4', data], [name, data]]), '不允許的檔名');
  await refused(await forge(() => {}, [['01 a.mp4', data], ['01 A.MP4. ', data]]), '不允許的檔名');
  await refused(await forge(() => {}, [['01 a.mp4', data], ['02 b.mp4', data]]), '內容不對');
});
it('內容不正常的備份不匯入', async () => {
  await refused(await forge(() => {}, undefined, JSON.stringify({ ...project(), items: [null] })), '內容不對');
});
it('備份檔的項目重疊、超出範圍或太多時拒絕', async () => {
  const good = await forge(() => {}, [['01 a.mp4', video(7, 100)], ['02 b.mp4', video(3, 100)]]);
  const view = (d: Uint8Array) => new DataView(d.buffer, d.byteOffset, d.length);
  const find = (d: Uint8Array, sign: number, nth = 0) => { for (let i = 0; i < d.length - 4; i++) if (view(d).getUint32(i, true) === sign && !nth--) return i; throw new Error('找不到'); };
  // 目錄每一筆的位置寫在最後 8 個位元組。
  const at = (d: Uint8Array, nth: number) => { const e = find(d, 0x02014b50, nth); return e + 46 + view(d).getUint16(e + 28, true) + view(d).getUint16(e + 30, true) - 8; };
  expect(await readZip(reader(good))).toHaveLength(3);
  const overlap = good.slice();
  view(overlap).setBigUint64(at(overlap, 1), view(overlap).getBigUint64(at(overlap, 0), true), true);
  await expect(readZip(reader(overlap))).rejects.toThrow('不完整');
  const outside = good.slice();
  view(outside).setBigUint64(at(outside, 0) - 16, 1_000_000n, true);
  await expect(readZip(reader(outside))).rejects.toThrow('不完整');
  const far = good.slice();
  view(far).setBigUint64(at(far, 0), 2n ** 60n, true);
  await expect(readZip(reader(far))).rejects.toThrow('不完整');
  const record = find(good, 0x06064b50);
  for (const [field, value] of [[32, 2n ** 40n], [32, 20_000n], [40, 1n << 30n]] as const) {
    const many = good.slice();
    view(many).setBigUint64(record + field, value, true);
    await expect(readZip(reader(many))).rejects.toThrow('不完整');
  }
});
it('備份和匯入的進度最快 0.2 秒一次，做完會到 100%', async () => {
  const seen: number[] = [];
  const out = new Memory();
  const big = { size: 60 << 20, read: async (a: number, b: number) => new Uint8Array(b - a) };
  const p = project(['a', 5]);
  p.media.a.size = big.size;
  await exportBundle(p, async () => big, { ...out, write: async () => {}, close: async () => {}, abort: async () => {} }, (r) => seen.push(r));
  expect(seen.length).toBeLessThanOrEqual(6);
  expect(seen.at(-1)).toBeGreaterThan(0.99);
});
it('列得出片段和項目實際用到的檔案，刪掉的素材紀錄不算', () => {
  const p = project(['a', 5], ['b', 5], ['c', 5]);
  const own = (id: string, name: string) => { p.media[id] = { ...p.media.a, id, location: `project:${name}` }; };
  own('old', '旁白.webm'); own('voice', '旁白 2.webm'); own('bg', '背景.png'); own('ink', '塗鴉-1.png'); own('cover', '封面.jpg');
  p.clips[1].cutout = { location: 'project:去背-1.mp4', from: 0, to: 1, mode: 'image', color: '#000000', edge: 0, imageId: 'bg' };
  p.clips[2].beauty = { location: 'project:美顏-1.json', from: 0, to: 1, white: 0, smooth: 0, rosy: 0, slim: 0, jaw: 0, chin: 0, eyes: 0, nose: 0, mouth: 0 };
  p.items.push({ id: 'v', type: 'voice', start: 0, duration: 1, clip: { ...p.clips[0], id: 'x', mediaId: 'voice' } });
  p.items.push({ id: 's', type: 'sticker', assetId: 'media:ink', start: 0, duration: 1, transform: defaultTransform(), keyframes: [] });
  p.fonts = [{ family: 'own-1', name: '字', location: 'project:字.ttf' }];
  p.luts = [{ id: 'own-2', name: '色', location: 'project:色.cube' }];
  p.cover = { type: 'image', mediaId: 'cover' };
  expect(usedFiles(p).sort()).toEqual(['塗鴉-1.png', '封面.jpg', '旁白 2.webm', '背景.png', '去背-1.mp4', '美顏-1.json', '字.ttf', '色.cube'].sort());
});

it('讀 .cube 色彩表', () => {
  const rows: string[] = [];
  for (let b = 0; b < 2; b++) for (let g = 0; g < 2; g++) for (let r = 0; r < 2; r++) rows.push(`${1 - r} ${g} ${b}`);
  const f = parseCube(`TITLE "反紅"\n# 註解\nLUT_3D_SIZE 2\n${rows.join('\n')}`);
  f([0.25, 0.5, 1]).forEach((v, i) => expect(v).toBeCloseTo([0.75, 0.5, 1][i], 5));
  expect(() => parseCube('LUT_3D_SIZE 3\n0 0 0')).toThrow('打不開');
});
it('太大或列數不對的 .cube 直接拒絕', () => {
  expect(() => parseCube(`LUT_3D_SIZE 2\n${'0 0 0\n'.repeat(9)}`)).toThrow('打不開');
  expect(() => parseCube({ length: 200_000_000, split: () => { throw new Error('不該開始讀'); } } as unknown as string)).toThrow('打不開');
});
