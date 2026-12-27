import { type ReactElement, createElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadProject } from '../src/core/autosave';
import { type CaptionItem, type Item, type Media, type Project, SECOND, type Transform, defaultTextStyle, defaultTransform, newClip } from '../src/core/model';
import { layout } from '../src/core/timeline';
import { FakePlayer, box, fire, install, mount, settle } from './dom';
import { media, project } from './helpers';

const found = vi.hoisted(() => ({ media: {} as Partial<Media> }));
vi.mock('../src/engine/renderer', () => ({ Renderer: class {}, TRANSITIONS: [] }));
vi.mock('../src/engine/source', async (original) => ({
  ...(await original() as object),
  describeMedia: async (_: unknown, name: string, location: string): Promise<Media> => ({ id: `m-${name}`, kind: 'video', name, location, size: 1, duration: 3 * SECOND, width: 100, height: 100, hasAudio: true, ...found.media }),
}));
install();
const { Editor, EditorContext } = await import('../src/ui/store');
const { Panel } = await import('../src/ui/panels');
const { RecordPanel, around, recordVoice } = await import('../src/ui/extraPanels');
const { Paper, Preview, extendStroke, relink, replaceMedia } = await import('../src/ui/Preview');
const { filtersFor } = await import('../src/ui/FilterThumbs');
const { Tips } = await import('../src/ui/Tips');
const { FILTERS, addOwnFilter } = await import('../src/engine/looks');

const files = new Map<string, string>();
const awake: [boolean, boolean | undefined][] = [];
let picks: { name: string; location: string }[] = [];
const folder = { read: async (n: string) => files.get(n), write: async (n: string, t: string) => { files.set(n, t); }, rename: async (a: string, b: string) => { files.set(b, files.get(a)!); files.delete(a); } };
const platform: any = {
  kind: 'desktop', awake: (on: boolean, screen?: boolean) => { awake.push([on, screen]); }, log() {}, folder: () => folder, pick: async () => picks, askMicrophone: async () => true,
  store: async (_: string, n: string) => { await new Promise((r) => setTimeout(r, 30)); return `project:${n}`; },
  open: async () => ({ size: 1, read: async () => new Uint8Array(1), close() {} }), claude: { hasKey: async () => true },
};
let done: (() => Promise<void>)[] = [];
afterEach(async () => { for (const f of done) await f(); done = []; files.clear(); awake.length = 0; found.media = {}; vi.restoreAllMocks(); });
async function open(p: Project, element: ReactElement) {
  const e = new Editor('id', p, platform);
  const player = new FakePlayer();
  e.player = player as any;
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const view = await mount(createElement(EditorContext.Provider, { value: e }, element));
  done.push(async () => { await view.close(); e.close(); });
  const named = (name: string) => view.root.querySelectorAll('button').find((b) => (b.getAttribute('aria-label') ?? b.textContent) === name)!;
  /** 播放到 to 秒，每秒 60 格。 */
  const play = async (to: number) => { await player.play(); await settle(); const from = player.time / SECOND; for (let i = 1; i <= (to - from) * 60; i++) { player.time = (from + i / 60) * SECOND; player.emit(); if (i % 20 === 0) await settle(); } await settle(); };
  return { e, player, named, play, ...view };
}
const text = (keyframes: { time: number; x: number }[]): Item => ({
  id: '字', type: 'text', text: '海邊', start: 0, duration: 10 * SECOND, style: defaultTextStyle(), transform: defaultTransform(),
  keyframes: keyframes.map(({ time, x }) => { const { flip: _, ...values }: Transform = { ...defaultTransform(), x }; return { time: time * SECOND, values }; }),
});

