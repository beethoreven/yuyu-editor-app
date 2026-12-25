import { CustomSource } from 'mediabunny';

/** 隨機讀取一個檔案。電腦版走主程序，手機版走 File.slice，之後可換成原生外掛。 */
export interface ByteSource {
  name: string;
  size: number;
  read(start: number, end: number): Promise<Uint8Array>;
}

export function fromFile(file: File): ByteSource {
  return {
    name: file.name,
    size: file.size,
    read: async (start, end) => new Uint8Array(await file.slice(start, end).arrayBuffer()),
  };
}

/** 包成 mediabunny 的來源，並統計實際讀了多少位元組。 */
export function counted(src: ByteSource) {
  const stats = { bytes: 0, calls: 0 };
  const source = new CustomSource({
    getSize: () => src.size,
    read: async (start, end) => {
      stats.calls++;
      stats.bytes += end - start;
      return src.read(start, end);
    },
    prefetchProfile: 'fileSystem',
  });
  return { source, stats };
}
