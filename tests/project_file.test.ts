import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { applyTheme, THEMES } from '../src/core/themes';
import { type CaptionItem, type Project, SECOND, defaultTextStyle, defaultTransform, newProject } from '../src/core/model';
import { ProjectFileError, parseProject, serializeProject } from '../src/core/project_file';
import { arrange } from '../src/core/tracks';
import { readAll } from '../src/engine/source';
import { caption, project } from './helpers';

const beauty = { white: 0.2, smooth: 0.4, rosy: 0, slim: 0, jaw: 0, chin: 0, eyes: 0, nose: 0, mouth: 0 };
/** 每一種東西都有的專案。 */
function full(): Project {
  const p = project(['a', 10], ['b', 5]);
  p.media.photo = { ...p.media.a, id: 'photo', kind: 'image', name: '照片.jpg', duration: 0, hasAudio: false };
  p.media.song = { ...p.media.a, id: 'song', kind: 'audio', name: '歌.mp3', width: 0, height: 0, location: 'project:歌.mp3' };
  Object.assign(p.clips[0], {
    freezeAt: SECOND, animateIn: { id: 'fade', duration: 300_000 }, filter: { id: 'film', strength: 0.5 }, adjust: { brightness: 0.1 }, transition: { id: 'Fade', duration: 500_000 },
    // 切開之後，範圍外的關鍵影格刻意留著，時間可以是負的。
    keyframes: [{ time: -SECOND, values: { x: 0.2 } }, { time: SECOND, values: { x: 0.8, opacity: 0.5 } }],
    cutout: { location: 'project:去背.mp4', from: 0, to: SECOND, mode: 'image', color: '#ffffff', imageId: 'photo', edge: -0.2 }, beauty: { location: 'project:美顏.json', from: 0, to: SECOND, ...beauty },
  });
  const look = { transform: defaultTransform(), keyframes: [] };
  p.items = [
    { ...caption('一', 0, 2), original: '壹', advice: { from: '一', options: ['二'], reason: '' }, declined: ['三'], style: defaultTextStyle() }, { ...caption('空的', 3, 4), text: '' },
    { id: 't', type: 'text', start: 0, duration: SECOND, text: '字', style: { ...defaultTextStyle(), shadow: { color: '#000000', blur: 0, x: 0, y: 0.05 }, background: { color: '#ffffff', radius: 0.1, padding: 0.5 } }, ...look, animateLoop: { id: 'breathe', duration: SECOND } },
    { id: 's', type: 'sticker', start: 0, duration: SECOND, assetId: 'media:photo', ...look }, { id: 'e', type: 'effect', start: 0, duration: SECOND, effectId: 'glitch', strength: 0.8 },
    { id: 'o', type: 'overlay', start: 0, duration: SECOND, blend: 'normal', clip: { ...p.clips[1], id: 'oc', mediaId: 'photo', in: 0, out: SECOND } },
    { id: 'm', type: 'music', start: 0, duration: SECOND, clip: { ...p.clips[1], id: 'mc', mediaId: 'song' } }, { id: 'v', type: 'voice', start: 0, duration: SECOND, clip: { ...p.clips[1], id: 'vc', mediaId: 'song' } },
  ];
  p.canvas = { ratio: '9:16', background: { type: 'blur', amount: 0.5 } };
  p.fonts = [{ family: 'own-1', name: '字', location: 'project:字.ttf' }];
  p.luts = [{ id: 'own-2', name: '色', location: 'project:色.cube' }];
  p.cover = { type: 'image', mediaId: 'photo' };
  return arrange(applyTheme(p, THEMES[2]));
}

