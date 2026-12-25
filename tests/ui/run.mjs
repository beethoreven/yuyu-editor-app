// 用法：electron tests/ui/run.mjs <輸出資料夾> <示範素材資料夾> <desktop|phone>
// 在真正的 App 裡用滑鼠和鍵盤操作，檢查結果並截圖。
import { app } from 'electron';
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

process.env.YUYU_EDITOR_TEST = '1';
const [out, media, mode] = process.argv.slice(2);
const phone = mode === 'phone';
app.setPath('userData', join(out, 'profile'));
const limit = setTimeout(() => { console.error('逾時'); app.exit(2); }, 75_000);
const { start } = await import('../../electron/main.mjs');

let picks = [];
const dialogs = {
  showOpenDialog: async () => ({ canceled: false, filePaths: picks.map((n) => join(media, n)) }),
  showSaveDialog: async ({ defaultPath }) => ({ canceled: false, filePath: defaultPath }),
};
const results = [];
let win;
const js = (code) => win.webContents.executeJavaScript(`(async () => { ${code} })()`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(code, what, ms = 8000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = await js(`const v = ${code}; return v instanceof Node ? true : v`); if (v) return v; await sleep(60); }
  throw new Error(`等不到：${what}`);
}
const place = (finder) => until(`(() => { const el = ${finder}; if (!el) return; el.scrollIntoView({ block: 'nearest', inline: 'center' }); const r = el.getBoundingClientRect(); return r.width && !el.disabled && { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`, finder);
const byName = (name) => `[...document.querySelectorAll('button')].filter((b) => (b.getAttribute('aria-label') ?? b.innerText).trim() === ${JSON.stringify(name)} && b.getClientRects().length).at(-1)`;
const mouse = (type, x, y, extra = {}) => win.webContents.sendInputEvent({ type, x: Math.round(x), y: Math.round(y), button: 'left', clickCount: 1, ...extra });
async function clickAt(x, y) { mouse('mouseMove', x, y); mouse('mouseDown', x, y); await sleep(20); mouse('mouseUp', x, y); await sleep(120); }
const click = async (finder) => { const p = await place(finder); await clickAt(p.x, p.y); };
const press = (name) => click(byName(name));
async function drag(from, dx, dy = 0) {
  mouse('mouseMove', from.x, from.y); mouse('mouseDown', from.x, from.y);
  for (let i = 1; i <= 10; i++) { mouse('mouseMove', from.x + (dx * i) / 10, from.y + (dy * i) / 10, { modifiers: ['leftButtonDown'] }); await sleep(16); }
  mouse('mouseUp', from.x + dx, from.y + dy); await sleep(150);
}
const key = async (keyCode, modifiers = []) => { for (const type of ['keyDown', 'char', 'keyUp']) if (type !== 'char' || !modifiers.length) win.webContents.sendInputEvent({ type, keyCode, modifiers }); await sleep(120); };
const shot = async (name) => { await sleep(450); await writeFile(join(out, `${mode}_${name}.png`), (await win.webContents.capturePage()).toPNG()); };
const root = join(out, 'projects');
const saved = async () => { await js('await window.yuyuEditorFlush()'); const [id] = await readdir(root); return JSON.parse(await readFile(join(root, id, 'project.json'), 'utf8')); };
const check = (name, ok, detail = '') => { results.push(`${ok ? 'OK ' : 'NG '}${name}${ok ? '' : `　${JSON.stringify(detail)}`}`); };
const tool = async (name) => { if (phone && await js(`return !(${byName(name)})`)) await press('更多'); await press(name); };
const closePanel = async () => { if (await js(`return !!(${byName('完成')})`)) await press('完成'); };
const seek = async (seconds) => { await js(`document.querySelector('.scroll').scrollLeft = ${seconds * 60}`); await sleep(250); };

