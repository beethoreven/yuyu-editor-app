import { BrowserWindow, Menu, app, dialog, ipcMain, net, powerSaveBlocker, protocol, safeStorage, session, shell, systemPreferences } from 'electron';
import { appendFile, rm } from 'node:fs/promises';
import { join, normalize, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { askClaude, createClaude } from './claude.mjs';
import { explain } from './disk.mjs';
import { createFiles } from './files.mjs';
import { createLog } from './log.mjs';
import { NOWHERE, createLeaving, createPower, onlySound, staysLocal, unsafeVariables, wantsDebugging } from './policy.mjs';
import { createSpeech, pickFaster } from './speech.mjs';

const windows = process.platform === 'win32';
const page = join(import.meta.dirname, '../dist/app');
const HOME = 'app://main/index.html';
const RELEASES = 'https://github.com/beethoreven/yuyu-editor-app/releases';
app.setName('yuyu-editor');
for (const name of unsafeVariables(Object.keys(process.env))) delete process.env[name];
// 正式版不能從外面操作頁面，否則別的程式可以借用麥克風權限。開發和測試時要用，所以只擋打包後的。
const refused = app.isPackaged && wantsDebugging((name) => app.commandLine.hasSwitch(name));
if (refused) app.exit(1);
// 頁面查不到任何網址。下載模型和 Claude 由主程序自己連線，不受影響。
app.commandLine.appendSwitch('host-resolver-rules', 'MAP * ~NOTFOUND');
protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);
if (!app.requestSingleInstanceLock()) app.quit();

/**
 * 測試時可以換掉對話框、存放位置和對外的連線。dialogs 的選檔和存檔只收一個選項物件，附屬在哪個視窗由這裡決定；
 * onBlocked 在擋下連到外面的請求時收到網址。
 */
