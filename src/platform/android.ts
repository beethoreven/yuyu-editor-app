import { registerPlugin } from '@capacitor/core';
import type { ClaudeReply } from '../core/correct';
import type { Token } from '../core/speech';
import type { FileWriter } from '../engine/exporter';
import type { Picked, Platform, SavedFile } from './platform';

/** name 是最後真正的檔名；moved 代表原本的檔名換不過去，改存成別的。 */
interface Finished { name?: string; moved?: boolean }
interface FilesPlugin {
  list(): Promise<{ projects: { id: string; text?: string; cover?: string; problem?: string }[] }>;
  stage(): Promise<{ id: string }>;
  finish(o: { id: string; name: string }): Promise<{ id: string }>;
  copy(o: { id: string }): Promise<{ id: string }>;
  remove(o: { id: string }): Promise<void>;
  tidy(o: { id: string; names: string[] }): Promise<void>;
  read(o: { id: string; name: string }): Promise<{ text?: string | null }>;
  write(o: { id: string; name: string; text: string }): Promise<void>;
  rename(o: { id: string; from: string; to: string }): Promise<void>;
  pick(o: { kind: string; multiple: boolean }): Promise<{ files: (Picked & { type?: string })[] }>;
  open(o: { id: string; location: string }): Promise<{ handle: number; size: number }>;
  close(o: { handle: number }): Promise<void>;
  place(o: { id: string; name: string }): Promise<{ handle: number }>;
  beginExport(o: { name: string; kind: 'video' | 'bundle' }): Promise<{ handle: number }>;
  writeExport(o: { handle: number; position: number; data: string }): Promise<void>;
  endExport(o: { handle: number; keep: boolean }): Promise<Finished>;
  awake(o: { on: boolean }): Promise<void>;
  saveText(o: { name: string; text: string }): Promise<{ saved: boolean }>;
  openReleases(): Promise<void>;
  log(o: { text: string }): Promise<void>;
  openLog(): Promise<void>;
}

interface SpeechPlugin {
  installed(): Promise<{ ids: string[] }>;
  downloading(): Promise<{ ratios: Record<string, number> }>;
  download(o: { id: string }): Promise<void>;
  cancelDownload(o: { id: string }): Promise<void>;
  remove(o: { id: string }): Promise<void>;
  begin(): Promise<{ session: string }>;
  append(o: { session: string; data: string }): Promise<void>;
  discard(o: { session: string }): Promise<void>;
  run(o: { session: string; id: string }): Promise<{ json: string }>;
  cancel(o: { session: string }): Promise<void>;
  addListener(name: 'progress', listener: (e: { name: string; ratio: number }) => void): Promise<{ remove(): Promise<void> }>;
}
interface ClaudePlugin {
  hasKey(): Promise<{ value: boolean }>;
  setKey(o: { key: string }): Promise<void>;
  ask(o: { request: string; model: string; content: string }): Promise<{ status: number; body: string }>;
  cancel(o: { request: string }): Promise<void>;
}

/** 解析失敗的錯誤會帶一小段原文，那是字幕，不能跟著訊息跑進紀錄。 */
function parse<T>(text: string, problem: string): T {
  try { return JSON.parse(text) as T; } catch { throw new Error(problem); }
}

