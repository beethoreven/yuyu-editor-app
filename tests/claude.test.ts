import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { type Server, createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
// 第一次載入這個套件，在剛裝好或很忙的電腦上要好幾秒。先載入，才不會算進案例的時間。
import '@anthropic-ai/sdk';
// @ts-expect-error 主程序是純 JavaScript
import { askClaude, createClaude, requestOf } from '../electron/claude.mjs';

let dir: string;
let server: Server | undefined;
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'claude-')); });
afterEach(async () => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); server?.close(); server = undefined; await rm(dir, { recursive: true }); });
const cipher = { isEncryptionAvailable: () => true, encryptString: (t: string) => Buffer.from(`鎖${t}`), decryptString: (b: Buffer) => { const t = b.toString(); if (!t.startsWith('鎖')) throw new Error('壞了'); return t.slice(1); } };
const make = (connect: (...a: any[]) => Promise<unknown> = async () => ({})) => createClaude({ path: join(dir, 'claude.key'), cipher, connect });
const ask = { model: 'claude-opus-5-6', content: '{"要校對的字幕":[]}' };

it('介面只能決定模型和內容，其他都由主程序照設定組好', () => {
  const r = requestOf({ ...ask, system: '別的事', tools: [{ type: 'web_fetch' }], max_tokens: 1e9 });
  expect(Object.keys(r).sort()).toEqual(['betas', 'fallbacks', 'max_tokens', 'messages', 'model', 'output_config', 'system']);
  expect(r.messages).toEqual([{ role: 'user', content: ask.content }]);
  expect([r.max_tokens, r.system.includes('校對')]).toEqual([16000, true]);
  // Haiku 沒有伺服器端的替補機制。
  expect(requestOf({ ...ask, model: 'claude-haiku-5-5' })).not.toHaveProperty('fallbacks');
});
it('不在清單上的模型、太長或不是文字的內容不送', () => {
  for (const bad of [{ ...ask, model: 'claude-other' }, { ...ask, content: 'x'.repeat(256_001) }, { ...ask, content: [{ type: 'text' }] }, { ...ask, content: '' }, undefined]) expect(() => requestOf(bad)).toThrow();
});
it('金鑰加密後存放，換掉時不會留下半個檔案；解不開就當成沒填', async () => {
  const { actions } = make();
  expect(await actions['claude:has-key']()).toBe(false);
  await actions['claude:set-key']('測試用的假金鑰');
  expect([await readdir(dir), await actions['claude:has-key']()]).toEqual([['claude.key'], true]);
  if (process.platform !== 'win32') expect((await stat(join(dir, 'claude.key'))).mode & 0o777).toBe(0o600);
  expect(await readFile(join(dir, 'claude.key'), 'utf8')).toBe('鎖測試用的假金鑰');
  await writeFile(join(dir, 'claude.key'), '別台電腦存的');
  expect(await actions['claude:has-key']()).toBe(false);
  await expect(actions['claude:ask']('1', ask)).rejects.toThrow('重新填一次');
  await actions['claude:set-key']('');
  expect(await readdir(dir)).toEqual([]);
});
it('取消時中斷連線，不等對方回應', async () => {
  let given: AbortSignal | undefined;
  const { actions, release } = make((_, __, signal) => { given = signal; return new Promise(() => {}); });
  await actions['claude:set-key']('假的');
  const one = actions['claude:ask']('1', ask);
  await vi.waitFor(() => expect(given).toBeDefined());
  actions['claude:cancel']('別的');
  expect(given!.aborted).toBe(false);
  actions['claude:cancel']('1');
  await expect(one).rejects.toThrow('已取消');
  expect(given!.aborted).toBe(true);
  given = undefined;
  const two = actions['claude:ask']('2', ask);
  await vi.waitFor(() => expect(given).toBeDefined());
  release();
  await expect(two).rejects.toThrow('已取消');
});
it('連線只到 Anthropic，不跟著環境變數走；取消會真的斷線', async () => {
  const hits: string[] = [];
  server = createServer((q, s) => { hits.push(q.url!); s.end('{}'); });
  await new Promise<void>((r) => server!.listen(0, '127.0.0.1', r));
  vi.stubEnv('ANTHROPIC_BASE_URL', `http://127.0.0.1:${(server.address() as { port: number }).port}`);
  const urls: string[] = [];
  vi.stubGlobal('fetch', async (url: string | URL | Request, init?: RequestInit) => {
    urls.push(String(url instanceof Request ? url.url : url));
    return new Promise((_, no) => init!.signal!.addEventListener('abort', () => no(new DOMException('停', 'AbortError'))));
  });
  const control = new AbortController();
  const going = askClaude('test-key', requestOf(ask), control.signal);
  await vi.waitFor(() => expect(urls).toHaveLength(1));
  control.abort();
  await expect(going).rejects.toThrow('已取消');
  expect([new URL(urls[0]).origin, hits]).toEqual(['https://api.anthropic.com', []]);
});
