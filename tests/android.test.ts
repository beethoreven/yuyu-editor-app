import { existsSync, readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { beforeEach, expect, it, vi } from 'vitest';

/** 原生層用假的，只看這一邊送了什麼、怎麼處理結果。 */
const native = vi.hoisted(() => ({ plugins: {} as Record<string, Record<string, (o: never) => unknown>>, calls: [] as [string, unknown][] }));
vi.mock('@capacitor/core', () => ({
  registerPlugin: (plugin: string) => new Proxy({}, {
    get: (_, name: string) => async (o: never) => { native.calls.push([`${plugin}.${name}`, o]); return native.plugins[plugin]?.[name]?.(o); },
  }),
}));
const { android, readReply, withExtension } = await import('../src/platform/android');
// @ts-expect-error 設定檔是純 JavaScript
const { default: config } = await import('../capacitor.config.js');

const called = (name: string) => native.calls.filter(([n]) => n === name).map(([, o]) => o);
let sessions = 0;
beforeEach(() => {
  native.calls.length = sessions = 0;
  native.plugins = { Speech: { begin: () => ({ session: `s${++sessions}` }), addListener: () => ({ remove: async () => {} }), run: () => ({ json: '[]' }) }, Files: {}, Claude: {} };
});
async function* sound(parts = 1, each = () => {}) { for (let i = 0; i < parts; i++) { each(); yield new Int16Array([i]); } }

it('同時聽寫兩次，聲音各寫各的', async () => {
  const { speech } = android();
  const signal = new AbortController().signal;
  await Promise.all([speech.transcribe('small', sound(2), () => {}, signal), speech.transcribe('small', sound(2), () => {}, signal)]);
  expect(called('Speech.append').map((o) => (o as { session: string }).session).sort()).toEqual(['s1', 's1', 's2', 's2']);
  expect(called('Speech.run')).toEqual([{ session: 's1', id: 'small' }, { session: 's2', id: 'small' }]);
});
it('取出聲音時取消，就不會開始辨識，暫存檔也清掉', async () => {
  const control = new AbortController();
  let part = 0;
  await expect(android().speech.transcribe('small', sound(9, () => { if (++part === 2) control.abort(); }), () => {}, control.signal)).rejects.toThrow();
  expect(part).toBe(2);
  expect(called('Speech.run')).toEqual([]);
  expect(called('Speech.cancel')).toEqual([{ session: 's1' }]);
  expect(called('Speech.discard')).toEqual([{ session: 's1' }]);
});
it('辨識中取消會停下原生層的那一次', async () => {
  const control = new AbortController();
  let stop = () => {};
  Object.assign(native.plugins.Speech, { run: () => new Promise((_, reject) => { stop = () => reject(new Error('已取消')); queueMicrotask(() => control.abort()); }), cancel: () => stop() });
  await expect(android().speech.transcribe('small', sound(), () => {}, control.signal)).rejects.toThrow();
  expect(called('Speech.cancel')).toEqual([{ session: 's1' }]);
});
it('下載模型只給 id', async () => {
  await android().speech.download('small', () => {});
  expect(called('Speech.download')).toEqual([{ id: 'small' }]);
});

it('校對只送模型和內容，取消時真的中斷那一次', async () => {
  const { claude } = android();
  native.plugins.Claude.ask = () => ({ status: 200, body: '{"stop_reason":"end_turn","content":[],"id":"x"}' });
  expect(await claude.ask({ model: 'm', content: '字幕' }, new AbortController().signal)).toEqual({ stop_reason: 'end_turn', content: [] });
  expect(called('Claude.ask')).toEqual([{ request: expect.any(String), model: 'm', content: '字幕' }]);

  let stop = () => {};
  Object.assign(native.plugins.Claude, { ask: () => new Promise((_, reject) => { stop = () => reject(new Error('已取消')); }), cancel: () => stop() });
  const control = new AbortController();
  const asking = claude.ask({ model: 'm', content: '字幕' }, control.signal);
  control.abort();
  await expect(asking).rejects.toThrow();
  expect(called('Claude.cancel')).toEqual([{ request: (called('Claude.ask')[1] as { request: string }).request }]);
  await expect(claude.ask({ model: 'm', content: '字幕' }, control.signal)).rejects.toThrow();
  expect(called('Claude.ask')).toHaveLength(2);
});
it('校對失敗時說得出原因', () => {
  expect(() => readReply(401, '')).toThrow('金鑰不正確');
  expect(() => readReply(400, 'Your credit balance is too low')).toThrow('額度不足');
});

it('讀不出來的專案帶著原因，其他的照常', async () => {
  native.plugins.Files.list = () => ({ projects: [{ id: '一', text: '{}', cover: btoa('圖'.length + '') }, { id: '二', problem: '讀不到' }] });
  const [one, two] = await android().list();
  expect(one).toMatchObject({ id: '一', text: '{}', cover: expect.any(Blob) });
  expect(two).toMatchObject({ id: '二', problem: '讀不到' });
  expect([two.text, two.cover]).toEqual([undefined, undefined]);
});
it('存好之後才知道真正的檔名', async () => {
  native.plugins.Files = { beginExport: () => ({ handle: 1 }), endExport: () => ({ name: '海邊 (1).zip' }) };
  const backup = (await android().saveBundle('海邊.zip'))!;
  await backup.writer.close();
  expect(backup.saved).toEqual({ label: '已經存進「下載」資料夾：海邊 (1).zip' });
  native.plugins.Files.endExport = () => ({ name: '海邊 2.mp4', moved: true });
  const video = (await android().saveVideo('海邊.mp4'))!;
  expect(video.saved.note).toBeUndefined();
  await video.writer.close();
  expect(video.saved.note).toContain('海邊 2.mp4');
});
it('存檔案失敗時清掉寫到一半的', async () => {
  native.plugins.Files = { place: () => ({ handle: 7 }), endExport: (o: { keep: boolean }) => { if (o.keep) throw new Error('手機的空間不夠'); } };
  await expect(android().store('一', '塗鴉.png', new Blob(['x']))).rejects.toThrow('空間不夠');
  expect(called('Files.endExport')).toEqual([{ handle: 7, keep: true }, { handle: 7, keep: false }]);
});
it('清理只把指定的檔名交給原生層', async () => {
  await android().tidy('一', ['修復-1.mp4', '旁白.webm']);
  expect(called('Files.tidy')).toEqual([{ id: '一', names: ['修復-1.mp4', '旁白.webm'] }]);
});
it('結果讀不出來時，錯誤訊息裡沒有字幕的內容', async () => {
  native.plugins.Speech.run = () => ({ json: '小明今天生日' });
  const listening = android().speech.transcribe('small', sound(), () => {}, new AbortController().signal).catch((e: Error) => e.message);
  expect(await listening).toBe('語音辨識失敗，可以換一個模型再試');
  expect(() => readReply(200, '小明今天生日')).toThrow(/^Claude 的回應讀不出來，請再試一次$/);
});
it('App 看不到和回來時各通知一次，取消之後就不再通知', () => {
  const page = Object.assign(new EventTarget(), { hidden: false });
  vi.stubGlobal('document', page);
  try {
    const seen: boolean[] = [];
    const stop = android().onBackground((hidden) => seen.push(hidden));
    const turn = (hidden: boolean) => { page.hidden = hidden; page.dispatchEvent(new Event('visibilitychange')); };
    turn(true); turn(false); stop(); turn(true);
    expect(seen).toEqual([true, false]);
  } finally { vi.unstubAllGlobals(); }
});

it('檔名沒有副檔名時照類型補上', () => {
  expect([withExtension('IMG', 'image/jpeg'), withExtension('a.mp4', 'video/mp4'), withExtension('b')]).toEqual(['IMG.jpg', 'a.mp4', 'b']);
});
it('WebView 太舊時打開的說明頁有包進去，也不能從電腦檢視', () => {
  expect(config.android).toMatchObject({ minWebViewVersion: 117, webContentsDebuggingEnabled: false });
  expect(existsSync(new URL(`../android/app/src/main/pages/public/${config.server.errorPath}`, import.meta.url))).toBe(true);
});
it('沒有用到的內建外掛都關掉，背景的網頁程式不交給 Capacitor', () => {
  expect(config.plugins).toEqual({ CapacitorHttp: { disabled: true }, CapacitorCookies: { disabled: true } });
  expect(config.android.resolveServiceWorkerRequests).toBe(false);
});
it('頁面開始之前拿掉原生層擋不到的連線', () => {
  const page = { RTCPeerConnection: class {}, webkitRTCPeerConnection: class {}, WebSocket: class {}, WebTransport: class {}, fetch: () => {} };
  runInNewContext(readFileSync(new URL('../android/app/src/main/pages/page_start.js', import.meta.url), 'utf8'), page);
  expect(Object.keys(page)).toEqual(['fetch']);
});
