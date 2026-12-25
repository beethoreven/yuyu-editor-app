import type { FileWriter } from '../engine/exporter';
import type { Platform, Picked, PickKind } from './platform';

/** preload 提供的功能。 */
interface Bridge {
  call(name: string, ...args: unknown[]): Promise<any>;
  onProgress(listener: (name: string, ratio: number) => void): () => void;
  pathOf(file: File): string;
}
const bridge = () => (window as unknown as { yuyuEditor: Bridge }).yuyuEditor;
export const isDesktop = (): boolean => 'yuyuEditor' in window;

export const desktop = (): Platform => {
  const { call, onProgress, pathOf } = bridge();
  const watching = async <T>(name: string, listener: (ratio: number) => void, job: () => Promise<T>): Promise<T> => {
    const stop = onProgress((n, ratio) => { if (n === name) listener(ratio); });
    try { return await job(); } finally { stop(); }
  };
  const writer = (handle: number): FileWriter => ({
    write: (at, data) => call('export:write', handle, at, data), close: () => call('export:end', handle, true), abort: () => call('export:end', handle, false),
  });
  const save = async (name: string, extension: string) => {
    const target = await call('export:begin', name, extension);
    return target && { writer: writer(target.handle), saved: { label: target.path, reveal: () => void call('files:reveal', target.path) } };
  };
  return {
    kind: 'desktop',
    list: async () => (await call('projects:list') as { id: string; text: string; cover?: Uint8Array<ArrayBuffer> }[])
      .map((p) => ({ id: p.id, text: p.text, cover: p.cover && new Blob([p.cover], { type: 'image/jpeg' }) })),
    create: (name) => call('projects:create', name),
    copy: (id, name) => call('projects:copy', id, name),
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
    pick: (kind: PickKind, multiple: boolean): Promise<Picked[]> => call('files:pick', kind, multiple),
    dropped: (files) => call('files:allow', files.map(pathOf).filter(Boolean)),
    open: async (projectId, location) => {
      const { handle, size } = await call('files:open', projectId, location);
      return { size, read: (start, end) => call('files:read', handle, start, end), close: () => void call('files:close', handle) };
    },
    saveVideo: (name) => save(name, 'mp4'),
    saveBundle: (name) => save(name, 'zip'),
    place: async (id, name) => writer(await call('project:place', id, name)),
    saveText: async (name, text) => {
      const path = await call('files:save-text', name, text);
      return path && { label: path, reveal: () => void call('files:reveal', path) };
    },
    awake: (on) => void call('power:awake', on),
    speech: {
      installed: (models) => call('speech:installed', models),
      download: (model, listener) => watching(`download:${model.id}`, listener, () => call('speech:download', model)),
      cancelDownload: (id) => void call('speech:cancel-download', id),
      remove: (id) => call('speech:remove', id),
      transcribe: async (model, sound, listener) => {
        const id = await call('speech:begin');
        try {
          for await (const part of sound) await call('speech:append', id, new Uint8Array(part.buffer, part.byteOffset, part.byteLength));
        } catch (e) { await call('speech:discard', id); throw e; }
        return watching('speech', listener, () => call('speech:run', id, model.id, model.prompt));
      },
      cancel: () => void call('speech:cancel'),
    },
    claude: { hasKey: () => call('claude:has-key'), setKey: (key) => call('claude:set-key', key), ask: (request) => call('claude:ask', request) },
    askMicrophone: () => call('microphone:ask'),
  };
};
