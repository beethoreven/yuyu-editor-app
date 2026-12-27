/**
 * 在真正的 Electron 裡跑引擎：著色器、顏色轉換、逐格位置、聲音與輸出。
 * 先用 vite.engine-test.config.ts 建置，再跑
 * PAGE=engine-test npx electron electron/probe_main.mjs <輸出資料夾> <影片>= … <最後一支影片>=<步驟,步驟>
 * 結果在輸出資料夾的 report.json，有一步做不完就回傳 1。要跑的步驟寫在最後一支影片後面，用到的影片都要列：
 * recover、lazy、player、sound 用 h264.mp4；shaders、stacking 用 grey_sdr.mp4；colors 再加 grey_hlg.mp4、gamut_hlg.mp4；
 * vision 用 person.mp4；enhance 用 noisy.mp4；regress 用 late.ts 和 h264.mp4；export 用 hevc8.mp4、hevc10_hlg.mp4、rotated.mp4、vfr.mp4。
 */
import fontUrl from '../../src/assets/fonts/jf-openhuninn-2.1.ttf?url';
import { type CaptionTrack, type Project, SECOND, type Track, defaultTextStyle, defaultTransform, newClip, newProject } from '../../src/core/model';
import { totalDuration, updateClip } from '../../src/core/timeline';
import { renderAudio } from '../../src/engine/audio';
import { exportVideo } from '../../src/engine/exporter';
import { MediaPool } from '../../src/engine/frames';
import { EFFECTS, FILTERS } from '../../src/engine/looks';
import { Renderer, TRANSITIONS } from '../../src/engine/renderer';
import { describeMedia } from '../../src/engine/source';
import { Stage } from '../../src/engine/stage';
import type { Place } from '../../src/engine/movie';
import { Player } from '../../src/engine/player';
import { PLAIN } from '../../src/core/face';
import { enhance } from '../../src/engine/enhance';
import { findFaces } from '../../src/engine/faces';
import { follow, keepPerson, makeMatte } from '../../src/engine/vision';

const host = (window as any).probeHost;
const report: Record<string, any> = {};
const source = (job: any) => ({ size: job.size, read: (s: number, e: number) => host.read(job.index, s, e) });
const jobs = new Map<string, any>(host.jobs.map((j: any) => [j.name, j]));
const pool = new MediaPool(async (m) => source(jobs.get(m.name)));

const pixel = (r: Renderer, x: number, y: number) => {
  const out = new Uint8Array(4);
  r.gl.bindFramebuffer(r.gl.FRAMEBUFFER, null);
  r.gl.readPixels(Math.floor(x * r.canvas.width), Math.floor((1 - y) * (r.canvas.height - 1)), 1, 1, r.gl.RGBA, r.gl.UNSIGNED_BYTE, out);
  return [...out.slice(0, 3)];
};
async function build(...names: string[]): Promise<Project> {
  const p = newProject('引擎測試');
  for (const name of names) {
    const m = await describeMedia(source(jobs.get(name)), name, name);
    p.media[m.id] = m;
    p.clips.push(newClip(m));
  }
  return p;
}
const png = async (canvas: OffscreenCanvas, name: string) => host.save(name, await (await canvas.convertToBlob()).arrayBuffer());

/** 記在記憶體裡的檔案，照寫入的位置放；處理的結果會回頭改前面。 */
function memory() {
  const pieces: { at: number; data: Uint8Array }[] = [];
  const log = { closed: 0, aborted: 0, backward: 0, biggest: 0 };
  let size = 0;
  const writer = {
    write: async (at: number, data: Uint8Array) => {
      if (at < size) log.backward++;
      log.biggest = Math.max(log.biggest, data.length);
      pieces.push({ at, data: data.slice() });
      size = Math.max(size, at + data.length);
    },
    close: async () => { log.closed++; }, abort: async () => { log.aborted++; },
  };
  const all = () => { const out = new Uint8Array(size); for (const x of pieces) out.set(x.data, x.at); return out; };
  const open = () => { const data = all(); return { size, read: async (a: number, b: number) => data.slice(a, b) }; };
  const place: Place = async (extension) => ({ location: `project:做好的.${extension}`, writer });
  return { writer, place, all, open, log };
}
const line = (r: Renderer, y = 0.5) => Array.from({ length: 16 }, (_, i) => pixel(r, (i + 0.5) / 16, y).join()).join('|');
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

