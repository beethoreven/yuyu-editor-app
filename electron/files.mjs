import { randomUUID } from 'node:crypto';
import { cp, lstat, mkdir, open, readFile, readdir, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, extname, join, parse, resolve, sep } from 'node:path';
import { exists, explain, isHeld, optional, replace, writeWhole } from './disk.mjs';

const VISUAL = ['mp4', 'mov', 'm4v', 'mkv', 'webm', 'avi', '3gp', 'jpg', 'jpeg', 'png', 'webp', 'gif', 'avif', 'heic', 'heif', 'bmp'];
const AUDIO = ['mp3', 'm4a', 'aac', 'wav', 'flac', 'ogg', 'opus', 'mp4', 'mov'];
/** 選檔案的視窗沒有列，但拖進來也播得了的格式。 */
const RARE = ['qt', 'f4v', '3gpp', '3g2', 'ts', 'm2t', 'mts', 'm2ts', 'mka', 'm4b', 'm4r', 'ogv', 'oga', 'weba', 'wave'];
const PICK = {
  visual: { name: '影片和照片', extensions: VISUAL },
  audio: { name: '聲音', extensions: AUDIO },
  image: { name: '圖片', extensions: ['png', 'webp', 'jpg', 'jpeg', 'gif'] },
  subtitle: { name: '字幕', extensions: ['srt'] },
  font: { name: '字型', extensions: ['ttf', 'otf', 'woff2'] },
  bundle: { name: '備份檔', extensions: ['zip'] },
  lut: { name: '濾鏡', extensions: ['cube'] },
};
const extension = (path) => extname(path).slice(1).toLowerCase();
/** 會一直留在專案裡的素材，下次打開 App 還要讀得到；其他的讀一次就好。 */
const MEDIA = new Set([...VISUAL, ...AUDIO, ...RARE]);
const OPENABLE = new Set([...MEDIA, ...Object.values(PICK).flatMap((k) => k.extensions)]);
/** 介面一次最多讀這麼多。 */
const LARGEST_READ = 64 << 20;

