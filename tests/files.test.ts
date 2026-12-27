import { chmod, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, truncate, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
// @ts-expect-error 主程序是純 JavaScript
import { createFiles } from '../electron/files.mjs';

let dir: string;
let picks: string[];
let target: string;
let logs: string[];
/** Windows 不能用 chmod 擋讀取，建立連結也要特別的權限；root 則什麼都讀得到。 */
const locks = process.platform !== 'win32' && process.getuid?.() !== 0;
let opened: { release(): Promise<void> }[];
const trashed: string[] = [];
const make = (more = {}) => {
  const files = createFiles({
    root: join(dir, 'p'), exports: dir, known: join(dir, 'known.json'), log: (t: string) => { logs.push(t); },
    dialog: { showSaveDialog: async () => ({ filePath: target }), showOpenDialog: async () => ({ filePaths: picks }) },
    shell: { trashItem: async (p: string) => { trashed.push(p); }, showItemInFolder: () => {} }, ...more,
  });
  opened.push(files);
  return files;
};
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'files-')); trashed.length = 0; picks = []; target = join(dir, 'out.mp4'); logs = []; opened = []; });
afterEach(async () => { for (const f of opened) await f.release(); await rm(dir, { recursive: true }); });
const project = async (id: string, media: Record<string, unknown> = {}) => {
  await mkdir(join(dir, 'p', id), { recursive: true });
  await writeFile(join(dir, 'p', id, 'project.json'), JSON.stringify({ media }));
};
const file = async (name: string, text = 'abc') => { await writeFile(join(dir, name), text); return join(dir, name); };
/** 專案資料夾，不含測試自己放的清單檔。 */
const inFolder = (id: string) => readdir(join(dir, 'p', id)).then((l) => l.sort());
const remembered = async () => JSON.parse(await readFile(join(dir, 'known.json'), 'utf8')) as { chosen: string[]; partial: string[]; staged: string[] };
const DAY = 86_400_000;
const age = async (path: string, ms: number) => { const then = new Date(Date.now() - ms); await utimes(path, then, then); };

