import { ImageSegmenter } from '@mediapipe/tasks-vision';
import { CanvasSource, VideoSampleSink } from 'mediabunny';
import model from '../assets/models/selfie_segmenter.tflite?url';
import binary from '../../node_modules/@mediapipe/tasks-vision/wasm/vision_wasm_internal.wasm?url';
import loader from '../../node_modules/@mediapipe/tasks-vision/wasm/vision_wasm_internal.js?url';
import { type Clip, type Keyframe, type Media, type Micros, SECOND } from '../core/model';
import { clipDuration, sourceTime } from '../core/timeline';
import { type Gray, Tracker, smooth, thin } from '../core/track';
import { FrameReader, type MediaPool } from './frames';
import { Model } from './models';
import { type Place, writeMovie } from './movie';

let clock = 0;
const people = new Model(() => ImageSegmenter.createFromOptions(
  { wasmLoaderPath: loader, wasmBinaryPath: binary },
  { baseOptions: { modelAssetPath: model, delegate: 'CPU' }, runningMode: 'VIDEO', outputConfidenceMasks: true, outputCategoryMask: false },
), (s) => s.close());

/** 每個像素是人的機率，方向和播放時看到的一樣。 */
function personMask(s: ImageSegmenter, image: OffscreenCanvas): { width: number; height: number; data: Float32Array } {
  clock += 33;
  const result = s.segmentForVideo(image, clock);
  try { const mask = result.confidenceMasks![0]; return { width: mask.width, height: mask.height, data: mask.getAsFloat32Array().slice() }; } finally { result.close(); }
}

const MATTE = 384;
/**
 * 算出素材某一段的人像遮罩，存成一支黑白小影片（照片是一張圖），回傳它在哪裡。
 * 之後預覽和輸出都直接讀這支影片，不用重算，結果也一定相同。
 */
export const makeMatte = (
  pool: MediaPool, media: Media, from: Micros, to: Micros, place: Place, onProgress: (ratio: number) => void, signal: AbortSignal,
): Promise<string> => people.use(async (segmenter) => {
  const scale = MATTE / Math.max(media.width, media.height);
  const [width, height] = [media.width, media.height].map((n) => Math.max(16, Math.round((n * scale) / 16) * 16));
  const [input, output] = [new OffscreenCanvas(width, height), new OffscreenCanvas(width, height)];
  const pen = input.getContext('2d', { willReadFrequently: true })!;
  const ink = output.getContext('2d')!;
  let previous: Float32Array | undefined;
  const paint = async (steady: boolean) => {
    const mask = personMask(segmenter, input);
    const pixels = new ImageData(mask.width, mask.height);
    for (let i = 0; i < mask.data.length; i++) {
      // 和前一格混一點，邊緣才不會一直閃；差很多時代表真的動了，就不混。
      const old = steady && previous ? previous[i] : mask.data[i];
      const v = Math.abs(old - mask.data[i]) > 0.4 ? mask.data[i] : old * 0.4 + mask.data[i] * 0.6;
      mask.data[i] = v;
      pixels.data[i * 4] = pixels.data[i * 4 + 1] = pixels.data[i * 4 + 2] = v * 255;
      pixels.data[i * 4 + 3] = 255;
    }
    previous = mask.data;
    const bitmap = await createImageBitmap(pixels);
    ink.drawImage(bitmap, 0, 0, width, height);
    bitmap.close();
  };
  if (media.kind === 'image') {
    pen.drawImage(await pool.image(media), 0, 0, width, height);
    await paint(false);
    const data = new Uint8Array(await (await output.convertToBlob({ type: 'image/png' })).arrayBuffer());
    signal.throwIfAborted();
    const { location, writer } = await place('png');
    try { signal.throwIfAborted(); await writer.write(0, data); await writer.close(); } catch (e) { await writer.abort().catch(() => {}); throw e; }
    return location;
  }
  return pool.use(media, async ({ video, offset }) => {
    signal.throwIfAborted();
    if (!video) throw new Error('這段沒有畫面');
    const track = new CanvasSource(output, { codec: 'avc', bitrate: 1.2e6, keyFrameInterval: 1 });
    const { location, writer } = await place('mp4');
    await writeMovie(writer, signal, async (file) => {
      file.addVideoTrack(track);
      await file.start();
      const [a, b] = [offset + from / SECOND, offset + to / SECOND];
      let last = -1;
      for await (const sample of new VideoSampleSink(video).samples(a, b)) {
        try {
          signal.throwIfAborted();
          const at = Math.max(0, sample.timestamp - a);
          // 遮罩每秒 30 格就夠，60 格的影片隔一格算一次。
          if (at - last < 1 / 32 && last >= 0) continue;
          sample.drawWithFit(pen, { fit: 'fill' });
          await paint(last >= 0);
          await track.add(at, 1 / 30);
          last = at;
          onProgress(Math.min(1, at / (b - a)));
        } finally { sample.close(); }
      }
      track.close();
    });
    return location;
  });
});