/** Windows 的檔名不能用的字；冒號還會讓內容寫到看不見的地方。 */
const FORBIDDEN = /[/\\:*?"<>|\u0000-\u001f]/g;
const plain = (name) => name.replace(FORBIDDEN, ' ');

const UUID = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
/** 還沒完成的專案資料夾，不會出現在清單裡。名稱要完全符合，剛好像的不是我們的。 */
const STAGED = new RegExp(`^\\.unfinished-${UUID}$`);
/** 寫到一半的檔案，見 writeWhole 和 project:place。 */
const HALF = new RegExp(`^\\.${UUID}\\.part$`);
const PROJECT_FILE = 'project.json';
/** 主檔不在時，依這個順序找：寫好了還沒換上去的、上一份。 */
const SPARES = ['project.json.tmp', 'project.previous.json'];
/** 專案本身的檔案，不管誰要求都不清。 */
const KEEP = new Set([PROJECT_FILE, ...SPARES, 'made.json', 'cover.jpg']);
const DAY = 86_400_000;
/** 同一個檔名在 Mac 上可能有兩種寫法。 */
const same = (name) => name.normalize('NFC');
/** 網路位置：在 Windows 上光是查看，就會向那台主機送出登入驗證。 */
const isRemote = (path) => /^[\\/]{2}/.test(path);

/**
 * 介面能碰到的檔案都經過這裡。專案資料夾以外的，只有使用者選過或拖進來的才讀得到；
 * 選過的位置記在 known 這個檔案裡，專案檔寫了什麼不算數，因為專案檔可能是別人給的。
 */
export function createFiles({ root: given, exports: exportDir, dialog, shell, known, log = () => {}, windows = process.platform === 'win32' }) {
  const root = resolve(given);
  const chosen = new Set();
  /** 只在這次有效：字幕、字型、濾鏡、備份檔。 */
  const once = new Set();
  /** App 存出去的檔案，可以打開所在的位置。 */
  const saved = new Set();
  /** 寫到一半的輸出。當掉的話下次啟動要清，所以也記在 known 裡。 */
  const partial = new Set();
  /** 這台電腦正在做、還沒完成的專案，同樣記在 known 裡。 */
  const staged = new Set();
  /** 這次啟動之後才選的，還沒存進專案檔也要留著。 */
  const recent = new Set();
  const handles = new Map();
  let nextHandle = 1;
  let backups = exportDir;

  const outside = () => new Error('位置不在專案資料夾裡');
  /** 專案資料夾和裡面的檔案都只有一層，名稱裡不會有斜線。 */
  const single = (name) => typeof name === 'string' && name !== '' && name !== '.' && name !== '..' && !/[/\\]/.test(name);
  const folderOf = (id) => {
    const base = resolve(root, single(id) ? id : '');
    if (dirname(base) !== root) throw outside();
    return base;
  };
  const inside = (id, name) => {
    const base = folderOf(id);
    // 從別台搬來的專案，素材名稱可能有 Windows 不能用的字；讀和寫都經過這裡，換過的名稱會一致。
    const full = resolve(base, single(name) ? (windows ? name.replace(/[:*?"<>|]/g, '_') : name) : '');
    if (dirname(full) !== base) throw outside();
    return full;
  };
  /** 專案資料夾真正的位置。它自己不能是連到別處的連結，不然在「裡面」讀寫其實是在外面。 */
  const home = async (id) => {
    const [top, base] = await Promise.all([realpath(root), realpath(folderOf(id))]);
    if (dirname(base) !== top) throw outside();
    return base;
  };
  /** 要讀的檔案。別人給的專案資料夾裡可能有連結，實際指到的地方也要在專案資料夾裡。 */
  const real = async (id, name) => {
    const path = inside(id, name);
    const base = await home(id);
    const to = await realpath(path);
    if (!to.startsWith(base + sep)) throw outside();
    return to;
  };
  /** 要寫的檔案。寫的時候一律換上新的檔案，不會跟著連結走，所以只要確認資料夾。 */
  const target = async (id, name) => { const path = inside(id, name); await home(id); return path; };
  const read = (id, name, encoding) => optional(real(id, name).then((path) => readFile(path, encoding)));

  let remembering = Promise.resolve();
  const remember = () => {
    remembering = remembering.catch(() => {}).then(() => writeWhole(known, JSON.stringify({ chosen: [...chosen], partial: [...partial], staged: [...staged] }, null, 1)));
    return remembering.catch((e) => log(`選過的位置存不進去：${explain(e)}`));
  };
  const folders = async () => (await optional(readdir(root, { withFileTypes: true })) ?? []).filter((e) => e.isDirectory()).map((e) => e.name);
  /** 一份專案檔裡寫的所有文字，裡面有素材的位置。檔案不在是空的；讀不出來就丟錯誤。 */
  const wordsIn = async (id, name) => {
    const words = new Set();
    const text = await read(id, name, 'utf8');
    if (text !== undefined) JSON.parse(text, (_, v) => { if (typeof v === 'string') words.add(v); return v; });
    return words;
  };
  const strings = (list) => (Array.isArray(list) ? list.filter((x) => typeof x === 'string') : []);
  /** 上次留下的，確定是這台電腦自己做到一半的。 */
  let leftovers = [];
  let loading;
  /** 讀回以前選過的位置。 */
  const load = () => (loading ??= (async () => {
    let [text, old] = [undefined, undefined];
    try { text = await optional(readFile(known, 'utf8')); old = text && JSON.parse(text); } catch { text ??= ''; }
    if (Array.isArray(old?.chosen)) {
      for (const path of strings(old.chosen)) chosen.add(path);
      leftovers = strings(old.staged).filter((id) => STAGED.test(id));
      for (const path of strings(old.partial)) if (path.endsWith('.part')) await rm(path, { force: true }).catch((e) => { log(`清不掉上次沒寫完的檔案：${explain(e)}`); partial.add(path); });
    } else if (text !== undefined) {
      // 壞掉的清單不能用專案檔重建，專案檔可能是別人給的。留一份，從空的開始，素材重新指定就好。
      log('選過的位置讀不出來，從空的開始');
      await rename(known, `${known}.old`).catch(() => {});
    } else if (!windows) {
      // 以前的版本沒有這份清單，第一次用現有的專案建立，才不用全部重新指定。以前沒有 Windows 版，不需要。
      for (const id of await folders()) for (const name of [PROJECT_FILE, ...SPARES]) {
        // 壞掉的專案檔由介面處理。
        const all = await read(id, name, 'utf8').then((t) => Object.values(JSON.parse(t ?? '{}').media ?? {})).catch(() => []);
        for (const m of all) if (typeof m?.location === 'string' && !m.location.startsWith('project:') && !isRemote(m.location)) chosen.add(m.location);
      }
    }
    if (!Array.isArray(old?.chosen) || strings(old.partial).length) await remember();
  })());
  /** 專案刪掉或換了素材之後，不用再記得以前選過什麼。只要有一份專案檔讀不出來，就不知道它用到什麼，整個不清。 */
  const forget = async () => {
    if (!(await exists(root))) return;
    const using = new Set(recent);
    try {
      for (const id of await folders()) for (const name of [PROJECT_FILE, ...SPARES]) for (const w of await wordsIn(id, name)) using.add(w);
    } catch { log('有專案讀不出來，這次不整理選過的位置'); return; }
    const gone = [...chosen].filter((path) => !using.has(path) && !recent.has(path));
    for (const path of gone) chosen.delete(path);
    if (gone.length) await remember();
  };

  /** 使用者選過或拖進來的檔案。先記好才回傳，之後突然關機也還讀得到。 */
  const allow = async (paths) => {
    await load();
    const media = paths.filter((p) => MEDIA.has(extension(p)));
    const fresh = media.filter((p) => !chosen.has(p));
    for (const p of media) { chosen.add(p); recent.add(p); }
    for (const p of paths) once.add(p);
    if (fresh.length) await remember();
    // Mac 的檔名可以有反斜線，但存進專案資料夾的名稱不行。
    return paths.map((p) => ({ name: basename(p).replaceAll('\\', ' '), location: p }));
  };
  const folderName = async (name) => {
    // Windows 不能用結尾是句點的名稱，也保留了 CON、NUL 這些字。
    const clean = plain(name).replace(/^\.+/, '').trim().slice(0, 60).replace(/[. ]+$/, '').replace(/^(con|prn|aux|nul|com\d|lpt\d)(?=\.|$)/i, '$1_') || '新影片';
    for (let i = 1; ; i++) {
      const id = i === 1 ? clean : `${clean} ${i}`;
      if (!(await exists(join(root, id)))) return id;
    }
  };
  /** 先記下來再建立，當掉的話下次啟動才知道是自己留下的。 */
  const newStaged = async () => { await load(); const id = `.unfinished-${randomUUID()}`; staged.add(id); await remember(); return id; };
  const discard = async (id) => { const mine = staged.delete(id); await rm(folderOf(id), { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }); if (mine) await remember(); };
  const need = (h) => { const x = handles.get(h); if (!x) throw new Error('檔案已經關閉'); return x; };
  const register = (entry) => { handles.set(nextHandle, entry); return nextHandle++; };
  /** 收掉一個寫到一半的檔案。 */
  const drop = async ({ file, temp }) => { await file.close().catch(() => {}); await rm(temp, { force: true }); partial.delete(temp); };
  /** 換成正式的檔名。原本的檔案被別的程式開著、換不掉時，改存成「名稱 2」，做好的影片不能丟掉。 */
  const settle = async (temp, path) => {
    try { await replace(temp, path); return path; } catch (e) {
      if (!isHeld(e)) throw e;
      log(`換不掉原本的檔案：${e.code}`);
      const { dir, name, ext } = parse(path);
      for (let i = 2; ; i++) {
        const other = join(dir, `${name} ${i}${ext}`);
        if (await exists(other)) continue;
        await replace(temp, other);
        return other;
      }
    }
  };

  /** 還沒寫完的東西。關視窗前要問過使用者，離開時或頁面不見時清掉。 */
  const unfinished = {
    any: () => staged.size > 0 || [...handles.values()].some((h) => h.temp),
    /** 正在做什麼，給關視窗前的詢問用。 */
    what() {
      const kinds = new Set([...handles.values()].map((h) => h.kind));
      return kinds.has('mp4') ? '影片還在輸出' : kinds.has('zip') ? '備份還沒做完' : this.any() ? '還有檔案沒寫完' : undefined;
    },
    async clear() {
      const [writing, half] = [[...handles].filter(([, h]) => h.temp), [...staged]];
      for (const [id] of writing) handles.delete(id);
      const jobs = [...writing.map(([, h]) => drop(h)), ...half.map(discard)];
      for (const r of await Promise.allSettled(jobs)) if (r.status === 'rejected') log(`清不掉沒寫完的檔案：${explain(r.reason)}`);
      if (writing.some(([, h]) => h.kind !== 'place')) await remember();
    },
  };
  const actions = {
    async 'projects:list'() {
      await mkdir(root, { recursive: true });
      const found = [];
      for (const id of await folders()) {
        if (STAGED.test(id)) continue;
        // 一個資料夾讀不到，不影響其他的。
        try {
          let text = await read(id, PROJECT_FILE, 'utf8');
          for (const name of SPARES) {
            if (text !== undefined) break;
            text = await read(id, name, 'utf8');
          }
          if (text !== undefined) found.push({ id, text, cover: await read(id, 'cover.jpg').catch((e) => { log(`封面讀不出來：${explain(e)}`); }) });
        } catch (e) { log(`專案讀不出來：${explain(e)}`); found.push({ id, problem: `讀不出來：${explain(e)}` }); }
      }
      return found;
    },
    async 'projects:stage'() {
      const id = await newStaged();
      await mkdir(folderOf(id), { recursive: true });
      return id;
    },
    async 'projects:finish'(id, name) {
      if (!staged.has(id)) throw new Error('這個專案資料夾已經不在了');
      const to = await folderName(name);
      await replace(folderOf(id), folderOf(to));
      staged.delete(id);
      await remember();
      return to;
    },
    async 'projects:copy'(id) {
      const from = await home(id);
      const copy = await newStaged();
      try {
        // 寫到一半的檔案和連結不用帶過去。
        await cp(from, folderOf(copy), { recursive: true, filter: async (path) => !HALF.test(basename(path)) && !(await lstat(path)).isSymbolicLink() });
        return copy;
      } catch (e) { await discard(copy).catch(() => {}); throw e; }
    },
    async 'projects:remove'(id) {
      if (STAGED.test(id)) await discard(id); else { const path = folderOf(id); await home(id); await shell.trashItem(path); }
    },
    async 'project:read'(id, name) { return read(id, name, 'utf8'); },
    async 'project:write'(id, name, data) { await writeWhole(await target(id, name), data); },
    async 'project:rename'(id, a, b) { await replace(await target(id, a), await target(id, b)); },
    /**
     * 刪掉 names 這幾個檔案，和以前寫到一半留下的。names 是介面登記過、App 自己產生的，不能用檔名去猜：
     * 使用者的影片也可能放在這裡，刪掉就救不回來。只刪直接放在專案資料夾裡的一般檔案；使用者選過的不刪。
     */
    async 'project:tidy'(id, names) {
      await load();
      const base = await home(id);
      const wanted = new Set(names.filter(single).map((name) => same(basename(inside(id, name)))));
      const writing = new Set([...handles.values()].flatMap((h) => (h.temp ? [basename(h.temp)] : [])));
      const picked = async (path) => {
        const alike = [...chosen].filter((p) => p === path || same(basename(p)).toLowerCase() === same(basename(path)).toLowerCase());
        return (await Promise.all(alike.map((p) => (p === path ? path : realpath(p).catch(() => undefined))))).includes(await realpath(path));
      };
      let stuck = false;
      for (const entry of await readdir(base, { withFileTypes: true })) {
        const [name, path] = [entry.name, join(base, entry.name)];
        if (!entry.isFile()) continue;
        try {
          if (HALF.test(name)) {
            // 剛寫的可能還在寫。
            if (writing.has(name) || Date.now() - (await stat(path)).mtimeMs < 60_000) continue;
          } else if (!wanted.has(same(name)) || KEEP.has(same(name).toLowerCase()) || await picked(path)) continue;
          await rm(path, { force: true });
        } catch (e) { stuck = true; log(`清不掉用不到的檔案：${explain(e)}`); }
      }
      // 說一聲，介面才會留著登記，下次再清。
      if (stuck) throw new Error('有用不到的檔案刪不掉');
    },

    async 'files:pick'(kind, multiple) {
      const result = await dialog.showOpenDialog({
        // 從上次存備份的地方開始找。
        ...(kind === 'bundle' && { defaultPath: backups, message: '選擇之前存的備份檔（.zip）' }),
        properties: ['openFile', ...(multiple ? ['multiSelections'] : [])], filters: [PICK[kind]],
      });
      return result.canceled ? [] : allow(result.filePaths);
    },
    async 'files:open'(id, location) {
      const own = location.startsWith('project:');
      if (!own) {
        await load();
        if (!chosen.has(location) && !once.has(location)) throw new Error('這個檔案沒有被選取過，請重新指定位置');
        if (!OPENABLE.has(extension(location))) throw new Error('不支援這種檔案');
      }
      const path = own ? await real(id, location.slice(8)) : location;
      // 先確認是一般的檔案：裝置和管線一打開就可能卡住。
      if (!(await stat(path)).isFile()) throw new Error('這不是檔案');
      const file = await open(path);
      return { handle: register({ file }), size: (await file.stat()).size };
    },
    async 'files:read'(handle, start, end) {
      const { file } = need(handle);
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start || end - start > LARGEST_READ) throw new Error('讀取的範圍不對');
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
      // 寫到一半的要用 export:end 收尾，才不會留下暫存檔。
      if (!entry || entry.temp) return;
      handles.delete(handle);
      await entry.file.close();
    },
    'files:reveal': (path) => { if (!saved.has(path)) throw new Error('不能開啟這個位置'); shell.showItemInFolder(path); },
    async 'files:save-text'(name, text) {
      const { canceled, filePath } = await dialog.showSaveDialog({ defaultPath: join(exportDir, plain(name)) });
      if (canceled) return undefined;
      // 系統可能只准寫使用者選的那個檔案，不准在旁邊放暫存檔，那就直接寫。
      await writeWhole(filePath, text).catch((e) => { if (!isHeld(e)) throw e; return writeFile(filePath, text, { flush: true }); });
      saved.add(filePath);
      return filePath;
    },

    async 'export:begin'(name, kind) {
      if (kind !== 'mp4' && kind !== 'zip') throw new Error('不支援這種檔案');
      const { canceled, filePath } = await dialog.showSaveDialog({ defaultPath: join(exportDir, plain(name)), filters: [{ name: kind === 'mp4' ? '影片' : '備份檔', extensions: [kind] }] });
      if (canceled) return undefined;
      const path = extension(filePath) === kind ? filePath : `${filePath}.${kind}`;
      if ([...handles.values()].some((h) => h.path === path)) throw new Error('這個檔案正在使用中');
      if (kind === 'zip') backups = dirname(path);
      // 先寫到旁邊的暫存檔，完成才換過去，中途取消不會弄壞原本的檔案。剛好有同名的檔案就換一個名字，不能蓋掉。
      const temp = await exists(`${path}.part`) ? `${path}.${randomUUID().slice(0, 8)}.part` : `${path}.part`;
      const file = await open(temp, 'wx');
      const handle = register({ file, temp, path, kind });
      // 確定是自己建立的才記下來，下次啟動才不會刪到別人的。
      await load();
      partial.add(temp);
      await remember();
      return { handle, path };
    },
    async 'project:place'(id, name) {
      const path = await target(id, name);
      const temp = join(dirname(path), `.${randomUUID()}.part`);
      return register({ file: await open(temp, 'wx'), temp, path, kind: 'place' });
    },
    async 'export:write'(handle, at, data) {
      const { file } = need(handle);
      let done = 0;
      while (done < data.length) done += (await file.write(data, done, data.length - done, at + done)).bytesWritten;
    },
    /** 完成或放棄。失敗時這筆還留著，再呼叫一次 keep 為 false 就會清掉。 */
    async 'export:end'(handle, keep) {
      const entry = need(handle);
      const { file, temp, path, kind } = entry;
      if (!keep) { handles.delete(handle); await drop(entry); if (kind !== 'place') await remember(); return undefined; }
      await file.close();
      let to = path;
      if (kind === 'place') await replace(temp, path); else to = await settle(temp, path);
      handles.delete(handle);
      if (kind === 'place') return undefined;
      partial.delete(temp);
      saved.add(to);
      await remember();
      return { path: to, note: to === path ? undefined : `原本的「${basename(path)}」正在使用，換不掉，這次存成「${basename(to)}」` };
    },
  };
  return {
    actions, unfinished,
    /** 拖進視窗的檔案，路徑由 preload 從真的檔案取得，不經過頁面。 */
    dropped: allow,
    /** 啟動時：讀回選過的位置，清掉上次沒做完的和不用再記的。 */
    async prepare() {
      await load();
      for (const id of await folders()) {
        if (!STAGED.test(id) || staged.has(id)) continue;
        try {
          // 不是自己留下的，可能是共用這個資料夾的另一台電腦正在匯入，放了一天都沒動才清。
          if (!leftovers.includes(id)) {
            const base = folderOf(id);
            const times = await Promise.all([base, ...(await readdir(base)).map((n) => join(base, n))].map(async (p) => (await lstat(p)).mtimeMs));
            if (Date.now() - Math.max(...times) < DAY) continue;
          }
          await discard(id);
        } catch (e) { log(`清不掉上次沒完成的專案：${explain(e)}`); }
      }
      if (leftovers.length) { leftovers = []; await remember(); }
      await forget();
    },
    /** 頁面重新載入或當掉時，它開著的檔案都不會再用到。 */
    async release() {
      const open = [...handles].filter(([, h]) => !h.temp);
      for (const [id] of open) handles.delete(id);
      await Promise.allSettled([...open.map(([, h]) => h.file.close()), unfinished.clear()]);
    },
  };
}
