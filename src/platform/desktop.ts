import type { FileWriter } from '../engine/exporter';
import type { PickKind, Picked, Platform, SavedFile } from './platform';

/** preload 提供的功能。 */
interface Bridge {
  call(name: string, ...args: unknown[]): Promise<any>;
  onProgress(listener: (name: string, ratio: number) => void): () => void;
  onHidden(listener: (hidden: boolean) => void): () => void;
  dropped(...files: File[]): Promise<Picked[]>;
}
const bridge = () => (window as unknown as { yuyuEditor: Bridge }).yuyuEditor;
export const isDesktop = (): boolean => 'yuyuEditor' in window;

export const desktop = (): Platform => {
  const { call, onProgress, onHidden, dropped } = bridge();
  /** 沒有人在等結果的動作。失敗的原因主程序已經記下來了。 */
  const tell = (name: string, ...args: unknown[]): void => { call(name, ...args).catch(() => {}); };
  const watching = async <T>(name: string, listener: (ratio: number) => void, job: () => Promise<T>): Promise<T> => {
    const stop = onProgress((n, ratio) => { if (n === name) listener(ratio); });
    try { return await job(); } finally { stop(); }
  };
  /** 取消不能直接傳到主程序，按了就用編號另外通知。 */
  const cancellable = async <T>(signal: AbortSignal, cancel: () => void, job: () => Promise<T>): Promise<T> => {
    signal.addEventListener('abort', cancel, { once: true });
    try { return await job(); } finally { signal.removeEventListener('abort', cancel); }
  };
  const writer = (handle: number, done?: (end: { path: string; note?: string }) => void): FileWriter => ({
    write: (at, data) => call('export:write', handle, at, data),
    close: async () => { const end = await call('export:end', handle, true); if (end) done?.(end); },
    abort: () => call('export:end', handle, false),
  });
  const save = async (name: string, extension: string) => {
    const target = await call('export:begin', name, extension);
    if (!target) return undefined;
    const saved: SavedFile = { label: target.path, reveal: () => tell('files:reveal', saved.label) };
    // 原本的檔案換不掉時會改存成別的名稱，寫完才知道。
    return { writer: writer(target.handle, ({ path, note }) => { saved.label = path; saved.note = note; }), saved };
  };
  return {
    kind: 'desktop',
    list: async () => (await call('projects:list') as { id: string; text?: string; cover?: Uint8Array<ArrayBuffer>; problem?: string }[])
      .map(({ cover, ...p }) => ({ ...p, cover: cover && new Blob([cover], { type: 'image/jpeg' }) })),
    stage: () => call('projects:stage'),
    finish: (staged, name) => call('projects:finish', staged, name),
    copy: (id) => call('projects:copy', id),
    remove: (id) => call('projects:remove', id),
    folder: (id) => ({
      read: (name) => call('project:read', id, name),
      write: (name, text) => call('project:write', id, name, text),
      rename: (a, b) => call('project:rename', id, a, b),
    }),
    store: async (id, name, data) => {
      await call('project:write', id, name, new Uint8Array(await data.arrayBuffer()));
      return `project:${name}`;
    },
    place: async (id, name) => writer(await call('project:place', id, name)),
    tidy: (id, names) => call('project:tidy', id, names),
    pick: (kind: PickKind, multiple: boolean): Promise<Picked[]> => call('files:pick', kind, multiple),
    dropped: (files) => dropped(...files),
    open: async (projectId, location) => {
      const { handle, size } = await call('files:open', projectId, location);
      return { size, read: (start, end) => call('files:read', handle, start, end), close: () => tell('files:close', handle) };
    },
    saveVideo: (name) => save(name, 'mp4'),
    saveBundle: (name) => save(name, 'zip'),
    saveText: async (name, text) => {
      const path = await call('files:save-text', name, text);
      return path && { label: path, reveal: () => tell('files:reveal', path) };
    },
    awake: (on, screen = false) => tell('power:awake', on, screen),
    onBackground: (listener) => onHidden(listener),
    openReleases: () => tell('app:releases'),
    log: (text) => tell('log:write', text),
    openLog: () => tell('log:open'),
    speech: {
      installed: () => call('speech:installed'),
      downloading: () => call('speech:downloading'),
      download: (id, listener) => watching(`download:${id}`, listener, () => call('speech:download', id)),
      cancelDownload: (id) => tell('speech:cancel-download', id),
      remove: (id) => call('speech:remove', id),
      transcribe: async (id, sound, listener, signal) => {
        signal.throwIfAborted();
        const recording: string = await call('speech:begin');
        return cancellable(signal, () => tell('speech:cancel', recording), async () => {
          try {
            // 等編號的時候可能已經按了取消。
            signal.throwIfAborted();
            for await (const part of sound) {
              signal.throwIfAborted();
              await call('speech:append', recording, new Uint8Array(part.buffer, part.byteOffset, part.byteLength));
            }
            signal.throwIfAborted();
          } catch (e) { tell('speech:cancel', recording); throw e; }
          return watching('speech', listener, () => call('speech:run', recording, id));
        });
      },
    },
    claude: {
      hasKey: () => call('claude:has-key'),
      setKey: (key) => call('claude:set-key', key),
      ask: async (request, signal) => {
        signal.throwIfAborted();
        const id = crypto.randomUUID();
        return cancellable(signal, () => tell('claude:cancel', id), () => call('claude:ask', id, request));
      },
    },
    askMicrophone: () => call('microphone:ask'),
  };
};
