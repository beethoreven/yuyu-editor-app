import { beforeEach, describe, expect, it, vi } from 'vitest';
import { loadProject, saveProject } from '../src/core/autosave';
import { type CaptionItem, type Media, type Project, SECOND, newClip, newProject } from '../src/core/model';
import type { Platform } from '../src/platform/platform';

/** 解碼和模型在這裡都用假的，只看編輯器怎麼處理結果。 */
const fake = vi.hoisted(() => ({ during: async (_: AbortSignal) => {}, made: 3e6, path: [] as { time: number; x: number; y: number }[], exporting: async (_: AbortSignal) => {} }));
vi.mock('../src/engine/faces', () => ({ findFaces: async (...a: unknown[]) => { await fake.during(a[5] as AbortSignal); return { from: a[2], to: a[3], frames: [{ time: 0, faces: [{}] }] }; } }));
vi.mock('../src/engine/vision', () => ({ follow: async () => { await fake.during(new AbortController().signal); return fake.path; }, keepPerson: async () => undefined, makeMatte: async () => 'project:去背' }));
vi.mock('../src/engine/enhance', () => ({ enhance: async (...a: unknown[]) => { await fake.during(a[6] as AbortSignal); return 'project:修復.mp4'; } }));
vi.mock('../src/engine/exporter', () => ({ exportVideo: async (...a: unknown[]) => fake.exporting(a[5] as AbortSignal) }));
vi.mock('../src/engine/audio', () => ({ LiveAudio: class {}, extractSpeech: async function* () { yield new Int16Array(16000); } }));
vi.mock('../src/engine/fonts', () => ({ addFont: async () => {}, removeFont: () => {}, needFont: async () => {} }));
vi.mock('../src/engine/renderer', () => ({ Renderer: class {}, TRANSITIONS: [] }));
vi.mock('../src/engine/source', async (original) => ({
  ...(await original() as object),
  describeMedia: async (_: unknown, name: string, location: string): Promise<Media> => ({ id: `m-${name}`, kind: 'video', name, location, size: 1, duration: fake.made, width: 100, height: 100, hasAudio: false }),
}));

const { Editor } = await import('../src/ui/store');
const act = await import('../src/ui/actions');
const { Cancelled, exportTo, recognize } = await import('../src/ui/tasks');
const { boardFiles, copy } = await import('../src/ui/clipboard');
const { tidy } = await import('../src/ui/tidy');

const files = new Map<string, string>();
let missing = new Set<string>();
const folder = {
  read: async (n: string) => files.get(n), write: async (n: string, t: string) => { files.set(n, t); },
  rename: async (a: string, b: string) => { files.set(b, files.get(a)!); files.delete(a); },
};
const make = (more: Partial<Platform> = {}) => ({
  kind: 'desktop', awake: () => {}, log: () => {}, onBackground: () => () => {}, folder: () => folder, store: async (_: string, n: string) => `project:${n}`,
  open: async (_: string, l: string) => { if (missing.has(l)) throw new Error('找不到檔案'); return { size: 1, read: async () => new Uint8Array(1), close() {} }; },
  saveVideo: async () => ({ writer: { write: async () => {}, close: async () => {}, abort: async () => {} }, saved: { label: '影片.mp4' } }),
  speech: { transcribe: async (_: string, sound: AsyncIterable<Int16Array>, __: unknown, signal: AbortSignal) => { for await (const _part of sound); signal.throwIfAborted(); return [{ text: '你好', start: 0, end: 500 }]; } },
  claude: { hasKey: async () => true }, ...more,
}) as unknown as Platform;
const wait = (ms = 0) => new Promise((r) => setTimeout(r, ms));
const video: Media = { id: 'v', kind: 'video', name: '片.mp4', location: '/片.mp4', size: 1, duration: 10 * SECOND, width: 100, height: 100, hasAudio: false };
function twoClips(): Project {
  const p = newProject('測試');
  p.media = { v: video };
  p.clips = [{ ...newClip(video), id: 'a', in: 2 * SECOND, out: 4 * SECOND }, { ...newClip(video), id: 'b', in: 6 * SECOND, out: 9 * SECOND }];
  return p;
}
const said = (e: InstanceType<typeof Editor>) => e.message.value?.text;
beforeEach(() => { files.clear(); missing = new Set(); Object.assign(fake, { during: async () => {}, made: 3e6, path: [], exporting: async () => {} }); });

describe('關掉專案', () => {
  it('背景工作的結果晚到，不會蓋掉重新打開之後的修改', async () => {
    let go!: () => void;
    fake.during = () => new Promise((r) => { go = r; });
    const old = new Editor('id', twoClips(), make());
    old.select({ type: 'clip', id: 'a' });
    await saveProject(folder, old.project);
    const job = act.beautify(old);
    await wait();
    const leaving = old.finish().then(() => old.close());
    go();
    await Promise.all([job, leaving]);
    const again = new Editor('id', (await loadProject(folder)).project, make());
    act.addText(again);
    await again.flush();
    old.edit((p) => ({ ...p, name: '晚到的' }));
    await wait(500);
    const { project } = await loadProject(folder);
    expect([project.items.length, project.name, project.clips[0].beauty]).toEqual([1, '測試', undefined]);
  });
  it('正在存的旁白會等它存好', async () => {
    const e = new Editor('id', twoClips(), make());
    void e.hold(wait(30).then(() => e.edit((p) => ({ ...p, name: '錄好了' }))));
    expect(await e.finish()).toBe(true);
    expect((await loadProject(folder)).project.name).toBe('錄好了');
  });
});

