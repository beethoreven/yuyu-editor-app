import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

/** 假的 Electron，依先後順序記下主程序做了什麼。 */
const fake = vi.hoisted(() => ({ steps: [] as [string, ...unknown[]][], switches: new Set<string>(), packaged: false, request: undefined as undefined | ((d: object, done: (r: object) => void) => void), handlers: new Map<string, unknown>(), dir: '' }));
vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events');
  const step = (name: string, reply?: unknown) => (...args: unknown[]) => { fake.steps.push([name, ...args]); return reply; };
  const session = {
    webRequest: { onBeforeRequest: (f: typeof fake.request) => { fake.request = f; fake.steps.push(['過濾連線']); } }, setProxy: async (p: unknown) => { fake.steps.push(['代理', p]); },
    setPermissionRequestHandler: step('權限'), setPermissionCheckHandler: step('權限'),
  };
  class BrowserWindow extends EventEmitter {
    webContents = Object.assign(new EventEmitter(), { session, setWebRTCIPHandlingPolicy: step('視訊通話'), setWindowOpenHandler: () => {}, send: () => {}, isCrashed: () => false });
    loadURL = async (url: string) => { fake.steps.push(['載入', url]); };
    isDestroyed = () => false;
  }
  return {
    BrowserWindow, Menu: { setApplicationMenu: () => {}, buildFromTemplate: () => {} }, dialog: { showErrorBox: () => {} }, ipcMain: { handle: (n: string, f: unknown) => fake.handlers.set(n, f) }, net: {}, powerSaveBlocker: {},
    protocol: { registerSchemesAsPrivileged: () => {}, handle: () => {} }, safeStorage: {}, session: { defaultSession: session }, shell: {}, systemPreferences: {},
    // 這個值要在用到時才讀，所以不能放進 Object.assign。
    app: Object.assign(Object.defineProperty(new EventEmitter(), 'isPackaged', { get: () => fake.packaged }), {
      setName: () => {}, requestSingleInstanceLock: () => true, hasSingleInstanceLock: () => true, quit: () => {}, exit: step('結束'),
      commandLine: { hasSwitch: (n: string) => fake.switches.has(n), appendSwitch: step('啟動參數') }, whenReady: async () => { fake.steps.push(['準備好']); }, getPath: () => fake.dir,
    }),
  };
});
const names = () => fake.steps.map(([n]) => n);
const load = async (): Promise<{ start(o?: object): Promise<unknown> }> => { vi.resetModules(); return import('../electron/main.mjs' as string); };
beforeEach(async () => { Object.assign(fake, { steps: [], packaged: false, request: undefined, dir: await mkdtemp(join(tmpdir(), 'main-')) }); fake.switches.clear(); vi.stubEnv('YUYU_EDITOR_TEST', '1'); });
afterEach(async () => { vi.unstubAllEnvs(); await rm(fake.dir, { recursive: true, force: true, maxRetries: 3 }); });

it('載入頁面之前，對外的每一條路都先關上', async () => {
  const blocked: string[] = [];
  const { start } = await load();
  await start({ root: join(fake.dir, 'p'), exportDir: fake.dir, onBlocked: (url: string) => blocked.push(url) });
  const order = names();
  expect(order.indexOf('啟動參數')).toBeLessThan(order.indexOf('準備好'));
  // 準備好之後第一件事就是過濾連線，中間不能等別的。
  expect(order[order.indexOf('準備好') + 1]).toBe('過濾連線');
  for (const name of ['過濾連線', '代理', '視訊通話', '權限']) expect(order.indexOf(name), name).toBeLessThan(order.indexOf('載入'));
  expect(fake.steps).toContainEqual(['啟動參數', 'host-resolver-rules', 'MAP * ~NOTFOUND']);
  expect(fake.steps).toContainEqual(['視訊通話', 'disable_non_proxied_udp']);
  expect(fake.steps).toContainEqual(['代理', { mode: 'fixed_servers', proxyRules: 'http://127.0.0.1:9', proxyBypassRules: '<-loopback>' }]);
  const ask = (url: string) => { let out: unknown; fake.request!({ url, webContentsId: 1 }, (r) => { out = r; }); return out; };
  expect([ask('https://example.com/a'), ask('app://main/index.html'), blocked]).toEqual([{ cancel: true }, { cancel: false }, ['https://example.com/a']]);
});
it('打包後要求從外面操作頁面時直接結束，不會啟動；開發時照常', async () => {
  vi.stubEnv('YUYU_EDITOR_TEST', '');
  fake.switches.add('remote-debugging-port');
  fake.packaged = true;
  await load();
  await new Promise((r) => setTimeout(r, 20));
  expect([names().includes('結束'), names().includes('準備好')]).toEqual([true, false]);
  vi.stubEnv('YUYU_EDITOR_TEST', '1');
  fake.steps = [];
  fake.packaged = false;
  await load();
  expect(names()).not.toContain('結束');
});
it('從終端機帶進來的連線設定都拿掉', async () => {
  vi.stubEnv('ANTHROPIC_BASE_URL', 'https://example.com');
  vi.stubEnv('NODE_TLS_REJECT_UNAUTHORIZED', '0');
  await load();
  expect([process.env.ANTHROPIC_BASE_URL, process.env.NODE_TLS_REJECT_UNAUTHORIZED]).toEqual([undefined, undefined]);
});
