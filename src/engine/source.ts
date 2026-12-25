import { CustomSource, Input, ALL_FORMATS } from 'mediabunny';
import { type Media, SECOND, newId } from '../core/model';

/** 隨機讀取一個檔案，不把整個檔案載進記憶體。每個平台各自實作。 */
export interface ByteSource {
  size: number;
  read(start: number, end: number): Promise<Uint8Array>;
  close?(): void;
}

export const openInput = (bytes: ByteSource): Input => new Input({
  source: new CustomSource({
    getSize: () => bytes.size, read: (s, e) => bytes.read(s, e), dispose: () => bytes.close?.(), prefetchProfile: 'fileSystem',
  }),
  formats: ALL_FORMATS,
});

export async function readAll(bytes: ByteSource): Promise<Blob> {
  const parts: BlobPart[] = [];
  for (let at = 0; at < bytes.size; at += 4 << 20) parts.push(await bytes.read(at, Math.min(bytes.size, at + (4 << 20))) as Uint8Array<ArrayBuffer>);
  return new Blob(parts);
}

export class UnsupportedMediaError extends Error {}

/** 匯入時讀一次基本資料。影片打不開時說明原因，不要等到剪輯時才出錯。 */
export async function describeMedia(bytes: ByteSource, name: string, location: string): Promise<Media> {
  const base = { id: newId(), name, location, size: bytes.size };
  if (/\.(jpe?g|png|webp|gif|avif|bmp|heic|heif)$/i.test(name)) {
    const image = await createImageBitmap(await readAll(bytes)).catch(() => { throw new UnsupportedMediaError(`這張照片的格式打不開：${name}`); });
    const media: Media = { ...base, kind: 'image', duration: 0, width: image.width, height: image.height, hasAudio: false };
    image.close();
    return media;
  }
  const input = openInput(bytes);
  try {
    if (!(await input.canRead())) throw new UnsupportedMediaError(`這個檔案的格式打不開：${name}`);
    const [video, audio] = [await input.getPrimaryVideoTrack(), await input.getPrimaryAudioTrack()];
    const hasAudio = !!audio && await audio.canDecode();
    if (video) {
      if (!(await video.canDecode())) throw new UnsupportedMediaError(`這台裝置無法解碼這支影片（${await video.getCodec() ?? '未知格式'}）：${name}`);
      return {
        ...base, kind: 'video', duration: Math.floor((await video.computeDuration() - await video.getFirstTimestamp()) * SECOND),
        width: await video.getDisplayWidth(), height: await video.getDisplayHeight(), hasAudio,
      };
    }
    if (!hasAudio) throw new UnsupportedMediaError(`這個檔案裡沒有可用的影片或聲音：${name}`);
    return { ...base, kind: 'audio', duration: Math.floor(await audio!.computeDuration() * SECOND), width: 0, height: 0, hasAudio };
  } finally { input.dispose(); }
}
