import { Mp4OutputFormat, Output, StreamTarget, type StreamTargetChunk } from 'mediabunny';
import type { FileWriter } from './exporter';

/** 處理的結果要寫到哪裡：給副檔名，拿到之後讀得到它的位置，和寫檔的地方。 */
export type Place = (extension: 'mp4' | 'png') => Promise<{ location: string; writer: FileWriter }>;

/**
 * 邊做邊寫的 MP4，長影片也不會整支放在記憶體；寫到最後會回頭補前面的長度，所以每一塊都帶位置。
 * make 要加好軌道、start，並把內容放完。取消或失敗時刪掉寫到一半的檔案。
 */
export async function writeMovie(writer: FileWriter, signal: AbortSignal, make: (file: Output) => Promise<void>): Promise<void> {
  const file = new Output({
    format: new Mp4OutputFormat({ fastStart: false }),
    target: new StreamTarget(new WritableStream<StreamTargetChunk>({ write: (c) => writer.write(c.position, c.data) }), { chunked: true }),
  });
  try {
    signal.throwIfAborted();
    await make(file);
    await file.finalize();
    signal.throwIfAborted();
    await writer.close();
  } catch (e) {
    await file.cancel().catch(() => {});
    await writer.abort().catch(() => {});
    throw e;
  }
}