describe('哪些檔案讀得到', () => {
  it('選過的素材重開之後還讀得到；只寫在專案檔裡的讀不到', async () => {
    const [mine, other] = [await file('a.mp4'), await file('b.mp4')];
    const first = make();
    await first.prepare();
    await expect(first.actions['files:open']('一', mine)).rejects.toThrow('沒有被選取過');
    picks = [mine];
    expect(await first.actions['files:pick']('visual', true)).toEqual([{ name: 'a.mp4', location: mine }]);
    const { actions } = make();
    const { handle, size } = await actions['files:open']('一', mine);
    expect([size, String(await actions['files:read'](handle, 1, 3))]).toEqual([3, 'bc']);
    await actions['files:close'](handle);
    // 別人給的專案檔寫了沒選過的位置。
    await project('外來', { b: { location: other } });
    await actions['projects:list']();
    await actions['project:read']('外來', 'project.json');
    await actions['project:write']('外來', 'project.json', JSON.stringify({ media: { b: { location: other } } }));
    await expect(actions['files:open']('外來', other)).rejects.toThrow('沒有被選取過');
  });
  it('第一次有清單時，用現有的專案建立，不用全部重新指定；之後加進來的專案不算', async () => {
    const [a, b, c, d] = await Promise.all(['a.mp4', 'b.mp4', 'c.mp4', 'd.mp4'].map((n) => file(n)));
    await project('一', { a: { location: a }, x: { location: 'project:x.mp4' }, 壞: null });
    await writeFile(join(dir, 'p', '一', 'project.previous.json'), JSON.stringify({ media: { b: { location: b } } }));
    await project('二', { c: { location: c } });
    await mkdir(join(dir, 'p', '壞掉的'));
    await writeFile(join(dir, 'p', '壞掉的', 'project.json'), '{"for');
    await make({ windows: false }).prepare();
    await project('三', { d: { location: d } });
    const { actions, prepare } = make({ windows: false });
    await prepare();
    for (const path of [a, b, c]) await actions['files:close']((await actions['files:open']('一', path)).handle);
    await expect(actions['files:open']('三', d)).rejects.toThrow('沒有被選取過');
  });
  it('第一次建立清單時不收網路位置，Windows 完全不建立', async () => {
    const mine = await file('a.mp4');
    await project('一', { a: { location: mine }, b: { location: '\\\\server\\share\\b.mp4' }, c: { location: '//server/share/c.mp4' } });
    await make({ windows: false }).prepare();
    expect((await remembered()).chosen).toEqual([mine]);
    await rm(join(dir, 'known.json'));
    await make({ windows: true }).prepare();
    expect((await remembered()).chosen).toEqual([]);
  });
  it('清單檔壞掉時留一份、從空的開始，不會改信專案檔', async () => {
    const mine = await file('a.mp4');
    await project('一', { a: { location: mine } });
    for (const bad of ['{"cho', '', 'null', '{"chosen":5}']) {
      await writeFile(join(dir, 'known.json'), bad);
      const { actions, prepare } = make();
      await prepare();
      await expect(actions['files:open']('一', mine)).rejects.toThrow('沒有被選取過');
      expect([(await remembered()).chosen, await readFile(join(dir, 'known.json.old'), 'utf8')]).toEqual([[], bad]);
    }
    expect(logs.join()).not.toContain('cho');
  });
  it('專案刪掉或換了素材，重開之後就不再記得；這次才選的留著', async () => {
    const [used, kept, gone, fresh] = await Promise.all(['a.mp4', 'b.mp4', 'c.mp4', 'd.mp4'].map((n) => file(n)));
    const first = make();
    await first.dropped([used, kept, gone]);
    await project('一', { a: { location: used } });
    await writeFile(join(dir, 'p', '一', 'project.previous.json'), JSON.stringify({ media: { b: { location: kept } } }));
    const second = make();
    await second.dropped([fresh]);
    await second.prepare();
    expect((await remembered()).chosen.sort()).toEqual([used, kept, fresh].sort());
    expect(await second.actions['files:open']('一', fresh)).toMatchObject({ size: 3 });
    await expect(second.actions['files:open']('一', gone)).rejects.toThrow('沒有被選取過');
  });
  it('有一份專案檔讀不出來，或整個專案位置不在時，選過的位置一個都不清', async () => {
    const mine = await file('a.mp4');
    await make().dropped([mine]);
    await make().prepare();
    expect((await remembered()).chosen).toEqual([mine]);
    await project('好的');
    await mkdir(join(dir, 'p', '壞的'));
    await writeFile(join(dir, 'p', '壞的', 'project.json'), '{"for');
    await make().prepare();
    expect((await remembered()).chosen).toEqual([mine]);
    await rm(join(dir, 'p', '壞的'), { recursive: true });
    await make().prepare();
    expect((await remembered()).chosen).toEqual([]);
  });
  it('頁面沒有辦法自己把位置加進來，拖進視窗的另外走一條', async () => {
    const mine = await file('a.mov');
    const { actions, dropped } = make();
    expect(actions).not.toHaveProperty('files:allow');
    expect(await dropped([mine])).toEqual([{ name: 'a.mov', location: mine }]);
    expect(await actions['files:open']('', mine)).toMatchObject({ size: 3 });
  });
  it('只開得了認得的種類，而且要是一般的檔案；一次讀的長度有上限', async () => {
    const [key, video, small] = [await file('id_rsa'), await file('a.mp4', ''), await file('x.ts')];
    await truncate(video, 100 << 20);
    await mkdir(join(dir, '資料夾.mp4'));
    const { actions, dropped } = make();
    await dropped([key, video, small, join(dir, '資料夾.mp4')]);
    await expect(actions['files:open']('', key)).rejects.toThrow('不支援');
    await expect(actions['files:open']('', join(dir, '資料夾.mp4'))).rejects.toThrow('不是檔案');
    expect(await actions['files:open']('', small)).toMatchObject({ size: 3 });
    const { handle } = await actions['files:open']('', video);
    expect((await actions['files:read'](handle, 0, 64 << 20)).length).toBe(64 << 20);
    for (const [a, b] of [[0, (64 << 20) + 1], [-1, 1], [2, 1], [0, 0.5]]) await expect(actions['files:read'](handle, a, b)).rejects.toThrow('範圍不對');
  });
  it('專案和檔案的名稱都只能是一層，跳不出專案資料夾', async () => {
    const { actions } = make();
    await project('一');
    await mkdir(join(dir, 'p', '一', '裡面'));
    for (const [id, name] of [['..', 'x'], ['', 'x'], ['.', 'x'], ['一/裡面', 'x'], ['一', '../../x'], ['一', '..'], ['一', ''], ['一', '裡面/x'], ['一', '..\\x'], ['一', undefined]]) {
      for (const run of [() => actions['project:write'](id, name, 'x'), () => actions['project:rename'](id, name, 'y'), () => actions['project:rename'](id, 'project.json', name), () => actions['project:place'](id, name), () => actions['project:read'](id, name)]) {
        await expect(run(), `${id} ${name}`).rejects.toThrow('不在專案資料夾');
      }
    }
    // 帶著半成品的開頭也不能騙過去：正式的專案一定進垃圾桶，不會直接刪除。
    for (const id of ['..', '', '.', '../p/一', '.unfinished-x/../一']) for (const name of ['projects:remove', 'projects:copy']) await expect(actions[name](id)).rejects.toThrow('不在專案資料夾');
    expect([trashed, await inFolder('一')]).toEqual([[], ['project.json', '裡面'].sort()]);
  });
  it.runIf(locks)('專案資料夾裡的連結指到外面時讀不到，也不會寫到外面去', async () => {
    const secret = await file('secret.txt', '祕密');
    await project('一');
    for (const name of ['link.mp4', 'cover.jpg', 'x.json']) await symlink(secret, join(dir, 'p', '一', name));
    await symlink('project.json', join(dir, 'p', '一', '裡面的.json'));
    const { actions } = make();
    await expect(actions['files:open']('一', 'project:link.mp4')).rejects.toThrow('不在專案資料夾');
    await expect(actions['project:read']('一', 'x.json')).rejects.toThrow('不在專案資料夾');
    expect(await actions['project:read']('一', '裡面的.json')).toContain('media');
    expect((await actions['projects:list']())[0].cover).toBeUndefined();
    await actions['project:write']('一', 'x.json', '新的');
    expect([await readFile(secret, 'utf8'), await actions['project:read']('一', 'x.json')]).toEqual(['祕密', '新的']);
  });
  it.runIf(locks)('專案資料夾自己是連結、或裡面有連到外面的資料夾時，讀和寫都拒絕', async () => {
    await mkdir(join(dir, '外面'));
    await writeFile(join(dir, '外面', 'project.json'), '{"外面":1}');
    await project('一');
    await symlink(join(dir, '外面'), join(dir, 'p', '連結'));
    await symlink(join(dir, '外面'), join(dir, 'p', '一', '連結'));
    const { actions } = make();
    for (const run of [
      () => actions['project:read']('連結', 'project.json'), () => actions['files:open']('連結', 'project:project.json'), () => actions['project:write']('連結', '新檔.txt', 'x'), () => actions['project:place']('連結', '新檔.mp4'),
      () => actions['project:rename']('連結', 'project.json', 'x.json'), () => actions['project:tidy']('連結', ['project.json']), () => actions['projects:copy']('連結'), () => actions['projects:remove']('連結'),
      () => actions['project:write']('一', '連結/新檔.txt', 'x'), () => actions['project:place']('一', '連結/新檔.mp4'), () => actions['project:rename']('一', 'project.json', '連結/x.json'),
    ]) await expect(run()).rejects.toThrow('不在專案資料夾');
    expect([await readdir(join(dir, '外面')), await actions['projects:list'](), trashed]).toMatchObject([['project.json'], [{ id: '一' }], []]);
  });
});

