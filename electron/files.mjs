import { cp, mkdir, open, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, extname, join, resolve, sep } from 'node:path';

const VISUAL = ['mp4', 'mov', 'm4v', 'mkv', 'webm', 'avi', '3gp', 'jpg', 'jpeg', 'png', 'webp', 'gif', 'avif', 'heic'];
const AUDIO = ['mp3', 'm4a', 'aac', 'wav', 'flac', 'ogg', 'opus', 'mp4', 'mov'];
const PICK = {
  visual: { name: '影片和照片', extensions: VISUAL },
  audio: { name: '聲音', extensions: AUDIO },
  image: { name: '圖片', extensions: ['png', 'webp', 'jpg', 'jpeg', 'gif'] },
  subtitle: { name: '字幕', extensions: ['srt'] },
  font: { name: '字型', extensions: ['ttf', 'otf', 'woff2'] },
  bundle: { name: '備份檔', extensions: ['zip'] },
  lut: { name: '濾鏡', extensions: ['cube'] },
};

/** Windows 的檔名不能用的字；冒號還會讓內容寫到看不見的地方。 */
const FORBIDDEN = /[/\\:*?"<>|\u0000-\u001f]/g;
const plain = (name) => name.replace(FORBIDDEN, ' ');

/** 介面能碰到的檔案都經過這裡。只有使用者選過、或寫在專案檔裡的位置才讀得到。 */
export function createFiles({ root, exports: exportDir, dialog, shell, windows = process.platform === 'win32' }) {
  const allowed = new Set();
  const handles = new Map();
  let nextHandle = 1;
  let backups = exportDir;

  const inside = (id, name = '') => {
    const base = resolve(root, id);
    // 從別台搬來的專案，素材名稱可能有 Windows 不能用的字；讀和寫都經過這裡，換過的名稱會一致。
    const full = resolve(base, windows ? name.replace(/[:*?"<>|]/g, '_') : name);
    if (!base.startsWith(root + sep) || (full !== base && !full.startsWith(base + sep))) throw new Error('位置不在專案資料夾裡');
    return full;
  };
  const optional = (promise) => promise.catch((e) => { if (e.code === 'ENOENT') return undefined; throw e; });
  const allow = (text) => {
    try { for (const m of Object.values(JSON.parse(text).media)) if (!m.location.startsWith('project:')) allowed.add(m.location); } catch { /* 壞掉的專案檔由介面處理 */ }
  };
  const folderName = async (name) => {
    // Windows 不能用結尾是句點的名稱，也保留了 CON、NUL 這些字。
    const clean = plain(name).replace(/^\.+/, '').trim().slice(0, 60).replace(/[. ]+$/, '').replace(/^(con|prn|aux|nul|com\d|lpt\d)(?=\.|$)/i, '$1_') || '新影片';
    for (let i = 1; ; i++) {
      const id = i === 1 ? clean : `${clean} ${i}`;
      if (!(await optional(stat(join(root, id))))) return id;
    }
  };
  const need = (h) => { const x = handles.get(h); if (!x) throw new Error('檔案已經關閉'); return x; };
  const register = (entry) => { handles.set(nextHandle, entry); return nextHandle++; };

  /** 還沒寫完的輸出。關視窗前要問過使用者，離開時把寫到一半的檔案清掉。 */
  const unfinished = {
    any: () => [...handles.values()].some((h) => h.temp),
    async clear() {
      for (const [id, { file, temp }] of handles) if (temp) { handles.delete(id); await file.close().catch(() => {}); await rm(temp, { force: true }); }
    },
  };
  const actions = {
    async 'projects:list'() {
      await mkdir(root, { recursive: true });
      const found = [];
      for (const entry of await readdir(root, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const text = await optional(readFile(join(root, entry.name, 'project.json'), 'utf8'))
          ?? await optional(readFile(join(root, entry.name, 'project.previous.json'), 'utf8'));
        if (text === undefined) continue;
        allow(text);
        found.push({ id: entry.name, text, cover: await optional(readFile(join(root, entry.name, 'cover.jpg'))) });
      }
      return found;
    },
    async 'projects:create'(name) {
      await mkdir(root, { recursive: true });
      const id = await folderName(name);
      await mkdir(inside(id));
      return id;
    },
    async 'projects:copy'(id, name) {
      const copy = await folderName(name);
      await cp(inside(id), inside(copy), { recursive: true, errorOnExist: true, force: false });
      return copy;
    },
    'projects:remove': (id) => shell.trashItem(inside(id)),
    async 'project:read'(id, name) {
      const text = await optional(readFile(inside(id, name), 'utf8'));
      if (text && name.endsWith('.json')) allow(text);
      return text;
    },
    'project:write': (id, name, data) => writeFile(inside(id, name), data, { flush: true }),
    'project:rename': (id, a, b) => rename(inside(id, a), inside(id, b)),

    async 'files:pick'(kind, multiple) {
      const result = await dialog.showOpenDialog({
        // 從上次存備份的地方開始找。
        ...(kind === 'bundle' && { defaultPath: backups, message: '選擇之前存的備份檔（.zip）' }),
        properties: ['openFile', ...(multiple ? ['multiSelections'] : [])], filters: [PICK[kind]],
      });
      return result.canceled ? [] : this['files:allow'](result.filePaths);
    },
    'files:allow': (paths) => paths.map((p) => { allowed.add(p); return { name: basename(p), location: p }; }),
    async 'files:open'(id, location) {
      const path = location.startsWith('project:') ? inside(id, location.slice(8)) : location;
      if (path === location && !allowed.has(path)) throw new Error('這個檔案沒有被選取過');
      const file = await open(path);
      return { handle: register({ file }), size: (await file.stat()).size };
    },
    async 'files:read'(handle, start, end) {
      const { file } = need(handle);
      const buffer = Buffer.allocUnsafeSlow(end - start);
      let filled = 0;
      while (filled < buffer.length) {
        const { bytesRead } = await file.read(buffer, filled, buffer.length - filled, start + filled);
        if (!bytesRead) throw new Error('檔案比預期短');
        filled += bytesRead;
      }
      return buffer;
    },
    async 'files:close'(handle) {
      const entry = handles.get(handle);
      handles.delete(handle);
      await entry?.file.close();
    },
    'files:reveal': (path) => { if (!allowed.has(path)) throw new Error('不能開啟這個位置'); shell.showItemInFolder(path); },
    async 'files:save-text'(name, text) {
      const { canceled, filePath } = await dialog.showSaveDialog({ defaultPath: join(exportDir, plain(name)) });
      if (canceled) return undefined;
      await writeFile(filePath, text);
      allowed.add(filePath);
      return filePath;
    },

    async 'export:begin'(name, extension = 'mp4') {
      const { canceled, filePath } = await dialog.showSaveDialog({ defaultPath: join(exportDir, plain(name)), filters: [{ name: extension === 'mp4' ? '影片' : '備份檔', extensions: [extension] }] });
      if (canceled) return undefined;
      const path = extname(filePath).toLowerCase() === `.${extension}` ? filePath : `${filePath}.${extension}`;
      if (allowed.has(path) && [...handles.values()].some((h) => h.path === path)) throw new Error('這個檔案正在使用中');
      if (extension === 'zip') backups = dirname(path);
      // 先寫到旁邊的暫存檔，完成才換過去，中途取消不會弄壞原本的檔案。
      const temp = `${path}.part`;
      const file = await open(temp, 'w');
      allowed.add(path);
      return { handle: register({ file, temp, path }), path };
    },
    async 'project:place'(id, name) {
      const path = inside(id, name);
      const temp = `${path}.part`;
      return register({ file: await open(temp, 'w'), temp, path });
    },
    async 'export:write'(handle, at, data) {
      const { file } = need(handle);
      let done = 0;
      while (done < data.length) done += (await file.write(data, done, data.length - done, at + done)).bytesWritten;
    },
    async 'export:end'(handle, keep) {
      const { file, temp, path } = need(handle);
      handles.delete(handle);
      await file.close();
      if (keep) await rename(temp, path); else await rm(temp, { force: true });
    },
  };
  return { actions, unfinished };
}