describe('專案檔的每一欄都檢查', () => {
  it('所有功能都用上的專案，存了再讀完全相同', () => {
    const p = full();
    expect(parseProject(serializeProject(p))).toEqual(p);
    expect(parseProject(serializeProject({ ...p, cover: { type: 'frame', time: 5 } })).cover).toEqual({ type: 'frame', time: 5 });
  });
  it('不認得的欄位原樣留著', () => {
    const p = { ...project(['a', 1]), 之後的功能: { a: 1 } };
    expect(parseProject(JSON.stringify(p))).toEqual(p);
  });
  it('有合理預設的欄位沒寫也打得開', () => {
    const p = JSON.parse(serializeProject(full()));
    for (const c of p.clips) for (const k of ['speed', 'keepPitch', 'reverse', 'volume', 'muted', 'fadeIn', 'fadeOut', 'transform', 'keyframes', 'adjust']) delete c[k];
    for (const k of ['createdAt', 'modifiedAt', 'canvas', 'originalSound', 'name']) delete p[k];
    // 算不出來的數字存成 JSON 會變成 null。
    p.media.a.duration = null;
    p.clips[0].filter = null;
    const back = parseProject(JSON.stringify(p));
    expect(back.clips[0]).toMatchObject({ speed: 1, volume: 1, transform: defaultTransform(), keyframes: [], adjust: {} });
    expect([back.canvas.ratio, back.originalSound, typeof back.modifiedAt, back.media.a.duration, back.clips[0].filter]).toEqual(['original', true, 'string', 0, undefined]);
  });
  const broken: [string, (p: any) => void][] = [
    ['空的項目', (p) => { p.items = [null]; }], ['空的片段', (p) => { p.clips.push(null); }], ['空的軌道', (p) => { p.tracks = [null]; }], ['修改時間不是文字', (p) => { p.modifiedAt = 5; }],
    ['名稱不是文字', (p) => { p.name = {}; }], ['文字不是文字', (p) => { p.items[0].text = ['a']; }], ['種類不認得', (p) => { p.items[0].type = 'constructor'; }], ['時間是文字', (p) => { p.clips[0].in = '0'; }],
    ['時間大得離譜', (p) => { p.items[0].duration = 1e300; }], ['速度是 0', (p) => { p.clips[0].speed = 0; }], ['素材不是物件', (p) => { p.media.a = 'x'; }], ['素材的 id 對不上', (p) => { p.media.a.id = 'b'; }],
    ['位置不是文字', (p) => { p.media.a.location = 1; }], ['片段的素材是內建名稱', (p) => { p.clips[0].mediaId = 'constructor'; }], ['畫中畫沒有素材紀錄', (p) => { p.items.find((i: any) => i.type === 'overlay').clip.mediaId = 'x'; }],
    ['去背沒有位置', (p) => { delete p.clips[0].cutout.location; }], ['畫面比例不認得', (p) => { p.canvas.ratio = '1:9'; }], ['濾鏡是內建名稱', (p) => { p.clips[0].filter.id = 'toString'; }], ['字型清單不是陣列', (p) => { p.fonts = {}; }],
    ['樣式不是物件', (p) => { p.tracks.find((t: any) => t.kind === 'caption').style = 'big'; }], ['建議不完整', (p) => { p.items[0].advice = { from: '一', options: 'x' }; }],
  ];
  it.each(broken)('%s：拒絕，並說是壞掉的專案檔', (_, change) => {
    const p = JSON.parse(serializeProject(full()));
    change(p);
    expect(() => parseProject(JSON.stringify(p))).toThrow(ProjectFileError);
    try { parseProject(JSON.stringify(p)); } catch (e) { expect((e as ProjectFileError).reason).toBe('damaged'); }
  });
  it('3000 句字幕的專案，檢查一次不到 0.1 秒', () => {
    const p = project(...Array.from({ length: 200 }, (_, i): [string, number] => [`m${i}`, 5]));
    p.items = Array.from({ length: 3000 }, (_, i) => caption(`c${i}`, i, i + 1));
    const json = serializeProject(p);
    for (let i = 0; i < 5; i++) parseProject(json);
    const began = performance.now();
    for (let i = 0; i < 5; i++) parseProject(json);
    expect((performance.now() - began) / 5).toBeLessThan(100);
  });
  it('數字寫成無限大也拒絕', () => {
    expect(() => parseProject(serializeProject(full()).replace('"strength": 0.8', '"strength": 1e999'))).toThrow('內容不對');
  });
});

describe('以前的版本', () => {
  /** 第 1 版沒有軌道，字幕的樣式和位置寫在最外層。 */
  const first = () => { const { tracks, ...p } = newProject('舊'); return { ...p, version: 1, captionStyle: defaultTextStyle(), captionPosition: { x: 0.5, y: 0.85 } }; };
  it('第 1 版：升級後每一欄都過得了檢查', () => {
    const { tracks: _, theme: __, ...p } = full();
    const old = { ...p, version: 1, captionStyle: { ...defaultTextStyle(), background: { color: '#000000', radius: 0.2 } }, captionPosition: { x: 0.4, y: 0.7 }, items: p.items.map((i) => { const { track, ...rest } = i as any; return rest; }) };
    const back = parseProject(JSON.stringify(old));
    expect([back.version, back.items.length, back.clips.length]).toEqual([3, p.items.length, 2]);
    expect(back.tracks.find((t) => t.kind === 'caption')).toMatchObject({ position: { x: 0.4, y: 0.7 }, anchor: 'center' });
    expect(parseProject(JSON.stringify(first())).tracks).toHaveLength(1);
  });
  it('第 1、2 版的內容壞掉時，升級途中出錯也當成壞掉的專案檔', () => {
    for (const bad of [{ ...first(), items: [null] }, { ...first(), items: 'x' }, { ...newProject('x'), version: 2, tracks: [null] }, { ...newProject('x'), version: 2, tracks: [{ kind: 'caption' }] }]) {
      expect(() => parseProject(JSON.stringify(bad))).toThrow(ProjectFileError);
    }
  });
  const real = join(import.meta.dirname, '../../yuyu-editor-playwright/media/1.0.0_字幕有陰影.json');
  it.skipIf(!existsSync(real))('1.0.0 真的存出來的檔案打得開', () => {
    const back = parseProject(readFileSync(real, 'utf8'));
    expect([back.version, back.items.length, back.tracks.length]).toEqual([3, 3, 1]);
  });
});

it.each(['constructor', '__proto__', 'toString'])('編號是「%s」的專案檔不收，查表時才不會拿到別的東西', (id) => {
  const p = project(['a', 5]);
  p.items = [{ id, type: 'caption', text: '字', start: 0, duration: 1000 } as CaptionItem];
  expect(() => parseProject(JSON.stringify(p))).toThrow(ProjectFileError);
});
it('太大的檔案不整個讀進記憶體', async () => {
  let read = 0;
  await expect(readAll({ size: 11, read: async () => { read++; return new Uint8Array(11); } }, 10)).rejects.toThrow('太大');
  expect(read).toBe(0);
});
