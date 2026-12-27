import { describe, expect, it } from 'vitest';
import { type Anchor, type CaptionTrack, type Item, type Project, SECOND, defaultTextStyle, defaultTransform, shadowReach } from '../src/core/model';
import { parseProject } from '../src/core/project_file';
import { centerOf, placedText, pointOf, sceneAt } from '../src/core/scene';
import { addCaptionTrack, arrange, captionTracks, captionsIn, moveTrack, newCaptionTrack, removeCaptionTrack, replaceCaptions } from '../src/core/tracks';
import { caption, project } from './helpers';

const at = (id: string, type: 'text' | 'sticker' | 'effect', start: number, end: number): Item => ({
  id, type, start: start * SECOND, duration: (end - start) * SECOND, text: id, assetId: id, effectId: id, strength: 1, style: defaultTextStyle(), transform: defaultTransform(), keyframes: [],
}) as unknown as Item;
/** 某一刻由下往上疊了哪些東西。 */
const stack = (p: Project, seconds: number) => sceneAt(p, seconds * SECOND).above.map((x) => (x.type === 'effect' ? x.effect.id : x.type === 'sticker' ? x.sticker.key : x.type === 'text' ? x.text.key : x.layer.key));
const kinds = (p: Project) => p.tracks.map((t) => t.kind);

describe('舊專案', () => {
  const old = (items: Item[]) => {
    const { tracks: _, ...rest } = project(['a', 20]);
    return parseProject(JSON.stringify({ ...rest, version: 1, items, captionStyle: { ...defaultTextStyle(), color: '#123456' }, captionPosition: { x: 0.4, y: 0.7 } }));
  };
  it('打開後疊法、字幕樣式和位置都和以前一樣', () => {
    const p = old([at('t1', 'text', 0, 9), caption('c1', 0, 5), at('s1', 'sticker', 0, 9), at('t2', 'text', 1, 9), at('e1', 'effect', 0, 9), at('s2', 'sticker', 2, 9), caption('c2', 5, 9), at('e2', 'effect', 3, 9)]);
    expect(p.version).toBe(3);
    expect(stack(p, 4)).toEqual(['e1', 'e2', 's1', 's2', 't1', 'c1', 't2']);
    const [group] = captionTracks(p);
    expect([group.style.color, group.position, group.anchor]).toEqual(['#123456', { x: 0.4, y: 0.7 }, 'center']);
    expect(captionsIn(p, group.id).map((c) => c.id)).toEqual(['c1', 'c2']);
    expect(arrange(p)).toBe(p);
  });
  it.each<Anchor>(['bottom', 'topleft', 'right', 'center'])('第 2 版有陰影的字幕，基準點在 %s 時字還在原本的地方', (anchor) => {
    const canvas = { width: 1920, height: 1080 };
    const style = { ...defaultTextStyle(), shadow: { color: '#000000', blur: 0.2, x: 0.05, y: 0.06 } };
    const p = project(['a', 9]);
    const before = { ...p, version: 2, items: [caption('c', 0, 5)], tracks: [{ ...(p.tracks[0] as CaptionTrack), style, anchor, position: { x: 0.4, y: 0.7 } }] };
    const reach = shadowReach(style) * style.size * 1080;
    const text = { width: 600, height: 120 };
    const center = (q: Project, grow: number) => {
      const [x] = sceneAt(q, 0).above;
      if (x.type !== 'text') throw new Error('沒有字幕');
      return placedText(x.text, { width: text.width + grow * 2, height: text.height + grow * 2 }, canvas);
    };
    // 以前的框四邊各多一圈陰影，現在沒有。
    const [old, now] = [center(before as unknown as Project, reach), center(parseProject(JSON.stringify(before)), 0)];
    expect([now.x, now.y]).toEqual([expect.closeTo(old.x, 9), expect.closeTo(old.y, 9)]);
  });
  it('沒有字幕的也打得開，留一組空的', () => expect(captionTracks(old([]))).toHaveLength(1));
});

