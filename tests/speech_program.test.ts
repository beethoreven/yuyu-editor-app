import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
// @ts-expect-error 主程序是純 JavaScript
import { createSpeech } from '../electron/speech.mjs';

const DATA = Buffer.from('模型的內容'.repeat(100));
const model = { id: 'small', url: 'https://huggingface.co/x', bytes: DATA.length, sha256: createHash('sha256').update(DATA).digest('hex'), prompt: '提示' };
let dir: string;
let logs: string[];
let reports: [string, number][];
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'speech-')); logs = []; reports = []; });
afterEach(() => rm(dir, { recursive: true }));
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** 假的辨識程式：一小段 shell，收到的參數和真的一樣。 */
async function program(code: string): Promise<string> {
  const path = join(dir, 'program');
  await writeFile(path, `#!/bin/sh\n${code}\n`);
  await chmod(path, 0o755);
  return path;
}
const make = (more = {}) => createSpeech({
  models: join(dir, 'models'), temp: join(dir, 'temp'), binary: () => join(dir, 'program'), list: [model],
  report: (name: string, ratio: number) => { reports.push([name, ratio]); }, log: (t: string) => { logs.push(t); }, fetchModel: async () => ({ ok: true, body: [DATA] }), ...more,
});
const install = async (data = DATA) => { await mkdir(join(dir, 'models'), { recursive: true }); await writeFile(join(dir, 'models', 'small.bin'), data); };
const inModels = () => readdir(join(dir, 'models'));