describe('字幕清單', () => {
  it('播放時換句才重畫，而且只重畫那兩句；打字只重畫那一句', async () => {
    const p = project(['片', 60]);
    let drawn: string[] = [];
    const caption = (i: number) => { const c = { id: `c${i}`, type: 'caption' as const, track: p.tracks[0].id, start: i * 3 * SECOND, duration: 3 * SECOND }; return Object.defineProperty(c, 'text', { enumerable: true, get() { drawn.push(c.id); return '海'; } }) as CaptionItem; };
    p.items = Array.from({ length: 200 }, (_, i) => caption(i));
    const { e, play, root } = await open(p, createElement(Panel));
    e.showCaptions('edit');
    await settle();
    expect(root.querySelectorAll('.caption-list li').length).toBe(200);
    expect(root.querySelector('li.on')?.textContent).toContain('0:00.0');
    drawn = [];
    await play(2.9);
    expect(drawn).toEqual([]);
    await play(3.1);
    expect(new Set(drawn)).toEqual(new Set(['c0', 'c1']));
    expect(root.querySelector('li.on')?.textContent).toContain('0:03.0');
    e.editItem((i) => ({ ...i, text: '海邊' }) as CaptionItem, 'captionc7', 'c7');
    drawn = [];
    await settle();
    expect(drawn.filter((id) => id !== 'c7').length).toBe(0);
  });
});

describe('播放中的面板', () => {
  it('位置面板播放時不重算，暫停就更新', async () => {
    const p = { ...project(['片', 20]), items: [text([{ time: 0, x: 0.5 }, { time: 10, x: 1 }])] };
    const { e, player, play, commits, root } = await open(p, createElement(Panel));
    e.setAnchor('center');
    e.select({ type: 'item', id: '字' }, 'position');
    await settle();
    const x = () => (root.querySelector('[aria-label="X 坐標"]') as any).value;
    expect(x()).toBe('960');
    await play(0.05);
    const before = commits();
    await play(5);
    expect(commits() - before).toBe(0);
    player.pause();
    await settle();
    expect(x()).toBe('1440');
    // 播放中改了坐標，改的是當下那一格。
    await play(8);
    fire(root.querySelector('[aria-label="基準點"] [aria-label="正中間"]')!, 'click');
    const y = root.querySelector('[aria-label="Y 坐標"]')!;
    fire(y, 'keydown', { key: 'ArrowDown' });
    await settle();
    const keys = (e.project.items[0] as Extract<Item, { type: 'text' }>).keyframes;
    expect(keys.map((k) => Math.round(k.time / SECOND))).toEqual([0, 8, 10]);
  });

  it('關鍵影格面板只在經過影格時重畫，播放中加的是當下的位置', async () => {
    const p = { ...project(['片', 20]), items: [text([{ time: 2, x: 0.5 }])] };
    const { e, play, commits, named } = await open(p, createElement(Panel));
    e.select({ type: 'item', id: '字' }, 'keyframes');
    await settle();
    expect([named('上一格').getAttribute('disabled'), named('下一格').getAttribute('disabled')]).toEqual(['', null]);
    await play(1);
    const before = commits();
    await play(1.9);
    expect(commits() - before).toBe(0);
    await play(3);
    expect(commits() - before).toBeLessThanOrEqual(3);
    expect([named('上一格').getAttribute('disabled'), named('下一格').getAttribute('disabled')]).toEqual([null, '']);
    await play(5);
    fire(named('在這裡加一格'), 'click');
    expect((e.project.items[0] as Extract<Item, { type: 'text' }>).keyframes.map((k) => Math.round(k.time / SECOND))).toEqual([2, 5]);
  });
  it('前一格、這一格、後一格', () => {
    const keys = (text([{ time: 1, x: 0 }, { time: 2, x: 0 }, { time: 3, x: 0 }]) as Extract<Item, { type: 'text' }>).keyframes;
    expect(around(keys, 2 * SECOND)).toEqual([0, 1, 2]);
    expect(around(keys, 2.5 * SECOND)).toEqual([1, -1, 2]);
    expect(around([], 0)).toEqual([-1, -1, -1]);
  });
});

