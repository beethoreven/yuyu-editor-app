import { mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
// @ts-expect-error 主程序是純 JavaScript
import { createLog } from '../electron/log.mjs';
// @ts-expect-error 主程序是純 JavaScript
import { createLeaving, createPower, onlySound, staysLocal, unsafeVariables, wantsDebugging } from '../electron/policy.mjs';

it('頁面連不到外面，只有主程序讀得到 file:', () => {
  for (const url of ['app://main/index.html', 'blob:app://main/1', 'data:text/plain,x', 'devtools://devtools/x']) expect(staysLocal({ url, webContentsId: 1 }), url).toBe(true);
  for (const url of ['https://example.com/', 'http://localhost/', 'wss://example.com/', 'file:///etc/hosts', 'chrome-extension://x/', 'application://x']) expect(staysLocal({ url, webContentsId: 1 }), url).toBe(false);
  expect(staysLocal({ url: 'file:///頁面/index.html' })).toBe(true);
  expect(staysLocal({ url: 'https://example.com/' })).toBe(false);
});
it('會改變連線的環境變數都認得，不分大小寫，其他的不動', () => {
  const bad = ['ANTHROPIC_BASE_URL', 'ANTHROPIC_LOG', 'NODE_TLS_REJECT_UNAUTHORIZED', 'node_tls_reject_unauthorized'];
  expect(unsafeVariables([...bad, 'PATH', 'HOME', 'MY_ANTHROPIC_X', 'NODE_ENV'])).toEqual(bad);
});
it('認得要求從外面操作頁面的啟動參數', () => {
  for (const name of ['remote-debugging-port', 'remote-debugging-pipe']) expect(wantsDebugging((n: string) => n === name)).toBe(true);
  expect(wantsDebugging((n: string) => n === 'force-device-scale-factor')).toBe(false);
});
it('只有明確只要聲音時才給權限', () => {
  expect(onlySound('media', ['audio'])).toBe(true);
  for (const [permission, types] of [['media', []], ['media', ['unknown']], ['media', ['video']], ['media', ['audio', 'video']], ['geolocation', ['audio']], ['display-capture', ['audio']]] as const) expect(onlySound(permission, types)).toBe(false);
});
it('不要睡著和不要關螢幕各自計數，成對才放開', () => {
  const on = new Map<number, string>();
  let next = 0;
  const power = createPower({ start: (type: string) => { on.set(++next, type); return next; }, stop: (id: number) => on.delete(id) });
  const now = () => [...on.values()].sort();
  power.hold(true); power.hold(true); power.hold(true, true);
  expect(now()).toEqual(['prevent-app-suspension', 'prevent-display-sleep']);
  power.hold(false, true); power.hold(false);
  expect(now()).toEqual(['prevent-app-suspension']);
  power.hold(false); power.hold(false);
  expect(now()).toEqual([]);
  power.hold(true, true); power.reset();
  expect(now()).toEqual([]);
});

describe('關視窗', () => {
  interface Page { unfinished?: string; finish?: () => Promise<boolean>; busy?: string; answers?: boolean[]; crash?: Promise<unknown>; patience?: number }
  const make = ({ unfinished, finish = async () => true, busy, answers = [], crash = new Promise(() => {}), patience = 20 }: Page) => {
    const [asked, done]: [string[], string[]] = [[], []];
    const leave = createLeaving({
      run: async (code: string) => { const name = /window\.(\w+)/.exec(code)![1]; done.push(name); return name === 'yuyuEditorUnfinished' ? unfinished : finish(); },
      gone: () => crash, ask: async (message: string) => { asked.push(message); return answers.shift() ?? false; }, busy: () => busy, patience,
    });
    return { leave, asked, done };
  };
  it('沒有事在做時，存完就走，不問', async () => {
    const p = make({});
    expect([await p.leave(), p.asked, p.done]).toEqual([true, [], ['yuyuEditorUnfinished', 'yuyuEditorFinish']]);
  });
  it('正在做的事講清楚再問；選先不要就什麼都不停', async () => {
    const p = make({ unfinished: '正在去背', busy: '影片還在輸出' });
    expect([await p.leave(), p.asked, p.done]).toEqual([false, ['正在去背，確定要離開嗎？'], ['yuyuEditorUnfinished']]);
    const q = make({ busy: '語音模型還在下載', answers: [true] });
    expect([await q.leave(), q.asked]).toEqual([true, ['語音模型還在下載，確定要離開嗎？']]);
  });
  it('沒存成功要問過才走', async () => {
    for (const finish of [async () => false, async () => { throw new Error('壞了'); }]) {
      const p = make({ finish });
      expect([await p.leave(), p.asked.length]).toEqual([false, 1]);
    }
    expect(await make({ finish: async () => false, answers: [true] }).leave()).toBe(true);
  });
  it('存太久也要問，不會自己離開；繼續等的話等到存完', async () => {
    const slow = () => new Promise<boolean>((r) => setTimeout(r, 70, true));
    const p = make({ finish: slow });
    expect(await p.leave()).toBe(true);
    expect(p.asked.length).toBeGreaterThan(1);
    expect(p.asked[0]).toContain('繼續等');
    const q = make({ finish: () => new Promise(() => {}), answers: [false, true] });
    expect([await q.leave(), q.asked.length]).toEqual([true, 2]);
  });
  it('頁面當掉就不用等', async () => {
    expect(await make({ crash: Promise.resolve(), finish: () => new Promise(() => {}) }).leave()).toBe(true);
  });
});

it('記錄檔有大小上限，一筆一行，不留金鑰', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'log-'));
  try {
    const { log, path } = createLog({ path: join(dir, '裡面', 'a.log'), limit: 3000 });
    await log('第一行\n第二行 sk-ant-api03-abcdefgh_123');
    const first = await readFile(path, 'utf8');
    expect(first.trim().split('\n')).toHaveLength(1);
    expect([first.includes('第二行'), first.includes('abcdefgh')]).toEqual([true, false]);
    for (let i = 0; i < 50; i++) void log('x'.repeat(5000));
    await log('最後');
    expect((await readdir(join(dir, '裡面'))).sort()).toEqual(['a.log', 'a.log.old']);
    for (const f of [path, `${path}.old`]) expect((await stat(f)).size).toBeLessThanOrEqual(3000);
    expect(await readFile(path, 'utf8')).toContain('最後');
  } finally { await rm(dir, { recursive: true }); }
});
it('記錄檔不留家目錄和換行，截短之前就換掉', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'log-'));
  try {
    const cases: [string, string, string][] = [
      ['/Users/ann', "打不開 '/Users/ann/影片/a.mp4'\r第二行\r\n第三行\u2028第四行", "打不開 '~/影片/a.mp4' ｜ 第二行 ｜ 第三行 ｜ 第四行"],
      ['/Users/ann', '/Users/anna/a.mp4 file:///users/ann/a', '/Users/anna/a.mp4 file://~/a'],
      ['/Users/小安', 'file:///Users/%E5%B0%8F%E5%AE%89/a', 'file://~/a'],
      ['C:\\Users\\a.b', 'C:\\Users\\a.b\\x c:/users/a.b/x "C:\\\\Users\\\\a.b\\\\x" C:\\Users\\aXb\\x', '~\\x ~/x "~\\\\x" C:\\Users\\aXb\\x'],
    ];
    for (const [i, [home, text, clean]] of cases.entries()) {
      const { log, path } = createLog({ path: join(dir, `${i}.log`), home });
      await log(text);
      expect((await readFile(path, 'utf8')).slice(20)).toBe(`${clean}\n`);
    }
    const { log, path } = createLog({ path: join(dir, 'long.log'), home: '/Users/ann' });
    await log(`${'x'.repeat(995)}/Users/ann/a ${'y'.repeat(50)}`);
    await log(`${'x'.repeat(995)}sk-ant-api03-abcdefgh`);
    expect(await readFile(path, 'utf8')).not.toMatch(/Users|sk-/);
  } finally { await rm(dir, { recursive: true }); }
});
it('寫不進去的記錄檔不影響 App', async () => {
  // 上一層是檔案，不是資料夾。
  const { log } = createLog({ path: join(import.meta.filename, 'a.log') });
  await expect(log('x')).resolves.toBeUndefined();
});