describe('專案清單', () => {
  it.runIf(locks)('一個專案讀不到，其他照常列出來，並說明原因', async () => {
    for (const id of ['好的', '沒封面', '壞的']) await project(id);
    await writeFile(join(dir, 'p', '沒封面', 'cover.jpg'), 'x');
    await chmod(join(dir, 'p', '沒封面', 'cover.jpg'), 0);
    await chmod(join(dir, 'p', '壞的', 'project.json'), 0);
    const list = (await make().actions['projects:list']()) as { id: string; text?: string; cover?: unknown; problem?: string }[];
    const of = (id: string) => list.find((p) => p.id === id)!;
    expect(list).toHaveLength(3);
    expect([!!of('好的').text, !!of('沒封面').text, of('沒封面').cover, of('壞的').text]).toEqual([true, true, undefined, undefined]);
    expect(of('壞的').problem).toContain('沒有權限');
  });
  it('存檔的兩次改名之間當掉，清單上還看得到最後的內容', async () => {
    await mkdir(join(dir, 'p', '一'), { recursive: true });
    await writeFile(join(dir, 'p', '一', 'project.previous.json'), '舊');
    await writeFile(join(dir, 'p', '一', 'project.json.tmp'), '新');
    expect(await make().actions['projects:list']()).toMatchObject([{ id: '一', text: '新' }]);
  });
  it('專案名稱避開 Windows 不能用的寫法', async () => {
    const { actions } = make();
    const named = async (name: string) => actions['projects:finish'](await actions['projects:stage'](), name);
    expect(await named('一：二?')).toBe('一：二');
    expect([await named('等等...'), await named('等等')]).toEqual(['等等', '等等 2']);
    expect(await named('con')).toBe('con_');
    expect(await named('...')).toBe('新影片');
  });
  it('在 Windows 上，素材名稱有不能用的字也讀得回來', async () => {
    const { actions } = make({ windows: true });
    const id = await actions['projects:stage']();
    await actions['project:write'](id, '10:30?.txt', 'abc');
    expect(await inFolder(id)).toEqual(['10_30_.txt']);
    expect(await actions['project:read'](id, '10:30?.txt')).toBe('abc');
  });
});