describe('按住看原圖', () => {
  it('按住的時候面板被關掉，預覽會換回來', async () => {
    const p = project(['片', 5]);
    p.clips[0] = { ...p.clips[0], filter: { id: 'film', strength: 1 } };
    const { e, player, named } = await open(p, createElement(Panel));
    e.select({ type: 'clip', id: '片' }, 'filter');
    await settle();
    fire(named('按住看原圖'), 'pointerdown');
    await settle();
    expect((player.shown.at(-1) as Project).clips[0].filter).toBeUndefined();
    e.show(undefined);
    await settle();
    expect(player.shown.at(-1)).toBe(e.project);
  });
});

describe('濾鏡小圖', () => {
  it('只算內建的和這個專案自己的', () => {
    const own = ['own-00000000-0000-4000-8000-000000000001', 'own-00000000-0000-4000-8000-000000000002'];
    for (const id of own) addOwnFilter(id, id, (c) => c);
    const ids = filtersFor({ ...project(), luts: [{ id: own[1], name: '我的', location: '' }, { id: 'constructor', name: '', location: '' }] }).map(([id]) => id);
    expect(ids).toEqual([...Object.keys(FILTERS).filter((k) => !k.startsWith('own-')), own[1]]);
  });
});

describe('錄旁白', () => {
  /** 停止之後過一下才給聲音，和真的一樣。 */
  class Recorder {
    static last: Recorder;
    state = 'inactive'; mimeType = 'audio/webm';
    onstart?: () => void; onstop?: (() => void) | null; ondataavailable?: (x: { data: Blob }) => void;
    constructor() { Recorder.last = this; }
    start() { setTimeout(() => { this.state = 'recording'; this.onstart?.(); }, 0); }
    stop() { this.state = 'inactive'; setTimeout(() => { this.ondataavailable?.({ data: new Blob(['聲音']) }); this.onstop?.(); }, 10); }
  }
  let live = 0;
  const ready = () => { live = 0; vi.stubGlobal('MediaRecorder', Recorder); vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: async () => { live++; return { getTracks: () => [{ stop() { live--; } }] }; } } }); };

  it('錄到一半關掉專案，錄到的會先存好', async () => {
    ready();
    found.media = { kind: 'audio' };
    const { e, named } = await open(project(['片', 60]), createElement(RecordPanel));
    fire(named('開始錄音'), 'click');
    await vi.waitFor(() => expect(named('停止錄音')).toBeTruthy());
    expect([e.unfinished, live, awake]).toEqual(['正在錄旁白', 1, [[true, true]]]);
    await e.finish();
    e.close();
    expect((await loadProject(folder)).project.items.map((i) => i.type)).toEqual(['voice']);
    expect([e.unfinished, live, awake]).toEqual([undefined, 0, [[true, true], [false, true]]]);
  });

  it('等麥克風的時候離開，就不會開始錄', async () => {
    ready();
    const { e } = await open(project(['片', 60]), createElement('i'));
    const waiting = recordVoice(e, () => false, () => {});
    expect(e.unfinished).toBe('正在錄旁白');
    await e.finish();
    expect(await waiting).toBeUndefined();
    expect([e.unfinished, live, awake, e.project.items]).toEqual([undefined, 0, [], []]);
  });
});

