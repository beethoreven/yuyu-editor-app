import { BrowserWindow, Menu, app, dialog, ipcMain, net, protocol, safeStorage, shell, systemPreferences } from 'electron';
import { join, normalize, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createFiles } from './files.mjs';
import { askClaude, createClaude, createSpeech } from './speech.mjs';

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
  const actions = {
    ...createFiles({ root, exports: exportDir, dialog: dialogs, shell }),
    ...createSpeech({
      models: join(data, 'models'), temp: join(app.getPath('temp'), 'yuyu-editor'), fetchModel,
      binary: app.isPackaged ? join(process.resourcesPath, 'yuyu_speech') : join(import.meta.dirname, `../build/native/yuyu_speech-${process.arch}`),
      report: (name, ratio) => { if (win && !win.isDestroyed()) win.webContents.send('yuyu-editor:progress', name, ratio); },
    }),
    ...createClaude({ path: join(data, 'claude.key'), cipher, connect }),
    // Mac 第一次用麥克風要先問系統。
    'microphone:ask': () => microphone(),
  };
  ipcMain.handle('yuyu-editor', async (event, name, args) => {
    if (!event.senderFrame?.url.startsWith('app://main/') || !Object.hasOwn(actions, name)) return { error: '不允許的動作' };
    try { return { value: await actions[name](...args) }; } catch (e) { return { error: e.code === 'ENOENT' ? '找不到檔案' : e.message }; }
  });
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: '羽瑜影音', submenu: [{ role: 'about', label: '關於羽瑜影音' }, { type: 'separator' }, { role: 'hide', label: '隱藏' }, { role: 'quit', label: '結束羽瑜影音' }] },
    // 復原和重做由編輯畫面自己處理，選單只留文字欄位用得到的。
    { label: '編輯', submenu: [{ role: 'cut', label: '剪下' }, { role: 'copy', label: '拷貝' }, { role: 'paste', label: '貼上' }, { role: 'selectAll', label: '全選' }] },
    { label: '視窗', submenu: [{ role: 'minimize', label: '縮到最小' }, { role: 'togglefullscreen', label: '全螢幕' }, ...(app.isPackaged ? [] : [{ role: 'toggleDevTools' }])] },
  ]));
  win = new BrowserWindow({
    width: 1280, height: 820, minWidth: 380, minHeight: 620, ...size, show, backgroundColor: '#17151a', titleBarStyle: 'hiddenInset',
    webPreferences: { preload: join(import.meta.dirname, 'preload.cjs'), backgroundThrottling: false },
  });
  // 只開放麥克風，其他權限一律不給。
  win.webContents.session.setPermissionRequestHandler((_, permission, done, details) => done(permission === 'media' && !details.mediaTypes?.includes('video')));
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  // 關視窗前讓介面把最後的改動存完。
  let saved = false;
  win.on('close', (e) => {
    if (saved || win.webContents.isCrashed()) return;
    e.preventDefault();
    const done = () => { saved = true; if (!win.isDestroyed()) win.close(); };
    const limit = setTimeout(done, 5000);
    win.webContents.executeJavaScript('window.yuyuEditorFlush?.()').catch(() => {}).finally(() => { clearTimeout(limit); done(); });
  });
  app.on('window-all-closed', () => app.quit());
  app.on('second-instance', () => { win.show(); win.focus(); });
  await win.loadURL('app://main/index.html');
  return win;
}

if (!process.env.YUYU_EDITOR_TEST) start().catch((e) => { console.error(e); app.exit(1); });
