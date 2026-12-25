import type { Platform, Picked, PickKind } from './platform';

/** preload 提供的功能。 */
interface Bridge {
  call(name: string, ...args: unknown[]): Promise<any>;
  pathOf(file: File): string;
}
const bridge = () => (window as unknown as { yuyuEditor: Bridge }).yuyuEditor;
export const isDesktop = (): boolean => 'yuyuEditor' in window;

export const desktop = (): Platform => {
  const { call, pathOf } = bridge();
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
    saveVideo: async (name) => {
      const target = await call('export:begin', name);
      if (!target) return undefined;
      return {
        writer: {
          write: (at, data) => call('export:write', target.handle, at, data),
          close: () => call('export:end', target.handle, true),
          abort: () => call('export:end', target.handle, false),
        },
        saved: { label: target.path, reveal: () => void call('files:reveal', target.path) },
      };
    },
    saveText: async (name, text) => {
      const path = await call('files:save-text', name, text);
      return path && { label: path, reveal: () => void call('files:reveal', path) };
    },
  };
};