describe('塗鴉', () => {
  it('畫的時候只補新的一段，放開才存進編輯器', async () => {
    const log: string[] = [];
    const pen = new Proxy({}, { get: (_, k) => (...a: number[]) => { log.push(`${String(k)} ${a.map((v) => Math.round(v)).join(' ')}`); }, set: () => true });
    const { e, root } = await open(project(['片', 5]), createElement('div', {}, createElement(Paper, { width: 100, height: 100 })));
    const paper = root.querySelector('.paper')!;
    [paper.pen, paper.rect] = [pen, box(0, 0, 100, 100)];
    let told = 0;
    e.subscribe(() => { told++; });
    fire(paper, 'pointerdown', { clientX: 0, clientY: 0 });
    for (let i = 1; i <= 50; i++) { log.length = 0; fire(paper, 'pointermove', { clientX: i * 2, clientY: 0 }); expect(log.length).toBeLessThanOrEqual(4); }
    await settle();
    expect([told, e.doodle.strokes.length]).toEqual([0, 0]);
    fire(paper, 'pointerup', { buttons: 0 });
    await settle();
    expect([told, e.doodle.strokes[0].points.length]).toEqual([1, 51]);
  });

  it('一段一段補的線，和整張重畫的一樣，只差最後半段', async () => {
    const { drawStrokes } = await import('../src/ui/actions');
    const curves = (draw: (pen: any) => void) => { const log: string[] = []; draw(new Proxy({}, { get: (_, k) => (...a: number[]) => { if (k === 'quadraticCurveTo') log.push(a.join()); }, set: () => true })); return log; };
    const points = Array.from({ length: 12 }, (_, i) => ({ x: i / 12, y: (i % 3) / 5 }));
    const stroke = { color: '#fff', width: 0.01, points };
    const whole = curves((pen) => drawStrokes(pen, [stroke], 200, 100));
    const bits = curves((pen) => { for (let n = 1; n <= points.length; n++) extendStroke(pen, { ...stroke, points: points.slice(0, n) }, 200, 100); });
    expect(bits).toEqual(whole);
  });

  it('畫到一半離開，畫好的部分還在', async () => {
    const { e, root } = await open(project(['片', 5]), createElement(Panel));
    void root;
    const view = await mount(createElement(EditorContext.Provider, { value: e }, createElement(Paper, { width: 100, height: 100 })));
    const paper = view.root.querySelector('.paper')!;
    paper.pen = new Proxy({}, { get: () => () => {}, set: () => true });
    fire(paper, 'pointerdown', { clientX: 10, clientY: 10 });
    fire(paper, 'pointermove', { clientX: 20, clientY: 10 });
    await view.close();
    expect(e.doodle.strokes[0].points.length).toBe(2);
  });
});

