import { FaceLandmarker } from '@mediapipe/tasks-vision';
import { VideoSampleSink } from 'mediabunny';
import model from '../assets/models/face_landmarker.task?url';
import binary from '../../node_modules/@mediapipe/tasks-vision/wasm/vision_wasm_internal.wasm?url';
import loader from '../../node_modules/@mediapipe/tasks-vision/wasm/vision_wasm_internal.js?url';
import { type FaceTrack, MAX_FACES, steady, toFace } from '../core/face';
import { type Media, type Micros, SECOND } from '../core/model';
import type { MediaPool } from './frames';

/** 找出素材某一段每一格的臉，之後調整滑桿都不用重算。 */
export async function findFaces(pool: MediaPool, media: Media, from: Micros, to: Micros, onProgress: (r: number) => void, signal: AbortSignal): Promise<FaceTrack> {
  const still = media.kind === 'image';
  const finder = await FaceLandmarker.createFromOptions({ wasmLoaderPath: loader, wasmBinaryPath: binary }, {
    baseOptions: { modelAssetPath: model, delegate: 'CPU' }, runningMode: still ? 'IMAGE' : 'VIDEO', numFaces: MAX_FACES,
  });
  try {
    const scale = Math.min(1, 720 / Math.max(media.width, media.height));
    const canvas = new OffscreenCanvas(Math.round(media.width * scale), Math.round(media.height * scale));
    const pen = canvas.getContext('2d', { willReadFrequently: true })!;
    const ratio = canvas.width / canvas.height;
    if (still) {
      pen.drawImage(await pool.image(media), 0, 0, canvas.width, canvas.height);
      return { frames: [{ time: 0, faces: finder.detect(canvas).faceLandmarks.map((p) => toFace(p, ratio)) }] };
    }
    return await pool.use(media, async ({ video, offset }) => {
      if (!video) throw new Error('這段沒有畫面');
      const frames: FaceTrack['frames'] = [];
      const [a, b] = [offset + from / SECOND, offset + to / SECOND];
      let last = -1;
      for await (const sample of new VideoSampleSink(video).samples(a, b)) {
        try {
          signal.throwIfAborted();
          if (last >= 0 && sample.timestamp - last < 1 / 32) continue;
          last = sample.timestamp;
          sample.drawWithFit(pen, { fit: 'fill' });
          const found = finder.detectForVideo(canvas, sample.timestamp * 1000);
          frames.push({ time: Math.round((sample.timestamp - offset) * SECOND), faces: found.faceLandmarks.map((p) => toFace(p, ratio)) });
          onProgress(Math.min(1, Math.max(0, (sample.timestamp - a) / (b - a))));
        } finally { sample.close(); }
      }
      return steady({ frames });
    });
  } finally { finder.close(); }
}