describe('下載模型', () => {
  it('介面只能指定有在清單上的 id，網址和檢查碼由主程序決定', async () => {
    const urls: string[] = [];
    const { actions } = make({ fetchModel: async (url: string) => { urls.push(url); return { ok: true, body: [DATA] }; } });
    await expect(actions['speech:download']('../x')).rejects.toThrow('沒有這個模型');
    await expect(actions['speech:download']({ ...model, url: 'https://example.com' })).rejects.toThrow('沒有這個模型');
    await actions['speech:download']('small');
    expect([urls, await actions['speech:installed'](), await inModels()]).toEqual([[model.url], ['small'], ['small.bin']]);
  });
  it('真的清單上每個模型都固定在某一版，有大小和檢查碼', async () => {
    const list = JSON.parse(await readFile(join(import.meta.dirname, '../src/shared/models.json'), 'utf8')) as (typeof model)[];
    for (const m of list) expect([/^https:\/\/huggingface\.co\/[^/]+\/[^/]+\/resolve\/[0-9a-f]{40}\//.test(m.url), m.bytes > 0, /^[0-9a-f]{64}$/.test(m.sha256)]).toEqual([true, true, true]);
  });
  it('關掉畫面再打開：查得到進度，再按一次是接著等同一次，不會重新下載', async () => {
    let more!: () => void;
    let times = 0;
    const body = async function* () { yield DATA.subarray(0, 500); await new Promise<void>((r) => { more = r; }); yield DATA.subarray(500); };
    const { actions, busy } = make({ fetchModel: async () => { times++; return { ok: true, body: body() }; } });
    const first = actions['speech:download']('small');
    await wait(50);
    expect(actions['speech:downloading']()).toEqual({ small: 500 / DATA.length });
    expect(busy()).toBe('語音模型還在下載');
    const second = actions['speech:download']('small');
    more();
    await Promise.all([first, second]);
    expect([times, actions['speech:downloading'](), busy(), reports[0]]).toEqual([1, {}, undefined, ['download:small', 500 / DATA.length]]);
  });
  it('取消之後馬上重新下載，不會撞在一起', async () => {
    let stuck = true;
    const { actions } = make({
      fetchModel: async (_: string, { signal }: { signal: AbortSignal }) => ({ ok: true, body: stuck ? (async function* () { yield DATA.subarray(0, 5); await new Promise((_, no) => signal.addEventListener('abort', () => setTimeout(no, 30, new Error('斷線')))); })() : [DATA] }),
    });
    const first = actions['speech:download']('small');
    await wait(30);
    actions['speech:cancel-download']('small');
    stuck = false;
    const second = actions['speech:download']('small');
    await expect(first).rejects.toThrow('已取消');
    await second;
    expect(await inModels()).toEqual(['small.bin']);
  });
  it('內容和需要的不同時，請使用者更新 App，不是叫人一直重試；沒下載完才說再試一次', async () => {
    const other = make({ fetchModel: async () => ({ ok: true, body: [Buffer.alloc(DATA.length)] }) });
    await expect(other.actions['speech:download']('small')).rejects.toThrow('請更新 App');
    const longer = make({ fetchModel: async () => ({ ok: true, body: [DATA, DATA] }) });
    await expect(longer.actions['speech:download']('small')).rejects.toThrow('請更新 App');
    const short = make({ fetchModel: async () => ({ ok: true, body: [DATA.subarray(5)] }) });
    await expect(short.actions['speech:download']('small')).rejects.toThrow('再試一次');
    expect(await inModels()).toEqual([]);
  });
  it('刪不掉沒下載完的檔案，查詢照樣有結果', async () => {
    await install();
    // 用資料夾代替被別的程式開著、刪不掉的檔案。
    await mkdir(join(dir, 'models', 'small.bin.part', '裡面'), { recursive: true });
    expect(await make().actions['speech:installed']()).toEqual(['small']);
    expect(logs).toHaveLength(1);
  });
});

describe.skipIf(process.platform === 'win32')('辨識', () => {
  const record = async (actions: any) => { const id = await actions['speech:begin'](); await actions['speech:append'](id, new Uint8Array([1, 2])); return id as string; };
  const clean = async () => (existsSync(join(dir, 'temp')) ? readdir(join(dir, 'temp')) : []);
  it('把聲音、模型和提示交給程式，回報進度，做完清掉聲音', async () => {
    await install();
    await program('echo 50 >&2; printf \'[{"text":"%s","n":%s}]\' "$4" "$(wc -c < "$2" | tr -d " ")"');
    const { actions } = make();
    expect(await actions['speech:run'](await record(actions), 'small')).toEqual([{ text: '提示', n: 2 }]);
    expect([reports, await clean()]).toEqual([[['speech', 0.5]], []]);
  });
  it('模型的內容被換掉時不執行，移除並請使用者重新下載', async () => {
    await install(Buffer.alloc(DATA.length));
    await program(`touch "${join(dir, 'ran')}"; echo '[]'`);
    const { actions } = make();
    expect(await actions['speech:installed']()).toEqual(['small']);
    await expect(actions['speech:run'](await record(actions), 'small')).rejects.toThrow('重新下載');
    expect([existsSync(join(dir, 'ran')), await actions['speech:installed'](), await clean()]).toEqual([false, [], []]);
  });
  it('聲音取完到程式啟動之間按取消也有效，程式不會被執行', async () => {
    await install();
    await program(`touch "${join(dir, 'ran')}"; echo '[]'`);
    let go!: () => void;
    const { actions } = make({ binary: () => new Promise((r) => { go = () => r(join(dir, 'program')); }) });
    const id = await record(actions);
    const run = actions['speech:run'](id, 'small');
    await wait(50);
    await actions['speech:cancel'](id);
    go();
    await expect(run).rejects.toThrow('已取消');
    expect([existsSync(join(dir, 'ran')), await clean()]).toEqual([false, []]);
  });
  it('還在取聲音時取消，之後送來的聲音不收，也不能開始辨識', async () => {
    const { actions } = make();
    const id = await record(actions);
    await actions['speech:cancel'](id);
    await expect(actions['speech:append'](id, new Uint8Array(1))).rejects.toThrow('已取消');
    await expect(actions['speech:run'](id, 'small')).rejects.toThrow('已取消');
    expect(await clean()).toEqual([]);
  });
  it('辨識中取消會停掉程式，馬上再開始也可以；同時跑兩份會擋下', async () => {
    await install();
    await program('exec sleep 20');
    const { actions, busy } = make();
    const first = await record(actions);
    const stopped = expect(actions['speech:run'](first, 'small')).rejects.toThrow('已取消');
    await wait(100);
    expect(busy()).toBe('字幕還在聽寫');
    await expect(actions['speech:run'](await record(actions), 'small')).rejects.toThrow('正在辨識另一段聲音');
    await actions['speech:cancel'](first);
    await program('echo "[]"');
    const again = actions['speech:run'](await record(actions), 'small');
    await stopped;
    expect([await again, busy(), await clean()]).toEqual([[], undefined, []]);
  });
  it('程式失敗時，原因寫進記錄檔', async () => {
    await install();
    await program('echo 10 >&2; echo "error failed to load model" >&2; exit 1');
    const { actions } = make();
    await expect(actions['speech:run'](await record(actions), 'small')).rejects.toThrow('換一個模型');
    expect(logs.join()).toContain('failed to load model');
  });
  it('結果讀不出來時，聽到的內容不會寫進錯誤訊息或記錄檔', async () => {
    await install();
    await program('echo "今天去海邊"');
    const { actions } = make();
    await expect(actions['speech:run'](await record(actions), 'small')).rejects.toThrow(/^語音辨識失敗/);
    expect(logs.join()).not.toContain('海邊');
  });
  it('頁面不見時，聽寫停掉，下載繼續', async () => {
    await install();
    await program('exec sleep 20');
    let more!: () => void;
    const { actions, release } = make({ list: [model, { ...model, id: 'base' }], fetchModel: async () => ({ ok: true, body: (async function* () { await new Promise<void>((r) => { more = r; }); yield DATA; })() }) });
    const download = actions['speech:download']('base');
    const run = actions['speech:run'](await record(actions), 'small');
    await wait(50);
    void release();
    await expect(run).rejects.toThrow('已取消');
    more();
    await download;
    expect(await actions['speech:installed']()).toEqual(['small', 'base']);
  });
});