describe('處理途中繼續編輯', () => {
  const repair = async (e: InstanceType<typeof Editor>, meanwhile: () => void) => { e.select({ type: 'clip', id: 'a' }); fake.during = async () => meanwhile(); await act.restore(e); };
  it('修復時把片段拉長，不套用並說明，片段長度不變', async () => {
    const e = new Editor('id', twoClips(), make());
    await repair(e, () => e.editClip({ in: 0, out: 8 * SECOND }));
    expect([e.project.clips[0].in, e.project.clips[0].out, e.project.clips[0].mediaId]).toEqual([0, 8 * SECOND, 'v']);
    expect(said(e)).toContain('被拉長了');
  });
  it('修復的影片少了幾格，後面的字幕跟著畫面移', async () => {
    fake.made = 2.4 * SECOND;
    const p = twoClips();
    p.items = [{ id: 'c', type: 'caption', text: '在第二段', start: 2.5 * SECOND, duration: SECOND } as CaptionItem];
    const e = new Editor('id', p, make());
    await repair(e, () => {});
    const [a] = e.project.clips;
    expect(a.out - a.in).toBe(1.9 * SECOND);
    expect(e.project.items[0].start).toBe(2.4 * SECOND);
  });
  it('跟著目標時把它刪掉或移走，就不套用', async () => {
    fake.path = [0, 1, 2, 3].map((t) => ({ time: t * SECOND, x: 0.1 * t, y: 0.5 }));
    const e = new Editor('id', twoClips(), make());
    act.addText(e);
    const steps = () => { let n = 0; while (e.history.canUndo) { e.history.undo(); n++; } while (e.history.canRedo) e.history.redo(); return n; };
    fake.during = async () => { act.remove(e); };
    const id = e.selection!.id;
    await act.followTarget(e);
    expect(steps()).toBe(2);
    e.history.undo();
    e.select({ type: 'item', id });
    fake.during = async () => { e.editItem((i) => ({ ...i, start: i.start + SECOND })); };
    await act.followTarget(e);
    expect(said(e)).toContain('被改過');
  });
});

describe('提示上的復原', () => {
  it('按一次就收掉；之後又改了別的也收掉', () => {
    const e = new Editor('id', twoClips(), make());
    const name = (n: string) => e.edit((p) => ({ ...p, name: n }));
    name('一'); name('二');
    e.say('改好了', { label: '復原', run: () => e.history.undo() });
    const { action } = e.message.value!;
    action!.run();
    expect([e.project.name, e.message.value]).toEqual(['一', undefined]);
    e.say('改好了', { label: '復原', run: () => e.history.undo() });
    name('三');
    expect(e.message.value).toBeUndefined();
  });
});

it('一次加好幾個，打不開的不影響其他的，並說是哪一個', async () => {
  missing.add('/壞.mp4');
  const e = new Editor('id', newProject('測試'), make());
  await act.addClips(e, ['一', '壞', '二'].map((n) => ({ name: `${n}.mp4`, location: `/${n}.mp4` })));
  expect(e.project.clips).toHaveLength(2);
  expect(said(e)).toContain('「壞.mp4」');
});

it('校對途中改過的句子不算建議；沒有新建議的句子，選好的留著', () => {
  const p = twoClips();
  p.items = ['一', '二', '三'].map((text, i) => ({ id: text, type: 'caption', text, start: i * SECOND, duration: SECOND, advice: { from: text, options: [`${text}！`], reason: '' } }) as CaptionItem);
  const e = new Editor('id', p, make());
  e.setPicks({ 一: '一！', 二: '二！' });
  act.captions(e);
  e.edit((q) => ({ ...q, items: q.items.map((i) => (i.id === '三' ? { ...i, text: '改過' } as CaptionItem : i)) }));
  expect(act.addAdvice(e, new Map([['二', { from: '二', options: ['貳'], reason: '' }], ['三', { from: '三', options: ['參'], reason: '' }]]))).toBe(1);
  expect(e.picks).toEqual({ 一: '一！' });
});

