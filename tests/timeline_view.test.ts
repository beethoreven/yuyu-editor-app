import { createElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type AudioItem, type Item, type Project, SECOND, newClip } from '../src/core/model';
import { FakePlayer, type FakeNode, box, dragAcross, fire, install, mount, settle } from './dom';
import { media, project } from './helpers';

vi.mock('../src/engine/renderer', () => ({ Renderer: class {}, TRANSITIONS: [] }));
install();
const { Editor, EditorContext } = await import('../src/ui/store');
const { Timeline, rowsOf, pinsOf } = await import('../src/ui/Timeline');

const platform: any = { kind: 'desktop', awake() {}, log() {}, folder: () => ({ read: async () => undefined, write: async () => {}, rename: async () => {} }), open: () => new Promise(() => {}) };
let done: (() => Promise<void>)[] = [];
afterEach(async () => { for (const f of done) await f(); done = []; });
async function open(p: Project, width = 1200) {
  install(width);
  const e = new Editor('id', p, platform);
  const player = new FakePlayer();
  e.player = player as any;
  const view = await mount(createElement(EditorContext.Provider, { value: e }, createElement(Timeline)));
  done.push(async () => { await view.close(); e.close(); });
  const items = (selector = '.item') => view.root.querySelectorAll(selector);
  return { e, player, ...view, items, item: (id: string) => view.root.querySelector(`.item[data-id="${id}"]`)! };
}
/** 每句讀取文字的次數，就是它重畫的次數。 */
let drawn: string[] = [];
function captions(p: Project, count: number, every: number): Project {
  const items = Array.from({ length: count }, (_, i): Item => {
    const c = { id: `c${i}`, type: 'caption' as const, track: p.tracks[0].id, start: i * every * SECOND, duration: every * SECOND };
    return Object.defineProperty(c, 'text', { enumerable: true, get() { drawn.push(c.id); return '今天要去海邊'; } }) as Item;
  });
  return { ...p, items: [...p.items, ...items] };
}
const sound = (id: string, start: number, seconds: number): AudioItem => ({ id, type: 'music', start: start * SECOND, duration: seconds * SECOND, clip: { ...newClip(media('歌', 100)), id: `${id}-clip`, out: seconds * SECOND } });
const withSounds = (...items: Item[]): Project => { const p = project(['片', 60]); return { ...p, media: { ...p.media, 歌: { ...media('歌', 100), kind: 'audio' } }, items }; };
const at = (e: { project: Project }, id: string) => e.project.items.find((i) => i.id === id)!.start / SECOND;

describe('東西很多的時間軸', () => {
  it('只畫看得到的範圍，選到的和標記的留著', async () => {
    const { e, player, items, item } = await open(captions(project(...Array.from({ length: 150 }, (_, i): [string, number] => [`片${i}`, 60])), 1000, 3.6));
    expect(items('.lane.caption .item').length).toBeLessThan(60);
    expect(items('.clip').length).toBeLessThan(5);
    e.select({ type: 'item', id: 'c5' });
    player.seek(1800 * SECOND);
    await settle();
    expect(item('c500')).toBeTruthy();
    expect(item('c30')).toBeNull();
    expect(item('c5').matches('.item.on')).toBe(true);
    e.mark(['c1', 'c2', 'c999']);
    await settle();
    expect(items('.item.marked').map((i) => i.dataset.id)).toEqual(['c1', 'c2', 'c999']);
  });

  it('東西不多的時候，不管捲到哪裡、視窗多窄都全部在', async () => {
    const { player, items } = await open(captions(project(['甲', 900], ['乙', 800], ['丙', 700]), 8, 300), 390);
    for (const t of [0, 1200, 2400]) { player.seek(t * SECOND); await settle(); expect([items('.clip').length, items('.joint').length, items('.lane.caption .item').length]).toEqual([3, 2, 8]); }
  });

  it('沒有變的項目不重畫，也不各自訂閱編輯器', async () => {
    const { e, player } = await open(captions(project(['片', 3600]), 1000, 3.6));
    expect((e as any).listeners.size).toBe(1);
    drawn = [];
    for (let i = 0; i < 20; i++) { e.setAnchor('topleft'); await settle(); }
    expect(drawn).toEqual([]);
    e.select({ type: 'item', id: 'c3' });
    await settle();
    expect(drawn).toEqual(['c3']);
    // 播放一分鐘。
    drawn = [];
    await player.play();
    for (let i = 1; i <= 600; i++) { player.time = i * 0.1 * SECOND; player.emit(); if (i % 50 === 0) await settle(); }
    await settle();
    expect(drawn.length).toBeLessThan(40);
  });
});

