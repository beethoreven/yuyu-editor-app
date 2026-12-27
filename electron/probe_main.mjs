// 用法：electron electron/probe_main.mjs <輸出資料夾> <影片>=<測試,測試> ...
import { app, BrowserWindow, ipcMain, net, protocol } from 'electron';
import { mkdir, open, writeFile } from 'node:fs/promises';
import { basename, join, normalize, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

const [outDir, ...specs] = process.argv.slice(2);
const root = join(import.meta.dirname, '../dist', process.env.PAGE ?? 'probe');
protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);
app.setPath('userData', join(outDir, 'profile'));
let watchdog;
/** 一段時間沒有任何進展就結束，避免卡住的解碼器一直佔著。 */
const alive = () => {
  clearTimeout(watchdog);
  watchdog = setTimeout(() => { console.error('沒有進展，結束'); app.exit(2); }, 15_000);
};
alive();

// 不能在模組最上層等 ready：Electron 要等這個模組載入完才會發出 ready。
app.whenReady().then(start).catch((e) => { console.error(e); app.exit(1); });

async function start() {
await mkdir(outDir, { recursive: true });
const jobs = [];
const handles = [];
for (const [index, spec] of specs.entries()) {
  const cut = spec.lastIndexOf('=');
  const path = spec.slice(0, cut);
  const handle = await open(path);
  handles.push(handle);
  jobs.push({ index, name: basename(path), size: (await handle.stat()).size, tests: spec.slice(cut + 1).split(',') });
}
protocol.handle('app', (req) => {
  const file = normalize(join(root, decodeURIComponent(new URL(req.url).pathname)));
  if (!file.startsWith(root + sep)) return new Response(null, { status: 403 });
  return net.fetch(pathToFileURL(file).href);
});
ipcMain.on('probe:jobs', (e) => { e.returnValue = jobs; });
ipcMain.handle('probe:read', async (_, index, start, end) => {
  alive();
  const buffer = Buffer.allocUnsafeSlow(end - start);
  let filled = 0;
  while (filled < buffer.length) {
    const { bytesRead } = await handles[index].read(buffer, filled, buffer.length - filled, start + filled);
    if (!bytesRead) break;
    filled += bytesRead;
  }
  return buffer.subarray(0, filled);
});
ipcMain.handle('probe:save', (_, name, data) => writeFile(join(outDir, `out_${basename(name)}`), Buffer.from(data)));
ipcMain.on('probe:alive', alive);
ipcMain.on('probe:done', async (_, report) => {
  report.processMB = app.getAppMetrics().map((m) => [m.type, Math.round(m.memory.peakWorkingSetSize / 1024)]);
  await writeFile(join(outDir, 'report.json'), JSON.stringify(report, null, 1));
  clearTimeout(watchdog);
  // 有一步做不完或著色器編不過，就不能算通過。
  const broken = Object.entries(report).filter(([, r]) => r?.error || r?.failed?.length).map(([name]) => name);
  if (broken.length) console.error(`沒有通過：${broken.join('、')}，原因在 report.json`);
  app.exit(broken.length ? 1 : 0);
});
const win = new BrowserWindow({
  width: 480, height: 640, show: false,
  webPreferences: { preload: join(import.meta.dirname, 'probe_preload.cjs'), backgroundThrottling: false },
});
win.webContents.on('console-message', (e) => { if (e.level === 'error') console.error(e.message); });
win.webContents.on('render-process-gone', (_, d) => { console.error('畫面程序中止', d.reason); app.exit(3); });
await win.loadURL('app://probe/index.html');
}
