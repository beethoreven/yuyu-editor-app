import { AudioBufferSource, CanvasSource, Mp4OutputFormat, Output, StreamTarget, type StreamTargetChunk, canEncodeAudio, canEncodeVideo } from 'mediabunny';
import { type Project, SECOND } from '../core/model';
import { canvasSize } from '../core/scene';
import { totalDuration } from '../core/timeline';
import { renderAudio, soundPieces } from './audio';
import type { MediaPool } from './frames';
import { Stage } from './stage';

export interface ExportSettings { quality: 720 | 1080; fps: 24 | 30 | 60 }
/** 輸出檔寫到哪裡，每個平台各自實作。 */
export interface FileWriter {
  write(position: number, data: Uint8Array): Promise<void>;
  close(): Promise<void>;
  /** 取消或失敗時刪掉寫到一半的檔案。 */
  abort(): Promise<void>;
}
export class ExportError extends Error {}

export const bitrateFor = (s: ExportSettings): number => (s.quality === 1080 ? 12e6 : 6e6) * (s.fps === 60 ? 1.5 : 1);

export async function exportVideo(
  p: Project, settings: ExportSettings, pool: MediaPool, writer: FileWriter, onProgress: (ratio: number) => void, signal: AbortSignal,
): Promise<void> {
  const { width, height } = canvasSize(p, settings.quality);
  const bitrate = bitrateFor(settings);
  const canvas = new OffscreenCanvas(width, height);
  const stage = new Stage(canvas, pool, true);
  stage.renderer.resize(width, height);
  const output = new Output({
    format: new Mp4OutputFormat({ fastStart: false }),
    target: new StreamTarget(new WritableStream<StreamTargetChunk>({ write: (c) => writer.write(c.position, c.data) }), { chunked: true }),
  });
  try {
    if (!(await canEncodeVideo('avc', { width, height, bitrate }))) throw new ExportError(`這台裝置無法輸出 ${settings.quality}p，請改用較低的解析度`);
    const hasSound = soundPieces(p).length > 0;
    if (hasSound && !(await canEncodeAudio('aac', { numberOfChannels: 2, sampleRate: 48000, bitrate: 192000 }))) throw new ExportError('這台裝置無法輸出 AAC 聲音');
    const video = new CanvasSource(canvas, { codec: 'avc', bitrate, keyFrameInterval: 2 });
    output.addVideoTrack(video, { frameRate: settings.fps });
    const audio = hasSound ? new AudioBufferSource({ codec: 'aac', bitrate: 192000 }) : undefined;
    if (audio) output.addAudioTrack(audio);
    await output.start();
    const frames = Math.max(1, Math.round((totalDuration(p) / SECOND) * settings.fps));
    const stop = () => signal.throwIfAborted();
    const pictures = async () => {
      for (let i = 0; i < frames; i++) {
        stop();
        await stage.render(p, Math.round((i * SECOND) / settings.fps));
        await video.add(i / settings.fps, 1 / settings.fps);
        onProgress((i + 1) / frames);
      }
      video.close();
    };
    const sound = async () => {
      if (!audio) return;
      for await (const buffer of renderAudio(pool, p)) { stop(); await audio.add(buffer); }
      audio.close();
    };
    await Promise.all([pictures(), sound()]);
    await output.finalize();
    await writer.close();
  } catch (e) {
    await output.cancel().catch(() => {});
    await writer.abort().catch(() => {});
    throw e;
  } finally { stage.dispose(); }
}
