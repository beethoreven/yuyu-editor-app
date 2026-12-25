import { registerPlugin } from '@capacitor/core';
import type { Picked, Platform } from './platform';

interface FilesPlugin {
  list(): Promise<{ projects: { id: string; text: string; cover?: string }[] }>;
  create(o: { name: string }): Promise<{ id: string }>;
  copy(o: { id: string; name: string }): Promise<{ id: string }>;
  remove(o: { id: string }): Promise<void>;
  read(o: { id: string; name: string }): Promise<{ text?: string | null }>;
  write(o: { id: string; name: string; text?: string; data?: string }): Promise<void>;
  rename(o: { id: string; from: string; to: string }): Promise<void>;
  pick(o: { kind: string; multiple: boolean }): Promise<{ files: (Picked & { type?: string })[] }>;
  open(o: { id: string; location: string }): Promise<{ handle: number; size: number }>;
  close(o: { handle: number }): Promise<void>;
  beginExport(o: { name: string }): Promise<{ handle: number }>;
  writeExport(o: { handle: number; position: number; data: string }): Promise<void>;
  endExport(o: { handle: number; keep: boolean }): Promise<void>;
  saveText(o: { name: string; text: string }): Promise<{ saved: boolean }>;
}

export function toBase64(data: Uint8Array): string {
  const parts: string[] = [];
  // 一次展開太多參數會超過呼叫堆疊的上限。
  for (let i = 0; i < data.length; i += 0x8000) parts.push(String.fromCharCode(...data.subarray(i, i + 0x8000)));
  return btoa(parts.join(''));
}
const fromBase64 = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

/** 有些來源給的名稱沒有副檔名，照檔案類型補上，才分得出是照片還是影片。 */
export function withExtension(name: string, type?: string): string {
  if (/\.[a-z0-9]{2,5}$/i.test(name) || !type) return name;
  const known: Record<string, string> = { 'image/jpeg': 'jpg', 'video/quicktime': 'mov', 'audio/mpeg': 'mp3', 'audio/mp4': 'm4a' };
  return `${name}.${known[type] ?? type.split('/')[1]}`;
}

export const android = (): Platform => {
  const files = registerPlugin<FilesPlugin>('Files');
  return {
    kind: 'android',
    list: async () => (await files.list()).projects.map((p) => ({ id: p.id, text: p.text, cover: p.cover ? new Blob([fromBase64(p.cover)], { type: 'image/jpeg' }) : undefined })),
    create: async (name) => (await files.create({ name })).id,
    copy: async (id, name) => (await files.copy({ id, name })).id,
    remove: (id) => files.remove({ id }),
    folder: (id) => ({
      read: async (name) => (await files.read({ id, name })).text ?? undefined,
      write: (name, text) => files.write({ id, name, text }),
      rename: (from, to) => files.rename({ id, from, to }),
    }),
    store: async (id, name, blob) => {
      await files.write({ id, name, data: toBase64(new Uint8Array(await blob.arrayBuffer())) });
      return `project:${name}`;
    },
    pick: async (kind, multiple) => (await files.pick({ kind, multiple })).files.map((f) => ({ name: withExtension(f.name, f.type), location: f.location })),
    open: async (id, location) => {
      const { handle, size } = await files.open({ id, location });
      return {
        size,
        read: async (start, end) => {
          const reply = await fetch(`/_bytes/${handle}?s=${start}&e=${end}`);
          if (!reply.ok) throw new Error('讀取檔案失敗');
          return new Uint8Array(await reply.arrayBuffer());
        },
        close: () => void files.close({ handle }),
      };
    },
    saveVideo: async (name) => {
      const { handle } = await files.beginExport({ name });
      return {
        writer: {
          write: (position, data) => files.writeExport({ handle, position, data: toBase64(data) }),
          close: () => files.endExport({ handle, keep: true }),
          abort: () => files.endExport({ handle, keep: false }),
        },
        saved: { label: '已經存進相簿的「yuyu-editor」' },
      };
    },
    saveText: async (name, text) => ((await files.saveText({ name, text })).saved ? { label: name } : undefined),
  };
};