describe('還沒完成的專案', () => {
  it('做到一半的不會出現在清單裡，下次啟動時清掉；完成才換成正式的名稱', async () => {
    const first = make();
    const half = await first.actions['projects:stage']();
    await first.actions['project:write'](half, 'project.json', '{}');
    expect([await first.actions['projects:list'](), first.unfinished.any()]).toEqual([[], true]);
    const second = make();
    const mine = await second.actions['projects:stage']();
    await second.prepare();
    expect(await readdir(join(dir, 'p'))).toEqual([mine]);
    await second.actions['project:write'](mine, 'project.json', '{}');
    expect(await second.actions['projects:finish'](mine, '匯入的')).toBe('匯入的');
    expect([(await second.actions['projects:list']()).length, second.unfinished.any()]).toEqual([1, false]);
    await expect(second.actions['projects:finish'](mine, '再一次')).rejects.toThrow('不在了');
  });
  it('不是自己留下的半成品，可能是另一台電腦正在匯入，放了一天都沒動才清；名稱只是像的不碰', async () => {
    const make1 = async (name: string, ms: number) => { const at = join(dir, 'p', name); await mkdir(at, { recursive: true }); await writeFile(join(at, '01 a.mp4'), 'x'); await age(at, 9 * DAY); await age(join(at, '01 a.mp4'), ms); return name; };
    const busy = await make1(`.unfinished-${crypto.randomUUID()}`, DAY / 2);
    await make1(`.unfinished-${crypto.randomUUID()}`, 2 * DAY);
    const mine = await make1('.unfinished-我自己的', 9 * DAY);
    await make().prepare();
    expect((await readdir(join(dir, 'p'))).sort()).toEqual([busy, mine].sort());
  });
  it('放棄時真的刪掉，不是丟到垃圾桶；正式的專案丟到垃圾桶', async () => {
    const { actions } = make();
    const id = await actions['projects:stage']();
    await actions['projects:remove'](id);
    expect([await readdir(join(dir, 'p')), trashed]).toEqual([[], []]);
    await project('一');
    await actions['projects:remove']('一');
    expect(trashed).toEqual([join(dir, 'p', '一')]);
  });
  it('複製到一半失敗不留下半份，寫到一半的檔案不帶過去', async () => {
    await project('一');
    const half = `.${crypto.randomUUID()}.part`;
    for (const name of [half, '別的程式下載中.part']) await writeFile(join(dir, 'p', '一', name), 'x');
    const { actions } = make();
    const copy = await actions['projects:copy']('一');
    expect(await inFolder(copy)).toEqual(['project.json', '別的程式下載中.part'].sort());
    await actions['projects:remove'](copy);
    if (locks) {
      await writeFile(join(dir, 'p', '一', 'z.mp4'), 'x');
      await chmod(join(dir, 'p', '一', 'z.mp4'), 0);
      await expect(actions['projects:copy']('一')).rejects.toThrow();
      expect(await readdir(join(dir, 'p'))).toEqual(['一']);
    }
  });
  it('離開時把做到一半的都清掉', async () => {
    const { actions, unfinished } = make();
    const id = await actions['projects:stage']();
    const handle = await actions['project:place'](id, '01 a.mp4');
    await actions['export:write'](handle, 0, new Uint8Array(5));
    expect(unfinished.what()).toBe('還有檔案沒寫完');
    await unfinished.clear();
    expect([await readdir(join(dir, 'p')), unfinished.any(), unfinished.what()]).toEqual([[], false, undefined]);
  });
});

