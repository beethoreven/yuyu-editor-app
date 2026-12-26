import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
// @ts-expect-error 主程序是純 JavaScript
import { createFiles } from '../electron/files.mjs';

let dir: string;
const make = () => createFiles({ root: join(dir, 'p'), exports: dir, dialog: { showSaveDialog: async () => ({ filePath: join(dir, 'out.mp4') }) }, shell: {} });
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'files-')); });
afterEach(() => rm(dir, { recursive: true }));

it('重開後只看過列表，也讀得到專案用的素材；沒列在專案裡的讀不到', async () => {
  const video = join(dir, 'a.mp4');
  await writeFile(video, 'abc');
  await mkdir(join(dir, 'p', '一'), { recursive: true });
  await writeFile(join(dir, 'p', '一', 'project.json'), JSON.stringify({ media: { a: { location: video } } }));
  const { actions } = make();
  await expect(actions['files:open']('一', video)).rejects.toThrow('沒有被選取過');
  expect(await actions['projects:list']()).toHaveLength(1);
  const { handle, size } = await actions['files:open']('一', video);
  expect([size, String(await actions['files:read'](handle, 1, 3))]).toEqual([3, 'bc']);
  await actions['files:close'](handle);
});
it('不能跳出專案資料夾', async () => {
  const { actions } = make();
  for (const [id, name] of [['..', 'x'], ['一', '../../x'], ['', 'x']]) expect(() => actions['project:write'](id, name, 'x')).toThrow('不在專案資料夾');
});
it('輸出中途離開時清掉暫存檔，完成才出現正式的檔案', async () => {
  const { actions, unfinished } = make();
  const first = await actions['export:begin']('out.mp4');
  await actions['export:write'](first.handle, 0, new Uint8Array(5));
  expect(unfinished.any()).toBe(true);
  await unfinished.clear();
  expect(await readdir(dir)).toEqual([]);
  const second = await actions['export:begin']('out.mp4');
  await actions['export:write'](second.handle, 0, new Uint8Array(5));
  await actions['export:end'](second.handle, true);
  expect(await readdir(dir)).toEqual(['out.mp4']);
  expect(unfinished.any()).toBe(false);
});
it('專案名稱避開 Windows 不能用的寫法', async () => {
  const { actions } = make();
  expect(await actions['projects:create']('一：二?')).toBe('一：二');
  expect(await actions['projects:create']('等等...')).toBe('等等');
  expect(await actions['projects:create']('con')).toBe('con_');
  expect(await actions['projects:create']('...')).toBe('新影片');
});
it('在 Windows 上，素材名稱有不能用的字也讀得回來', async () => {
  const { actions } = createFiles({ root: join(dir, 'p'), exports: dir, dialog: {}, shell: {}, windows: true });
  const id = await actions['projects:create']('一');
  await actions['project:write'](id, '10:30?.txt', 'abc');
  expect(await readdir(join(dir, 'p', id))).toEqual(['10_30_.txt']);
  expect(await actions['project:read'](id, '10:30?.txt')).toBe('abc');
});