describe('介面和主程序之間', () => {
  const connect = async (call: (name: string, ...args: any[]) => unknown) => {
    vi.stubGlobal('window', { yuyuEditor: { call: async (name: string, ...args: unknown[]) => call(name, ...args), onProgress: () => () => {}, onHidden: () => () => {}, dropped: async () => [] } });
    const { desktop } = await import('../src/platform/desktop');
    return desktop();
  };
  it('改存成別的檔名時，寫完之後看得到新的位置和說明', async () => {
    const p = await connect((name) => (name === 'export:begin' ? { handle: 1, path: '/a.mp4' } : name === 'export:end' ? { path: '/a 2.mp4', note: '存成「a 2.mp4」' } : undefined));
    const { writer, saved } = (await p.saveVideo('a.mp4'))!;
    expect(saved.label).toBe('/a.mp4');
    await writer.close();
    expect([saved.label, saved.note]).toEqual(['/a 2.mp4', '存成「a 2.mp4」']);
  });
  it('聽寫不管在哪一步取消都會停，也會通知主程序', async () => {
    const calls: string[] = [];
    const p = await connect((name) => { calls.push(name); return name === 'speech:begin' ? '編號' : name === 'speech:run' ? new Promise((_, no) => setTimeout(no, 20, new Error('已取消'))) : undefined; });
    const sound = async function* (n: number, control: AbortController) { for (let i = 0; i < 3; i++) { if (i === n) control.abort(); yield new Int16Array(2); } };
    for (const at of [0, 2, 9]) {
      calls.length = 0;
      const control = new AbortController();
      const run = p.speech.transcribe('small', sound(at, control), () => {}, control.signal);
      if (at === 9) setTimeout(() => control.abort(), 5);
      await expect(run).rejects.toThrow();
      expect([calls.includes('speech:cancel'), calls.includes('speech:run')]).toEqual([true, at === 9]);
    }
  });
  it('校對取消時，用同一個編號通知主程序中斷', async () => {
    const calls: unknown[][] = [];
    const p = await connect((...a) => { calls.push(a); return a[0] === 'claude:ask' ? new Promise((_, no) => setTimeout(no, 10, new Error('已取消'))) : undefined; });
    const control = new AbortController();
    const run = p.claude.ask({ model: 'm', content: 'c' }, control.signal);
    control.abort();
    await expect(run).rejects.toThrow('已取消');
    expect(calls[1]).toEqual(['claude:cancel', calls[0][1]]);
    await expect(p.claude.ask({ model: 'm', content: 'c' }, control.signal)).rejects.toThrow();
    expect(calls).toHaveLength(2);
  });
});

it('主程序用到的每個檔案都會打包進去，除錯和 Node 的入口都關掉', async () => {
  const app = join(import.meta.dirname, '..');
  const { build } = JSON.parse(await readFile(join(app, 'package.json'), 'utf8'));
  const seen = new Set<string>();
  const follow = async (name: string): Promise<void> => {
    if (seen.has(name)) return;
    seen.add(name);
    const code = await readFile(join(app, 'electron', name), 'utf8');
    for (const [, next] of code.matchAll(/(?:from|dirname,) '(?:\.\/)?([\w]+\.(?:mjs|cjs))'/g)) await follow(next);
    for (const [, shared] of code.matchAll(/'\.\.\/(src\/shared)\/\w+\.json'/g)) expect(build.files).toContain(`${shared}/*.json`);
  };
  await follow('main.mjs');
  expect(seen.size).toBeGreaterThan(6);
  for (const name of seen) expect(build.files, name).toContain(`electron/${name}`);
  expect(build.electronFuses).toMatchObject({ runAsNode: false, enableNodeOptionsEnvironmentVariable: false, enableNodeCliInspectArguments: false, onlyLoadAppFromAsar: true });
});
