import { registerPlugin } from '@capacitor/core';
import type { ClaudeReply } from '../core/correct';
import type { SpeechModel, Token } from '../core/speech';
import type { FileWriter } from '../engine/exporter';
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
  place(o: { id: string; name: string }): Promise<{ handle: number }>;
  beginExport(o: { name: string; kind: 'video' | 'bundle' }): Promise<{ handle: number }>;
  writeExport(o: { handle: number; position: number; data: string }): Promise<void>;
  endExport(o: { handle: number; keep: boolean }): Promise<void>;
  awake(o: { on: boolean }): Promise<void>;
  saveText(o: { name: string; text: string }): Promise<{ saved: boolean }>;
}

interface SpeechPlugin {
  installed(o: { models: SpeechModel[] }): Promise<{ ids: string[] }>;
  download(o: { model: SpeechModel }): Promise<void>;
  cancelDownload(o: { id: string }): Promise<void>;
  remove(o: { id: string }): Promise<void>;
  begin(): Promise<void>;
  append(o: { data: string }): Promise<void>;
  discard(): Promise<void>;
  run(o: { id: string; prompt: string }): Promise<{ json: string }>;
  cancel(): Promise<void>;
  addListener(name: 'progress', listener: (e: { name: string; ratio: number }) => void): Promise<{ remove(): Promise<void> }>;
}
interface ClaudePlugin {
  hasKey(): Promise<{ value: boolean }>;
  setKey(o: { key: string }): Promise<void>;
  ask(o: { body: string; betas: string }): Promise<{ status: number; body: string }>;
}

/** 原生層只負責帶上金鑰和連線，錯誤訊息在這裡轉成看得懂的話。 */
export function readReply(status: number, body: string): ClaudeReply {
  if (status === 200) { const { stop_reason, content } = JSON.parse(body); return { stop_reason, content }; }
  if (status === 401) throw new Error('Claude 金鑰不正確，請在設定重新填一次');
  if (status === 403) throw new Error('這把金鑰沒有使用這個模型的權限');
  if (status === 404) throw new Error('找不到選擇的 Claude 模型，請在設定換一個');
  if (status === 429 || status === 529) throw new Error('Claude 目前太忙或已達用量上限，請稍後再試');
  if (/credit balance/i.test(body)) throw new Error('Claude 帳戶的額度不足');
  throw new Error(`Claude 沒有回應（${status}）`);
}

const PIECE = 1 << 20;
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
  const speech = registerPlugin<SpeechPlugin>('Speech');
  const claude = registerPlugin<ClaudePlugin>('Claude');
  const watching = async <T>(name: string, listener: (ratio: number) => void, job: () => Promise<T>): Promise<T> => {
    const watch = await speech.addListener('progress', (e) => { if (e.name === name) listener(e.ratio); });
    try { return await job(); } finally { await watch.remove(); }
  };
  const writer = (handle: number): FileWriter => ({
    // 一次送太多會佔用好幾倍的記憶體，也會讓畫面停頓。
    write: async (position, data) => { for (let at = 0; at < data.length; at += PIECE) await files.writeExport({ handle, position: position + at, data: toBase64(data.subarray(at, at + PIECE)) }); }, close: () => files.endExport({ handle, keep: true }), abort: () => files.endExport({ handle, keep: false }),
  });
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
      const out = writer((await files.place({ id, name })).handle);
      try {
        for (let at = 0; at < blob.size; at += PIECE) await out.write(at, new Uint8Array(await blob.slice(at, at + PIECE).arrayBuffer()));
        await out.close();
      } catch (e) { await out.abort().catch(() => {}); throw e; }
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
    saveVideo: async (name) => ({ writer: writer((await files.beginExport({ name, kind: 'video' })).handle), saved: { label: '已經存進相簿的「yuyu-editor」' } }),
    saveBundle: async (name) => ({ writer: writer((await files.beginExport({ name, kind: 'bundle' })).handle), saved: { label: `已經存進「下載」資料夾：${name}` } }),
    place: async (id, name) => writer((await files.place({ id, name })).handle),
    saveText: async (name, text) => ((await files.saveText({ name, text })).saved ? { label: name } : undefined),
    awake: (on) => void files.awake({ on }),
    speech: {
      installed: async (models) => (await speech.installed({ models })).ids,
      download: (model, listener) => watching(`download:${model.id}`, listener, () => speech.download({ model })),
      cancelDownload: (id) => void speech.cancelDownload({ id }),
      remove: (id) => speech.remove({ id }),
      transcribe: async (model, sound, listener) => {
        await speech.begin();
        try {
          for await (const part of sound) await speech.append({ data: toBase64(new Uint8Array(part.buffer, part.byteOffset, part.byteLength)) });
        } catch (e) { await speech.discard(); throw e; }
        const { json } = await watching('speech', listener, () => speech.run({ id: model.id, prompt: model.prompt }));
        return JSON.parse(json) as Token[];
      },
      cancel: () => void speech.cancel(),
    },
    claude: {
      hasKey: async () => (await claude.hasKey()).value,
      setKey: (key) => claude.setKey({ key }),
      ask: async ({ betas, ...body }) => { const reply = await claude.ask({ body: JSON.stringify(body), betas: betas?.join(',') ?? '' }); return readReply(reply.status, reply.body); },
    },
    // 系統的權限視窗會在 getUserMedia 時自己跳出來。
    askMicrophone: async () => true,
  };
};
