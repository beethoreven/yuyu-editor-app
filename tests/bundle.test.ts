import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { exportBundle, importBundle } from '../src/core/bundle';
import { parseCube } from '../src/core/cube';
import { parseProject } from '../src/core/project_file';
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
  return {
    saved, texts, removed, create: async (n: string) => n, remove: async (id: string) => { removed.push(id); },
    place: async (_: string, n: string) => { const m = new Memory(); saved.set(n, m); return m; },
    folder: () => ({ read: async (n: string) => texts.get(n), write: async (n: string, t: string) => { texts.set(n, t); }, rename: async (a: string, b: string) => { texts.set(b, texts.get(a)!); } }),
  };
}

it('匯出再匯入，素材一個位元組都不差，沒用到的不打包', async () => {
  const { p, out } = await make();
  const to = store();
  await importBundle(reader(out.data), to);
  const back = parseProject(to.texts.get('project.json')!);
  expect(back.clips).toEqual(p.clips);
  expect(Object.keys(back.media)).toEqual(['a', 'b']);
  expect(back.id).not.toBe(p.id);
  for (const id of ['a', 'b']) expect(Buffer.compare(to.saved.get(back.media[id].location.slice(8))!.data, files[`/v/${id}.mp4`])).toBe(0);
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
  expect(to.removed).toHaveLength(1);
  await expect(importBundle(reader(out.data.slice(0, 3_000_000)), store())).rejects.toThrow('不完整');
});
it('讀 .cube 色彩表', () => {
  const rows: string[] = [];
  for (let b = 0; b < 2; b++) for (let g = 0; g < 2; g++) for (let r = 0; r < 2; r++) rows.push(`${1 - r} ${g} ${b}`);
  const f = parseCube(`TITLE "反紅"\n# 註解\nLUT_3D_SIZE 2\n${rows.join('\n')}`);
  f([0.25, 0.5, 1]).forEach((v, i) => expect(v).toBeCloseTo([0.75, 0.5, 1][i], 5));
  expect(() => parseCube('LUT_3D_SIZE 3\n0 0 0')).toThrow('打不開');
});