describe('存到外面的檔案', () => {
  const others = async () => (await readdir(dir)).filter((n) => n !== 'known.json' && n !== 'p').sort();
  it('輸出中途離開時清掉暫存檔，完成才出現正式的檔案', async () => {
    const { actions, unfinished } = make();
    const first = await actions['export:begin']('out.mp4', 'mp4');
    await actions['export:write'](first.handle, 0, new Uint8Array(5));
    expect([unfinished.any(), unfinished.what()]).toEqual([true, '影片還在輸出']);
    await unfinished.clear();
    expect(await others()).toEqual([]);
    const second = await actions['export:begin']('out.mp4', 'mp4');
    await actions['export:write'](second.handle, 0, new Uint8Array(5));
    expect(await actions['export:end'](second.handle, true)).toEqual({ path: target, note: undefined });
    expect(await others()).toEqual(['out.mp4']);
    expect(unfinished.any()).toBe(false);
  });
  it('只能輸出影片和備份檔', async () => {
    const { actions } = make();
    for (const kind of ['exe', 'command', '', null]) await expect(actions['export:begin']('out', kind)).rejects.toThrow('不支援');
  });
  it.runIf(locks)('暫存檔打不開時不記下來，下次啟動才不會去刪那個名稱的檔案', async () => {
    await mkdir(join(dir, '鎖住'));
    target = join(dir, '鎖住', 'out.mp4');
    await chmod(join(dir, '鎖住'), 0o555);
    try { await expect(make().actions['export:begin']('out.mp4', 'mp4')).rejects.toThrow(); } finally { await chmod(join(dir, '鎖住'), 0o755); }
    await file('鎖住/out.mp4.part', '使用者的');
    const next = make();
    await next.prepare();
    expect([(await remembered()).partial, await readFile(`${target}.part`, 'utf8')]).toEqual([[], '使用者的']);
  });
  it('備份和輸出的說法不一樣', async () => {
    target = join(dir, 'out.zip');
    const { actions, unfinished } = make();
    await actions['export:begin']('out.zip', 'zip');
    expect(unfinished.what()).toBe('備份還沒做完');
    await unfinished.clear();
  });
  it('原本的檔案換不掉時改存成別的名稱並說明，做好的影片不會丟掉', async () => {
    // 用同名的資料夾擋住，等於檔案正被別的程式開著。
    await mkdir(join(dir, 'out.mp4', '裡面'), { recursive: true });
    await file('out 2.mp4', '別的影片');
    const { actions } = make();
    const { handle } = await actions['export:begin']('out.mp4', 'mp4');
    await actions['export:write'](handle, 0, new TextEncoder().encode('做好的'));
    const end = await actions['export:end'](handle, true);
    expect(end.path).toBe(join(dir, 'out 3.mp4'));
    expect(end.note).toContain('out 3.mp4');
    expect([await others(), await readFile(end.path, 'utf8')]).toEqual([['out 2.mp4', 'out 3.mp4', 'out.mp4'], '做好的']);
    expect(() => actions['files:reveal'](end.path)).not.toThrow();
    expect(() => actions['files:reveal'](join(dir, 'out 2.mp4'))).toThrow('不能開啟');
  });
  it('收尾失敗之後還能放棄，不留下暫存檔', async () => {
    const { actions, unfinished } = make();
    await project('一');
    await mkdir(join(dir, 'p', '一', 'a.mp4', '裡面'), { recursive: true });
    const handle = await actions['project:place']('一', 'a.mp4');
    await expect(actions['export:end'](handle, true)).rejects.toThrow();
    expect(unfinished.any()).toBe(true);
    await actions['export:end'](handle, false);
    expect([await inFolder('一'), unfinished.any()]).toEqual([['a.mp4', 'project.json'], false]);
  });
  it('旁邊剛好有同名的暫存檔，不會被清空', async () => {
    await file('out.mp4.part', '使用者的');
    const { actions } = make();
    const { handle } = await actions['export:begin']('out.mp4', 'mp4');
    await actions['export:end'](handle, true);
    expect([await others(), await readFile(join(dir, 'out.mp4.part'), 'utf8')]).toEqual([['out.mp4', 'out.mp4.part'], '使用者的']);
  });
  it('輸出到一半 App 當掉，下次啟動時清掉寫到一半的檔案', async () => {
    const first = make();
    await first.actions['export:begin']('out.mp4', 'mp4');
    expect(await others()).toEqual(['out.mp4.part']);
    const second = make();
    await second.prepare();
    expect(await others()).toEqual([]);
    expect(JSON.parse(await readFile(join(dir, 'known.json'), 'utf8')).partial).toEqual([]);
  });
  it('蓋掉舊的字幕檔時，寫不進去也不會弄壞原本的', async () => {
    target = await file('字幕.srt', '舊的');
    const { actions } = make();
    await expect(actions['files:save-text']('字幕.srt', { 不能寫: 1 })).rejects.toThrow();
    expect([await readFile(target, 'utf8'), await others()]).toEqual(['舊的', ['字幕.srt']]);
    expect(await actions['files:save-text']('字幕.srt', '新的')).toBe(target);
    expect(await readFile(target, 'utf8')).toBe('新的');
  });
  it.runIf(locks)('資料夾不准放暫存檔時，字幕直接寫進選好的檔案', async () => {
    await mkdir(join(dir, '鎖住'));
    target = await file('鎖住/字幕.srt', '舊的');
    await chmod(join(dir, '鎖住'), 0o555);
    try { expect(await make().actions['files:save-text']('字幕.srt', '新的')).toBe(target); } finally { await chmod(join(dir, '鎖住'), 0o755); }
    expect(await readFile(target, 'utf8')).toBe('新的');
  });
});