/** 原生層只負責帶上金鑰和連線，錯誤訊息在這裡轉成看得懂的話。 */
export function readReply(status: number, body: string): ClaudeReply {
  if (status === 200) { const { stop_reason, content } = parse<ClaudeReply>(body, 'Claude 的回應讀不出來，請再試一次'); return { stop_reason, content }; }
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

/** 取消時叫原生層停下來。signal 已經取消的話什麼都不做就丟出錯誤。 */
async function stoppable<T>(signal: AbortSignal, stop: () => Promise<void>, job: () => Promise<T>): Promise<T> {
  signal.throwIfAborted();
  const onAbort = () => void stop();
  signal.addEventListener('abort', onAbort);
  try {
    const result = await job();
    signal.throwIfAborted();
    return result;
  } catch (e) { signal.throwIfAborted(); throw e; } finally { signal.removeEventListener('abort', onAbort); }
}

export const android = (): Platform => {
  const files = registerPlugin<FilesPlugin>('Files');
  const speech = registerPlugin<SpeechPlugin>('Speech');
  const claude = registerPlugin<ClaudePlugin>('Claude');
  const watching = async <T>(name: string, listener: (ratio: number) => void, job: () => Promise<T>): Promise<T> => {
    const watch = await speech.addListener('progress', (e) => { if (e.name === name) listener(e.ratio); });
    try { return await job(); } finally { await watch.remove(); }
  };
  const writer = (handle: number, onFinish: (done: Finished) => void = () => {}): FileWriter => ({
    // 一次送太多會佔用好幾倍的記憶體，也會讓畫面停頓。
    write: async (position, data) => { for (let at = 0; at < data.length; at += PIECE) await files.writeExport({ handle, position: position + at, data: toBase64(data.subarray(at, at + PIECE)) }); },
    close: async () => onFinish(await files.endExport({ handle, keep: true })),
    abort: async () => { await files.endExport({ handle, keep: false }); },
  });
  /** 寫完才知道最後的檔名：同名的檔案已經存在時，系統會自己加上編號。 */
  const exporting = async (name: string, kind: 'video' | 'bundle', label: (name: string) => string): Promise<{ writer: FileWriter; saved: SavedFile }> => {
    const { handle } = await files.beginExport({ name, kind });
    const saved: SavedFile = { label: label(name) };
    return {
      saved,
      writer: writer(handle, (done) => {
        saved.label = label(done.name ?? name);
        if (done.moved) saved.note = `原本的檔名不能用，改存成「${done.name}」`;
      }),
    };
  };
  const place = async (id: string, name: string) => writer((await files.place({ id, name })).handle);
  const log = (text: string) => void files.log({ text });
  return {
    kind: 'android',
    list: async () => (await files.list()).projects.map((p) => ({ ...p, cover: p.cover ? new Blob([fromBase64(p.cover)], { type: 'image/jpeg' }) : undefined })),
    stage: async () => (await files.stage()).id,
    finish: async (staged, name) => (await files.finish({ id: staged, name })).id,
    copy: async (id) => (await files.copy({ id })).id,
    remove: (id) => files.remove({ id }),
    folder: (id) => ({
      read: async (name) => (await files.read({ id, name })).text ?? undefined,
      write: (name, text) => files.write({ id, name, text }),
      rename: (from, to) => files.rename({ id, from, to }),
    }),
    store: async (id, name, blob) => {
      const out = await place(id, name);
      try {
        for (let at = 0; at < blob.size; at += PIECE) await out.write(at, new Uint8Array(await blob.slice(at, at + PIECE).arrayBuffer()));
        await out.close();
      } catch (e) { await out.abort().catch(() => {}); throw e; }
      return `project:${name}`;
    },
    place,
    tidy: (id, names) => files.tidy({ id, names }),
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
    saveVideo: (name) => exporting(name, 'video', () => '已經存進相簿的「yuyu-editor」'),
    saveBundle: (name) => exporting(name, 'bundle', (real) => `已經存進「下載」資料夾：${real}`),
    saveText: async (name, text) => ((await files.saveText({ name, text })).saved ? { label: name } : undefined),
    // 手機的螢幕一關，處理、播放和錄音都會停，所以兩種都讓螢幕開著。
    awake: (on) => void files.awake({ on }),
    onBackground: (listener) => {
      const changed = () => listener(document.hidden);
      document.addEventListener('visibilitychange', changed);
      return () => document.removeEventListener('visibilitychange', changed);
    },
    openReleases: () => void files.openReleases().catch((e: Error) => log(e.message)),
    log,
    openLog: () => void files.openLog(),
    speech: {
      installed: async () => (await speech.installed()).ids,
      downloading: async () => (await speech.downloading()).ratios,
      download: (id, onProgress) => watching(`download:${id}`, onProgress, () => speech.download({ id })),
      cancelDownload: (id) => void speech.cancelDownload({ id }),
      remove: (id) => speech.remove({ id }),
      transcribe: async (id, sound, onProgress, signal) => {
        signal.throwIfAborted();
        const { session } = await speech.begin();
        try {
          return await stoppable(signal, () => speech.cancel({ session }), async () => {
            for await (const part of sound) {
              signal.throwIfAborted();
              await speech.append({ session, data: toBase64(new Uint8Array(part.buffer, part.byteOffset, part.byteLength)) });
            }
            signal.throwIfAborted();
            const { json } = await watching(`speech:${session}`, onProgress, () => speech.run({ session, id }));
            return parse<Token[]>(json, '語音辨識失敗，可以換一個模型再試');
          });
        } catch (e) { await speech.discard({ session }).catch(() => {}); throw e; }
      },
    },
    claude: {
      hasKey: async () => (await claude.hasKey()).value,
      setKey: (key) => claude.setKey({ key }),
      ask: ({ model, content }, signal) => {
        const request = crypto.randomUUID();
        return stoppable(signal, () => claude.cancel({ request }), async () => { const reply = await claude.ask({ request, model, content }); return readReply(reply.status, reply.body); });
      },
    },
    // 系統的權限視窗會在 getUserMedia 時自己跳出來。
    askMicrophone: async () => true,
  };
};