describe('拖曳', () => {
  it('把一段聲音拖過另一段，途中不換列、不中斷，放開才重排', async () => {
    const { e, root, items, item } = await open(withSounds(sound('甲', 0, 4), sound('乙', 5, 4)));
    e.select({ type: 'item', id: '甲' });
    await settle();
    const el = item('甲');
    const lanes: number[] = [];
    await dragAcross(el, [0, 60, 200, 306, 400, 480], (i) => { expect(item('甲') === el).toBe(true); lanes.push(items('.lane.sound[data-lane]').length); expect(at(e, '甲')).toBeCloseTo([0, 1, 200 / 60, 5, 400 / 60, 8][i], 0); }, false);
    expect(new Set(lanes)).toEqual(new Set([1]));
    fire('window', 'pointerup', { buttons: 0 });
    // 放開後換了列，瀏覽器補的那一次點擊落在空白處，也還是選著。
    fire(root.querySelector('.content')!, 'click');
    await settle();
    expect(items('.lane.sound[data-lane]').length).toBe(2);
    expect(e.selection?.id).toBe('甲');
    // 接著拖另一段，前一段不會跳回去。
    e.select({ type: 'item', id: '乙' });
    await settle();
    await dragAcross(item('乙'), [0, 60, 600]);
    expect([at(e, '甲'), at(e, '乙')]).toEqual([8, 15]);
    e.history.undo();
    expect([at(e, '甲'), at(e, '乙')]).toEqual([8, 5]);
  });

  it('按 Esc 回到拖之前的樣子，之後的移動不算', async () => {
    const { e, item } = await open(withSounds(sound('甲', 0, 4)));
    e.select({ type: 'item', id: '甲' });
    await settle();
    await dragAcross(item('甲'), [0, 200, 400], () => {}, false);
    expect(at(e, '甲')).toBeGreaterThan(6);
    fire('window', 'keydown', { key: 'Escape' });
    fire('window', 'pointermove', { clientX: 900 });
    await settle();
    expect(at(e, '甲')).toBe(0);
    expect(e.selection?.id).toBe('甲');
  });

  it('從影片拉出來的聲音留在同一列，跟著滑鼠走', async () => {
    const { e, items } = await open(withSounds(sound('甲', 30, 5), sound('乙', 100, 5)));
    e.select({ type: 'sound', id: '片' });
    await settle();
    await dragAcross(items('.lane.linked .item')[0], [0, 60, 120, 180], async () => { expect(items('.lane.sound[data-lane]').length).toBe(2); });
    const made = e.project.items.find((i) => i.type === 'voice')!;
    expect([made.start / SECOND, e.selection?.id, e.project.clips[0].muted]).toEqual([3, made.id, true]);
    e.message.value!.action!.run();
    expect([e.project.items.map((i) => i.id), e.project.clips[0].muted]).toEqual([['甲', '乙'], false]);
    // 拉到一半放棄，也是整個回到原樣。
    e.select({ type: 'sound', id: '片' });
    await settle();
    await dragAcross(items('.lane.linked .item')[0], [0, 60, 120], () => {}, false);
    fire('window', 'keydown', { key: 'Escape' });
    expect([e.project.items.map((i) => i.id), e.project.clips[0].muted]).toEqual([['甲', '乙'], false]);
  });

  it('拉長度的途中去背完成，結果不會被蓋掉', async () => {
    const p = withSounds({ id: '中', type: 'overlay', start: 0, duration: 10 * SECOND, blend: 'normal', clip: { ...newClip(media('片', 60)), id: '中片', out: 10 * SECOND } });
    const { e, item } = await open(p);
    e.select({ type: 'item', id: '中' });
    await settle();
    const clip = () => (e.project.items[0] as Extract<Item, { type: 'overlay' }>).clip;
    await dragAcross(item('中').querySelector('.grip.right')!, [0, -60, -120, -180], (i) => {
      if (i === 2) e.edit((q) => ({ ...q, items: q.items.map((x) => ({ ...x, clip: { ...(x as AudioItem).clip, cutout: { location: 'project:去背' } } }) as unknown as Item) }));
    });
    expect(clip().cutout).toEqual({ location: 'project:去背' });
    expect([clip().out / SECOND, e.project.items[0].duration / SECOND]).toEqual([7, 7]);
  });
});