async function flow() {
  await rm(root, { recursive: true, force: true });
  await mkdir(join(out, 'exports'), { recursive: true });
  win = await start({ root, exportDir: join(out, 'exports'), dialogs, size: phone ? { width: 390, height: 844 } : { width: 1360, height: 860 } });
  win.webContents.on('console-message', (e) => { if (e.level === 'error') console.error('主控台：', e.message); });
  await until('document.fonts.status === "loaded" && document.querySelector(".new-card")', '首頁');
  await shot('01_空的首頁');

  await press('新影片');
  await until('document.querySelector(".start")', '空專案');
  await shot('02_新專案');
  picks = ['海邊.mp4', '公園.mp4', '傍晚.mp4'];
  await click('document.querySelector(".start")');
  await until('document.querySelectorAll(".clip").length === 3', '匯入三段');
  await sleep(1200);
  check('匯入三段，總長 24 秒', (await saved()).clips.length === 3 && await js('return document.querySelector(".time").innerText.includes("0:24")'), await js('return document.querySelector(".time").innerText'));
  await seek(4);
  await shot('03_選取片段');
  await tool('分割');
  check('分割後四段', (await saved()).clips.length === 4);
  await press('復原');
  check('復原後三段', (await saved()).clips.length === 3);
  await press('重做');
  await click('document.querySelectorAll(".clip")[1]');

  const grip = await place('document.querySelector(".clip.on .grip.right")');
  const before = (await saved()).clips[1];
  await drag({ x: grip.x - 9, y: grip.y }, -60);
  const after = (await saved()).clips[1];
  check('拖右邊把手剪短約 1 秒', Math.abs((before.out - after.out) / 1e6 - 1) < 0.25, [before.out, after.out]);
  await key('z', [process.platform === 'darwin' ? 'cmd' : 'ctrl']);
  check('拖曳只算一步復原', (await saved()).clips[1].out === before.out, (await saved()).clips[1].out);

  await seek(2);
  await click('document.querySelector(".clip")');
  await tool('濾鏡');
  await until('[...document.querySelectorAll(".filters i")].filter((i) => i.style.backgroundImage).length > 10', '濾鏡縮圖');
  await click('[...document.querySelectorAll(".filters button")].find((b) => b.innerText.trim() === "底片")');
  check('套用濾鏡', (await saved()).clips[0].filter?.id === 'film');
  await shot('04_濾鏡');
  await closePanel();
  await tool('調色');
  await shot('05_調色');
  await closePanel();

  await click('document.querySelectorAll(".joint")[1]');
  await press('流動');
  check('加入轉場', !!(await saved()).clips.some((c) => c.transition?.id === 'CrossWarp'));
  await shot('06_轉場');
  await closePanel();

  await js('document.querySelector(".content").dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }))');
  await seek(0.3);
  await press('文字');
  await until('document.activeElement.matches("textarea")', '文字輸入框');
  await win.webContents.insertText('小魚的海邊日記');
  await sleep(200);
  check('打字取代預設文字', (await saved()).items.find((i) => i.type === 'text')?.text === '小魚的海邊日記', (await saved()).items);
  const box = await place('document.querySelector(".box")');
  await drag(box, 0, phone ? -90 : -110);
  const moved = (await saved()).items.find((i) => i.type === 'text');
  check('在預覽上拖動文字，水平吸附置中', moved.transform.y < 0.45 && moved.transform.x === 0.5, moved.transform);
  await shot('07_文字');
  await closePanel();

  await js('document.querySelector(".content").dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }))');
  await press('字幕');
  picks = ['字幕.srt'];
  await press('匯入 SRT');
  await until('document.querySelectorAll(".caption-list li").length === 3', '字幕清單');
  await press('跳到 0:02.6');
  await sleep(200);
  check('點字幕的時間會跳過去', await js('return document.querySelector(".time b").innerText') === '0:02.6', await js('return [document.querySelector(".time b").innerText, document.querySelector(".scroll").scrollLeft]'));
  await shot('08_字幕清單');
  await closePanel();
  picks = ['輕快的歌.m4a'];
  await seek(0);
  await press('音樂');
  await until('document.querySelector(".lane.sound .item")', '音樂');
  await sleep(500);
  await js('document.querySelector(".content").dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }))');
  await press('比例');
  await click('[...document.querySelectorAll(".ratios button")].find((b) => b.innerText.trim() === "9:16")');
  await press('模糊畫面');
  await shot('09_比例');
  await closePanel();
  await seek(3);
  await shot('10_編輯主畫面');

  await press('播放');
  const a = await js('return [performance.now(), parseFloat(document.querySelector(".time b").innerText.split(":")[1])]');
  await sleep(2500);
  const b = await js('return [performance.now(), parseFloat(document.querySelector(".time b").innerText.split(":")[1])]');
  await press('暫停');
  const rate = (b[1] - a[1]) / ((b[0] - a[0]) / 1000);
  check('播放速度接近即時', rate > 0.9 && rate < 1.12, rate);

  await press('輸出');
  await shot('11_輸出');
  await press('開始輸出');
  await until('document.querySelector(".progress")', '進度');
  await sleep(700);
  await shot('12_輸出中');
  await until('document.querySelector(".finished")', '輸出完成', 40000);
  const [movie] = await readdir(join(out, 'exports'));
  check('輸出檔存在，沒有留下暫存檔', movie?.endsWith('.mp4') && (await stat(join(out, 'exports', movie))).size > 1e6, movie);
  await shot('13_輸出完成');
  await click('document.querySelector(".dialog .button.primary")');

  const last = await saved();
  await press('回到我的影片');
  await until('document.querySelector(".card img")', '首頁封面');
  await shot('14_首頁');
  await click('document.querySelector(".cover")');
  await until('document.querySelectorAll(".clip").length === 4', '重新開啟');
  check('重開後內容相同', JSON.stringify((await saved()).items) === JSON.stringify(last.items));

  // 素材被搬走：要提示、其他部分照常，指定新位置後恢復。
  await rename(join(media, '海邊.mp4'), join(media, '搬走.mp4'));
  try {
    await press('回到我的影片');
    await click('document.querySelector(".cover")');
    await until('document.querySelector(".missing")', '缺素材提示');
    check('素材不見時有提示，時間軸仍在', await js('return document.querySelectorAll(".clip").length === 4'));
    await shot('15_找不到素材');
    picks = ['搬走.mp4'];
    await press('重新指定位置');
    await until('!document.querySelector(".missing")', '重新指定後恢復');
    check('重新指定位置後恢復', true);
  } finally { await rename(join(media, '搬走.mp4'), join(media, '海邊.mp4')); }
}

app.whenReady().then(flow).catch(async (e) => { results.push(`NG ${e.message}`); if (win) await shot('99_失敗').catch(() => {}); }).finally(() => {
  clearTimeout(limit);
  console.log(results.join('\n'));
  app.exit(results.some((r) => r.startsWith('NG')) ? 1 : 0);
});
