import { AudioBufferSink, AudioBufferSource, CanvasSource, VideoSampleSink } from 'mediabunny';
import model from '../assets/models/realesr_x2.onnx?url';
import wasm from '../../node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.asyncify.wasm?url';
import { type Media, type Micros, SECOND } from '../core/model';
import type { MediaPool } from './frames';
import { Model } from './models';
import { type Place, writeMovie } from './movie';

const INPUT = 720;
const OUTPUT = 1080;

/** 只有 GPU 跑得動；用 CPU 一格要等很久，不如直接說不支援。 */
async function load() {
  const adapter = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter?.features.has('shader-f16')) throw new Error('這台裝置的顯示晶片不支援畫質修復');
  // 執行環境很大，用到才載入。
  const ort = await import('onnxruntime-web/webgpu');
  ort.env.wasm.wasmPaths = { wasm };
  ort.env.wasm.numThreads = 1;
  ort.env.webgpu.powerPreference = 'high-performance';
  return { ort, session: await ort.InferenceSession.create(model, { executionProviders: ['webgpu'] }) };
}

const restorer = new Model(load, ({ session }) => session.release());

/** 去雜訊、補清晰度，輸出一支新的影片，聲音照舊。回傳寫好的影片在哪裡。 */
export const enhance = (
  pool: MediaPool, media: Media, from: Micros, to: Micros, place: Place, onProgress: (ratio: number) => void, signal: AbortSignal,
): Promise<string> => restorer.use(({ ort, session }) => pool.use(media, async ({ video, audio, offset }) => {
  signal.throwIfAborted();
  if (!video) throw new Error('這段沒有畫面');
  const even = (n: number) => Math.round(n / 2) * 2;
  const short = Math.min(media.width, media.height);
  const [w, h] = [media.width, media.height].map((n) => even(n * Math.min(1, INPUT / short)));
  const k = Math.min(1, OUTPUT / (Math.min(w, h) * 2), (OUTPUT * 16) / 9 / (Math.max(w, h) * 2));
  const [input, big, out] = [new OffscreenCanvas(w, h), new OffscreenCanvas(w * 2, h * 2), new OffscreenCanvas(even(w * 2 * k), even(h * 2 * k))];
  const pen = input.getContext('2d', { willReadFrequently: true })!;
  const ink = big.getContext('2d')!;
  const last = out.getContext('2d')!;
  const track = new CanvasSource(out, { codec: 'avc', bitrate: 16e6, keyFrameInterval: 1 });
  const sound = audio && await audio.canDecode() ? new AudioBufferSource({ codec: 'aac', bitrate: 192000 }) : undefined;
  const [a, b] = [offset + from / SECOND, offset + to / SECOND];
  const pixels = new Float32Array(w * h * 3);
  const shown = new ImageData(w * 2, h * 2);
  shown.data.fill(255);

  const pictures = async () => {
    for await (const sample of new VideoSampleSink(video).samples(a, b)) {
      try {
        signal.throwIfAborted();
        sample.drawWithFit(pen, { fit: 'fill' });
        const { data } = pen.getImageData(0, 0, w, h);
        const n = w * h;
        for (let i = 0; i < n; i++) { pixels[i] = data[i * 4] / 255; pixels[n + i] = data[i * 4 + 1] / 255; pixels[n * 2 + i] = data[i * 4 + 2] / 255; }
        const feed = new ort.Tensor('float32', pixels, [1, 3, h, w]);
        const { output } = await session.run({ input: feed });
        const result = await output.getData() as Float32Array;
        output.dispose();
        feed.dispose();
        const m = n * 4;
        // Uint8ClampedArray 會自己四捨五入並限制在 0 到 255。
        for (let i = 0; i < m; i++) { shown.data[i * 4] = result[i] * 255; shown.data[i * 4 + 1] = result[m + i] * 255; shown.data[i * 4 + 2] = result[m * 2 + i] * 255; }
        ink.putImageData(shown, 0, 0);
        last.imageSmoothingQuality = 'high';
        last.drawImage(big, 0, 0, out.width, out.height);
        const at = Math.max(0, sample.timestamp - a);
        await track.add(at, sample.duration || 1 / 30);
        onProgress(Math.min(1, at / (b - a)));
      } finally { sample.close(); }
    }
    track.close();
  };
  const sounds = async () => {
    if (!sound || !audio) return;
    for await (const { buffer } of new AudioBufferSink(audio).buffers(a, b)) { signal.throwIfAborted(); await sound.add(buffer); }
    sound.close();
  };
  const { location, writer } = await place('mp4');
  await writeMovie(writer, signal, async (file) => {
    file.addVideoTrack(track);
    if (sound) file.addAudioTrack(sound);
    await file.start();
    await Promise.all([pictures(), sounds()]);
  });
  return location;
})).catch((e) => {
  // 可能是顯示晶片重設，載入好的模型就不能用了；下次重新載入。
  if (!signal.aborted) restorer.release();
  throw e;
});