describe('重新指定位置', () => {
  const shorter = (id: string, seconds: number): Media => ({ ...media(id, seconds), id: 'x', width: 1280, height: 720 });
  it('長度、大小照新的檔案，超出的片段剪短，沒有內容的拿掉，字幕跟著畫面', () => {
    const p = project(['甲', 10], ['乙', 5]);
    p.clips = [{ ...p.clips[0], id: '1', out: 4 * SECOND }, { ...p.clips[0], id: '2', in: 4 * SECOND }, { ...p.clips[0], id: '3', in: 8 * SECOND }, p.clips[1]];
    p.items = [{ id: '乙的字', type: 'caption', text: '', start: 13 * SECOND, duration: SECOND, track: p.tracks[0].id }];
    const { project: q, cut, gone } = replaceMedia(p, '甲', shorter('甲', 6));
    expect([cut, gone]).toEqual([1, 1]);
    expect(layout(q.clips).map((s) => [s.clip.id, s.start / SECOND, s.end / SECOND])).toEqual([['1', 0, 4], ['2', 4, 6], ['乙', 6, 11]]);
    expect(q.items[0].start / SECOND).toBe(7);
    expect(q.media.甲).toMatchObject({ id: '甲', duration: 6 * SECOND, width: 1280, height: 720 });
  });
  it('配樂和倒放的畫中畫也一樣；夠長就不動，差一點點不用說', () => {
    const p = project(['甲', 10]);
    const clip = { ...newClip(p.media.甲), id: 'c' };
    p.items = [
      { id: '歌', type: 'music', start: 0, duration: 5 * SECOND, clip: { ...clip, speed: 2 } },
      { id: '倒', type: 'overlay', start: 0, duration: 10 * SECOND, blend: 'normal', clip: { ...clip, reverse: true } },
      { id: '停', type: 'overlay', start: 0, duration: 3 * SECOND, blend: 'normal', clip: { ...clip, in: 0, out: 3 * SECOND, freezeAt: 9 * SECOND } },
    ];
    const { project: q, cut, gone } = replaceMedia(p, '甲', shorter('甲', 6));
    expect(q.items.map((i) => [i.id, i.start / SECOND, i.duration / SECOND])).toEqual([['歌', 0, 3], ['倒', 4, 6], ['停', 0, 3]]);
    expect((q.items[2] as Extract<Item, { type: 'overlay' }>).clip.freezeAt).toBe(6 * SECOND);
    expect([cut, gone]).toEqual([4, 0]);
    const same = replaceMedia(p, '甲', shorter('甲', 10));
    expect([same.project.clips, same.project.items, same.cut, same.gone]).toEqual([p.clips, p.items, 0, 0]);
    const almost = replaceMedia(project(['甲', 10]), '甲', { ...shorter('甲', 10), duration: 9.98 * SECOND });
    expect([almost.project.clips[0].out / SECOND, almost.cut]).toEqual([9.98, 0]);
  });

  it('剪短了會說，可以復原；種類不對就不換', async () => {
    const { e } = await open(project(['甲', 10]), createElement('i'));
    picks = [{ name: '新.mp4', location: '/新.mp4' }];
    await relink(e, '甲');
    expect([e.project.media.甲.location, e.project.media.甲.duration, e.project.clips[0].out]).toEqual(['/新.mp4', 3 * SECOND, 3 * SECOND]);
    expect(e.message.value?.text).toBe('新的檔案比較短，有 1 段剪短了');
    e.message.value!.action!.run();
    expect(e.project.clips[0].out).toBe(10 * SECOND);
    found.media = { kind: 'image', duration: 0, hasAudio: false };
    await relink(e, '甲');
    expect(e.message.value?.text).toBe('「甲.mp4」原本是影片，請選影片檔');
    expect(e.project.media.甲.location).toBe('/v/甲.mp4');
  });
});

describe('讀不到的東西', () => {
  it('素材可以重新指定位置；去背和美顏的資料只能重做，會說是哪一種', async () => {
    const { e, player } = await open(project(['甲', 10]), createElement('i'));
    e.attach = () => () => {};
    const view = await mount(createElement(EditorContext.Provider, { value: e }, createElement(Preview, { full: false })));
    done.push(view.close);
    const shown = async (...keys: string[]) => {
      player.stage.broken = new Map(keys.map((k) => [k, new Error()]));
      e.setAnchor('top');
      await settle();
      const box = view.root.querySelector('.missing');
      return box && [box.querySelector('b')!.textContent, box.querySelectorAll('button').length];
    };
    expect(await shown()).toBeNull();
    expect(await shown('matte:project:去背-1.mp4')).toEqual(['去背的資料不見了，請取消後重做一次', 0]);
    expect(await shown('beauty:project:美顏-1.json')).toEqual(['美顏的資料不見了，請取消後重做一次', 0]);
    expect(await shown('matte:project:去背-1.mp4', '甲')).toEqual(['找不到「甲.mp4」', 1]);
    expect(await shown('已經刪掉的')).toBeNull();
  });
});

describe('滑鼠說明', () => {
  it('別的地方在捲動時留著，按鈕自己被捲走才收掉', async () => {
    const view = await mount(createElement('div', {}, createElement(Tips), createElement('div', { className: 'strip' }), createElement('div', { className: 'list' }, createElement('button', { 'aria-label': '復原' }))));
    done.push(view.close);
    const tip = view.root.querySelector('.tip')!;
    fire(view.root.querySelector('button')!, 'pointermove', { buttons: 0 });
    await vi.waitFor(() => expect(tip.open).toBe(true));
    fire(view.root.querySelector('.strip')!, 'scroll', {}, false);
    expect(tip.open).toBe(true);
    fire(view.root.querySelector('.list')!, 'scroll', {}, false);
    expect(tip.open).toBe(false);
  });
});