describe('框選', () => {
  const lay = (root: FakeNode) => {
    root.querySelector('.scroll')!.rect = box(0, 0, 1200, 300);
    root.querySelector('.content')!.rect = box(0, 0, 5000, 300);
    root.querySelector('.rail')!.rect = box(600, 0, 4000, 30);
    for (const [i, lane] of root.querySelectorAll('.lane').entries()) lane.rect = box(0, 100 + i * 37, 5000, 32);
  };
  it('用時間和軌道算，碰到的都選到，選到的沒變就不通知', async () => {
    const { e, root } = await open(captions(withSounds(sound('甲', 1, 3)), 5, 2));
    lay(root);
    const said = vi.spyOn(e, 'mark');
    const content = root.querySelector('.content')!;
    fire(content, 'pointerdown', { clientX: 590, clientY: 90 });
    const to = async (x: number, y: number) => { fire('window', 'pointermove', { clientX: x, clientY: y }); await settle(); };
    await to(580, 85);
    expect(said).not.toHaveBeenCalled();
    // 每句兩秒，也就是 120 像素。
    await to(730, 110);
    expect([...e.marked]).toEqual(['c0', 'c1']);
    for (let i = 0; i < 10; i++) await to(731 + i, 111 + i);
    expect(said).toHaveBeenCalledTimes(1);
    await to(800, 260);
    expect([...e.marked].sort()).toEqual(['c0', 'c1', '甲']);
    await to(595, 110);
    expect([...e.marked]).toEqual([]);
    fire('window', 'pointerup', { buttons: 0 });
  });
});

describe('聲音排在哪一列', () => {
  const row = (id: string, start: number, duration: number) => ({ id, start, duration });
  it('時間不重疊的放同一列；記住之後，移動了也留在原來那一列', () => {
    const all = [row('a', 0, 4), row('b', 2, 4), row('c', 5, 2)];
    expect(rowsOf(all).map((r) => r.map((x) => x.id))).toEqual([['a', 'c'], ['b']]);
    const pins = new Map([['a', 0], ['c', 0], ['b', 1]]);
    expect(rowsOf([row('a', 6, 4), all[1], all[2]], pins).map((r) => r.map((x) => x.id))).toEqual([['a', 'c'], ['b']]);
    expect(rowsOf([all[1]], pins).map((r) => r.map((x) => x.id))).toEqual([[], ['b']]);
  });
  it('拉出來的聲音放在第一個空得下的列', () => {
    const p = withSounds(sound('甲', 0, 4), sound('乙', 2, 4));
    expect(pinsOf(p, { id: '新', start: 4.5 * SECOND, duration: SECOND }).get('新')).toBe(0);
    expect(pinsOf(p, { id: '新', start: SECOND, duration: 3 * SECOND }).get('新')).toBe(2);
  });
});