describe('安排軌道', () => {
  const base = () => project(['a', 20]);
  it('新加的放在同類最上面，字幕預設在最上面', () => {
    let p = arrange({ ...base(), items: [caption('c', 0, 9)] });
    for (const i of [at('t', 'text', 0, 5), at('s', 'sticker', 0, 5), at('s2', 'sticker', 2, 5), at('e', 'effect', 0, 5)]) p = arrange({ ...p, items: [...p.items, i] }, p);
    expect(stack(p, 3)).toEqual(['e', 's', 's2', 't', 'c']);
  });
  it('時間錯開的放同一條；移動後撞到就換一條，空的收掉', () => {
    const p = arrange({ ...base(), items: [at('s', 'sticker', 0, 2), at('s2', 'sticker', 4, 6)] });
    expect(kinds(p)).toEqual(['sticker', 'caption']);
    const hit = arrange({ ...p, items: p.items.map((i) => (i.id === 's' ? { ...i, start: 5 * SECOND } : i)) }, p);
    expect(kinds(hit)).toEqual(['sticker', 'sticker', 'caption']);
    expect(stack(hit, 5.5)).toEqual(['s2', 's']);
    expect(kinds(arrange({ ...hit, items: [] }, hit))).toEqual(['caption']);
  });
  it('拖軌道換順序，貼紙可以蓋住字幕，特效會影響字幕', () => {
    const p = arrange({ ...base(), items: [caption('c', 0, 9), at('s', 'sticker', 0, 9), at('e', 'effect', 0, 9)] });
    const id = (kind: string) => p.tracks.find((t) => t.kind === kind)!.id;
    expect(stack(moveTrack(p, id('sticker'), id('caption')), 1)).toEqual(['e', 'c', 's']);
    expect(stack(moveTrack(p, id('effect'), id('caption')), 1)).toEqual(['s', 'c', 'e']);
    expect(stack(moveTrack(p, id('caption'), id('effect')), 1)).toEqual(['c', 'e', 's']);
  });
});

describe('多組字幕', () => {
  it('各組分開換、分開刪，同時出現', () => {
    const first = project(['a', 20]);
    const two = newCaptionTrack('英文');
    let p = addCaptionTrack(first, two);
    const [one] = captionTracks(p);
    p = replaceCaptions(p, one.id, [caption('中', 0, 5)]);
    p = replaceCaptions(p, two.id, [caption('en', 0, 5)]);
    expect(stack(p, 1)).toEqual(['中', 'en']);
    expect(replaceCaptions(p, two.id, [caption('new', 0, 1)]).items.map((i) => i.id)).toEqual(['中', 'new']);
    const rest = removeCaptionTrack(p, one.id);
    expect(rest.items.map((i) => i.id)).toEqual(['en']);
    expect(stack({ ...p, tracks: p.tracks.map((t) => (t.id === two.id ? { ...t, hidden: true } : t)) }, 1)).toEqual(['中']);
  });
  it('基準點在下緣中間時，長短句和兩行的下緣都在同一個坐標', () => {
    const canvas = { width: 1920, height: 1080 };
    const p = replaceCaptions(project(['a', 9]), project().tracks[0].id, []);
    const q = { ...p, items: [caption('c', 0, 5)] };
    const [x] = sceneAt(q, 0).above;
    if (x.type !== 'text') throw new Error('沒有字幕');
    for (const size of [{ width: 300, height: 141 }, { width: 1500, height: 225 }]) {
      const t = placedText(x.text, size, canvas);
      expect(t.x * 1920).toBeCloseTo(960, 6);
      expect(t.y * 1080 + size.height / 2).toBeCloseTo(990, 6);
    }
  });
  it('坐標換算來回一致', () => {
    const [center, size] = [{ x: 0.3, y: 0.6 }, { x: 0.2, y: 0.1 }];
    expect(pointOf(center, size, 'topleft').x).toBeCloseTo(0.2);
    const back = centerOf(pointOf(center, size, 'bottomright'), size, 'bottomright');
    expect([back.x, back.y]).toEqual([expect.closeTo(0.3), expect.closeTo(0.6)]);
  });
});

it('專案檔寫了不認得的動畫，就當作沒有動畫', () => {
  const p = project(['a', 9]);
  const odd = { id: 'constructor', duration: SECOND };
  p.items = [{ ...at('t', 'text', 0, 5), animateIn: odd, animateOut: odd, animateLoop: odd } as unknown as Item];
  const [x] = sceneAt(arrange(p), 0).above;
  expect(x.type === 'text' && x.text.transform).toEqual(defaultTransform());
});