describe('輸出和聽寫', () => {
  it('連按兩下只做一次，取消就真的停下來', async () => {
    let began = 0;
    fake.exporting = (signal) => { began++; return new Promise((_, no) => signal.addEventListener('abort', () => no(signal.reason))); };
    const e = new Editor('id', twoClips(), make());
    const first = exportTo(e, { quality: 720, fps: 24 });
    await expect(exportTo(e, { quality: 720, fps: 24 })).rejects.toBeInstanceOf(Cancelled);
    await wait();
    expect(e.unfinished).toBe('影片還在輸出');
    e.task.value!.cancel();
    await expect(first).rejects.toBeInstanceOf(Cancelled);
    expect([began, e.task.value]).toEqual([1, undefined]);
  });
  it('取聲音的時候取消，不會加字幕', async () => {
    const e = new Editor('id', twoClips(), make());
    const job = recognize(e, { id: 'base', name: '', note: '', bytes: 1 }, ['clips'], 'new');
    e.task.value!.cancel();
    await expect(job).rejects.toBeInstanceOf(Cancelled);
    expect(e.project.items).toEqual([]);
    await recognize(e, { id: 'base', name: '', note: '', bytes: 1 }, ['clips'], 'new');
    expect(e.project.items).toHaveLength(1);
  });
});

it('複製之後畫面會更新，工具列才會出現「貼上」；去背和美顏的檔案不會被清掉', () => {
  const p = twoClips();
  p.clips[0].cutout = { location: 'project:去背.mp4', from: 0, to: 1, mode: 'remove', color: '#000000', edge: 0 };
  const e = new Editor('id', p, make());
  e.select({ type: 'clip', id: 'a' });
  let drawn = 0;
  e.subscribe(() => drawn++);
  copy(e);
  expect(drawn).toBe(1);
  expect([boardFiles('id'), boardFiles('別的')]).toEqual([['去背.mp4'], []]);
});

describe('清理專案資料夾', () => {
  const run = async (p: Project) => { const gone: string[] = []; const made = await tidy(make({ tidy: async (_, names) => { gone.push(...names); } }), 'id', p); return { gone, made }; };
  const cut = (p: Project, name: string): Project => ({ ...p, clips: p.clips.map((c, i) => (i ? c : { ...c, cutout: { location: `project:${name}`, from: 0, to: 1, mode: 'remove', color: '#000000', edge: 0 } })) });

  it('只刪登記過、又沒在用的；使用者自己放的檔案，名稱再像也不碰', async () => {
    const e = new Editor('id', twoClips(), make());
    for (const n of ['去背-11111111.mp4', '去背-22222222.mp4', '去背-33333333.mp4']) await e.make(n, new Blob(['x']));
    // 這些不是 App 產生的，沒有登記過。
    for (const n of ['20261225-生日.mp4', '去背-44444444.mp4', '旁白.m4a']) files.set(n, '使用者的');
    files.set('project.previous.json', JSON.stringify(cut(twoClips(), '去背-22222222.mp4')));
    expect((await run(cut(twoClips(), '去背-11111111.mp4'))).gone).toEqual(['去背-33333333.mp4']);
    // 刪過的不會再列一次。
    expect((await run(cut(twoClips(), '去背-11111111.mp4'))).gone).toEqual([]);
  });
  it('錄的旁白不登記，刪掉再打開檔案也還在', async () => {
    const e = new Editor('id', twoClips(), make());
    await act.addVoice(e, new Blob(['x'], { type: 'audio/webm' }), 0, 0);
    expect(e.project.items).toHaveLength(1);
    expect((await run(twoClips())).gone).toEqual([]);
  });
  it('別人給的登記表寫了使用者的檔案，也不會刪', async () => {
    const mine = ['20261225-生日.mp4', '旁白.webm', '旁白-0a1b2c3d.webm', '塗鴉-0a1b2c3d.png', 'IMG_0001.mp4', 'project.json', '../去背-0a1b2c3d.mp4', '海邊-20261225.ogg', '叮-0a1b2c3d.ogg', '10 '.repeat(300_000)];
    files.set('made.json', JSON.stringify([...mine, '去背-0a1b2c3d.mp4', '02 美顏-0a1b2c3d.json', '0a1b2c3d-圓體.ttf', '音效-20261225.ogg']));
    expect((await run(twoClips())).gone).toEqual(['去背-0a1b2c3d.mp4', '02 美顏-0a1b2c3d.json', '0a1b2c3d-圓體.ttf', '音效-20261225.ogg']);
  });
  it('錄旁白、復原、再錄一次，兩段都留著，也不會蓋掉同名的檔案', async () => {
    const stored: string[] = [];
    const e = new Editor('id', twoClips(), make({ store: async (_, name) => { stored.push(name); return `project:${name}`; } }));
    await act.addVoice(e, new Blob(['x'], { type: 'audio/webm' }), 0, 0);
    e.history.undo();
    await act.addVoice(e, new Blob(['y'], { type: 'audio/webm' }), 0, 0);
    expect(new Set(stored).size).toBe(2);
    expect(stored.every((n) => /^旁白-[0-9a-f]{8}\.webm$/.test(n))).toBe(true);
    expect(Object.values(e.project.media).at(-1)!.name).toBe('旁白.webm');
  });
  it('登記表或備份檔壞掉時，什麼都不刪', async () => {
    const e = new Editor('id', twoClips(), make());
    await e.make('去背-11111111.mp4', new Blob(['x']));
    files.set('project.previous.json', '{壞掉');
    expect((await run(twoClips())).gone).toEqual([]);
    files.delete('project.previous.json');
    files.set('made.json', '{壞掉');
    expect((await run(twoClips())).gone).toEqual([]);
  });
});