const steps: Record<string, (arg?: string) => Promise<unknown>> = {
  /** 轉場很多，用 shaders:0/3 這種寫法分成幾份同時跑。 */
  async shaders(arg = '0/1') {
    const stage = new Stage(new OffscreenCanvas(64, 36), pool, true);
    const p = await build('grey_sdr.mp4', 'grey_sdr.mp4');
    const failed: string[] = [];
    const [part, parts] = arg.split('/').map(Number);
    const names = TRANSITIONS.map((t) => t.name).filter((_, i) => i % parts === part);
    for (const id of names) {
      host.alive();
      const q = updateClip(p, p.clips[0].id, { transition: { id, duration: SECOND / 2 } });
      try { await stage.render(q, 0.75 * SECOND); } catch (e) { failed.push(`${id} ${String(e).slice(0, 160)}`); }
      const error = stage.renderer.gl.getError();
      if (error) failed.push(`${id} GL ${error}`);
    }
    for (const id of Object.keys(EFFECTS)) {
      const q: Project = { ...p, items: [{ id: 'e', type: 'effect', effectId: id, strength: 1, start: 0, duration: SECOND }] };
      try { await stage.render(q, SECOND / 2); } catch (e) { failed.push(`${id} ${e}`); }
    }
    for (const id of Object.keys(FILTERS)) await stage.render(updateClip(p, p.clips[0].id, { filter: { id, strength: 1 } }), 0);
    stage.dispose();
    return { transitions: names.length, failed };
  },
  async colors() {
    const stage = new Stage(new OffscreenCanvas(192, 108), pool, true);
    const out: Record<string, unknown> = {};
    for (const name of ['grey_sdr.mp4', 'grey_hlg.mp4', 'gamut_hlg.mp4']) {
      await stage.render(await build(name), 0);
      out[name] = [pixel(stage.renderer, 0.25, 0.5), pixel(stage.renderer, 0.75, 0.5)];
    }
    // 畫過文字之後才第一次用濾鏡，顏色也要正確。
    const late = new Stage(new OffscreenCanvas(192, 108), pool, true);
    const p = await build('grey_sdr.mp4');
    await late.render({ ...p, items: [{ id: 't', type: 'caption', text: '字', start: 0, duration: SECOND }] }, 0);
    await late.render(updateClip(p, p.clips[0].id, { filter: { id: 'mono', strength: 1 } }), 0);
    out['文字後的濾鏡'] = [pixel(late.renderer, 0.25, 0.5), late.renderer.gl.getError()];
    late.dispose();
    stage.dispose();
    return out;
  },
  /** 特效放在上面才影響字幕，放在下面不會；兩組字幕疊在一起時，上面那組蓋住下面那組。 */
  async stacking() {
    const stage = new Stage(new OffscreenCanvas(960, 540), pool, true);
    const base = await build('grey_sdr.mp4');
    const group = (id: string, color: string): CaptionTrack => ({
      id, kind: 'caption', name: id, style: { ...defaultTextStyle(), size: 0.3, stroke: undefined, background: { color, radius: 0 } }, position: { x: 0.5, y: 0.5 }, anchor: 'center',
    });
    const line = (track: string) => ({ id: `c-${track}`, type: 'caption' as const, track, text: '一', start: 0, duration: SECOND });
    const effect: Track = { id: 'e', kind: 'effect' };
    const [red, blue] = [group('red', '#ff0000'), group('blue', '#0000ff')];
    const items = [line('red'), { id: 'fx', type: 'effect' as const, track: 'e', effectId: 'old', strength: 1, start: 0, duration: SECOND }];
    const look = async (p: Partial<Project>) => { await stage.render({ ...base, ...p }, 0); return pixel(stage.renderer, 0.5, 0.36); };
    const out = {
      '特效在字幕下面': await look({ tracks: [effect, red], items }),
      '特效在字幕上面': await look({ tracks: [red, effect], items }),
      '藍色組在上面': await look({ tracks: [red, blue], items: [line('blue'), line('red')] }),
      '紅色組在上面': await look({ tracks: [blue, red], items: [line('blue'), line('red')] }),
    };
    stage.dispose();
    return out;
  },
  async export() {
    let p = await build('hevc8.mp4', 'hevc10_hlg.mp4', 'rotated.mp4', 'vfr.mp4');
    const [a, b, c, d] = p.clips.map((x) => x.id);
    p = updateClip(p, a, { in: SECOND, out: 3 * SECOND, transition: { id: 'CrossWarp', duration: SECOND / 2 }, filter: { id: 'film', strength: 1 } });
    p = updateClip(p, b, { out: 4 * SECOND, speed: 2 });
    p = updateClip(p, c, { out: 2 * SECOND, reverse: true });
    p = updateClip(p, d, { out: 2 * SECOND, transform: { ...defaultTransform(), scale: 0.8, rotation: 10 } });
    p = {
      ...p, canvas: { ratio: '16:9', background: { type: 'blur', amount: 1 } },
      items: [
        { id: 't', type: 'text', text: '小魚的週末 Hello', start: 0, duration: 3 * SECOND, style: { ...defaultTextStyle(), size: 0.12 }, transform: { ...defaultTransform(), y: 0.2 }, keyframes: [], animateIn: { id: 'zoom', duration: SECOND / 2 } },
        { id: 's', type: 'caption', text: '這是一句很長的字幕，用來確認自動換行有沒有照字數切開，不會超出畫面', start: SECOND, duration: 6 * SECOND },
        { id: 'o', type: 'overlay', start: 4 * SECOND, duration: 2 * SECOND, blend: 'normal', clip: { ...newClip(p.media[p.clips[0].mediaId]), out: 2 * SECOND, transform: { ...defaultTransform(), x: 0.8, y: 0.3 } } },
      ],
    };
    const shot = new OffscreenCanvas(960, 540);
    const stage = new Stage(shot, pool, true);
    for (const t of [0.7, 1.75, 2.5, 4.5, 6.5]) { await stage.render(p, t * SECOND); await png(shot, `frame_${t}.png`); }
    stage.dispose();
    const start = performance.now();
    const file = memory();
    await exportVideo(p, { quality: 1080, fps: 30 }, pool, file.writer, () => {}, new AbortController().signal);
    const seconds = (performance.now() - start) / 1000;
    await host.save('movie.mp4', file.all().buffer);
    // 用同一個引擎打開輸出檔，和預覽逐點比較。
    const made = file.open();
    const { size } = made;
    const checkPool = new MediaPool(async () => made);
    const m = await describeMedia(made, 'movie.mp4', 'movie.mp4');
    const played: Project = { ...newProject('輸出'), media: { [m.id]: m }, clips: [newClip(m)] };
    const [before, after] = [new Stage(new OffscreenCanvas(960, 540), pool, true), new Stage(new OffscreenCanvas(960, 540), checkPool, true)];
    const gaps: number[] = [];
    for (const t of [0.7, 2.5, 4.5, 6.5]) {
      await before.render(p, t * SECOND);
      await after.render(played, t * SECOND);
      for (let x = 0.045; x < 1; x += 0.13) for (const y of [0.12, 0.45, 0.62]) {
        const [a, b] = [pixel(before.renderer, x, y), pixel(after.renderer, x, y)];
        gaps.push(Math.max(...a.map((v, i) => Math.abs(v - b[i]))));
      }
    }
    before.dispose(); after.dispose(); checkPool.dispose();
    gaps.sort((a, b) => a - b);
    return { colorGap: { median: gaps[gaps.length >> 1], p90: gaps[Math.floor(gaps.length * 0.9)], max: gaps.at(-1) }, timeline: totalDuration(p) / SECOND, seconds: Number(seconds.toFixed(1)), MB: Number((size / 1e6).toFixed(1)) };
  },
  /** 去背的遮罩、每種效果，以及讓畫面跟著人走。 */
  async vision() {
    const base = await build('person.mp4');
    const media = Object.values(base.media)[0];
    const started = performance.now();
    const file = memory();
    await makeMatte(pool, media, 0, media.duration, file.place, () => host.alive(), new AbortController().signal);
    const seconds = (performance.now() - started) / 1000;
    const matte = file.open();
    const withMatte = new MediaPool(async (m) => (m.location === 'project:m.mp4' ? matte : source(jobs.get(m.name))));
    const stage = new Stage(new OffscreenCanvas(640, 360), withMatte, true);
    const sheet = new OffscreenCanvas(640 * 3, 360 * 3);
    const pen = sheet.getContext('2d')!;
    const points: Record<string, number[][]> = {};
    const modes = ['none', 'remove', 'color', 'blur', 'dim', 'mono', 'outline'] as const;
    for (const [i, mode] of modes.entries()) {
      const p = { ...updateClip(base, base.clips[0].id, mode === 'none' ? {} : { cutout: { location: 'project:m.mp4', from: 0, to: media.duration, mode, color: '#ff00ff', edge: 0 } }), canvas: { ...base.canvas, background: { type: 'color' as const, color: '#0000ff' } } };
      await stage.render(p, 2 * SECOND);
      points[mode] = [pixel(stage.renderer, 0.5, 0.45), pixel(stage.renderer, 0.05, 0.1)];
      pen.drawImage(stage.renderer.canvas as OffscreenCanvas, (i % 3) * 640, Math.floor(i / 3) * 360);
      host.alive();
    }
    const faces = await findFaces(pool, media, 0, media.duration, () => host.alive(), new AbortController().signal);
    const json = new TextEncoder().encode(JSON.stringify(faces));
    const facePool = new MediaPool(async (m) => (m.location === 'project:f.json' ? { size: json.length, read: async (a: number, b: number) => json.slice(a, b) } : source(jobs.get(m.name))));
    const pretty = new Stage(new OffscreenCanvas(1280, 720), facePool, true);
    const looks = { 原圖: PLAIN, 膚質: { ...PLAIN, white: 0.6, smooth: 1, rosy: 0.6 }, 臉型: { ...PLAIN, slim: 1, jaw: 0.8, eyes: 1, mouth: -0.6 } };
    const beautySheet = new OffscreenCanvas(420 * 3, 420);
    for (const [i, values] of Object.values(looks).entries()) {
      await pretty.render(updateClip(base, base.clips[0].id, { beauty: { ...values, location: 'project:f.json', from: 0, to: media.duration } }), 2 * SECOND);
      beautySheet.getContext('2d')!.drawImage(pretty.renderer.canvas as OffscreenCanvas, 430, 0, 420, 420, i * 420, 0, 420, 420);
    }
    pretty.dispose();
    await png(beautySheet, 'beauty.png');
    stage.dispose();
    await png(sheet, 'cutout.png');
    const kept = await keepPerson(pool, media, base.clips[0], 9 / 16, () => host.alive(), new AbortController().signal);
    const path = await follow(pool, media, base.clips[0], { x: 0.27, y: 0.4 }, 0, 3.5 * SECOND, () => host.alive(), new AbortController().signal);
    return { seconds, KB: matte.size / 1000, points, kept: kept && { scale: kept.scale, x: kept.keyframes.map((k) => [k.time / SECOND, Number(k.values.x!.toFixed(2))]) }, track: { count: path.length, moved: path.at(-1)!.x - path[0].x, expected: (580 * 3.5) / 4 / 1280, y: path.at(-1)!.y - path[0].y } };
  },
  /** 修復畫質：大小、長度、聲音和整體顏色都要對。file 應該是 closed 1、aborted 0；取消的那一次是 closed 0、aborted 1。 */
  async enhance() {
    const base = await build('noisy.mp4');
    const media = Object.values(base.media)[0];
    const start = performance.now();
    const file = memory();
    await enhance(pool, media, SECOND, 1.4 * SECOND, file.place, () => host.alive(), new AbortController().signal);
    const ms = performance.now() - start;
    const bytes = file.open();
    const [cancel, half] = [new AbortController(), memory()];
    const cancelled = await enhance(pool, media, SECOND, 1.4 * SECOND, half.place, () => { host.alive(); cancel.abort(); }, cancel.signal).then(() => '沒有停下來', () => '停下來了');
    const made = await describeMedia(bytes, 'x.mp4', 'x.mp4');
    const [before, after] = [new Stage(new OffscreenCanvas(960, 540), pool, true), new Stage(new OffscreenCanvas(960, 540), new MediaPool(async () => bytes), true)];
    await before.render(base, 1.2 * SECOND);
    await after.render({ ...newProject('x'), media: { [made.id]: made }, clips: [newClip(made)] }, 0.2 * SECOND);
    const at = [0.08, 0.25, 0.42, 0.58].map((x) => [pixel(before.renderer, x, 0.75), pixel(after.renderer, x, 0.75)]);
    before.dispose(); after.dispose();
    await host.save('enhanced.mp4', file.all().buffer);
    return { ms, file: file.log, cancelled: [cancelled, half.log], made: [made.width, made.height, made.duration, made.hasAudio], at };
  },
  /** 曾經出過錯的情況。 */
  async regress() {
    const out: Record<string, unknown> = {};
    const late = await build('late.ts');
    out['起始時間不是 0'] = Object.values(late.media)[0].duration / SECOND;
    const stage = new Stage(new OffscreenCanvas(320, 180), pool, true);
    // 倒放時往回跳一小段，要和重新開始讀的結果一樣。
    const back = await build('h264.mp4');
    const reversed = updateClip(back, back.clips[0].id, { reverse: true });
    const row = () => Array.from({ length: 16 }, (_, i) => pixel(stage.renderer, (i + 0.5) / 16, 0.85).join()).join('|');
    await stage.render(reversed, 3 * SECOND);
    await stage.render(reversed, 2.7 * SECOND);
    const jumped = row();
    const fresh = new Stage(new OffscreenCanvas(320, 180), pool, true);
    await fresh.render(reversed, 2.7 * SECOND);
    const expected = Array.from({ length: 16 }, (_, i) => pixel(fresh.renderer, (i + 0.5) / 16, 0.85).join()).join('|');
    out['倒放往回跳'] = jumped === expected;
    fresh.dispose();
    // 同一個片段換成另一張照片，畫面要跟著換。
    const photo = async (color: string) => { const c = new OffscreenCanvas(32, 18); const x = c.getContext('2d')!; x.fillStyle = color; x.fillRect(0, 0, 32, 18); return new Uint8Array(await (await c.convertToBlob()).arrayBuffer()); };
    const photos: Record<string, Uint8Array> = { a: await photo('#ff0000'), b: await photo('#0000ff') };
    const photoStage = new Stage(new OffscreenCanvas(64, 36), new MediaPool(async (m) => ({ size: photos[m.id].length, read: async (a, b) => photos[m.id].slice(a, b) })), true);
    const image = (id: string) => ({ id, kind: 'image' as const, name: id, location: id, size: 1, duration: 0, width: 32, height: 18, hasAudio: false });
    const base: Project = { ...newProject('x'), media: { a: image('a'), b: image('b') }, clips: [newClip(image('a'))] };
    await photoStage.render(base, 0);
    const red = pixel(photoStage.renderer, 0.5, 0.5);
    await photoStage.render({ ...base, clips: [{ ...base.clips[0], mediaId: 'b' }] }, 0);
    out['換照片'] = [red, pixel(photoStage.renderer, 0.5, 0.5)];
    photoStage.dispose();
    stage.dispose();
    return out;
  },
  /**
   * 顯示晶片重設：預覽恢復後和重設前一樣，輸出要失敗、不能留下檔案。
   * 用 h264.mp4 跑，應該是 { during: true, same: true, error: 0, export: 'ExportError …', file: { closed: 0, aborted: 1 } }。
   */
  async recover() {
    const base = await build('h264.mp4');
    const p: Project = { ...updateClip(base, base.clips[0].id, { filter: { id: 'film', strength: 1 } }), items: [{ id: 't', type: 'caption', text: '字幕', start: 0, duration: 5 * SECOND }] };
    const stage = new Stage(new OffscreenCanvas(320, 180), pool);
    await stage.render(p, SECOND);
    const before = [line(stage.renderer), line(stage.renderer, 0.88)].join();
    const chip = stage.renderer.gl.getExtension('WEBGL_lose_context')!;
    const back = new Promise<void>((r) => { stage.renderer.onRestored = r; });
    chip.loseContext();
    await pause(100);
    // 重設期間要求重畫，不能出錯。
    await stage.render(p, SECOND);
    const during = stage.renderer.wasLost;
    chip.restoreContext();
    await back;
    stage.renew();
    await stage.render(p, SECOND);
    const same = [line(stage.renderer), line(stage.renderer, 0.88)].join() === before;
    const error = stage.renderer.gl.getError();
    stage.dispose();

    let exporting: WebGL2RenderingContext | undefined;
    const original = OffscreenCanvas.prototype.getContext;
    OffscreenCanvas.prototype.getContext = function (this: OffscreenCanvas, ...a: any[]) { const c = (original as any).apply(this, a); if (a[0] === 'webgl2') exporting = c; return c; } as typeof original;
    const file = memory();
    let done = 0;
    const failed = await exportVideo(p, { quality: 720, fps: 30 }, pool, file.writer, () => { host.alive(); if (++done === 5) exporting!.getExtension('WEBGL_lose_context')!.loseContext(); }, new AbortController().signal)
      .then(() => '沒有失敗', (e: Error) => `${e.constructor.name} ${e.message}`);
    OffscreenCanvas.prototype.getContext = original;
    return { during, same, error, export: failed, file: file.log };
  },
  /**
   * 播放時跳過一樣的畫面：每一格都和照實重畫的比，不能有任何不同；同時另外合成一張，不能影響畫布。
   * 用 h264.mp4 跑，different 要是空的，drawn 要明顯比 frames 少；moving 有轉場和特效，每一格都要畫。
   */
  async lazy() {
    const base = await build('h264.mp4', 'h264.mp4');
    const [a, b] = base.clips.map((c) => c.id);
    let still = updateClip(updateClip(base, a, { out: SECOND }), b, { in: 2 * SECOND, out: 3 * SECOND });
    still = { ...still, items: [
      { id: 't', type: 'text', text: '會動的字', start: 0.4 * SECOND, duration: SECOND, style: defaultTextStyle(), transform: defaultTransform(), keyframes: [], animateIn: { id: 'left', duration: SECOND / 4 } },
      { id: 'c', type: 'caption', text: '字幕', start: 0.2 * SECOND, duration: 0.5 * SECOND },
    ] };
    const moving: Project = { ...updateClip(still, a, { transition: { id: 'Fade', duration: SECOND / 2 } }), items: [{ id: 'e', type: 'effect', effectId: 'snow', strength: 1, start: 0, duration: 2 * SECOND }] };
    const run = async (p: Project) => {
      const [stage, plain] = [new Stage(new OffscreenCanvas(320, 180), pool), new Stage(new OffscreenCanvas(320, 180), pool, true)];
      let drawn = 0;
      const draw = stage.renderer.draw.bind(stage.renderer);
      stage.renderer.draw = (...what) => { drawn++; draw(...what); };
      const different: number[] = [];
      const frames = Math.floor((totalDuration(p) / SECOND) * 60);
      for (let i = 0; i < frames; i++) {
        const t = Math.round((i * SECOND) / 60);
        await stage.render(p, t, true);
        await plain.render(p, t);
        if ([0.3, 0.5, 0.9].some((y) => line(stage.renderer, y) !== line(plain.renderer, y))) different.push(i);
        host.alive();
      }
      const shown = line(stage.renderer);
      const shot = await stage.capture(p, SECOND / 2);
      await plain.render(p, SECOND / 2);
      // pixel 從下面數上來，合成的圖從上面數下去。
      const at = (x: number, y: number) => { const i = ((179 - Math.floor((1 - y) * 179)) * 320 + Math.floor(x * 320)) * 4; return [...shot.data.slice(i, i + 3)]; };
      const gap = Math.max(...[0.1, 0.4, 0.7].flatMap((x) => [0.2, 0.8].flatMap((y) => { const real = pixel(plain.renderer, x, y); return at(x, y).map((v, i) => Math.abs(v - real[i])); })));
      const out = { frames, drawn, different, untouched: line(stage.renderer) === shown, captureGap: gap };
      stage.dispose(); plain.dispose();
      return out;
    };
    return { still: await run(still), moving: await run(moving) };
  },
  /**
   * 真的播放：看不到畫面時時間照走，改音量不會停，停下來幾秒後聲音引擎休息。
   * 用 h264.mp4 跑，advanced 約 1.5，toggles 是 [true, false]，states 是 ['suspended', 'running', 'running', 'suspended']。
   */
  async player() {
    let p = await build('h264.mp4');
    const errors: string[] = [];
    const player = new Player(document.createElement('canvas'), pool, p, (e) => errors.push(String(e)));
    const state = () => (player as unknown as { audio: { ctx: AudioContext } }).audio.ctx.state;
    const toggles: boolean[] = [];
    player.onPlaying = (on) => toggles.push(on);
    player.resize(320, 180);
    player.setVisible(false);
    await pause(300);
    const states = [state()];
    await player.play();
    const began = performance.now();
    for (let i = 0; i < 15; i++) { await pause(100); p = updateClip(p, p.clips[0].id, { volume: 0.3 + i / 30 }); player.setProject(p); host.alive(); }
    states.push(state());
    await pause(250);
    const advanced = player.time / SECOND - (performance.now() - began) / 1000 + 1.5;
    player.pause();
    await pause(500);
    states.push(state());
    await pause(3500);
    states.push(state());
    // 按下播放到畫面開始走要多久（毫秒）：聲音休息過的，和剛停下來的。
    player.setVisible(true);
    const delay = async () => {
      player.seek(0);
      await pause(300);
      const asked = performance.now();
      void player.play();
      while (player.time === 0 && performance.now() - asked < 3000) await new Promise(requestAnimationFrame);
      const ms = Math.round(performance.now() - asked);
      await pause(200);
      player.pause();
      return ms;
    };
    const delays = [await delay(), await delay()];
    const shot = await player.snapshot(SECOND);
    const size = [shot.width, shot.height];
    shot.close();
    player.dispose();
    return { advanced: Number(advanced.toFixed(2)), toggles, delays, states, size, late: await player.snapshot(0).then(() => '畫出來了', () => '說明已經關掉'), errors };
  },
  /** 440Hz 的聲音加速兩倍：保持音調要還是 440，不保持就變 880；分段計算的接縫不能有爆音。 */
  async sound() {
    const base = await build('h264.mp4');
    const measure = async (keepPitch: boolean) => {
      const p = updateClip(base, base.clips[0].id, { speed: 2, keepPitch, fadeIn: SECOND });
      const parts: Float32Array[] = [];
      for await (const b of renderAudio(pool, p, 1.5)) parts.push(b.getChannelData(0));
      const data = new Float32Array(parts.reduce((n, x) => n + x.length, 0));
      let at = 0;
      for (const x of parts) { data.set(x, at); at += x.length; }
      let crossings = 0;
      let jump = 0;
      const [from, to] = [1.2 * 48000, 3.6 * 48000];
      for (let i = from; i < to; i++) {
        if (data[i - 1] < 0 && data[i] >= 0) crossings++;
        jump = Math.max(jump, Math.abs(data[i] - data[i - 1]));
      }
      const peak = (a: number, b: number) => data.slice(a * 48000, b * 48000).reduce((m, v) => Math.max(m, Math.abs(v)), 0);
      return { seconds: data.length / 48000, hz: crossings / 2.4, maxStep: Number(jump.toFixed(3)), fade: [peak(0, 0.1), peak(0.45, 0.55), peak(2, 2.1)].map((v) => Number(v.toFixed(3))) };
    };
    return { kept: await measure(true), raised: await measure(false) };
  },
};

const font = new FontFace('jf-openhuninn', `url(${fontUrl})`);
document.fonts.add(await font.load());
for (const name of host.jobs.at(-1).tests) {
  const start = performance.now();
  const [step, arg] = name.split(':');
  try { report[name] = await steps[step](arg); } catch (e) { report[name] = { error: String((e as Error)?.stack ?? e) }; }
  report[`${name}_ms`] = Math.round(performance.now() - start);
  host.alive();
}
host.done(report);
