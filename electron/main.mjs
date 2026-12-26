import { BrowserWindow, Menu, app, dialog, ipcMain, net, powerSaveBlocker, protocol, safeStorage, shell, systemPreferences } from 'electron';
import { rm } from 'node:fs/promises';
import { join, normalize, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createFiles } from './files.mjs';
import { askClaude, createClaude, createSpeech, pickFaster } from './speech.mjs';

const windows = process.platform === 'win32';
const page = join(import.meta.dirname, '../dist/app');
app.setName('yuyu-editor');
protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);
if (!app.requestSingleInstanceLock()) app.quit();

/** 測試時可以換掉對話框和存放位置。 */
export async function start({ root = join(app.getPath('videos'), 'yuyu-editor'), exportDir = app.getPath('videos'), dialogs = dialog, cipher = safeStorage, connect = askClaude, fetchModel = fetch, microphone = () => (process.platform === 'darwin' ? systemPreferences.askForMediaAccess('microphone') : true), show = true, size = {} } = {}) {
  await app.whenReady();
  protocol.handle('app', (request) => {
    const file = normalize(join(page, decodeURIComponent(new URL(request.url).pathname)));
    return file.startsWith(page + sep) ? net.fetch(pathToFileURL(file).href) : new Response(null, { status: 403 });
  });
  let win;
  const data = app.getPath('userData');
  const files = createFiles({ root, exports: exportDir, dialog: dialogs, shell });
  const temp = join(app.getPath('temp'), 'yuyu-editor');
  // 上次沒有正常結束時留下的聲音暫存檔。
  if (app.hasSingleInstanceLock()) await rm(temp, { recursive: true, force: true });
  const program = (name) => (app.isPackaged ? join(process.resourcesPath, name) : join(import.meta.dirname, `../build/native/${name}-${process.arch}`)) + (windows ? '.exe' : '');
  let holds = 0;
  let blocker;
  const actions = {
    ...files.actions,
    ...createSpeech({
      models: join(data, 'models'), temp, fetchModel,
      binary: windows ? pickFaster(program('yuyu_speech'), program('yuyu_speech_avx2')) : () => program('yuyu_speech'),
      report: (name, ratio) => { if (win && !win.isDestroyed()) win.webContents.send('yuyu-editor:progress', name, ratio); },
    }),
    ...createClaude({ path: join(data, 'claude.key'), cipher, connect }),
    'power:awake': (on) => {
      holds = Math.max(0, holds + (on ? 1 : -1));
      if (holds && blocker === undefined) blocker = powerSaveBlocker.start('prevent-app-suspension');
      if (!holds && blocker !== undefined) { powerSaveBlocker.stop(blocker); blocker = undefined; }
    },
    // Mac 第一次用麥克風要先問系統。
    'microphone:ask': () => microphone(),
  };
  ipcMain.handle('yuyu-editor', async (event, name, args) => {
    if (!event.senderFrame?.url.startsWith('app://main/') || !Object.hasOwn(actions, name)) return { error: '不允許的動作' };
    try { return { value: await actions[name](...args) }; } catch (e) { return { error: e.code === 'ENOENT' ? '找不到檔案' : e.message }; }
  });
  // Windows 的選單會佔掉視窗上方，剪下貼上這些不靠選單也能用。
  Menu.setApplicationMenu(windows ? null : Menu.buildFromTemplate([
    { label: '羽瑜影音', submenu: [{ role: 'about', label: '關於羽瑜影音' }, { type: 'separator' }, { role: 'hide', label: '隱藏' }, { role: 'quit', label: '結束羽瑜影音' }] },
    // 復原和重做由編輯畫面自己處理，選單只留文字欄位用得到的。
    { label: '編輯', submenu: [{ role: 'cut', label: '剪下' }, { role: 'copy', label: '拷貝' }, { role: 'paste', label: '貼上' }, { role: 'selectAll', label: '全選' }] },
    { label: '視窗', submenu: [{ role: 'minimize', label: '縮到最小' }, { role: 'togglefullscreen', label: '全螢幕' }, ...(app.isPackaged ? [] : [{ role: 'toggleDevTools' }])] },
  ]));
  win = new BrowserWindow({
    width: 1280, height: 820, minWidth: 380, minHeight: 620, ...size, show, backgroundColor: '#17151a',
    ...(windows ? { titleBarStyle: 'hidden', titleBarOverlay: { color: '#17151a', symbolColor: '#f6f1ec', height: 40 } } : { titleBarStyle: 'hiddenInset' }),
    webPreferences: { preload: join(import.meta.dirname, 'preload.cjs'), backgroundThrottling: false },
  });
  // 只開放麥克風，其他權限一律不給。
  win.webContents.session.setPermissionRequestHandler((_, permission, done, details) => done(permission === 'media' && !details.mediaTypes?.includes('video')));
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  // 關視窗前讓介面把最後的改動存完；存不了或還在輸出時先問過使用者。
  let closing = false;
  let leaving = false;
  const ask = async (message, detail) => (await dialogs.showMessageBox(win, { type: 'warning', message, detail, buttons: ['先不要', '離開'], defaultId: 0, cancelId: 0 })).response === 1;
  const leave = async () => {
    if (files.unfinished.any() && !(await ask('影片還在輸出，確定要離開嗎？', '離開後這次輸出會取消。'))) return false;
    const late = new Promise((resolve) => setTimeout(resolve, 5000, 'late'));
    const saved = await Promise.race([win.webContents.executeJavaScript('window.yuyuEditorFlush?.() ?? true').catch(() => 'late'), late]);
    if (saved === false && !(await ask('最後的改動沒有存成功，確定要離開嗎？', '可能是磁碟空間不夠，或專案所在的磁碟拔掉了。'))) return false;
    await files.unfinished.clear();
    return true;
  };
  win.on('close', (e) => {
    if (leaving || win.webContents.isCrashed()) return;
    e.preventDefault();
    if (closing) return;
    closing = true;
    leave().catch(() => true).then((yes) => { closing = false; if (yes && !win.isDestroyed()) { leaving = true; win.close(); } });
  });
  app.on('window-all-closed', () => app.quit());
  app.on('second-instance', () => { win.show(); win.focus(); });
  await win.loadURL('app://main/index.html');
  return win;
}

if (!process.env.YUYU_EDITOR_TEST) start().catch((e) => { console.error(e); app.exit(1); });