export async function start({
  root = join(app.getPath('videos'), 'yuyu-editor'), exportDir = app.getPath('videos'), dialogs, cipher = safeStorage, connect = askClaude, fetchModel = fetch,
  microphone = () => (process.platform === 'darwin' ? systemPreferences.askForMediaAccess('microphone') : true), size = {}, onBlocked = () => {}, openLink = (url) => shell.openExternal(url),
} = {}) {
  await app.whenReady();
  // App 自己不連外，套件想傳使用紀錄也一樣擋下。要在載入任何東西之前掛上。
  session.defaultSession.webRequest.onBeforeRequest((details, done) => {
    const cancel = !staysLocal(details);
    done({ cancel });
    if (cancel) { log(`擋下連到外面的請求：${URL.parse(details.url)?.origin ?? '看不懂的網址'}`); onBlocked(details.url); }
  });
  await session.defaultSession.setProxy(NOWHERE);
  const data = app.getPath('userData');
  const { log, path: logPath } = createLog({ path: join(data, 'yuyu-editor.log') });
  process.on('uncaughtExceptionMonitor', (e) => { log(`主程序出錯：${e.stack ?? e}`); });
  process.on('unhandledRejection', (e) => { log(`主程序出錯：${e?.stack ?? e}`); });
  app.on('child-process-gone', (_, d) => { log(`${d.type} 程序結束：${d.reason}`); });
  protocol.handle('app', (request) => {
    const { host, pathname } = new URL(request.url);
    const file = normalize(join(page, decodeURIComponent(pathname)));
    return host === 'main' && file.startsWith(page + sep) ? net.fetch(pathToFileURL(file).href) : new Response(null, { status: 403 });
  });
  let win;
  const real = {
    // 附屬在主視窗上，開著的時候不能再按後面的按鈕。
    showOpenDialog: (options) => dialog.showOpenDialog(win, options),
    showSaveDialog: (options) => dialog.showSaveDialog(win, options),
    showMessageBox: (_, options) => dialog.showMessageBox(win, options),
  };
  const boxes = { ...real, ...dialogs };
  const ask = async (message, detail, buttons) => (await boxes.showMessageBox(win, { type: 'warning', message, detail, buttons, defaultId: 0, cancelId: 0 })).response === 1;
  const send = (channel, ...args) => { if (win && !win.isDestroyed()) win.webContents.send(channel, ...args); };

  const files = createFiles({ root, exports: exportDir, dialog: boxes, shell, known: join(data, 'chosen.json'), log });
  const temp = join(app.getPath('temp'), 'yuyu-editor');
  // 上次沒有正常結束時留下的聲音暫存檔和做到一半的專案。清不掉（例如被防毒軟體開著）不能影響啟動。
  if (app.hasSingleInstanceLock()) {
    await rm(temp, { recursive: true, force: true }).catch((e) => log(`清不掉上次的暫存檔：${explain(e)}`));
    // 不用等：專案資料夾可能在很慢的磁碟上，需要結果的動作自己會等。
    void files.prepare().catch((e) => log(`清不掉上次沒做完的專案：${explain(e)}`));
  }
  const program = (name) => (app.isPackaged ? join(process.resourcesPath, name) : join(import.meta.dirname, `../build/native/${name}-${process.arch}`)) + (windows ? '.exe' : '');
  const speech = createSpeech({
    models: join(data, 'models'), temp, fetchModel, log,
    binary: windows ? pickFaster(program('yuyu_speech'), program('yuyu_speech_avx2')) : () => program('yuyu_speech'),
    report: (name, ratio) => send('yuyu-editor:progress', name, ratio),
  });
  const claude = createClaude({ path: join(data, 'claude.key'), cipher, connect, log });
  const power = createPower(powerSaveBlocker);
  /** 頁面重新載入或當掉之後，它還沒做完的事都沒有人接了。 */
  const release = () => { power.reset(); claude.release(); return Promise.allSettled([files.release(), speech.release()]); };
  const actions = {
    ...files.actions, ...speech.actions, ...claude.actions,
    'power:awake': (on, screen) => power.hold(on, screen),
    // Mac 第一次用麥克風要先問系統。
    'microphone:ask': () => microphone(),
    'app:releases': async () => { await openLink(RELEASES); },
    'log:write': (text) => { log(text); },
    async 'log:open'() {
      await appendFile(logPath, '');
      const problem = await shell.openPath(logPath);
      if (problem) throw new Error('記錄檔打不開');
    },
  };
  const trusted = (event) => event.senderFrame?.url.startsWith('app://main/');
  /** 執行一個動作，出錯時記下原因，換成看得懂的話。 */
  const answer = async (name, run) => {
    try { return { value: await run() }; } catch (e) {
      if (e?.message !== '已取消' && e?.code !== 'ENOENT') log(`${name}：${e?.code ?? ''} ${e?.message ?? e}`);
      return { error: explain(e) };
    }
  };
  ipcMain.handle('yuyu-editor', async (event, name, args) => (trusted(event) && Object.hasOwn(actions, name) ? answer(name, () => actions[name](...args)) : { error: '不允許的動作' }));
  // 路徑由 preload 從真的檔案取得，另外走一條，頁面不能自己送路徑進來。
  ipcMain.handle('yuyu-editor:dropped', async (event, paths) => (trusted(event) ? answer('拖放', () => files.dropped(paths)) : { error: '不允許的動作' }));
  // Windows 的選單會佔掉視窗上方，剪下貼上這些不靠選單也能用。
  Menu.setApplicationMenu(windows ? null : Menu.buildFromTemplate([
    { label: '羽瑜影音', submenu: [{ role: 'about', label: '關於羽瑜影音' }, { type: 'separator' }, { role: 'hide', label: '隱藏' }, { role: 'quit', label: '結束羽瑜影音' }] },
    // 復原和重做由編輯畫面自己處理，選單只留文字欄位用得到的。
    { label: '編輯', submenu: [{ role: 'cut', label: '剪下' }, { role: 'copy', label: '拷貝' }, { role: 'paste', label: '貼上' }, { role: 'selectAll', label: '全選' }] },
    { label: '視窗', submenu: [{ role: 'minimize', label: '縮到最小' }, { role: 'togglefullscreen', label: '全螢幕' }, ...(app.isPackaged ? [] : [{ role: 'toggleDevTools' }])] },
  ]));
  win = new BrowserWindow({
    width: 1280, height: 820, minWidth: 380, minHeight: 620, ...size, backgroundColor: '#17151a',
    ...(windows ? { titleBarStyle: 'hidden', titleBarOverlay: { color: '#17151a', symbolColor: '#f6f1ec', height: 40 } } : { titleBarStyle: 'hiddenInset' }),
    // 拼字檢查會自己去下載字典。
    webPreferences: { preload: join(import.meta.dirname, 'preload.cjs'), backgroundThrottling: false, spellcheck: false },
  });
  const { webContents } = win;
  webContents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
  // 要求和檢查是兩條路，都要擋。
  webContents.session.setPermissionRequestHandler((_, permission, done, details) => done(onlySound(permission, details.mediaTypes ?? [])));
  webContents.session.setPermissionCheckHandler((_, permission, __, details) => onlySound(permission, details.mediaType ? [details.mediaType] : []));
  webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  // 只能重新載入自己，不能換到別的頁面。
  webContents.on('will-navigate', (e) => { if (e.url !== HOME) e.preventDefault(); });
  webContents.on('did-start-navigation', (e) => { if (e.isMainFrame && !e.isSameDocument) void release(); });
  // 視窗一直全速執行（見 backgroundThrottling），縮小時由頁面自己決定少做什麼。
  // Mac 的視窗被別的視窗蓋住時也會送出 hide，露出來卻不一定有 show，所以每次都直接看現在是不是縮到最小。
  for (const event of ['minimize', 'restore', 'maximize', 'hide', 'show', 'focus']) win.on(event, () => send('yuyu-editor:hidden', win.isMinimized()));

  // 關視窗前讓介面把還在做的事停好、最後的改動存完；有事沒做完或存不了時先問過使用者。
  let closing = false;
  let leaving = false;
  const leave = createLeaving({
    run: (code) => webContents.executeJavaScript(code), gone: () => new Promise((resolve) => webContents.once('render-process-gone', resolve)), ask, busy: () => files.unfinished.what() ?? speech.busy(),
  });
  const reopen = () => win.loadURL(HOME).catch((e) => log(`重新打開失敗：${explain(e)}`));
  const quit = async () => { await release(); if (!win.isDestroyed()) { leaving = true; win.close(); } };
  win.on('close', (e) => {
    if (leaving) return;
    e.preventDefault();
    if (closing) return;
    closing = true;
    (webContents.isCrashed() ? Promise.resolve(true) : leave()).catch((x) => { log(`關視窗時出錯：${x.stack ?? x}`); return true; })
      .then(async (yes) => { if (yes) await quit(); else if (webContents.isCrashed()) await reopen(); closing = false; });
  });
  webContents.on('render-process-gone', async (_, { reason, exitCode }) => {
    log(`畫面程序結束：${reason} ${exitCode}`);
    await release();
    if (closing || leaving || win.isDestroyed()) return;
    const { response } = await boxes.showMessageBox(win, {
      type: 'warning', message: '畫面出了問題，要重新打開', detail: `${reason === 'oom' ? '記憶體不夠用了。' : ''}內容會自動存檔，重新打開就能從最後的地方繼續。`, buttons: ['離開', '重新打開'], defaultId: 1, cancelId: 1,
    });
    if (win.isDestroyed()) return;
    if (response === 1) await reopen(); else await quit();
  });
  app.on('window-all-closed', () => app.quit());
  app.on('second-instance', () => { win.show(); win.focus(); });
  await win.loadURL(HOME);
  return win;
}

if (!process.env.YUYU_EDITOR_TEST && !refused) start().catch((e) => { console.error(e); dialog.showErrorBox('羽瑜影音打不開', explain(e)); app.exit(1); });