/** 依時間取出一個片段的小畫面；處理倒放、變速都交給時間軸的換算。 */
async function* frames(pool: MediaPool, media: Media, clip: Clip, from: Micros, to: Micros, step: Micros, size: number, signal: AbortSignal) {
  const reader = new FrameReader(pool, media);
  const scale = size / Math.max(media.width, media.height);
  const canvas = new OffscreenCanvas(Math.round(media.width * scale), Math.round(media.height * scale));
  const pen = canvas.getContext('2d', { willReadFrequently: true })!;
  try {
    for (let t = from; t < to; t += step) {
      signal.throwIfAborted();
      const picture = await reader.at(sourceTime(clip, t), clip.reverse ? -1 : 1);
      if (!picture) continue;
      pen.save();
      pen.translate(canvas.width / 2, canvas.height / 2);
      pen.rotate((picture.rotation * Math.PI) / 180);
      const [w, h] = picture.rotation % 180 ? [canvas.height, canvas.width] : [canvas.width, canvas.height];
      pen.drawImage(picture.image, -w / 2, -h / 2, w, h);
      pen.restore();
      yield { time: t, canvas, pen };
    }
  } finally { reader.close(); }
}

const STEP = SECOND / 15;
/** 從片段裡的一個點開始跟，回傳每個時間點的位置（0 到 1，相對素材畫面）。 */
export async function follow(
  pool: MediaPool, media: Media, clip: Clip, point: { x: number; y: number }, from: Micros, to: Micros, onProgress: (r: number) => void, signal: AbortSignal,
): Promise<{ time: Micros; x: number; y: number }[]> {
  let tracker: Tracker | undefined;
  let missed = 0;
  const out: { time: Micros; x: number; y: number }[] = [];
  for await (const { time, canvas, pen } of frames(pool, media, clip, from, to, STEP, 240, signal)) {
    const { width, height } = canvas;
    const rgba = pen.getImageData(0, 0, width, height).data;
    const g: Gray = { width, height, data: new Uint8Array(width * height) };
    for (let i = 0; i < g.data.length; i++) g.data[i] = (rgba[i * 4] * 77 + rgba[i * 4 + 1] * 150 + rgba[i * 4 + 2] * 29) >> 8;
    if (!tracker) tracker = new Tracker(g, point.x * width, point.y * height);
    else if (tracker.step(g)) missed = 0;
    else if (++missed > 15) break;
    out.push({ time, x: tracker.x / width, y: tracker.y / height });
    onProgress((time - from) / (to - from));
  }
  // 跟丟之後的位置不可靠，結尾停在最後看到的地方。
  const good = missed ? out.slice(0, out.length - missed) : out;
  const [xs, ys] = [smooth(good.map((p) => p.x), 2), smooth(good.map((p) => p.y), 2)];
  return good.map((p, i) => ({ time: p.time, x: xs[i], y: ys[i] }));
}

/** 找出人在畫面的哪裡，讓裁切後的畫面跟著走。回傳的 scale 剛好填滿畫布。 */
export const keepPerson = (
  pool: MediaPool, media: Media, clip: Clip, canvasRatio: number, onProgress: (r: number) => void, signal: AbortSignal,
): Promise<{ scale: number; keyframes: Keyframe[] } | undefined> => people.use(async (segmenter) => {
  const total = clipDuration(clip);
  const found: { time: Micros; x: number; y: number }[] = [];
  for await (const { time, canvas } of frames(pool, media, clip, 0, total, SECOND / 4, 256, signal)) {
    const mask = personMask(segmenter, canvas);
    let [sum, x, y] = [0, 0, 0];
    for (let i = 0; i < mask.data.length; i++) if (mask.data[i] > 0.5) { sum++; x += i % mask.width; y += Math.floor(i / mask.width); }
    if (sum > mask.data.length * 0.004) found.push({ time, x: x / sum / mask.width, y: y / sum / mask.height });
    onProgress(time / total);
  }
  if (!found.length) return undefined;
  const ratio = media.width / media.height;
  // 片段預設是整個放進畫布；放大到填滿時，多出來的那個方向才有空間可以移動。
  const scale = Math.max(ratio / canvasRatio, canvasRatio / ratio);
  const room = ratio > canvasRatio ? { x: scale, y: 1 } : { x: 1, y: scale };
  const place = (v: number, k: number) => Math.min(k / 2, Math.max(1 - k / 2, 0.5 + (0.5 - v) * k));
  const [xs, ys] = [smooth(found.map((p) => p.x), 4), smooth(found.map((p) => p.y), 4)];
  return { scale, keyframes: thin(found.map((p, i) => ({ time: p.time, x: place(xs[i], room.x), y: place(ys[i], room.y) })), 0.012) };
});