describe('清理專案資料夾', () => {
  it('只刪指定的那幾個；檔名再像都不會用猜的', async () => {
    await project('一');
    const made = ['去背-0a1b2c3d.mp4', '0a1b2c3d-Café.ttf'];
    const mine = ['20261225-生日.mp4', '01 20261225-生日.mp4', '旁白.m4a', '去背-ffffffff.mp4', '修復-0a1b2c3d.mp4', '海邊.mp4', '別的程式.part', '.x.part'];
    const [old, busy] = [`.${crypto.randomUUID()}.part`, `.${crypto.randomUUID()}.part`];
    for (const name of [...made, ...mine, old, busy]) await writeFile(join(dir, 'p', '一', name), 'x');
    for (const name of [...mine, old]) await age(join(dir, 'p', '一', name), 9 * DAY);
    await make().actions['project:tidy']('一', [...made, '已經不在的.mp4']);
    expect([await inFolder('一'), trashed]).toEqual([[...mine, busy, 'project.json'].sort(), []]);
  });
  it.runIf(locks)('刪不掉時會說，介面才會留著登記；使用者選過而沒刪的不算', async () => {
    await project('一');
    const path = join(dir, 'p', '一');
    await writeFile(join(path, '修復-0a1b2c3d.mp4'), 'x');
    const { actions } = make();
    await chmod(path, 0o555);
    try { await expect(actions['project:tidy']('一', ['修復-0a1b2c3d.mp4'])).rejects.toThrow('刪不掉'); } finally { await chmod(path, 0o755); }
    await make().dropped([join(path, '修復-0a1b2c3d.mp4')]);
    await expect(make().actions['project:tidy']('一', ['修復-0a1b2c3d.mp4'])).resolves.toBeUndefined();
  });
  it('專案本身的檔案、大小寫不同的寫法、資料夾和外面的都不刪', async () => {
    const other = await file('外面.mp4');
    await project('一');
    await project('二');
    await mkdir(join(dir, 'p', '一', '資料夾'));
    const own = ['project.previous.json', 'project.json.tmp', 'made.json', 'cover.jpg'];
    for (const name of own) await writeFile(join(dir, 'p', '一', name), '{}');
    const { actions } = make();
    await actions['project:tidy']('一', ['project.json', 'PROJECT.JSON', ...own, 'Cover.JPG', '資料夾', '../二/project.json', '../../外面.mp4', other, '..', '', null]);
    expect([await inFolder('一'), await inFolder('二'), await readFile(other, 'utf8')]).toEqual([['project.json', ...own, '資料夾'].sort(), ['project.json'], 'abc']);
    await expect(actions['project:tidy']('..', ['p'])).rejects.toThrow('不在專案資料夾');
  });
  it('使用者選過的，就算登記過也不刪，不管是哪一次打開 App 時選的', async () => {
    await project('一');
    const [picked, plain] = [join(dir, 'p', '一', '修復-0a1b2c3d.mp4'), join(dir, 'p', '一', '修復-1a1b2c3d.mp4')];
    for (const path of [picked, plain]) await writeFile(path, 'x');
    await make().dropped([picked]);
    // 沒有先呼叫 prepare，清理之前要自己把清單讀進來。
    await make().actions['project:tidy']('一', ['修復-0a1b2c3d.mp4', '修復-1a1b2c3d.mp4']);
    expect(await inFolder('一')).toEqual(['project.json', '修復-0a1b2c3d.mp4'].sort());
  });
  it.runIf(locks)('連結不刪也不跟著走；從別的路徑選到同一個檔案也認得', async () => {
    const outside = await file('外面.mp4');
    await project('一');
    await symlink(outside, join(dir, 'p', '一', '連結.mp4'));
    await writeFile(join(dir, 'p', '一', '修復-0a1b2c3d.mp4'), 'x');
    await symlink(join(dir, 'p'), join(dir, '捷徑'));
    const { actions, dropped } = make();
    await dropped([join(dir, '捷徑', '一', '修復-0a1b2c3d.mp4')]);
    await actions['project:tidy']('一', ['連結.mp4', '修復-0a1b2c3d.mp4']);
    expect([await inFolder('一'), await readFile(outside, 'utf8')]).toEqual([['project.json', '修復-0a1b2c3d.mp4', '連結.mp4'].sort(), 'abc']);
  });
});

it('頁面重新載入時，開著的檔案都關掉', async () => {
  const mine = await file('a.mp4');
  const files = make();
  await files.dropped([mine]);
  const { handle } = await files.actions['files:open']('', mine);
  await files.release();
  await expect(files.actions['files:read'](handle, 0, 1)).rejects.toThrow('已經關閉');
  await files.actions['files:close'](handle);
});

it('清單檔寫不進去時，這次照樣能用', async () => {
  const mine = await file('a.mp4');
  const files = make({ known: join(dir, '沒有這個資料夾', 'known.json') });
  await files.dropped([mine]);
  expect(await files.actions['files:open']('', mine)).toMatchObject({ size: 3 });
  expect((await stat(mine)).size).toBe(3);
  expect(logs.join()).toContain('存不進去');
});
